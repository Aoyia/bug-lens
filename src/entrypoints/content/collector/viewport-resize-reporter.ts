import { message } from "../../../shared/protocol";

function readTopViewport(): { width: number; height: number; dpr: number } {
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
}

/**
 * 顶层视口变化防抖上报器（120ms 防抖 + >=2px 变化去重，驱动 offscreen 录屏动态适配横竖屏与窗口缩放）。
 */
export function createTopViewportResizeReporter(
  getSession: () => { sessionId: string; nonce: string } | undefined
): {
  start(): void;
  stop(): void;
} {
  let viewportObserverActive = false;
  let viewportDebounceTimer: number | undefined;
  let lastReportedViewportW = 0;
  let lastReportedViewportH = 0;

  const onTopViewportResize = () => {
    if (!viewportObserverActive || !getSession()) return;
    if (viewportDebounceTimer !== undefined) {
      window.clearTimeout(viewportDebounceTimer);
    }
    viewportDebounceTimer = window.setTimeout(() => {
      viewportDebounceTimer = undefined;
      const activeSession = getSession();
      if (!viewportObserverActive || !activeSession) return;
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
              sessionId: activeSession.sessionId,
              nonce: activeSession.nonce,
              width,
              height,
              devicePixelRatio: dpr,
            },
            activeSession.sessionId,
            "background"
          )
        )
        .catch(() => undefined);
    }, 120);
  };

  return {
    start() {
      if (
        typeof window === "undefined" ||
        window.top !== window ||
        viewportObserverActive
      ) {
        return;
      }
      const initial = readTopViewport();
      lastReportedViewportW = initial.width;
      lastReportedViewportH = initial.height;
      viewportObserverActive = true;
      window.addEventListener("resize", onTopViewportResize);
      window.visualViewport?.addEventListener("resize", onTopViewportResize);
    },
    stop() {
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
    },
  };
}
