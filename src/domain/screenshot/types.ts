import type {
  AiSettings,
  CascadeElementRef,
  CascadeIndex,
  CascadeInheritedRuleRef,
  CascadePropertySource,
  CascadeRuleSource,
  CascadeSheetSource,
} from "../../shared/protocol";

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AnnotationType = "rect" | "arrow" | "text" | "privacy";

export interface BaseAnnotation {
  id: string;
  type: AnnotationType;
  color?: string;
}

export interface RectAnnotation extends BaseAnnotation {
  type: "rect";
  bounds: RectBounds;
}

export interface ArrowAnnotation extends BaseAnnotation {
  type: "arrow";
  startPoint: { x: number; y: number };
  endPoint: { x: number; y: number };
}

export interface TextAnnotation extends BaseAnnotation {
  type: "text";
  position: { x: number; y: number };
  text: string;
}

export interface PrivacyAnnotation extends BaseAnnotation {
  type: "privacy";
  bounds: RectBounds;
}

export type AnnotationItem =
  RectAnnotation | ArrowAnnotation | TextAnnotation | PrivacyAnnotation;

export interface AnnotationGroup {
  groupId: string;
  shapeId: string;
  textId: string;
  type: "arrow_with_text" | "rect_with_text";
}

export interface RecentConsoleError {
  message: string;
  stack?: string;
  timestamp: number;
}

export interface RecentFailedNetworkRequest {
  url: string;
  method: string;
  status: number;
  statusText?: string;
  timestamp: number;
}

/**
 * DOM 三段式采集（锚点优先，剃刀原则）：
 * - anchors：用户标注精确命中的元素，携带完整诊断信息（含组件链）；
 * - leaves：选区内含非空文本的有效叶子，轻量信息；
 * - ancestors：锚点与叶子的去重祖先链，仅保留定位字段。
 * 替代原全量相交 DOM 树，压缩体积的同时提升信息密度。
 */
export type {
  CascadeElementRef,
  CascadeIndex,
  CascadeInheritedRuleRef,
  CascadePropertySource,
  CascadeRuleSource,
  CascadeSheetSource,
};

export interface DirectionalFourMetrics {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface BoxModelGeometry {
  boxSizing: "border-box" | "content-box" | string;
  margin: DirectionalFourMetrics;
  padding: DirectionalFourMetrics;
  border: DirectionalFourMetrics;
  contentSize: { width: number; height: number };
  renderedRect: RectBounds;
}

export interface FlexSqueezeRiskInfo {
  /** 是否存在弹性挤压变形风险 */
  isSqueezed: boolean;
  /** 期望/固有内容宽度 (px) */
  intrinsicWidth: number;
  /** 实际渲染宽度 (px) */
  renderedWidth: number;
  /** 被挤压损耗的宽度 (px): intrinsicWidth - renderedWidth */
  squeezedWidthDelta: number;
  /** 挤压比例 */
  squeezeRatio: number;
  /** 当前 flex-shrink 规则值 */
  flexShrink: number;
  /** 诊断说明 */
  reason: string;
}

/** 文本截断与溢出诊断数据 */
export interface TextOverflowInfo {
  /** 是否发生了实质性文本截断（内容超出物理容器并被省略/裁剪） */
  isTruncated: boolean;
  /** 截断类型: 'single_line' (单行省略 ...) | 'multi_line' (Line Clamp 截断) | 'overflow_hidden' (无省略号裁剪) */
  truncationType: "single_line" | "multi_line" | "overflow_hidden";
  /** 内容真实完整物理尺寸 */
  scrollDimension: { width: number; height: number };
  /** 元素当前实际渲染视区尺寸 */
  clientDimension: { width: number; height: number };
  /** 被截断损耗的像素差值 */
  overflowDelta: { width: number; height: number };
  /** 诊断分析文案 */
  reason: string;
}

/** CSS Grid 网格轨道与溢出分析 */
export interface GridItemContextInfo {
  isGridItem: boolean;
  gridTemplateColumns?: string;
  gridTemplateRows?: string;
  gap?: string;
  /** Grid 子项是否发生了非预期的轨道溢出 (e.g. min-width: auto 导致撑爆 1fr) */
  isGridOverflow: boolean;
  reason?: string;
}

/** 堆叠上下文与层级数据 */
export interface StackingContextInfo {
  zIndex: string;
  position: string;
  createsStackingContext: boolean;
  hasOverflowHiddenAncestor: boolean;
}

export interface LayoutContextInfo {
  isFlexOrGridItem: boolean;
  flexSelf?: {
    flexGrow: number;
    flexShrink: number;
    flexBasis: string;
    alignSelf: string;
  };
  parentContainer?: {
    display: string;
    flexDirection?: string;
    justifyContent?: string;
    alignItems?: string;
    gap?: string;
  };
  /** 弹性挤压变形风险分析 */
  flexSqueezeRisk?: FlexSqueezeRiskInfo;
  /** 文本截断与溢出诊断 */
  textOverflow?: TextOverflowInfo;
  /** CSS Grid 轨道与溢出诊断 */
  gridSelf?: GridItemContextInfo;
  /** 堆叠上下文与层级数据 */
  stackingContext?: StackingContextInfo;
}

/** 下拉框选项元数据快照 */
export interface SelectOptionItem {
  value: string;
  text: string;
  selected: boolean;
  disabled?: boolean;
}

export interface SelectStateSnapshot {
  selectedIndex: number;
  multiple: boolean;
  options: SelectOptionItem[];
}

/** DOM 嵌套树节点（支持结构化层级与组件路径链） */
export interface DomTreeNode {
  selector: string;
  tagName?: string;
  id?: string;
  className?: string;
  innerText?: string;
  relativeRect?: RectBounds;
  computedStyles?: Record<string, string>;
  boxModel?: BoxModelGeometry;
  layoutContext?: LayoutContextInfo;
  componentName?: string;
  componentPath?: string[];
  componentFile?: string;
  componentLine?: number;
  props?: Record<string, unknown>;
  data?: Record<string, unknown>;
  intentFlags?: {
    isArrowTarget?: boolean;
    isHighlightedFocus?: boolean;
    isPrivacyRedacted?: boolean;
    textComment?: string;
  };

