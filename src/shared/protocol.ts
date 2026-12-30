import type {
  ExportTraceContext,
  Stage3Metrics,
  Stage4Metrics,
} from "./export-trace-types.ts";
import type { PerfReportData } from "./dev-profiler.ts";

export interface AiSettings {
  targetAssistant: "generic" | "grok-build" | "claude-code" | "antigravity";
  promptLanguage: "auto" | "zh-CN" | "en-US";
  customInstructions: string;
  /** 剪贴板提示词模板：standard 为原有完整模板，compact 为精简模板（试用）。包内 AI_PROMPT.md 始终为完整模板。 */
  promptTemplate: "standard" | "compact";
}

/** CascadeIndex 级联快照数据模型 */
export interface CascadeSheetSource {
  id: string;
  href?: string;
  ownerNodeTag?: string;
  rulesCount: number;
  isInline?: boolean;
}

export interface CascadeRuleSource {
  id: string;
  sheetId: string;
  selectorText: string;
  cssText: string;
  styleProps: Record<string, string>;
  source?: {
    url?: string;
    startLine?: number;
    startColumn?: number;
  };
}

export interface CascadeInheritedRuleRef {
  ancestorSelector: string;
  ancestorTagName: string;
  ruleId: string;
  inheritedProps: Record<string, string>;
}

export interface CascadeElementRef {
  id: string;
  selector: string;
  tagName: string;
  matchedRuleIds: string[];
  inheritedRules?: CascadeInheritedRuleRef[];
}

export interface CascadePropertySource {
  property: string;
  value: string;
  sourceRuleId?: string;
  isInline?: boolean;
  isImportant?: boolean;
  inheritedFromSelector?: string;
}

export interface CascadeIndex {
  sheets: CascadeSheetSource[];
  rules: CascadeRuleSource[];
  elements: CascadeElementRef[];
  perProperty: Record<string, CascadePropertySource[]>;
  meta: {
    sheetCount: number;
    ruleCount: number;
    elementCount: number;
    capturedAtEpochMs: number;
  };
}

export const PROTOCOL_VERSION = 3 as const;
export const EXPORT_FORMAT_VERSION = "3.0" as const;

/** 录制进行中的会话状态（可继续采集证据）。 */
export const RECORDING_STATUSES: readonly SessionStatus[] = [
  "PREPARING",
  "RECORDING",
  "DEGRADED",
];
/** 活跃会话状态（录制中 + 停止中）。 */
export const ACTIVE_STATUSES: readonly SessionStatus[] = [
  ...RECORDING_STATUSES,
  "STOPPING",
];

export type SessionStatus =
  | "IDLE"
  | "PREPARING"
  | "RECORDING"
  | "DEGRADED"
  | "STOPPING"
  | "PREVIEW_READY"
  | "EXPORTING"
  | "EXPORTED"
  | "FAILED";

/** 会话状态关联的多语言与枚举检索关键词列表（支持中英文与原始枚举） */
export const SESSION_STATUS_SEARCH_TERMS: Record<
  SessionStatus,
  readonly string[]
> = Object.freeze({
  IDLE: Object.freeze(["IDLE", "空闲", "Idle"]),
  PREPARING: Object.freeze(["PREPARING", "准备中", "Preparing", "启动中"]),
  RECORDING: Object.freeze(["RECORDING", "录制中", "Recording", "正在录制"]),
  DEGRADED: Object.freeze([
    "DEGRADED",
    "降级",
    "录制中（降级）",
    "录制中(降级)",
    "Degraded",
    "Recording (degraded)",
    "Recording(degraded)",
    "recording-degraded",
    "recording_degraded",
  ]),
  STOPPING: Object.freeze([
    "STOPPING",
    "正在停止",
    "正在结束",
    "停止中",
    "结束中",
    "Stopping",
  ]),
  PREVIEW_READY: Object.freeze([
    "PREVIEW_READY",
    "PREVIEW READY",
    "preview-ready",
    "Preview Ready",
    "Preview-Ready",
    "PreviewReady",
    "已就绪",
    "已完成",
    "就绪",
    "完成",
    "Ready",
  ]),
  EXPORTING: Object.freeze(["EXPORTING", "导出中", "正在导出", "Exporting"]),
  EXPORTED: Object.freeze(["EXPORTED", "已导出", "Exported"]),
  FAILED: Object.freeze(["FAILED", "失败", "Failed", "失败的"]),
});

/**
 * 获取指定状态关联的多语言与枚举检索词集合。
 * 兼容未识别状态，降级返回自身或空列表；防御 prototype pollution 与非字符串输入。
 */
export function getSessionStatusSearchTerms(
  status?: SessionStatus | string | null
): readonly string[] {
  if (!status || typeof status !== "string") {
    return [];
  }
  const upper = status.toUpperCase().replace(/[-\s]+/g, "_");
  if (
    Object.prototype.hasOwnProperty.call(SESSION_STATUS_SEARCH_TERMS, upper)
  ) {
    return SESSION_STATUS_SEARCH_TERMS[upper as SessionStatus];
  }
  return [status];
}

