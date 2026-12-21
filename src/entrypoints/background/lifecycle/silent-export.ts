import {
  message,
  type ExportArtifact,
  type ExportProgressPayload,
  type RecordingSession,
} from "../../../shared/protocol";
import { applySessionEvent as reduceSession } from "../../../domain/recording-session";
import {
  buildSilentExportFailureEvent,
  injectAbsolutePathToPrompt,
  resolveSilentExportResult,
  type SilentExportPackResult,
} from "../../../domain/silent-export";
import { t } from "../../../shared/i18n";
import { ensureOffscreenDocument } from "../../../shared/offscreen";
import { loadAppSettings } from "../../../shared/settings";
import type { BackgroundContext } from "../context";
import type { DownloadTimingStats } from "../../../domain/download-path-resolver";
import {
  captureMemorySnapshot,
  recordTaskProfile,
} from "../../../diagnostics/diagnostics-store";
import {
  buildExportPipelineDashboard,
  getEpochTimestampMs,
  type ExportTraceContext,
  type Stage5Metrics,
} from "../../../export/export-trace";

function emitContentExportProgress(
  tabId: number | undefined,
  payload: ExportProgressPayload
): void {
  if (
    typeof tabId !== "number" ||
    typeof chrome === "undefined" ||
    typeof chrome.tabs?.sendMessage !== "function"
  ) {
    return;
  }
  try {
    void chrome.tabs
      .sendMessage(
        tabId,
        message(
          "content/export-progress",
          payload,
          payload.sessionId,
          "content"
        )
      )
      .catch(() => undefined);
  } catch {
    // 进度通知属于尽力而为，任何同步异常都不能影响导出主流程
  }
}

