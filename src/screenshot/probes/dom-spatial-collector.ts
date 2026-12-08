import type {
  AnnotationItem,
  BoxModelGeometry,
  DomAnchorNode,
  DomAncestorNode,
  DomContextTreeV2,
  DomLeafNode,
  DomTreeNode,
  FlexSqueezeRiskInfo,
  GridItemContextInfo,
  LayoutContextInfo,
  RectBounds,
  SelectOptionItem,
  SelectStateSnapshot,
  TextOverflowInfo,
} from "../../domain/screenshot-payload";
import type { FrameworkProbeEntry } from "../../shared/protocol";
import { isEn, t } from "../../shared/i18n";
import {
  coverageRatio,
  findSmallestCommonAncestor,
  isPointInsideRect,
  isRectIntersecting,
  pruneAncestorElements,
} from "./spatial-geometry";

export {
  coverageRatio,
  findSmallestCommonAncestor,
  isPointInsideRect,
  isRectIntersecting,
  pruneAncestorElements,
};

declare module "../../domain/screenshot-payload" {
  interface DomAnchorNode {
    componentFile?: string;
    componentLine?: number;
  }
  interface DomLeafNode {
    componentFile?: string;
    componentLine?: number;
  }
  interface DomTreeNode {
    componentFile?: string;
    componentLine?: number;
  }
  interface DomAncestorNode {
    componentFile?: string;
  }
}

/** 主世界框架探针：content script 隔离世界读不到 __vue__/__reactFiber$ 等 expando 属性，须注入页面主世界读取 */
export interface FrameworkProbeFn {
  (elements: Element[]): Promise<Map<Element, FrameworkProbeEntry>>;
}

export interface DomSpatialCollectOptions {
  cropBounds: RectBounds;
  annotations?: AnnotationItem[];
  rootElement?: HTMLElement;
  /** 可选：对已选定的候选元素执行主世界组件探针（无则回退为隔离世界内的同步检测） */
  probeFramework?: FrameworkProbeFn;
  /** 开启样式微调模式：无损收集全量盒模型尺寸与弹性布局上下文 */
  styleAdjustmentMode?: boolean;
  /** 关闭剪枝逻辑：收集全页 DOM 元素而不是仅收集与选区相交的元素 */
  disablePruning?: boolean;
}

const ANNOTATION_COVERAGE_THRESHOLD = 0.5;
const MAX_LEAVES = 20;
const EXPOSURE_TOP_K = 50;
const MAX_SELECTOR_PATH_DEPTH = 8;

/** 单次采集作用域的 DOM 几何/样式只读缓存：每元素最多调用 1 次 getBoundingClientRect 与 getComputedStyle */
interface DomProbeCache {
  rectMap: WeakMap<Element, DOMRect | null>;
  boundsMap: WeakMap<Element, RectBounds>;
  styleMap: WeakMap<Element, CSSStyleDeclaration | null>;
  visibilityMap: WeakMap<Element, "visible" | "hidden_css" | "zero_size">;
  exposureMap: WeakMap<Element, ElementExposureResult>;
  errorSignalMap: WeakMap<Element, boolean>;
}

function createDomProbeCache(): DomProbeCache {
  return {
    rectMap: new WeakMap(),
    boundsMap: new WeakMap(),
    styleMap: new WeakMap(),
    visibilityMap: new WeakMap(),
    exposureMap: new WeakMap(),
    errorSignalMap: new WeakMap(),
  };
}

function getCachedRect(el: Element, cache?: DomProbeCache): DOMRect | null {
  if (!el || typeof el.getBoundingClientRect !== "function") return null;
  if (cache?.rectMap.has(el)) return cache.rectMap.get(el) ?? null;
  const rect = el.getBoundingClientRect() ?? null;
  cache?.rectMap.set(el, rect);
  return rect;
}

function getCachedBounds(el: Element, cache?: DomProbeCache): RectBounds {
  const cached = cache?.boundsMap.get(el);
  if (cached) return cached;
  const rect = getCachedRect(el, cache);
  const bounds: RectBounds = rect
    ? {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
    : { x: 0, y: 0, width: 0, height: 0 };
  cache?.boundsMap.set(el, bounds);
  return bounds;
}

function getCachedStyle(
  el: Element,
  cache?: DomProbeCache
): CSSStyleDeclaration | null {
  if (
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return null;
  }
  if (cache?.styleMap.has(el)) return cache.styleMap.get(el) ?? null;
  let style: CSSStyleDeclaration | null = null;
  try {
    style = window.getComputedStyle(el);
  } catch {
    style = null;
  }
  cache?.styleMap.set(el, style);
  return style;
}

const DROPPABLE_STYLE_VALUES: Record<string, ReadonlySet<string>> = {
  backgroundColor: new Set(["rgba(0, 0, 0, 0)", "transparent"]),
  display: new Set(["block", "inline"]),
  position: new Set(["static"]),
  flexDirection: new Set(["row", "normal"]),
  justifyContent: new Set(["normal"]),
  alignItems: new Set(["normal", "stretch"]),
  zIndex: new Set(["auto"]),
  overflow: new Set(["visible"]),
  opacity: new Set(["1"]),
  visibility: new Set(["visible"]),
  fontWeight: new Set(["400", "normal"]),
};

const KEY_STYLE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["color", "color"],
  ["backgroundColor", "background-color"],
  ["fontSize", "font-size"],
  ["fontWeight", "font-weight"],
  ["lineHeight", "line-height"],
  ["boxSizing", "box-sizing"],
  ["letterSpacing", "letter-spacing"],
  ["textAlign", "text-align"],
  ["display", "display"],
  ["position", "position"],
  ["flexDirection", "flex-direction"],
  ["justifyContent", "justify-content"],
  ["alignItems", "align-items"],
  ["zIndex", "z-index"],
  ["overflow", "overflow"],
  ["opacity", "opacity"],
  ["visibility", "visibility"],
];

const LAYOUT_STYLE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["display", "display"],
  ["position", "position"],
  ["flexDirection", "flex-direction"],
  ["zIndex", "z-index"],
  ["overflow", "overflow"],
  ["opacity", "opacity"],
];

