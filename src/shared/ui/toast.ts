export type ToastTone = "normal" | "success" | "error" | "loading";

export interface BuildToastOptions {
  isMac?: boolean | null;
}

const KBD_STYLE =
  "display:inline-flex!important;align-items:center!important;justify-content:center!important;padding:0 4px!important;height:15px!important;font-size:10px!important;font-family:inherit!important;font-weight:600!important;line-height:1!important;color:#4e5969!important;background:#f2f3f5!important;border:1px solid #e5e6eb!important;border-radius:4px!important;box-shadow:0 1px 0 rgba(0,0,0,0.05)!important;vertical-align:-1px!important;margin:0 2px!important;";

const ACTION_SLOT_STYLE =
  "display:inline-flex!important;align-items:center!important;align-self:center!important;flex-shrink:0!important;margin-left:4px!important;";

export const FLOATING_TOAST_BASE_CSS = `
  position: fixed !important;
  top: 16px !important;
  left: 50% !important;
  transform: translateX(-50%) translateY(-10px) !important;
  z-index: 2147483647 !important;
  width: max-content !important;
  max-width: calc(100vw - 24px) !important;
  box-sizing: border-box !important;
  background: #ffffff !important;
  -webkit-backdrop-filter: blur(16px) !important;
  backdrop-filter: blur(16px) !important;
  border: 1px solid rgba(0, 0, 0, 0.08) !important;
  color: #1d2129 !important;
  padding: 10px 14px !important;
  border-radius: 10px !important;
  font-size: 13.5px !important;
  font-weight: 500 !important;
  box-shadow: 0 16px 42px -6px rgba(0, 0, 0, 0.18), 0 6px 16px -2px rgba(0, 0, 0, 0.08), 0 0 0 1px rgba(0, 0, 0, 0.04) !important;
  display: flex !important;
  align-items: center !important;
  flex-wrap: wrap !important;
  word-break: break-word !important;
  gap: 10px !important;
  transition: opacity 0.2s cubic-bezier(0.34, 1.56, 0.64, 1), transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1) !important;
  opacity: 0 !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
`;

/**
 * 探测当前运行环境是否为 macOS；无法判断（如无浏览器平台信息的 Node 环境）时返回 null。
 */
export function detectToastIsMac(): boolean | null {
  if (typeof navigator === "undefined") return null;
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform =
    nav.userAgentData?.platform || nav.platform || nav.userAgent || "";
  if (!platform || /^Node\.js/i.test(platform)) return null;
  if (/(Mac|iPhone|iPod|iPad)/i.test(platform)) return true;
  if (/(Win|Linux|X11|CrOS|Android)/i.test(platform)) return false;
  return null;
}

/**
 * 根据宿主平台将粘贴快捷键归一化为 ⌘V 或 Ctrl+V；平台未知时保留原文本。
 */
export function resolvePasteShortcut(
  matched: string,
  isMac: boolean | null = detectToastIsMac()
): string {
  if (isMac === null) return matched;
  return isMac ? "⌘V" : "Ctrl+V";
}

/**
 * 将文本中的快捷键（⌘V / Ctrl+V）替换为内联 <kbd> 样式标签，并按宿主平台归一化按键符号。
 */
export function formatShortcutKbdHtml(
  text: string,
  isMac: boolean | null = detectToastIsMac()
): string {
  return text.replace(
    /(⌘V|Ctrl\+V)/g,
    (matched) =>
      `<kbd style="${KBD_STYLE}">${resolvePasteShortcut(matched, isMac)}</kbd>`
  );
}

/**
 * 构建统一的 Toast 内部 HTML（含状态图标、单/双行标题描述拆分、右侧独立操作槽位）。
 */
