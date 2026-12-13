export interface UrlDisplay {
  /** 展示文本：`host + pathname`，query/hash 折叠；无法解析或无 query 时与原串一致 */
  short: string;
  full: string;
  collapsed: boolean;
}

const COLLAPSIBLE_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * 将 URL 转为展示用的缩略形式。仅用于界面展示，不改变存储与导出数据。
 * 仅处理 http(s)；其余协议（data:/blob:/about: 等）与非法 URL 原样返回。
 */
export function formatUrlForDisplay(raw: string): UrlDisplay {
  const full = raw ?? "";
  let parsed: URL;
  try {
    parsed = new URL(full);
  } catch {
    return { short: full, full, collapsed: false };
  }
  if (!COLLAPSIBLE_PROTOCOLS.has(parsed.protocol)) {
    return { short: full, full, collapsed: false };
  }

  let paramCount = 0;
  parsed.searchParams.forEach(() => {
    paramCount += 1;
  });
  const hasHash = parsed.hash.length > 1;
  if (paramCount === 0 && !hasHash) {
    return { short: full, full, collapsed: false };
  }

  const suffix = paramCount > 0 ? `?…(${paramCount})` : "";
  return {
    short: `${parsed.host}${parsed.pathname}${suffix}${hasHash ? "#…" : ""}`,
    full,
    collapsed: true,
  };
}
