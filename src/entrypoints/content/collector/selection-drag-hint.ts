export const SELECTION_DRAG_HINT_STORAGE_KEY = "selectionDragHintState";
export const SELECTION_DRAG_HINT_LOCAL_FALLBACK_KEY =
  "__wbr_selection_drag_hint_state__";
export const SELECTION_DRAG_HINT_MAX_VIEWS = 3;
export const SELECTION_DRAG_HINT_AUTO_HIDE_MS = 5000;

export interface SelectionDragHintState {
  usedDrag?: boolean;
  dismissed?: boolean;
  seenCount?: number;
}

/**
 * 判断是否仍应展示首次拖拽框选轻引导：
 * 使用过一次拖拽框选、主动关闭或累计展示满 3 次后永久静默。
 */
export function shouldShowSelectionDragHint(
  state: SelectionDragHintState | undefined
): boolean {
  if (!state) return true;
  if (state.usedDrag === true || state.dismissed === true) return false;
  return (state.seenCount ?? 0) < SELECTION_DRAG_HINT_MAX_VIEWS;
}

export function nextSelectionDragHintStateOnShow(
  state: SelectionDragHintState | undefined
): SelectionDragHintState {
  return {
    ...state,
    seenCount: (state?.seenCount ?? 0) + 1,
  };
}

export function nextSelectionDragHintStateOnUsedDrag(
  state: SelectionDragHintState | undefined
): SelectionDragHintState {
  return {
    ...state,
    usedDrag: true,
  };
}

export function nextSelectionDragHintStateOnDismiss(
  state: SelectionDragHintState | undefined
): SelectionDragHintState {
  return {
    ...state,
    dismissed: true,
  };
}

function sanitizeStoredState(raw: unknown): SelectionDragHintState {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const state: SelectionDragHintState = {};
  if (typeof obj.usedDrag === "boolean") state.usedDrag = obj.usedDrag;
  if (typeof obj.dismissed === "boolean") state.dismissed = obj.dismissed;
  if (typeof obj.seenCount === "number" && Number.isFinite(obj.seenCount)) {
    state.seenCount = obj.seenCount;
  }
  return state;
}

export async function readSelectionDragHintState(): Promise<SelectionDragHintState> {
  try {
    if (
      typeof chrome !== "undefined" &&
      typeof chrome.storage?.local?.get === "function"
    ) {
      const stored = (await chrome.storage.local.get([
        SELECTION_DRAG_HINT_STORAGE_KEY,
      ])) as Record<string, unknown> | undefined;
      return sanitizeStoredState(stored?.[SELECTION_DRAG_HINT_STORAGE_KEY]);
    }
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(SELECTION_DRAG_HINT_LOCAL_FALLBACK_KEY);
      if (!raw) return {};
      return sanitizeStoredState(JSON.parse(raw));
    }
  } catch {
    // 忽略存储读取或解析异常，安全降级为空状态
  }
  return {};
}

export async function writeSelectionDragHintState(
  state: SelectionDragHintState
): Promise<void> {
  try {
    if (
      typeof chrome !== "undefined" &&
      typeof chrome.storage?.local?.set === "function"
    ) {
      await chrome.storage.local.set({
        [SELECTION_DRAG_HINT_STORAGE_KEY]: state,
      });
      return;
    }
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(
        SELECTION_DRAG_HINT_LOCAL_FALLBACK_KEY,
        JSON.stringify(state)
      );
    }
  } catch {
    // 忽略存储写入失败
  }
}
