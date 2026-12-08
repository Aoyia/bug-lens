import { useState, useEffect, useCallback } from "preact/hooks";
import {
  MAX_FLIGHT_RECORDER_LOGS,
  MAX_RECENT_PROFILES,
  getDiagnosticsData,
  clearDiagnosticsData,
  captureMemorySnapshot,
  enrichDiagnosticsWithSessionOverviews,
  type DiagnosticsData,
  type TaskProfile,
} from "../diagnostics/diagnostics-store";
import {
  buildDiagnosticsZipArchive,
  downloadDiagnosticsZipAndResolvePath,
  buildDiagnosticsAiPrompt,
} from "../diagnostics/diagnostics-zip-builder";
import { isEn, t } from "../shared/i18n";
import { copyTextToClipboard } from "../shared/clipboard";
import { formatBytes } from "../domain/byte-format";
import {
  message,
  type SessionOverview,
  type StorageOverview,
} from "../shared/protocol";

const DIAG_CSS = `
.diagnostics-panel{display:flex;flex-direction:column;gap:16px}
.diag-toolbar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;padding:14px 20px}
.diag-col{display:flex;flex-direction:column;gap:4px}
.diag-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.diag-between{display:flex;justify-content:space-between;align-items:center;gap:8px}
.diag-title{font-size:13.5px;font-weight:600;color:var(--ink-main)}
.diag-sub{font-size:11.5px;color:var(--ink-muted)}
.diag-meta{display:flex;gap:14px;font-size:11px;color:var(--ink-sub);margin-top:2px}
.diag-status{font-size:12px;color:var(--primary);font-weight:500}
.diag-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:12px}
.diag-kpi{padding:14px 16px}
.diag-kpi-val{font-size:19px;font-weight:700;color:var(--ink-main)}
.diag-kpi-val.is-ok{color:var(--success)}
.diag-kpi-val.is-err{color:var(--danger)}
.diag-kpi-note{font-size:10.5px;color:var(--ink-muted);margin-top:2px;font-weight:400}
.diag-card-pad{padding:14px 20px}
.diag-clickable{cursor:pointer;user-select:none}
.diag-link{font-size:12px;color:var(--primary)}
.diag-logs{margin-top:12px;max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:6px}
.diag-log{font-size:11.5px;font-family:monospace;padding:6px 10px;border-radius:4px;background:rgba(217,48,37,.08);color:var(--danger)}
.diag-log.is-warn{background:rgba(250,140,22,.08);color:#d46b08}
.diag-pre{margin:4px 0 0;font-size:10.5px;white-space:pre-wrap;color:var(--ink-sub)}
.diag-empty{padding:36px 0;text-align:center;color:var(--ink-muted);font-size:12.5px}
.diag-list{display:flex;flex-direction:column;gap:8px;margin-top:12px}
.diag-item{border:1px solid var(--border-subtle);border-radius:var(--radius-sm);background:var(--bg-search);padding:10px 14px;display:flex;flex-direction:column;gap:8px}
.diag-badge{font-size:10.5px;padding:2px 6px;border-radius:4px;font-weight:600;background:var(--success-light);color:var(--success)}
.diag-badge.is-err{background:rgba(217,48,37,.12);color:var(--danger)}
.diag-badge.is-warn{background:rgba(250,140,22,.14);color:#d46b08}
.diag-chip{font-size:11px;padding:1px 6px;border-radius:3px;background:rgba(0,0,0,.06);color:var(--ink-sub)}
.diag-chip.is-primary{background:rgba(26,115,232,.1);color:var(--primary)}
.diag-chip.is-purple{background:rgba(114,46,209,.08);color:#722ed1;font-weight:500}
.diag-url{font-size:11px;color:var(--ink-sub);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diag-mono{font-size:12.5px;font-weight:600;font-family:monospace;color:var(--ink-main)}
.diag-chevron{color:var(--ink-muted);transition:transform .15s ease}
.diag-chevron.is-open{transform:rotate(90deg)}
.diag-detail{padding-top:10px;margin-top:4px;border-top:1px dashed var(--border-color);display:flex;flex-direction:column;gap:8px;font-size:11.5px;color:var(--ink-sub)}
.diag-breakdown{display:flex;flex-wrap:wrap;gap:12px;background:rgba(255,255,255,.6);padding:8px 10px;border-radius:4px}
.diag-eff-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px}
.diag-eff-cell{background:rgba(255,255,255,.5);padding:4px 8px;border-radius:4px;font-size:11px}
`;

