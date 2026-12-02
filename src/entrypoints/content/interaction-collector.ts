import { isEnvelope, message } from "../../shared/protocol";
import {
  initI18nPreference,
  onLanguagePreferenceChange,
  t,
} from "../../shared/i18n";
import {
  copyTextToClipboard,
  copyRichTextToClipboard,
} from "../../shared/clipboard";
import {
  incrementPromptCopyCount,
  recordTaskProfile,
} from "../../diagnostics/diagnostics-store";
import {
  captureFrameworkState,
  isMeaningfulFrameworkState,
} from "../../domain/framework-state-capture";
import { captureEnvironment } from "../../domain/environment-capture";
import { getSilentExportFailure } from "../../domain/silent-export";
import { consumeStage2OnboardingToast } from "../../domain/quick-export-guide";
import { DEFAULT_APP_SETTINGS, loadAppSettings } from "../../shared/settings";
import type {
  ExpectedStatement,
  FrameworkStateTrigger,
} from "../../shared/protocol";
import {
  RecordingWidget,
  type WidgetCallbacks,
} from "./collector/recording-widget";
import { SelectionOverlay } from "./collector/selection-overlay";
import { IssueEditor } from "./collector/issue-editor";
import { ExpectedCaptureCard } from "./collector/expected-capture-card";
import { DomObserver } from "./collector/dom-observer";
import { InactivityMonitor } from "./collector/inactivity-monitor";
import { recentErrorsTracker } from "../../screenshot/probes/recent-errors-tracker";
import { DevProfiler } from "../../shared/dev-profiler";
import {
  buildExportPipelineDashboard,
  createExportTraceContext,
  getEpochTimestampMs,
  type Stage6Metrics,
} from "../../export/export-trace";
import { ensureErrorsTrackerStarted } from "./content-bridge";
import { IframeActivityReporter } from "./collector/iframe-activity-reporter";
import { initFrameGeometryBridge } from "./collector/frame-geometry";

type ContentSession = {
  sessionId: string;
  nonce: string;
  startedAtEpochMs?: number;
  privacyMode: "safe" | "strict" | "raw";
  captureFrameworkState?: boolean;
  frameId?: number;
};

function normalizePrivacyMode(mode?: string): "safe" | "strict" | "raw" {
  if (mode === "raw") return "raw";
  if (mode === "strict") return "strict";
  return "safe";
}
type ContentController = {
  refresh: (next: ContentSession | undefined) => void;
};

/**
 * 同步客户端平台回退检测（用于不阻塞构造时的初始快捷键展示）。
 * 在 DevTools 移动端模拟模式下 navigator.platform/userAgent 会被改写，
 * 需要随后异步向 background 查询 chrome.runtime.getPlatformInfo() 进行校正。
 */
export function detectClientIsMac(): boolean {
  return (
    typeof navigator !== "undefined" &&
    Boolean(
      /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform || navigator.userAgent)
    )
  );
}

export type HostPlatformResponse = {
  ok?: boolean;
  os?: string;
  isMac?: boolean | null;
};

/**
 * 创建宿主平台单次查询解析器（带单次缓存，避免反复向 background 发消息）。
 * 当 chrome.runtime.sendMessage 不可用、异常或返回 isMac: null 时返回 undefined 以保持回退值。
 */
export function createHostPlatformResolver(
  sendMessage?: (msg: unknown) => Promise<unknown>
): {
  getCached(): boolean | undefined;
  resolveOnce(): Promise<boolean | undefined>;
} {
  let cachedIsMac: boolean | undefined;
  let pendingPromise: Promise<boolean | undefined> | undefined;

  return {
    getCached(): boolean | undefined {
      return cachedIsMac;
    },
    resolveOnce(): Promise<boolean | undefined> {
      if (cachedIsMac !== undefined) {
        return Promise.resolve(cachedIsMac);
      }
      if (pendingPromise) {
        return pendingPromise;
      }
      const sender =
        sendMessage ??
        (typeof chrome !== "undefined" &&
        typeof chrome.runtime?.sendMessage === "function"
          ? (msg: unknown) => chrome.runtime.sendMessage(msg)
          : undefined);
      if (!sender) {
        return Promise.resolve(undefined);
      }
      pendingPromise = Promise.resolve()
        .then(() =>
          sender(message("runtime/host-platform", {}, undefined, "background"))
        )
        .then((res) => {
          const typed = res as HostPlatformResponse | null | undefined;
          if (typeof typed?.isMac === "boolean") {
            cachedIsMac = typed.isMac;
            return cachedIsMac;
          }
          return undefined;
        })
        .catch(() => undefined);
      return pendingPromise;
    },
  };
}

