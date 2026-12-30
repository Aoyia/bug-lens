import { memo } from "preact/compat";
import { useState, useCallback, useMemo } from "preact/hooks";
import type {
  ConsoleEntry,
  InteractionRecord,
  NetworkEntry,
  RecordingSession,
} from "../shared/protocol";
import {
  formatEvidenceTime,
  resolveSessionOriginEpochMs,
} from "../domain/evidence-clock";
import { t } from "../shared/i18n.ts";
import type { SeekVideoContext } from "./session-timeline-player";
import { Icon } from "../shared/ui/Icon.tsx";
import {
  ProgressiveListControls,
  getRowVisibilityStyle,
  useProgressiveList,
} from "./ProgressiveList.tsx";

interface StreamTabProps {
  snapshot: {
    session?: RecordingSession;
    interactions: InteractionRecord[];
    consoleEntries: ConsoleEntry[];
    networkEntries: NetworkEntry[];
  };
  onSeekVideo?: (timestampMs: number, context?: SeekVideoContext) => void;
  onExportClip?: (timestamp: number) => void;
}

export const StreamTab = memo(function StreamTab({
  snapshot,
  onSeekVideo,
  onExportClip,
}: StreamTabProps) {
  const [filterInteractions, setFilterInteractions] = useState(true);
  const [filterConsole, setFilterConsole] = useState(true);
  const [filterNetwork, setFilterNetwork] = useState(true);
  const [filterErrorOnly, setFilterErrorOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const nodes = useMemo(() => {
    const list: any[] = [];

    if (filterInteractions && !filterErrorOnly) {
      snapshot.interactions.forEach((item) => {
        list.push({
          type: "interaction",
          timestamp: item.createdAt,
          id: `step-${item.id}`,
          data: item,
        });
      });
    }

    if (filterConsole) {
      snapshot.consoleEntries.forEach((item) => {
        const level = (item.level || "log").toLowerCase();
        const isErrorWarn =
          level === "error" || level === "warn" || level === "warning";
        if (!filterErrorOnly || isErrorWarn) {
          list.push({
            type: "console",
            timestamp: item.createdAt,
            id: `console-${item.id}`,
            data: item,
          });
        }
      });
    }

    if (filterNetwork) {
      snapshot.networkEntries.forEach((item) => {
        const status = item.status ?? 0;
        const isError = status >= 400 || !!item.error;
        if (!filterErrorOnly || isError) {
          list.push({
            type: "network",
            timestamp: item.createdAt,
            id: `network-${item.id}`,
            data: item,
          });
        }
      });
    }

    return list.sort((a, b) => a.timestamp - b.timestamp);
  }, [
    snapshot,
    filterInteractions,
    filterConsole,
    filterNetwork,
    filterErrorOnly,
  ]);

  const originEpochMs = resolveSessionOriginEpochMs(snapshot.session);
  const progressive = useProgressiveList(
    nodes,
    `${filterInteractions}|${filterConsole}|${filterNetwork}|${filterErrorOnly}`
  );
  const rowStyle = getRowVisibilityStyle(progressive.visibleCount);

  const handleNodeClick = useCallback(
    (id: string, timestamp: number, interaction?: InteractionRecord) => {
      setSelectedId(id);
      onSeekVideo?.(
        timestamp,
        interaction ? { interaction, screenshotRecord: interaction } : undefined
      );
    },
    [onSeekVideo]
  );

  const handleClipClick = useCallback(
    (e: Event, timestamp: number) => {
      e.stopPropagation();
      onExportClip?.(timestamp);
    },
    [onExportClip]
  );

  return (
    <div className="integrated-card-panel">
      <div className="stream-header">
        <div className="stream-filter-tags">
          <label className="stream-filter-label">
            <input
              type="checkbox"
              checked={filterInteractions}
              onChange={(e) => setFilterInteractions(e.currentTarget.checked)}
            />
            <Icon name="pointer" size={12} />
            {t("filterInteractions")}
          </label>
          <label className="stream-filter-label">
            <input
              type="checkbox"
              checked={filterConsole}
              onChange={(e) => setFilterConsole(e.currentTarget.checked)}
            />
            <Icon name="terminal" size={12} />
            {t("consoleLogs")}
          </label>
          <label className="stream-filter-label">
            <input
              type="checkbox"
              checked={filterNetwork}
              onChange={(e) => setFilterNetwork(e.currentTarget.checked)}
            />
            <Icon name="globe" size={12} />
            {t("networkRequests")}
          </label>
          <label className="stream-filter-label error-chip">
            <input
              type="checkbox"
              checked={filterErrorOnly}
              onChange={(e) => setFilterErrorOnly(e.currentTarget.checked)}
            />
            <Icon name="alert-circle" size={12} />
            {t("errorOnlyFilter")}
          </label>
        </div>
      </div>
      <div className="stream-timeline">
        {nodes.length === 0 ? (
          <div className="stream-empty-text">{t("noStreamEvents")}</div>
        ) : (
          <>
            {progressive.visibleItems.map((node) => {
              const relTime = formatEvidenceTime(node.timestamp, originEpochMs);
              let badgeHtml = null;
              let contentHtml = null;

              if (node.type === "interaction") {
                const data = node.data as InteractionRecord;
                badgeHtml = (
                  <span className="stream-node-badge kind-interaction">
                    <Icon
                      name="pointer"
                      size={10}
                      strokeWidth={2.2}
                      className="stream-icon-svg"
                    />
                    {t("streamKindInteraction")}
                  </span>
                );
                contentHtml = (
                  <>
                    {data.kind === "circle_highlight"
                      ? `${t("stepCircleHighlight")} ${data.element.text || t("circleHighlightRegionLabel")}`
                      : data.element.text || data.element.tagName}{" "}
                    <span className="stream-node-meta">{data.page.url}</span>
                  </>
                );
              } else if (node.type === "console") {
                const data = node.data as ConsoleEntry;
                const badgeClass =
                  data.level === "error"
                    ? "kind-console-error"
                    : data.level === "warn" || data.level === "warning"
                      ? "kind-console-warn"
                      : "kind-console-log";
                badgeHtml = (
                  <span className={`stream-node-badge ${badgeClass}`}>
                    <Icon
                      name="terminal"
                      size={10}
                      strokeWidth={2.2}
                      className="stream-icon-svg"
                    />
                    Console.{data.level}
                  </span>
                );
                contentHtml = <>{data.text}</>;
              } else if (node.type === "network") {
                const data = node.data as NetworkEntry;
                const status = data.status ?? 0;
                const isError = status >= 400 || !!data.error;
                const badgeClass = isError
                  ? "kind-network-error"
                  : "kind-network-success";
                const statusText = status || (data.error ? "FAIL" : "...");
                badgeHtml = (
                  <span className={`stream-node-badge ${badgeClass}`}>
                    <Icon
                      name="globe"
                      size={10}
                      strokeWidth={2.2}
                      className="stream-icon-svg"
                    />
                    Network {statusText}
                  </span>
                );
                contentHtml = (
                  <>
                    <strong>{(data.method || "GET").toUpperCase()}</strong>{" "}
                    {data.url}
                  </>
                );
              }

              const activeClass = selectedId === node.id ? " active" : "";

              return (
                <div
                  key={node.id}
                  className={`stream-node${activeClass}`}
                  style={rowStyle}
                  data-node-id={node.id}
                  data-timestamp={node.timestamp}
                  onClick={() =>
                    handleNodeClick(
                      node.id,
                      node.timestamp,
                      node.type === "interaction"
                        ? (node.data as InteractionRecord)
                        : undefined
                    )
                  }
                >
                  <span className="stream-node-time">{relTime}</span>
                  {badgeHtml}
                  <div className="stream-node-content">{contentHtml}</div>
                  <button
                    className="stream-clip-btn"
                    data-clip-timestamp={node.timestamp}
                    title={t("clipExportTitle")}
                    onClick={(e) => handleClipClick(e, node.timestamp)}
                  >
                    <Icon name="video" size={12} />
                    <span>{t("clipShortLabel")}</span>
                  </button>
                </div>
              );
            })}
            <ProgressiveListControls
              visibleCount={progressive.visibleCount}
              totalCount={progressive.totalCount}
              remaining={progressive.remaining}
              onShowMore={progressive.showMore}
              onExpandAll={progressive.expandAll}
            />
          </>
        )}
      </div>
    </div>
  );
});