const formatMs = (ms?: number) =>
  ms === undefined || !Number.isFinite(ms)
    ? "-"
    : ms < 1000
      ? `${Math.round(ms)} ms`
      : `${(ms / 1000).toFixed(2)} s`;
const formatBytesShort = (bytes?: number) =>
  !bytes || bytes <= 0 ? "0 B" : formatBytes(bytes);
const formatDuration = (ms: number) => {
  if (ms <= 0) return "0s";
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};
const formatTimestamp = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

async function fetchRuntimeOverviews(): Promise<{
  storage?: StorageOverview;
  sessions?: SessionOverview[];
}> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return {};
  try {
    const [stRes, sessRes] = await Promise.all([
      chrome.runtime
        .sendMessage(message("storage/get", undefined))
        .catch(() => undefined) as Promise<
        | {
            ok?: boolean;
            storage?: StorageOverview;
            overview?: StorageOverview;
          }
        | undefined
      >,
      chrome.runtime
        .sendMessage(message("session/list", undefined))
        .catch(() => undefined) as Promise<
        { ok?: boolean; sessions?: SessionOverview[] } | undefined
      >,
    ]);
    const storage = stRes?.storage ?? stRes?.overview;
    return {
      storage: stRes?.ok && storage ? storage : undefined,
      sessions:
        sessRes?.ok && Array.isArray(sessRes.sessions)
          ? sessRes.sessions
          : undefined,
    };
  } catch {
    return {};
  }
}

function renderBreakdownItems(
  p: TaskProfile
): Array<{ label: string; value: string; extra?: string }> {
  const b = p.breakdown;
  if (!b) return [];
  if (p.taskType === "recording") {
    const items: Array<{ label: string; value: string; extra?: string }> = [
      { label: "录制时长", value: formatMs(p.durationMs) },
    ];
    if (b.stage1_ipcDispatchMs !== undefined)
      items.push({
        label: "Stage1 IPC",
        value: `${b.stage1_ipcDispatchMs.toFixed(1)} ms`,
      });
    if (b.stage2_cdpDrainMs !== undefined)
      items.push({
        label: "Stage2 CDP排空",
        value: `${b.stage2_cdpDrainMs.toFixed(1)} ms`,
      });
    if (b.stage3_assemblyMs !== undefined) {
      const hasSub =
        b.stage3_idbReadMs !== undefined || b.stage3_sourceMapMs !== undefined;
      items.push({
        label: "Stage3 组装",
        value: `${b.stage3_assemblyMs.toFixed(1)} ms`,
        extra: hasSub
          ? ` (IDB ${(b.stage3_idbReadMs ?? 0).toFixed(1)}ms / SourceMap ${(b.stage3_sourceMapMs ?? 0).toFixed(1)}ms)`
          : undefined,
      });
    }
    if (b.stage4_zipPackMs !== undefined)
      items.push({
        label: "Stage4 ZIP封包",
        value: `${b.stage4_zipPackMs.toFixed(1)} ms`,
      });
    if (b.stage5_browserDownloadMs !== undefined)
      items.push({
        label: "Stage5 落盘",
        value: `${b.stage5_browserDownloadMs.toFixed(1)} ms`,
      });
    if (b.stage6_feedbackMs !== undefined)
      items.push({
        label: "Stage6 终端反馈",
        value: `${b.stage6_feedbackMs.toFixed(1)} ms`,
      });
    if (b.unaccountedOverheadMs !== undefined)
      items.push({
        label: "未记账损耗",
        value: `${b.unaccountedOverheadMs.toFixed(1)} ms`,
      });
    return items;
  }
  return [
    b.imageRenderMs !== undefined && {
      label: "图像渲染",
      value: `${b.imageRenderMs} ms`,
    },
    b.domCaptureMs !== undefined && {
      label: "DOM与框架探针",
      value: `${b.domCaptureMs} ms`,
    },
    b.styleSourceMs !== undefined && {
      label: "CSS级联与CDP行号",
      value: `${b.styleSourceMs} ms`,
    },
    b.zipPackMs !== undefined && {
      label: "ZIP封包下载",
      value: `${b.zipPackMs} ms`,
    },
    b.promptFormatMs !== undefined && {
      label: "Prompt写入",
      value: `${b.promptFormatMs} ms`,
    },
  ].filter(Boolean) as Array<{ label: string; value: string }>;
}