export type CaptureIssue = {
  code: string;
  message: string;
  source:
    | "media"
    | "debugger"
    | "interaction"
    | "screenshot"
    | "issue-scene"
    | "storage"
    | "export"
    | "migration";
  recoverable: boolean;
  occurredAt: number;
};

export type TargetTabInfo = {
  tabId: number;
  windowId?: number;
  url: string;
  title: string;
  isPrimary?: boolean;
  addedAtEpochMs?: number;
};

export type TabFocusEvent = {
  tabId: number;
  atEpochMs: number;
  url?: string;
  title?: string;
};

export type VideoPausedInterval = {
  startMs: number;
  endMs: number;
};

export type CircleGestureEllipse = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotation?: number;
};

export type CircleGestureBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type RecordingOptions = {
  captureAudio: boolean;
  captureVideo: boolean;
  captureScreenshots: boolean;
  captureConsole: boolean;
  captureNetwork: boolean;
  captureNetworkBodies: boolean;
  captureStaticBodies?: boolean;
  captureFullResponseBody?: boolean;
  captureFrameworkState?: boolean;
  captureCircleGesture?: boolean;
  /** 闲置自动暂停阈值（ms）；0 表示不自动暂停（一直录制），缺省为 30000。 */
  idlePauseTimeoutMs?: number;
  captureSource?: "tab" | "window" | "screen";
  autoTrackDerivedTabs?: boolean;
  privacyMode: "safe" | "strict" | "raw";
  mediaTimesliceMs: number;
  maxResponseBodyBytes: number;
  maxSessionBytes: number;
  /** 录像码率（bps）。缺省时由存储策略 compression 档位推导。 */
  videoBitsPerSecond?: number;
};

export type StoragePolicy = {
  retentionDays: number;
  maxSessionBytes: number;
  maxResponseBodyBytes: number;
  compression: "balanced" | "quality" | "small";
};

export type SessionStorage = {
  usedBytes: number;
  limitReached?: boolean;
};

export type MediaIntegrity = {
  byteLength: number;
  sha256: string;
};

export type SessionEvidenceCounts = {
  networkCount: number;
  failedNetworkCount: number;
  bodyBytes: number;
  redactedBodyCount: number;
  truncatedBodyCount: number;
  issueSceneCount: number;
  frameworkStateCount: number;
};

export type EvidenceKind =
  | "video"
  | "screenshots"
  | "issueScenes"
  | "console"
  | "network"
  | "networkBodies"
  | "audio"
  | "frameworkStates";
export type EvidenceState =
  "captured" | "partial" | "failed" | "redacted" | "disabled" | "pending";
export type EvidenceSummary = {
  kind: EvidenceKind;
  state: EvidenceState;
  count: number;
  sizeBytes: number;
  detail: string;
};
export type SessionOverview = {
  session: RecordingSession;
  evidence: EvidenceSummary[];
  sizeBytes: number;
  expiresAtEpochMs: number;
};
export type StorageOverview = {
  usedBytes: number;
  quotaBytes: number;
  sessionCount: number;
  policy: StoragePolicy;
};

export type QualitySummary = {
  overall: "complete" | "partial" | "failed";
  interactionCount: number;
  confirmedInteractionCount: number;
  primaryScreenshotCount: number;
  fallbackScreenshotCount: number;
  unavailableScreenshotCount: number;
  issueSceneCount?: number;
  partialIssueSceneCount?: number;
  consoleEntryCount: number;
  networkEntryCount: number;
  issues: CaptureIssue[];
};

export type RecordingSession = {
  id: string;
  schemaVersion: 1 | 2;
  extensionVersion: string;
  status: SessionStatus;
  /** 用户自定义的会话标题（若未设置则回退至 target.initialTitle） */
  customTitle?: string;
  target: {
    tabId: number;
    windowId?: number;
    initialUrl: string;
    initialTitle: string;
    /** 录制环境快照（系统/浏览器/分辨率），由页面主帧握手时自动附带。 */
    environment?: EnvironmentInfo;
  };
  /** 多标签页录制模式下受纳管的全部标签页信息（首项为 primary target） */
  targets?: TargetTabInfo[];
  /** 录制期间活动标签页焦点切换时间轴（用于单标签页录屏与副标签页回放对齐） */
  tabFocusTimeline?: TabFocusEvent[];
  captureSource?: "tab" | "window" | "screen";
  options: RecordingOptions;
  timeline: {
    createdAtEpochMs: number;
    startedAtEpochMs?: number;
    stoppedAtEpochMs?: number;
    durationMs?: number;
    pausedDurationMs?: number;
    isPaused?: boolean;
    pausedAtEpochMs?: number;
    /** 录屏 MediaRecorder 实际处于 paused 的时间区间（含切页/失焦自动暂停与手动暂停） */
    videoPausedIntervals?: VideoPausedInterval[];
  };
  quality: QualitySummary;
  nonce: string;
  commandIds?: { start: string; stop?: string };
  browserEpoch?: string;
  previewPending?: boolean;
  silentPrompt?: string;
  silentTicketTemplate?: string;
  silentTicketHtml?: string;
  silentExportMode?: "ai" | "ticket";
  silentExportResult?: {
    ok: boolean;
    error?: string;
    perfReport?: any;
    e2eMetrics?: Array<{
      step: string;
      durationMs: number;
      size?: string;
      note?: string;
    }>;
    traceContext?: ExportTraceContext;
    filename?: string;
  };
  resumedFromSessionId?: string;
  storage?: SessionStorage;
  mediaIntegrity?: MediaIntegrity;
  evidenceCounts?: SessionEvidenceCounts;
  error?: CaptureIssue;
};

