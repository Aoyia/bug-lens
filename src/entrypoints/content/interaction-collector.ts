import { isEnvelope, message } from "../../shared/protocol";
import { normalizeIdlePauseTimeoutMs } from "../../shared/recording-defaults";
import {
  initI18nPreference,
  onLanguagePreferenceChange,
  t,
} from "../../shared/i18n";
import { captureFrameworkState } from "../../domain/framework-state-capture";
import { captureEnvironment } from "../../domain/environment-capture";
import {
  CircleGestureDetector,
  type CircleGestureDetection,
} from "../../domain/circle-gesture-detector";
import type {
  CircleGestureEllipse,
  FrameworkStateTrigger,
  InteractionRecord,
} from "../../shared/protocol";
import {
  RecordingWidget,
  type WidgetCallbacks,
} from "./collector/recording-widget";
import { DomObserver } from "./collector/dom-observer";
import { InactivityMonitor } from "./collector/inactivity-monitor";
import { recentErrorsTracker } from "../../screenshot/probes/recent-errors-tracker";
import { DevProfiler } from "../../shared/dev-profiler";
import { ensureErrorsTrackerStarted } from "./content-bridge";
import { IframeActivityReporter } from "./collector/iframe-activity-reporter";
import { initFrameGeometryBridge } from "./collector/frame-geometry";
import { createTopViewportResizeReporter } from "./collector/viewport-resize-reporter";
import { createStopExportHandler } from "./collector/stop-export-handler";
import {
  createIssueFlowCoordinator,
  type IssueFlowCoordinator,
} from "./collector/issue-flow-coordinator";
import { CircleGestureOverlay } from "./collector/circle-gesture-overlay";
import {
  resolveCircleTargetSnapshot,
  type ViewportRect,
} from "./collector/region-target-resolver";
import { isWidgetElement } from "./collector/dom-snapshot";
import { elementAtPoint } from "../../shared/dom/element-picker";

