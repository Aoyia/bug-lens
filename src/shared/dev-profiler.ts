import type { ExportPipelineDashboard } from "./export-trace-types";

export type PerfMetricItem = {
  step: string;
  durationMs: number;
  size?: string;
  note?: string;
};
export type PerfReportData = {
  title: string;
  metrics: PerfMetricItem[];
  extraContext?: Record<string, unknown>;
};

const BRIDGE_TYPES = new Set([
  "BUG_LENS_DEV_PERF",
  "__BUG_LENS_PERF__",
  "BUG_LENS_DEBUG_PERF",
  "BUG_LENS_SET_PERF",
]);

function logRows(heading: string, rows: Array<Record<string, unknown>>): void {
  if (!rows.length) return;
  // eslint-disable-next-line no-console
  console.log(`[Bug Lens Perf] ${heading}`);
  if (typeof console.table === "function") console.table(rows);
  else
    for (const row of rows) console.log("  -", Object.values(row).join(" | ")); // eslint-disable-line no-console
}

export class DevProfiler {
  private static overrideEnabled: boolean | null = null;
  private static chromeStorageChecked = false;
  private static bridgeInitialized = false;

  public static setEnabled(enabled: boolean | null): void {
    this.overrideEnabled = enabled;
  }

  private static applyToggle(enabled: boolean): void {
    this.setEnabled(enabled);
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local)
        void chrome.storage.local.set({
          BUG_LENS_DEBUG_PERF: enabled ? "1" : "0",
        });
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line no-console
    console.log(`[Bug Lens] 性能监控已${enabled ? "开启" : "关闭"}`);
  }

  public static initPageBridge(): void {
    if (this.bridgeInitialized || typeof window === "undefined") return;
    this.bridgeInitialized = true;
    window.addEventListener("message", (e) => {
      if (e.data && typeof e.data === "object" && BRIDGE_TYPES.has(e.data.type))
        this.applyToggle(Boolean(e.data.enabled ?? e.data.value ?? true));
    });
    window.addEventListener("BUG_LENS_PERF_TOGGLE", ((
      e: CustomEvent<{ enabled?: boolean }>
    ) => {
      this.applyToggle(Boolean(e.detail?.enabled ?? true));
    }) as EventListener);
  }

  public static isEnabled(): boolean {
    if (this.overrideEnabled !== null) return this.overrideEnabled;
    const g = globalThis as unknown as Record<string, unknown>;
    if (
      g.__BUG_LENS_PERF__ === true ||
      g.BUG_LENS_DEBUG_PERF === "1" ||
      g.BUG_LENS_DEBUG_PERF === true
    )
      return true;
    try {
      if (typeof localStorage !== "undefined") {
        const v = localStorage.getItem("BUG_LENS_DEBUG_PERF");
        if (v === "1" || v === "true") return true;
      }
    } catch {
      /* ignore */
    }
    if (
      !this.chromeStorageChecked &&
      typeof chrome !== "undefined" &&
      chrome.storage?.local
    ) {
      this.chromeStorageChecked = true;
      try {
        chrome.storage.local.get("BUG_LENS_DEBUG_PERF", (r) => {
          if (r?.BUG_LENS_DEBUG_PERF === "1" || r?.BUG_LENS_DEBUG_PERF === true)
            DevProfiler.overrideEnabled = true;
        });
        chrome.storage.onChanged.addListener((c, area) => {
          if (area === "local" && "BUG_LENS_DEBUG_PERF" in c)
            DevProfiler.overrideEnabled =
              c.BUG_LENS_DEBUG_PERF.newValue === "1" ||
              c.BUG_LENS_DEBUG_PERF.newValue === true;
        });
      } catch {
        /* ignore */
      }
    }
    return (
      (globalThis as unknown as { process?: { env?: { NODE_ENV?: string } } })
        ?.process?.env?.NODE_ENV === "development"
    );
  }

  public static time(
    label: string
  ): (extraInfo?: Record<string, unknown>) => number {
    if (!this.isEnabled()) return () => 0;
    const start = performance.now();
    return (extraInfo?: Record<string, unknown>) => {
      const duration = performance.now() - start;
      if (extraInfo)
        console.log(
          `[Bug Lens Perf] ${label}: ${duration.toFixed(2)}ms`,
          extraInfo
        ); // eslint-disable-line no-console
      return duration;
    };
  }

  public static async measure<T>(
    label: string,
    task: () => Promise<T> | T,
    extraInfo?: (
      result: T,
      durationMs: number
    ) => Record<string, unknown> | undefined
  ): Promise<T> {
    const end = this.time(label);
    const result = await task();
    const duration = end();
    if (this.isEnabled() && extraInfo) {
      const info = extraInfo(result, duration);
      if (info)
        console.log(`[Bug Lens Perf] ${label}: ${duration.toFixed(2)}ms`, info); // eslint-disable-line no-console
    }
    return result;
  }

  public static buildSummaryReport(
    title: string,
    metrics: PerfMetricItem[],
    extraContext?: Record<string, unknown>
  ): PerfReportData {
    return { title, metrics, extraContext };
  }

  public static printReport(report: PerfReportData): void {
    this.printSummaryTable(report.title, report.metrics, report.extraContext);
  }

  public static printSummaryTable(
    title: string,
    metrics: PerfMetricItem[],
    extraContext?: Record<string, unknown>
  ): void {
    if (!this.isEnabled() || typeof console === "undefined") return;
    const total = metrics.reduce((acc, m) => acc + m.durationMs, 0);
    // eslint-disable-next-line no-console
    console.log(
      `[Bug Lens Perf] ${title} (${total.toFixed(2)}ms)`,
      extraContext ?? ""
    );
    logRows(
      "Summary",
      metrics.map((m) => ({
        step: m.step,
        ms: `${m.durationMs.toFixed(2)}ms`,
        pct:
          total > 0 ? `${((m.durationMs / total) * 100).toFixed(1)}%` : "0.0%",
        size: m.size ?? "-",
        note: m.note ?? "-",
      }))
    );
  }

  public static printExportDashboard(dashboard: ExportPipelineDashboard): void {
    if (!this.isEnabled() || typeof console === "undefined" || !dashboard)
      return;
    try {
      const { ledger, efficiencyMetrics, waterfall, totalWallClockMs } =
        dashboard;
      const wall = Number.isFinite(totalWallClockMs) ? totalWallClockMs : 0;
      const hasGroup = typeof console.groupCollapsed === "function";
      const header = `[Bug Lens Perf] 导出全链路大盘 (${wall.toFixed(2)}ms)`;
      if (hasGroup) console.groupCollapsed(header);
      else console.log(header); // eslint-disable-line no-console
      if (ledger) {
        const accounted = Number.isFinite(ledger.accountedSumMs)
          ? ledger.accountedSumMs
          : 0;
        const overhead = Number.isFinite(ledger.unaccountedOverheadMs)
          ? ledger.unaccountedOverheadMs
          : 0;
        const pct = Number.isFinite(ledger.overheadPercentage)
          ? ledger.overheadPercentage
          : 0;
        // eslint-disable-next-line no-console
        console.log(
          `时间账本闭环: accounted=${accounted.toFixed(2)}ms, overhead=${overhead.toFixed(2)}ms (${pct.toFixed(1)}%)`
        );
        logRows("Stages", [
          ...ledger.stageItems.map((s) => ({
            stage: s.name,
            ms: `${(s.durationMs ?? 0).toFixed(2)}ms`,
            pct: `${(s.percentage ?? 0).toFixed(1)}%`,
            summary: s.metricsSummary,
          })),
          {
            stage: "Overhead",
            ms: `${overhead.toFixed(2)}ms`,
            pct: `${pct.toFixed(1)}%`,
            summary: "unaccounted",
          },
        ]);
      }
      if (efficiencyMetrics?.length)
        logRows(
          "Efficiency",
          efficiencyMetrics.map((e) => ({
            dimension: e.dimension,
            value: e.value,
            details: e.details,
          }))
        );
      if (waterfall?.length)
        logRows(
          "Waterfall",
          waterfall.map((w) => ({
            step: w.step,
            stage: w.stageName,
            ms: `${(w.durationMs ?? 0).toFixed(2)}ms`,
            volume: w.sizeOrVolume,
            note: w.statusOrNote,
          }))
        );
      if (hasGroup && typeof console.groupEnd === "function")
        console.groupEnd();
    } catch {
      /* ignore */
    }
  }
}