export type FrameworkComponentNode = {
  framework: "vue" | "react";
  version: number;
  componentName: string;
  props?: Record<string, unknown>;
  state?: Record<string, unknown>;
  children?: FrameworkComponentNode[];
  isTarget?: boolean;
};

export type FrameworkSnapshot = {
  rootComponent?: FrameworkComponentNode;
  targetComponent?: FrameworkComponentNode;
  parentChain: FrameworkComponentNode[];
};

/**
 * 主世界框架探针的单元素结果：从页面主世界读取的 Vue/React 组件链。
 * content script 处于隔离世界读不到 __vue__/__reactFiber$ 等 expando 属性，
 * 必须由 background 以 executeScript({ world: "MAIN" }) 注入探针读取。
 */
export type FrameworkProbeEntry = {
  framework?: "vue" | "react";
  version?: number;
  componentName?: string;
  componentPath?: string[];
  componentFile?: string;
  componentLine?: number;
  filePath?: string;
  props?: Record<string, unknown>;
  data?: Record<string, unknown>;
};

export type FrameworkStateTrigger =
  "start" | "interaction" | "issue-scene" | "resume";

/**
 * 录制时的运行环境快照（由页面主帧在握手时上报，无需用户手动填写）。
 * screen 相关字段只在页面上下文（content script）中可读。
 */
export type EnvironmentInfo = {
  /** 浏览器 User-Agent（如 "Mozilla/5.0 ... Chrome/126.0"） */
  userAgent: string;
  platform: string;
  language: string;
  /** 屏幕物理分辨率（px） */
  screenWidth: number;
  screenHeight: number;
  devicePixelRatio: number;
  /** 浏览器视口尺寸（CSS px） */
  viewportWidth: number;
  viewportHeight: number;
  online: boolean;
  capturedAtEpochMs: number;
};

export type FrameworkStateEvidence = {
  id: string;
  sessionId: string;
  capturedAtEpochMs: number;
  trigger: FrameworkStateTrigger;
  page: {
    url: string;
    title: string;
    frameId?: number;
    viewport?: { width: number; height: number };
    scrollY?: number;
  };
  snapshot?: FrameworkSnapshot;
  /** 常见全局状态挂载点（SSR/Redux 等约定，已脱敏），如 __INITIAL_STATE__、__NUXT__ */
  globalState?: Record<string, unknown>;
  /** web storage 快照（已脱敏）；safe 模式下默认仅记录键名 */
  webStorage?: {
    localStorage?: Record<string, unknown>;
    sessionStorage?: Record<string, unknown>;
    redactedValues: boolean;
  };
};

export type ElementDescriptor = {
  tagName: string;
  id?: string;
  classNames: string[];
  attributes: Record<string, string>;
  text?: string;
  role?: string;
  accessibleName?: string;
  boundingBox: { x: number; y: number; width: number; height: number };
  locators: Array<{
    kind: string;
    expression: string;
    matchCount: number;
    stabilityScore: number;
    reasons: string[];
  }>;
  framework?: FrameworkSnapshot;
};

export type InteractionRecord = {
  id: string;
  sessionId: string;
  kind:
    | "click"
    | "circle_highlight"
    | "input"
    | "change"
    | "submit"
    | "keydown"
    | "navigation"
    | "scroll"
    | "contextmenu"
    | "dblclick"
    | "file";
  status: "candidate" | "confirmed" | "cancelled";
  createdAt: number;
  confirmedAt?: number;
  page: { url: string; title: string; frameId: number; tabId?: number };
  input: { pointerType: string; button: number; isTrusted: boolean };
  coordinates: {
    clientX: number;
    clientY: number;
    localX?: number;
    localY?: number;
    pageX: number;
    pageY: number;
    scrollX: number;
    scrollY: number;
    devicePixelRatio: number;
    viewport: { width: number; height: number };
  };
  element: ElementDescriptor;
  metadata?: {
    inputType?: string;
    value?: string;
    valueLength?: number;
    valueRedacted?: boolean;
    inputEventCount?: number;
    checked?: boolean;
    selectedCount?: number;
    key?: string;
    code?: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    repeat?: boolean;
    repeatCount?: number;
    isModifierOnly?: boolean;
    isShortcut?: boolean;
    shortcut?: string;
    formMethod?: string;
    formAction?: string;
    navigationType?: string;
    transitionQualifiers?: string[];
    fromUrl?: string;
    toUrl?: string;
    scrollX?: number;
    scrollY?: number;
    scrollDeltaX?: number;
    scrollDeltaY?: number;
    scrollDirection?: "up" | "down" | "left" | "right";
    fileCount?: number;
    fileNames?: string[];
    fileTypes?: string[];
    fileSizes?: number[];
    fileAccept?: string;
    circleGesture?: {
      bounds: CircleGestureBounds;
      ellipse: CircleGestureEllipse;
      turns: number;
      direction: "cw" | "ccw";
      durationMs: number;
    };
  };
  screenshot: {
    status: "pending" | "captured" | "unavailable" | "disabled";
    source?: "primary" | "fallback" | "video-frame";
    assetId?: string;
    dataUrl?: string;
    issue?: string;
  };
};

