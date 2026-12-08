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

const REGION_SAMPLE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.25, 0.25],
  [0.75, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
];

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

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
