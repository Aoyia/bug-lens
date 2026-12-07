import type { PrivacyMode } from "../../../domain/privacy-policy";
import { findSmallestCommonAncestor } from "../../../screenshot/probes/spatial-geometry";
import type { TargetDomSnapshot } from "../../../shared/protocol";
import { buildDomSnapshot } from "./dom-snapshot";

/** 与截图选区控制器一致的拖拽启动阈值（px） */
export const DRAG_THRESHOLD_PX = 5;

/** 手动自由框选最小有效宽高（px），小于该阈值视为误拖并静默忽略 */
export const MIN_REGION_SIZE_PX = 10;

export type ViewportRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

const REGION_SAMPLE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.25, 0.25],
  [0.75, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isDegenerateRootElement(el: Element | null | undefined): boolean {
  if (!el) return true;
  const tag = el.tagName?.toLowerCase?.() ?? "";
  return tag === "html" || tag === "body";
}

/**
 * 判断指针移动位移是否达到触发拖拽拉框的阈值。
 */
export function isDragExceededThreshold(
  start: { x: number; y: number },
  current: { x: number; y: number }
): boolean {
  return (
    Math.abs(current.x - start.x) >= DRAG_THRESHOLD_PX ||
    Math.abs(current.y - start.y) >= DRAG_THRESHOLD_PX
  );
}

/**
 * 归一化任意方向拖拽形成的矩形，并将其钳制在当前视口边界内。
 */
export function normalizeDragRect(
  start: { x: number; y: number },
  current: { x: number; y: number },
  viewport: { width: number; height: number }
): ViewportRect {
  const maxWidth = Math.max(1, viewport.width);
  const maxHeight = Math.max(1, viewport.height);
  const x1 = clamp(start.x, 0, maxWidth);
  const y1 = clamp(start.y, 0, maxHeight);
  const x2 = clamp(current.x, 0, maxWidth);
  const y2 = clamp(current.y, 0, maxHeight);

  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

/**
 * 判断矩形是否满足最小有效尺寸。
 */
export function isValidRegionRect(rect: ViewportRect): boolean {
  return rect.width >= MIN_REGION_SIZE_PX && rect.height >= MIN_REGION_SIZE_PX;
}

/**
 * 通过五点采样 + 最小公共祖先算法，为手动框选区域反推最合理的参考 DOM 锚点。
 * 当采样均未命中非根元素时回退至 fallbackEl（如 document.body）。
 */
export function resolveRegionAnchorElement(
  rect: ViewportRect,
  elementAtPoint: (x: number, y: number) => Element | undefined,
  fallbackEl?: Element | null
): Element | undefined {
  const hits: Element[] = [];

  for (const [fx, fy] of REGION_SAMPLE_OFFSETS) {
    const sampleX = rect.left + rect.width * fx;
    const sampleY = rect.top + rect.height * fy;
    const candidate = elementAtPoint(sampleX, sampleY);
    if (!candidate || isDegenerateRootElement(candidate)) continue;
    if (!hits.includes(candidate)) {
      hits.push(candidate);
    }
  }

  if (hits.length === 0) {
    return fallbackEl ?? undefined;
  }
  if (hits.length === 1) {
    return hits[0];
  }

  const lca = findSmallestCommonAncestor(hits);
  if (lca && !isDegenerateRootElement(lca)) {
    return lca;
  }
  return hits[0];
}

/**
 * 构建手动框选区域的 TargetDomSnapshot：
 * 保留参考锚点的组件树、祖先链与样式上下文，并将 boundingBox 精确覆写为框选矩形。
 */
export function buildRegionTargetSnapshot(
  rect: ViewportRect,
  anchorEl: Element | undefined,
  privacyMode: PrivacyMode
): TargetDomSnapshot {
  const boundingBox = {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };

  if (!anchorEl) {
    return {
      capturedAtEpochMs: Date.now(),
      selectionKind: "region",
      element: {
        tagName: "region",
        classNames: [],
        attributes: {},
        boundingBox,
        locators: [],
      },
      ancestors: [],
      state: {},
      computedStyle: {},
    };
  }

  const baseSnapshot = buildDomSnapshot(anchorEl, privacyMode);
  return {
    ...baseSnapshot,
    selectionKind: "region",
    element: {
      ...baseSnapshot.element,
      boundingBox,
    },
  };
}
