/**
 * 导出全链路性能监控与时间账本模型（6 阶段闭环 + 结构化效率指标）。
 */
import type {
  AlgorithmEfficiencyMetric,
  CdpFinalizeStats,
  ExportPipelineDashboard,
  ExportTimeLedger,
  ExportTraceContext,
  Stage1Metrics,
  Stage2Metrics,
  Stage3Metrics,
  Stage4Metrics,
  Stage5Metrics,
  Stage6Metrics,
  StageLedgerItem,
  SubStepWaterfallItem,
} from "../shared/export-trace-types.ts";

export type {
  AlgorithmEfficiencyMetric,
  CdpFinalizeStats,
  ExportPipelineDashboard,
  ExportTimeLedger,
  ExportTraceContext,
  Stage1Metrics,
  Stage2Metrics,
  Stage3Metrics,
  Stage4Metrics,
  Stage5Metrics,
  Stage6Metrics,
  StageLedgerItem,
  SubStepWaterfallItem,
};

const MB = 1024 * 1024;
const fmt = (n: unknown, digits = 2) => safeNum(n).toFixed(digits);
const fmtDur = (n: unknown, digits = 2) => safeDuration(n).toFixed(digits);
const fmtMB = (bytes: unknown) => `${(safeNum(bytes) / MB).toFixed(2)} MB`;

export function getPerformanceOrigin(): number {
  if (typeof performance !== "undefined") {
    if (Number.isFinite(performance.timeOrigin)) return performance.timeOrigin;
    if (typeof performance.now === "function")
      return Date.now() - performance.now();
  }
  return Date.now();
}

export function getEpochTimestampMs(): number {
  if (
    typeof performance !== "undefined" &&
    Number.isFinite(performance.timeOrigin) &&
    typeof performance.now === "function"
  ) {
    return performance.timeOrigin + performance.now();
  }
  return Date.now();
}

export function safeNum(val: unknown, fallback = 0): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

export function safeDuration(val: unknown): number {
  return Math.max(0, safeNum(val, 0));
}

function genTraceId(traceId?: string): string {
  return (
    traceId ||
    (typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `trace-${Date.now()}`)
  );
}

export function createExportTraceContext(
  t0EpochMs?: number,
  traceId?: string
): ExportTraceContext {
  const t0 =
    typeof t0EpochMs === "number" && Number.isFinite(t0EpochMs) && t0EpochMs > 0
      ? t0EpochMs
      : getEpochTimestampMs();
  return { traceId: genTraceId(traceId), t0EpochMs: t0 };
}

