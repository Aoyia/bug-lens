import { t } from "../../shared/i18n";
import {
  message,
  type ExportProgressPayload,
  type RecordingSession,
} from "../../shared/protocol";
import { db } from "../../storage/db";
import { PreviewSessionRuntime } from "../../preview/preview-session-runtime";
import {
  buildClipboardAiPrompt,
  buildEvidencePackage,
  buildTicketBundle,
  type ClipboardPromptSettings,
} from "../../preview/evidence-package";
import { loadStaticReportAssets } from "../../preview/static-report-assets";
import { buildExportManifest } from "../../export/export-manifest";
import {
  createTemporaryArchive,
  type TemporaryArchive,
} from "../../export/archive-destination";
import {
  writeEvidenceArchive,
  type ArchiveFile,
} from "../../export/export-pipeline";
import { resolveSessionFilenameLabel } from "../../domain/export-filename-label";
import { buildSessionReportFilename } from "../../shared/export-filename";
import type { PerfReportData } from "../../shared/dev-profiler";
import type {
  ExportTraceContext,
  Stage3Metrics,
  Stage4Metrics,
} from "../../export/export-trace";

const EXPORT_AUTO_RELEASE_MS = 60_000;
const PACK_PROGRESS_START = 58;
const PACK_PROGRESS_END = 88;
const DEFAULT_PROGRESS_THROTTLE_MS = 120;

type ActiveExportHandle = {
  blobUrl: string;
  archive: TemporaryArchive;
  timer: ReturnType<typeof setTimeout>;
};

const activeExports = new Map<string, ActiveExportHandle>();

/** 释放单次静默导出持有的 Blob URL 与 OPFS 临时归档，防止大包常驻泄漏。 */
export async function releaseExport(exportId: string): Promise<void> {
  const handle = activeExports.get(exportId);
  if (!handle) return;
  activeExports.delete(exportId);
  clearTimeout(handle.timer);
  try {
    URL.revokeObjectURL(handle.blobUrl);
  } catch {
    // 测试或非浏览器上下文下忽略异常
  }
  await handle.archive.cleanup().catch(() => undefined);
}

/** 注册静默导出句柄，支持显式释放与超时安全自动清理。 */
export function registerTemporaryExportHandle(
  blobUrl: string,
  archive: TemporaryArchive,
  autoReleaseMs = EXPORT_AUTO_RELEASE_MS
): string {
  const exportId = crypto.randomUUID();
  const timer = setTimeout(() => {
    void releaseExport(exportId);
  }, autoReleaseMs);
  (timer as { unref?: () => void }).unref?.();
  activeExports.set(exportId, { blobUrl, archive, timer });
  return exportId;
}

/** 仅供测试查验未释放的导出句柄数。 */
export function getActiveExportCountForTesting(): number {
  return activeExports.size;
}

/** 将流式封包的真实写入比例映射到 58%-88%，并保证进度不回退。 */
export function computePackingPercent(input: {
  bytesWritten: number;
  entriesWritten: number;
  estimatedTotalBytes: number;
  totalEntries: number;
  prevPercent: number;
}): number {
  const rawRatio =
    input.estimatedTotalBytes > 0
      ? Math.min(1, Math.max(0, input.bytesWritten / input.estimatedTotalBytes))
      : input.totalEntries > 0
        ? Math.min(1, Math.max(0, input.entriesWritten / input.totalEntries))
        : 0;
  const mapped = Math.round(
    PACK_PROGRESS_START + rawRatio * (PACK_PROGRESS_END - PACK_PROGRESS_START)
  );
  return Math.max(
    PACK_PROGRESS_START,
    Math.min(PACK_PROGRESS_END, Math.max(input.prevPercent, mapped))
  );
}

/** 封包进度节流判定；88% 作为完成终值始终放行。 */
export function shouldEmitPackingProgress(input: {
  nextPercent: number;
  lastEmittedPercent: number;
  nowMs: number;
  lastEmitAtMs: number;
  throttleMs: number;
}): boolean {
  if (input.nextPercent <= input.lastEmittedPercent) return false;
  if (input.nextPercent >= PACK_PROGRESS_END) return true;
  return input.nowMs - input.lastEmitAtMs >= Math.max(0, input.throttleMs);
}

