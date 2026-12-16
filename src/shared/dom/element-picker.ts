/** 拖拽启动/防误触统一阈值（px） */
export const DRAG_THRESHOLD_PX = 5;

/** 自由框选最小有效宽高（px） */
export const MIN_REGION_SIZE_PX = 10;

const OVERLAY_HOST_SELECTOR =
  '#__wbr_recording_widget__, #__wbr_issue_selection__, #__wbr_issue_editor__, #__wbr_overlay_container__, #bug-lens-screenshot-host, [data-wbr-ignore="true"]';

/**
 * 判断元素是否属于 Bug Lens 自身注入的挂件/选区/编辑器/截图覆盖层。
 */
export function isIgnoredOverlayElement(
  el: Element | null | undefined
): boolean {
  if (!el) return false;
  const target =
    typeof Element !== "undefined" && !(el instanceof Element)
      ? (el as unknown as Node).parentElement
      : el;
  if (!target) return false;
  if (
    target.id === "bug-lens-screenshot-host" ||
    target.id?.startsWith?.("__wbr_") ||
    target.getAttribute?.("data-wbr-ignore") === "true"
  ) {
    return true;
  }
  if (target.closest?.(OVERLAY_HOST_SELECTOR)) return true;
  const root = target.getRootNode?.();
  return Boolean(
    root &&
    typeof ShadowRoot !== "undefined" &&
    root instanceof ShadowRoot &&
    root.host &&
    isIgnoredOverlayElement(root.host)
  );
}

export interface ElementAtPointOptions {
  /** 跳过 documentElement / body（如放大镜元素探测与吸附框） */
  excludeRoot?: boolean;
  /** 命中探测期间临时置为 pointer-events: none 的遮罩层 */
  hideElement?: HTMLElement;
}

/**
 * 统一 ignore 过滤的坐标命中探测：优先 elementsFromPoint，降级 elementFromPoint。
 */
export function elementAtPoint(
  x: number,
  y: number,
  options?: ElementAtPointOptions
): Element | null {
  const hideEl = options?.hideElement;
  const prevPointerEvents = hideEl?.style.pointerEvents;
  if (hideEl) hideEl.style.pointerEvents = "none";
  try {
    const isValid = (el: Element | null | undefined): el is Element => {
      if (!el || isIgnoredOverlayElement(el)) return false;
      if (
        options?.excludeRoot &&
        (el === document.documentElement || el === document.body)
      ) {
        return false;
      }
      return true;
    };

    if (typeof document.elementsFromPoint === "function") {
      const list = document.elementsFromPoint(x, y);
      for (const el of list) {
        if (isValid(el)) return el;
      }
      return null;
    }

    if (typeof document.elementFromPoint === "function") {
      const el = document.elementFromPoint(x, y);
      return isValid(el) ? el : null;
    }

    return null;
  } finally {
    if (hideEl && prevPointerEvents != null) {
      hideEl.style.pointerEvents = prevPointerEvents;
    }
  }
}

/** 格式化选区尺寸角标文案 */
export function formatSizeBadge(
  width: number,
  height: number,
  separator: "×" | "x" = "×"
): string {
  return `${Math.round(width)} ${separator} ${Math.round(height)}`;
}

/** 根据选区顶边空间自动切换尺寸角标位置（上方不足时内嵌左上角） */
export function positionSizeBadge(
  badge: HTMLElement,
  rectTop: number,
  options?: { threshold?: number; aboveTop?: string; insideOffset?: string }
): void {
  const threshold = options?.threshold ?? 28;
  const aboveTop = options?.aboveTop ?? "-24px";
  const insideOffset = options?.insideOffset ?? "6px";
  if (rectTop < threshold) {
    badge.style.top = insideOffset;
    badge.style.left = insideOffset;
  } else {
    badge.style.top = aboveTop;
    badge.style.left = "0";
  }
}