// window 全局挂载符号：标记已安装/当前会话/控制器入口，
// 供重复注入时幂等复用——检测到已有 CONTROLLER 即跳过重新初始化
declare global {
  interface Window {
    __WEB_BUG_RECORDER_INSTALLED__?: boolean;
    __WEB_BUG_RECORDER_SESSION__?: ContentSession;
    __WEB_BUG_RECORDER_CONTROLLER__?: ContentController;
  }
}

if (typeof window !== "undefined") {
  // 预先异步加载/初始化当前用户的语言偏好
  void initI18nPreference();

  const isTopFrame = window.top === window;

  // 启动几何通信桥（跨域 postMessage 视口与偏移传递）
  initFrameGeometryBridge();

  // 启动最近错误监听（幂等）与截图 overlay 消息桥（幂等）：
  // executeScript 重复注入会重新求值本脚本、重建模块单例，故委托 content-bridge
  // 用 window 标志跨注入去重，避免累积监听器 / 重复包装 console.error，
  // 否则多次截图后残留 window 拦截器（刷新/滚动永久失效）。
  ensureErrorsTrackerStarted(() => recentErrorsTracker.startListening());

  // 初始化宿主网页控制台与扩展 DevProfiler 的通信桥梁
  DevProfiler.initPageBridge();

  // 幂等重入：页面已存在本脚本安装的控制器（重复注入/多帧）时复用旧实例，
  // 仅重新握手同步会话，避免重复挂载 UI 与监听器
  const existingController = window.__WEB_BUG_RECORDER_CONTROLLER__;
  if (existingController) {
    void chrome.runtime
      .sendMessage(
        message("content/hello", {
          url: location.href,
          title: document.title,
          environment: captureEnvironment(),
        })
      )
      .then((response) => {
        existingController.refresh(
          response?.active && response.sessionId && response.nonce
            ? {
                sessionId: response.sessionId,
                nonce: response.nonce,
                frameId: response.frameId ?? (isTopFrame ? 0 : -1),
                startedAtEpochMs: response.startedAtEpochMs,
                privacyMode: normalizePrivacyMode(response.privacyMode),
                captureFrameworkState: Boolean(response.captureFrameworkState),
              }
            : undefined
        );
      })
      .catch(() => undefined);
  } else {
    window.__WEB_BUG_RECORDER_INSTALLED__ = true;
    let session: ContentSession | undefined;
    let cachedStartedAtEpochMs: number | undefined;
    /** 速记卡确认的期望，随 issue-scene/capture 透传，编辑器打开后清空。 */
    let pendingExpected: ExpectedStatement | undefined;

    let isMac = detectClientIsMac();
    const hostPlatformResolver = createHostPlatformResolver();

    // ─── Module Instances ───
    let mountedWidget: RecordingWidget | undefined;
    let editor: IssueEditor | undefined;
    let overlay: SelectionOverlay | undefined;
    let expectedCard: ExpectedCaptureCard | undefined;
    let monitor: InactivityMonitor | undefined;
    let isRemotePaused = false;
    let iframeReporter: IframeActivityReporter | undefined;
    let screenshotPollTimer: number | undefined;

    const clearScreenshotPolling = (): void => {
      if (screenshotPollTimer !== undefined) {
        window.clearInterval(screenshotPollTimer);
        screenshotPollTimer = undefined;
      }
    };

    const syncHostPlatform = (): void => {
      void hostPlatformResolver.resolveOnce().then((hostIsMac) => {
        if (typeof hostIsMac !== "boolean") return;
        isMac = hostIsMac;
        (
          mountedWidget as { setIsMac?: (v: boolean) => void } | undefined
        )?.setIsMac?.(hostIsMac);
      });
    };

    if (isTopFrame) {
      const widgetCallbacks: WidgetCallbacks & { isMac?: boolean } = {
        async onStop(clickInfo) {
          const t0EpochMs = clickInfo?.clickEpochMs ?? getEpochTimestampMs();
          const t0Perf = clickInfo?.clickTimestamp ?? performance.now();
          const clickResponseDurationMs = Math.max(
            0,
            performance.now() - t0Perf
          );
          const tFreezeStart = performance.now();
          widget.setSavingState(true);
          monitor?.stop();
          const uiFreezeDurationMs = performance.now() - tFreezeStart;

          const exportMode = clickInfo?.exportMode ?? "ai";
          const traceContext = createExportTraceContext(t0EpochMs);
          const tSendEpochMs = getEpochTimestampMs();
          traceContext.stage1 = {
            clickEpochMs: t0EpochMs,
            clickResponseDurationMs,
            uiFreezeDurationMs,
            sendEpochMs: tSendEpochMs,
            totalDurationMs: clickResponseDurationMs + uiFreezeDurationMs,
          };

          try {
            const res = await chrome.runtime.sendMessage(
              message("session/stop", {
                commandId: crypto.randomUUID(),
                // 结束即导出：直出证据包下载，不打开预览页（业务契约，勿改）
                silentExport: true,
                exportMode,
                traceStartMs: t0Perf,
                traceContext,
                pausedDurationMs: monitor?.getPausedDurationMs() ?? 0,
              })
            );
            const exportFailure = getSilentExportFailure(res, t("stopFailed"));
            if (exportFailure) {
              // 停止失败：会话仍存活，恢复挂件交互以便用户重试
              widget.setSavingState(false);
              widget.showToast(
                t("exportFailed", exportFailure),
                5_500,
                "error"
              );
              monitor?.start();

              if (DevProfiler.isEnabled()) {
                try {
                  const failureTrace =
                    res?.session?.silentExportResult?.traceContext ??
                    traceContext;
                  const failureDashboard = buildExportPipelineDashboard(
                    failureTrace,
                    getEpochTimestampMs(),
                    {
                      导出状态: "失败 (Failed)",
                      失败原因: exportFailure,
                      "会话 ID": session?.sessionId ?? "-",
                    }
                  );
                  DevProfiler.printExportDashboard(failureDashboard);
                } catch {
                  // 忽略调试输出异常
                }
              }
              return;
            }

            const appSettings = await loadAppSettings().catch(
              () => DEFAULT_APP_SETTINGS
            );
            const shouldAutoCopy =
              appSettings.workflow.autoCopyPrompt !== false;

            const clipboardStart = performance.now();
            const prompt = res?.session?.silentPrompt;
            const ticketHtml = res?.session?.silentTicketHtml;
            let copiedPrompt = false;
            if (prompt && shouldAutoCopy) {
              try {
                if (ticketHtml) {
                  await copyRichTextToClipboard({
                    html: ticketHtml,
                    text: prompt,
                  });
                } else {
                  await copyTextToClipboard(prompt);
                }
                copiedPrompt = true;
              } catch {
                // 忽略
              }
            }
            const clipboardWriteDurationMs = performance.now() - clipboardStart;
            if (copiedPrompt) {
              await incrementPromptCopyCount().catch(() => undefined);
            }

            const toastStart = performance.now();
            const targetSessionId =
              res?.session?.id ??
              (res?.session as { sessionId?: string })?.sessionId ??
              session?.sessionId;
            const effectiveExportMode =
              res?.session?.silentExportMode ?? exportMode;
            let openedStage1Preview = false;

            if (
              appSettings.workflow.stopAction === "preview" &&
              targetSessionId
            ) {
              try {
                const openRes = (await chrome.runtime.sendMessage(
                  message("session/open-preview", {
                    sessionId: targetSessionId,
                    fromStopExport: true,
                    exportMode: effectiveExportMode,
                  })
                )) as { ok?: boolean } | undefined;
                openedStage1Preview = Boolean(openRes?.ok);
              } catch {
                openedStage1Preview = false;
              }
            }

            if (!openedStage1Preview) {
              try {
                const isTicket = effectiveExportMode === "ticket";
                const showStage2Hint =
                  appSettings.workflow.stopAction === "silentExport"
                    ? await consumeStage2OnboardingToast().catch(() => false)
                    : false;
                const baseMsg = copiedPrompt
                  ? isTicket
                    ? t("exportSuccessTicketCopied")
                    : t("exportSuccessCopied")
                  : t("exportSuccessCanCopy");
                const successMsg = showStage2Hint
                  ? `${baseMsg}\n${t("stage2SilentExportToastHint")}`
                  : baseMsg;
                widget.showToast(
                  successMsg,
                  6000,
                  "normal",
                  targetSessionId
                    ? {
                        label: `${t("openPreview")} ↗`,
                        onClick: () => {
                          void chrome.runtime.sendMessage(
                            message("session/open-preview", {
                              sessionId: targetSessionId,
                            })
                          );
                        },
                      }
                    : undefined
                );
              } catch {
                // 忽略 Toast 展示异常
              }
            }
            const toastDurationMs = performance.now() - toastStart;

            // 导出完成并弹出 Toast 后，平滑卸载悬浮条并清理会话
            const teardownStart = performance.now();
            try {
              await widget.closeSmoothly();
            } catch {
              try {
                widget.unmount();
              } catch {
                // 忽略卸载异常
              }
            }
            refreshSession(undefined);
            const teardownDurationMs = performance.now() - teardownStart;

            const stage6Metrics: Stage6Metrics = {
              clipboardWriteDurationMs,
              toastDurationMs,
              teardownDurationMs,
              toastAndTeardownDurationMs: toastDurationMs + teardownDurationMs,
              totalDurationMs:
                clipboardWriteDurationMs + toastDurationMs + teardownDurationMs,
            };

            const returnedTrace =
              res?.session?.silentExportResult?.traceContext ?? traceContext;
            returnedTrace.stage6 = stage6Metrics;

            // 输出全流程结构化大盘（时间账本闭环 + 算法/IO看板 + 瀑布流）
            try {
              const dashboard = buildExportPipelineDashboard(
                returnedTrace,
                getEpochTimestampMs(),
                {
                  导出文件: res?.session?.silentExportResult?.filename ?? "-",
                  "会话 ID": session?.sessionId ?? "-",
                }
              );
              DevProfiler.printExportDashboard(dashboard);

              const resolvedSessionId =
                res?.session?.id ??
                (res?.session as { sessionId?: string })?.sessionId ??
                session?.sessionId;
              if (resolvedSessionId) {
                void recordTaskProfile({
                  id: resolvedSessionId,
                  taskType: "recording",
                  status: "success",
                  durationMs: res?.session?.timeline?.durationMs ?? 0,
                  pipelineWallClockMs: dashboard.totalWallClockMs,
                  breakdown: {
                    stage1_ipcDispatchMs: returnedTrace.stage1?.totalDurationMs,
                    stage2_cdpDrainMs: returnedTrace.stage2?.totalDurationMs,
                    stage3_assemblyMs: returnedTrace.stage3?.totalDurationMs,
                    stage3_idbReadMs: returnedTrace.stage3?.idbReadDurationMs,
                    stage3_sourceMapMs:
                      returnedTrace.stage3?.sourceMapDurationMs,
                    stage4_zipPackMs: returnedTrace.stage4?.totalDurationMs,
                    stage5_browserDownloadMs:
                      returnedTrace.stage5?.totalDurationMs,
                    stage6_feedbackMs: stage6Metrics.totalDurationMs,
                    unaccountedOverheadMs:
                      dashboard.ledger?.unaccountedOverheadMs,
                  },
                  exportTrace: returnedTrace,
                  exportDashboard: dashboard,
                }).catch(() => undefined);
              }

              const serverMetrics =
                res?.session?.silentExportResult?.e2eMetrics ?? [];
              if (serverMetrics.length > 0) {
                const allE2EMetrics = [
                  {
                    step: "1. 触发与 IPC 分发",
                    durationMs: returnedTrace.stage1?.totalDurationMs ?? 0,
                    note:
                      returnedTrace.stage1?.clickResponseDurationMs !==
                      undefined
                        ? `点击响应 ${returnedTrace.stage1.clickResponseDurationMs.toFixed(2)} ms, UI 冻结 ${(returnedTrace.stage1.uiFreezeDurationMs ?? 0).toFixed(2)} ms, IPC ${(returnedTrace.stage1.ipcDispatchDurationMs ?? 0).toFixed(2)} ms`
                        : `UI 冻结 ${(returnedTrace.stage1?.uiFreezeDurationMs ?? 0).toFixed(2)} ms, IPC ${(returnedTrace.stage1?.ipcDispatchDurationMs ?? 0).toFixed(2)} ms`,
                  },
                  ...serverMetrics,
                  {
                    step: "6. 终端反馈（剪贴板与挂件卸载）",
                    durationMs: stage6Metrics.totalDurationMs,
                    size: prompt ? `${prompt.length} 字符` : "-",
                    note: "AI Prompt 注入剪贴板、呈现 Toast 并平滑卸载挂件",
                  },
                ];
                const totalE2EMs = dashboard.totalWallClockMs;
                DevProfiler.printSummaryTable(
                  "端到端（E2E）导出耗时全链路大盘",
                  allE2EMetrics,
                  {
                    端到端总感知耗时: `${totalE2EMs.toFixed(2)} ms`,
                    导出文件: res?.session?.silentExportResult?.filename ?? "-",
                  }
                );
              }

              const perfReport = res?.session?.silentExportResult?.perfReport;
              if (perfReport) {
                DevProfiler.printReport(perfReport);
              }
            } catch (profError) {
              // eslint-disable-next-line no-console
              console.error("性能监控看板构建失败:", profError);
            }
          } catch (error) {
            // 通道异常：会话大概率仍存活，恢复挂件交互以便用户重试
            widget.setSavingState(false);
            widget.showToast(t("exportFailed", String(error)), 5_500, "error");
            monitor?.start();
          }
        },
        onMarkIssue(anchor) {
          beginIssueSelection(anchor);
        },
        async onDiscard() {
          widget.setSavingState(true, t("discarding"));
          monitor?.stop();
          removeIssueUi();
          try {
            const res = await chrome.runtime.sendMessage(
              message("session/stop", {
                commandId: crypto.randomUUID(),
                discard: true,
              })
            );
            if (!res?.ok) {
              widget.setSavingState(false);
              widget.showToast(
                t("exportFailed", res?.error || t("stopFailed")),
                4_000,
                "error"
              );
              monitor?.start();
              return;
            }
            try {
              widget.showToast(t("recordingDiscarded"), 2_500, "normal");
            } catch {
              // 忽略 Toast 展示异常
            }
            try {
              await widget.closeSmoothly();
            } catch {
              try {
                widget.unmount();
              } catch {
                // 忽略卸载异常
              }
            }
            refreshSession(undefined);
          } catch (error) {
            widget.setSavingState(false);
            widget.showToast(t("exportFailed", String(error)), 4_000, "error");
            monitor?.start();
          }
        },
        isPaused() {
          return Boolean(monitor?.isIdlePaused || isRemotePaused);
        },
        getStartedAtEpochMs() {
          return (
            session?.startedAtEpochMs || cachedStartedAtEpochMs || Date.now()
          );
        },
        isIdlePaused(): boolean {
          return monitor?.isIdlePaused ?? false;
        },
        getPausedDurationMs(): number {
          return monitor?.getPausedDurationMs() ?? 0;
        },
        getSessionId(): string | undefined {
          return session?.sessionId;
        },
        isMac,
      };
      const widget: RecordingWidget = new RecordingWidget(widgetCallbacks);
      mountedWidget = widget;
      syncHostPlatform();

      // 监听语言偏好变更并实时更新挂件文案
      onLanguagePreferenceChange(() => {
        widget.updateLanguage();
      });

      // 问题编辑器：编辑已捕获的场景快照，与选区流程分离
      editor = new IssueEditor({
        getSession: () => session,
        onClose(restoreWidget) {
          try {
            widget.setIssueSelecting(false);
          } finally {
            widget.setSuppressedForSubflow(false);
            if (restoreWidget && session) widget.mount();
          }
        },
        onReselect() {
          beginIssueSelection();
        },
        onStopAfterCommit() {
          try {
            widget.setIssueSelecting(false);
          } finally {
            widget.setSuppressedForSubflow(false);
            widget.unmount();
          }
        },
        get isMac() {
          return isMac;
        },
      });

      // 元素选择遮罩：在页面上框选问题区域，确认后进入编辑器
      overlay = new SelectionOverlay({
        getSession: () => session,
        getPendingExpected: () => pendingExpected,
        onCaptureComplete(scene, dataUrl) {
          pendingExpected = undefined;
          widget.setSuppressedForSubflow(true);
          widget.unmount();
          try {
            editor?.open(scene, dataUrl);
          } catch (error) {
            widget.setSuppressedForSubflow(false);
            throw error;
          }
        },
        onCancel() {
          try {
            widget.setIssueSelecting(false);
          } finally {
            widget.setSuppressedForSubflow(false);
          }
        },
        onError: (message) => {
          widget.setSuppressedForSubflow(false);
          widget.showToast(message, 5_500, "error");
        },
        getEditorElement: () => editor?.element,
        get shortcutKeyText() {
          return widget.shortcutKeyText;
        },
      });

      // 期望速记卡：选区前置步骤，先记录"预期应该发生什么"
      expectedCard = new ExpectedCaptureCard({
        onSubmit(expected) {
          pendingExpected = expected;
          proceedToIssueSelection();
        },
        onSkip() {
          pendingExpected = undefined;
          proceedToIssueSelection();
        },
        onCancel() {
          try {
            widget.setIssueSelecting(false);
          } finally {
            widget.setSuppressedForSubflow(false);
          }
        },
      });

      // 空闲监测：仅在顶层窗口运行，页面长时间无交互时暂停录制
      monitor = new InactivityMonitor({
        onPause() {
          widget?.updatePauseState(true);
          if (session) {
            void chrome.runtime.sendMessage(
              message(
                "offscreen/pause-media",
                { sessionId: session.sessionId },
                session.sessionId,
                "offscreen"
              )
            );
            void chrome.runtime
              .sendMessage(
                message(
                  "recording/pause-state",
                  {
                    sessionId: session.sessionId,
                    isPaused: true,
                    pausedDurationMs: monitor?.getPausedDurationMs() ?? 0,
                    atEpochMs: Date.now(),
                  },
                  session.sessionId,
                  "background"
                )
              )
              .then((res) => {
                if (res && (res as { active?: boolean }).active === false) {
                  refreshSession(undefined);
                }
              })
              .catch(() => undefined);
          }
        },
        onResume() {
          widget?.updatePauseState(false);
          if (session) {
            void chrome.runtime.sendMessage(
              message(
                "offscreen/resume-media",
                { sessionId: session.sessionId },
                session.sessionId,
                "offscreen"
              )
            );
            void chrome.runtime
              .sendMessage(
                message(
                  "recording/pause-state",
                  {
                    sessionId: session.sessionId,
                    isPaused: false,
                    pausedDurationMs: monitor?.getPausedDurationMs() ?? 0,
                    atEpochMs: Date.now(),
                  },
                  session.sessionId,
                  "background"
                )
              )
              .then((res) => {
                if (res && (res as { active?: boolean }).active === false) {
                  refreshSession(undefined);
                }
              })
              .catch(() => undefined);
          }
        },
        isBlocked: (): boolean =>
          (overlay?.isActive ||
            editor?.isOpen ||
            mountedWidget?.isSaving ||
            mountedWidget?.isClosing) ??
          false,
      });
    } else {
      // 子 iframe：仅启用活跃事件上报器，向 background 发送心跳通知主帧重置空闲倒计时
      iframeReporter = new IframeActivityReporter();
    }

    // DOM 观察器：在所有窗口（包含子 iframe）监听页面交互并采集坐标
    const observer = new DomObserver({
      getSession: () => session,
      isIssueActive: () => (overlay?.isActive || editor?.isOpen) ?? false,
      beginIssueSelection,
      removeIssueUi,
      onEvidenceTick: () => captureFrameworkTick("interaction"),
    });

    // ─── Coordination ───

    let lastFrameworkTickAt = 0;
    const FRAMEWORK_TICK_MIN_INTERVAL_MS = 3_000;

    // 顶层视口变化防抖上报器（120ms 防抖 + >=2px 变化去重，驱动 offscreen 录屏动态适配横竖屏与窗口缩放）
    let viewportObserverActive = false;
    let viewportDebounceTimer: number | undefined;
    let lastReportedViewportW = 0;
    let lastReportedViewportH = 0;

    const readTopViewport = () => {
      if (typeof window === "undefined") {
        return { width: 0, height: 0, dpr: 1 };
      }
      const docEl = document.documentElement;
      const width =
        (typeof window.innerWidth === "number" && window.innerWidth > 0
          ? window.innerWidth
          : docEl?.clientWidth) || 0;
      const height =
        (typeof window.innerHeight === "number" && window.innerHeight > 0
          ? window.innerHeight
          : docEl?.clientHeight) || 0;
      const dpr =
        typeof window.devicePixelRatio === "number" &&
        Number.isFinite(window.devicePixelRatio) &&
        window.devicePixelRatio > 0
          ? window.devicePixelRatio
          : 1;
      return { width, height, dpr };
    };

    const onTopViewportResize = () => {
      if (!viewportObserverActive || !session) return;
      if (viewportDebounceTimer !== undefined) {
        window.clearTimeout(viewportDebounceTimer);
      }
      viewportDebounceTimer = window.setTimeout(() => {
        viewportDebounceTimer = undefined;
        if (!viewportObserverActive || !session) return;
        const { width, height, dpr } = readTopViewport();
        if (width <= 0 || height <= 0) return;
        if (
          Math.abs(width - lastReportedViewportW) < 2 &&
          Math.abs(height - lastReportedViewportH) < 2
        ) {
          return;
        }
        lastReportedViewportW = width;
        lastReportedViewportH = height;
        void chrome.runtime
          .sendMessage(
            message(
              "recording/viewport-changed",
              {
                sessionId: session.sessionId,
                nonce: session.nonce,
                width,
                height,
                devicePixelRatio: dpr,
              },
              session.sessionId,
              "background"
            )
          )
          .catch(() => undefined);
      }, 120);
    };

    const startTopViewportObserver = () => {
      if (
        !isTopFrame ||
        viewportObserverActive ||
        typeof window === "undefined"
      ) {
        return;
      }
      const initial = readTopViewport();
      lastReportedViewportW = initial.width;
      lastReportedViewportH = initial.height;
      viewportObserverActive = true;
      window.addEventListener("resize", onTopViewportResize);
      window.visualViewport?.addEventListener("resize", onTopViewportResize);
    };

    const stopTopViewportObserver = () => {
      if (
        viewportDebounceTimer !== undefined &&
        typeof window !== "undefined"
      ) {
        window.clearTimeout(viewportDebounceTimer);
        viewportDebounceTimer = undefined;
      }
      if (!viewportObserverActive || typeof window === "undefined") return;
      viewportObserverActive = false;
      window.removeEventListener("resize", onTopViewportResize);
      window.visualViewport?.removeEventListener("resize", onTopViewportResize);
    };

    // 框架状态采集节流：普通触发 3s 内只上报一次，start 触发不受限；
    // 且仅会话开启 captureFrameworkState 时才采集（性能/隐私开关）
    function captureFrameworkTick(trigger: FrameworkStateTrigger): void {
      if (!session?.sessionId) return;
      if (!session.captureFrameworkState) return;
      const now = Date.now();
      if (
        trigger !== "start" &&
        now - lastFrameworkTickAt < FRAMEWORK_TICK_MIN_INTERVAL_MS
      )
        return;
      lastFrameworkTickAt = now;
      const state = captureFrameworkState({
        sessionId: session.sessionId,
        trigger,
        privacyMode: session.privacyMode,
      });
      if (!isMeaningfulFrameworkState(state)) return;
      void chrome.runtime
        .sendMessage(
          message("framework/state", { state }, session.sessionId, "background")
        )
        .catch(() => undefined);
    }

    function beginIssueSelection(anchor?: { x: number; y: number }): void {
      if (!isTopFrame) return;
      if (mountedWidget?.isSaving || mountedWidget?.isClosing) return;
      if (overlay?.isActive || editor?.isOpen || expectedCard?.isOpen) return;
      mountedWidget?.setSuppressedForSubflow(true);
      try {
        expectedCard?.open(anchor);
      } catch (error) {
        mountedWidget?.setSuppressedForSubflow(false);
        throw error;
      }
    }

    // 速记卡确认/跳过后进入元素选择，并采集当前框架状态作为问题上下文
    function proceedToIssueSelection(): void {
      if (!isTopFrame) return;
      if (mountedWidget?.isSaving || mountedWidget?.isClosing) return;
      if (overlay?.isActive || editor?.isOpen) return;
      mountedWidget?.setSuppressedForSubflow(true);
      mountedWidget?.setIssueSelecting(true);
      try {
        overlay?.open();
        captureFrameworkTick("issue-scene");
      } catch (error) {
        mountedWidget?.setSuppressedForSubflow(false);
        throw error;
      }
    }

    function removeIssueUi(): void {
      if (isTopFrame) {
        try {
          overlay?.close();
          editor?.close(false);
          expectedCard?.close();
        } finally {
          mountedWidget?.setIssueSelecting(false);
          mountedWidget?.setSuppressedForSubflow(false);
        }
      }
    }

    // 会话激活：挂载 widget、启动空闲监测/子帧上报、上报 start 框架态；
    // 会话销毁：卸载 UI、停止监测，并清理 pending 状态
    function refreshSession(
      next: ContentSession | undefined,
      health?: import("../../shared/protocol").RecordingHealthInfo
    ): void {
      observer.clearPending();
      if (!next) {
        removeIssueUi();
        clearScreenshotPolling();
      }
      // 记录进入本函数前的会话状态：用于区分"真正开始新会话"与"同一会话内重挂载"
      const hadSession = Boolean(session);
      if (next) {
        if (next.startedAtEpochMs) {
          cachedStartedAtEpochMs = next.startedAtEpochMs;
        } else if (!cachedStartedAtEpochMs) {
          cachedStartedAtEpochMs = Date.now();
        }
      } else {
        cachedStartedAtEpochMs = undefined;
        isRemotePaused = false;
      }
      session = next;
      // 同步到 window 挂载符号，供调试与重复注入时读取
      window.__WEB_BUG_RECORDER_SESSION__ = next;
      if (next) {
        observer.attach();
        if (isTopFrame) {
          if (!hadSession) {
            mountedWidget?.resetPosition();
          }
          mountedWidget?.mount();
          syncHostPlatform();
          if (health && mountedWidget) mountedWidget.updateHealth(health);
          monitor?.start();
          startTopViewportObserver();
          captureFrameworkTick("start");
        } else {
          iframeReporter?.start();
          captureFrameworkTick("start");
        }
      } else {
        observer.detach();
        if (isTopFrame) {
          stopTopViewportObserver();
          mountedWidget?.resetPosition();
          mountedWidget?.unmount();
          monitor?.stop();
        } else {
          iframeReporter?.stop();
        }
      }
    }

    // ─── Bootstrap ───

    // 标签页切回前台时自愈对账：防止后台冻结/丢包导致已停止会话的悬浮挂件残留在副标签页
    if (isTopFrame && typeof window !== "undefined") {
      const reconcileActiveSession = () => {
        if (!session || mountedWidget?.isSaving || mountedWidget?.isClosing) {
          return;
        }
        if (
          typeof document !== "undefined" &&
          document.visibilityState === "hidden"
        ) {
          return;
        }
        void chrome.runtime
          .sendMessage(
            message("content/hello", {
              url: location.href,
              title: document.title,
            })
          )
          .then((response) => {
            if (
              response &&
              response.ok &&
              (!response.active || response.sessionId !== session?.sessionId)
            ) {
              if (!mountedWidget?.isSaving && !mountedWidget?.isClosing) {
                refreshSession(undefined);
              }
            }
          })
          .catch(() => undefined);
      };
      window.addEventListener("focus", reconcileActiveSession, {
        passive: true,
      });
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", reconcileActiveSession, {
          passive: true,
        });
      }
    }

    window.__WEB_BUG_RECORDER_CONTROLLER__ = { refresh: refreshSession };

    const isTriggerScreenshotMsg = (
      msg: unknown
    ): msg is { type: "TRIGGER_SCREENSHOT_OVERLAY" } => {
      return (
        typeof msg === "object" &&
        msg !== null &&
        (msg as { type?: unknown }).type === "TRIGGER_SCREENSHOT_OVERLAY"
      );
    };

    chrome.runtime.onMessage.addListener((raw: unknown) => {
      if (isTopFrame && isTriggerScreenshotMsg(raw)) {
        clearScreenshotPolling();
        mountedWidget?.setSuppressedForSubflow(true);
        const startTime = Date.now();
        let overlayEverObserved = false;
        screenshotPollTimer = window.setInterval(() => {
          const overlayExists = Boolean(
            window.__WEB_BUG_RECORDER_SCREENSHOT_OVERLAY__
          );
          if (overlayExists) {
            overlayEverObserved = true;
          }
          const elapsed = Date.now() - startTime;
          // 已观测到遮罩且现已关闭，或启动宽限期（1500ms）超时未挂载，则恢复挂件并退出轮询
          if (
            (overlayEverObserved && !overlayExists) ||
            (!overlayEverObserved && elapsed >= 1500)
          ) {
            clearScreenshotPolling();
            mountedWidget?.setSuppressedForSubflow(false);
          }
        }, 150);
      }
      if (!isEnvelope(raw)) return;
      if (raw.target && raw.target !== "content") return;
      if (raw.type === "content/reset") {
        if (mountedWidget?.isSaving || mountedWidget?.isClosing) {
          // 静默导出中，由 onStop 负责生命周期与平滑关闭，忽略外部提前到达的 reset
          return;
        }
        refreshSession(undefined);
      }
      if (raw.type === "content/health-update" && raw.payload?.health) {
        if (session && raw.sessionId === session.sessionId && mountedWidget) {
          mountedWidget.updateHealth(raw.payload.health);
        }
      }
      if (raw.type === "content/activity-ping" && isTopFrame) {
        monitor?.recordActivity();
      }
      if (raw.type === "tab/state-sync") {
        if (!session && raw.payload?.sessionId) {
          // 多 Tab 录制副标签页同步：主动握手挂载挂件
          void chrome.runtime
            .sendMessage(
              message("content/hello", {
                url: location.href,
                title: document.title,
                environment: captureEnvironment(),
              })
            )
            .then((response) => {
              if (response?.active && response.sessionId) {
                refreshSession(
                  {
                    sessionId: response.sessionId,
                    nonce: response.nonce!,
                    frameId: response.frameId ?? (isTopFrame ? 0 : -1),
                    startedAtEpochMs: response.startedAtEpochMs,
                    privacyMode: normalizePrivacyMode(response.privacyMode),
                    captureFrameworkState: Boolean(
                      response.captureFrameworkState
                    ),
                  },
                  response.health
                );
              }
            })
            .catch(() => undefined);
        } else if (mountedWidget && raw.payload) {
          isRemotePaused = Boolean(raw.payload.isPaused);
          mountedWidget.updatePauseState(raw.payload.isPaused);
        }
      }
    });
    chrome.runtime
      .sendMessage(
        // 与 background 握手：上报页面环境，换取当前激活会话并恢复 UI
        message("content/hello", {
          url: location.href,
          title: document.title,
          environment: captureEnvironment(),
        })
      )
      .then((response) => {
        refreshSession(
          response?.active && response.sessionId && response.nonce
            ? {
                sessionId: response.sessionId,
                nonce: response.nonce,
                frameId: response.frameId ?? (isTopFrame ? 0 : -1),
                startedAtEpochMs: response.startedAtEpochMs,
                privacyMode: normalizePrivacyMode(response.privacyMode),
                captureFrameworkState: Boolean(response.captureFrameworkState),
              }
            : undefined,
          response?.health
        );
      })
      .catch(() => undefined);
  }
}