const SENSITIVE_INPUT_ATTR_RE =
  /(password|passwd|pwd|passcode|pin|secret|token|apikey|api_key|access_key|private_key|cvv|cvc|csc|credit.?card|card.?number|ssn|id.?card)/i;
const SENSITIVE_AUTOCOMPLETE_RE =
  /(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/i;
const ERROR_SIGNAL_RE =
  /error|invalid|danger|warning|fail|disabled|alert|tooltip/;

/** 该样式键值是否为默认值/无信息值（可丢弃） */
export function shouldDropComputedStyle(key: string, value: string): boolean {
  if (!value) return true;
  return DROPPABLE_STYLE_VALUES[key]?.has(value) ?? false;
}

function readComputedStylePairs(
  el: Element,
  pairs: ReadonlyArray<readonly [string, string]>,
  keepDefaults: boolean,
  cache?: DomProbeCache
): Record<string, string> {
  const style = getCachedStyle(el, cache);
  if (!style || typeof style.getPropertyValue !== "function") return {};
  const res: Record<string, string> = {};
  for (let i = 0; i < pairs.length; i++) {
    const [camelKey, kebabKey] = pairs[i];
    const val = style.getPropertyValue(kebabKey);
    if (val && (keepDefaults || !shouldDropComputedStyle(camelKey, val))) {
      res[camelKey] = val;
    }
  }
  return res;
}

/** 提取关键的布局与外观 Computed Styles（过滤默认值，锚点专用） */
export function extractKeyComputedStyles(
  el: Element,
  styleAdjustmentMode = true,
  cache?: DomProbeCache
): Record<string, string> {
  try {
    return readComputedStylePairs(
      el,
      KEY_STYLE_PAIRS,
      styleAdjustmentMode,
      cache
    );
  } catch {
    return {};
  }
}

/** 仅提取布局差异样式（叶子/祖先用，比锚点更精简） */
export function extractLayoutStyles(
  el: Element,
  cache?: DomProbeCache
): Record<string, string> {
  try {
    return readComputedStylePairs(el, LAYOUT_STYLE_PAIRS, false, cache);
  } catch {
    return {};
  }
}

function parsePx(val: string | undefined): number {
  return parseFloat(val || "") || 0;
}

function readBoxEdges(
  style: CSSStyleDeclaration,
  prefix: "margin" | "padding" | "border"
) {
  const s = style as any;
  const suffix = prefix === "border" ? "Width" : "";
  return {
    top: parsePx(s[`${prefix}Top${suffix}`]),
    right: parsePx(s[`${prefix}Right${suffix}`]),
    bottom: parsePx(s[`${prefix}Bottom${suffix}`]),
    left: parsePx(s[`${prefix}Left${suffix}`]),
  };
}

/** 提取无损盒模型几何体 (Box-Model Geometry) */
export function extractBoxModelGeometry(
  el: Element,
  cache?: DomProbeCache
): BoxModelGeometry | undefined {
  if (
    typeof window === "undefined" ||
    !el ||
    typeof el.getBoundingClientRect !== "function"
  ) {
    return undefined;
  }
  try {
    const style = getCachedStyle(el, cache);
    if (!style) return undefined;
    const margin = readBoxEdges(style, "margin");
    const padding = readBoxEdges(style, "padding");
    const border = readBoxEdges(style, "border");
    const renderedRect = getCachedBounds(el, cache);
    const contentWidth = Math.max(
      0,
      renderedRect.width -
        (padding.left + padding.right + border.left + border.right)
    );
    const contentHeight = Math.max(
      0,
      renderedRect.height -
        (padding.top + padding.bottom + border.top + border.bottom)
    );
    return {
      boxSizing: style.boxSizing || "content-box",
      margin,
      padding,
      border,
      contentSize: {
        width: Math.round(contentWidth * 100) / 100,
        height: Math.round(contentHeight * 100) / 100,
      },
      renderedRect,
    };
  } catch {
    return undefined;
  }
}

/** 检测 DOM 节点在 Flex 父级下的弹性挤压风险 */
export function detectFlexSqueezeRisk(
  el: Element,
  style: CSSStyleDeclaration,
  isFlexParent: boolean,
  cachedRect?: DOMRect | null
): FlexSqueezeRiskInfo | undefined {
  if (!isFlexParent) return undefined;
  const flexShrink = parseFloat(style.flexShrink) ?? 1;
  if (flexShrink <= 0) return undefined;

  const htmlEl = el as HTMLElement;
  const rect =
    cachedRect !== undefined
      ? cachedRect
      : htmlEl.getBoundingClientRect
        ? htmlEl.getBoundingClientRect()
        : null;
  if (!rect || rect.width <= 0) return undefined;

  const renderedWidth = rect.width;
  const intrinsicWidth = Math.max(
    htmlEl.scrollWidth || 0,
    Math.ceil(renderedWidth)
  );
  const squeezedWidthDelta = Math.max(0, intrinsicWidth - renderedWidth);
  const squeezeRatio =
    intrinsicWidth > 0 ? squeezedWidthDelta / intrinsicWidth : 0;
  if (!(squeezedWidthDelta > 4 && squeezeRatio > 0.05)) return undefined;

  return {
    isSqueezed: true,
    intrinsicWidth: Math.round(intrinsicWidth),
    renderedWidth: Math.round(renderedWidth),
    squeezedWidthDelta: Math.round(squeezedWidthDelta),
    squeezeRatio: Math.round(squeezeRatio * 100) / 100,
    flexShrink,
    reason: isEn()
      ? `Intrinsic width ${Math.round(intrinsicWidth)}px, but compressed by parent Flex constraints (flex-shrink=${flexShrink}), losing ${Math.round(squeezedWidthDelta)}px (${Math.round(squeezeRatio * 100)}%)`
      : `固有内容宽为 ${Math.round(intrinsicWidth)}px，但因父元素 Flex 限制且 flex-shrink=${flexShrink}，被强制挤压损耗了 ${Math.round(squeezedWidthDelta)}px (${Math.round(squeezeRatio * 100)}%)`,
  };
}

/** 检测 DOM 节点发生的 CSS Overflow 文本截断及溢出 */
export function detectTextOverflow(
  el: Element,
  style: CSSStyleDeclaration
): TextOverflowInfo | undefined {
  const htmlEl = el as HTMLElement;
  if (
    !htmlEl ||
    typeof htmlEl.scrollWidth !== "number" ||
    typeof htmlEl.clientWidth !== "number"
  ) {
    return undefined;
  }

  const isOverflowHidden =
    style.overflowX === "hidden" ||
    style.overflowY === "hidden" ||
    style.overflow === "hidden" ||
    style.overflowX === "clip" ||
    style.overflowY === "clip";
  if (!isOverflowHidden) return undefined;

  const scrollW = htmlEl.scrollWidth;
  const clientW = htmlEl.clientWidth;
  const scrollH = htmlEl.scrollHeight;
  const clientH = htmlEl.clientHeight;
  const widthOverflowDelta = Math.max(0, scrollW - clientW);
  const heightOverflowDelta = Math.max(0, scrollH - clientH);

  const hasWidthTruncation =
    widthOverflowDelta > 2 && style.textOverflow === "ellipsis";
  const hasMultiLineClamp =
    heightOverflowDelta > 2 &&
    style.webkitLineClamp !== "none" &&
    Boolean(style.webkitLineClamp);
  if (
    !hasWidthTruncation &&
    !hasMultiLineClamp &&
    widthOverflowDelta <= 2 &&
    heightOverflowDelta <= 2
  ) {
    return undefined;
  }

  const truncationType: "single_line" | "multi_line" | "overflow_hidden" =
    hasWidthTruncation
      ? "single_line"
      : hasMultiLineClamp
        ? "multi_line"
        : "overflow_hidden";

  return {
    isTruncated: true,
    truncationType,
    scrollDimension: { width: scrollW, height: scrollH },
    clientDimension: { width: clientW, height: clientH },
    overflowDelta: { width: widthOverflowDelta, height: heightOverflowDelta },
    reason: isEn()
      ? `Element has ${truncationType} text truncation/overflow, actual content size ${scrollW}x${scrollH}px, viewport-clipped size ${clientW}x${clientH}px (overflow: ${widthOverflowDelta}px wide / ${heightOverflowDelta}px high)`
      : `元素发生 ${truncationType} 文本截断/溢出，实际内容尺寸 ${scrollW}x${scrollH}px，视区裁剪尺寸 ${clientW}x${clientH}px (损耗截断: ${widthOverflowDelta}px 宽 / ${heightOverflowDelta}px 高)`,
  };
}

/** 检测 CSS Grid 网格轨道溢出及撑爆风险 */
export function detectGridOverflow(
  el: Element,
  style: CSSStyleDeclaration,
  parentStyle: CSSStyleDeclaration | null,
  cachedRect?: DOMRect | null
): GridItemContextInfo | undefined {
  if (!parentStyle || !parentStyle.display.includes("grid")) return undefined;

  const htmlEl = el as HTMLElement;
  const rect =
    cachedRect !== undefined
      ? cachedRect
      : htmlEl.getBoundingClientRect
        ? htmlEl.getBoundingClientRect()
        : null;
  const baseInfo = {
    isGridItem: true,
    gridTemplateColumns: parentStyle.gridTemplateColumns,
    gridTemplateRows: parentStyle.gridTemplateRows,
    gap: parentStyle.gap,
  };
  if (!rect || rect.width <= 0) {
    return { ...baseInfo, isGridOverflow: false };
  }

  const minWidth = style.minWidth;
  const isOverflowingGrid =
    htmlEl.scrollWidth > rect.width + 4 &&
    (minWidth === "auto" || minWidth === "" || minWidth === "0px");

  return {
    ...baseInfo,
    isGridOverflow: isOverflowingGrid,
    reason: isOverflowingGrid
      ? isEn()
        ? `Grid item inflated by intrinsic content size (${htmlEl.scrollWidth}px) due to default min-width: auto, exceeding column track width (${Math.round(rect.width)}px). Add min-width: 0;`
        : `Grid 项因默认 min-width: auto 被固有内容尺寸 (${htmlEl.scrollWidth}px) 撑爆，超出列轨道宽度 (${Math.round(rect.width)}px)。建议添加 min-width: 0;`
      : undefined,
  };
}

/** 提取弹性/网格布局上下文 (Layout Context) */
export function extractLayoutContext(
  el: Element,
  cache?: DomProbeCache
): LayoutContextInfo | undefined {
  if (typeof window === "undefined" || !el) return undefined;
  try {
    const style = getCachedStyle(el, cache);
    if (!style) return undefined;
    const parentStyle = el.parentElement
      ? getCachedStyle(el.parentElement, cache)
      : null;
    const parentDisplay = parentStyle ? parentStyle.display : "";
    const isFlexParent = parentDisplay.includes("flex");
    const isGridParent = parentDisplay.includes("grid");
    const rect = isFlexParent || isGridParent ? getCachedRect(el, cache) : null;

    return {
      isFlexOrGridItem: isFlexParent || isGridParent,
      flexSelf: isFlexParent
        ? {
            flexGrow: parseFloat(style.flexGrow) || 0,
            flexShrink: parseFloat(style.flexShrink) || 1,
            flexBasis: style.flexBasis || "auto",
            alignSelf: style.alignSelf || "auto",
          }
        : undefined,
      flexSqueezeRisk: detectFlexSqueezeRisk(el, style, isFlexParent, rect),
      textOverflow: detectTextOverflow(el, style),
      gridSelf: detectGridOverflow(el, style, parentStyle, rect),
      parentContainer: parentStyle
        ? {
            display: parentStyle.display,
            flexDirection: parentStyle.flexDirection,
            justifyContent: parentStyle.justifyContent,
            alignItems: parentStyle.alignItems,
            gap: parentStyle.gap,
          }
        : undefined,
    };
  } catch {
    return undefined;
  }
}

/** 导出辅助计算 CSS 选择器和去除冗余的工具函数 */
export function buildCssSelector(el: Element): string {
  if (el.id) return `#${el.id}`;
  let path = el.tagName.toLowerCase();
  if (el.className && typeof el.className === "string") {
    const classes = el.className
      .trim()
      .split(/\s+/)
      .filter((c) => c && !c.includes(":") && !c.includes("["));
    if (classes.length > 0) path += `.${classes.slice(0, 2).join(".")}`;
  }
  return path;
}

export function formatDomNodeSelectorFields(el: Element): {
  selector: string;
  tagName?: string;
  className?: string;
  id?: string;
} {
  const tagName = el.tagName.toLowerCase();
  const id = el.id || undefined;
  const rawClass =
    el.className && typeof el.className === "string"
      ? el.className.trim()
      : undefined;
  const selector = buildCssSelector(el);
  const covered = selector.startsWith(`${tagName}.`) || selector === `#${id}`;
  return {
    selector,
    id,
    tagName: covered ? undefined : tagName,
    className: covered ? undefined : rawClass,
  };
}

/** 从 SCA 到 el 的完整 selector 路径（保留最近 N 层，更早用 … 省略） */
export function buildSelectorPath(el: Element, sca: Element): string {
  const parts: string[] = [];
  let curr: Element | null = el;
  while (curr && curr !== sca) {
    parts.unshift(buildCssSelector(curr));
    curr = curr.parentElement;
  }
  parts.unshift(buildCssSelector(sca));
  return parts.length > MAX_SELECTOR_PATH_DEPTH
    ? `… > ${parts.slice(parts.length - MAX_SELECTOR_PATH_DEPTH).join(" > ")}`
    : parts.join(" > ");
}

function truncateText(text: string, maxLen: number): string | undefined {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return maxLen && Number.isFinite(maxLen) && cleaned.length > maxLen
    ? `${cleaned.slice(0, maxLen)}...`
    : cleaned;
}

/** 提取元素的直属文本内容（仅包含 Direct Text Nodes，避免父子节点重复） */
export function getDirectInnerText(
  el: Element,
  maxLen = 60
): string | undefined {
  let text = "";
  const nodes = el.childNodes;
  if (nodes) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.nodeType === 3) text += node.textContent || "";
    }
  }
  return truncateText(text, maxLen);
}

