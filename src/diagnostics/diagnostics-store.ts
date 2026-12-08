/**
 * 本地轻量性能与诊断存储管理（仅存储于 chrome.storage.local，零外联）。
 * 上限：最近 50 条 TaskProfile + 200 条 FlightRecorder 日志；
 * totalPromptCopies 独立存储于轻量 Key，避免高频计数读写整块诊断 JSON。
 */
import type {
  ExportPipelineDashboard,
  ExportTraceContext,
} from "../shared/export-trace-types";
import { DIAGNOSTICS_STORAGE_KEY } from "../shared/settings";
import type {
  EvidenceSummary,
  QualitySummary,
  SessionOverview,
} from "../shared/protocol";

export interface LatencyPercentiles {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}
export interface MemorySnapshot {
  usedJSHeapBytes: number;
  totalJSHeapBytes: number;
  jsHeapLimitBytes: number;
  capturedAt: number;
}
export interface StorageWaterlineSnapshot {
  usedBytes: number;
  quotaBytes: number;
  sessionCount: number;
  capturedAt: number;
}
export interface TaskProfileError {
  code: string;
  message: string;
  stack?: string;
}
export type MicroOpCategory =
  | "interaction-screenshot"
  | "storage-batch-flush"
  | "media-chunk-write"
  | "multi-tab-event"
  | "cdp-operation"
  | "screenshot-probe";
export type FlightLogProcess =
  | "background"
  | "offscreen"
  | "content"
  | "preview"
  | "popup"
  | "options"
  | "unknown";
export interface MacroMetrics {
  totalRecordings: number;
  totalScreenshots: number;
  totalPromptCopies: number;
  totalRecordingDurationMs: number;
  totalExportDurationMs: number;
  avgExportDurationMs: number;
  failedTasksCount: number;
  totalInternalErrors?: number;
  totalMicroOpsRecorded?: number;
  exportLatencyStats?: LatencyPercentiles;
  screenshotLatencyStats?: LatencyPercentiles;
}
export interface MicroOpRecord {
  id: string;
  timestamp: number;
  category: MicroOpCategory;
  name: string;
  durationMs: number;
  status: "ok" | "degraded" | "error";
  detail?: Record<string, unknown>;
}
export interface FlightRecorderLogEntry {
  id: string;
  timestamp: number;
  level: "warn" | "error" | "fatal";
  process: FlightLogProcess;
  sessionId?: string;
  code?: string;
  message: string;
  stack?: string;
  extra?: Record<string, unknown>;
}
export interface TaskProfileContext {
  sourceType?: "tab" | "desktop";
  captureSource?: "tab" | "window" | "screen";
  tabCount?: number;
  tabSwitchCount?: number;
  targetUrl?: string;
  targetTitle?: string;
  targetUrls?: string[];
  platform: string;
  userAgent?: string;
  extensionVersion: string;
}
export interface TaskProfileBreakdown {
  stage1_ipcDispatchMs?: number;
  stage2_cdpDrainMs?: number;
  stage3_assemblyMs?: number;
  stage3_idbReadMs?: number;
  stage3_sourceMapMs?: number;
  stage4_zipPackMs?: number;
  stage5_browserDownloadMs?: number;
  stage6_feedbackMs?: number;
  unaccountedOverheadMs?: number;
  domCaptureMs?: number;
  imageRenderMs?: number;
  styleSourceMs?: number;
  zipPackMs?: number;
  promptFormatMs?: number;
}
export interface TaskProfileSummary {
  producedBytes?: number;
  rawInputBytes?: number;
  compressionRatio?: number;
  eventsCount?: number;
  requestsCount?: number;
  consoleCount?: number;
  mediaChunksCount?: number;
  mediaBytes?: number;
  throughputMBps?: number;
}
export interface ScreenshotDiagnosticDetail {
  viewport?: { width: number; height: number };
  cropBounds?: { x: number; y: number; width: number; height: number };
  dpr?: number;
  styleAdjustmentMode?: boolean;
  annotationCount?: number;
  domNodesCount?: number;
  domAnchorsCount?: number;
  frameworkComponentsCount?: number;
  cascadeElementsCount?: number;
  recentConsoleErrorsCount?: number;
  recentFailedRequestsCount?: number;
  zipBytes?: number;
  zipFilename?: string;
  promptInjectedWithPath?: boolean;
}
export interface TaskProfile {
  id: string;
  timestamp: number;
  taskType: "recording" | "screenshot";
  status: "success" | "error";
  durationMs: number;
  pipelineWallClockMs?: number;
  bottleneckStage?: string;
  context: TaskProfileContext;
  breakdown?: TaskProfileBreakdown;
  metricsSummary?: TaskProfileSummary;
  qualitySummary?: QualitySummary;
  evidenceBreakdown?: EvidenceSummary[];
  exportTrace?: ExportTraceContext;
  exportDashboard?: ExportPipelineDashboard;
  screenshotDetail?: ScreenshotDiagnosticDetail;
  microOps?: MicroOpRecord[];
  memorySnapshot?: MemorySnapshot;
  storageSnapshot?: StorageWaterlineSnapshot;
  error?: TaskProfileError;
}
export interface DiagnosticsData {
  metrics: MacroMetrics;
  recentProfiles: TaskProfile[];
  flightRecorderLogs: FlightRecorderLogEntry[];
}