export type SourceSnippetContext = {
  sourceFile: string;
  startLine: number;
  errorLine: number;
  lines: string[];
  highlightColumn?: number;
};

export type SourceMappedLocation = {
  resolved: boolean;
  originalFile?: string;
  originalLine?: number;
  originalColumn?: number;
  originalFunctionName?: string;
  sourceSnippet?: SourceSnippetContext;
  failureReason?:
    "FETCH_FAILED" | "NO_MAPPING" | "INVALID_MAP" | "SIZE_EXCEEDED" | "TIMEOUT";
};

export type DiagnosticStackFrame = {
  functionName?: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  sourceMappedLocation?: SourceMappedLocation;
};
export type ConsoleArgument = {
  type: string;
  subtype?: string;
  description?: string;
  valuePreview?: string;
};
export type ConsoleEntry = {
  id: string;
  sessionId: string;
  createdAt: number;
  level: string;
  text: string;
  url?: string;
  source?: string;
  category?: string;
  lineNumber?: number;
  columnNumber?: number;
  executionContextId?: number;
  context?: string;
  stackTrace?: DiagnosticStackFrame[];
  sourceMappedLocation?: SourceMappedLocation;
  args?: ConsoleArgument[];
  networkRequestId?: string;
  workerId?: string;
  frameId?: string;
};

export type ConciseCallFrame = {
  functionName?: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  asyncBoundary?: string;
  sourceMappedLocation?: SourceMappedLocation;
};

export type InitiatorEvidence = {
  type: "script" | "parser" | "preflight" | "other";
  topFrame?: ConciseCallFrame;
  asyncAnchorFrame?: ConciseCallFrame;
  stack?: ConciseCallFrame[];
};

export type CacheSource =
  "network" | "memory" | "disk" | "service-worker" | "prefetch";

export type CacheEvidence = {
  source: CacheSource;
  revalidated: boolean;
  protocol?: string;
};

export type NetworkInitiator = {
  type: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  requestId?: string;
  stackTrace?: DiagnosticStackFrame[];
  concise?: InitiatorEvidence;
};
export type NetworkRedirect = {
  url: string;
  method: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  headers?: Record<string, string>;
  protocol?: string;
  remoteIPAddress?: string;
  remotePort?: number;
  fromDiskCache?: boolean;
  fromServiceWorker?: boolean;
};
export type NetworkExtraInfo = {
  headers?: Record<string, string>;
  statusCode?: number;
  resourceIPAddressSpace?: string;
  associatedCookieCount?: number;
  blockedCookieReasons?: string[];
};
export type NetworkEntry = {
  id: string;
  sessionId: string;
  createdAt: number;
  url: string;
  method: string;
  status?: number;
  statusText?: string;
  type?: string;
  documentUrl?: string;
  frameId?: string;
  loaderId?: string;
  hasUserGesture?: boolean;
  initialPriority?: string;
  referrerPolicy?: string;
  durationMs?: number;
  startedAtMonotonicMs?: number;
  error?: string;
  canceled?: boolean;
  blockedReason?: string;
  corsErrorStatus?: { corsError?: string; failedParameter?: string };
  initiator?: NetworkInitiator;
  redirects?: NetworkRedirect[];
  requestExtraInfo?: NetworkExtraInfo[];
  responseExtraInfo?: NetworkExtraInfo[];
  requestHeaders?: Record<string, string>;
  requestBody?: string;
  response?: {
    mimeType?: string;
    charset?: string;
    headers?: Record<string, string>;
    protocol?: string;
    remoteIPAddress?: string;
    remotePort?: number;
    connectionReused?: boolean;
    connectionId?: number;
    fromDiskCache?: boolean;
    fromServiceWorker?: boolean;
    fromPrefetchCache?: boolean;
    serviceWorkerResponseSource?: string;
    cacheStorageCacheName?: string;
    securityState?: string;
    timing?: Record<string, number>;
    encodedDataLength?: number;
    bodyStatus:
      "pending" | "captured" | "redacted" | "not-present" | "unavailable";
    body?: string;
    bodyPath?: string;
    base64Encoded?: boolean;
    byteLength?: number;
    redactionReason?: "binary-body";
    truncated?: boolean;
    originalByteLength?: number;
    capturedByteLength?: number;
    error?: string;
    cache?: CacheEvidence;
  };
};