/** 提取 <select> 节点的完整 options 状态快照 */
export function extractSelectState(
  el: Element
): SelectStateSnapshot | undefined {
  if (el.tagName !== "SELECT") return undefined;
  const selectEl = el as HTMLSelectElement;
  const rawOptions = Array.from(selectEl.options || []);
  const MAX_OPTIONS = 30;
  const options: SelectOptionItem[] = rawOptions
    .slice(0, MAX_OPTIONS)
    .map((opt) => ({
      value: opt.value || "",
      text: (opt.text || opt.textContent || "").trim(),
      selected: !!opt.selected,
      disabled: opt.disabled || undefined,
    }));

  if (rawOptions.length > MAX_OPTIONS) {
    options.push({
      value: "...",
      text: t("exceedMaxOptions", String(rawOptions.length)),
      selected: false,
      disabled: true,
    });
  }

  return {
    selectedIndex: selectEl.selectedIndex ?? -1,
    multiple: !!selectEl.multiple,
    options,
  };
}

function isSensitiveFormField(el: Element): boolean {
  const inputEl = el as HTMLInputElement;
  const attr = (name: string) =>
    typeof el.getAttribute === "function" ? el.getAttribute(name) || "" : "";
  if ((inputEl.type || attr("type")).toLowerCase() === "password") return true;
  if (SENSITIVE_AUTOCOMPLETE_RE.test(attr("autocomplete"))) return true;
  return SENSITIVE_INPUT_ATTR_RE.test(
    `${inputEl.name || attr("name")} ${el.id || ""} ${attr("aria-label")}`
  );
}

