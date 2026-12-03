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
  writeEvidenceArchive,
  type ArchiveFile,
} from "../../export/export-pipeline";
import { buildSessionReportFilename } from "../../shared/export-filename";
import { loadAppSettings } from "../../shared/settings";
import { DEFAULT_THEME, normalizeTheme, type ThemeId } from "../../shared/theme";
import type { PerfReportData } from "../../shared/dev-profiler";
import type {
  ExportTraceContext,
  Stage3Metrics,
  Stage4Metrics,
} from "../../export/export-trace";

export async function exportPack(
  payload: {
    sessionId: string;
    traceContext?: ExportTraceContext;
    promptSettings?: ClipboardPromptSettings;
  },
  precomputedMediaIntegrity?: { byteLength: number; sha256: string }
): Promise<{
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

  const zipChunks: Uint8Array[] = [];
  const sink = {
    write: async (chunk: Uint8Array) => {
      zipChunks.push(chunk);
    },
    close: async () => {},
    abort: async () => {},
  };

  let collectedPerfReport: PerfReportData | undefined;

  // 4. 流式 ZIP 封包与哈希管线 (Stage 4)
  const progress = await writeEvidenceArchive({
    files: packageFiles as ArchiveFile[],
    sessionId: payload.sessionId,
    mediaSource: db,
    sink,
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

  const t2 = performance.now();
  const packTimeMs = t2 - t1;

  const zipBlob = new Blob(zipChunks as BlobPart[], {
    type: "application/zip",
  });
  // 生成可下载的 Blob URL，交由后台侧触发下载
  const blobUrl = URL.createObjectURL(zipBlob);

  const traceContext = payload.traceContext;
  if (traceContext) {
    traceContext.stage3 = stage3Metrics;
    if (progress.stage4Metrics) {
      traceContext.stage4 = progress.stage4Metrics;
    }
  }

  return {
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