export type IssueSceneStatus =
  "capturing" | "draft" | "committed" | "complete" | "partial" | "failed";
export type UserAnnotationItem =
  | {
      type: "rect";
      color: string;
      xRatio: number;
      yRatio: number;
      widthRatio: number;
      heightRatio: number;
    }
  | {
      type: "arrow";
      color: string;
      startXRatio: number;
      startYRatio: number;
      endXRatio: number;
      endYRatio: number;
    }
  | {
      type: "text";
      color: string;
      xRatio: number;
      yRatio: number;
      text: string;
      fontSize?: number;
    };

export type AnnotationModel = {
  type: "arrow-box";
  color: "#ef233c";
  point: { xRatio: number; yRatio: number };
  targetBox?: {
    xRatio: number;
    yRatio: number;
    widthRatio: number;
    heightRatio: number;
  };
  targetBoxes?: Array<{
    xRatio: number;
    yRatio: number;
    widthRatio: number;
    heightRatio: number;
  }>;
  label?: string;
  userAnnotations?: UserAnnotationItem[];
};
export type DomAncestorSnapshot = {
  tagName: string;
  id?: string;
  classNames: string[];
  role?: string;
  accessibleName?: string;
};
export type TargetDomSnapshot = {
  capturedAtEpochMs: number;
  selectionKind?: "element" | "region";
  element: ElementDescriptor;
  sanitizedHtml?: string;
  htmlTruncated?: boolean;
  ancestors: DomAncestorSnapshot[];
  state: {
    disabled?: boolean;
    checked?: boolean;
    selected?: boolean;
    expanded?: boolean;
    hidden?: boolean;
  };
  computedStyle: Record<string, string>;
};
export type EvidenceAsset = {
  id: string;
  sessionId: string;
  issueSceneId?: string;
  interactionId?: string;
  kind: "issue-original" | "issue-annotated" | "interaction-screenshot";
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  bytes: ArrayBuffer;
  width: number;
  height: number;
  createdAtEpochMs: number;
};
/**
 * 用户对问题现场的"期望"陈述（结构化）。
 * confidence 区分"用户显式表达"与"未捕获/缺失"，供 AI 诊断时如实使用，
 * 禁止在缺失时脑补为已知事实。
 */
export type ExpectedStatement = {
  /** 用户语言描述（速记卡输入或编辑器填写；chips 文案并入） */
  text: string;
  /** 快速标签（速记卡 chips 选择结果，可空） */
  tags?: string[];
  /** 期望是否被用户显式表达 */
  confidence: "explicit" | "missing";
};

/**
 * 时序切片中的单条交互（紧凑投影，复用已脱敏的 InteractionRecord 字段）。
 * 仅作为"标记时刻同时刻的原始上下文"，不构成任何因果断言。
 */
export type IssueSequenceInteraction = {
  id: string;
  kind: InteractionRecord["kind"];
  createdAt: number;
  offsetMs: number;
  tagName?: string;
  text?: string;
  role?: string;
  toUrl?: string;
  scrollX?: number;
  scrollY?: number;
  key?: string;
  shortcut?: string;
  value?: string;
  valueRedacted?: boolean;
  fileCount?: number;
};

export type IssueSequenceConsoleEntry = {
  createdAt: number;
  offsetMs: number;
  level: string;
  text: string;
};

/**
 * 问题现场的时序上下文切片：标记当下锚定，向前取一段窗口内的
 * 交互与 Console 报错，冻结在 capture 时刻落库。
 * 消费者应将其视为"同时刻上下文"，禁止当作已证实的因果链。
 */
export type IssueSequenceContext = {
  anchorEpochMs: number;
  windowMs: number;
  interactions: IssueSequenceInteraction[];
  consoleEntries: IssueSequenceConsoleEntry[];
};

export type IssueScene = {
  id: string;
  sessionId: string;
  sourceInteractionId?: string;
  status: IssueSceneStatus;
  observedAtEpochMs: number;
  selectionStartedAtEpochMs?: number;
  committedAtEpochMs?: number;
  sequenceContext?: IssueSequenceContext;
  page: {
    url: string;
    title: string;
    frameId: number;
    viewport: { width: number; height: number };
    scrollX: number;
    scrollY: number;
    devicePixelRatio: number;
  };
  target: TargetDomSnapshot;
  targets?: TargetDomSnapshot[];
  narrative?: {
    actual: string;
    expected?: ExpectedStatement;
    note?: string;
  };
  annotation: AnnotationModel;
  screenshot: {
    status: "pending" | "captured" | "partial" | "unavailable";
    originalAssetId?: string;
    annotatedAssetId?: string;
    width?: number;
    height?: number;
    issue?: string;
  };
  issues: CaptureIssue[];
};
/** 用户在工单预览中对【问题说明】槽位的覆写；字段缺省表示使用机器推导值。 */
export type CustomTicketNarrative = {
  actual?: string;
  /** 空字符串表示用户显式清空预期表现 */
  expected?: string;
};