/** 提取干净的 DOM 文本内容（单行、限长；对 password 及敏感表单字段强制脱敏） */
export function cleanText(el: Element, maxLen = 60): string | undefined {
  if (el.tagName === "SELECT") {
    const selectState = extractSelectState(el);
    if (!selectState || selectState.options.length === 0) {
      const val = (el as HTMLSelectElement).value || "";
      return val ? `[Select: ${val}]` : undefined;
    }
    const selectedTexts = selectState.options
      .filter((o) => o.selected)
      .map((o) => o.text || o.value);
    const selectedStr =
      selectedTexts.length > 0 ? selectedTexts.join(", ") : t("noneSelected");
    const allOptStr = selectState.options
      .map((o) => (o.selected ? `${o.text}*` : o.text))
      .join(", ");
    return truncateText(
      t("selectOptionSummary", [selectedStr, allOptStr]),
      maxLen
    );
  }

  const isInput = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
  if (isInput && isSensitiveFormField(el)) {
    const inputEl = el as HTMLInputElement;
    if (inputEl.value) return "[REDACTED]";
    return truncateText(inputEl.placeholder || "", maxLen);
  }

  const raw = isInput
    ? (el as HTMLInputElement).value ||
      (el as HTMLInputElement).placeholder ||
      ""
    : (!el.children || el.children.length === 0
        ? el.textContent || (el as HTMLElement).innerText
        : (el as HTMLElement).innerText || el.textContent) ||
      (typeof el.getAttribute === "function"
        ? el.getAttribute("aria-label") || el.getAttribute("alt")
        : null) ||
      "";
  return truncateText(raw, maxLen);
}

