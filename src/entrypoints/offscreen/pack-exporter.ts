import { t } from "../../shared/i18n";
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
import { buildSessionReportFilename } from "../../shared/export-filename";
import { loadAppSettings } from "../../shared/settings";
import {
  DEFAULT_THEME,
  normalizeTheme,
  type ThemeId,
} from "../../shared/theme";
import type { PerfReportData } from "../../shared/dev-profiler";
import type {
  ExportTraceContext,
  Stage3Metrics,
  Stage4Metrics,
} from "../../export/export-trace";

const EXPORT_AUTO_RELEASE_MS = 60_000;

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

export async function exportPack(
  payload: {
    sessionId: string;
    traceContext?: ExportTraceContext;
    promptSettings?: ClipboardPromptSettings;
  },
  precomputedMediaIntegrity?: { byteLength: number; sha256: string },
  deps?: {
    createArchive?: typeof createTemporaryArchive;
    autoReleaseMs?: number;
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

  const filename = buildSessionReportFilename(payload.sessionId);

  // 2. 静态报告模版加载耗时
  const tTemplateStart = performance.now();
  const reportAssets = await loadStaticReportAssets();
  const templateLoadDurationMs = performance.now() - tTemplateStart;

  // 3. 离线 HTML/JSON 组装耗时
  const tAssembleStart = performance.now();
  let reportTheme: ThemeId = DEFAULT_THEME;
  try {
    const settings = await loadAppSettings();
    reportTheme = settings.workflow.syncReportTheme
      ? normalizeTheme(settings.workflow.theme)
      : DEFAULT_THEME;
  } catch {
    reportTheme = DEFAULT_THEME;
  }
  const packageFiles = buildEvidencePackage(snapshot, reportAssets, {
    theme: reportTheme,
  });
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

  const createArchive = deps?.createArchive ?? createTemporaryArchive;
  const archive = await createArchive(filename);
  let collectedPerfReport: PerfReportData | undefined;

  let progress: Awaited<ReturnType<typeof writeEvidenceArchive>>;
  let blobUrl: string;
  try {
    // 4. 流式 ZIP 封包与哈希管线 (Stage 4)：直接流式写入 OPFS/临时归档，避免整包驻留内存
    progress = await writeEvidenceArchive({
      files: packageFiles as ArchiveFile[],
      sessionId: payload.sessionId,
      mediaSource: db,
      sink: archive.sink,
      precomputedMediaIntegrity,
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