export type ExportSelection = {
  sessionId: string;
  excludedInteractionIds: string[];
  excludedConsoleEntryIds?: string[];
  excludedNetworkEntryIds?: string[];
  excludedIssueSceneIds?: string[];
  /** 仅在工单中隐藏截图、保留步骤文字的 interactionId */
  excludedScreenshotInteractionIds?: string[];
  /** 单步操作文案覆写（key 为展示步骤的主 interactionId） */
  customStepDescriptions?: Record<string, string>;
  customTicketNarrative?: CustomTicketNarrative;
  updatedAtEpochMs: number;
};
export type ExportArtifact = {
  sessionId: string;
  downloadId: number;
  state: "in_progress" | "complete" | "interrupted" | "cancelled";
  filename?: string;
  error?: string;
  updatedAtEpochMs: number;
};

export type ExportProgressPhase =
  "finalizing" | "assembling" | "packing" | "downloading" | "done";

export interface ExportProgressPayload {
  sessionId: string;
  phase: ExportProgressPhase;
  /** 0-100 monotonically increasing target percentage */
  percent: number;
  exportMode?: "ai" | "ticket";
}

export type ExportManifest = {
  format: typeof EXPORT_FORMAT_VERSION;
  schemaVersion: number;
  createdAtEpochMs: number;
  sessionId: string;
  files: Record<string, { byteLength: number; sha256: string }>;
  migration: { currentSchemaVersion: number; supportedFrom: number[] };
};

export type RecordingHealthCode =
  | "RECORDING"
  | "RECONNECTING"
  | "PARTIAL_DISRUPTION"
  | "VIDEO_DISRUPTED"
  | "STORAGE_NEAR_LIMIT"
  | "UNRECOVERABLE";

export type StreamHealthState =
  "ok" | "reconnecting" | "disrupted" | "failed" | "disabled";

export type StreamHealthVector = {
  media: StreamHealthState;
  cdp: StreamHealthState;
  content: StreamHealthState;
  storage: StreamHealthState;
};

export type RecordingHealthInfo = {
  code: RecordingHealthCode;
  badgeText: string;
  badgeColor: string;
  message: string;
  streams: StreamHealthVector;
};

export type RuntimeMessageTarget =
  "background" | "offscreen" | "content" | "popup";

export type Envelope<T extends string, P = unknown> = {
  protocolVersion: typeof PROTOCOL_VERSION;
  messageId: string;
  type: T;
  target?: RuntimeMessageTarget;
  sentAt: number;
  sessionId?: string;
  payload: P;
};
export type VideoViewportCropPayload = {
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  lockedWidth: number;
  lockedHeight: number;
  tabWidth?: number;
  tabHeight?: number;
};

