import type { BackgroundContext } from "./context";
import type { SessionLifecycle } from "./lifecycle";
import type { BootstrapService } from "./bootstrap";

/** 供 registerBackgroundEvents 注册的处理器集合（与 createBackgroundRuntime 返回对象兼容）。 */
export interface BackgroundEventHandlers {
  handleDebuggerEvent(
    source: chrome.debugger.DebuggerSession,
    method: string,
    params?: object
  ): void;
  handleDebuggerDetach(
    source: chrome.debugger.Debuggee,
    reason: string
  ): Promise<void>;
  handleTabRemoved(tabId: number): Promise<void>;
  handleTabUpdated(
    tabId: number,
    changeInfo: { status?: string }
  ): Promise<void>;
  handleMessage(
    raw: unknown,
    sender: chrome.runtime.MessageSender
  ): Promise<unknown>;
  bootstrapPromise: Promise<void>;
  /** 免维存储：定期清理过期会话。 */
  cleanupExpiredSessions(): Promise<unknown>;
  startRecordingViaShortcut(): Promise<void>;
  startScreenshotViaShortcut(): Promise<void>;
}

/** 事件处理器工厂：chrome 事件 → 领域服务调用（保持与拆分前完全一致的转发语义）。 */
export function createEventHandlers(
  ctx: BackgroundContext,
  services: { lifecycle: SessionLifecycle; bootstrap: BootstrapService }
): Omit<
  BackgroundEventHandlers,
  | "bootstrapPromise"
  | "cleanupExpiredSessions"
  | "startRecordingViaShortcut"
  | "startScreenshotViaShortcut"
  | "handleMessage"
> {
  const { db, recordingCoordinator, streamHealthMonitor, cdpCollector } = ctx;
  const { lifecycle, bootstrap } = services;

  // CDP 事件统一转发给 cdpCollector（网络/控制台证据采集）
  function handleDebuggerEvent(
    source: chrome.debugger.DebuggerSession,
    method: string,
    params?: object
  ): void {
    cdpCollector.handleEvent(source, method, params);
  }

  // 调试器意外断开（导航/关闭等）：非停止流程中标记 cdp 异常并尝试重连恢复
  async function handleDebuggerDetach(
    source: chrome.debugger.Debuggee,
    reason: string
  ): Promise<void> {
    await bootstrap.promise;
    const session = await db.getActiveSession();
    if (
      session &&
      session.target.tabId === source.tabId &&
      !["STOPPING", "PREVIEW_READY", "EXPORTED", "FAILED"].includes(
        session.status
      ) &&
      !recordingCoordinator.isStopping(session.id)
    ) {
      streamHealthMonitor.updateStream("cdp", "disrupted");
      await cdpCollector.handleDetach(source, reason, () => {
        streamHealthMonitor.updateStream("cdp", "ok");
      });
    }
  }

  // 录制目标标签页被关闭：多 Tab 模式下仅移出该 Tab，仅当全部受纳管 Tab 关闭时才停止会话
  async function handleTabRemoved(tabId: number): Promise<void> {
    await bootstrap.promise;
    const session = await db.getActiveSession();
    if (!session) return;

    if (ctx.multiTabManager?.hasTab(tabId)) {
      await ctx.multiTabManager.handleTabRemoved(tabId);
      return;
    }

    if (session.target.tabId === tabId) {
      await lifecycle.stop(`system:tab-removed:${session.id}`);
    }
  }

  // 标签页导航完成（complete）后重注入采集脚本，恢复录制挂件与 CDP 连接
  async function handleTabUpdated(
    tabId: number,
    changeInfo: { status?: string }
  ): Promise<void> {
    // `complete` 为新文档提供稳定的 body 供录制挂件使用；
    // 动态注册仍会在 document_start 运行，以便尽早开始采集。
    if (changeInfo.status !== "complete") return;
    await bootstrap.promise;
    await recordingCoordinator.runLifecycle(() =>
      bootstrap.restoreAfterNavigation(tabId)
    );
  }

  return {
    handleDebuggerEvent,
    handleDebuggerDetach,
    handleTabRemoved,
    handleTabUpdated,
  };
}

declare const process: {
  env: {
    NODE_ENV: string;
    BUG_LENS_IS_E2E?: boolean;
  };
};