export { DIAGNOSTICS_STORAGE_KEY };
export const PROMPT_COPIES_STORAGE_KEY = "bug_lens_prompt_copies";
export const MAX_RECENT_PROFILES = 50;
export const MAX_FLIGHT_RECORDER_LOGS = 200;
export const MAX_MICRO_OPS_PER_TASK = 0;

export const DEFAULT_DIAGNOSTICS_DATA: DiagnosticsData = {
  metrics: {
    totalRecordings: 0,
    totalScreenshots: 0,
    totalPromptCopies: 0,
    totalRecordingDurationMs: 0,
    totalExportDurationMs: 0,
    avgExportDurationMs: 0,
    failedTasksCount: 0,
    totalInternalErrors: 0,
    totalMicroOpsRecorded: 0,
  },
  recentProfiles: [],
  flightRecorderLogs: [],
};

const sessionMicroOpCounts = new Map<string, number>();
const sessionTabSwitches = new Map<string, number>();
let storageQueue: Promise<unknown> = Promise.resolve();
let promptCopyQueue: Promise<unknown> = Promise.resolve();
let flightRecorderInstalled = false;

const hasLocalStorage = () =>
  typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
const emptyDiagnostics = (): DiagnosticsData => ({
  metrics: { ...DEFAULT_DIAGNOSTICS_DATA.metrics },
  recentProfiles: [],
  flightRecorderLogs: [],
});
const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = storageQueue.then(fn, fn);
  storageQueue = next.catch(() => undefined);
  return next;
};
const readKey = async <T>(key: string): Promise<T | undefined> =>
  hasLocalStorage()
    ? ((await chrome.storage.local.get(key))?.[key] as T | undefined)
    : undefined;

function mergeDefined<T extends Record<string, any>>(
  base?: T,
  patch?: Partial<T>
): T | undefined {
  if (!base && !patch) return undefined;
  const out: Record<string, any> = { ...(base ?? {}) };
  if (patch)
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) out[k] = v;
  return out as T;
}