/** 节点可见性检测 */
export function checkElementVisibility(
  el: Element,
  cache?: DomProbeCache
): "visible" | "hidden_css" | "zero_size" {
  const cached = cache?.visibilityMap.get(el);
  if (cached) return cached;
  if (typeof window === "undefined" || !el.getBoundingClientRect)
    return "visible";

  const rect = getCachedRect(el, cache);
  const style = getCachedStyle(el, cache);
  const isHiddenCss =
    !!style &&
    (style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0");
  const result = isHiddenCss
    ? "hidden_css"
    : !rect || rect.width <= 0 || rect.height <= 0
      ? "zero_size"
      : "visible";
  cache?.visibilityMap.set(el, result);
  return result;
}

export interface ElementExposureResult {
  exposure: "exposed" | "obscured" | "clipped" | "hidden_css";
  obscuredBy?: string;
  exposureRatio?: number;
}

function getIntersectingRect(a: RectBounds, b: RectBounds): RectBounds | null {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  return x2 <= x1 || y2 <= y1
    ? null
    : { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function isSelfOrRelated(target: Element, candidate: Element): boolean {
  return (
    target === candidate ||
    (typeof target.contains === "function" && target.contains(candidate)) ||
    (typeof candidate.contains === "function" && candidate.contains(target))
  );
}

/** 物理遮挡与视口露出生效算子 (Visual Overlap & Viewport Exposure Operator) */
export function checkElementExposure(
  el: Element,
  bounds?: RectBounds,
  cache?: DomProbeCache
): ElementExposureResult {
  const cached = cache?.exposureMap.get(el);
  if (cached) return cached;
  const record = (res: ElementExposureResult) => {
    cache?.exposureMap.set(el, res);
    return res;
  };

  const vis = checkElementVisibility(el, cache);
  if (vis === "hidden_css" || vis === "zero_size") {
    return record({ exposure: "hidden_css", exposureRatio: 0 });
  }
  if (
    typeof document === "undefined" ||
    (typeof document.elementFromPoint !== "function" &&
      typeof (document as any).elementsFromPoint !== "function")
  ) {
    return record({ exposure: "exposed", exposureRatio: 1.0 });
  }

  const rawBounds = bounds || getCachedBounds(el, cache);
  const b: RectBounds = {
    x: rawBounds.x ?? (rawBounds as any).left ?? 0,
    y: rawBounds.y ?? (rawBounds as any).top ?? 0,
    width: rawBounds.width ?? 0,
    height: rawBounds.height ?? 0,
  };
  if (b.width <= 0 || b.height <= 0) {
    return record({ exposure: "hidden_css", exposureRatio: 0 });
  }

  const viewportBounds: RectBounds = {
    x: 0,
    y: 0,
    width:
      typeof window !== "undefined" && window.innerWidth
        ? window.innerWidth
        : 10000,
    height:
      typeof window !== "undefined" && window.innerHeight
        ? window.innerHeight
        : 10000,
  };

  let visible = getIntersectingRect(b, viewportBounds);
  if (!visible) return record({ exposure: "clipped", exposureRatio: 0 });

  let parent = el.parentElement;
  while (
    parent &&
    parent !== document.body &&
    parent !== document.documentElement
  ) {
    const pStyle = getCachedStyle(parent, cache);
    if (
      pStyle &&
      (pStyle.overflow === "hidden" ||
        pStyle.overflowX === "hidden" ||
        pStyle.overflowY === "hidden" ||
        pStyle.overflow === "clip") &&
      typeof parent.getBoundingClientRect === "function"
    ) {
      visible = getIntersectingRect(visible, getCachedBounds(parent, cache));
      if (!visible) {
        return record({
          exposure: "clipped",
          exposureRatio: 0,
          obscuredBy: buildCssSelector(parent),
        });
      }
    }
    parent = parent.parentElement;
  }

  const unclippedRatio =
    (visible.width * visible.height) / (b.width * b.height);
  const samples = 3;
  const getElements = (document as any).elementsFromPoint;
  const hasElementsFromPoint = typeof getElements === "function";

  let selfHitCount = 0;
  let validSampleCount = 0;
  const blockerMap = new Map<Element, number>();

  for (let row = 0; row < samples; row++) {
    const py = Math.round(visible.y + (visible.height * (row + 0.5)) / samples);
    if (py < 0 || py > viewportBounds.height) continue;
    for (let col = 0; col < samples; col++) {
      const px = Math.round(
        visible.x + (visible.width * (col + 0.5)) / samples
      );
      if (px < 0 || px > viewportBounds.width) continue;
      validSampleCount++;

      const hitElements: Element[] = hasElementsFromPoint
        ? getElements.call(document, px, py)
        : (() => {
            const hit = document.elementFromPoint(px, py);
            return hit ? [hit] : [];
          })();
      if (hitElements.length === 0) continue;

      let hitSelf = false;
      let blocker: Element | null = null;
      for (let i = 0; i < hitElements.length; i++) {
        const cand = hitElements[i];
        if (isSelfOrRelated(el, cand)) {
          hitSelf = true;
          break;
        }
        const candStyle = getCachedStyle(cand, cache);
        const hasFill = candStyle
          ? (candStyle.backgroundColor !== "rgba(0, 0, 0, 0)" &&
              candStyle.backgroundColor !== "transparent") ||
            candStyle.backgroundImage !== "none"
          : false;
        if (!candStyle || candStyle.pointerEvents !== "none" || hasFill) {
          blocker = cand;
          break;
        }
      }
      if (hitSelf) selfHitCount++;
      else if (blocker)
        blockerMap.set(blocker, (blockerMap.get(blocker) || 0) + 1);
    }
  }

  const pointExposureRatio =
    validSampleCount > 0 ? selfHitCount / validSampleCount : 1.0;
  const finalExposureRatio =
    Math.round(unclippedRatio * pointExposureRatio * 100) / 100;
  let primaryBlocker: Element | undefined;
  let maxBlockCount = 0;
  for (const [blocker, count] of blockerMap.entries()) {
    if (count > maxBlockCount) {
      maxBlockCount = count;
      primaryBlocker = blocker;
    }
  }

  if (finalExposureRatio >= 0.25) {
    return record({ exposure: "exposed", exposureRatio: finalExposureRatio });
  }
  return record({
    exposure: unclippedRatio < 0.25 ? "clipped" : "obscured",
    exposureRatio: finalExposureRatio,
    obscuredBy: primaryBlocker ? buildCssSelector(primaryBlocker) : undefined,
  });
}

/** 节点的 Bug 异常与错误意图分析 */
export function detectErrorSignal(el: Element): boolean {
  const cls =
    el.className && typeof el.className === "string" ? el.className : "";
  const role = el.getAttribute ? el.getAttribute("role") || "" : "";
  const hasAriaInvalid = el.getAttribute
    ? el.getAttribute("aria-invalid") === "true"
    : false;
  return (
    hasAriaInvalid ||
    ERROR_SIGNAL_RE.test(`${cls} ${el.id || ""} ${role}`.toLowerCase())
  );
}

function getCachedErrorSignal(el: Element, cache?: DomProbeCache): boolean {
  if (cache?.errorSignalMap.has(el)) return cache.errorSignalMap.get(el)!;
  const signal = detectErrorSignal(el);
  cache?.errorSignalMap.set(el, signal);
  return signal;
}

/** 是否含非空直属文本节点（遍历 childNodes 的 Text Node，避免 innerText 触发布局回流） */
function hasOwnText(el: Element): boolean {
  const nodes = el.childNodes;
  if (nodes && nodes.length > 0) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (
        node?.nodeType === 3 &&
        node.textContent &&
        node.textContent.trim().length > 0
      ) {
        return true;
      }
    }
    return false;
  }
  return (
    (!el.children || el.children.length === 0) &&
    typeof el.textContent === "string" &&
    el.textContent.trim().length > 0
  );
}

/** 阶段 1 轻量基础语义分（0 getComputedStyle、0 elementsFromPoint） */
function calculateBaseSemanticScore(
  el: Element,
  cache?: DomProbeCache
): { baseScore: number; isErr: boolean } {
  const tag = el.tagName.toUpperCase();
  const isInteractive =
    tag === "INPUT" ||
    tag === "BUTTON" ||
    tag === "SELECT" ||
    tag === "TEXTAREA" ||
    tag === "A" ||
    (el.hasAttribute && el.hasAttribute("contenteditable")) ||
    (el.getAttribute && el.getAttribute("role") === "button");
  const isHeader =
    /^H[1-6]$/.test(tag) ||
    (el.getAttribute && el.getAttribute("role") === "heading");
  const isMedia =
    tag === "IMG" || tag === "SVG" || tag === "CANVAS" || tag === "VIDEO";

  let score = isInteractive
    ? 8
    : isHeader
      ? 6
      : isMedia || hasOwnText(el)
        ? 4
        : 1;
  const isErr = getCachedErrorSignal(el, cache);
  if (isErr) score += 10;
  if (
    el.id ||
    (el.hasAttribute &&
      (el.hasAttribute("data-testid") ||
        el.hasAttribute("name") ||
        el.hasAttribute("aria-label")))
  ) {
    score += 4;
  }
  return { baseScore: score, isErr };
}

function exposureScoreDelta(
  exposure: ElementExposureResult["exposure"],
  isErr: boolean
): number {
  return exposure === "exposed"
    ? 5
    : exposure === "obscured"
      ? isErr
        ? 3
        : -6
      : -5;
}

/** 计算标准模式下节点的语义价值诊断分值 (Semantic Value Score) */
export function calculateNodeSemanticScore(
  el: Element,
  duplicateCount = 0
): number {
  const { baseScore, isErr } = calculateBaseSemanticScore(el);
  const exp = checkElementExposure(el);
  const score = baseScore + exposureScoreDelta(exp.exposure, isErr);
  return duplicateCount >= 2 ? score * 0.3 : score;
}

/** 从 from 向上走到 to 的层级距离（to 为 0；链上不存在返回 -1） */
export function domDepthRelativeTo(from: Element, to: Element): number {
  let d = 0;
  let curr: Element | null = from;
  while (curr && curr !== to) {
    d += 1;
    curr = curr.parentElement;
  }
  return curr === to ? d : -1;
}

function isSamePath(pathA?: string[], pathB?: string[]): boolean {
  if (pathA === pathB) return true;
  if (!pathA || !pathB || pathA.length !== pathB.length) return false;
  for (let i = 0; i < pathA.length; i++) {
    if (pathA[i] !== pathB[i]) return false;
  }
  return true;
}

function compactIntentFlags(flags: DomAnchorNode["intentFlags"]) {
  return {
    isArrowTarget: flags.isArrowTarget || undefined,
    isHighlightedFocus: flags.isHighlightedFocus || undefined,
    isPrivacyRedacted: flags.isPrivacyRedacted || undefined,
    textComment: flags.textComment || undefined,
  };
}

/** 核心 DOM 采集入口：锚点优先三段式（只读采集完毕后再执行 probeFramework，彻底消除强制同步回流） */
export async function collectSpatialDomTree(
  options: DomSpatialCollectOptions
): Promise<DomContextTreeV2> {
  const {
    cropBounds,
    annotations = [],
    rootElement = document.body,
    probeFramework,
    disablePruning = false,
  } = options;

  const cache = createDomProbeCache();

  // 1. 选区相交元素候选池（Set 保证父节点判定 O(1)）
  const allElements = Array.from(rootElement.querySelectorAll("*"));
  const candidates: Element[] = [];
  const candidateSet = new Set<Element>();

  for (let i = 0; i < allElements.length; i++) {
    const el = allElements[i];
    if (
      el.shadowRoot ||
      el.tagName === "SCRIPT" ||
      el.tagName === "STYLE" ||
      el.tagName === "NOSCRIPT"
    ) {
      continue;
    }
    const bounds = getCachedBounds(el, cache);
    const inCrop =
      bounds.width > 0 &&
      bounds.height > 0 &&
      isRectIntersecting(cropBounds, bounds);
    if (
      inCrop ||
      (el.parentElement &&
        candidateSet.has(el.parentElement) &&
        getCachedErrorSignal(el, cache))
    ) {
      candidates.push(el);
      candidateSet.add(el);
    }
  }

  // 2. 锚点：标注精确命中的元素
  const anchorSet = new Map<Element, DomAnchorNode["intentFlags"]>();
  const addAnchor = (
    el: Element,
    flags: Partial<DomAnchorNode["intentFlags"]>
  ) => {
    anchorSet.set(el, { ...(anchorSet.get(el) ?? {}), ...flags });
  };

  if (annotations.length > 0) {
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      const bounds = getCachedBounds(el, cache);
      for (let j = 0; j < annotations.length; j++) {
        const ann = annotations[j];
        if (
          ann.type === "privacy" &&
          coverageRatio(bounds, ann.bounds) >= ANNOTATION_COVERAGE_THRESHOLD
        ) {
          addAnchor(el, { isPrivacyRedacted: true });
        } else if (
          ann.type === "rect" &&
          coverageRatio(bounds, ann.bounds) >= ANNOTATION_COVERAGE_THRESHOLD
        ) {
          addAnchor(el, { isHighlightedFocus: true });
        } else if (
          ann.type === "arrow" &&
          isPointInsideRect(ann.endPoint, bounds)
        ) {
          addAnchor(el, { isArrowTarget: true });
        } else if (
          ann.type === "text" &&
          isPointInsideRect(ann.position, bounds)
        ) {
          addAnchor(el, { textComment: ann.text });
        }
      }
    }
  }

  const isHighFidelity = !!disablePruning;
  const textMaxLen = isHighFidelity ? Number.POSITIVE_INFINITY : 60;
  const styleAdjustmentMode =
    (options.styleAdjustmentMode ?? true) || isHighFidelity;

  // 3. 有效节点收集：高保真收集全量非锚点候选；标准模式两阶段打分（轻排 Top-50 -> 精排曝光）
  let leafEls: Element[] = [];
  let truncated = false;

  if (isHighFidelity) {
    leafEls = candidates.filter((el) => !anchorSet.has(el));
  } else {
    const selectorCounts = new Map<string, number>();
    const phase1Pool: Array<{
      el: Element;
      baseScore: number;
      isErr: boolean;
      decay: number;
      optimisticScore: number;
    }> = [];

    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (anchorSet.has(el)) continue;
      const cls =
        el.className && typeof el.className === "string" ? el.className : "";
      const key = cls ? `${el.tagName}.${cls}` : el.tagName;
      const count = selectorCounts.get(key) ?? 0;
      selectorCounts.set(key, count + 1);

      const { baseScore, isErr } = calculateBaseSemanticScore(el, cache);
      const decay = count >= 2 ? 0.3 : 1;
      const bounds = getCachedBounds(el, cache);
      const optimisticScore =
        (baseScore + (bounds.width > 0 && bounds.height > 0 ? 5 : -5)) * decay;
      if (optimisticScore > 0) {
        phase1Pool.push({ el, baseScore, isErr, decay, optimisticScore });
      }
    }

    const phase1Overflow = phase1Pool.length > EXPOSURE_TOP_K;
    if (phase1Overflow)
      phase1Pool.sort((a, b) => b.optimisticScore - a.optimisticScore);
    const shortlist = phase1Overflow
      ? phase1Pool.slice(0, EXPOSURE_TOP_K)
      : phase1Pool;

    const scoredPool: Array<{ el: Element; score: number }> = [];
    for (let i = 0; i < shortlist.length; i++) {
      const item = shortlist[i];
      const exp = checkElementExposure(
        item.el,
        getCachedBounds(item.el, cache),
        cache
      );
      const score =
        (item.baseScore + exposureScoreDelta(exp.exposure, item.isErr)) *
        item.decay;
      if (score > 0) scoredPool.push({ el: item.el, score });
    }

    scoredPool.sort((a, b) => b.score - a.score);
    leafEls = scoredPool.slice(0, MAX_LEAVES).map((i) => i.el);
    truncated =
      scoredPool.length > MAX_LEAVES ||
      (phase1Overflow && leafEls.length >= MAX_LEAVES);
  }

  // 4. SCA 与祖先链
  const anchorEls = Array.from(anchorSet.keys());
  const scaTargetEls = anchorEls.length > 0 ? anchorEls : leafEls;
  const sca =
    findSmallestCommonAncestor(scaTargetEls) ||
    rootElement ||
    (scaTargetEls[0] ?? document.body);
  const scaSelector = buildCssSelector(sca);

  const focusEls = [...anchorEls, ...leafEls];
  const focusSet = new Set<Element>(focusEls);
  const ancestorSet = new Set<Element>();
  for (let i = 0; i < focusEls.length; i++) {
    let curr = focusEls[i].parentElement;
    while (curr) {
      ancestorSet.add(curr);
      if (curr === sca) break;
      curr = curr.parentElement;
    }
  }

  // 5. 纯只读阶段：在调用 probeFramework 之前一次性提取全部几何/样式/曝光/文本快照（0 强制同步回流）
  const relativeRectOf = (bounds: RectBounds): RectBounds => ({
    x: Math.round(bounds.x - cropBounds.x),
    y: Math.round(bounds.y - cropBounds.y),
    width: bounds.width,
    height: bounds.height,
  });

  const collectNodeDiagnostics = (el: Element, bounds: RectBounds) => {
    const exp = checkElementExposure(el, bounds, cache);
    return {
      relativeRect: relativeRectOf(bounds),
      visibility: checkElementVisibility(el, cache),
      exposure: exp.exposure,
      obscuredBy: exp.obscuredBy,
      isErrorSignal: getCachedErrorSignal(el, cache) || undefined,
      selectState: extractSelectState(el),
      computedStyles: extractKeyComputedStyles(el, styleAdjustmentMode, cache),
      boxModel: styleAdjustmentMode
        ? extractBoxModelGeometry(el, cache)
        : undefined,
      layoutContext: styleAdjustmentMode
        ? extractLayoutContext(el, cache)
        : undefined,
    };
  };

  const sortedAncestors = Array.from(ancestorSet)
    .map((el) => ({ el, depth: domDepthRelativeTo(el, sca) }))
    .sort((a, b) => a.depth - b.depth);

  const ancestors: DomAncestorNode[] = sortedAncestors.map(({ el, depth }) => ({
    ...formatDomNodeSelectorFields(el),
    depth,
    computedStyles: extractKeyComputedStyles(el, styleAdjustmentMode, cache),
    layoutStyle: extractLayoutStyles(el, cache),
  }));

  const treeAnchorStyles = new Map<Element, Record<string, string>>();
  const treeNodeText = new Map<Element, string | undefined>();
  const treeNodeBounds = new Map<Element, RectBounds>();

  const anchors: DomAnchorNode[] = Array.from(anchorSet.entries()).map(
    ([el, intentFlags]) => {
      const bounds = getCachedBounds(el, cache);
      const text = cleanText(el, textMaxLen);
      const diag = collectNodeDiagnostics(el, bounds);
      treeAnchorStyles.set(
        el,
        styleAdjustmentMode
          ? diag.computedStyles
          : extractKeyComputedStyles(el, true, cache)
      );
      treeNodeText.set(el, textMaxLen === 60 ? text : cleanText(el, 60));
      treeNodeBounds.set(el, bounds);
      return {
        ...formatDomNodeSelectorFields(el),
        selectorPath: buildSelectorPath(el, sca),
        innerText: intentFlags.isPrivacyRedacted ? "[REDACTED]" : text,
        ...diag,
        intentFlags: compactIntentFlags(intentFlags),
      };
    }
  );

  const leaves: DomLeafNode[] = leafEls.map((el) => {
    const bounds = getCachedBounds(el, cache);
    treeNodeBounds.set(el, bounds);
    return {
      tagName: el.tagName.toLowerCase(),
      id: el.id || undefined,
      selector: buildCssSelector(el),
      innerText: cleanText(el, textMaxLen),
      ...collectNodeDiagnostics(el, bounds),
      layoutStyle: extractLayoutStyles(el, cache),
    };
  });

  const ensureTreeSnapshot = (el: Element) => {
    if (!treeNodeBounds.has(el))
      treeNodeBounds.set(el, getCachedBounds(el, cache));
    if (!treeNodeText.has(el) && !anchorSet.has(el)) {
      treeNodeText.set(el, getDirectInnerText(el, 60));
    }
  };
  ensureTreeSnapshot(sca);
  for (const el of ancestorSet) ensureTreeSnapshot(el);
  for (const el of leafEls) ensureTreeSnapshot(el);

  // 6. 唯一 DOM 写操作阶段：所有只读采集完成后再调用 probeFramework
  const componentMap = probeFramework
    ? await probeFramework(
        Array.from(new Set<Element>([...anchorEls, ...leafEls, ...ancestorSet]))
      )
    : null;
  const componentOf = (el: Element): FrameworkProbeEntry | undefined =>
    componentMap?.get(el);

  // 7. 纯内存回填组件元数据并构建嵌套树（0 布局读写、O(1) 子节点筛选）
  if (componentMap) {
    for (let i = 0; i < sortedAncestors.length; i++) {
      const comp = componentOf(sortedAncestors[i].el);
      if (comp) {
        ancestors[i].componentName = comp.componentName;
        ancestors[i].componentFile = comp.componentFile;
      }
    }
    for (let i = 0; i < anchorEls.length; i++) {
      const comp = componentOf(anchorEls[i]);
      if (comp) {
        anchors[i].componentName = comp.componentName;
        anchors[i].componentPath = comp.componentPath;
        anchors[i].componentFile = comp.componentFile;
        anchors[i].componentLine = comp.componentLine;
      }
    }
    for (let i = 0; i < leafEls.length; i++) {
      const comp = componentOf(leafEls[i]);
      if (comp) {
        leaves[i].componentName = comp.componentName;
        leaves[i].componentFile = comp.componentFile;
        leaves[i].componentLine = comp.componentLine;
      }
    }
  }

  const buildDomTree = (
    nodeEl: Element,
    parentPath?: string[]
  ): DomTreeNode => {
    const isAnchor = anchorSet.has(nodeEl);
    const comp = componentOf(nodeEl);
    const bounds = treeNodeBounds.get(nodeEl) ?? {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    };
    const intentFlags = isAnchor ? anchorSet.get(nodeEl) : undefined;
    const rawText = treeNodeText.get(nodeEl);

    const childrenEls: Element[] = [];
    const domChildren = nodeEl.children;
    if (domChildren) {
      for (let i = 0; i < domChildren.length; i++) {
        const child = domChildren[i];
        if (focusSet.has(child) || ancestorSet.has(child))
          childrenEls.push(child);
      }
    }

    const currentPath = comp?.componentPath;
    const shouldKeepPath = currentPath && !isSamePath(currentPath, parentPath);

    if (
      nodeEl !== sca &&
      !isAnchor &&
      !shouldKeepPath &&
      !comp?.componentFile &&
      !comp?.props &&
      !comp?.data &&
      !rawText &&
      childrenEls.length === 1
    ) {
      const childNode = buildDomTree(childrenEls[0], parentPath);
      childNode.collapsedWrappers = [
        buildCssSelector(nodeEl),
        ...(childNode.collapsedWrappers || []),
      ];
      return childNode;
    }

    const node: DomTreeNode = {
      ...formatDomNodeSelectorFields(nodeEl),
      innerText:
        isAnchor && intentFlags?.isPrivacyRedacted ? "[REDACTED]" : rawText,
      relativeRect: relativeRectOf(bounds),
      computedStyles: isAnchor ? treeAnchorStyles.get(nodeEl) : undefined,
      componentName:
        comp?.componentName ??
        comp?.componentPath?.[comp.componentPath.length - 1],
      componentPath: shouldKeepPath ? currentPath : undefined,
      componentFile: comp?.componentFile,
      componentLine: comp?.componentLine,
      props: comp?.props,
      data: comp?.data,
      intentFlags: intentFlags ? compactIntentFlags(intentFlags) : undefined,
    };

    if (childrenEls.length > 0) {
      node.children = childrenEls.map((child) =>
        buildDomTree(child, currentPath)
      );
    }
    return node;
  };

  return {
    smallestCommonAncestorSelector: scaSelector,
    meta: {
      anchorCount: anchors.length,
      leafCount: leaves.length,
      ancestorCount: ancestors.length,
      truncated,
    },
    tree: buildDomTree(sca),
    anchors,
    leaves,
    ancestors,
  };
}
