import { useState, useMemo, useEffect } from "preact/hooks";
import { t } from "../i18n.ts";

export interface UseFilteredListOptions {
  /** 输入防抖延迟（毫秒），默认 150ms；清空查询立即生效 */
  debounceMs?: number;
}

/**
 * 可复用的搜索过滤 + 计数文本模式，抽取自 ConsoleTab 与 NetworkTab。
 *
 * - searchQuery 立即更新，保证输入框受控回显零延迟；
 * - 实际过滤在 debounceMs（默认 150ms）后触发，清空查询时立即刷新；
 * - 列表或 filterFn 变更（如级别下拉框切换）时立即基于当前查询重算。
 */
export function useFilteredList<T>(
  list: T[],
  filterFn: (item: T, query: string) => boolean,
  options?: UseFilteredListOptions
) {
  const debounceMs = options?.debounceMs ?? (list.length >= 500 ? 150 : 0);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed || debounceMs <= 0) {
      setDebouncedQuery(trimmed);
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [searchQuery, debounceMs]);

  const effectiveQuery = debounceMs <= 0 ? searchQuery.trim() : debouncedQuery;

  const filtered = useMemo(() => {
    const q = effectiveQuery.toLowerCase();
    return list.filter((item) => filterFn(item, q));
  }, [list, effectiveQuery, filterFn]);

  const countText = useMemo(() => {
    return effectiveQuery
      ? t("matchingCount", [String(filtered.length), String(list.length)])
      : t("totalCount", String(list.length));
  }, [filtered.length, list.length, effectiveQuery]);

  return {
    searchQuery,
    setSearchQuery,
    debouncedQuery: effectiveQuery,
    filtered,
    countText,
  };
}