  /** 被折叠透传的无语义单子节点 Selector 链 */
  collapsedWrappers?: string[];
  /** 可见性状态 */
  visibility?: "visible" | "hidden_css" | "zero_size";
  /** 视口物理曝光与遮挡检测状态 */
  exposure?: "exposed" | "obscured" | "clipped" | "hidden_css";
  /** 若节点被物理上层元素遮挡，记录遮挡目标的 CSS selector */
  obscuredBy?: string;
  /** 是否含有错误/异常意图特征 */
  isErrorSignal?: boolean;
  /** <select> 下拉框完整的 options 选中/未选中状态快照 */
  selectState?: SelectStateSnapshot;
  children?: DomTreeNode[];
}

/** Vue/React 业务组件 Data/Props/Hooks 响应式状态快照 */
export interface FrameworkComponentStateSnapshot {
  componentName: string;
  componentPath?: string[];
  framework?: "vue" | "react";
  componentFile?: string;
  componentLine?: number;
  props?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

/** 兼容旧版命名 */
export type VueComponentStateSnapshot = FrameworkComponentStateSnapshot;

/** 锚点节点：标注命中的元素（完整诊断信息） */
export interface DomAnchorNode {
  selector: string;
  tagName?: string;
  id?: string;
  className?: string;
  /** 从 SCA 到自身的完整 CSS selector 路径（AI 可直接用于定位/复现） */
  selectorPath: string;
  innerText?: string;
  relativeRect: RectBounds;
  computedStyles: Record<string, string>;
  boxModel?: BoxModelGeometry;
  layoutContext?: LayoutContextInfo;
  componentName?: string;
  /** 框架组件链（最近组件到根，已处理为正向或标准继承链） */
  componentPath?: string[];
  componentFile?: string;
  componentLine?: number;
  visibility?: "visible" | "hidden_css" | "zero_size";
  exposure?: "exposed" | "obscured" | "clipped" | "hidden_css";
  obscuredBy?: string;
  isErrorSignal?: boolean;
  selectState?: SelectStateSnapshot;
  intentFlags: {
    isArrowTarget?: boolean;
    isHighlightedFocus?: boolean;
    isPrivacyRedacted?: boolean;
    textComment?: string;
  };
}

/** 叶子节点：选区内有效节点（包含文本/交互控件/媒体） */
export interface DomLeafNode {
  tagName: string;
  id?: string;
  selector: string;
  innerText?: string;
  relativeRect: RectBounds;
  componentName?: string;
  componentFile?: string;
  componentLine?: number;
  computedStyles?: Record<string, string>;
  /** 仅布局差异样式（display/position/flex/zIndex/overflow） */
  layoutStyle?: Record<string, string>;
  boxModel?: BoxModelGeometry;
  layoutContext?: LayoutContextInfo;
  visibility?: "visible" | "hidden_css" | "zero_size";
  exposure?: "exposed" | "obscured" | "clipped" | "hidden_css";
  obscuredBy?: string;
  isErrorSignal?: boolean;
  selectState?: SelectStateSnapshot;
}

/** 祖先节点：锚点/叶子的去重祖先链（最轻量） */
export interface DomAncestorNode {
  selector: string;
  tagName?: string;
  id?: string;
  className?: string;
  /** 相对 SCA 的深度（SCA 为 0） */
  depth: number;
  componentName?: string;
  componentFile?: string;
  layoutStyle?: Record<string, string>;
}

/** DOM 嵌套树与诊断采集结果 */
export interface DomContextTreeV2 {
  smallestCommonAncestorSelector: string;
  meta: {
    anchorCount: number;
    leafCount: number;
    ancestorCount: number;
    truncated: boolean;
  };
  tree?: DomTreeNode;
  anchors: DomAnchorNode[];
  leaves: DomLeafNode[];
  ancestors: DomAncestorNode[];
}

export interface AIScreenshotPayload {
  version: "1.0";
  timestamp: number;
  cropBounds: RectBounds;
  image: {
    base64Data: string;
    width: number;
    height: number;
    devicePixelRatio: number;
  };
  annotations: AnnotationItem[];
  annotationGroups: AnnotationGroup[];
  domContextTree: DomContextTreeV2;
  cascadeIndex?: CascadeIndex;
  environment: {
    url: string;
    title: string;
    userAgent: string;
    viewport: { width: number; height: number };
    mediaBreakpoint: string;
    recentConsoleErrors: RecentConsoleError[];
    recentFailedRequests: RecentFailedNetworkRequest[];
    frameworkComponentStates?: FrameworkComponentStateSnapshot[];
    vueComponentStates?: FrameworkComponentStateSnapshot[];
  };
}

export type ClipboardScreenshotPromptSettings = Partial<
  Pick<
    AiSettings,
    | "promptTemplate"
    | "promptLanguage"
    | "targetAssistant"
    | "customInstructions"
  >
>;