/** 首次安装引导页：GitHub Pages 托管的产品介绍与上手引导（引导已从扩展内迁移至网页）。 */
const ONBOARDING_PAGE_URL = "https://aoyia.github.io/bug-lens/";
/** Offscreen 录制期 SW 保活端口名。 */
export const RECORDING_KEEPALIVE_PORT_NAME = "recording-keepalive";

/** 注册全部 chrome 事件监听（debugger / tabs / startup / installed / alarms / commands / onConnect / onMessage）。 */
export function registerBackgroundEvents(
  handlers: BackgroundEventHandlers
): void {
  // MV3 SW 录制期保活通道：接收 Offscreen 周期心跳，防止 30s 空闲终止丢失内存状态与待落盘队列
  const activeKeepalivePorts = new Set<chrome.runtime.Port>();
  chrome.runtime.onConnect?.addListener((port) => {
    if (port.name !== RECORDING_KEEPALIVE_PORT_NAME) return;
    activeKeepalivePorts.add(port);
    port.onMessage.addListener((msg: unknown) => {
      const payload = msg as { type?: string; sessionId?: string } | undefined;
      if (payload?.type === "keepalive-ping") {
        try {
          port.postMessage({
            type: "keepalive-pong",
            sessionId: payload.sessionId,
            ts: Date.now(),
          });
        } catch {
          activeKeepalivePorts.delete(port);
        }
      }
    });
    port.onDisconnect.addListener(() => {
      activeKeepalivePorts.delete(port);
    });
  });

  chrome.debugger.onEvent.addListener((source, method, params) => {
    handlers.handleDebuggerEvent(source, method, params);
  });

  // 调试器意外断开（导航/关闭等）：非停止流程中标记 cdp 异常并尝试重连恢复
  chrome.debugger.onDetach.addListener((source, reason) => {
    void handlers.handleDebuggerDetach(source, reason);
  });

  // 录制目标标签页被关闭：以系统指令停止对应会话
  chrome.tabs.onRemoved.addListener((tabId) => {
    void handlers.handleTabRemoved(tabId);
  });

  // 标签页导航完成（complete）后重注入采集脚本，恢复录制挂件与 CDP 连接
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    void handlers.handleTabUpdated(tabId, changeInfo);
  });

  chrome.runtime.onStartup.addListener(() => {
    void handlers.bootstrapPromise;
  });

  chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason !== "install") return;
    // 自动化测试环境隔离：E2E 构建标志或 WebDriver 驱动时直接跳过，防止抢占前台焦点打断测试
    if (Boolean(process.env.BUG_LENS_IS_E2E)) return;
    if (typeof navigator !== "undefined" && navigator.webdriver) return;
    void (async () => {
      // 自动化测试（Playwright E2E）通过 skipOnboardingGuide 标记跳过，避免打断测试
      const stored = (await chrome.storage.local
        .get("skipOnboardingGuide")
        .catch(() => ({}))) as { skipOnboardingGuide?: boolean };
      if (stored?.skipOnboardingGuide) return;
      await chrome.tabs
        .create({ url: ONBOARDING_PAGE_URL })
        .catch(() => undefined);
    })();
  });

  // 免维存储：定期清理过期会话（6 小时一次，比 24 小时更及时回收空间）
  chrome.alarms.create("bug-lens-storage-cleanup", { periodInMinutes: 6 * 60 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "bug-lens-storage-cleanup")
      void handlers.cleanupExpiredSessions();
  });

  // 全局快捷键分发：start-recording → 录屏，take-screenshot → 独立截图
  chrome.commands.onCommand.addListener((command) => {
    if (command === "start-recording") {
      void handlers.startRecordingViaShortcut();
    } else if (command === "take-screenshot") {
      void handlers.startScreenshotViaShortcut();
    }
  });

  // 消息路由中枢：承载 content script / popup / offscreen 的所有消息分发。
  chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    if (
      typeof raw === "object" &&
      raw !== null &&
      "target" in raw &&
      (raw as { target?: string }).target &&
      (raw as { target?: string }).target !== "background"
    ) {
      return; // 明确发往其他上下文（如 offscreen/content）的消息直接同步跳过，避免拦截异步响应
    }
    handlers.handleMessage(raw, sender).then(sendResponse);
    return true;
  });
}
