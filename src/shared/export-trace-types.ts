/** 阶段 1：触发与 IPC 分发指标 */
export type Stage1Metrics = {
  clickEpochMs: number;
  clickResponseDurationMs?: number;
  uiFreezeDurationMs: number;
  sendEpochMs: number;
  bgReceivedEpochMs?: number;
  ipcDispatchDurationMs?: number;
  totalDurationMs: number;
};

/** CDP 响应正文萃取算法级统计指标 */
export type CdpFinalizeStats = {
  totalRequests: number;
  successCount: number;
  failureCount: number;
  totalBodyBytes: number;
  avgDurationMs: number;
  durationMs: number;
  throughputMBps: number;
};

/** 阶段 2：采集器 Drain 与 CDP 萃取指标 */
export type Stage2Metrics = {
  mediaStopDurationMs: number;
  queueDrainDurationMs: number;
  cdpFinalizeStats: CdpFinalizeStats;
  issueSceneFinalizeDurationMs: number;
  qualityReconcileDurationMs: number;
  totalDurationMs: number;
};

/** 阶段 3：证据读取与结构化组装指标 */
export type Stage3Metrics = {
  dbQueryDurationMs: number;
  idbReadDurationMs?: number;
  sourceMapDurationMs?: number;
  templateLoadDurationMs: number;
  assembleDurationMs: number;
  promptRenderDurationMs: number;
  promptCharCount: number;
  totalDurationMs: number;
};

/** 阶段 4：流式 ZIP 封包与哈希管线指标 */
export type Stage4Metrics = {
  hashDurationMs: number;
  hashThroughputMBps: number;
  staticFilesBytes: number;
  staticFilesCount: number;
  deflateAndPassDurationMs: number;
  mediaPackDurationMs: number;
  mediaBytes: number;
  mediaChunksCount: number;
  manifestDurationMs: number;
  manifestBytes: number;
  finalizeDurationMs: number;
  totalDurationMs: number;
  totalRawInputBytes: number;
  totalCompressedBytes: number;
  compressionRatio: number; // e.g. 0.42 (42%)
  overallThroughputMBps: number;
};

/** 阶段 5：浏览器内核下载与 OS 落盘指标 */
export type Stage5Metrics = {
  downloadCallDurationMs: number;
  pollWaitDurationMs: number;
  pollCount: number;
  avgPollIntervalMs: number;
  pathResolveDurationMs: number;
  resolvedFilename?: string;
  totalDurationMs: number;
};

/** 阶段 6：终端反馈指标 */
export type Stage6Metrics = {
  clipboardWriteDurationMs: number;
  toastDurationMs?: number;
  teardownDurationMs?: number;
  toastAndTeardownDurationMs: number;
  totalDurationMs: number;
};

/** 时间账本阶段条目 */
export type StageLedgerItem = {
  stageNumber: number;
  name: string;
  durationMs: number;
  percentage: number;
  metricsSummary: string;
  note: string;
};

/** 时间账本：闭环呈现各阶段耗时与未记账损耗 */
export type ExportTimeLedger = {
  t0EpochMs: number;
  tnEpochMs: number;
  totalWallClockMs: number;
  accountedSumMs: number;
  unaccountedOverheadMs: number;
  overheadPercentage: number;
  stageItems: StageLedgerItem[];
};

/** 核心算法与 I/O 效率看板指标 */
export type AlgorithmEfficiencyMetric = {
  dimension: string;
  value: string;
  details: string;
};

/** 瀑布流子任务条目 */
export type SubStepWaterfallItem = {
  step: string;
  stageName: string;
  durationMs: number;
  sizeOrVolume: string;
  statusOrNote: string;
};

/** 导出流水线完整监控大盘 */
export type ExportPipelineDashboard = {
  title: string;
  traceId: string;
  totalWallClockMs: number;
  ledger: ExportTimeLedger;
  efficiencyMetrics: AlgorithmEfficiencyMetric[];
  waterfall: SubStepWaterfallItem[];
  extraContext?: Record<string, unknown>;
};

/** 全链路 Trace 上下文数据载体 */
export type ExportTraceContext = {
  traceId: string;
  t0EpochMs: number;
  stage1?: Stage1Metrics;
  stage2?: Stage2Metrics;
  stage3?: Stage3Metrics;
  stage4?: Stage4Metrics;
  stage5?: Stage5Metrics;
  stage6?: Stage6Metrics;
  dashboard?: ExportPipelineDashboard;
};