export function sanitizeDiagnosticsText(text: string): string {
  if (!text) return "";
  return text
    .replace(/https?:\/\/[^\s"'`<>]+/g, (url) => {
      try {
        const u = new URL(url);
        return `${u.protocol}//${u.hostname}${u.pathname.split("/").slice(0, 2).join("/")}/*`;
      } catch {
        return "https://[masked-domain]/*";
      }
    })
    .replace(
      /(?:\/Users\/|\/home\/|C:\\Users\\)[^/\\'"\s]+/g,
      "/Users/[masked-user]"
    );
}
export const redactCredentialsOnly = (text: string): string =>
  text
    ? text.replace(/\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, "$1[REDACTED_TOKEN]")
    : "";
export function captureMemorySnapshot(): MemorySnapshot | undefined {
  try {
    const m =
      typeof performance !== "undefined"
        ? (performance as any).memory
        : undefined;
    return m
      ? {
          usedJSHeapBytes: Number(m.usedJSHeapSize) || 0,
          totalJSHeapBytes: Number(m.totalJSHeapSize) || 0,
          jsHeapLimitBytes: Number(m.jsHeapSizeLimit) || 0,
          capturedAt: Date.now(),
        }
      : undefined;
  } catch {
    return undefined;
  }
}
export function computeLatencyPercentiles(
  values: number[]
): LatencyPercentiles {
  const s = values
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (!s.length) return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  const pick = (p: number) =>
    Math.round(
      s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]
    );
  return {
    count: s.length,
    avgMs: Math.round(s.reduce((a, b) => a + b, 0) / s.length),
    p50Ms: pick(0.5),
    p95Ms: pick(0.95),
    maxMs: Math.round(s[s.length - 1]),
  };
}
export function computeEffectivePipelineMs(
  p: Partial<TaskProfile>
): number | undefined {
  if (
    typeof p.pipelineWallClockMs === "number" &&
    Number.isFinite(p.pipelineWallClockMs) &&
    p.pipelineWallClockMs > 0
  )
    return Math.round(p.pipelineWallClockMs);
  if (
    p.exportDashboard?.totalWallClockMs &&
    p.exportDashboard.totalWallClockMs > 0
  )
    return Math.round(p.exportDashboard.totalWallClockMs);
  if (p.taskType === "recording" && p.breakdown) {
    const b = p.breakdown,
      sum =
        (b.stage1_ipcDispatchMs || 0) +
        (b.stage2_cdpDrainMs || 0) +
        (b.stage3_assemblyMs || 0) +
        (b.stage4_zipPackMs || 0) +
        (b.stage5_browserDownloadMs || 0) +
        (b.stage6_feedbackMs || 0);
    if (sum > 0) return Math.round(sum);
  }
  return p.taskType === "screenshot" && p.durationMs && p.durationMs > 0
    ? Math.round(p.durationMs)
    : undefined;
}

export function detectBottleneckStage(
  taskType: "recording" | "screenshot",
  b?: TaskProfileBreakdown
): string | undefined {
  if (!b) return undefined;
  const list: Array<[string, number]> =
    taskType === "recording"
      ? [
          ["Stage1: IPC分发", b.stage1_ipcDispatchMs ?? 0],
          ["Stage2: CDP排空与萃取", b.stage2_cdpDrainMs ?? 0],
          [
            b.stage3_sourceMapMs &&
            b.stage3_sourceMapMs > (b.stage3_idbReadMs ?? 0)
              ? "Stage3: SourceMap逆向与组装"
              : "Stage3: DB读取与组装",
            b.stage3_assemblyMs ?? 0,
          ],
          ["Stage4: 流式ZIP封包", b.stage4_zipPackMs ?? 0],
          ["Stage5: 浏览器下载落盘", b.stage5_browserDownloadMs ?? 0],
          ["Stage6: 终端剪贴板反馈", b.stage6_feedbackMs ?? 0],
        ]
      : [
          ["图像裁剪与绘制", b.imageRenderMs ?? 0],
          ["DOM空间树与探针", b.domCaptureMs ?? 0],
          ["CDP样式源码定位", b.styleSourceMs ?? 0],
          ["ZIP封包与下载", b.zipPackMs ?? 0],
          ["Prompt格式化", b.promptFormatMs ?? 0],
        ];
  let best: [string, number] | undefined,
    total = 0;
  for (const item of list)
    if (item[1] > 0) {
      total += item[1];
      if (!best || item[1] > best[1]) best = item;
    }
  return best
    ? `${best[0]} (${Math.round(best[1])}ms, ${total > 0 ? ((best[1] / total) * 100).toFixed(1) : "0.0"}%)`
    : undefined;
}