export async function performSilentExport(
  ctx: BackgroundContext,
  deps: {
    collectSessionTabIds: (session: RecordingSession) => number[];
  },
  session: RecordingSession,
  tTraceStart: number,
  e2eMetrics: Array<{
    step: string;
    durationMs: number;
    size?: string;
    note?: string;
  }>,
  traceContext?: ExportTraceContext,
  exportMode: "ai" | "ticket" = "ai",
  originTabId?: number
): Promise<RecordingSession> {
  const { db, contentScripts } = ctx;
  let prompt: string | undefined;
  let packResult:
    | (SilentExportPackResult & {
        ticketTemplate?: string;
        ticketHtml?: string;
      })
    | undefined;
  let resolvedPath: string | undefined;
  let caughtError: unknown;
  try {
    await ensureOffscreenDocument();
    const promptSettings = await loadAppSettings()
      .then((settings) => settings.ai)
      .catch(() => undefined);
    emitContentExportProgress(originTabId, {
      sessionId: session.id,
      phase: "assembling",
      percent: 32,
      exportMode,
    });
    packResult = (await chrome.runtime.sendMessage(
      message(
        "offscreen/export-pack",
        {
          sessionId: session.id,
          traceContext,
          exportMode,
          promptSettings,
          originTabId,
        },
        undefined,
        "offscreen"
      )
    )) as SilentExportPackResult & {
      ticketTemplate?: string;
      ticketHtml?: string;
    };

    if (packResult?.stage3Metrics) {
      e2eMetrics.push({
        step: "3. 证据数据读取与 AI 报告组装",
        durationMs: packResult.stage3Metrics.totalDurationMs,
        size: `${packResult.stage3Metrics.promptCharCount} 字符`,
        note: `IndexedDB 查询 ${packResult.stage3Metrics.dbQueryDurationMs.toFixed(2)} ms, 模版加载 ${packResult.stage3Metrics.templateLoadDurationMs.toFixed(2)} ms`,
      });
    } else if (packResult?.queryTimeMs !== undefined) {
      e2eMetrics.push({
        step: "3. 证据数据读取与 AI 报告组装",
        durationMs: packResult.queryTimeMs,
        note: "IndexedDB 读取会话/日志/截图索引并生成 Prompt",
      });
    }

    if (packResult?.stage4Metrics) {
      e2eMetrics.push({
        step: "4. 流式 ZIP 封包与哈希管线",
        durationMs: packResult.stage4Metrics.totalDurationMs,
        size: `${(packResult.stage4Metrics.totalCompressedBytes / (1024 * 1024)).toFixed(2)} MB`,
        note: `封包吞吐 ${packResult.stage4Metrics.overallThroughputMBps.toFixed(2)} MB/s, 压缩比 ${(packResult.stage4Metrics.compressionRatio * 100).toFixed(1)}%`,
      });
    } else if (packResult?.packTimeMs !== undefined) {
      e2eMetrics.push({
        step: "4. 流式 ZIP 封包与哈希管线",
        durationMs: packResult.packTimeMs,
        size:
          packResult.totalBytes !== undefined
            ? `${(packResult.totalBytes / (1024 * 1024)).toFixed(2)} MB`
            : undefined,
        note: `${packResult.totalEntries ?? 0} 个条目打包完成`,
      });
    }

    if (packResult?.ok && packResult.blobUrl && packResult.filename) {
      const tDownloadStart = performance.now();
      let downloadId: number | undefined;
      let downloadCallDurationMs = 0;
      try {
        emitContentExportProgress(originTabId, {
          sessionId: session.id,
          phase: "downloading",
          percent: 90,
          exportMode,
        });
        downloadId = await chrome.downloads.download({
          url: packResult.blobUrl,
          filename: packResult.filename,
          saveAs: false,
        });
        downloadCallDurationMs = performance.now() - tDownloadStart;
      } catch (downloadErr) {
        downloadCallDurationMs = performance.now() - tDownloadStart;
        if (traceContext) {
          traceContext.stage5 = {
            downloadCallDurationMs,
            pollWaitDurationMs: 0,
            pollCount: 0,
            avgPollIntervalMs: 0,
            pathResolveDurationMs: 0,
            resolvedFilename: packResult.filename,
            totalDurationMs: downloadCallDurationMs,
          };
        }
        throw downloadErr;
      }

      prompt =
        exportMode === "ticket"
          ? packResult.ticketTemplate || packResult.prompt
          : packResult.prompt;
      let downloadTimingStats: DownloadTimingStats = {
        pollWaitMs: 0,
        pollCount: 0,
        avgPollIntervalMs: 0,
        pathResolveMs: 0,
        totalDurationMs: downloadCallDurationMs,
      };

      resolvedPath = packResult.filename;
      let resolvedAbsolutePath: string | undefined;
      if (downloadId) {
        const absolutePath = await ctx.resolveDownloadedFilePath(
          downloadId,
          15000,
          (stats) => {
            downloadTimingStats = {
              ...stats,
              downloadCallMs: downloadCallDurationMs,
              totalDurationMs: downloadCallDurationMs + stats.totalDurationMs,
            };
          }
        );
        if (absolutePath) {
          resolvedAbsolutePath = absolutePath;
          resolvedPath = absolutePath;
          if (prompt) {
            prompt = injectAbsolutePathToPrompt(
              prompt,
              packResult.filename,
              absolutePath
            );
          }
        }
      }
      if (typeof db.saveExportArtifact === "function") {
        const artifact: ExportArtifact | undefined = resolvedAbsolutePath
          ? {
              sessionId: session.id,
              downloadId: downloadId ?? 0,
              state: "complete",
              filename: resolvedAbsolutePath,
              updatedAtEpochMs: Date.now(),
            }
          : typeof downloadId === "number"
            ? {
                sessionId: session.id,
                downloadId,
                state: "in_progress",
                filename: packResult.filename,
                updatedAtEpochMs: Date.now(),
              }
            : undefined;
        if (artifact) {
          await db.saveExportArtifact(artifact).catch(() => undefined);
        }
      }

      const stage5Metrics: Stage5Metrics = {
        downloadCallDurationMs,
        pollWaitDurationMs: downloadTimingStats.pollWaitMs,
        pollCount: downloadTimingStats.pollCount,
        avgPollIntervalMs: downloadTimingStats.avgPollIntervalMs,
        pathResolveDurationMs: downloadTimingStats.pathResolveMs,
        resolvedFilename: resolvedPath,
        totalDurationMs: downloadTimingStats.totalDurationMs,
      };

      if (traceContext) {
        traceContext.stage5 = stage5Metrics;
      }

      e2eMetrics.push({
        step: "5. 浏览器下载与本地绝对路径解析",
        durationMs: stage5Metrics.totalDurationMs,
        note: `API 调用 ${downloadCallDurationMs.toFixed(2)} ms, 轮询 ${stage5Metrics.pollCount} 次 (${stage5Metrics.pollWaitDurationMs.toFixed(2)} ms)`,
      });
    }
  } catch (err) {
    caughtError = err;
  } finally {
    if (packResult?.exportId) {
      void chrome.runtime
        .sendMessage(
          message(
            "offscreen/release-export",
            { exportId: packResult.exportId },
            undefined,
            "offscreen"
          )
        )
        .catch(() => undefined);
    }
  }

  if (traceContext && packResult?.stage3Metrics) {
    traceContext.stage3 = packResult.stage3Metrics;
  }
  if (traceContext && packResult?.stage4Metrics) {
    traceContext.stage4 = packResult.stage4Metrics;
  }

  const silentExportResult = resolveSilentExportResult(packResult, caughtError);
  if (packResult?.perfReport) {
    silentExportResult.perfReport = packResult.perfReport;
  }
  silentExportResult.e2eMetrics = e2eMetrics;
  if (traceContext) {
    silentExportResult.traceContext = traceContext;
  }
  if (packResult?.filename) {
    silentExportResult.filename = resolvedPath;
  }

  let finalSession = session;
  if (!silentExportResult.ok) {
    const failed = await db.updateSession(session.id, (current) => ({
      ...reduceSession(
        current,
        buildSilentExportFailureEvent(
          silentExportResult.error ?? t("unknownError"),
          current.options.privacyMode
        )
      ),
      previewPending: true,
    }));
    if (failed) {
      finalSession = failed;
    }
  } else {
    await db.clearActive(session.id);
    const exportTabIds = deps.collectSessionTabIds(finalSession);
    await Promise.all(
      exportTabIds.map((tid) =>
        contentScripts.remove(tid).catch(() => undefined)
      )
    );
  }

  const sessionDuration =
    finalSession.timeline?.durationMs ??
    (finalSession.timeline?.stoppedAtEpochMs &&
    finalSession.timeline?.startedAtEpochMs
      ? Math.max(
          0,
          finalSession.timeline.stoppedAtEpochMs -
            finalSession.timeline.startedAtEpochMs
        )
      : 0);

  let exportDashboard = undefined;
  if (traceContext) {
    try {
      exportDashboard = buildExportPipelineDashboard(
        traceContext,
        getEpochTimestampMs(),
        {
          导出文件: resolvedPath ?? packResult?.filename ?? "-",
          "会话 ID": finalSession.id,
          导出状态: silentExportResult.ok ? "成功 (Success)" : "失败 (Failed)",
        }
      );
    } catch {
      // 忽略看板构建异常
    }
  }

  const caughtStack =
    caughtError instanceof Error ? caughtError.stack : undefined;

  await recordTaskProfile({
    id: finalSession.id,
    taskType: "recording",
    status: silentExportResult.ok ? "success" : "error",
    durationMs: sessionDuration,
    pipelineWallClockMs: exportDashboard?.totalWallClockMs,
    context: {
      sourceType: finalSession.captureSource === "tab" ? "tab" : "desktop",
      captureSource: finalSession.captureSource ?? "tab",
      tabCount: finalSession.targets?.length ?? 1,
      targetUrl: finalSession.target?.initialUrl,
      targetTitle: finalSession.target?.initialTitle,
      targetUrls: finalSession.targets?.map((entry) => entry.url),
    },
    breakdown: {
      stage1_ipcDispatchMs: traceContext?.stage1?.totalDurationMs,
      stage2_cdpDrainMs: traceContext?.stage2?.totalDurationMs,
      stage3_assemblyMs: traceContext?.stage3?.totalDurationMs,
      stage3_idbReadMs: traceContext?.stage3?.idbReadDurationMs,
      stage3_sourceMapMs: traceContext?.stage3?.sourceMapDurationMs,
      stage4_zipPackMs: traceContext?.stage4?.totalDurationMs,
      stage5_browserDownloadMs: traceContext?.stage5?.totalDurationMs,
      unaccountedOverheadMs: exportDashboard?.ledger?.unaccountedOverheadMs,
    },
    metricsSummary: {
      producedBytes:
        packResult?.totalBytes ?? traceContext?.stage4?.totalCompressedBytes,
      rawInputBytes: traceContext?.stage4?.totalRawInputBytes,
      compressionRatio: traceContext?.stage4?.compressionRatio,
      eventsCount:
        finalSession.quality?.interactionCount ?? packResult?.totalEntries,
      requestsCount: finalSession.quality?.networkEntryCount,
      consoleCount: finalSession.quality?.consoleEntryCount,
      mediaChunksCount: traceContext?.stage4?.mediaChunksCount,
      mediaBytes: traceContext?.stage4?.mediaBytes,
      throughputMBps: traceContext?.stage4?.overallThroughputMBps,
    },
    qualitySummary: finalSession.quality,
    exportTrace: traceContext,
    exportDashboard,
    memorySnapshot: captureMemorySnapshot(),
    error: silentExportResult.ok
      ? undefined
      : {
          code: "SILENT_EXPORT_FAILED",
          message: silentExportResult.error ?? "Export failed",
          stack: caughtStack,
        },
  }).catch(() => undefined);

  void tTraceStart;

  return {
    ...finalSession,
    silentPrompt: prompt,
    silentTicketTemplate: packResult?.ticketTemplate,
    silentTicketHtml:
      exportMode === "ticket" ? packResult?.ticketHtml : undefined,
    silentExportMode: exportMode,
    silentExportResult,
  };
}
