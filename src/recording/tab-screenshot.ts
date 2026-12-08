import { withTimeout } from "../shared/utils.ts";

export type ActiveTabSessionRef = {
  target: { tabId: number; windowId?: number };
  targets?: Array<{ tabId: number }>;
};

export type AssertTargetTabActiveOptions = {
  session: ActiveTabSessionRef;
  targetTabId?: number;
  windowId?: number;
  /** 为 true 时按 windowId 过滤活动标签页查询（如问题现场标记场景）。 */
  scopeToWindow?: boolean;
  errorMessage: string;
};

/**
 * 断言录制目标标签页当前处于激活态（captureVisibleTab 仅能截取当前可见标签页）。
 */
export async function assertTargetTabIsActive(
  options: AssertTargetTabActiveOptions
): Promise<void> {
  const { session, targetTabId, windowId, scopeToWindow, errorMessage } =
    options;
  const query: chrome.tabs.QueryInfo = { active: true };
  if (scopeToWindow) {
    if (typeof windowId === "number") {
      query.windowId = windowId;
    } else if (typeof session.target.windowId === "number") {
      query.windowId = session.target.windowId;
    }
  }
  const activeTabs = await chrome.tabs.query(query);
  const expectedTabId = targetTabId ?? session.target.tabId;
  const isTargetActive = activeTabs.some(
    (tab) =>
      tab.id === expectedTabId ||
      tab.id === session.target.tabId ||
      Boolean(session.targets?.some((t) => t.tabId === tab.id))
  );
  if (!isTargetActive) {
    throw new Error(`TARGET_TAB_NOT_ACTIVE: ${errorMessage}`);
  }
}

/**
 * 兼容 Promise 与 callback 两种形态调用 chrome.tabs.captureVisibleTab。
 */
function captureVisibleTabCompat(
  windowId: number | undefined,
  formatOptions: { format: "jpeg" | "png"; quality?: number }
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let resolved = false;
    const done = (err: unknown, dataUrl?: string) => {
      if (resolved) return;
      resolved = true;
      if (err) reject(err);
      else if (dataUrl) resolve(dataUrl);
      else reject(new Error("CAPTURE_VISIBLE_TAB_EMPTY"));
    };

    const cb = (dataUrl?: string) => {
      const lastErr =
        typeof chrome !== "undefined" ? chrome.runtime?.lastError : undefined;
      if (lastErr) {
        done(new Error(lastErr.message || String(lastErr)));
      } else {
        done(undefined, dataUrl);
      }
    };

    try {
      const captureFn = chrome.tabs.captureVisibleTab as unknown as (
        ...args: unknown[]
      ) => Promise<string> | void;
      const callRes =
        typeof windowId === "number"
          ? captureFn(windowId, formatOptions, cb)
          : captureFn(formatOptions, cb);

      if (callRes && typeof callRes.then === "function") {
        callRes.then(
          (res: string) => done(undefined, res),
          (err: unknown) => done(err)
        );
      }
    } catch (syncErr) {
      done(syncErr);
    }
  });
}

export type CaptureTabScreenshotOptions = {
  tabId?: number;
  windowId?: number;
  /** 为 true 且未指定正数 windowId 时，显式回退传入 chrome.windows.WINDOW_ID_CURRENT。 */
  defaultToCurrentWindow?: boolean;
  /** 跳过 CDP 通道（如命中该 Tab 的熔断冷却期）。 */
  skipCdp?: boolean;
  cdpTimeoutMs?: number;
  visibleTabTimeoutMs?: number;
  quality?: number;
  signal?: AbortSignal;
  onCdpTimeout?: (tabId: number) => void;
};

/**
 * 统一标签页截屏降级链路：
 * 1. 优先尝试 CDP `Page.captureScreenshot`（无每秒 2 次配额限制，在 DevTools 移动仿真下精准捕获逻辑视口）；
 * 2. CDP 未附着/受限/超时/失败时无缝降级至 `chrome.tabs.captureVisibleTab`。
 */
export async function captureTabScreenshot(
  options: CaptureTabScreenshotOptions
): Promise<string> {
  const {
    tabId,
    windowId,
    defaultToCurrentWindow = false,
    skipCdp = false,
    cdpTimeoutMs = 2500,
    visibleTabTimeoutMs,
    quality = 92,
    signal,
    onCdpTimeout,
  } = options;

  if (signal?.aborted) {
    throw new Error("CAPTURE_ABORTED");
  }

  // 1. 优先尝试 CDP Page.captureScreenshot
  if (
    !skipCdp &&
    typeof tabId === "number" &&
    typeof chrome !== "undefined" &&
    chrome.debugger &&
    typeof chrome.debugger.sendCommand === "function"
  ) {
    try {
      const cdpTask = Promise.resolve().then(
        () =>
          chrome.debugger.sendCommand({ tabId }, "Page.captureScreenshot", {
            format: "jpeg",
            quality,
            fromSurface: true,
            captureBeyondViewport: false,
          }) as Promise<{ data?: string }>
      );
      const res = await withTimeout(
        cdpTask,
        cdpTimeoutMs,
        "CDP_CAPTURE_TIMEOUT",
        signal
      );
      if (res?.data) {
        return `data:image/jpeg;base64,${res.data}`;
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (signal?.aborted || errMsg === "CAPTURE_ABORTED") {
        throw err;
      }
      if (errMsg === "CDP_CAPTURE_TIMEOUT") {
        onCdpTimeout?.(tabId);
      }
      // CDP 未附着、受限、超时或断开时降级走 captureVisibleTab
    }
  }

  if (signal?.aborted) {
    throw new Error("CAPTURE_ABORTED");
  }

  // 2. 降级走 chrome.tabs.captureVisibleTab
  if (
    typeof chrome !== "undefined" &&
    chrome.tabs &&
    typeof chrome.tabs.captureVisibleTab === "function"
  ) {
    const effectiveWindowId =
      typeof windowId === "number" && (defaultToCurrentWindow || windowId > 0)
        ? windowId
        : defaultToCurrentWindow
          ? chrome.windows?.WINDOW_ID_CURRENT
          : undefined;

    const tabTask = captureVisibleTabCompat(effectiveWindowId, {
      format: "jpeg",
      quality,
    });
    const res =
      typeof visibleTabTimeoutMs === "number"
        ? await withTimeout(
            tabTask,
            visibleTabTimeoutMs,
            "CAPTURE_VISIBLE_TAB_TIMEOUT",
            signal
          )
        : await tabTask;

    if (res) {
      return res;
    }
  }

  throw new Error("NO_SCREENSHOT_CHANNEL_AVAILABLE");
}