export function buildExportTimeLedger(
  t0EpochMs: number,
  tnEpochMs: number,
  stages?: {
    stage1?: Partial<Stage1Metrics>;
    stage2?: Partial<Stage2Metrics>;
    stage3?: Partial<Stage3Metrics>;
    stage4?: Partial<Stage4Metrics>;
    stage5?: Partial<Stage5Metrics>;
    stage6?: Partial<Stage6Metrics>;
  }
): ExportTimeLedger {
  const s = stages ?? {};
  const d = [
    safeDuration(s.stage1?.totalDurationMs),
    safeDuration(s.stage2?.totalDurationMs),
    safeDuration(s.stage3?.totalDurationMs),
    safeDuration(s.stage4?.totalDurationMs),
    safeDuration(s.stage5?.totalDurationMs),
    safeDuration(s.stage6?.totalDurationMs),
  ];
  const accountedSumMs = d[0] + d[1] + d[2] + d[3] + d[4] + d[5];

  let validT0 = safeNum(t0EpochMs, 0);
  let validTn = safeNum(tnEpochMs, 0) || getEpochTimestampMs();
  if (validT0 <= 0) {
    validT0 = validTn - accountedSumMs;
  } else {
    const origin =
      validT0 < 1e11 || validTn < 1e11 ? getPerformanceOrigin() : 0;
    if (validT0 < 1e11) validT0 += origin;
    if (validTn < 1e11) validTn += origin;
  }

  const rawTotal = validTn - validT0;
  const totalWallClockMs = Math.max(
    Number.isFinite(rawTotal) ? rawTotal : 0,
    accountedSumMs,
    0
  );
  const unaccountedOverheadMs = Math.max(0, totalWallClockMs - accountedSumMs);
  const pct = (ms: number) =>
    totalWallClockMs > 0 ? (ms / totalWallClockMs) * 100 : 0;

  const stageSpecs: Array<[number, string, number, string, string]> = [
    [
      1,
      "1. 触发与 IPC 分发",
      d[0],
      `UI: ${fmtDur(s.stage1?.uiFreezeDurationMs)}ms, IPC: ${fmtDur(s.stage1?.ipcDispatchDurationMs)}ms`,
      "点击响应、状态锁定与消息分发",
    ],
    [
      2,
      "2. 采集器 Drain 与 CDP 萃取",
      d[1],
      `CDP: ${safeNum(s.stage2?.cdpFinalizeStats?.totalRequests)} req (${fmt(s.stage2?.cdpFinalizeStats?.throughputMBps)} MB/s)`,
      "媒体停录、队列排空与正文萃取",
    ],
    [
      3,
      "3. 证据读取与结构化组装",
      d[2],
      `DB: ${fmtDur(s.stage3?.dbQueryDurationMs)}ms, Prompt: ${safeNum(s.stage3?.promptCharCount)} chars`,
      "IDB 读取、模板加载与包组装",
    ],
    [
      4,
      "4. 流式 ZIP 封包与哈希管线",
      d[3],
      `吞吐: ${fmt(s.stage4?.overallThroughputMBps)} MB/s, 压缩比: ${(safeNum(s.stage4?.compressionRatio, 1) * 100).toFixed(1)}%`,
      "SHA-256、Deflate 与视频流封包",
    ],
    [
      5,
      "5. 浏览器内核下载与 OS 落盘",
      d[4],
      `轮询: ${safeNum(s.stage5?.pollCount)} 次, 路径解析: ${fmtDur(s.stage5?.pathResolveDurationMs)}ms`,
      "chrome.downloads 触发与落盘探测",
    ],
    [
      6,
      "6. 终端反馈",
      d[5],
      `剪贴板: ${fmtDur(s.stage6?.clipboardWriteDurationMs)}ms, 卸载: ${fmtDur(s.stage6?.toastAndTeardownDurationMs)}ms`,
      "剪贴板写入与挂件卸载",
    ],
  ];

  const stageItems: StageLedgerItem[] = stageSpecs.map(
    ([stageNumber, name, durationMs, metricsSummary, note]) => ({
      stageNumber,
      name,
      durationMs,
      percentage: pct(durationMs),
      metricsSummary,
      note,
    })
  );

  return {
    t0EpochMs: validT0,
    tnEpochMs: validTn,
    totalWallClockMs,
    accountedSumMs,
    unaccountedOverheadMs,
    overheadPercentage: pct(unaccountedOverheadMs),
    stageItems,
  };
}