export interface DiagnosticsTabProps {
  onRequestConfirm?: (dialog: {
    title: string;
    message: string;
    confirmLabel: string;
    isDanger?: boolean;
    onConfirm: () => void | Promise<void>;
  }) => void;
}

export function DiagnosticsTab({ onRequestConfirm }: DiagnosticsTabProps = {}) {
  const [data, setData] = useState<DiagnosticsData | null>(null);
  const [storageOverview, setStorageOverview] = useState<
    StorageOverview | undefined
  >(undefined);
  const [sessionOverviews, setSessionOverviews] = useState<
    SessionOverview[] | undefined
  >(undefined);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [actionStatus, setActionStatus] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showFlightLogs, setShowFlightLogs] = useState(false);

  const flashStatus = (msg: string, ms = 3000) => {
    setActionStatus(msg);
    window.setTimeout(() => setActionStatus(""), ms);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      let res = await getDiagnosticsData();
      const { storage, sessions } = await fetchRuntimeOverviews();
      if (storage) setStorageOverview(storage);
      if (sessions) {
        setSessionOverviews(sessions);
        res = enrichDiagnosticsWithSessionOverviews(res, sessions);
      }
      setData(res);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleExportZip = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      let latest = await getDiagnosticsData();
      const { storage, sessions } = await fetchRuntimeOverviews();
      const st = storage ?? storageOverview;
      const ss = sessions ?? sessionOverviews;
      if (storage) setStorageOverview(storage);
      if (sessions) setSessionOverviews(sessions);
      if (ss?.length)
        latest = enrichDiagnosticsWithSessionOverviews(latest, ss);
      setData(latest);
      const zip = buildDiagnosticsZipArchive(latest, st, ss);
      const { absolutePath } = await downloadDiagnosticsZipAndResolvePath(zip);
      await copyTextToClipboard(
        buildDiagnosticsAiPrompt(latest, zip.filename, absolutePath)
      );
      const sizeText = formatBytesShort(zip.bytes.byteLength);
      flashStatus(
        isEn()
          ? `Downloaded ${zip.filename} (${sizeText}) & copied AI prompt!`
          : `已下载全量诊断包 (${sizeText}) 并复制 AI 诊断指令到剪贴板`,
        4500
      );
    } catch (err) {
      setActionStatus(String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleCopyProfile = async (p: TaskProfile, e: MouseEvent) => {
    e.stopPropagation();
    try {
      await copyTextToClipboard(JSON.stringify(p, null, 2));
      flashStatus(
        isEn() ? `Copied profile ${p.id} JSON` : `已复制任务 ${p.id} JSON`,
        2500
      );
    } catch (err) {
      setActionStatus(String(err));
    }
  };

  const performClear = async () => {
    await clearDiagnosticsData();
    await loadData();
    flashStatus(
      isEn() ? "Diagnostics data cleared" : "本地诊断数据已清空",
      2000
    );
  };

  const handleClear = async () => {
    const confirmText = isEn()
      ? "Are you sure you want to clear all diagnostics records?"
      : "确定要清空所有性能与诊断记录吗？";
    if (onRequestConfirm) {
      onRequestConfirm({
        title: isEn() ? "Clear Diagnostics" : "清空诊断记录",
        message: confirmText,
        confirmLabel: t("expectedConfirm"),
        isDanger: true,
        onConfirm: performClear,
      });
      return;
    }
    if (typeof window !== "undefined" && !window.confirm(confirmText)) return;
    await performClear();
  };

  const en = isEn();
  const m = data?.metrics;
  const expStats = m?.exportLatencyStats;
  const shotStats = m?.screenshotLatencyStats;
  const profiles = data?.recentProfiles
    ? [...data.recentProfiles].reverse()
    : [];
  const flightLogs = data?.flightRecorderLogs
    ? [...data.flightRecorderLogs].reverse()
    : [];
  const mem = captureMemorySnapshot();

  const kpis = [
    {
      label: en ? "Total Recordings" : "累计录制次数",
      val: String(m?.totalRecordings ?? 0),
      sub: `(${formatDuration(m?.totalRecordingDurationMs ?? 0)})`,
    },
    {
      label: en ? "Total Screenshots" : "累计截图次数",
      val: String(m?.totalScreenshots ?? 0),
      sub: `(Prompt: ${m?.totalPromptCopies ?? 0})`,
    },
    {
      label: en ? "Export Latency (Avg / P95)" : "录制导出耗时 (Avg / P95)",
      val: expStats?.count
        ? `${expStats.avgMs} / ${expStats.p95Ms} ms`
        : m?.avgExportDurationMs
          ? `${m.avgExportDurationMs} ms`
          : "-",
      note: expStats?.count
        ? `P50: ${expStats.p50Ms}ms | Max: ${expStats.maxMs}ms`
        : undefined,
    },
    {
      label: en ? "Screenshot Latency (Avg / P95)" : "智能截图耗时 (Avg / P95)",
      val: shotStats?.count
        ? `${shotStats.avgMs} / ${shotStats.p95Ms} ms`
        : "-",
      note: shotStats?.count
        ? `P50: ${shotStats.p50Ms}ms | Max: ${shotStats.maxMs}ms`
        : undefined,
    },
    {
      label: en ? "Errors & Flight Logs" : "失败任务与告警日志",
      val: `${m?.failedTasksCount ?? 0} / ${flightLogs.length}`,
      valClass: (m?.failedTasksCount ?? 0) > 0 ? "is-err" : "is-ok",
      note: `${en ? "Micro-ops" : "微操作计数"}: ${m?.totalMicroOpsRecorded ?? 0}`,
    },
  ];

  return (
    <div className="diagnostics-panel">
      <style>{DIAG_CSS}</style>

      <div className="settings-card diag-toolbar">
        <div className="diag-col">
          <span className="diag-title">
            {en
              ? "Local Diagnostics & Pipeline Telemetry"
              : "本地性能水位与运行诊断中心"}
          </span>
          <span className="diag-sub">
            {en
              ? `Local storage (up to ${MAX_RECENT_PROFILES} profiles + ${MAX_FLIGHT_RECORDER_LOGS} logs). Export ZIP with AI prompt.`
              : `仅存本地（最多 ${MAX_RECENT_PROFILES} 条任务记录 + ${MAX_FLIGHT_RECORDER_LOGS} 条异常日志）。支持一键导出诊断 ZIP 并复制 AI 指令。`}
          </span>
          {(mem || storageOverview) && (
            <div className="diag-meta">
              {mem && (
                <span>
                  JS Heap: <b>{formatBytesShort(mem.usedJSHeapBytes)}</b> /{" "}
                  {formatBytesShort(mem.jsHeapLimitBytes)}
                </span>
              )}
              {storageOverview && (
                <span>
                  IndexedDB:{" "}
                  <b>{formatBytesShort(storageOverview.usedBytes)}</b> (
                  {storageOverview.sessionCount} sessions)
                </span>
              )}
            </div>
          )}
        </div>
        <div className="diag-row">
          {actionStatus && <span className="diag-status">{actionStatus}</span>}
          <button
            type="button"
            className="btn btn-default"
            onClick={() => void loadData()}
            disabled={loading}
          >
            {en ? "Refresh" : "刷新"}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleExportZip()}
            disabled={exporting}
          >
            {exporting
              ? en
                ? "Packaging..."
                : "正在打包..."
              : en
                ? "Export Diagnostics ZIP & Copy AI Prompt"
                : "导出全量诊断包 (.zip) 并复制 AI 指令"}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void handleClear()}
          >
            {en ? "Clear Records" : "清空记录"}
          </button>
        </div>
      </div>

      <div className="diag-grid">
        {kpis.map((k) => (
          <div key={k.label} className="settings-card diag-kpi">
            <div className="diag-sub">{k.label}</div>
            <div className={`diag-kpi-val ${k.valClass ?? ""}`}>
              {k.val}
              {k.sub && <span className="diag-kpi-note"> {k.sub}</span>}
            </div>
            {k.note && <div className="diag-kpi-note">{k.note}</div>}
          </div>
        ))}
      </div>

      {flightLogs.length > 0 && (
        <div className="settings-card diag-card-pad">
          <div
            className="diag-between diag-clickable"
            onClick={() => setShowFlightLogs(!showFlightLogs)}
          >
            <span className="diag-title">
              {en
                ? `Flight Recorder Logs (${flightLogs.length} / ${MAX_FLIGHT_RECORDER_LOGS})`
                : `跨进程告警与异常日志 (${flightLogs.length} / ${MAX_FLIGHT_RECORDER_LOGS})`}
            </span>
            <span className="diag-link">
              {showFlightLogs ? (en ? "Hide" : "收起") : en ? "Expand" : "展开"}
            </span>
          </div>
          {showFlightLogs && (
            <div className="diag-logs">
              {flightLogs.slice(0, 100).map((log) => (
                <div
                  key={log.id}
                  className={`diag-log ${log.level === "warn" ? "is-warn" : ""}`}
                >
                  <div>
                    <b>[{formatTimestamp(log.timestamp)}]</b> [{log.process}:
                    {log.level.toUpperCase()}]{" "}
                    {log.code ? `(${log.code}) ` : ""}
                    {log.message}
                  </div>
                  {log.stack && <pre className="diag-pre">{log.stack}</pre>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="settings-card diag-card-pad">
        <div className="diag-between">
          <span className="diag-title">
            {en
              ? `Recent Task Profiles (Max ${MAX_RECENT_PROFILES})`
              : `最近任务诊断记录（上限 ${MAX_RECENT_PROFILES} 条）`}
          </span>
          <span className="diag-sub">
            {en ? `${profiles.length} loaded` : `已收录 ${profiles.length} 条`}
          </span>
        </div>

        {profiles.length === 0 ? (
          <div className="diag-empty">
            {en
              ? "No profiling data yet. Start a recording or screenshot to collect metrics."
              : "暂无性能数据。完成一次录制或截图即可生成诊断记录。"}
          </div>
        ) : (
          <div className="diag-list">
            {profiles.map((p) => {
              const isOpen = expandedId === p.id;
              const isRec = p.taskType === "recording";
              const isDegraded =
                p.status === "success" &&
                p.qualitySummary &&
                p.qualitySummary.overall !== "complete";
              const breakdown = isOpen ? renderBreakdownItems(p) : [];

              return (
                <div key={p.id} className="diag-item">
                  <div
                    className="diag-between diag-clickable"
                    onClick={() => setExpandedId(isOpen ? null : p.id)}
                  >
                    <div className="diag-row">
                      <span
                        className={`diag-badge ${p.status === "error" ? "is-err" : isDegraded ? "is-warn" : ""}`}
                      >
                        {p.status === "error"
                          ? "ERROR"
                          : isDegraded
                            ? "DEGRADED"
                            : "SUCCESS"}
                      </span>
                      <span className="diag-title">
                        {isRec
                          ? en
                            ? "Recording"
                            : "视频录制"
                          : en
                            ? "Screenshot"
                            : "智能截图"}
                      </span>
                      {isRec && p.context.sourceType && (
                        <span className="diag-chip">
                          {p.context.sourceType === "tab" ? "Tab" : "桌面/窗口"}
                        </span>
                      )}
                      {isRec && (p.context.tabCount ?? 1) > 1 && (
                        <span className="diag-chip is-primary">
                          {p.context.tabCount} tabs / 切{" "}
                          {p.context.tabSwitchCount ?? 0} 次
                        </span>
                      )}
                      {p.bottleneckStage && (
                        <span className="diag-chip is-purple">
                          瓶颈: {p.bottleneckStage}
                        </span>
                      )}
                      <span className="diag-sub">
                        {formatTimestamp(p.timestamp)}
                      </span>
                      {p.context.targetUrl && (
                        <span className="diag-url" title={p.context.targetUrl}>
                          {p.context.targetUrl}
                        </span>
                      )}
                    </div>
                    <div className="diag-row">
                      <button
                        type="button"
                        className="btn-text-subtle"
                        onClick={(e) => void handleCopyProfile(p, e)}
                      >
                        {en ? "Copy JSON" : "复制"}
                      </button>
                      <span className="diag-mono">
                        {formatMs(p.pipelineWallClockMs ?? p.durationMs)}
                      </span>
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        className={`diag-chevron ${isOpen ? "is-open" : ""}`}
                      >
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="diag-detail">
                      {breakdown.length > 0 && (
                        <div className="diag-breakdown">
                          {breakdown.map((it) => (
                            <span key={it.label}>
                              {it.label}: <b>{it.value}</b>
                              {it.extra && (
                                <span className="diag-sub">{it.extra}</span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}

                      {p.exportDashboard?.efficiencyMetrics?.length ? (
                        <div className="diag-eff-grid">
                          {p.exportDashboard.efficiencyMetrics.map(
                            (em, idx) => (
                              <div key={idx} className="diag-eff-cell">
                                <b>{em.dimension}:</b> {em.value}{" "}
                                <span className="diag-sub">({em.details})</span>
                              </div>
                            )
                          )}
                        </div>
                      ) : null}

                      {p.screenshotDetail && (
                        <div>
                          DOM: <b>{p.screenshotDetail.domNodesCount ?? 0}</b> |
                          组件:{" "}
                          <b>
                            {p.screenshotDetail.frameworkComponentsCount ?? 0}
                          </b>{" "}
                          | 级联元素:{" "}
                          <b>{p.screenshotDetail.cascadeElementsCount ?? 0}</b>{" "}
                          | 批注:{" "}
                          <b>{p.screenshotDetail.annotationCount ?? 0}</b> |
                          视口: {p.screenshotDetail.viewport?.width}x
                          {p.screenshotDetail.viewport?.height} (DPR{" "}
                          {p.screenshotDetail.dpr})
                        </div>
                      )}

                      {p.qualitySummary && (
                        <div>
                          质量: <b>{p.qualitySummary.overall}</b> | 交互:{" "}
                          <b>{p.qualitySummary.interactionCount}</b> |
                          截图(主/降/失):{" "}
                          <b>
                            {p.qualitySummary.primaryScreenshotCount}/
                            {p.qualitySummary.fallbackScreenshotCount}/
                            {p.qualitySummary.unavailableScreenshotCount}
                          </b>{" "}
                          | Console: <b>{p.qualitySummary.consoleEntryCount}</b>{" "}
                          | Network: <b>{p.qualitySummary.networkEntryCount}</b>
                        </div>
                      )}

                      {p.qualitySummary?.issues?.map((iss, idx) => (
                        <div key={idx} className="diag-log is-warn">
                          [{iss.source}:{iss.code}] {iss.message}
                        </div>
                      ))}

                      {p.error && (
                        <div className="diag-log">
                          <div>
                            [{p.error.code}] {p.error.message}
                          </div>
                          {p.error.stack && (
                            <pre className="diag-pre">{p.error.stack}</pre>
                          )}
                        </div>
                      )}

                      <div className="diag-kpi-note">
                        ID: <code>{p.id}</code> | {p.context.platform} | v
                        {p.context.extensionVersion}
                        {p.metricsSummary?.producedBytes
                          ? ` | 体积 ${formatBytesShort(p.metricsSummary.producedBytes)}`
                          : ""}
                        {p.metricsSummary?.throughputMBps
                          ? ` | ZIP ${p.metricsSummary.throughputMBps} MB/s`
                          : ""}
                        {p.memorySnapshot
                          ? ` | JS堆 ${formatBytesShort(p.memorySnapshot.usedJSHeapBytes)}`
                          : ""}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