export type RpcContract = {
  "session/start": {
    payload: {
      tabId: number;
      options: RecordingOptions;
      commandId: string;
      streamId?: string;
      resumedFromSessionId?: string;
    };
    response: { ok: true; session: RecordingSession };
  };
  "session/stop": {
    payload: {
      commandId?: string;
      autoExport?: boolean;
      silentExport?: boolean;
      discard?: boolean;
      exportMode?: "ai" | "ticket";
      traceStartMs?: number;
      traceContext?: ExportTraceContext;
      pausedDurationMs?: number;
    };
    response: { ok: true; session?: RecordingSession };
  };
  "session/status": {
    payload: { session?: RecordingSession };
    response: { ok: true; session?: RecordingSession };
  };
  "session/list": {
    payload: { query?: string };
    response: { ok: true; sessions: SessionOverview[] };
  };
  "session/rename": {
    payload: { sessionId: string; title: string };
    response: { ok: true; session?: RecordingSession };
  };
  "session/delete": {
    payload: { sessionId: string };
    response: { ok: true; deleted: boolean };
  };
  "session/open-preview": {
    payload: {
      sessionId: string;
      fromStopExport?: boolean;
      exportMode?: "ai" | "ticket";
    };
    response: { ok: true };
  };
  "session/resume": {
    payload: { sessionId: string; commandId: string };
    response: { ok: true; session: RecordingSession };
  };
  "storage/get": {
    payload: Record<string, never>;
    response: { ok: true; storage: StorageOverview };
  };
  "storage/update": {
    payload: { policy: Partial<StoragePolicy> };
    response: { ok: true; policy: StoragePolicy };
  };
  "storage/cleanup": {
    payload: Record<string, never>;
    response: { ok: true; deletedSessionIds: string[] };
  };
  "storage/clear-all": {
    payload: Record<string, never>;
    response: { ok: true; deletedSessionIds: string[] };
  };
  "interaction/candidate": {
    payload: { interaction: InteractionRecord };
    response: { ok: true };
  };
  "interaction/confirmed": {
    payload: { interaction: InteractionRecord };
    response: { ok: true };
  };
  "interaction/cancelled": {
    payload: { interactionId: string; interaction?: InteractionRecord };
    response: { ok: true };
  };
  "interaction/update-circle-bounds": {
    payload: {
      interactionId: string;
      bounds: CircleGestureBounds;
      ellipse: CircleGestureEllipse;
      coordinates: InteractionRecord["coordinates"];
      element: ElementDescriptor;
    };
    response: { ok: true };
  };
  "interaction/upgrade": {
    payload: { interactionId: string; kind: InteractionRecord["kind"] };
    response: { ok: true };
  };
  "issue-scene/capture": {
    payload: {
      captureId: string;
      nonce: string;
      sourceInteractionId?: string;
      observedAtEpochMs: number;
      selectionStartedAtEpochMs?: number;
      /** 按下"标记问题"瞬间捕获的期望（速记卡确认结果） */
      expectedAtMarkTime?: ExpectedStatement;
      page: IssueScene["page"];
      target: TargetDomSnapshot;
      targets?: TargetDomSnapshot[];
      annotation: AnnotationModel;
    };
    response: { ok: true; scene: IssueScene; dataUrl?: string };
  };
  "issue-scene/commit": {
    payload: {
      issueSceneId: string;
      nonce: string;
      narrative: {
        actual: string;
        expected?: ExpectedStatement;
        note?: string;
      };
      annotation: AnnotationModel;
      stopAfterCommit: boolean;
    };
    response: { ok: true; scene: IssueScene };
  };
  "issue-scene/cancel": {
    payload: { issueSceneId: string; nonce: string };
    response: { ok: true };
  };
  "content/hello": {
    payload: { url: string; title: string; environment?: EnvironmentInfo };
    response: {
      ok: true;
      active: boolean;
      sessionId?: string;
      nonce?: string;
      startedAtEpochMs?: number;
      privacyMode?: "safe" | "strict" | "raw";
      captureFrameworkState?: boolean;
      captureCircleGesture?: boolean;
      idlePauseTimeoutMs?: number;
      health?: RecordingHealthInfo;
      frameId?: number;
      isPaused?: boolean;
      pausedDurationMs?: number;
      pausedAtEpochMs?: number;
    };
  };
  "content/reset": {
    payload: Record<string, never>;
    response: { ok: true };
  };
  "content/export-progress": {
    payload: ExportProgressPayload;
    response: { ok: true };
  };
  "content/health-update": {
    payload: { health: RecordingHealthInfo };
    response: { ok: true };
  };
  "content/screenshot-overlay-state": {
    payload: { open: boolean };
    response: { ok: true };
  };
  "content/activity-ping": {
    payload: { timestamp?: number };
    response: { ok: true };
  };
  "recording/pause-state": {
    payload: {
      sessionId: string;
      isPaused: boolean;
      pausedDurationMs: number;
      atEpochMs: number;
    };
    response: { ok: true; active?: boolean; ignored?: boolean };
  };
  "framework/state": {
    payload: { state: FrameworkStateEvidence; requireMeaningful?: boolean };
    response: { ok: true; stored: boolean };
  };
  "offscreen/start-media": {
    payload: {
      streamId: string;
      sessionId: string;
      captureAudio: boolean;
      timesliceMs: number;
      videoBitsPerSecond?: number;
      sourceType?: "tab" | "desktop";
      viewportCrop?: VideoViewportCropPayload;
    };
    response: { ok: true };
  };
  "recording/viewport-changed": {
    payload: {
      sessionId: string;
      nonce: string;
      width: number;
      height: number;
      devicePixelRatio: number;
    };
    response: { ok: true };
  };
  "offscreen/update-viewport": {
    payload: {
      sessionId: string;
      width: number;
      height: number;
      devicePixelRatio: number;
      tabWidth?: number;
      tabHeight?: number;
    };
    response: { ok: true };
  };
  "session/add-tab": {
    payload: { tabId: number; sessionId?: string };
    response: { ok: true; tabId: number; targets: TargetTabInfo[] };
  };
  "session/remove-tab": {
    payload: { tabId: number; sessionId?: string };
    response: { ok: true; tabId: number; targets: TargetTabInfo[] };
  };
  "tab/state-sync": {
    payload: {
      sessionId: string;
      isPaused: boolean;
      durationMs: number;
      pausedDurationMs?: number;
      pausedAtEpochMs?: number;
      targets: TargetTabInfo[];
    };
    response: { ok: true };
  };
  "offscreen/stop-media": {
    payload: { sessionId: string };
    response: { ok: true };
  };
  "offscreen/flush-media": {
    payload: { sessionId: string };
    response: { ok: true };
  };
  "offscreen/pause-media": {
    payload: { sessionId: string };
    response: { ok: true };
  };
  "offscreen/resume-media": {
    payload: { sessionId: string };
    response: { ok: true };
  };
  "offscreen/status": {
    payload: { sessionId: string };
    response: { ok: true; active?: boolean };
  };
  "offscreen/annotate-image": {
    payload: {
      dataUrl: string;
      clientX: number;
      clientY: number;
      viewportWidth: number;
      viewportHeight: number;
      highlightBox?: CircleGestureBounds;
    };
    response: { ok: true };
  };
  "offscreen/render-issue-image": {
    payload: {
      sessionId: string;
      issueSceneId: string;
      originalAssetId: string;
      annotatedAssetId: string;
      annotation: AnnotationModel;
      devicePixelRatio?: number;
    };
    response: { ok: true };
  };
  "offscreen/media-state": {
    payload: {
      sessionId: string;
      state: "started" | "stopped" | "error";
      error?: string;
    };
    response: { ok: true };
  };
  "offscreen/storage-state": {
    payload: {
      sessionId: string;
      usedBytes: number;
      limitReached: boolean;
      stored: boolean;
    };
    response: { ok: true };
  };
  "screenshot/trigger": {
    payload: { tabId?: number };
    response: { ok: true };
  };
  "screenshot/download": {
    payload: {
      dataUrl?: string;
      filename: string;
    };
    response: {
      ok: boolean;
      downloadId?: number;
      absolutePath?: string;
      needsFallback?: boolean;
    };
  };
  "screenshot/framework-probe": {
    payload: { probeIds: string[] };
    response: {
      ok: true;
      results: Record<string, FrameworkProbeEntry | null>;
    };
  };
  "screenshot/style-source": {
    payload: {
      selectors?: string[];
    };
    response: {
      ok: true;
      cascadeIndex?: CascadeIndex;
    };
  };
  "offscreen/preload-export": {
    payload: {
      sessionId?: string;
    };
    response: { ok: true };
  };
  "offscreen/export-progress": {
    payload: ExportProgressPayload & { originTabId?: number };
    response: { ok: true };
  };
  "offscreen/export-pack": {
    payload: {
      sessionId: string;
      exportMode?: "ai" | "ticket";
      originTabId?: number;
      traceContext?: ExportTraceContext;
      /** 剪贴板提示词模板设置（offscreen 无法读取 chrome.storage，由 background 透传） */
      promptSettings?: Partial<
        Pick<
          AiSettings,
          | "promptTemplate"
          | "promptLanguage"
          | "targetAssistant"
          | "customInstructions"
        >
      >;
    };
    response: {
      ok: true;
      exportId?: string;
      prompt?: string;
      ticketTemplate?: string;
      ticketHtml?: string;
      blobUrl?: string;
      filename?: string;
      error?: string;
      perfReport?: PerfReportData;
      queryTimeMs?: number;
      packTimeMs?: number;
      totalEntries?: number;
      totalBytes?: number;
      stage3Metrics?: Stage3Metrics;
      stage4Metrics?: Stage4Metrics;
      traceContext?: ExportTraceContext;
    };
  };
  "offscreen/release-export": {
    payload: { exportId: string };
    response: { ok: true };
  };
  "i18n/get-dict": {
    payload: { locale: "zh-CN" | "en-US" };
    response: {
      ok: true;
      dict?: Record<string, { message: string }>;
    };
  };
  "runtime/host-platform": {
    payload: Record<string, never>;
    response: {
      ok: true;
      os: string;
      isMac: boolean | null;
    };
  };
};

