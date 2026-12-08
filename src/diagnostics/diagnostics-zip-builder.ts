/**
 * 轻量分层诊断包（ZIP）构建器与 AI 引导指令生成器。
 * 复用 fflate 与 export-filename，零冗余拷贝。
 */
import { strToU8, zipSync } from "fflate";
import { formatLocalTimestamp } from "../shared/export-filename.ts";
import {
  captureMemorySnapshot,
  computeEffectivePipelineMs,
  getRuntimeContext,
  type DiagnosticsData,
} from "./diagnostics-store";
import type { SessionOverview, StorageOverview } from "../shared/protocol";

export interface DiagnosticsZipBuildResult {
  filename: string;
  bytes: Uint8Array;
  blob: Blob;
  summaryMarkdown: string;
}

const safeFileId = (id: string) => id.replace(/[^a-zA-Z0-9._-]/g, "_");
const fmtIso = (ms: number) => {
  try {
    return new Date(ms).toISOString();
  } catch {
    return String(ms);
  }
};
const toMB = (bytes: number) => (bytes / (1024 * 1024)).toFixed(2);

export function buildDiagnosticsSummaryMarkdown(
  data: DiagnosticsData,
  storage?: StorageOverview
): string {
  const env = getRuntimeContext();
  const mem = captureMemorySnapshot();
  const m = data.metrics;
  const exp = m.exportLatencyStats;
  const shot = m.screenshotLatencyStats;

  const slowest = [...data.recentProfiles]
    .map((p) => ({ p, ms: computeEffectivePipelineMs(p) ?? p.durationMs }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 10);

  const abnormal = [...data.recentProfiles]
    .filter(
      (p) =>
        p.status === "error" ||
        (p.qualitySummary && p.qualitySummary.overall !== "complete") ||
        Boolean(p.qualitySummary?.issues?.length)
    )
    .reverse()
    .slice(0, 20);

  return [
    "# Bug Lens Diagnostics Summary",
    "",
    `- Generated: \`${new Date().toISOString()}\` | Version: \`v${env.extensionVersion}\` | Platform: \`${env.platform}\``,
    ...(mem
      ? [
          `- JS Heap: \`${toMB(mem.usedJSHeapBytes)} MB\` / \`${toMB(mem.jsHeapLimitBytes)} MB\``,
        ]
      : []),
    ...(storage
      ? [
          `- IndexedDB: \`${toMB(storage.usedBytes)} MB\` / \`${toMB(storage.quotaBytes)} MB\` (${storage.sessionCount} sessions)`,
        ]
      : []),
    "",
    "## 1. Metrics & Percentiles",
    `- Recordings: \`${m.totalRecordings}\` (${(m.totalRecordingDurationMs / 1000).toFixed(1)}s) | Screenshots: \`${m.totalScreenshots}\` | Prompt Copies: \`${m.totalPromptCopies}\` | Failed: \`${m.failedTasksCount}\``,
    `- Export Latency: Avg \`${exp?.avgMs ?? m.avgExportDurationMs}ms\` / P50 \`${exp?.p50Ms ?? 0}ms\` / P95 \`${exp?.p95Ms ?? 0}ms\` / Max \`${exp?.maxMs ?? 0}ms\` (n=${exp?.count ?? 0})`,
    `- Screenshot Latency: Avg \`${shot?.avgMs ?? 0}ms\` / P50 \`${shot?.p50Ms ?? 0}ms\` / P95 \`${shot?.p95Ms ?? 0}ms\` / Max \`${shot?.maxMs ?? 0}ms\` (n=${shot?.count ?? 0})`,
    `- Flight Logs: \`${data.flightRecorderLogs.length}\` (total errors: \`${m.totalInternalErrors ?? data.flightRecorderLogs.length}\`)`,
    "",
    "## 2. Slowest Tasks (Top 10)",
    ...(slowest.length === 0
      ? ["暂无任务记录。"]
      : [
          "| # | ID | Type | Status | Wall | RecDur | Bottleneck | URL | File |",
          "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
          ...slowest.map(
            ({ p, ms }, i) =>
              `| #${i + 1} | \`${p.id}\` | ${p.taskType} | ${p.status} | **${Math.round(ms)}ms** | ${p.durationMs}ms | ${p.bottleneckStage ?? "-"} | \`${p.context.targetUrl ?? "-"}\` | \`profiles/tasks/${safeFileId(p.id)}.json\` |`
          ),
        ]),
    "",
    "## 3. Failed & Degraded Tasks",
    ...(abnormal.length === 0
      ? ["无失败或降级任务。"]
      : abnormal.flatMap((p) => [
          `- \`${p.id}\` (${p.taskType} | ${fmtIso(p.timestamp)} | ${p.status}) URL: \`${p.context.targetUrl ?? "-"}\``,
          ...(p.error
            ? [`  - Error: \`[${p.error.code}] ${p.error.message}\``]
            : []),
          ...(p.qualitySummary?.issues ?? []).map(
            (iss) => `  - Issue: \`[${iss.source}:${iss.code}]\` ${iss.message}`
          ),
        ])),
    "",
    "## 4. Recent Flight Recorder Logs (Top 20)",
    ...(data.flightRecorderLogs.length === 0
      ? ["暂无内部告警日志。"]
      : [...data.flightRecorderLogs]
          .reverse()
          .slice(0, 20)
          .map(
            (l) =>
              `- [\`${fmtIso(l.timestamp)}\`] \`[${l.process}:${l.level.toUpperCase()}]\` ${l.code ? `(${l.code}) ` : ""}${l.message}`
          )),
  ].join("\n");
}

export function buildDiagnosticsZipArchive(
  data: DiagnosticsData,
  storageOverview?: StorageOverview,
  sessionOverviews?: SessionOverview[]
): DiagnosticsZipBuildResult {
  const now = new Date();
  const filename = `bug-lens-diagnostics-${formatLocalTimestamp(now, "second")}.zip`;
  const summaryMarkdown = buildDiagnosticsSummaryMarkdown(
    data,
    storageOverview
  );

  const recentIndex = [...data.recentProfiles].reverse().map((p) => ({
    id: p.id,
    file: `profiles/tasks/${safeFileId(p.id)}.json`,
    timestamp: p.timestamp,
    isoTime: fmtIso(p.timestamp),
    taskType: p.taskType,
    status: p.status,
    durationMs: p.durationMs,
    pipelineWallClockMs: p.pipelineWallClockMs,
    bottleneckStage: p.bottleneckStage,
    targetUrl: p.context.targetUrl,
    sourceType: p.context.sourceType,
    tabCount: p.context.tabCount,
    tabSwitchCount: p.context.tabSwitchCount,
    breakdown: p.breakdown,
    metricsSummary: p.metricsSummary,
    qualityOverall: p.qualitySummary?.overall,
    issuesCount: p.qualitySummary?.issues?.length ?? 0,
    error: p.error
      ? { code: p.error.code, message: p.error.message }
      : undefined,
  }));

  const entries: Record<string, Uint8Array> = {
    "SUMMARY.md": strToU8(summaryMarkdown),
    "metrics/macro-summary.json": strToU8(
      JSON.stringify(
        {
          reportType: "Bug Lens Diagnostics Archive",
          generatedAt: now.toISOString(),
          environment: getRuntimeContext(),
          memorySnapshot: captureMemorySnapshot(),
          storageOverview,
          metrics: data.metrics,
        },
        null,
        2
      )
    ),
    "profiles/recent-index.json": strToU8(JSON.stringify(recentIndex, null, 2)),
    "logs/internal-flight-recorder.json": strToU8(
      JSON.stringify([...data.flightRecorderLogs].reverse(), null, 2)
    ),
  };
  if (sessionOverviews?.length)
    entries["metrics/idb-sessions-overview.json"] = strToU8(
      JSON.stringify(sessionOverviews, null, 2)
    );
  for (const p of data.recentProfiles)
    entries[`profiles/tasks/${safeFileId(p.id)}.json`] = strToU8(
      JSON.stringify(p, null, 2)
    );

  const bytes = zipSync(entries, { level: 6 });
  const blob = new Blob([bytes as unknown as BlobPart], {
    type: "application/zip",
  });
  return { filename, bytes, blob, summaryMarkdown };
}

export async function downloadDiagnosticsZipAndResolvePath(
  zipResult: DiagnosticsZipBuildResult
): Promise<{ downloadId?: number; absolutePath?: string }> {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function")
    return {};
  const blobUrl = URL.createObjectURL(zipResult.blob);
  try {
    if (typeof chrome !== "undefined" && chrome.downloads?.download) {
      const downloadId = await new Promise<number | undefined>((resolve) => {
        try {
          chrome.downloads.download(
            { url: blobUrl, filename: zipResult.filename, saveAs: false },
            (id) => resolve(chrome.runtime?.lastError ? undefined : id)
          );
        } catch {
          resolve(undefined);
        }
      });
      if (downloadId !== undefined && chrome.downloads?.search) {
        for (let i = 0; i < 12; i++) {
          const [item] = await new Promise<chrome.downloads.DownloadItem[]>(
            (r) =>
              chrome.downloads.search({ id: downloadId }, (res) => r(res || []))
          );
          if (item?.filename && (item.state === "complete" || i >= 4))
            return { downloadId, absolutePath: item.filename };
          await new Promise((r) => setTimeout(r, 80));
        }
        return { downloadId };
      }
    }
    if (typeof document !== "undefined") {
      const a = Object.assign(document.createElement("a"), {
        href: blobUrl,
        download: zipResult.filename,
      });
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
    return {};
  } finally {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        /* ignore */
      }
    }, 10_000);
  }
}

