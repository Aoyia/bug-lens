import type {
  ConsoleEntry,
  CustomTicketNarrative,
  FrameworkStateEvidence,
  InteractionRecord,
  IssueScene,
  NetworkEntry,
  RecordingSession,
} from "../../shared/protocol";
import type { AiSettings } from "../../shared/settings.ts";

export type EvidencePackageSnapshot = {
  session: RecordingSession;
  interactions: InteractionRecord[];
  consoleEntries: ConsoleEntry[];
  networkEntries: NetworkEntry[];
  issueScenes?: IssueScene[];
  frameworkStates?: FrameworkStateEvidence[];
  issueAssets?: Array<{
    sceneId: string;
    kind: "issue-original" | "issue-annotated";
    bytes: Uint8Array;
    mimeType: "image/png" | "image/jpeg" | "image/webp";
  }>;
  interactionAssets?: Array<{
    interactionId: string;
    bytes: Uint8Array;
    mimeType: "image/png" | "image/jpeg" | "image/webp";
    width?: number;
    height?: number;
  }>;
  excluded: {
    interaction: number;
    console: number;
    network: number;
    issueScene?: number;
  };
  /** 工单草稿定制状态：截图隐藏、步骤文案覆写、问题说明覆写 */
  ticketCuration?: {
    excludedScreenshotInteractionIds: Set<string>;
    customStepDescriptions: Record<string, string>;
    customTicketNarrative?: CustomTicketNarrative;
  };
  hasMedia: boolean;
};

export type EvidencePackageFile = { name: string; data: Uint8Array };

export type StaticReportAssets = {
  html: string;
  script: string;
  styles: string;
  icon: Uint8Array;
  /** 离线报告用 i18n 字典（按导出时的界面语言生成外链 assets/i18n-data.js） */
  localeMessages?: Record<string, { message: string }>;
};

export type ClipboardPromptSettings = Partial<
  Pick<
    AiSettings,
    | "promptTemplate"
    | "promptLanguage"
    | "targetAssistant"
    | "customInstructions"
  >
>;

export interface FormattedTicketStep {
  stepNum: number;
  /** 最终展示文案（用户覆写优先，否则为默认推导文案） */
  actionDesc: string;
  /** 机器推导的默认文案 */
  defaultActionDesc: string;
  isCustomDesc: boolean;
  /** 主记录 ID（挂载截图、索引文案覆写） */
  interactionId: string;
  /** 该展示步骤聚合的全部底层交互 ID（含被合并的聚焦点击与子微事件） */
  interactionIds: string[];
  /** 分组内最适合展示的截图对应交互 ID */
  screenshotInteractionId?: string;
}

export const oneLine = (value: unknown) =>
  String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();

/**
 * 判断当前快照环境是否为 Windows 平台。
 * 优先依据 snapshot.session.target.environment?.userAgent，若无则回退到 navigator。
 */
export function isWindowsEnvironmentFromSnapshot(
  snapshot: EvidencePackageSnapshot
): boolean {
  const ua = snapshot.session.target.environment?.userAgent;
  if (typeof ua === "string" && ua.length > 0) {
    return /windows|win32/i.test(ua);
  }
  if (typeof navigator !== "undefined") {
    if (navigator.userAgent && /windows|win32/i.test(navigator.userAgent)) {
      return true;
    }
    if (navigator.platform && /win/i.test(navigator.platform)) {
      return true;
    }
  }
  return false;
}

export function formatIsoDateTime(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "Unknown";
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const min = pad(d.getMinutes());
  const ss = pad(d.getSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}

const base64BufferCache = new WeakMap<ArrayBufferLike, string>();

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const canCache =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  if (canCache) {
    const cached = base64BufferCache.get(bytes.buffer);
    if (cached !== undefined) return cached;
  }
  let encoded: string;
  const g = typeof globalThis !== "undefined" ? (globalThis as any) : undefined;
  if (g?.Buffer) {
    encoded = g.Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    ).toString("base64");
  } else {
    let binary = "";
    const len = bytes.byteLength;
    const chunkSize = 8192;
    for (let i = 0; i < len; i += chunkSize) {
      const chunk = bytes.subarray(i, Math.min(i + chunkSize, len));
      binary += String.fromCharCode(...chunk);
    }
    encoded = btoa(binary);
  }
  if (canCache) base64BufferCache.set(bytes.buffer, encoded);
  return encoded;
}