export type RuntimeMessage = {
  [K in keyof RpcContract]: Envelope<K, RpcContract[K]["payload"]>;
}[keyof RpcContract];

export type RuntimeMessageResponseMap = {
  [K in keyof RpcContract]: RpcContract[K]["response"];
};

export function message<T extends RuntimeMessage["type"], P>(
  type: T,
  payload: P,
  sessionId?: string,
  target?: RuntimeMessageTarget
): Envelope<T, P> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    type,
    target,
    sentAt: Date.now(),
    sessionId,
    payload,
  } as Envelope<T, P>;
}

export function isEnvelope(value: unknown): value is RuntimeMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.protocolVersion === PROTOCOL_VERSION &&
    typeof candidate.type === "string" &&
    typeof candidate.messageId === "string"
  );
}

export function uuid(): string {
  return crypto.randomUUID();
}

export type MediaChunkRecord = {
  id: string;
  sessionId: string;
  sequence: number;
  recordedAt: number;
  mimeType: string;
  chunk: ArrayBuffer;
};

/**
 * 获取会话展示标题：优先级为自定义标题 > 初始网页标题 > 兜底文案
 */
export function getSessionTitle(
  session?: {
    customTitle?: string;
    target?: { initialTitle?: string };
  } | null,
  fallback = ""
): string {
  if (!session) return fallback;
  const custom = session.customTitle?.trim();
  if (custom) return custom;
  const initial = session.target?.initialTitle?.trim();
  if (initial) return initial;
  return fallback;
}