export async function exportPack(
  payload: {
    sessionId: string;
    traceContext?: ExportTraceContext;
    promptSettings?: ClipboardPromptSettings;
    exportMode?: "ai" | "ticket";
    originTabId?: number;
  },
  precomputedMediaIntegrity?: { byteLength: number; sha256: string },
  deps?: {
    createArchive?: typeof createTemporaryArchive;
    autoReleaseMs?: number;
    onProgressEmit?: (payload: ExportProgressPayload) => void;
    throttleMs?: number;
  }
): Promise<{
  exportId: string;
  prompt: string;
  ticketTemplate?: string;
  ticketHtml?: string;
  blobUrl: string;
  filename: string;
  perfReport?: PerfReportData;
  queryTimeMs?: number;
  packTimeMs?: number;
  totalEntries?: number;
  totalBytes?: number;
  stage3Metrics?: Stage3Metrics;
  stage4Metrics?: Stage4Metrics;
  traceContext?: ExportTraceContext;
}> {
  const t0 = performance.now();
  // 1. PreviewSessionRuntime 从 IndexedDB 批量查询各表耗时
  const tDbStart = performance.now();
  const runtime = new PreviewSessionRuntime(db);
  await runtime.load(payload.sessionId, { forExport: true });
  const snapshot = runtime.getPackageSnapshot();
  if (!snapshot) {
    throw new Error(`FAILED_TO_LOAD_SNAPSHOT: ${t("failedToLoadSnapshot")}`);
  }
  const dbQueryDurationMs = performance.now() - tDbStart;

  const filename = buildSessionReportFilename(
    payload.sessionId,
    undefined,
    resolveSessionFilenameLabel(snapshot)
  );

  // 2. 静态报告模版加载耗时
  const tTemplateStart = performance.now();
  const reportAssets = await loadStaticReportAssets();
  const templateLoadDurationMs = performance.now() - tTemplateStart;

  // 3. 离线 HTML/JSON 组装耗时
  const tAssembleStart = performance.now();
  const packageFiles = buildEvidencePackage(snapshot, reportAssets);
  const assembleDurationMs = performance.now() - tAssembleStart;

  // 4. AI Prompt 提示词与工单模板渲染耗时与字符规模
  const tPromptStart = performance.now();
  const prompt = buildClipboardAiPrompt(
    snapshot,
    filename,
    payload.promptSettings
  );
  const ticketBundle = buildTicketBundle(snapshot, filename);
  const promptRenderDurationMs = performance.now() - tPromptStart;
  const promptCharCount = prompt.length;

  const stage3Metrics: Stage3Metrics = {
    dbQueryDurationMs,
    idbReadDurationMs: runtime.lastIdbReadDurationMs,
    sourceMapDurationMs: runtime.lastSourceMapDurationMs,
    templateLoadDurationMs,
    assembleDurationMs,
    promptRenderDurationMs,
    promptCharCount,
    totalDurationMs:
      dbQueryDurationMs +
      templateLoadDurationMs +
      assembleDurationMs +
      promptRenderDurationMs,
  };

  const t1 = performance.now();
  const queryTimeMs = t1 - t0;

  const totalFileBytes = packageFiles.reduce(
    (acc, file) => acc + file.data.byteLength,
    0
  );
  const sessionMediaTotalBytes = (
    snapshot.session as RecordingSession & {
      media?: { totalBytes?: number };
    }
  ).media?.totalBytes;
  const declaredMediaBytes =
    precomputedMediaIntegrity?.byteLength ?? sessionMediaTotalBytes ?? 0;
  const totalMediaBytes =
    Number.isFinite(declaredMediaBytes) && declaredMediaBytes > 0
      ? declaredMediaBytes
      : 0;
  const estimatedTotalBytes = totalFileBytes + totalMediaBytes;
  const totalEntries = packageFiles.length + 1;
  const throttleMs = deps?.throttleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;

  const emitProgress = (
    phase: ExportProgressPayload["phase"],
    percent: number
  ): void => {
    const progressPayload: ExportProgressPayload = {
      sessionId: payload.sessionId,
      phase,
      percent,
      exportMode: payload.exportMode,
    };
    try {
      deps?.onProgressEmit?.(progressPayload);
    } catch {
      // 测试/观测回调异常不得中断导出
    }
    if (
      typeof payload.originTabId !== "number" ||
      typeof chrome === "undefined" ||
      typeof chrome.runtime?.sendMessage !== "function"
    ) {
      return;
    }
    try {
      void chrome.runtime
        .sendMessage(
          message(
            "offscreen/export-progress",
            { ...progressPayload, originTabId: payload.originTabId },
            payload.sessionId,
            "background"
          )
        )
        .catch(() => undefined);
    } catch {
      // 进度上报属于尽力而为，任何同步异常都不得阻断打包
    }
  };

  const createArchive = deps?.createArchive ?? createTemporaryArchive;
  const archive = await createArchive(filename);
  let collectedPerfReport: PerfReportData | undefined;

  let progress: Awaited<ReturnType<typeof writeEvidenceArchive>>;
  let blobUrl: string;
  try {
    // 4. 流式 ZIP 封包与哈希管线 (Stage 4)：直接流式写入 OPFS/临时归档，避免整包驻留内存
    let lastEmittedPercent = PACK_PROGRESS_START;
    let lastEmitAtMs = performance.now();
    emitProgress("packing", PACK_PROGRESS_START);
    progress = await writeEvidenceArchive({
      files: packageFiles as ArchiveFile[],
      sessionId: payload.sessionId,
      mediaSource: db,
      sink: archive.sink,
      precomputedMediaIntegrity,
      onProgress: (archiveProgress) => {
        const nextPercent = computePackingPercent({
          bytesWritten: archiveProgress.bytesWritten,
          entriesWritten: archiveProgress.entriesWritten,
          estimatedTotalBytes,
          totalEntries,
          prevPercent: lastEmittedPercent,
        });
        const nowMs = performance.now();
        if (
          shouldEmitPackingProgress({
            nextPercent,
            lastEmittedPercent,
            nowMs,
            lastEmitAtMs,
            throttleMs,
          })
        ) {
          emitProgress("packing", nextPercent);
          lastEmittedPercent = nextPercent;
          lastEmitAtMs = nowMs;
        }
      },
      onPerfReport: (report) => {
        collectedPerfReport = report;
      },
      createManifest: (integrity) => ({
        name: "manifest.json",
        data: new TextEncoder().encode(
          JSON.stringify(
            buildExportManifest(snapshot.session, integrity),
            null,
            2
          )
        ),
      }),
    });
    if (lastEmittedPercent < PACK_PROGRESS_END) {
      emitProgress("packing", PACK_PROGRESS_END);
    }
    const zipFile = await archive.getFile();
    // 生成可下载的 Blob URL，交由后台侧触发下载并在完成后立即释放
    blobUrl = URL.createObjectURL(zipFile);
  } catch (err) {
    await archive.cleanup().catch(() => undefined);
    throw err;
  }

  const t2 = performance.now();
  const packTimeMs = t2 - t1;

  const exportId = registerTemporaryExportHandle(
    blobUrl,
    archive,
    deps?.autoReleaseMs ?? EXPORT_AUTO_RELEASE_MS
  );

  const traceContext = payload.traceContext;
  if (traceContext) {
    traceContext.stage3 = stage3Metrics;
    if (progress.stage4Metrics) {
      traceContext.stage4 = progress.stage4Metrics;
    }
  }

  return {
    exportId,
    prompt,
    ticketTemplate: ticketBundle.markdown,
    ticketHtml: ticketBundle.html,
    blobUrl,
    filename,
    perfReport: collectedPerfReport,
    queryTimeMs,
    packTimeMs,
    totalEntries: progress.entriesWritten,
    totalBytes: progress.bytesWritten,
    stage3Metrics,
    stage4Metrics: progress.stage4Metrics,
    traceContext,
  };
}
