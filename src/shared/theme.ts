/**
 * 扩展与离线报告共用的视觉皮肤管理（Classic 默认瓷白 / Sunset 落日柔雾 / Neko 猫猫手账）
 */

export type ThemeId = "classic" | "sunset" | "neko";

export const THEME_IDS: readonly ThemeId[] = ["classic", "sunset", "neko"];

export const DEFAULT_THEME: ThemeId = "classic";

export const THEME_CACHE_KEY = "bug-lens-theme-cache";

const APP_SETTINGS_STORAGE_KEY = "app-settings";

/**
 * 归一化皮肤标识，仅显式为 "sunset" 或 "neko" 时返回对应皮肤，其余兜底返回 "classic"
 */
export function normalizeTheme(raw?: unknown): ThemeId {
  if (raw === "sunset" || raw === "neko") {
    return raw;
  }
  return DEFAULT_THEME;
}

/**
 * 将皮肤应用到目标根节点，并尝试写入 localStorage 缓存以消除首屏闪烁
 */
export function applyTheme(theme: ThemeId, root?: HTMLElement | null): ThemeId {
  const normalized = normalizeTheme(theme);
  const target =
    root ?? (typeof document !== "undefined" ? document.documentElement : null);

  if (target) {
    if (normalized !== DEFAULT_THEME) {
      target.setAttribute("data-theme", normalized);
    } else {
      target.removeAttribute("data-theme");
    }
  }

  try {
    if (
      typeof localStorage !== "undefined" &&
      typeof localStorage.setItem === "function"
    ) {
      localStorage.setItem(THEME_CACHE_KEY, normalized);
    }
  } catch {
    // 忽略无 localStorage 或受限环境异常
  }

  return normalized;
}

/**
 * 同步读取 localStorage 中的皮肤缓存并应用到目标根节点
 */
export function applyCachedTheme(root?: HTMLElement | null): ThemeId {
  let cached: string | null = null;
  try {
    if (
      typeof localStorage !== "undefined" &&
      typeof localStorage.getItem === "function"
    ) {
      cached = localStorage.getItem(THEME_CACHE_KEY);
    }
  } catch {
    // 忽略无 localStorage 或受限环境异常
  }
  return applyTheme(normalizeTheme(cached), root);
}

/**
 * 从全局设置异步加载皮肤偏好并应用到目标根节点
 * 采用动态导入避免与 settings.ts 顶层常量求值发生循环初始化依赖
 */
export async function initThemePreference(
  root?: HTMLElement | null
): Promise<ThemeId> {
  try {
    const { loadAppSettings } = await import("./settings");
    const settings = await loadAppSettings();
    return applyTheme(settings.workflow.theme, root);
  } catch {
    return applyTheme(DEFAULT_THEME, root);
  }
}

/**
 * 监听 chrome.storage.local 中 app-settings 的变更，实现跨页面皮肤热同步
 */
export function subscribeThemeChanges(
  onChange?: (theme: ThemeId) => void,
  root?: HTMLElement | null
): () => void {
  if (
    typeof chrome === "undefined" ||
    !chrome.storage?.onChanged ||
    typeof chrome.storage.onChanged.addListener !== "function"
  ) {
    return () => {};
  }

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ) => {
    if (
      areaName !== "local" ||
      !Object.prototype.hasOwnProperty.call(changes, APP_SETTINGS_STORAGE_KEY)
    ) {
      return;
    }

    const nextRaw = (
      changes[APP_SETTINGS_STORAGE_KEY]?.newValue as
        { workflow?: { theme?: unknown } } | undefined
    )?.workflow?.theme;
    const nextTheme = normalizeTheme(nextRaw);
    applyTheme(nextTheme, root);
    onChange?.(nextTheme);
  };

  try {
    chrome.storage.onChanged.addListener(listener);
  } catch {
    return () => {};
  }

  return () => {
    try {
      chrome.storage.onChanged.removeListener(listener);
    } catch {
      // 忽略取消订阅异常
    }
  };
}