export function buildDiagnosticsAiPrompt(
  data: DiagnosticsData,
  filename: string,
  absolutePath?: string
): string {
  const resolvedPath = absolutePath || `~/Downloads/${filename}`;
  const workspaceDir = "/tmp/bug-lens-diagnostics";
  const m = data.metrics;
  const exp = m.exportLatencyStats;
  const shot = m.screenshotLatencyStats;
  const latest = data.recentProfiles[data.recentProfiles.length - 1];
  return [
    "# Bug Lens 性能与运行故障诊断请求",
    "",
    `- **诊断包路径**: \`${resolvedPath}\``,
    `- **解压命令**: \`rm -rf "${workspaceDir}" && mkdir -p "${workspaceDir}" && unzip -q -o "${resolvedPath}" -d "${workspaceDir}"\``,
    `- **宏观统计**: 录制 ${m.totalRecordings} 次 (${(m.totalRecordingDurationMs / 1000).toFixed(1)}s) | 截图 ${m.totalScreenshots} 次 | Prompt 复制 ${m.totalPromptCopies} 次 | 失败 ${m.failedTasksCount} 次 | 日志 ${data.flightRecorderLogs.length} 条`,
    `- **耗时分位数**: 导出 Avg ${exp?.avgMs ?? m.avgExportDurationMs}ms / P95 ${exp?.p95Ms ?? 0}ms / Max ${exp?.maxMs ?? 0}ms | 截图 Avg ${shot?.avgMs ?? 0}ms / P95 ${shot?.p95Ms ?? 0}ms`,
    ...(latest
      ? [
          `- **最近任务**: \`${latest.id}\` (${latest.taskType}, ${latest.status}, ${Math.round(computeEffectivePipelineMs(latest) ?? latest.durationMs)}ms, 瓶颈: ${latest.bottleneckStage ?? "-"})`,
        ]
      : []),
    "",
    "## 读取顺序",
    `1. \`${workspaceDir}/SUMMARY.md\`（全局指标、Top 10 最慢任务与异常清单）`,
    `2. \`${workspaceDir}/profiles/recent-index.json\`（最近 ${data.recentProfiles.length} 条任务索引）`,
    `3. \`${workspaceDir}/profiles/tasks/<taskId>.json\`（按需查看单任务阶段拆解与质量摘要）`,
    `4. \`${workspaceDir}/logs/internal-flight-recorder.json\`（跨进程告警与异常堆栈）`,
  ].join("\n");
}
