import { memo } from "preact/compat";
import { useState, useCallback, useMemo } from "preact/hooks";
import type { ConsoleEntry, RecordingSession } from "../shared/protocol.ts";
import {
  formatEvidenceTime,
  resolveSessionOriginEpochMs,
} from "../domain/evidence-clock.ts";
import { useFilteredList } from "../shared/ui/useFilteredList.ts";
import { Icon } from "../shared/ui/Icon.tsx";
import { matchesConsoleEntry } from "./console-filter.ts";
import { handleFilterEscape } from "./filter-search.ts";
import { t } from "../shared/i18n.ts";
import { FrameBadge } from "./FrameBadge.tsx";
import {
  ProgressiveListControls,
  getRowVisibilityStyle,
  useProgressiveList,
} from "./ProgressiveList.tsx";

export interface ConsoleTabProps {
  snapshot: {
    session?: RecordingSession;
    all: ConsoleEntry[];
    included: ConsoleEntry[];
  };
  editable: boolean;
  onExclude?: (id: string) => Promise<void>;
  onSelectionChanged?: () => void;
  onSeekVideo?: (timestampMs: number) => void;
}

export const ConsoleTab = memo(function ConsoleTab({
  snapshot,
  editable,
  onExclude,
  onSelectionChanged,
  onSeekVideo,
}: ConsoleTabProps) {
  const [levelFilter, setLevelFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 行时间统一时间语言：优先显示相对录制起点的 MM:SS.mmm
  // （与 NetworkTab / StreamTab / InteractionsTab 的证据时间线契约一致，
  //  点击行 seek 视频时行时间必须与视频时间轴同基准）。
  // 无起点或时间早于起点时回退到本地绝对时间，不丢信息、不抛异常。
  const originEpochMs = resolveSessionOriginEpochMs(snapshot.session);

  const formatRowTime = useCallback(
    (epochMs: number): string => formatEvidenceTime(epochMs, originEpochMs),
    [originEpochMs]
  );

  const matchFn = useCallback(
    (entry: ConsoleEntry, query: string) => {
      return matchesConsoleEntry(entry, levelFilter, query);
    },
    [levelFilter]
  );

  const {
    searchQuery,
    setSearchQuery,
    debouncedQuery,
    filtered: entries,
    countText,
  } = useFilteredList(snapshot.included, matchFn);

  const reversedEntries = useMemo(() => entries.slice().reverse(), [entries]);
  const progressive = useProgressiveList(
    reversedEntries,
    `${levelFilter}|${debouncedQuery}`
  );

  // 级别过滤生效时覆盖 countText 文案
  const displayCountText =
    levelFilter !== "all" || debouncedQuery
      ? t("matchingCount", [
          String(entries.length),
          String(snapshot.included.length),
        ])
      : countText;

  const handleExclude = useCallback(
    async (e: MouseEvent, id: string) => {
      e.stopPropagation();
      if (onExclude) {
        await onExclude(id);
        onSelectionChanged?.();
      }
    },
    [onExclude, onSelectionChanged]
  );

  const handleRowClick = useCallback(
    (id: string, createdAt: number) => {
      setSelectedId(id);
      onSeekVideo?.(createdAt);
    },
    [onSeekVideo]
  );

  const rowStyle = getRowVisibilityStyle(progressive.visibleCount);

  return (
    <div className="integrated-card-panel">
      <div className="integrated-panel-header">
        <select
          id="console-level-filter"
          className="panel-filter-select"
          value={levelFilter}
          onChange={(e) =>
            setLevelFilter((e.target as HTMLSelectElement).value)
          }
        >
          <option value="all">{t("allLevels")}</option>
          <option value="error">error</option>
          <option value="warning">warning</option>
          <option value="info">info</option>
          <option value="debug">debug</option>
        </select>
        <input
          type="text"
          className="panel-search-input"
          placeholder={t("searchLogText")}
          value={searchQuery}
          onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => handleFilterEscape(e, searchQuery, setSearchQuery)}
        />
        <span className="panel-filter-count">{displayCountText}</span>
      </div>
      <div className="integrated-panel-body">
        {entries.length > 0 ? (
          <div className="console-view">
            {progressive.visibleItems.map((entry) => {
              const level = (entry.level || "log").toLowerCase();
              const displayText = (entry.text || "").includes("%c")
                ? (entry.text || "")
                    .replace(/%c/g, "")
                    .replace(/\s+[a-zA-Z\-]+:\s*[^;]+;/g, "")
                : entry.text || "";

              return (
                <div
                  key={entry.id}
                  className={`console-row console-row-${level}${entry.id === selectedId ? " selected" : ""}`}
                  style={rowStyle}
                  data-id={entry.id}
                  tabIndex={0}
                  aria-current={entry.id === selectedId ? "true" : undefined}
                  onClick={() => handleRowClick(entry.id, entry.createdAt)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" && e.key !== " ") return;
                    // 行内删除按钮是独立可交互控件：聚焦删除按钮按 Enter/Space
                    // 应走按钮自身的 delete 语义，而非冒泡触发行的 seek 选择。
                    if ((e.target as HTMLElement | null)?.closest("button"))
                      return;
                    e.preventDefault();
                    handleRowClick(entry.id, entry.createdAt);
                  }}
                >
                  <div className="console-row-left">
                    {level === "error" ? (
                      <svg
                        className="console-icon error"
                        viewBox="0 0 16 16"
                        width="12"
                        height="12"
                      >
                        <circle cx="8" cy="8" r="7" fill="#d93025" />
                        <path
                          d="M4.5 4.5l7 7m0-7l-7 7"
                          stroke="#fff"
                          strokeWidth="1.8"
                        />
                      </svg>
                    ) : level === "warn" || level === "warning" ? (
                      <svg
                        className="console-icon warn"
                        viewBox="0 0 16 16"
                        width="12"
                        height="12"
                      >
                        <path d="M8 1.5l6.5 12h-13z" fill="#f39c12" />
                        <text
                          x="8"
                          y="11.5"
                          textAnchor="middle"
                          fill="#fff"
                          fontSize="9"
                          fontWeight="bold"
                        >
                          !
                        </text>
                      </svg>
                    ) : level === "info" ? (
                      <svg
                        className="console-icon info"
                        viewBox="0 0 16 16"
                        width="12"
                        height="12"
                      >
                        <circle cx="8" cy="8" r="7" fill="#165dff" />
                        <text
                          x="8"
                          y="11.5"
                          textAnchor="middle"
                          fill="#fff"
                          fontSize="9"
                          fontWeight="bold"
                        >
                          i
                        </text>
                      </svg>
                    ) : (
                      <span className="console-icon log-prompt">❯</span>
                    )}
                    <span className="console-level-tag">{level}</span>
                    <FrameBadge
                      classNamePrefix="console"
                      frameId={entry.frameId}
                      frameUrl={entry.url}
                    />
                    <pre className="console-message">{displayText}</pre>
                  </div>
                  <div className="console-row-right">
                    <span className="console-time">
                      {formatRowTime(entry.createdAt)}
                    </span>
                    {editable ? (
                      <button
                        className="item-delete-btn delete"
                        title={t("deleteFromExport")}
                        aria-label={t("deleteFromExport")}
                        onClick={(e) => handleExclude(e, entry.id)}
                      >
                        <Icon name="trash-lines" size={14} />
                      </button>
                    ) : null}
                  </div>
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
          </div>
        ) : (
          <div className="empty">
            {snapshot.included.length
              ? t("noMatchingConsole")
              : snapshot.all.length && editable
                ? t("allConsoleDeleted")
                : t("noConsoleRecords")}
          </div>
        )}
      </div>
    </div>
  );
});