export function getRuntimeContext(
  partial?: Partial<TaskProfileContext>
): TaskProfileContext {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  let extensionVersion = "0.0.0";
  try {
    if (typeof chrome !== "undefined" && chrome.runtime?.getManifest)
      extensionVersion = chrome.runtime.getManifest().version || "0.0.0";
  } catch {
    /* ignore */
  }
  return {
    platform: nav
      ? nav.platform || (nav as any).userAgentData?.platform || "web"
      : "unknown",
    userAgent: nav?.userAgent,
    extensionVersion,
    ...partial,
  };
}

export function recordMicroOp(
  sessionId: string | undefined,
  op: Omit<MicroOpRecord, "id" | "timestamp"> & {
    id?: string;
    timestamp?: number;
  }
): void {
  const key = sessionId || "__global__";
  sessionMicroOpCounts.set(key, (sessionMicroOpCounts.get(key) ?? 0) + 1);
  if (sessionMicroOpCounts.size > 64) {
    const first = sessionMicroOpCounts.keys().next().value;
    if (first !== undefined) sessionMicroOpCounts.delete(first);
  }
  if (
    op.category === "multi-tab-event" &&
    op.name === "tab-switch" &&
    sessionId
  )
    sessionTabSwitches.set(
      sessionId,
      (sessionTabSwitches.get(sessionId) ?? 0) + 1
    );
}

const normalizeProfile = (p: TaskProfile): TaskProfile => ({
  ...p,
  pipelineWallClockMs: p.pipelineWallClockMs ?? computeEffectivePipelineMs(p),
  bottleneckStage:
    p.bottleneckStage || detectBottleneckStage(p.taskType, p.breakdown),
});

export function enrichDiagnosticsWithSessionOverviews(
  data: DiagnosticsData,
  overviews?: SessionOverview[]
): DiagnosticsData {
  if (!overviews?.length) return data;
  const map = new Map(
    overviews.filter((o) => o?.session?.id).map((o) => [o.session.id, o])
  );
  return {
    ...data,
    recentProfiles: data.recentProfiles.map((p) => {
      const ov = map.get(p.id);
      if (!ov) return p;
      const s = ov.session,
        tl = s.timeline;
      const fallbackDur =
        tl?.stoppedAtEpochMs && tl?.startedAtEpochMs
          ? Math.max(0, tl.stoppedAtEpochMs - tl.startedAtEpochMs)
          : 0;
      return normalizeProfile({
        ...p,
        durationMs: p.durationMs || tl?.durationMs || fallbackDur,
        context: {
          ...p.context,
          captureSource: p.context.captureSource ?? s.captureSource ?? "tab",
          sourceType:
            p.context.sourceType ??
            (s.captureSource === "tab" ? "tab" : "desktop"),
          tabCount: p.context.tabCount ?? s.targets?.length ?? 1,
          targetUrl: p.context.targetUrl || s.target?.initialUrl,
          targetTitle: p.context.targetTitle || s.target?.initialTitle,
          targetUrls: p.context.targetUrls ?? s.targets?.map((t) => t.url),
        },
        metricsSummary: {
          ...p.metricsSummary,
          eventsCount:
            p.metricsSummary?.eventsCount ?? s.quality?.interactionCount,
          requestsCount:
            p.metricsSummary?.requestsCount ?? s.quality?.networkEntryCount,
          consoleCount:
            p.metricsSummary?.consoleCount ?? s.quality?.consoleEntryCount,
          producedBytes: p.metricsSummary?.producedBytes ?? ov.sizeBytes,
        },
        qualitySummary: p.qualitySummary ?? s.quality,
        evidenceBreakdown: p.evidenceBreakdown ?? ov.evidence,
      });
    }),
  };
}

