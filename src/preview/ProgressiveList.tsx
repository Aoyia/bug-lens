import { useState, useEffect, useMemo } from "preact/hooks";
import { isEn } from "../shared/i18n.ts";

export const PROGRESSIVE_PAGE_SIZE = 200;
export const CONTENT_VISIBILITY_THRESHOLD = 50;

export const ROW_CONTENT_VISIBILITY_STYLE = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 36px",
} as const;

export const CARD_CONTENT_VISIBILITY_STYLE = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 180px",
} as const;

export function getRowVisibilityStyle(visibleCount: number) {
  return visibleCount >= CONTENT_VISIBILITY_THRESHOLD
    ? ROW_CONTENT_VISIBILITY_STYLE
    : undefined;
}

export function getCardVisibilityStyle(visibleCount: number) {
  return visibleCount >= CONTENT_VISIBILITY_THRESHOLD
    ? CARD_CONTENT_VISIBILITY_STYLE
    : undefined;
}

/**
 * 渐进式长列表分页控制：默认仅挂载前 200 条，防止万级证据卡死主线程，
 * 同时保留原生 Ctrl+F 与按需“显示更多 / 全部展开”能力。
 * 当过滤条件键（resetKey）变化时自动重置回首屏 200 条。
 */
export function useProgressiveList<T>(
  items: T[],
  resetKey?: string | number | boolean,
  pageSize = PROGRESSIVE_PAGE_SIZE
) {
  const [limit, setLimit] = useState(pageSize);

  useEffect(() => {
    setLimit(pageSize);
  }, [resetKey, pageSize]);

  const visibleItems = useMemo(
    () => (items.length > limit ? items.slice(0, limit) : items),
    [items, limit]
  );

  const remaining = Math.max(0, items.length - visibleItems.length);

  return {
    visibleItems,
    totalCount: items.length,
    visibleCount: visibleItems.length,
    remaining,
    showMore: () => setLimit((prev) => prev + pageSize),
    expandAll: () => setLimit(Number.MAX_SAFE_INTEGER),
  };
}

export function ProgressiveListControls({
  visibleCount,
  totalCount,
  remaining,
  pageSize = PROGRESSIVE_PAGE_SIZE,
  onShowMore,
  onExpandAll,
}: {
  visibleCount: number;
  totalCount: number;
  remaining: number;
  pageSize?: number;
  onShowMore: () => void;
  onExpandAll: () => void;
}) {
  if (remaining <= 0) return null;
  const en = isEn();
  const nextBatch = Math.min(pageSize, remaining);

  return (
    <div
      className="progressive-list-footer"
      data-testid="progressive-list-footer"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        padding: "10px 14px",
        borderTop: "1px solid var(--border-color, rgba(128,128,128,0.2))",
        fontSize: "12px",
        color: "var(--text-muted, #6c757d)",
      }}
    >
      <span>
        {en
          ? `Showing ${visibleCount} of ${totalCount} (${remaining} more)`
          : `已展示 ${visibleCount} / ${totalCount} 条（剩余 ${remaining} 条）`}
      </span>
      <div style={{ display: "flex", gap: "8px" }}>
        <button
          type="button"
          className="ghost"
          data-testid="progressive-show-more"
          onClick={onShowMore}
        >
          {en ? `Show ${nextBatch} more` : `显示更多 (+${nextBatch})`}
        </button>
        <button
          type="button"
          className="secondary"
          data-testid="progressive-expand-all"
          onClick={onExpandAll}
        >
          {en ? `Expand all (${totalCount})` : `全部展开 (${totalCount})`}
        </button>
      </div>
    </div>
  );
}