export function buildToastInnerHtml(
  message: string,
  tone: ToastTone = "normal",
  actionHtml = "",
  options?: BuildToastOptions
): string {
  const isMac =
    options?.isMac !== undefined ? options.isMac : detectToastIsMac();
  const isDualLine = message.includes("\n");
  const actionSlotHtml = actionHtml
    ? `<div data-wbr-toast-action-slot="true" style="${ACTION_SLOT_STYLE}">${actionHtml}</div>`
    : "";

  let iconHtml = "";
  if (tone === "loading") {
    iconHtml = `<span style="display:inline-block!important;width:14px!important;height:14px!important;border:2px solid rgba(0,122,255,0.25)!important;border-top-color:#007aff!important;border-radius:50%!important;animation:wbr-screenshot-spin 0.8s linear infinite!important;flex-shrink:0!important;align-self:center!important;"></span>`;
  } else if (tone === "error") {
    iconHtml = `<span style="display:inline-flex!important;align-items:center!important;justify-content:center!important;width:18px!important;height:18px!important;border-radius:9999px!important;background:#ffece8!important;color:#d5484c!important;font-size:12px!important;font-weight:700!important;line-height:1!important;flex-shrink:0!important;align-self:center!important;">!</span>`;
  } else {
    iconHtml = `<span style="display:inline-flex!important;align-items:center!important;justify-content:center!important;width:18px!important;height:18px!important;border-radius:9999px!important;background:#e8ffea!important;color:#00b42a!important;flex-shrink:0!important;align-self:center!important;"><svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true" style="display:block!important;"><path d="M2.5 6.2L4.9 8.6L9.5 3.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
  }

  if (isDualLine) {
    const [title, primaryDesc = "", ...extraLines] = message.split("\n");
    const descHtml = formatShortcutKbdHtml(primaryDesc, isMac);
    const extraLinesHtml = extraLines
      .filter((line) => line.length > 0)
      .map((line, idx) => {
        const extraSpacing =
          idx === 0
            ? "margin-top:8px!important;padding-top:6px!important;border-top:1px solid rgba(0,0,0,0.06)!important;"
            : "margin-top:2px!important;";
        return `<div style="font-size:11.5px!important;font-weight:400!important;color:#86909c!important;line-height:1.4!important;max-width:100%!important;width:100%!important;word-break:break-word!important;${extraSpacing}">${formatShortcutKbdHtml(line, isMac)}</div>`;
      })
      .join("");
    return `
      <div style="display:flex!important;flex-direction:column!important;align-items:flex-start!important;text-align:left!important;min-width:0!important;flex:1 1 auto!important;max-width:100%!important;">
        <div style="display:flex!important;align-items:center!important;flex-wrap:wrap!important;gap:10px!important;width:100%!important;max-width:100%!important;">
          ${iconHtml}
          <div style="display:flex!important;flex-direction:column!important;gap:2px!important;align-items:flex-start!important;min-width:0!important;flex:1 1 auto!important;max-width:100%!important;">
            <div style="font-size:13.5px!important;font-weight:600!important;color:#1d2129!important;line-height:1.35!important;max-width:100%!important;word-break:break-word!important;">${title}</div>
            <div style="font-size:12px!important;font-weight:400!important;color:#86909c!important;line-height:1.35!important;max-width:100%!important;word-break:break-word!important;">${descHtml}</div>
          </div>
          ${actionSlotHtml}
        </div>
        ${extraLinesHtml}
      </div>
    `;
  }

  const formattedMsg = formatShortcutKbdHtml(message, isMac);
  return `${iconHtml} <span style="line-height:1.4!important;min-width:0!important;flex:1 1 auto!important;max-width:100%!important;word-break:break-word!important;">${formattedMsg}</span>${actionSlotHtml}`;
}

export function animateToastIn(toast: HTMLElement): void {
  const rAF =
    typeof requestAnimationFrame === "function"
      ? (fn: FrameRequestCallback) => requestAnimationFrame(fn)
      : (fn: FrameRequestCallback) => setTimeout(fn, 0);
  rAF(() => {
    toast.style.opacity = "1";
    toast.style.transform = "translateX(-50%) translateY(0)";
  });
}

export function animateToastOutAndRemove(toast: HTMLElement): void {
  toast.style.opacity = "0";
  toast.style.transform = "translateX(-50%) translateY(-10px)";
  setTimeout(() => toast.remove(), 200);
}
