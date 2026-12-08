export const WORKSPACE_SPLIT_STORAGE_KEY = "bug-lens-workspace-split-ratio";

const DEFAULT_RESIZER_WIDTH_PX = 5;
const DEFAULT_MIN_LEFT_PX = 260;
const DEFAULT_MIN_RIGHT_PX = 320;
const DEFAULT_SPLIT_RATIO = 0.382;
const DEFAULT_ARIA_VALUE_NOW = "38";
const KEYBOARD_STEP_RATIO = 0.02;
const KEYBOARD_SHIFT_STEP_RATIO = 0.05;
const NARROW_FALLBACK_MIN_RATIO = 0.2;
const NARROW_FALLBACK_MAX_RATIO = 0.8;
const STORED_RATIO_MIN = 0.1;
const STORED_RATIO_MAX = 0.9;

const activeResizerCleanups = new WeakMap<object, () => void>();

export type ComputeWorkspaceSplitRatioParams = {
  containerWidth: number;
  desiredLeftPx: number;
  resizerWidthPx?: number;
  minLeftPx?: number;
  minRightPx?: number;
};

export type WorkspaceSplitRatioResult = {
  ratio: number;
  leftPct: number;
  leftPx: number;
};

export type BindWorkspaceResizerOptions = {
  storage?: Storage | null;
  resizerWidthPx?: number;
  minLeftPx?: number;
  minRightPx?: number;
};

const roundPct = (ratio: number) => Math.round(ratio * 10000) / 100;

/**
 * 计算左右工作区面板的合法分割比例与像素宽度。
 * 常规宽度下保证左侧不低于 minLeftPx、右侧不低于 minRightPx；
 * 容器过窄不足 minLeft + minRight + resizer 时按可用宽度比例降级。
 */
export function computeWorkspaceSplitRatio(
  params: ComputeWorkspaceSplitRatioParams
): WorkspaceSplitRatioResult {
  const {
    containerWidth,
    desiredLeftPx,
    resizerWidthPx = DEFAULT_RESIZER_WIDTH_PX,
    minLeftPx = DEFAULT_MIN_LEFT_PX,
    minRightPx = DEFAULT_MIN_RIGHT_PX,
  } = params;

  const fallback = {
    ratio: DEFAULT_SPLIT_RATIO,
    leftPct: roundPct(DEFAULT_SPLIT_RATIO),
    leftPx: 0,
  };
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return fallback;

  const safeResizerWidth = Number.isFinite(resizerWidthPx)
    ? Math.max(0, resizerWidthPx)
    : DEFAULT_RESIZER_WIDTH_PX;
  const availableWidth = containerWidth - safeResizerWidth;
  if (availableWidth <= 0) return fallback;

  const safeMinLeft = Number.isFinite(minLeftPx) ? Math.max(0, minLeftPx) : 0;
  const safeMinRight = Number.isFinite(minRightPx)
    ? Math.max(0, minRightPx)
    : 0;
  const safeDesired = Number.isFinite(desiredLeftPx)
    ? desiredLeftPx
    : availableWidth * DEFAULT_SPLIT_RATIO;

  const [minBound, maxBound] =
    availableWidth >= safeMinLeft + safeMinRight
      ? [safeMinLeft, availableWidth - safeMinRight]
      : [
          availableWidth * NARROW_FALLBACK_MIN_RATIO,
          availableWidth * NARROW_FALLBACK_MAX_RATIO,
        ];

  const leftPx = Math.min(maxBound, Math.max(minBound, safeDesired));
  const ratio = leftPx / containerWidth;
  return { ratio, leftPct: roundPct(ratio), leftPx };
}

function getSafeStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  try {
    const scope = globalThis as {
      window?: { localStorage?: Storage };
      localStorage?: Storage;
    };
    return scope.window?.localStorage ?? scope.localStorage ?? null;
  } catch {
    return null;
  }
}

function safeStorageOp<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function readStoredRatio(storage: Storage | null): number | null {
  if (!storage || typeof storage.getItem !== "function") return null;
  return safeStorageOp(() => {
    const raw = storage.getItem(WORKSPACE_SPLIT_STORAGE_KEY);
    if (raw == null) return null;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 && parsed < 1 ? parsed : null;
  }, null);
}

function readWidth(el: HTMLElement | null): number {
  const w = el?.getBoundingClientRect?.().width;
  return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 0;
}

/**
 * 为预览页与离线报告 `.zen-workspace` 绑定可拖拽垂直分隔栏（#workspace-resizer）。
 * 缺失必要 DOM 节点时安全返回空清理函数，兼容最小 mock 测试环境。
 */