export function buildExportPipelineDashboard(
  traceContext?: ExportTraceContext,
  tnEpochMs?: number,
  extraContext?: Record<string, unknown>
): ExportPipelineDashboard {
  const ctx: ExportTraceContext = traceContext ?? createExportTraceContext();
  ctx.traceId = genTraceId(ctx.traceId);
  if (!Number.isFinite(ctx.t0EpochMs) || ctx.t0EpochMs <= 0)
    ctx.t0EpochMs = getEpochTimestampMs();
  const tn =
    typeof tnEpochMs === "number" && Number.isFinite(tnEpochMs) && tnEpochMs > 0
      ? tnEpochMs
      : getEpochTimestampMs();
  const ledger = buildExportTimeLedger(ctx.t0EpochMs, tn, ctx);
  const {
    stage1: s1,
    stage2: s2,
    stage3: s3,
    stage4: s4,
    stage5: s5,
    stage6: s6,
  } = ctx;
  const cdp = s2?.cdpFinalizeStats;

  const efficiencyMetrics: AlgorithmEfficiencyMetric[] = [
    {
      dimension: "ZIP 整体封包吞吐速率",
      value:
        s4?.overallThroughputMBps !== undefined
          ? `${fmt(s4.overallThroughputMBps)} MB/s`
          : "-",
      details: s4
        ? `输入 ${fmtMB(s4.totalRawInputBytes)}, 耗时 ${fmtDur(s4.totalDurationMs)}ms`
        : "-",
    },
    {
      dimension: "ZIP 体积压缩比",
      value:
        s4?.compressionRatio !== undefined
          ? `${(safeNum(s4.compressionRatio) * 100).toFixed(1)}%`
          : "-",
      details: s4
        ? `${fmtMB(s4.totalRawInputBytes)} -> ${fmtMB(s4.totalCompressedBytes)}`
        : "-",
    },
    {
      dimension: "静态文件 SHA-256 并行计算",
      value:
        s4?.hashThroughputMBps !== undefined
          ? `${fmt(s4.hashThroughputMBps)} MB/s`
          : "-",
      details: s4
        ? `${safeNum(s4.staticFilesCount)} 文件, ${fmtMB(s4.staticFilesBytes)}, ${fmtDur(s4.hashDurationMs)}ms`
        : "-",
    },
    {
      dimension: "视频流式增量封包",
      value:
        s4?.mediaChunksCount !== undefined
          ? `${safeNum(s4.mediaChunksCount)} 分片`
          : "-",
      details: s4
        ? `${fmtMB(s4.mediaBytes)}, ${fmtDur(s4.mediaPackDurationMs)}ms`
        : "-",
    },
    {
      dimension: "CDP 网络正文拉取吞吐与效率",
      value:
        cdp?.throughputMBps !== undefined
          ? `${fmt(cdp.throughputMBps)} MB/s`
          : "-",
      details: cdp
        ? `${safeNum(cdp.totalRequests)} req, ${(safeNum(cdp.totalBodyBytes) / 1024).toFixed(1)} KB, avg ${fmtDur(cdp.avgDurationMs)}ms`
        : "-",
    },
    {
      dimension: "CDP 正文拉取成功率",
      value: cdp
        ? cdp.totalRequests > 0
          ? `${((safeNum(cdp.successCount) / cdp.totalRequests) * 100).toFixed(1)}%`
          : "100.0%"
        : "-",
      details: cdp
        ? `ok ${safeNum(cdp.successCount)} / fail ${safeNum(cdp.failureCount)}`
        : "-",
    },
    {
      dimension: "OS 文件落盘轮询等待开销",
      value:
        s5?.pollWaitDurationMs !== undefined
          ? `${fmtDur(s5.pollWaitDurationMs)} ms`
          : "-",
      details: s5
        ? `${safeNum(s5.pollCount)} 次, avg ${fmt(s5.avgPollIntervalMs, 1)}ms`
        : "-",
    },
    {
      dimension: "AI Prompt 提示词渲染效率",
      value:
        s3?.promptRenderDurationMs !== undefined
          ? `${fmtDur(s3.promptRenderDurationMs)} ms`
          : "-",
      details: s3 ? `${safeNum(s3.promptCharCount)} chars` : "-",
    },
  ];

  const waterfall: SubStepWaterfallItem[] = [];
  const add = (
    stageName: string,
    step: string,
    durationMs: unknown,
    sizeOrVolume = "-",
    statusOrNote = "-"
  ) => {
    waterfall.push({
      stageName,
      step,
      durationMs: safeDuration(durationMs),
      sizeOrVolume,
      statusOrNote,
    });
  };
  if (s1) {
    if (s1.clickResponseDurationMs !== undefined)
      add("Stage1", "1.1 Click", s1.clickResponseDurationMs);
    add("Stage1", "1.2 UIFreeze", s1.uiFreezeDurationMs);
    add("Stage1", "1.3 IPCDispatch", s1.ipcDispatchDurationMs);
  }
  if (s2) {
    add("Stage2", "2.1 MediaStop", s2.mediaStopDurationMs);
    add("Stage2", "2.2 QueueDrain", s2.queueDrainDurationMs);
    add(
      "Stage2",
      "2.3 CdpFinalize",
      cdp?.durationMs,
      `${(safeNum(cdp?.totalBodyBytes) / 1024).toFixed(1)} KB`,
      `${safeNum(cdp?.totalRequests)} req`
    );
    if (s2.issueSceneFinalizeDurationMs)
      add("Stage2", "2.4 IssueScene", s2.issueSceneFinalizeDurationMs);
    add("Stage2", "2.5 QualityReconcile", s2.qualityReconcileDurationMs);
  }
  if (s3) {
    add("Stage3", "3.1 IDBRead", s3.idbReadDurationMs ?? s3.dbQueryDurationMs);
    if (s3.sourceMapDurationMs !== undefined)
      add("Stage3", "3.1b SourceMap", s3.sourceMapDurationMs);
    add("Stage3", "3.2 TemplateLoad", s3.templateLoadDurationMs);
    add("Stage3", "3.3 Assemble", s3.assembleDurationMs);
    add(
      "Stage3",
      "3.4 PromptRender",
      s3.promptRenderDurationMs,
      `${safeNum(s3.promptCharCount)} chars`
    );
  }
  if (s4) {
    add(
      "Stage4",
      "4.1 StaticHash",
      s4.hashDurationMs,
      fmtMB(s4.staticFilesBytes),
      `${safeNum(s4.staticFilesCount)} files`
    );
    add("Stage4", "4.2 DeflateAndPass", s4.deflateAndPassDurationMs);
    add(
      "Stage4",
      "4.3 MediaPack",
      s4.mediaPackDurationMs,
      fmtMB(s4.mediaBytes),
      `${safeNum(s4.mediaChunksCount)} chunks`
    );
    add(
      "Stage4",
      "4.4 Manifest",
      s4.manifestDurationMs,
      `${safeNum(s4.manifestBytes)} B`
    );
    add(
      "Stage4",
      "4.5 Finalize",
      s4.finalizeDurationMs,
      fmtMB(s4.totalCompressedBytes)
    );
  }
  if (s5) {
    add("Stage5", "5.1 DownloadCall", s5.downloadCallDurationMs);
    add(
      "Stage5",
      "5.2 PollWait",
      s5.pollWaitDurationMs,
      `${safeNum(s5.pollCount)} polls`,
      `avg ${fmt(s5.avgPollIntervalMs, 1)}ms`
    );
    add(
      "Stage5",
      "5.3 PathResolve",
      s5.pathResolveDurationMs,
      "-",
      s5.resolvedFilename ?? "-"
    );
  }
  if (s6) {
    add("Stage6", "6.1 Clipboard", s6.clipboardWriteDurationMs);
    add(
      "Stage6",
      "6.2 ToastAndTeardown",
      s6.toastAndTeardownDurationMs,
      "-",
      s6.toastDurationMs !== undefined
        ? `toast ${fmtDur(s6.toastDurationMs)}ms / teardown ${fmtDur(s6.teardownDurationMs)}ms`
        : "-"
    );
  }
  if (ledger.unaccountedOverheadMs > 0)
    add("Overhead", "7.0 UnaccountedOverhead", ledger.unaccountedOverheadMs);

  const dashboard: ExportPipelineDashboard = {
    title: "导出全流程性能大盘",
    traceId: ctx.traceId,
    totalWallClockMs: ledger.totalWallClockMs,
    ledger,
    efficiencyMetrics,
    waterfall,
    extraContext,
  };
  ctx.dashboard = dashboard;
  return dashboard;
}