export async function getDiagnosticsData(): Promise<DiagnosticsData> {
  if (!hasLocalStorage()) return emptyDiagnostics();
  try {
    const [data, promptCopiesRaw] = await Promise.all([
      readKey<Partial<DiagnosticsData>>(DIAGNOSTICS_STORAGE_KEY),
      readKey<number>(PROMPT_COPIES_STORAGE_KEY),
    ]);
    const totalPromptCopies =
      typeof promptCopiesRaw === "number" && Number.isFinite(promptCopiesRaw)
        ? promptCopiesRaw
        : Number(data?.metrics?.totalPromptCopies) || 0;
    if (!data || typeof data !== "object") {
      const base = emptyDiagnostics();
      base.metrics.totalPromptCopies = totalPromptCopies;
      return base;
    }
    const recentProfiles = (
      Array.isArray(data.recentProfiles)
        ? data.recentProfiles.slice(-MAX_RECENT_PROFILES)
        : []
    ).map(normalizeProfile);
    const flightRecorderLogs = Array.isArray(data.flightRecorderLogs)
      ? data.flightRecorderLogs.slice(-MAX_FLIGHT_RECORDER_LOGS)
      : [];
    const expLat: number[] = [],
      shotLat: number[] = [];
    for (const p of recentProfiles) {
      if (p.taskType === "recording") {
        const ms = computeEffectivePipelineMs(p);
        if (ms && ms > 0) expLat.push(ms);
      } else if (p.taskType === "screenshot" && p.durationMs > 0)
        shotLat.push(p.durationMs);
    }
    const m = data.metrics;
    return {
      metrics: {
        totalRecordings: Number(m?.totalRecordings) || 0,
        totalScreenshots: Number(m?.totalScreenshots) || 0,
        totalPromptCopies,
        totalRecordingDurationMs: Number(m?.totalRecordingDurationMs) || 0,
        totalExportDurationMs: Number(m?.totalExportDurationMs) || 0,
        avgExportDurationMs: Number(m?.avgExportDurationMs) || 0,
        failedTasksCount: Number(m?.failedTasksCount) || 0,
        totalInternalErrors:
          Number(m?.totalInternalErrors) || flightRecorderLogs.length,
        totalMicroOpsRecorded: Number(m?.totalMicroOpsRecorded) || 0,
        exportLatencyStats: computeLatencyPercentiles(expLat),
        screenshotLatencyStats: computeLatencyPercentiles(shotLat),
      },
      recentProfiles,
      flightRecorderLogs,
    };
  } catch {
    return emptyDiagnostics();
  }
}

