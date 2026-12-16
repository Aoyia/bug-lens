import {
  message,
  type ExportProgressPayload,
  type RecordingSession,
} from "../../../shared/protocol";
import { applySessionEvent as reduceSession } from "../../../domain/recording-session";
import { sanitizeText } from "../../../domain/privacy-policy";
import { isEn, t } from "../../../shared/i18n";
import { ensureOffscreenDocument } from "../../../shared/offscreen";
import { flushStorageBatchQueue } from "../../../storage/db";
import type { BackgroundContext } from "../context";
import {
  captureMemorySnapshot,
  recordTaskProfile,
} from "../../../diagnostics/diagnostics-store";
import {
  createExportTraceContext,
  getPerformanceOrigin,
  type CdpFinalizeStats,
  type ExportTraceContext,
  type Stage2Metrics,
} from "../../../export/export-trace";
import { performSilentExport } from "./silent-export.ts";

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

/**
 * 停止主流程：stop-requested（commandId 幂等）→ CDP detach → offscreen 停媒体
 * → 各采集器 drain → network 正文收尾 → 质量重算 → PREVIEW_READY → silentExport 或打开 preview。
 */
export async function performStopSession(
  ctx: BackgroundContext,
  deps: {
    collectSessionTabIds: (session: RecordingSession) => number[];
    reconcileSessionQuality: (sessionId: string) => Promise<void>;
    openPendingPreview: (
      session: RecordingSession,
      autoExport?: boolean
    ) => Promise<RecordingSession>;
  },
  session: RecordingSession,
  commandId?: string,
  autoExport = false,
  discard = false,
  silentExport = false,
  traceStartMs?: number,
  traceContext?: ExportTraceContext,
  pausedDurationMs?: number,
  exportMode?: "ai" | "ticket",
  originTabId?: number
): Promise<RecordingSession | undefined> {
  const {
    db,
    streamHealthMonitor,
    recordingCoordinator,
    contentScripts,
    cdpCollector,
    interactionCapture,
    issueSceneCapture,
    navigationCapture,
  } = ctx;

  const tTraceStart = traceStartMs ?? performance.now();
  let initialT0: number | undefined;
  if (typeof traceStartMs === "number" && Number.isFinite(traceStartMs)) {
    if (traceStartMs > 1e11) {
      initialT0 = traceStartMs;
    } else {
      initialT0 = getPerformanceOrigin() + traceStartMs;
    }
  }
  const effectiveTraceContext =
    traceContext ?? createExportTraceContext(initialT0);
  const e2eMetrics: Array<{
    step: string;
    durationMs: number;
    size?: string;
    note?: string;
  }> = [];

  if (["EXPORTED", "FAILED"].includes(session.status)) return session;

  if (session.status === "PREVIEW_READY") {
    if (discard) {
      recordingCoordinator.beginStopping(session.id);
      try {
        const finalTabIds = deps.collectSessionTabIds(session);
        await Promise.all(
          finalTabIds.map((tid) =>
            contentScripts.remove(tid).catch(() => undefined)
          )
        );
        await db.deleteSession(session.id);
        await db.clearActive(session.id);
      } finally {
        recordingCoordinator.finishStopping(session.id);
      }
      return undefined;
    }
    if (!silentExport) return session;
    recordingCoordinator.beginStopping(session.id);
    try {
      return await performSilentExport(
        ctx,
        { collectSessionTabIds: deps.collectSessionTabIds },
        session,
        tTraceStart,
        e2eMetrics,
        effectiveTraceContext,
        exportMode,
        originTabId
      );
    } finally {
      recordingCoordinator.finishStopping(session.id);
    }
  }

  const stopping = await ctx.applySessionEvent(session.id, {
    type: "stop-requested",
    atEpochMs: Date.now(),
    commandId,
  });
  if (
    commandId &&
    stopping.commandIds?.stop &&
    stopping.commandIds.stop !== commandId
  )
    return stopping;
  recordingCoordinator.beginStopping(session.id);
  if (!discard && silentExport) {
    emitContentExportProgress(originTabId, {
      sessionId: session.id,
      phase: "finalizing",
      percent: 12,
      exportMode,
    });
  }
  const sessionTabIds = deps.collectSessionTabIds(stopping);
  navigationCapture.detach();
  for (const tid of sessionTabIds) {
    streamHealthMonitor.reset(tid);
  }
  const cleanupErrors: string[] = [];

  // 并发预热 Offscreen Document 并预加载静态报告资源模版，消除阶段 3 冷启动等待
  let offscreenPreheatPromise: Promise<void> | undefined;
  if (silentExport) {
    offscreenPreheatPromise = (async () => {
      try {
        await ensureOffscreenDocument();
        await chrome.runtime
          .sendMessage(
            message(
              "offscreen/preload-export",
              { sessionId: session.id },
              session.id,
              "offscreen"
            )
          )
          .catch(() => undefined);
      } catch {}
    })();
  }

  const tStage2Start = performance.now();
  let cdpFinalizeStats: CdpFinalizeStats = {
    totalRequests: 0,
    successCount: 0,
    failureCount: 0,
    totalBodyBytes: 0,
    avgDurationMs: 0,
    durationMs: 0,
    throughputMBps: 0,
  };
  let mediaStopDurationMs = 0;
  let queueDrainDurationMs = 0;
  let issueSceneFinalizeDurationMs = 0;
  let qualityReconcileDurationMs = 0;

  try {
    ctx.multiTabManager?.detach();

    const tMediaStart = performance.now();
    const mediaResponse = await chrome.runtime
      .sendMessage(
        message(
          "offscreen/stop-media",
          { sessionId: session.id },
          session.id,
          "offscreen"
        )
      )
      .catch((error) => ({ ok: false, error: String(error) }));
    mediaStopDurationMs = performance.now() - tMediaStart;

    if (mediaResponse?.ok === false)
      cleanupErrors.push(
        t("cleanupMediaStopFailed", [mediaResponse.error ?? t("unknownError")])
      );

    if (!discard) {
      const tDrainStart = performance.now();
      cleanupErrors.push(...(await interactionCapture.drain(1200, session.id)));
      cleanupErrors.push(...(await issueSceneCapture.drain()));
      cleanupErrors.push(...(await cdpCollector.drain()));
      await flushStorageBatchQueue().catch(() => {});
      queueDrainDurationMs = performance.now() - tDrainStart;

      const tCdpStart = performance.now();
      await cdpCollector
        .finalizeNetworkBodies(stopping)
        .then((stats) => {
          if (stats) cdpFinalizeStats = stats;
        })
        .catch((error) =>
          cleanupErrors.push(t("cleanupNetworkFinalizeFailed", [String(error)]))
        );
      if (cdpFinalizeStats.durationMs === 0) {
        cdpFinalizeStats.durationMs = performance.now() - tCdpStart;
      }

      const tIssueStart = performance.now();
      await issueSceneCapture
        .finalizeUnfinished(session.id)
        .catch((error) =>
          cleanupErrors.push(
            t("cleanupIssueSceneFinalizeFailed", [String(error)])
          )
        );
      issueSceneFinalizeDurationMs = performance.now() - tIssueStart;

      const tQualityStart = performance.now();
      await deps
        .reconcileSessionQuality(session.id)
        .catch((error) =>
          cleanupErrors.push(
            t("cleanupQualityReconcileFailed", [String(error)])
          )
        );
      qualityReconcileDurationMs = performance.now() - tQualityStart;
      if (silentExport) {
        emitContentExportProgress(originTabId, {
          sessionId: session.id,
          phase: "finalizing",
          percent: 28,
          exportMode,
        });
      }
    } else {
      await flushStorageBatchQueue().catch(() => {});
    }
  } finally {
    const finalTabIds = Array.from(
      new Set([...sessionTabIds, ...deps.collectSessionTabIds(stopping)])
    );
    await Promise.all(
      finalTabIds.map((tid) => cdpCollector.detach(tid).catch(() => undefined))
    );
    if (!silentExport) {
      await Promise.all(
        finalTabIds.map((tid) =>
          contentScripts.remove(tid).catch(() => undefined)
        )
      );
    } else if (typeof chrome !== "undefined" && chrome.tabs?.sendMessage) {
      // 静默导出期间：先向所有关联标签页广播 content/reset，立即卸载副标签页悬浮挂件；
      // 当前触发导出的标签页因 isSaving=true 会自动忽略该早期 reset，保持保存态直至导出完成平滑关闭。
      await Promise.all(
        finalTabIds.map((tid) =>
          chrome.tabs
            .sendMessage(tid, message("content/reset", {}))
            .catch(() => undefined)
        )
      );
    }
    for (const tid of finalTabIds) {
      streamHealthMonitor.reset(tid);
    }
  }
  const stage2DurationMs = performance.now() - tStage2Start;
  const stage2Metrics: Stage2Metrics = {
    mediaStopDurationMs,
    queueDrainDurationMs,
    cdpFinalizeStats,
    issueSceneFinalizeDurationMs,
    qualityReconcileDurationMs,
    totalDurationMs: stage2DurationMs,
  };
  effectiveTraceContext.stage2 = stage2Metrics;

  e2eMetrics.push({
    step: "2. 采集器 Drain 与 CDP 萃取",
    durationMs: stage2DurationMs,
    size: `${cdpFinalizeStats.totalRequests} 个请求`,
    note: `正文拉取成功 ${cdpFinalizeStats.successCount}/${cdpFinalizeStats.totalRequests}, 吞吐 ${cdpFinalizeStats.throughputMBps.toFixed(2)} MB/s`,
  });

  if (discard) {
    try {
      await db.deleteSession(session.id);
      await db.clearActive(session.id);
    } finally {
      recordingCoordinator.finishStopping(session.id);
    }
    return undefined;
  }

  const cleanupIssue = cleanupErrors.length
    ? ctx.issue(
        "SESSION_STOP_PARTIAL",
        sanitizeText(
          cleanupErrors.join(isEn() ? "; " : "；"),
          session.options.privacyMode
        ),
        "storage"
      )
    : undefined;
  try {
    const next = await db.updateSession(session.id, (current) => ({
      ...reduceSession(current, {
        type: "stop-completed",
        issue: cleanupIssue,
        pausedDurationMs,
      }),
      previewPending: !silentExport,
    }));
    if (!next) throw new Error(`未找到会话 (SESSION_NOT_FOUND:${session.id})`);
    if (silentExport) {
      if (offscreenPreheatPromise) {
        await offscreenPreheatPromise.catch(() => undefined);
      }
      return await performSilentExport(
        ctx,
        { collectSessionTabIds: deps.collectSessionTabIds },
        next,
        tTraceStart,
        e2eMetrics,
        effectiveTraceContext,
        exportMode,
        originTabId
      );
    }

    const sessionDuration =
      next.timeline?.durationMs ??
      (next.timeline?.stoppedAtEpochMs && next.timeline?.startedAtEpochMs
        ? Math.max(
            0,
            next.timeline.stoppedAtEpochMs - next.timeline.startedAtEpochMs
          )
        : 0);

    void recordTaskProfile({
      id: next.id,
      taskType: "recording",
      status: "success",
      durationMs: sessionDuration,
      context: {
        sourceType: next.captureSource === "tab" ? "tab" : "desktop",
        captureSource: next.captureSource ?? "tab",
        tabCount: next.targets?.length ?? 1,
        targetUrl: next.target?.initialUrl,
        targetTitle: next.target?.initialTitle,
        targetUrls: next.targets?.map((entry) => entry.url),
      },
      breakdown: {
        stage1_ipcDispatchMs: effectiveTraceContext?.stage1?.totalDurationMs,
        stage2_cdpDrainMs: effectiveTraceContext?.stage2?.totalDurationMs,
      },
      metricsSummary: {
        eventsCount: next.quality?.interactionCount,
        requestsCount: next.quality?.networkEntryCount,
        consoleCount: next.quality?.consoleEntryCount,
      },
      qualitySummary: next.quality,
      exportTrace: effectiveTraceContext,
      memorySnapshot: captureMemorySnapshot(),
    }).catch(() => undefined);

    return await deps.openPendingPreview(next, autoExport);
  } finally {
    recordingCoordinator.finishStopping(session.id);
  }
}
