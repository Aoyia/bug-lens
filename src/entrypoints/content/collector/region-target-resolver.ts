import type { PrivacyMode } from "../../../domain/privacy-policy";
import { findSmallestCommonAncestor } from "../../../screenshot/probes/spatial-geometry";
import type { TargetDomSnapshot } from "../../../shared/protocol";
import {
  DRAG_THRESHOLD_PX,
  MIN_REGION_SIZE_PX,
} from "../../../shared/dom/element-picker";
import { buildDomSnapshot } from "./dom-snapshot";

export { DRAG_THRESHOLD_PX, MIN_REGION_SIZE_PX };

export type ViewportRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type CircleTargetResolution = {
  snapshot: TargetDomSnapshot;
  anchorElement?: Element;
  highlightRect: ViewportRect;
  targetKind: "element" | "region";
};

const REGION_SAMPLE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.25, 0.25],
  [0.75, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
];

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function clampRectToViewport(
  rect: ViewportRect,
  viewport: { width: number; height: number }
): ViewportRect {
  const maxWidth = Math.max(1, viewport.width);
  const maxHeight = Math.max(1, viewport.height);
  const rawLeft = Number.isFinite(rect.left) ? rect.left : 0;
  const rawTop = Number.isFinite(rect.top) ? rect.top : 0;
  const width = Math.max(0, Number.isFinite(rect.width) ? rect.width : 0);
  const height = Math.max(0, Number.isFinite(rect.height) ? rect.height : 0);
  const left = clamp(rawLeft, 0, maxWidth);
  const top = clamp(rawTop, 0, maxHeight);
  const right = clamp(rawLeft + width, 0, maxWidth);
  const bottom = clamp(rawTop + height, 0, maxHeight);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function isDegenerateRootElement(el: Element | null | undefined): boolean {
  if (!el) return true;
  const tag = el.tagName?.toLowerCase?.() ?? "";
  return tag === "html" || tag === "body";
}

export function isDragExceededThreshold(
  start: { x: number; y: number },
  current: { x: number; y: number }
): boolean {
  return (
    Math.abs(current.x - start.x) >= DRAG_THRESHOLD_PX ||
    Math.abs(current.y - start.y) >= DRAG_THRESHOLD_PX
  );
}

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

export function isValidRegionRect(rect: ViewportRect): boolean {
  return rect.width >= MIN_REGION_SIZE_PX && rect.height >= MIN_REGION_SIZE_PX;
}

export function resolveRegionAnchorElement(
  rect: ViewportRect,
  elementAtPoint: (x: number, y: number) => Element | undefined,
  fallbackEl?: Element | null
): Element | undefined {
  const hits: Element[] = [];
  for (const [fx, fy] of REGION_SAMPLE_OFFSETS) {
    const candidate = elementAtPoint(
      rect.left + rect.width * fx,
      rect.top + rect.height * fy
    );
    if (!candidate || isDegenerateRootElement(candidate)) continue;
    if (!hits.includes(candidate)) hits.push(candidate);
  }
  if (hits.length === 0) return fallbackEl ?? undefined;
  if (hits.length === 1) return hits[0];
  const lca = findSmallestCommonAncestor(hits);
  return lca && !isDegenerateRootElement(lca) ? lca : hits[0];
}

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
    element: { ...baseSnapshot.element, boundingBox },
  };
}

/**
 * 将圆圈手势解析为忠于绘制区域的 DOM 目标。
 *
 * highlightRect 始终是视口裁剪后的圆圈矩形；DOM 命中只用于补充
 * 标签、文本、定位器与组件上下文，不得反向扩张圈选区域。
 */
export function resolveCircleTargetSnapshot(
  circleRect: ViewportRect,
  viewport: { width: number; height: number },
  elementAtPoint: (x: number, y: number) => Element | undefined,
  privacyMode: PrivacyMode
): CircleTargetResolution {
  const faithfulRect = clampRectToViewport(circleRect, viewport);
  const circleArea = Math.max(1, circleRect.width * circleRect.height);
  const viewportArea = Math.max(1, viewport.width * viewport.height);

  const isCompactSemanticCandidate = (element: Element): boolean => {
    try {
      const raw = element.getBoundingClientRect();
      const rect = clampRectToViewport(
        {
          left: raw.left,
          top: raw.top,
          width: raw.width,
          height: raw.height,
        },
        viewport
      );
      if (rect.width <= 0 || rect.height <= 0) {
        return false;
      }
      const elementArea = rect.width * rect.height;
      if (elementArea > circleArea * 4) {
        return false;
      }
      if (
        rect.width > Math.max(circleRect.width * 2.2, circleRect.width + 160)
      ) {
        return false;
      }
      if (
        rect.height > Math.max(circleRect.height * 2.2, circleRect.height + 160)
      ) {
        return false;
      }
      if (elementArea > viewportArea * 0.5 && circleArea < viewportArea * 0.2) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  const centerCandidate = elementAtPoint(
    faithfulRect.left + faithfulRect.width / 2,
    faithfulRect.top + faithfulRect.height / 2
  );
  const centerElement = isDegenerateRootElement(centerCandidate)
    ? undefined
    : centerCandidate;
  const lcaCandidate = resolveRegionAnchorElement(faithfulRect, elementAtPoint);
  const lcaElement = isDegenerateRootElement(lcaCandidate)
    ? undefined
    : lcaCandidate;

  let anchorElement: Element | undefined;
  if (lcaElement && isCompactSemanticCandidate(lcaElement)) {
    anchorElement = lcaElement;
  } else if (centerElement && isCompactSemanticCandidate(centerElement)) {
    anchorElement = centerElement;
  } else if (centerElement) {
    anchorElement = centerElement;
  } else {
    anchorElement = lcaElement;
  }

  return {
    snapshot: buildRegionTargetSnapshot(
      faithfulRect,
      anchorElement,
      privacyMode
    ),
    anchorElement,
    highlightRect: faithfulRect,
    targetKind: "region",
  };
}
