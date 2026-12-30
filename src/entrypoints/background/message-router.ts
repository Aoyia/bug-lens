import {
  isEnvelope,
  message,
  RECORDING_STATUSES,
  type ExportProgressPayload,
  type FrameworkProbeEntry,
  type RuntimeMessage,
} from "../../shared/protocol";
import { sanitizeText } from "../../domain/privacy-policy";
import { isMeaningfulFrameworkState } from "../../domain/framework-state-capture";
import { isTrackedTab } from "../../domain/session-admission";
import { loadLocaleDict, t } from "../../shared/i18n";
import { normalizeIdlePauseTimeoutMs } from "../../shared/recording-defaults";
import { validateStorageHealthUpdate } from "../../storage/storage-health-coordinator";
import { runMainWorldFrameworkProbe } from "../../screenshot/probes/main-world-probe";
import { runMainWorldFrameworkStateProbe } from "./main-world-framework-state-probe";
import { getEpochTimestampMs } from "../../export/export-trace";
import type { BackgroundContext } from "./context";
import type { SessionLifecycle } from "./lifecycle";
import type { ScreenshotService } from "./screenshot";

function emitContentExportProgress(
  tabId: number | undefined,
  payload: ExportProgressPayload
): void {
  if (
    typeof tabId !== "number" ||
    typeof chrome === "undefined" ||
    typeof chrome.tabs?.sendMessage !== "function"
  ) {
    return;
  }
  try {
    void chrome.tabs
      .sendMessage(
        tabId,
        message(
          "content/export-progress",
          payload,
          payload.sessionId,
          "content"
        )
      )
      .catch(() => undefined);
  } catch {
    // 进度通知属于尽力而为，任何同步异常都不能影响导出主流程
  }
}

/** 查询真实宿主平台信息，在无 API 或调用异常时优雅降级返回 unknown / null。 */
async function queryHostPlatformInfo(): Promise<{
  ok: true;
  os: string;
  isMac: boolean | null;
}> {
  try {
    const getPlatformInfo =
      typeof chrome !== "undefined"
        ? chrome.runtime?.getPlatformInfo
        : undefined;
    if (typeof getPlatformInfo !== "function") {
      return { ok: true, os: "unknown", isMac: null };
    }
    const info = await getPlatformInfo();
    const os = typeof info?.os === "string" && info.os ? info.os : "unknown";
    return {
      ok: true,
      os,
      isMac: os === "unknown" ? null : os === "mac",
    };
  } catch {
    return { ok: true, os: "unknown", isMac: null };
  }
}

function isPreviewTabForSession(
  tabUrl: string | undefined,
  previewBaseUrl: string,
  sessionId: string
): boolean {
  if (!tabUrl || !tabUrl.startsWith(previewBaseUrl)) return false;
  try {
    return new URL(tabUrl).searchParams.get("sessionId") === sessionId;
  } catch {
    return false;
  }
}