export async function saveDiagnosticsData(
  data: DiagnosticsData
): Promise<void> {
  if (!hasLocalStorage()) return;
  await chrome.storage.local.set({
    [DIAGNOSTICS_STORAGE_KEY]: {
      metrics: data.metrics,
      recentProfiles: data.recentProfiles.slice(-MAX_RECENT_PROFILES),
      flightRecorderLogs: (data.flightRecorderLogs ?? []).slice(
        -MAX_FLIGHT_RECORDER_LOGS
      ),
    },
  });
}
export function recordFlightLog(
  entry: Omit<FlightRecorderLogEntry, "id" | "timestamp"> & {
    id?: string;
    timestamp?: number;
  }
): Promise<void> {
  return enqueue(async () => {
    const cur = await getDiagnosticsData(),
      now = entry.timestamp ?? Date.now();
    const item: FlightRecorderLogEntry = {
      id: entry.id || `log_${now}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now,
      level: entry.level,
      process: entry.process,
      sessionId: entry.sessionId,
      code: entry.code,
      message: redactCredentialsOnly(entry.message),
      stack: entry.stack ? redactCredentialsOnly(entry.stack) : undefined,
      extra: entry.extra,
    };
    cur.flightRecorderLogs = [...cur.flightRecorderLogs, item].slice(
      -MAX_FLIGHT_RECORDER_LOGS
    );
    cur.metrics.totalInternalErrors =
      (cur.metrics.totalInternalErrors ?? 0) + 1;
    await saveDiagnosticsData(cur);
  });
}
export function installProcessFlightRecorder(
  processName: FlightLogProcess,
  getSessionId?: () => string | undefined
): void {
  if (
    flightRecorderInstalled ||
    typeof globalThis === "undefined" ||
    typeof globalThis.addEventListener !== "function"
  )
    return;
  flightRecorderInstalled = true;
  try {
    globalThis.addEventListener(
      "error",
      (e: any) =>
        void recordFlightLog({
          level: "error",
          process: processName,
          sessionId: getSessionId?.(),
          code: "UNCAUGHT_ERROR",
          message: String(
            e?.error?.message || e?.message || "Uncaught Runtime Error"
          ),
          stack: e?.error?.stack,
          extra: { filename: e?.filename, lineno: e?.lineno, colno: e?.colno },
        }).catch(() => undefined)
    );
    globalThis.addEventListener(
      "unhandledrejection",
      (e: any) =>
        void recordFlightLog({
          level: "error",
          process: processName,
          sessionId: getSessionId?.(),
          code: "UNHANDLED_REJECTION",
          message:
            e?.reason?.message ||
            String(e?.reason || "Unhandled Promise Rejection"),
          stack: e?.reason?.stack,
        }).catch(() => undefined)
    );
  } catch {
    /* ignore */
  }
}

export function recordTaskProfile(
  input: Omit<TaskProfile, "id" | "timestamp" | "context"> & {
    id?: string;
    timestamp?: number;
    context?: Partial<TaskProfileContext>;
  }
): Promise<DiagnosticsData> {
  return enqueue(async () => {
    const current = await getDiagnosticsData();
    const now = input.timestamp || Date.now();
    const id =
      input.id || `task_${now}_${Math.random().toString(36).slice(2, 7)}`;
    const opCount = sessionMicroOpCounts.get(id) ?? 0,
      tabSwitches = sessionTabSwitches.get(id) ?? 0;
    sessionMicroOpCounts.delete(id);
    sessionTabSwitches.delete(id);
    const rawError = input.error
      ? {
          code: input.error.code || "UNKNOWN_ERROR",
          message: redactCredentialsOnly(input.error.message),
          stack: input.error.stack
            ? redactCredentialsOnly(input.error.stack)
            : undefined,
        }
      : undefined;
    const idx = current.recentProfiles.findIndex((p) => p.id === id);
    const prev = idx >= 0 ? current.recentProfiles[idx] : undefined;
    const mergedBreakdown = mergeDefined(prev?.breakdown, input.breakdown);
    const dur = Math.max(
      0,
      Math.round(
        (input.durationMs > 0 ? input.durationMs : prev?.durationMs) || 0
      )
    );

    const profile = normalizeProfile({
      id,
      timestamp: prev?.timestamp ?? now,
      taskType: input.taskType,
      status:
        input.status === "error" || prev?.status === "error"
          ? "error"
          : input.status,
      durationMs: dur,
      pipelineWallClockMs:
        input.pipelineWallClockMs ??
        input.exportDashboard?.totalWallClockMs ??
        prev?.pipelineWallClockMs,
      bottleneckStage:
        input.bottleneckStage ||
        detectBottleneckStage(input.taskType, mergedBreakdown) ||
        prev?.bottleneckStage,
      context: {
        ...getRuntimeContext(prev?.context),
        ...(mergeDefined(prev?.context, input.context) ?? {}),
        tabSwitchCount:
          input.context?.tabSwitchCount ??
          (prev?.context?.tabSwitchCount || 0) + tabSwitches,
      },
      breakdown: mergedBreakdown,
      metricsSummary: mergeDefined(prev?.metricsSummary, input.metricsSummary),
      qualitySummary: input.qualitySummary ?? prev?.qualitySummary,
      evidenceBreakdown: input.evidenceBreakdown ?? prev?.evidenceBreakdown,
      exportTrace: input.exportTrace ?? prev?.exportTrace,
      exportDashboard: input.exportDashboard ?? prev?.exportDashboard,
      screenshotDetail: mergeDefined(
        prev?.screenshotDetail,
        input.screenshotDetail
      ),
      memorySnapshot:
        input.memorySnapshot ?? prev?.memorySnapshot ?? captureMemorySnapshot(),
      storageSnapshot: input.storageSnapshot ?? prev?.storageSnapshot,
      error: rawError ?? prev?.error,
    });

    const m: MacroMetrics = { ...current.metrics };
    if (!prev) {
      if (input.taskType === "recording") m.totalRecordings += 1;
      else m.totalScreenshots += 1;
    }
    if (input.taskType === "recording" && dur > 0)
      m.totalRecordingDurationMs += Math.max(0, dur - (prev?.durationMs || 0));
    const calcExp = (b?: TaskProfileBreakdown) =>
      (b?.stage3_assemblyMs || 0) +
      (b?.stage4_zipPackMs || 0) +
      (b?.stage5_browserDownloadMs || 0);
    const expDur = calcExp(mergedBreakdown);
    if (input.taskType === "recording" && expDur > 0) {
      m.totalExportDurationMs += Math.max(0, expDur - calcExp(prev?.breakdown));
      if (m.totalRecordings > 0)
        m.avgExportDurationMs = Math.round(
          m.totalExportDurationMs / m.totalRecordings
        );
    }
    if (input.status === "error" && prev?.status !== "error")
      m.failedTasksCount += 1;
    m.totalMicroOpsRecorded =
      (m.totalMicroOpsRecorded ?? 0) + opCount + (input.microOps?.length ?? 0);

    const logs = [...current.flightRecorderLogs];
    if (rawError && prev?.status !== "error") {
      logs.push({
        id: `log_err_${id}`,
        timestamp: now,
        level: "error",
        process: "background",
        sessionId: id,
        code: rawError.code,
        message: rawError.message,
        stack: rawError.stack,
      });
      m.totalInternalErrors = (m.totalInternalErrors ?? 0) + 1;
    }
    if (input.qualitySummary?.issues?.length && !prev?.qualitySummary) {
      for (const iss of input.qualitySummary.issues)
        logs.push({
          id: `log_issue_${id}_${iss.code}_${iss.occurredAt}`,
          timestamp: iss.occurredAt || now,
          level: iss.recoverable ? "warn" : "error",
          process: "background",
          sessionId: id,
          code: iss.code,
          message: `[${iss.source}] ${iss.message}`,
        });
    }
    const profiles = [...current.recentProfiles];
    if (idx >= 0) profiles[idx] = profile;
    else profiles.push(profile);
    const updated: DiagnosticsData = {
      metrics: m,
      recentProfiles: profiles.slice(-MAX_RECENT_PROFILES),
      flightRecorderLogs: logs.slice(-MAX_FLIGHT_RECORDER_LOGS),
    };
    await saveDiagnosticsData(updated);
    return updated;
  });
}

/** 轻量独立 Key 累加 Prompt 复制计数，不读写整块诊断 JSON */
export function incrementPromptCopyCount(): Promise<void> {
  const next = promptCopyQueue.then(async () => {
    if (!hasLocalStorage()) return;
    let cur = await readKey<number>(PROMPT_COPIES_STORAGE_KEY);
    if (typeof cur !== "number" || !Number.isFinite(cur))
      cur =
        Number(
          (await readKey<Partial<DiagnosticsData>>(DIAGNOSTICS_STORAGE_KEY))
            ?.metrics?.totalPromptCopies
        ) || 0;
    await chrome.storage.local.set({ [PROMPT_COPIES_STORAGE_KEY]: cur + 1 });
  });
  promptCopyQueue = next.catch(() => undefined);
  return next;
}

export function clearDiagnosticsData(): Promise<void> {
  return enqueue(async () => {
    sessionMicroOpCounts.clear();
    sessionTabSwitches.clear();
    await saveDiagnosticsData(emptyDiagnostics());
    if (hasLocalStorage()) {
      if (typeof chrome.storage.local.remove === "function")
        await chrome.storage.local.remove(PROMPT_COPIES_STORAGE_KEY);
      else
        await chrome.storage.local.set({
          [PROMPT_COPIES_STORAGE_KEY]: undefined,
        });
    }
  });
}

export async function exportSanitizedDiagnostics(): Promise<string> {
  const data = await getDiagnosticsData();
  return JSON.stringify(
    {
      reportType: "Bug Lens Local Diagnostics Report",
      generatedAt: new Date().toISOString(),
      environment: getRuntimeContext(),
      memorySnapshot: captureMemorySnapshot(),
      ...data,
    },
    null,
    2
  );
}