export function bindWorkspaceResizer(
  root: Document,
  options: BindWorkspaceResizerOptions = {}
): () => void {
  const workspace = root?.querySelector?.(
    ".zen-workspace"
  ) as HTMLElement | null;
  const resizer = root?.querySelector?.(
    "#workspace-resizer"
  ) as HTMLElement | null;
  if (!workspace || !resizer) return () => {};

  if (typeof resizer === "object") activeResizerCleanups.get(resizer)?.();

  const leftPanel = root?.querySelector?.(
    ".zen-left-panel"
  ) as HTMLElement | null;
  const splitOpts = {
    resizerWidthPx: options.resizerWidthPx ?? DEFAULT_RESIZER_WIDTH_PX,
    minLeftPx: options.minLeftPx ?? DEFAULT_MIN_LEFT_PX,
    minRightPx: options.minRightPx ?? DEFAULT_MIN_RIGHT_PX,
  };
  const storage = getSafeStorage(options.storage);

  let latestRatio: number | null = null;
  let activeDragCleanup: (() => void) | null = null;

  const applySplit = (ratio: number, leftPct: number) => {
    latestRatio = ratio;
    workspace.style?.setProperty?.("--zen-workspace-left", `${leftPct}%`);
    workspace.classList?.add?.("zen-workspace--resized");
    resizer.setAttribute?.("aria-valuenow", String(Math.round(leftPct)));
  };

  const resetSplit = () => {
    latestRatio = null;
    workspace.style?.removeProperty?.("--zen-workspace-left");
    workspace.classList?.remove?.("zen-workspace--resized");
    resizer.setAttribute?.("aria-valuenow", DEFAULT_ARIA_VALUE_NOW);
    if (storage && typeof storage.removeItem === "function") {
      safeStorageOp(
        () => storage.removeItem(WORKSPACE_SPLIT_STORAGE_KEY),
        undefined
      );
    }
  };

  const persistRatio = (ratio: number) => {
    if (storage && typeof storage.setItem === "function") {
      safeStorageOp(
        () => storage.setItem(WORKSPACE_SPLIT_STORAGE_KEY, ratio.toFixed(4)),
        undefined
      );
    }
  };

  const getCurrentRatio = (containerWidth: number): number => {
    const inlineVal =
      workspace.style?.getPropertyValue?.("--zen-workspace-left") ?? "";
    const parsedPct = Number.parseFloat(inlineVal);
    if (Number.isFinite(parsedPct) && parsedPct > 0 && parsedPct < 100) {
      return parsedPct / 100;
    }
    const leftWidth = readWidth(leftPanel);
    if (leftWidth > 0 && containerWidth > 0) return leftWidth / containerWidth;
    return latestRatio ?? DEFAULT_SPLIT_RATIO;
  };

  // 初始化恢复本地存储的分割比例
  const storedRatio = readStoredRatio(storage);
  if (storedRatio !== null) {
    const containerWidth = readWidth(workspace);
    if (containerWidth > 0) {
      const c = computeWorkspaceSplitRatio({
        containerWidth,
        desiredLeftPx: storedRatio * containerWidth,
        ...splitOpts,
      });
      applySplit(c.ratio, c.leftPct);
    } else {
      const clamped = Math.min(
        STORED_RATIO_MAX,
        Math.max(STORED_RATIO_MIN, storedRatio)
      );
      applySplit(clamped, roundPct(clamped));
    }
  }

  const startDrag = (
    startX: number,
    mode: "pointer" | "mouse",
    pointerId?: number
  ) => {
    if (activeDragCleanup) return;
    const containerWidth = readWidth(workspace);
    if (containerWidth <= 0) return;

    const leftWidth = readWidth(leftPanel);
    const startLeftPx =
      leftWidth > 0
        ? leftWidth
        : getCurrentRatio(containerWidth) * containerWidth;

    resizer.classList?.add?.("dragging");
    const bodyStyle = root.body?.style;
    const prevCursor = bodyStyle?.cursor ?? "";
    const prevUserSelect = bodyStyle?.userSelect ?? "";
    if (bodyStyle) {
      bodyStyle.cursor = "col-resize";
      bodyStyle.userSelect = "none";
    }

    // 挂载全屏透明遮罩，防止拖拽经过 <video> 播放器时丢失指针事件
    let dragOverlay: HTMLElement | null = null;
    if (typeof root.createElement === "function" && root.body?.appendChild) {
      dragOverlay = root.createElement("div");
      if (dragOverlay?.style) {
        dragOverlay.style.cssText =
          "position:fixed;inset:0;z-index:9999;cursor:col-resize;";
      }
      root.body.appendChild(dragOverlay);
    }

    const captureTarget = resizer as HTMLElement & {
      setPointerCapture?: (id: number) => void;
      releasePointerCapture?: (id: number) => void;
    };
    if (mode === "pointer" && pointerId !== undefined) {
      safeStorageOp(
        () => captureTarget.setPointerCapture?.(pointerId),
        undefined
      );
    }

    let dragRatio: number | null = null;
    const handleMove = (moveEvent: Event) => {
      const clientX = (moveEvent as Partial<PointerEvent>).clientX;
      if (typeof clientX !== "number") return;
      const c = computeWorkspaceSplitRatio({
        containerWidth,
        desiredLeftPx: startLeftPx + (clientX - startX),
        ...splitOpts,
      });
      dragRatio = c.ratio;
      applySplit(c.ratio, c.leftPct);
    };

    const finishDrag = (persist: boolean) => {
      if (!activeDragCleanup) return;
      const cleanup = activeDragCleanup;
      activeDragCleanup = null;
      cleanup();
      if (persist && dragRatio !== null) persistRatio(dragRatio);
    };

    const handleEnd = () => finishDrag(true);
    const handleCancel = () => finishDrag(false);
    const bindings: Array<[string, EventListener]> =
      mode === "pointer"
        ? [
            ["pointermove", handleMove],
            ["pointerup", handleEnd],
            ["pointercancel", handleCancel],
          ]
        : [
            ["mousemove", handleMove],
            ["mouseup", handleEnd],
          ];
    for (const [ev, fn] of bindings) root.addEventListener?.(ev, fn);

    const globalWin = (globalThis as { window?: Window }).window;
    globalWin?.addEventListener?.("blur", handleCancel);

    activeDragCleanup = () => {
      resizer.classList?.remove?.("dragging");
      if (bodyStyle) {
        bodyStyle.cursor = prevCursor;
        bodyStyle.userSelect = prevUserSelect;
      }
      dragOverlay?.remove?.();
      for (const [ev, fn] of bindings) root.removeEventListener?.(ev, fn);
      if (mode === "pointer" && pointerId !== undefined) {
        safeStorageOp(
          () => captureTarget.releasePointerCapture?.(pointerId),
          undefined
        );
      }
      globalWin?.removeEventListener?.("blur", handleCancel);
    };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (typeof event.button === "number" && event.button !== 0) return;
    event.preventDefault?.();
    startDrag(event.clientX, "pointer", event.pointerId);
  };

  const onMouseDown = (event: MouseEvent) => {
    if (typeof PointerEvent !== "undefined") return;
    if (typeof event.button === "number" && event.button !== 0) return;
    event.preventDefault?.();
    startDrag(event.clientX, "mouse");
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const key = event.key;
    if (
      key !== "ArrowLeft" &&
      key !== "ArrowRight" &&
      key !== "Home" &&
      key !== "End"
    )
      return;
    const containerWidth = readWidth(workspace);
    if (containerWidth <= 0) return;
    event.preventDefault?.();

    const step = event.shiftKey
      ? KEYBOARD_SHIFT_STEP_RATIO
      : KEYBOARD_STEP_RATIO;
    const desiredLeftPx =
      key === "Home"
        ? 0
        : key === "End"
          ? containerWidth
          : (getCurrentRatio(containerWidth) +
              (key === "ArrowRight" ? step : -step)) *
            containerWidth;

    const c = computeWorkspaceSplitRatio({
      containerWidth,
      desiredLeftPx,
      ...splitOpts,
    });
    applySplit(c.ratio, c.leftPct);
    persistRatio(c.ratio);
  };

  const resizerListeners: Array<[string, EventListener]> = [
    ["pointerdown", onPointerDown as EventListener],
    ["mousedown", onMouseDown as EventListener],
    ["dblclick", resetSplit],
    ["keydown", onKeyDown as EventListener],
  ];
  for (const [ev, fn] of resizerListeners) resizer.addEventListener?.(ev, fn);

  const cleanup = () => {
    if (
      typeof resizer === "object" &&
      activeResizerCleanups.get(resizer) === cleanup
    ) {
      activeResizerCleanups.delete(resizer);
    }
    activeDragCleanup?.();
    activeDragCleanup = null;
    for (const [ev, fn] of resizerListeners)
      resizer.removeEventListener?.(ev, fn);
  };

  if (typeof resizer === "object") activeResizerCleanups.set(resizer, cleanup);
  return cleanup;
}