type ContentSession = {
  sessionId: string;
  nonce: string;
  startedAtEpochMs?: number;
  privacyMode: "safe" | "strict" | "raw";
  captureFrameworkState?: boolean;
  captureCircleGesture?: boolean;
  idlePauseTimeoutMs?: number;
  frameId?: number;
  isPaused?: boolean;
  pausedDurationMs?: number;
  pausedAtEpochMs?: number;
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
                captureCircleGesture: response.captureCircleGesture !== false,
                idlePauseTimeoutMs: normalizeIdlePauseTimeoutMs(
                  response.idlePauseTimeoutMs
                ),
                isPaused: Boolean(response.isPaused),
                pausedDurationMs: response.pausedDurationMs,
                pausedAtEpochMs: response.pausedAtEpochMs,
              }
            : undefined
        );
      })
      .catch(() => undefined);
  } else {
    window.__WEB_BUG_RECORDER_INSTALLED__ = true;
    let session: ContentSession | undefined;
    let cachedStartedAtEpochMs: number | undefined;

    let isMac = detectClientIsMac();
    const hostPlatformResolver = createHostPlatformResolver();

    // ─── Module Instances ───
    let mountedWidget: RecordingWidget | undefined;
    let issueFlow: IssueFlowCoordinator | undefined;
    let monitor: InactivityMonitor | undefined;
    let isRemotePaused = false;
    let syncedPausedDurationMs = 0;
    let syncedPausedAtEpochMs: number | undefined;
    let iframeReporter: IframeActivityReporter | undefined;
    let screenshotPollTimer: number | undefined;
    let circleDetector: CircleGestureDetector | undefined;
    let circleOverlay: CircleGestureOverlay | undefined;
    let circleGestureListenersAttached = false;
    let circleCoalescedDegraded = false;
    let circleSlowMoveStreak = 0;
    const viewportReporter = createTopViewportResizeReporter(() => session);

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

    // 框架状态采集节流：普通触发 3s 内只上报一次，start 触发不受限；
    // 且仅会话开启 captureFrameworkState 时才采集（性能/隐私开关）
    let lastFrameworkTickAt = 0;
    const FRAMEWORK_TICK_MIN_INTERVAL_MS = 3_000;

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
      // 隔离世界无法读取页面主世界的框架组件树与全局状态，
      // 统一上送 background 在 MAIN world 补齐后再由 requireMeaningful 过滤空快照。
      void chrome.runtime
        .sendMessage(
          message(
            "framework/state",
            { state, requireMeaningful: true },
            session.sessionId,
            "background"
          )
        )
        .catch(() => undefined);
    }

    const dismissCircleOverlay = (): void => {
      circleOverlay?.dismissImmediately();
    };

    const resetCircleDetector = (): void => {
      circleDetector?.reset();
    };

    const clearCircleGestureRuntime = (): void => {
      circleGestureListenersAttached = false;
      circleCoalescedDegraded = false;
      circleSlowMoveStreak = 0;
      dismissCircleOverlay();
      circleDetector?.clearAll();
    };

    const clampCircleRectToViewport = (
      rect: ViewportRect,
      viewport: { width: number; height: number }
    ): ViewportRect => {
      const left = Math.min(
        viewport.width,
        Math.max(0, Number.isFinite(rect.left) ? rect.left : 0)
      );
      const top = Math.min(
        viewport.height,
        Math.max(0, Number.isFinite(rect.top) ? rect.top : 0)
      );
      const right = Math.min(
        viewport.width,
        Math.max(
          left,
          (Number.isFinite(rect.left) ? rect.left : 0) +
            (Number.isFinite(rect.width) ? Math.max(0, rect.width) : 0)
        )
      );
      const bottom = Math.min(
        viewport.height,
        Math.max(
          top,
          (Number.isFinite(rect.top) ? rect.top : 0) +
            (Number.isFinite(rect.height) ? Math.max(0, rect.height) : 0)
        )
      );
      return { left, top, width: right - left, height: bottom - top };
    };

    const buildCircleCoordinates = (
      rect: ViewportRect,
      viewport: { width: number; height: number }
    ): InteractionRecord["coordinates"] => {
      const clientX = Math.round(rect.left + rect.width / 2);
      const clientY = Math.round(rect.top + rect.height / 2);
      const scrollX = Math.round(window.scrollX || 0);
      const scrollY = Math.round(window.scrollY || 0);
      return {
        clientX,
        clientY,
        pageX: clientX + scrollX,
        pageY: clientY + scrollY,
        scrollX,
        scrollY,
        devicePixelRatio: window.devicePixelRatio || 1,
        viewport,
      };
    };

    const ellipseFromRect = (rect: ViewportRect): CircleGestureEllipse => ({
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      rx: rect.width / 2,
      ry: rect.height / 2,
    });

    const handleCircleGestureDetection = (
      detection: CircleGestureDetection,
      activeSession: ContentSession
    ): void => {
      if (!isTopFrame || !circleOverlay) return;
      const viewport = {
        width: Math.max(1, window.innerWidth),
        height: Math.max(1, window.innerHeight),
      };
      const faithfulBounds = clampCircleRectToViewport(
        detection.bounds,
        viewport
      );
      const initialTarget = resolveCircleTargetSnapshot(
        faithfulBounds,
        viewport,
        (x, y) => elementAtPoint(x, y, { excludeRoot: true }) ?? undefined,
        activeSession.privacyMode
      );
      const circleInteractionId = crypto.randomUUID();
      const record: InteractionRecord = {
        id: circleInteractionId,
        sessionId: activeSession.nonce,
        kind: "circle_highlight",
        status: "confirmed",
        createdAt: detection.detectedAtMs,
        confirmedAt: detection.detectedAtMs,
        page: {
          url: location.href,
          title: document.title,
          frameId: activeSession.frameId ?? 0,
        },
        input: { pointerType: "mouse", button: 0, isTrusted: true },
        coordinates: buildCircleCoordinates(
          initialTarget.highlightRect,
          viewport
        ),
        element: initialTarget.snapshot.element,
        metadata: {
          circleGesture: {
            bounds: initialTarget.highlightRect,
            ellipse: detection.ellipse,
            turns: detection.turns,
            direction: detection.direction,
            durationMs: detection.durationMs,
          },
        },
        screenshot: { status: "pending" },
      };

      void chrome.runtime
        .sendMessage(
          message(
            "interaction/confirmed",
            { interaction: record },
            activeSession.nonce
          )
        )
        .catch(() => undefined);
      captureFrameworkTick("interaction");

      circleOverlay.show({
        trail: detection.trail,
        ellipse: detection.ellipse,
        highlightRect: initialTarget.highlightRect,
        onRectAdjusted: (nextRect) => {
          if (!session || session.sessionId !== activeSession.sessionId) return;
          const currentViewport = {
            width: Math.max(1, window.innerWidth),
            height: Math.max(1, window.innerHeight),
          };
          const adjustedTarget = resolveCircleTargetSnapshot(
            nextRect,
            currentViewport,
            (x, y) => elementAtPoint(x, y, { excludeRoot: true }) ?? undefined,
            activeSession.privacyMode
          );
          void chrome.runtime
            .sendMessage(
              message(
                "interaction/update-circle-bounds",
                {
                  interactionId: circleInteractionId,
                  bounds: adjustedTarget.highlightRect,
                  ellipse: ellipseFromRect(adjustedTarget.highlightRect),
                  coordinates: buildCircleCoordinates(
                    adjustedTarget.highlightRect,
                    currentViewport
                  ),
                  element: adjustedTarget.snapshot.element,
                },
                activeSession.nonce
              )
            )
            .catch(() => undefined);
        },
        onMarkIssue: (finalRect) => {
          const currentViewport = {
            width: Math.max(1, window.innerWidth),
            height: Math.max(1, window.innerHeight),
          };
          const finalTarget = resolveCircleTargetSnapshot(
            finalRect,
            currentViewport,
            (x, y) => elementAtPoint(x, y, { excludeRoot: true }) ?? undefined,
            activeSession.privacyMode
          );
          issueFlow?.beginIssueFromCircleGesture({
            sourceInteractionId: circleInteractionId,
            observedAtEpochMs: detection.detectedAtMs,
            target: finalTarget.snapshot,
            highlightRect: finalTarget.highlightRect,
          });
        },
      });
    };

    const handleCirclePointerMove = (event: PointerEvent): void => {
      const activeSession = session;
      if (
        !circleDetector ||
        !activeSession ||
        activeSession.captureCircleGesture === false ||
        monitor?.isIdlePaused ||
        isRemotePaused ||
        mountedWidget?.isSaving ||
        mountedWidget?.isClosing ||
        issueFlow?.isAnyUiOpen() ||
        event.isTrusted === false
      ) {
        resetCircleDetector();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target && isWidgetElement(target)) {
        resetCircleDetector();
        return;
      }

      const startedAt =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      let rawEvents: PointerEvent[] = [];
      if (
        !circleCoalescedDegraded &&
        typeof event.getCoalescedEvents === "function"
      ) {
        try {
          rawEvents = event.getCoalescedEvents();
        } catch {
          rawEvents = [];
        }
      }
      const sourceEvents = rawEvents.length > 0 ? rawEvents : [event];
      const sampleCount = Math.min(16, sourceEvents.length);
      const frameEpochMs = Date.now();
      let detection: CircleGestureDetection | null = null;
      for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
        const eventIndex =
          sampleCount === sourceEvents.length
            ? sampleIndex
            : Math.round(
                (sampleIndex * (sourceEvents.length - 1)) / (sampleCount - 1)
              );
        const sampledEvent = sourceEvents[eventIndex] ?? event;
        const timestampLag =
          Number.isFinite(event.timeStamp) &&
          Number.isFinite(sampledEvent.timeStamp)
            ? Math.max(0, event.timeStamp - sampledEvent.timeStamp)
            : 0;
        detection =
          circleDetector.push({
            x: sampledEvent.clientX,
            y: sampledEvent.clientY,
            t: frameEpochMs - timestampLag,
            pointerType: sampledEvent.pointerType,
            buttons: sampledEvent.buttons,
          }) ?? detection;
        if (detection) break;
      }
      const elapsed =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) -
        startedAt;
      if (!detection && elapsed > 4) {
        circleSlowMoveStreak += 1;
        if (circleSlowMoveStreak >= 5) {
          circleCoalescedDegraded = true;
        }
      } else {
        circleSlowMoveStreak = 0;
      }
      if (detection) {
        handleCircleGestureDetection(detection, activeSession);
      }
    };

    const handleCirclePointerdown = (): void => {
      resetCircleDetector();
    };

    const handleCircleScroll = (): void => {
      resetCircleDetector();
      dismissCircleOverlay();
    };

    const handleCircleBlur = (): void => {
      resetCircleDetector();
    };

    const handleCircleVisibilityChange = (): void => {
      resetCircleDetector();
      if (document.visibilityState === "hidden") {
        dismissCircleOverlay();
      }
    };

    function attachCircleGestureRuntime(): void {
      if (!isTopFrame || circleGestureListenersAttached) return;
      circleDetector ??= new CircleGestureDetector();
      circleOverlay ??= new CircleGestureOverlay();
      circleGestureListenersAttached = true;
      window.addEventListener("pointermove", handleCirclePointerMove, {
        passive: true,
      });
      window.addEventListener("pointerdown", handleCirclePointerdown, {
        passive: true,
      });
      window.addEventListener("scroll", handleCircleScroll, {
        passive: true,
      });
      window.addEventListener("wheel", handleCircleScroll, {
        passive: true,
      });
      window.addEventListener("blur", handleCircleBlur);
      document.addEventListener(
        "visibilitychange",
        handleCircleVisibilityChange
      );
    }

    function detachCircleGestureRuntime(): void {
      if (!circleGestureListenersAttached) {
        clearCircleGestureRuntime();
        return;
      }
      window.removeEventListener("pointermove", handleCirclePointerMove);
      window.removeEventListener("pointerdown", handleCirclePointerdown);
      window.removeEventListener("scroll", handleCircleScroll);
      window.removeEventListener("wheel", handleCircleScroll);
      window.removeEventListener("blur", handleCircleBlur);
      document.removeEventListener(
        "visibilitychange",
        handleCircleVisibilityChange
      );
      clearCircleGestureRuntime();
    }

    if (isTopFrame) {
      let widget!: RecordingWidget;
      const stopRecording = createStopExportHandler({
        getWidget: () => widget,
        getMonitor: () => monitor,
        getPausedDurationMs: () => {
          const openDelta =
            (isRemotePaused || monitor?.isIdlePaused) &&
            syncedPausedAtEpochMs !== undefined
              ? Math.max(0, Date.now() - syncedPausedAtEpochMs)
              : 0;
          return Math.max(
            syncedPausedDurationMs + openDelta,
            monitor?.getPausedDurationMs() ?? 0
          );
        },
        getSessionId: () => session?.sessionId,
        clearSession: () => refreshSession(undefined),
      });
      const handleStop = (): void => {
        dismissCircleOverlay();
        resetCircleDetector();
        stopRecording();
      };

      const widgetCallbacks: WidgetCallbacks & { isMac?: boolean } = {
        onStop: handleStop,
        onMarkIssue(anchor) {
          dismissCircleOverlay();
          resetCircleDetector();
          issueFlow?.beginIssueSelection(anchor);
        },
        async onDiscard() {
          dismissCircleOverlay();
          resetCircleDetector();
          widget.setSavingState(true, t("discarding"), { kind: "discard" });
          monitor?.stop();
          issueFlow?.removeIssueUi();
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
          return syncedPausedDurationMs;
        },
        getPausedAtEpochMs(): number | undefined {
          return isRemotePaused || monitor?.isIdlePaused
            ? syncedPausedAtEpochMs
            : undefined;
        },
        getSessionId(): string | undefined {
          return session?.sessionId;
        },
        isMac,
      };
      widget = new RecordingWidget(widgetCallbacks);
      mountedWidget = widget;
      syncHostPlatform();

      // 监听语言偏好变更并实时更新挂件文案
      onLanguagePreferenceChange(() => {
        widget.updateLanguage();
      });

      issueFlow = createIssueFlowCoordinator({
        widget,
        getSession: () => session,
        getIsMac: () => isMac,
        isTopFrame,
        captureFrameworkTick,
        onStopAfterCommit: handleStop,
      });

      // 空闲监测：仅在顶层且前景可见窗口运行，统一上报 background 仲裁媒体与全局暂停时长
      monitor = new InactivityMonitor({
        onPause() {
          const now = Date.now();
          const prevPaused = isRemotePaused;
          const prevPausedAt = syncedPausedAtEpochMs;
          if (!isRemotePaused) {
            isRemotePaused = true;
            syncedPausedAtEpochMs = now;
          }
          widget?.updatePauseState(true);
          if (session) {
            void chrome.runtime
              .sendMessage(
                message(
                  "recording/pause-state",
                  {
                    sessionId: session.sessionId,
                    isPaused: true,
                    pausedDurationMs: syncedPausedDurationMs,
                    atEpochMs: now,
                  },
                  session.sessionId,
                  "background"
                )
              )
              .then((res) => {
                const reply = res as
                  { active?: boolean; ignored?: boolean } | undefined;
                if (reply?.active === false) {
                  refreshSession(undefined);
                } else if (reply?.ignored) {
                  // 后台被 tabCapture 捕获的主标签页上报的闲置暂停被 Background 拒绝，静默回滚本地状态
                  isRemotePaused = prevPaused;
                  syncedPausedAtEpochMs = prevPausedAt;
                  monitor?.syncRemotePauseState(prevPaused);
                  widget?.updatePauseState(prevPaused);
                }
              })
              .catch(() => undefined);
          }
        },
        onResume() {
          const now = Date.now();
          if (syncedPausedAtEpochMs !== undefined) {
            syncedPausedDurationMs += Math.max(0, now - syncedPausedAtEpochMs);
            syncedPausedAtEpochMs = undefined;
          }
          isRemotePaused = false;
          widget?.updatePauseState(false);
          if (session) {
            void chrome.runtime
              .sendMessage(
                message(
                  "recording/pause-state",
                  {
                    sessionId: session.sessionId,
                    isPaused: false,
                    pausedDurationMs: syncedPausedDurationMs,
                    atEpochMs: now,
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
          (issueFlow?.isIssueActive() ||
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
      isIssueActive: () => issueFlow?.isIssueActive() ?? false,
      beginIssueSelection: () => issueFlow?.beginIssueSelection(),
      removeIssueUi: () => issueFlow?.removeIssueUi(),
      onEvidenceTick: () => captureFrameworkTick("interaction"),
    });

    // 会话激活：挂载 widget、启动空闲监测/子帧上报、上报 start 框架态；
    // 会话销毁：卸载 UI、停止监测，并清理 pending 状态
    function refreshSession(
      next: ContentSession | undefined,
      health?: import("../../shared/protocol").RecordingHealthInfo
    ): void {
      if (
        isTopFrame &&
        (!next ||
          (session && session.sessionId !== next.sessionId) ||
          next.captureCircleGesture === false)
      ) {
        detachCircleGestureRuntime();
      }
      observer.clearPending();
      if (!next) {
        issueFlow?.removeIssueUi();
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
        isRemotePaused = Boolean(next.isPaused);
        if (typeof next.pausedDurationMs === "number") {
          syncedPausedDurationMs = Math.max(0, next.pausedDurationMs);
        } else if (!hadSession) {
          syncedPausedDurationMs = 0;
        }
        syncedPausedAtEpochMs = isRemotePaused
          ? next.pausedAtEpochMs
          : undefined;
      } else {
        cachedStartedAtEpochMs = undefined;
        isRemotePaused = false;
        syncedPausedDurationMs = 0;
        syncedPausedAtEpochMs = undefined;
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
          monitor?.start(next.idlePauseTimeoutMs);
          monitor?.syncRemotePauseState(isRemotePaused);
          if (isRemotePaused) {
            mountedWidget?.updatePauseState(true);
          }
          viewportReporter.start();
          if (next.captureCircleGesture !== false) {
            attachCircleGestureRuntime();
          }
          captureFrameworkTick("start");
        } else {
          if (next.idlePauseTimeoutMs !== 0) {
            iframeReporter?.start();
          } else {
            iframeReporter?.stop();
          }
          captureFrameworkTick("start");
        }
      } else {
        observer.detach();
        if (isTopFrame) {
          viewportReporter.stop();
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
      if (raw.type === "content/export-progress" && raw.payload) {
        if (
          mountedWidget?.isSaving &&
          (!session || !raw.sessionId || raw.sessionId === session.sessionId)
        ) {
          mountedWidget.updateSavingProgress(raw.payload);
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
                    captureCircleGesture:
                      response.captureCircleGesture !== false,
                    idlePauseTimeoutMs: normalizeIdlePauseTimeoutMs(
                      response.idlePauseTimeoutMs
                    ),
                    isPaused: Boolean(response.isPaused),
                    pausedDurationMs: response.pausedDurationMs,
                    pausedAtEpochMs: response.pausedAtEpochMs,
                  },
                  response.health
                );
              }
            })
            .catch(() => undefined);
        } else if (mountedWidget && raw.payload) {
          const nextPaused = Boolean(raw.payload.isPaused);
          isRemotePaused = nextPaused;
          if (typeof raw.payload.pausedDurationMs === "number") {
            syncedPausedDurationMs = Math.max(0, raw.payload.pausedDurationMs);
          }
          syncedPausedAtEpochMs = nextPaused
            ? (raw.payload.pausedAtEpochMs ?? syncedPausedAtEpochMs)
            : undefined;
          monitor?.syncRemotePauseState(nextPaused);
          mountedWidget.updatePauseState(nextPaused);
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
                captureCircleGesture: response.captureCircleGesture !== false,
                idlePauseTimeoutMs: normalizeIdlePauseTimeoutMs(
                  response.idlePauseTimeoutMs
                ),
                isPaused: Boolean(response.isPaused),
                pausedDurationMs: response.pausedDurationMs,
                pausedAtEpochMs: response.pausedAtEpochMs,
              }
            : undefined,
          response?.health
        );
      })
      .catch(() => undefined);
  }
}