function buildDownloadFilenamePattern(filename: string): RegExp {
  const extMatch = filename.match(/\.([a-zA-Z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : "";
  const base = ext ? filename.slice(0, -(ext.length + 1)) : filename;
  const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedExt = ext.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 严格边界正则：匹配字符串开头或路径分隔符后接完整 base 名称，兼容消重后缀 (1)
  return new RegExp(
    `(?:^|[\\/\\\\])${escapedBase}(?: \\(\\d+\\))?${escapedExt ? "\\." + escapedExt : ""}$`,
    "i"
  );
}

/**
 * 关联页面端原生触发的下载任务：
 * 优先监听 chrome.downloads.onCreated / onChanged 事件实现零等待即时命中，
 * 并结合首次即查 + 低频兜底兼容未暴露事件监听器的测试桩环境。
 */
async function findMatchingDownloadId(
  filename: string,
  claimedDownloadIds: Set<number>,
  maxWaitMs = 1500
): Promise<number | undefined> {
  if (
    typeof chrome === "undefined" ||
    typeof chrome.downloads?.search !== "function"
  ) {
    return undefined;
  }
  const pattern = buildDownloadFilenamePattern(filename);
  const searchStartTime = Date.now() - 15_000;

  const matchesItem = (item: chrome.downloads.DownloadItem): boolean => {
    if (item.state === "interrupted") return false;
    if (claimedDownloadIds.has(item.id)) return false;
    const parsedTime = item.startTime ? Date.parse(item.startTime) : Date.now();
    const startTimeMs = Number.isFinite(parsedTime) ? parsedTime : Date.now();
    if (startTimeMs < searchStartTime) return false;
    return Boolean(item.filename && pattern.test(item.filename));
  };

  const searchOnce = (): Promise<number | undefined> =>
    new Promise((resolve) => {
      chrome.downloads.search({ orderBy: ["-startTime"], limit: 10 }, (res) => {
        const match = (res || []).find(matchesItem);
        resolve(match?.id);
      });
    });

  const immediate = await searchOnce();
  if (immediate != null) return immediate;

  const onCreated = chrome.downloads.onCreated;
  const onChanged = chrome.downloads.onChanged;
  const hasEventSource =
    typeof onCreated?.addListener === "function" ||
    typeof onChanged?.addListener === "function";

  if (!hasEventSource) {
    // 测试桩无事件源时采用低频兜底（最多 2 次，间隔 250ms），取代原先 15 次 100ms 紧轮询
    for (let i = 0; i < 2; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const found = await searchOnce();
      if (found != null) return found;
    }
    return undefined;
  }

  return await new Promise<number | undefined>((resolve) => {
    let settled = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let fallbackInterval: ReturnType<typeof setInterval> | undefined;

    const cleanup = () => {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      if (fallbackInterval !== undefined) clearInterval(fallbackInterval);
      if (createdListener && onCreated?.removeListener) {
        try {
          onCreated.removeListener(createdListener);
        } catch {}
      }
      if (changedListener && onChanged?.removeListener) {
        try {
          onChanged.removeListener(changedListener);
        } catch {}
      }
    };

    const finish = (id: number | undefined) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(id);
    };

    const createdListener =
      typeof onCreated?.addListener === "function"
        ? (item: chrome.downloads.DownloadItem) => {
            if (matchesItem(item)) finish(item.id);
          }
        : undefined;

    const changedListener =
      typeof onChanged?.addListener === "function"
        ? (delta: chrome.downloads.DownloadDelta) => {
            if (claimedDownloadIds.has(delta.id)) return;
            if (delta.state?.current === "interrupted") return;
            const currentName = delta.filename?.current;
            if (currentName && pattern.test(currentName)) {
              finish(delta.id);
              return;
            }
            if (delta.state?.current === "complete") {
              void searchOnce().then((id) => {
                if (id != null) finish(id);
              });
            }
          }
        : undefined;

    if (createdListener) {
      try {
        onCreated!.addListener(createdListener);
      } catch {}
    }
    if (changedListener) {
      try {
        onChanged!.addListener(changedListener);
      } catch {}
    }

    // 挂载监听后再查一次，消除初查与挂监听之间的时间窗竞态
    void searchOnce().then((id) => {
      if (id != null) finish(id);
    });

    // 500ms 低频兜底，确保极端情况下不错过已落盘但未推事件的条目
    fallbackInterval = setInterval(() => {
      void searchOnce().then((id) => {
        if (id != null) finish(id);
      });
    }, 500);

    deadlineTimer = setTimeout(() => finish(undefined), maxWaitMs);
  });
}

/** 消息路由服务：承载 content script / popup / offscreen 的所有消息分发。 */
export interface MessageRouter {
  handle(raw: unknown, sender: chrome.runtime.MessageSender): Promise<unknown>;
}

export function createMessageRouter(
  ctx: BackgroundContext,
  services: {
    lifecycle: SessionLifecycle;
    screenshot: ScreenshotService;
    bootstrapPromise: Promise<void>;
  }
): MessageRouter {
  const { db, streamHealthMonitor, interactionCapture, issueSceneCapture } =
    ctx;
  const { lifecycle, screenshot, bootstrapPromise } = services;
  const claimedDownloadIds = new Set<number>();
  const lastDirectActivityPingByTab = new Map<number, number>();
  function trackClaimedDownloadId(id: number): void {
    claimedDownloadIds.add(id);
    if (claimedDownloadIds.size > 200) {
      const oldest = claimedDownloadIds.values().next().value;
      if (oldest !== undefined) {
        claimedDownloadIds.delete(oldest);
      }
    }
  }
  function forwardActivityPingToTopFrame(
    tabId: number,
    timestamp: number
  ): void {
    void chrome.tabs
      .sendMessage(
        tabId,
        message("content/activity-ping", { timestamp }, undefined, "content"),
        { frameId: 0 }
      )
      .catch(() => undefined);
  }

  /** 消息路由中枢：承载 content script / popup / offscreen 的所有消息分发。 */
  async function handleMessage(
    raw: unknown,
    sender: chrome.runtime.MessageSender
  ): Promise<unknown> {
    if (!isEnvelope(raw)) return undefined;
    const incoming = raw as RuntimeMessage;
    if (incoming.target && incoming.target !== "background") return undefined;

    try {
      // offscreen 上报存储写入结果：据此更新存储健康流，预算拒写/近限时顺带清理过期会话
      if (incoming.type === "offscreen/storage-state") {
        const active = await db.getActiveSession();
        const valid = validateStorageHealthUpdate({
          senderUrl: sender.url,
          expectedOffscreenUrl: chrome.runtime.getURL("offscreen.html"),
          incomingSessionId: incoming.payload.sessionId,
          currentActiveSessionId: active?.id,
        });
        if (valid) {
          if (!incoming.payload.stored) {
            streamHealthMonitor.updateStream("storage", "failed");
            // 免维存储：写入被预算拒绝时立即回收过期会话，尽量不打断录制
            void db
              .cleanupExpiredSessions()
              .catch((error) =>
                console.warn(
                  `[Bug Lens] 存储拒写后的自动清理失败：${String(error)}`
                )
              );
          } else if (incoming.payload.limitReached) {
            streamHealthMonitor.updateStream("storage", "disrupted");
            void db
              .cleanupExpiredSessions()
              .catch((error) =>
                console.warn(
                  `[Bug Lens] 存储近限后的自动清理失败：${String(error)}`
                )
              );
          } else {
            streamHealthMonitor.updateStream("storage", "ok");
          }
        }
        return { ok: true };
      }
      // offscreen 上报媒体录制状态：错误时落 MEDIA_RECORDER_FAILED 问题并更新媒体健康流
      if (incoming.type === "offscreen/media-state") {
        const activeSession = await db.getActiveSession();
        const validSender =
          sender.url === chrome.runtime.getURL("offscreen.html");
        if (
          activeSession &&
          activeSession.id === incoming.payload.sessionId &&
          validSender
        ) {
          if (incoming.payload.state === "error") {
            const isFatal =
              incoming.payload.error?.includes(
                "SESSION_STORAGE_LIMIT_REACHED"
              ) || incoming.payload.error?.includes("FATAL");
            await ctx.applySessionEvent(activeSession.id, {
              type: "capture-issue",
              issue: ctx.issue(
                "MEDIA_RECORDER_FAILED",
                sanitizeText(
                  incoming.payload.error ?? t("mediaRecorderFailed"),
                  activeSession.options.privacyMode
                ),
                "media",
                false
              ),
            });
            streamHealthMonitor.updateStream(
              "media",
              isFatal ? "failed" : "disrupted"
            );
            if (
              incoming.payload.error?.includes("SESSION_STORAGE_LIMIT_REACHED")
            ) {
              streamHealthMonitor.updateStream("storage", "failed");
            }
          }
        }
        return { ok: true };
      }
      if (incoming.type === "offscreen/export-progress") {
        const validSender =
          sender.url === chrome.runtime.getURL("offscreen.html");
        if (validSender && typeof incoming.payload.originTabId === "number") {
          const { originTabId, ...progress } = incoming.payload;
          emitContentExportProgress(originTabId, progress);
        }
        return { ok: true };
      }
      await bootstrapPromise;
      switch (incoming.type) {
        // 启动新录制会话
        case "session/start":
          // 截图与视频录制互斥：截图 overlay 打开时拒绝启动录制
          if (ctx.isScreenshotOverlayOpen.get())
            throw new Error(t("cannotStartWhileScreenshotActive"));
          return {
            ok: true,
            session: await lifecycle.start(incoming.payload),
          };
        // 停止当前录制（commandId 保证幂等）
        case "session/stop": {
          const bgReceivedEpochMs = getEpochTimestampMs();
          const traceContext = incoming.payload.traceContext;
          if (traceContext?.stage1) {
            traceContext.stage1.bgReceivedEpochMs = bgReceivedEpochMs;
            const sendEpoch = traceContext.stage1.sendEpochMs;
            const ipcDuration =
              typeof sendEpoch === "number" && Number.isFinite(sendEpoch)
                ? Math.max(0, bgReceivedEpochMs - sendEpoch)
                : 0;
            traceContext.stage1.ipcDispatchDurationMs = ipcDuration;
            traceContext.stage1.totalDurationMs =
              (traceContext.stage1.clickResponseDurationMs ?? 0) +
              (traceContext.stage1.uiFreezeDurationMs ?? 0) +
              ipcDuration;
          }
          return {
            ok: true,
            session: await lifecycle.stop(
              incoming.payload.commandId,
              incoming.payload.autoExport,
              incoming.payload.discard,
              incoming.payload.silentExport,
              incoming.payload.traceStartMs,
              traceContext,
              incoming.payload.pausedDurationMs,
              incoming.payload.exportMode,
              sender.tab?.id
            ),
          };
        }
        // 查询当前活动会话
        case "session/status":
          return { ok: true, session: await db.getActiveSession() };
        // 按查询条件列出历史会话
        case "session/list":
          return {
            ok: true,
            sessions: await db.listSessionOverviews(incoming.payload.query),
          };
        // 重命名会话自定义标题
        case "session/rename": {
          const rawTitle = incoming.payload.title ?? "";
          const sanitized = sanitizeText(rawTitle, "safe", 256).trim();
          const session = await db.updateSession(
            incoming.payload.sessionId,
            (current) => ({
              ...current,
              customTitle: sanitized || undefined,
            })
          );
          return { ok: true, session };
        }
        // 删除历史会话（正在录制的活动会话拒绝删除）
        case "session/delete": {
          const active = await db.getActiveSession();
          if (active?.id === incoming.payload.sessionId)
            throw new Error(t("cannotDeleteActiveRecording"));
          return {
            ok: true,
            deleted: await db.deleteSession(incoming.payload.sessionId),
          };
        }
        // 续录中断会话
        case "session/resume":
          return {
            ok: true,
            session: await lifecycle.continueInterrupted(
              incoming.payload.sessionId,
              incoming.payload.commandId
            ),
          };
        // 查询存储概览（用量与预算）
        case "storage/get":
          return { ok: true, storage: await db.getStorageOverview() };
        // 更新存储策略
        case "storage/update":
          return {
            ok: true,
            policy: await db.saveStoragePolicy(incoming.payload.policy),
          };
        // 立即清理过期会话
        case "storage/cleanup":
          return {
            ok: true,
            deletedSessionIds: await db.cleanupExpiredSessions(),
          };
        // 清空全部历史数据
        case "storage/clear-all":
          return {
            ok: true,
            deletedSessionIds: await db.clearAllHistory(),
          };
        // 直接打开指定会话的 preview 页（同一会话已打开则复用并激活）
        case "session/open-preview": {
          const sessionId =
            typeof incoming.payload?.sessionId === "string"
              ? incoming.payload.sessionId.trim()
              : "";
          if (!sessionId) {
            return { ok: false, error: "MISSING_SESSION_ID" };
          }
          const query = new URLSearchParams({ sessionId });
          if (incoming.payload.fromStopExport) {
            query.set("fromStopExport", "1");
          }
          if (incoming.payload.exportMode) {
            query.set("exportMode", incoming.payload.exportMode);
          }
          const previewBaseUrl = chrome.runtime.getURL("preview.html");
          const previewUrl = `${previewBaseUrl}?${query.toString()}`;
          const tabs = await chrome.tabs.query({}).catch(() => []);
          const existingTab = tabs.find((tab) =>
            isPreviewTabForSession(tab.url, previewBaseUrl, sessionId)
          );
          let activated = false;
          if (existingTab && typeof existingTab.id === "number") {
            activated = await Promise.resolve(
              chrome.tabs.update?.(existingTab.id, { active: true })
            )
              .then(() => true)
              .catch(() => false);
            if (activated && typeof existingTab.windowId === "number") {
              await Promise.resolve(
                chrome.windows?.update?.(existingTab.windowId, {
                  focused: true,
                })
              ).catch(() => undefined);
            }
          }
          if (!activated) {
            const opened = await chrome.tabs
              .create({ url: previewUrl })
              .then(() => true)
              .catch(async () =>
                chrome.windows
                  ?.create?.({ url: previewUrl })
                  .then(() => true)
                  .catch(() => false)
              );
            if (!opened) {
              return { ok: false, error: "OPEN_PREVIEW_FAILED" };
            }
          }
          return { ok: true };
        }
        case "session/add-tab": {
          const tabId = incoming.payload.tabId;
          const targets = (await ctx.multiTabManager?.addTab(tabId)) ?? [];
          return { ok: true, tabId, targets };
        }
        case "session/remove-tab": {
          const tabId = incoming.payload.tabId;
          const targets = (await ctx.multiTabManager?.removeTab(tabId)) ?? [];
          return { ok: true, tabId, targets };
        }
        // content script 握手：校验归属后下发会话上下文（nonce/隐私模式/健康度），并回填环境信息
        case "content/hello": {
          const session = await db.getActiveSession();
          let isSenderTab = isTrackedTab(session, sender.tab?.id, (id) =>
            Boolean(ctx.multiTabManager?.hasTab(id))
          );

          // 若当前有活动录制会话且启用了自动纳管，来自普通网页的握手自动纳入纳管
          if (
            !isSenderTab &&
            session &&
            RECORDING_STATUSES.includes(session.status) &&
            session.options.autoTrackDerivedTabs !== false &&
            typeof sender.tab?.id === "number" &&
            incoming.payload.url &&
            (incoming.payload.url.startsWith("http://") ||
              incoming.payload.url.startsWith("https://"))
          ) {
            try {
              await ctx.multiTabManager?.addTab(sender.tab.id);
              isSenderTab = true;
            } catch {
              // 容错处理
            }
          }

          const allowed = Boolean(
            session &&
            RECORDING_STATUSES.includes(session.status) &&
            isSenderTab
          );
          // 环境信息由页面主帧自动附带，无需用户手动填写
          if (
            allowed &&
            incoming.payload.environment &&
            !session!.target.environment
          ) {
            await db.updateSession(session!.id, (current) => ({
              ...current,
              target: {
                ...current.target,
                environment: incoming.payload.environment,
              },
            }));
          }
          return {
            ok: true,
            active: allowed,
            sessionId: allowed ? session?.id : undefined,
            nonce: allowed ? session?.nonce : undefined,
            frameId: sender.frameId ?? 0,
            startedAtEpochMs: allowed
              ? (session?.timeline.startedAtEpochMs ??
                session?.timeline.createdAtEpochMs)
              : undefined,
            privacyMode: allowed ? session?.options.privacyMode : undefined,
            captureFrameworkState: allowed
              ? session?.options.captureFrameworkState
              : undefined,
            captureCircleGesture: allowed
              ? session?.options.captureCircleGesture !== false
              : undefined,
            idlePauseTimeoutMs: allowed
              ? normalizeIdlePauseTimeoutMs(session?.options.idlePauseTimeoutMs)
              : undefined,
            health: allowed ? streamHealthMonitor.getHealth() : undefined,
            isPaused: allowed ? Boolean(session?.timeline.isPaused) : undefined,
            pausedDurationMs: allowed
              ? (session?.timeline.pausedDurationMs ?? 0)
              : undefined,
            pausedAtEpochMs:
              allowed && session?.timeline.isPaused
                ? session?.timeline.pausedAtEpochMs
                : undefined,
          };
        }
        // content script 上报截图 overlay 开合状态，用于与视频录制互斥
        case "content/screenshot-overlay-state": {
          ctx.isScreenshotOverlayOpen.set(Boolean(incoming.payload.open));
          return { ok: true };
        }
        case "i18n/get-dict": {
          const dict = await loadLocaleDict(incoming.payload.locale);
          return { ok: true, dict };
        }
        // 查询扩展宿主操作系统平台（不受 DevTools 设备模拟改写 navigator.platform 影响）
        case "runtime/host-platform": {
          return await queryHostPlatformInfo();
        }
        // content script 子 iframe 活跃心跳：转发给顶层主帧（frameId: 0）刷新闲置监测倒计时
        case "content/activity-ping": {
          if (sender.tab?.id) {
            const now = incoming.payload?.timestamp ?? Date.now();
            lastDirectActivityPingByTab.set(sender.tab.id, Date.now());
            if (lastDirectActivityPingByTab.size > 100) {
              const oldestTab = lastDirectActivityPingByTab.keys().next().value;
              if (oldestTab !== undefined) {
                lastDirectActivityPingByTab.delete(oldestTab);
              }
            }
            forwardActivityPingToTopFrame(sender.tab.id, now);
          }
          return { ok: true };
        }
        // content script 闲置自动暂停/恢复同步：实时更新会话 timeline 中的暂停态与时长；
        // 若当前会话已停止/不存在，主动向发送方标签页下发 content/reset 触发自愈卸载。
        case "recording/pause-state": {
          const active = await db.getActiveSession();
          const isValidActive = Boolean(
            active &&
            active.id === incoming.payload.sessionId &&
            RECORDING_STATUSES.includes(active.status)
          );
          if (!isValidActive) {
            if (typeof sender.tab?.id === "number") {
              void chrome.tabs
                .sendMessage(sender.tab.id, message("content/reset", {}))
                .catch(() => undefined);
            }
            return { ok: true, active: false };
          }
          // tabCapture 会强制被采集的后台主标签页保持 document.visibilityState === "visible"，
          // 因此必须在 Background 侧拦截非活动标签页上报的闲置暂停，避免干扰前台副标签页。
          if (incoming.payload.isPaused && sender.tab?.active === false) {
            return { ok: true, active: true, ignored: true };
          }
          await lifecycle.updatePauseState(
            incoming.payload.sessionId,
            incoming.payload.isPaused,
            incoming.payload.pausedDurationMs,
            incoming.payload.atEpochMs
          );
          return { ok: true, active: true };
        }
        // 主录制标签页顶层视口尺寸/朝向变化：实时转发给 offscreen 视频裁剪 Worker 刷新居中适配参数
        case "recording/viewport-changed": {
          const active = await db.getActiveSession();
          const isValidPrimaryTopFrame = Boolean(
            active &&
            active.id === incoming.payload.sessionId &&
            active.nonce === incoming.payload.nonce &&
            RECORDING_STATUSES.includes(active.status) &&
            sender.tab?.id === active.target.tabId &&
            (sender.frameId === undefined || sender.frameId === 0)
          );
          if (isValidPrimaryTopFrame) {
            void chrome.runtime
              .sendMessage(
                message(
                  "offscreen/update-viewport",
                  {
                    sessionId: active!.id,
                    width: incoming.payload.width,
                    height: incoming.payload.height,
                    devicePixelRatio: incoming.payload.devicePixelRatio,
                    ...(typeof sender.tab?.width === "number" &&
                    typeof sender.tab?.height === "number" &&
                    sender.tab.width > 0 &&
                    sender.tab.height > 0
                      ? {
                          tabWidth: sender.tab.width,
                          tabHeight: sender.tab.height,
                        }
                      : {}),
                  },
                  active!.id,
                  "offscreen"
                )
              )
              .catch(() => undefined);
          }
          return { ok: true };
        }
        // content script 上报框架状态快照（在存储预算内写入）
        case "framework/state": {
          const state = incoming.payload.state;
          const session = await db.getActiveSession();
          const isTargetTab = isTrackedTab(session, sender.tab?.id);
          const valid =
            session &&
            state.sessionId === session.id &&
            RECORDING_STATUSES.includes(session.status) &&
            isTargetTab;
          if (!valid) return { ok: true, stored: false };
          if (sender.frameId !== undefined) {
            state.page = {
              ...(state.page || {}),
              frameId: sender.frameId,
            };
          }
          if (
            (!state.snapshot || !state.globalState) &&
            typeof sender.tab?.id === "number" &&
            typeof chrome !== "undefined" &&
            typeof chrome.scripting?.executeScript === "function"
          ) {
            try {
              const target: chrome.scripting.InjectionTarget =
                sender.frameId !== undefined
                  ? { tabId: sender.tab.id, frameIds: [sender.frameId] }
                  : { tabId: sender.tab.id };
              const injected = await chrome.scripting.executeScript({
                target,
                world: "MAIN",
                func: runMainWorldFrameworkStateProbe,
              });
              const mainResult = injected?.[0]?.result as
                | {
                    snapshot?: typeof state.snapshot;
                    globalState?: typeof state.globalState;
                  }
                | undefined;
              if (mainResult && typeof mainResult === "object") {
                if (!state.snapshot && mainResult.snapshot) {
                  state.snapshot = mainResult.snapshot;
                }
                if (!state.globalState && mainResult.globalState) {
                  state.globalState = mainResult.globalState;
                }
              }
            } catch {
              // 受限页面或无 host 权限时静默降级，保留隔离世界已采到的 webStorage 等字段
            }
          }
          if (
            incoming.payload.requireMeaningful === true &&
            !isMeaningfulFrameworkState(state)
          ) {
            return { ok: true, stored: false };
          }
          const result = await db.saveFrameworkStateWithinBudget(state);
          return { ok: true, stored: result.stored };
        }
        // 交互候选/确认：转交 interactionCapture 落库（含截图采集决策）
        // 消除子 iframe 冗余 IPC：candidate 阶段不再重复转发 activity-ping；
        // confirmed 阶段仅在 1500ms 内未收到同 Tab 直接 activity-ping 时才补发一次至顶层主帧。
        case "interaction/candidate":
        case "interaction/confirmed":
          if (
            incoming.type === "interaction/confirmed" &&
            sender.tab?.id &&
            sender.frameId &&
            sender.frameId > 0
          ) {
            const lastPingAt = lastDirectActivityPingByTab.get(sender.tab.id);
            if (lastPingAt === undefined || Date.now() - lastPingAt >= 1500) {
              forwardActivityPingToTopFrame(sender.tab.id, Date.now());
            }
          }
          await interactionCapture.handle(incoming.payload.interaction, sender);
          return { ok: true };
        // 交互取消：撤销候选/已确认记录
        case "interaction/cancelled":
          await interactionCapture.cancel(
            incoming.payload.interactionId,
            incoming.payload.interaction,
            incoming.sessionId,
            sender
          );
          return { ok: true };
        case "interaction/update-circle-bounds":
          await interactionCapture.updateCircleBounds(
            incoming.payload,
            incoming.sessionId,
            sender
          );
          return { ok: true };
        // 候选交互升级为已确认
        case "interaction/upgrade":
          await interactionCapture.upgrade(
            incoming.payload.interactionId,
            incoming.payload.kind
          );
          return { ok: true };
        // 问题现场采集：截图+DOM 快照落库，并累计质量增量
        case "issue-scene/capture": {
          const result = await issueSceneCapture.capture(
            incoming.payload,
            sender
          );
          await ctx.applySessionEvent(result.scene.sessionId, {
            type: "quality-delta",
            delta: {
              issueSceneCount: 1,
              partialIssueSceneCount:
                result.scene.status === "partial" ||
                result.scene.status === "failed"
                  ? 1
                  : 0,
            },
          });
          return {
            ok: true,
            scene: result.scene,
            dataUrl: result.dataUrl,
          };
        }
        // 问题现场提交定稿；stopAfterCommit 时自动停止录制
        case "issue-scene/commit": {
          const scene = await issueSceneCapture.commit(
            incoming.payload,
            sender
          );
          if (scene.sourceInteractionId) {
            await interactionCapture
              .supersede(scene.sessionId, scene.sourceInteractionId)
              .catch(() => undefined);
          }
          if (incoming.payload.stopAfterCommit)
            void lifecycle.stop(`issue-scene:${scene.id}`);
          return { ok: true, scene };
        }
        // 取消未提交的问题现场
        case "issue-scene/cancel": {
          await issueSceneCapture.cancel(
            incoming.payload.issueSceneId,
            incoming.payload.nonce,
            sender
          );
          return { ok: true };
        }
        // 触发独立截图：定位目标标签页后走 triggerScreenshotInTab（互斥校验在其中）
        case "screenshot/trigger": {
          const targetTabId = incoming.payload?.tabId || sender.tab?.id;
          if (!targetTabId) {
            const [activeTab] = await chrome.tabs.query({
              active: true,
              currentWindow: true,
            });
            if (activeTab?.id && activeTab.windowId !== undefined) {
              await screenshot.triggerInTab(activeTab.id, activeTab.windowId);
            }
          } else {
            const tab = await chrome.tabs.get(targetTabId).catch(() => null);
            if (tab?.id && tab.windowId !== undefined) {
              await screenshot.triggerInTab(tab.id, tab.windowId);
            }
          }
          return { ok: true };
        }
        case "screenshot/download": {
          // content script 触发原生下载后，由 background 关联下载任务并解析真实落盘绝对路径。
          // 若未能查到页面触发的任务，则作为兜底由 background 发起。
          const { dataUrl, filename } = incoming.payload;
          let downloadId: number | undefined;

          if (filename && typeof chrome.downloads?.search === "function") {
            const matchedId = await findMatchingDownloadId(
              filename,
              claimedDownloadIds
            );
            if (matchedId != null) {
              downloadId = matchedId;
              trackClaimedDownloadId(matchedId);
            }
          }

          if (downloadId == null) {
            if (!dataUrl) {
              return { ok: false, needsFallback: true };
            }
            try {
              downloadId = await chrome.downloads.download({
                url: dataUrl,
                filename,
                saveAs: false,
              });
              if (downloadId != null) {
                trackClaimedDownloadId(downloadId);
              }
            } catch (dlErr) {
              console.warn(
                "[Bug Lens] Background fallback download error:",
                dlErr
              );
            }
          }

          const absolutePath =
            downloadId != null
              ? await ctx.resolveDownloadedFilePath(downloadId)
              : undefined;
          return { ok: true, downloadId, absolutePath };
        }
        case "screenshot/framework-probe": {
          // content script 处于隔离世界，读不到页面框架挂在 DOM 元素上的
          // __vue__/__reactFiber$ 等 expando 属性：由 background 以
          // world: "MAIN" 注入自包含探针到页面主世界读取组件链。
          const { probeIds, allFrames } = incoming.payload as {
            probeIds?: string[];
            allFrames?: boolean;
          };
          const tabId = sender.tab?.id;
          if (!tabId || !Array.isArray(probeIds) || probeIds.length === 0) {
            return { ok: true, results: {} };
          }
          const target: chrome.scripting.InjectionTarget = allFrames
            ? { tabId, allFrames: true }
            : { tabId, frameIds: [sender.frameId ?? 0] };
          const injected = await chrome.scripting.executeScript({
            target,
            world: "MAIN",
            func: runMainWorldFrameworkProbe,
            args: [probeIds],
          });
          const results: Record<string, FrameworkProbeEntry | null> = {};
          for (const frame of injected) {
            if (frame.result && typeof frame.result === "object") {
              Object.assign(results, frame.result);
            }
          }
          return { ok: true, results };
        }
        // 查询选中元素的样式来源（经 CDP 读 CSSOM）
        case "screenshot/style-source": {
          const tabId = sender.tab?.id;
          const { selectors } = incoming.payload || {};
          if (!tabId) {
            return { ok: true, sources: [] };
          }
          const { fetchStyleSourceInfoWithCDP } =
            await import("../../screenshot/probes/cdp-style-source");
          const sources = await fetchStyleSourceInfoWithCDP(tabId, selectors);
          return { ok: true, sources };
        }
        default:
          return { ok: false, error: "UNSUPPORTED_MESSAGE" };
      }
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }

  return { handle: handleMessage };
}
