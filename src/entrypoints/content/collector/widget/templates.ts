import { t } from "../../../../shared/i18n.ts";
import { escapeHtml } from "../../../../shared/html-escape.ts";

export type DockEdge = "left" | "right";

export type WidgetStatusBadge = {
  color: string;
  pulsing: boolean;
  text: string;
  textColor: string;
};

export interface WidgetContext {
  container?: HTMLDivElement;
  renderRoot?: ParentNode;
  isMobileMode: boolean;
  isSaving: boolean;
  isClosing: boolean;
  isSuppressed: boolean;
  isSelectingIssue: boolean;
  isConfirmingDiscard: boolean;
  isDragging: boolean;
  isDesktopDocked: boolean;
  desktopDockEdge: DockEdge;
  desktopDockYRatio: number;
  mobileEdge: DockEdge;
  mobileYRatio: number;
  shortcutKeyText: string;
  stopShortcutKeyText: string;
  currentHealthMessage?: string;
  currentStatusBadge?: WidgetStatusBadge;
  getSessionId(): string | undefined;
  getFormattedTimerText(): string;
  onStop(mode: "ai" | "ticket", ts: number, epochMs: number): void;
  onMarkIssue(anchor?: { x: number; y: number }): void;
  onDiscard(): void;
  startDiscardConfirm(): void;
  resetDiscardConfirm(): void;
}

export const clamp = (v: number, min: number, max: number) =>
  Math.min(Math.max(min, v), max);

export const DESKTOP_SAVING_WIDTH_MIN = 224;
export const DESKTOP_SAVING_WIDTH_MAX = 256;
export const DESKTOP_FLUID_MIN_VW = 1280;
export const DESKTOP_FLUID_MAX_VW = 2560;

/**
 * 计算桌面视口宽度对应的保存态胶囊目标宽度，与 CSS `--wbr-saving-w` 的
 * `clamp(224px, calc(192px + 2.5vw), 256px)` 同源。
 */
export function resolveDesktopSavingWidthPx(viewportWidth?: number): number {
  const vw =
    typeof viewportWidth === "number" &&
    Number.isFinite(viewportWidth) &&
    viewportWidth > 0
      ? viewportWidth
      : typeof window !== "undefined" &&
          typeof window.innerWidth === "number" &&
          Number.isFinite(window.innerWidth) &&
          window.innerWidth > 0
        ? window.innerWidth
        : typeof document !== "undefined" &&
            typeof document.documentElement?.clientWidth === "number" &&
            document.documentElement.clientWidth > 0
          ? document.documentElement.clientWidth
          : 1920;
  return Math.round(
    clamp(192 + vw * 0.025, DESKTOP_SAVING_WIDTH_MIN, DESKTOP_SAVING_WIDTH_MAX)
  );
}

export function setBoxPos(
  el: HTMLElement,
  pos: Partial<Record<"top" | "right" | "bottom" | "left", string>>
): void {
  for (const [k, v] of Object.entries(pos))
    if (v !== undefined) el.style.setProperty(k, v);
}

/** 挂载 Open Shadow DOM；测试环境 DOM mock 无 attachShadow 时优雅降级为直写 host */
export function mountShadowOrFallback(
  host: HTMLElement,
  html: string
): ParentNode {
  if (typeof host.attachShadow === "function") {
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = html;
    return shadow;
  }
  host.innerHTML = html;
  return host;
}

export function createOverlayHost(
  id: string,
  html: string,
  attrs?: Record<string, string>
): { host: HTMLDivElement; root: ParentNode } {
  const host = document.createElement("div");
  host.id = id;
  host.className = id;
  host.setAttribute("data-wbr-ignore", "true");
  if (attrs)
    for (const [k, v] of Object.entries(attrs)) host.setAttribute(k, v);
  return { host, root: mountShadowOrFallback(host, html) };
}

export function getMobileDockIcon(edge: DockEdge): string {
  const d =
    edge === "right"
      ? "M2 3v10M14 8H6M9 5l-3 3 3 3"
      : "M14 3v10M2 8h8M7 5l3 3-3 3";
  return `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;pointer-events:none;"><path d="${d}"/></svg>`;
}

export function buildBubbleGuideHtml(
  isMobileMode: boolean,
  shortcutKeyText: string
): string {
  const kbd = `<kbd class="__wbr_kbd__">${shortcutKeyText}</kbd>`;
  const raw = isMobileMode
    ? t("widgetMobileGuideTip", [shortcutKeyText])
    : t("widgetBubbleGuide", ["__SHORTCUT_PLACEHOLDER__"]);
  const token = isMobileMode ? shortcutKeyText : "__SHORTCUT_PLACEHOLDER__";
  return raw.includes(token) ? raw.replace(token, kbd) : raw;
}

const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
const HOST_BASE = `all:initial;position:fixed !important;z-index:2147483647 !important;box-sizing:border-box;font-family:${FONT};user-select:none;`;
const GLASS = `backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,0.16);color:#fff;box-sizing:border-box;`;

const ISSUE_BTN_ICON = `<svg class="__wbr_btn_icon__" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.5V4a1.5 1.5 0 0 1 1.5-1.5h1.5M10.5 2.5H12A1.5 1.5 0 0 1 13.5 4v1.5M13.5 10.5V12a1.5 1.5 0 0 1-1.5 1.5h-1.5M5.5 13.5H4A1.5 1.5 0 0 1 2.5 12v-1.5"/><circle cx="8" cy="8" r="2"/></svg>`;
const TICKET_BTN_ICON = `<svg class="__wbr_btn_icon__" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2L7.2 8.8"/><path d="M14 2l-4.2 12-2.6-5.2L2 6.2 14 2z"/></svg>`;
const STOP_BTN_ICON = `<svg class="__wbr_stop_icon__" width="9" height="9" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><rect x="1" y="1" width="8" height="8" rx="1.8"/></svg>`;
const DISCARD_BTN_ICON = `<svg class="__wbr_btn_icon__" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M6.2 4.5V3.3c0-.44.36-.8.8-.8h2c.44 0 .8.36.8.8v1.2M4.5 4.5l.6 8.1c.05.51.48.9 1 .9h3.8c.52 0 .95-.39 1-.9l.6-8.1"/></svg>`;
const DOCK_BTN_ICON = `<svg class="__wbr_dock_icon__" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3v10"/><path d="M3 8h7.2"/><path d="M7.6 5.4 10.2 8 7.6 10.6"/></svg>`;

export function buildSavingContentHtml(params: {
  kind: "export" | "discard";
  label: string;
  percent?: number;
  done?: boolean;
}): string {
  const label = escapeHtml(params.label);
  if (params.kind === "discard") {
    return `<span class="__wbr_spinner __wbr_discard_pulse__" aria-hidden="true"></span><span class="__wbr_saving_label__ __wbr_discard_label__">${label}</span>`;
  }

  const rawPercent = params.done ? 100 : (params.percent ?? 12);
  const percent = Number.isFinite(rawPercent)
    ? clamp(Math.round(rawPercent), 0, 100)
    : 12;
  return `<span class="__wbr_spinner __wbr_saving_orb__" aria-hidden="true"></span><span class="__wbr_saving_text_wrap__"><span class="__wbr_saving_label__ __wbr_stage_roll__">${label}</span></span><span class="__wbr_saving_track__" aria-hidden="true"><span class="__wbr_saving_track_fill__"></span></span><span class="__wbr_saving_pct__">${percent}%</span>`;
}

export function buildWidgetRootHtml(params: {
  shortcutKeyText: string;
  stopShortcutKeyText: string;
}): string {
  const { shortcutKeyText, stopShortcutKeyText } = params;
  return `<style>
@property --wbr-border-angle{syntax:"<angle>";inherits:false;initial-value:0deg;}
@property --wbr-save-position{syntax:"<percentage>";inherits:true;initial-value:12%;}
@property --wbr-saving-w{syntax:"<length>";inherits:true;initial-value:240px;}
:host{${HOST_BASE}bottom:24px;right:24px;display:block !important;max-width:calc(100vw - 16px);}
:host(:not([data-layout="mobile"])){--wbr-shell-h:clamp(34px,calc(30px + 0.3125vw),38px);--wbr-shell-py:3px;--wbr-shell-pl:clamp(8px,calc(4px + 0.3125vw),12px);--wbr-shell-gap:clamp(5px,calc(3px + 0.15625vw),7px);--wbr-btn-h:calc(var(--wbr-shell-h) - var(--wbr-shell-py) * 2 - 2px);--wbr-font-size:clamp(11px,calc(10px + 0.078125vw),12px);--wbr-btn-px:clamp(6px,calc(4px + 0.15625vw),8px);--wbr-stop-px:clamp(9px,calc(7px + 0.15625vw),11px);--wbr-discard-px:clamp(7px,calc(5px + 0.15625vw),9px);--wbr-discard-confirm-px:clamp(8px,calc(6px + 0.15625vw),10px);--wbr-btn-gap:clamp(3.5px,calc(2.5px + 0.078125vw),4.5px);--wbr-group-gap:clamp(1.5px,calc(0.5px + 0.078125vw),2.5px);--wbr-icon-size:clamp(11px,calc(9px + 0.15625vw),13px);--wbr-stop-icon-size:clamp(8.5px,calc(7.5px + 0.078125vw),9.5px);--wbr-dot-size:clamp(7.5px,calc(6.5px + 0.078125vw),8.5px);--wbr-handle-font:clamp(12px,calc(10px + 0.15625vw),14px);--wbr-divider-h:clamp(13px,calc(11px + 0.15625vw),15px);--wbr-kbd-h:clamp(14px,calc(12px + 0.15625vw),16px);--wbr-kbd-px:clamp(3.5px,calc(2.5px + 0.078125vw),4.5px);--wbr-kbd-font:clamp(9px,calc(8px + 0.078125vw),10px);--wbr-rec-font:clamp(10.5px,calc(9.5px + 0.078125vw),11.5px);--wbr-saving-w:clamp(224px,calc(192px + 2.5vw),256px);--wbr-saving-px:clamp(11px,calc(9px + 0.15625vw),13px);--wbr-saving-label-font:clamp(11.5px,calc(10.5px + 0.078125vw),12.5px);--wbr-saving-pct-font:clamp(10px,calc(9px + 0.078125vw),11px);--wbr-health-max-w:clamp(160px,calc(120px + 3.125vw),200px);}
:host([data-layout="mobile"][data-wbr-edge="right"]),:host([data-layout="mobile"]:not([data-wbr-edge="left"])){right:0;left:auto;}
:host([data-layout="mobile"][data-wbr-edge="left"]){left:0;right:auto;}
:host([data-layout="mobile"][data-wbr-suppressed="true"]){display:none !important;}
:host([data-wbr-capture-hidden="true"]){display:none !important;}
:host(.__wbr_saving__),:host(.__wbr_closing__){pointer-events:none;}
.wbr-shell{${GLASS}position:relative;display:flex;align-items:center;font:12px/1 ${FONT};overflow:hidden;transform-origin:center center;}
:host(:not([data-layout="mobile"])) .wbr-shell{gap:var(--wbr-shell-gap);height:var(--wbr-shell-h);padding:var(--wbr-shell-py) var(--wbr-shell-py) var(--wbr-shell-py) var(--wbr-shell-pl);background:rgba(17,20,26,0.90);backdrop-filter:blur(20px) saturate(160%);-webkit-backdrop-filter:blur(20px) saturate(160%);border:1px solid rgba(255,255,255,0.13);border-radius:9999px;box-shadow:0 6px 16px rgba(0,0,0,0.26),0 1px 4px rgba(0,0,0,0.16),inset 0 1px 0 rgba(255,255,255,0.10);transition:opacity .22s ease,box-shadow .26s ease,border-color .26s ease,transform .22s cubic-bezier(.22,1,.36,1),filter .22s ease;}
:host(.__wbr_saving_morph__) .wbr-shell{transition:width .34s cubic-bezier(.22,1,.36,1),opacity .22s ease,box-shadow .28s ease,border-color .28s ease,transform .22s cubic-bezier(.22,1,.36,1),filter .22s ease;will-change:width;}
:host(:not([data-layout="mobile"]).__wbr_saving__) .wbr-shell{width:var(--wbr-saving-w);height:var(--wbr-shell-h);min-width:var(--wbr-saving-w);max-width:var(--wbr-saving-w);padding:0 var(--wbr-saving-px);gap:0;justify-content:flex-end;background:rgba(17,20,26,0.92);border-radius:9999px;border-color:rgba(129,140,248,0.28);box-shadow:0 8px 24px rgba(0,0,0,0.32),0 8px 24px rgba(56,189,248,0.14),0 0 0 1px rgba(56,189,248,0.08),inset 0 1px 0 rgba(255,255,255,0.12);}
:host(:not([data-layout="mobile"]).__wbr_saving__[data-wbr-saving-done="true"]) .wbr-shell{border-color:rgba(52,211,153,0.42);box-shadow:0 8px 24px rgba(0,0,0,0.32),0 0 14px rgba(52,211,153,0.16),inset 0 1px 0 rgba(255,255,255,0.14);}
:host(:not([data-layout="mobile"]).__wbr_saving__[data-wbr-saving-kind="discard"]) .wbr-shell{width:var(--wbr-saving-w);min-width:var(--wbr-saving-w);max-width:var(--wbr-saving-w);border-color:rgba(255,255,255,0.13);}
:host(:not([data-layout="mobile"]).__wbr_saving__.__wbr_saving_morph__) .wbr-shell{min-width:0;max-width:none;}
:host(.__wbr_closing__) .wbr-shell{opacity:0;filter:blur(2px);transform:scale(.94);}
.__wbr_drag_handle,.__wbr_dot,[data-wbr-rec-tag],.__wbr_btn_group,.__wbr_divider__,.__wbr_mobile_arrow__{transition:opacity .11s ease-out,transform .12s cubic-bezier(.4,0,1,1),filter .11s ease-out;}
:host(.__wbr_saving__) .__wbr_drag_handle,:host(.__wbr_saving__) .__wbr_dot,:host(.__wbr_saving__) [data-wbr-rec-tag],:host(.__wbr_saving__) .__wbr_btn_group,:host(.__wbr_saving__) .__wbr_divider__, :host(.__wbr_saving__) .__wbr_mobile_arrow__{opacity:0;filter:blur(4px);transform:translateX(6px) scale(.94);pointer-events:none;}
:host([data-layout="mobile"]) .__wbr_drag_handle,:host([data-layout="mobile"]) [data-wbr-rec-tag],:host([data-layout="mobile"]) .__wbr_btn_group,:host([data-layout="mobile"]) .__wbr_divider__,:host(:not([data-layout="mobile"])) .__wbr_mobile_arrow__,:host([data-layout="mobile"].__wbr_saving__) .__wbr_mobile_arrow__,:host([data-layout="mobile"].__wbr_saving__) .__wbr_dot{display:none;}
:host([data-layout="mobile"]) .wbr-shell{min-width:68px;max-width:80px;height:32px;padding:4px 8px;justify-content:center;gap:5px;background:rgba(20,24,31,0.88);box-shadow:0 4px 16px rgba(0,0,0,0.32);font-size:11px;cursor:grab;touch-action:none;border-radius:16px 0 0 16px;border-right:none;transition:height .32s cubic-bezier(.25,1,.5,1),border-radius .32s cubic-bezier(.25,1,.5,1),padding .32s cubic-bezier(.25,1,.5,1),background .32s ease,box-shadow .32s ease,opacity .25s cubic-bezier(.4,0,.2,1),transform .25s cubic-bezier(.4,0,.2,1);}
:host([data-layout="mobile"][data-wbr-edge="left"]) .wbr-shell{border-radius:0 16px 16px 0;border-right:1px solid rgba(255,255,255,0.16);border-left:none;}
:host(:not([data-layout="mobile"]).__wbr_idle_dim__) .wbr-shell{opacity:.62;box-shadow:0 4px 14px rgba(0,0,0,0.18),inset 0 1px 0 rgba(255,255,255,0.08);}
:host(:not([data-layout="mobile"]).__wbr_idle_dim__) .wbr-shell:hover{opacity:1;border-color:rgba(255,255,255,0.22);box-shadow:0 6px 16px rgba(0,0,0,0.26),0 1px 4px rgba(0,0,0,0.16),inset 0 1px 0 rgba(255,255,255,0.10);}
:host([data-layout="mobile"].__wbr_idle_dim__) .wbr-shell{opacity:.78;}
:host([data-layout="mobile"].__wbr_idle_dim__) .wbr-shell:hover,:host([data-layout="mobile"].__wbr_idle_dim__) .wbr-shell:active{opacity:1;}
:host([data-layout="mobile"].__wbr_saving__) .wbr-shell{width:88px;min-width:80px;max-width:96px;height:32px;padding:4px 8px;border-color:rgba(255,255,255,0.2);cursor:default;}
:host([data-layout="mobile"].__wbr_saving__) #__wbr_timer_display__{padding:0 8px;animation-delay:.04s;}
:host([data-layout="mobile"].__wbr_saving__) .__wbr_saving_text_wrap__, :host([data-layout="mobile"].__wbr_saving__) .__wbr_saving_front__{display:none;}
:host(.__wbr_saving__:not([data-wbr-saving-kind="discard"])) .__wbr_saving_fill__{display:block;position:absolute;inset:0;pointer-events:none;border-radius:0;background:linear-gradient(90deg,rgba(56,189,248,0.13) 0%,rgba(129,140,248,0.22) 80%,rgba(196,181,253,0.30) 100%);-webkit-mask-image:linear-gradient(90deg,#000 0%,#000 calc(var(--wbr-save-position,12%) - 48px),transparent var(--wbr-save-position,12%));mask-image:linear-gradient(90deg,#000 0%,#000 calc(var(--wbr-save-position,12%) - 48px),transparent var(--wbr-save-position,12%));transition:background .28s ease,opacity .22s ease;}
:host(.__wbr_saving__:not([data-wbr-saving-kind="discard"])) .__wbr_saving_front__{display:block;position:absolute;top:-4px;bottom:-4px;left:calc(var(--wbr-save-position,12%) - 16px);width:32px;pointer-events:none;border-radius:50%;background:radial-gradient(ellipse at center,rgba(224,242,254,0.30),rgba(129,140,248,0.13) 42%,transparent 72%);filter:blur(3px);transition:left .18s ease-out,opacity .22s ease;animation:wbr-saving-edge-pulse 2.6s ease-in-out infinite;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_fill__{background:linear-gradient(90deg,rgba(52,211,153,0.15) 0%,rgba(16,185,129,0.24) 100%);animation:wbr-fill-settle .42s .16s ease-out both;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_front__{opacity:0;animation:none;}
:host(.__wbr_saving__) #__wbr_timer_display__{position:absolute;inset:0;z-index:1;display:flex;align-items:center;width:auto;padding:0 var(--wbr-saving-px,12px);font-family:${FONT};animation:wbr-saving-content-in .22s cubic-bezier(.22,1,.36,1) .10s both;}
.__wbr_saving_fill__{display:none;}
.__wbr_saving_front__{display:none;}
.__wbr_spinner.__wbr_saving_orb__{display:block;position:relative;width:8px;height:8px;border:0;border-radius:50%;margin:0 8px 0 0;flex-shrink:0;background:conic-gradient(#38bdf8,#818cf8,#38bdf8);box-shadow:0 0 6px rgba(56,189,248,0.46);animation:wbr-orb-spin 3s linear infinite;transform-origin:center;transition:background .2s ease,box-shadow .2s ease;}
.__wbr_saving_orb__::after{content:"";position:absolute;left:1.5px;top:2px;width:4px;height:2px;border-left:1.2px solid #052e24;border-bottom:1.2px solid #052e24;opacity:0;transform:rotate(-45deg) scale(.55);transform-origin:center;}
.__wbr_saving_orb__::before{content:"";position:absolute;inset:-3px;border-radius:50%;background:radial-gradient(circle,rgba(56,189,248,0.24),transparent 70%);animation:wbr-orb-halo-in .28s cubic-bezier(.22,1,.36,1) .10s both;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_spinner.__wbr_saving_orb__{background:#34d399;box-shadow:0 0 0 1px rgba(52,211,153,0.18),0 0 10px rgba(52,211,153,0.32);animation:wbr-orb-done .32s cubic-bezier(.22,1,.36,1) both;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_orb__::after{opacity:1;animation:wbr-orb-check .22s cubic-bezier(.22,1,.36,1) .16s both;}
.__wbr_saving_text_wrap__{display:block;min-width:0;overflow:hidden;flex:1 1 auto;}
.__wbr_saving_label__{display:block;overflow:hidden;font-size:var(--wbr-saving-label-font,12px);font-weight:500;line-height:1.2;letter-spacing:.01em;white-space:nowrap;text-overflow:ellipsis;color:transparent;-webkit-text-fill-color:transparent;background:linear-gradient(100deg,#f1f5f9 0%,#f1f5f9 44%,rgba(255,255,255,0.72) 50%,#f1f5f9 56%,#f1f5f9 100%);background-size:240% 100%;-webkit-background-clip:text;background-clip:text;animation:wbr-label-shimmer 2.8s linear infinite;}
.__wbr_saving_label__.__wbr_stage_roll__{animation:wbr-label-shimmer 2.8s linear infinite,wbr-stage-in .22s cubic-bezier(.22,1,.36,1);}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_label__{color:#d1fae5;-webkit-text-fill-color:#d1fae5;background:none;animation:wbr-stage-in .22s cubic-bezier(.22,1,.36,1);}
.__wbr_saving_pct__{margin-left:auto;min-width:30px;text-align:right;font:500 var(--wbr-saving-pct-font,10.5px)/1 ${MONO};font-variant-numeric:tabular-nums;color:rgba(255,255,255,0.55);flex-shrink:0;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_pct__{display:none;}
.__wbr_spinner.__wbr_discard_pulse__{display:block;position:relative;width:8px;height:8px;border:0;border-radius:50%;margin:0 8px 0 0;flex-shrink:0;background:#f87171;box-shadow:0 0 7px rgba(248,113,113,0.38);animation:wbr-discard-pulse 1.8s ease-in-out infinite;}
.__wbr_discard_pulse__::after{content:"";position:absolute;inset:-4px;border-radius:inherit;background:radial-gradient(circle,rgba(248,113,113,0.18),transparent 72%);animation:wbr-discard-ring 1.8s ease-out infinite;}
.__wbr_discard_label__{font-weight:500;color:#f1f5f9;-webkit-text-fill-color:#f1f5f9;background:none;animation:wbr-stage-in .22s cubic-bezier(.22,1,.36,1);}
.wbr-shell::after{content:"";position:absolute;inset:0;z-index:2;padding:1px;border-radius:inherit;pointer-events:none;opacity:0;background:conic-gradient(from var(--wbr-border-angle),transparent 0deg,transparent 286deg,rgba(52,211,153,0.16) 306deg,rgba(52,211,153,0.98) 330deg,rgba(52,211,153,0.16) 348deg,transparent 360deg);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .wbr-shell::after{animation:wbr-border-sweep .4s cubic-bezier(.22,1,.36,1) both;}
@keyframes wbr-spin{to{transform:rotate(360deg);}}
@keyframes wbr-pulse{0%{box-shadow:0 0 0 0 rgba(245,63,63,0.6);}70%{box-shadow:0 0 0 6px rgba(245,63,63,0);}100%{box-shadow:0 0 0 0 rgba(245,63,63,0);}}
@keyframes wbr-label-shimmer{0%{background-position:130% 0;}100%{background-position:-130% 0;}}
@keyframes wbr-stage-in{from{opacity:0;transform:translateY(5px);}to{opacity:1;transform:translateY(0);}}
@keyframes wbr-saving-content-in{from{opacity:0;transform:translateX(10px) scale(.97);filter:blur(2px);}to{opacity:1;transform:translateX(0) scale(1);filter:blur(0);}}
@keyframes wbr-orb-halo-in{from{opacity:0;transform:scale(1.65);}to{opacity:1;transform:scale(1);}}
@keyframes wbr-track-in{from{opacity:0;transform:scaleX(.35);}to{opacity:1;transform:scaleX(1);}}
@keyframes wbr-orb-spin{to{transform:rotate(360deg);}}
@keyframes wbr-orb-done{from{transform:scale(.6);}to{transform:scale(1);}}
@keyframes wbr-orb-check{from{opacity:0;transform:rotate(-45deg) scale(.55);}to{opacity:1;transform:rotate(-45deg) scale(1);}}
@keyframes wbr-fill-settle{from{opacity:.72;}to{opacity:.14;}}
@keyframes wbr-border-sweep{0%{--wbr-border-angle:0deg;opacity:0;}12%{opacity:1;}82%{opacity:1;}100%{--wbr-border-angle:360deg;opacity:0;}}
@keyframes wbr-saving-edge-pulse{0%,100%{opacity:.38;}50%{opacity:.82;}}
@keyframes wbr-discard-pulse{0%,100%{opacity:.72;transform:scale(.88);}50%{opacity:1;transform:scale(1);}}
@keyframes wbr-discard-ring{0%{opacity:.7;transform:scale(.6);}80%,100%{opacity:0;transform:scale(1.35);}}
.__wbr_spinner{display:inline-block;width:11px;height:11px;border:2px solid rgba(255,255,255,0.3);border-top-color:#fff;border-radius:50%;animation:wbr-spin .8s linear infinite;margin-right:6px;vertical-align:-1px;}
.__wbr_drag_handle{cursor:grab;display:flex;align-items:center;padding-right:2px;color:rgba(255,255,255,0.45);font-size:var(--wbr-handle-font,13px);letter-spacing:-2px;flex-shrink:0;touch-action:none;}
.__wbr_drag_handle:hover{color:rgba(255,255,255,0.9);}.__wbr_drag_handle:active{cursor:grabbing;}
.__wbr_dot{width:var(--wbr-dot-size,8px);height:var(--wbr-dot-size,8px);border-radius:50%;background:#f53f3f;display:inline-block;flex-shrink:0;animation:wbr-pulse 1.5s infinite;}
[data-wbr-rec-tag]{font-size:var(--wbr-rec-font,11px);font-weight:600;letter-spacing:.5px;color:#fff;flex-shrink:0;}[data-wbr-rec-tag][data-wbr-rec-idle="true"]{display:none;}
.__wbr_timer{font:600 var(--wbr-font-size,11.5px)/1 ${MONO};font-variant-numeric:tabular-nums;color:#e5e6eb;flex-shrink:0;}
.__wbr_mobile_arrow__{display:inline-block;font-size:13px;line-height:1;color:rgba(255,255,255,0.75);margin-left:1px;}
.__wbr_divider__{width:1px;height:var(--wbr-divider-h,14px);background:rgba(255,255,255,0.12);flex-shrink:0;margin:0 calc(var(--wbr-shell-gap,6px) * -0.5) 0 2px;}
.__wbr_btn_group{display:flex;align-items:center;gap:var(--wbr-group-gap,2px);white-space:nowrap;flex-shrink:0;}
#__wbr_health_msg__{font-size:var(--wbr-rec-font,11px);color:#ffc107;display:none;max-width:var(--wbr-health-max-w,180px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.__wbr_btn{display:inline-flex;align-items:center;justify-content:center;height:var(--wbr-btn-h,28px);padding:0 var(--wbr-btn-px,7px);border-radius:9999px;border:1px solid transparent;background:transparent;color:rgba(255,255,255,0.88);font:500 var(--wbr-font-size,11.5px)/1 ${FONT};gap:var(--wbr-btn-gap,4px);cursor:pointer;white-space:nowrap;flex-shrink:0;box-sizing:border-box;transition:background .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease,transform .1s ease;}
.__wbr_btn:active:not(:disabled){transform:scale(0.97);}
.__wbr_btn:focus-visible{outline:2px solid rgba(255,255,255,0.65);outline-offset:1px;}
.__wbr_btn:disabled{cursor:default;}
.__wbr_btn_icon__{width:var(--wbr-icon-size,12px);height:var(--wbr-icon-size,12px);flex-shrink:0;opacity:0.86;pointer-events:none;transition:color .15s ease,opacity .15s ease;}
#__wbr_issue_btn__,#__wbr_ticket_btn__{background:transparent;border-color:transparent;color:rgba(255,255,255,0.88);}
#__wbr_issue_btn__:hover:not(:disabled),#__wbr_ticket_btn__:hover:not(:disabled){background:rgba(255,255,255,0.12);color:#ffffff;}
#__wbr_issue_btn__ .__wbr_btn_icon__{color:#fbbf24;opacity:0.95;}
#__wbr_issue_btn__:hover .__wbr_btn_icon__{color:#fcd34d;opacity:1;}
#__wbr_ticket_btn__:hover .__wbr_btn_icon__{color:#60a5fa;opacity:1;}
#__wbr_issue_btn__:active:not(:disabled),#__wbr_ticket_btn__:active:not(:disabled){background:rgba(255,255,255,0.18);}
.__wbr_kbd_inline__{display:inline-flex;align-items:center;justify-content:center;height:var(--wbr-kbd-h,15px);padding:0 var(--wbr-kbd-px,4px);margin-left:1px;border-radius:3.5px;background:rgba(255,255,255,0.10);border:none;font:500 var(--wbr-kbd-font,9.5px)/1 ${MONO};color:rgba(255,255,255,0.68);}
#__wbr_stop_btn__{background:#ffffff;border-color:transparent;color:#111827;font-weight:600;padding:0 var(--wbr-stop-px,10px);margin-left:2px;box-shadow:0 1px 3px rgba(0,0,0,0.24);}
#__wbr_stop_btn__:hover{background:#f3f4f6;color:#030712;}
#__wbr_stop_btn__:active{background:#e5e7eb;}
#__wbr_stop_btn__ .__wbr_stop_icon__{width:var(--wbr-stop-icon-size,9px);height:var(--wbr-stop-icon-size,9px);color:#f53f3f;flex-shrink:0;pointer-events:none;}
#__wbr_discard_btn__{background:transparent;border-color:transparent;color:rgba(255,255,255,0.58);padding:0 var(--wbr-discard-px,8px);}
#__wbr_discard_btn__ .__wbr_btn_icon__{opacity:0.75;}
#__wbr_discard_btn__:hover{background:rgba(245,63,63,0.18);color:#ff8585;}
#__wbr_discard_btn__:hover .__wbr_btn_icon__{opacity:1;}
#__wbr_discard_btn__:active{background:rgba(245,63,63,0.30);color:#ffffff;}
#__wbr_discard_btn__.__wbr_confirming__{background:#f53f3f;color:#ffffff;font-weight:600;padding:0 var(--wbr-discard-confirm-px,9px);}
#__wbr_discard_btn__.__wbr_confirming__ .__wbr_btn_icon__{opacity:1;}
#__wbr_discard_btn__.__wbr_confirming__:hover{background:#f76565;}
@media (prefers-reduced-motion:reduce){:host(:not([data-layout="mobile"])) .wbr-shell,:host([data-layout="mobile"]) .wbr-shell,.__wbr_btn,.__wbr_drag_handle,.__wbr_dot,[data-wbr-rec-tag],.__wbr_btn_group,.__wbr_divider__,.__wbr_mobile_arrow__{transition:none;}.__wbr_btn:active:not(:disabled){transform:none;}.wbr-shell::after,.__wbr_saving_label__,.__wbr_saving_label__.__wbr_stage_roll__,.__wbr_saving_front__,.__wbr_saving_fill__,.__wbr_spinner.__wbr_saving_orb__,.__wbr_spinner.__wbr_discard_pulse__,.__wbr_discard_pulse__::after{animation:none;}:host(.__wbr_saving__) #__wbr_timer_display__{animation:none;opacity:1;filter:none;transform:none;}.__wbr_saving_label__{background:none;color:#f1f5f9;-webkit-text-fill-color:#f1f5f9;}:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_label__{color:#d1fae5;-webkit-text-fill-color:#d1fae5;}:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_fill__{opacity:.14;}}
:host(.__wbr_saving__) .__wbr_saving_fill__,:host(.__wbr_saving__) .__wbr_saving_front__{display:none !important;}
:host(.__wbr_saving__:not([data-wbr-saving-kind="discard"])) #__wbr_timer_display__{display:grid;grid-template-columns:auto minmax(0,1fr) auto;grid-template-rows:minmax(0,1fr) 4px;column-gap:8px;row-gap:4px;align-items:center;padding:3px var(--wbr-saving-px,12px) 4px;}
:host([data-layout="mobile"].__wbr_saving__:not([data-wbr-saving-kind="discard"])) #__wbr_timer_display__{padding:3px 8px;}
:host(.__wbr_saving__:not([data-wbr-saving-kind="discard"])) .__wbr_spinner.__wbr_saving_orb__{grid-column:1;grid-row:1/span 2;align-self:center;margin:0;}
.__wbr_saving_text_wrap__{grid-column:2;grid-row:1;align-self:center;}
.__wbr_saving_pct__{grid-column:3;grid-row:1;align-self:center;justify-self:end;margin-left:0;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_pct__{display:block;visibility:hidden;}
.__wbr_saving_track__{display:none;position:relative;grid-column:2/4;grid-row:2;align-self:end;height:4px;overflow:hidden;border-radius:9999px;background:rgba(255,255,255,0.08);box-shadow:inset 0 1px 0 rgba(255,255,255,0.06);}
:host(.__wbr_saving__:not([data-wbr-saving-kind="discard"])) .__wbr_saving_track__{display:block;}
:host(:not([data-layout="mobile"]).__wbr_saving__:not([data-wbr-saving-kind="discard"])) .__wbr_saving_track__{transform-origin:left center;animation:wbr-track-in .24s cubic-bezier(.22,1,.36,1) .12s both;}
.__wbr_saving_track_fill__{position:absolute;inset:0 auto 0 0;width:var(--wbr-save-position,12%);overflow:hidden;border-radius:inherit;background:linear-gradient(90deg,#38bdf8,#818cf8);box-shadow:inset -1px 0 0 rgba(255,255,255,0.55),0 0 8px rgba(56,189,248,0.42);transition:width .12s linear;}
.__wbr_saving_track_fill__::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent 20%,rgba(255,255,255,0.58) 48%,transparent 76%);transform:translateX(-120%);animation:wbr-track-sheen 2.2s cubic-bezier(.4,0,.2,1) infinite;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_track_fill__{background:linear-gradient(90deg,#10b981,#6ee7b7);box-shadow:inset -1px 0 0 rgba(236,253,245,0.65),0 0 10px rgba(52,211,153,0.46);}
.__wbr_saving_label__{color:#f1f5f9;-webkit-text-fill-color:currentColor;background:none;-webkit-background-clip:border-box;background-clip:border-box;animation:none;text-shadow:0 1px 2px rgba(0,0,0,0.3);}
.__wbr_saving_label__.__wbr_stage_roll__{animation:wbr-stage-in .18s cubic-bezier(.2,0,0,1);}
.__wbr_saving_label__.__wbr_discard_label__{color:#f1f5f9;-webkit-text-fill-color:#f1f5f9;animation:wbr-stage-in .18s cubic-bezier(.2,0,0,1);}
.__wbr_saving_grapheme__{color:inherit;-webkit-text-fill-color:currentColor;}
:host(.__wbr_saving__:not([data-wbr-saving-kind="discard"])) .__wbr_saving_label__::after{content:"";display:inline-block;width:5px;height:5px;margin-left:4px;border-radius:50%;background:#dce8ff;box-shadow:0 0 7px rgba(190,215,255,0.35);vertical-align:baseline;translate:0 -1px;animation:wbr-saving-cursor 900ms ease-in-out infinite;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_label__{color:#d1fae5;-webkit-text-fill-color:#d1fae5;background:none;animation:wbr-stage-in .18s cubic-bezier(.2,0,0,1);}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_grapheme__{color:#d1fae5 !important;-webkit-text-fill-color:#d1fae5 !important;}
:host(.__wbr_saving__[data-wbr-saving-done="true"]) .__wbr_saving_label__::after{opacity:0;animation:none;}
@keyframes wbr-stage-in{from{opacity:0;}to{opacity:1;}}
@keyframes wbr-track-sheen{0%{transform:translateX(-120%);}58%,100%{transform:translateX(120%);}}
@keyframes wbr-saving-cursor{0%,100%{opacity:.35;transform:scale(.85);}50%{opacity:1;transform:scale(1);}}
@media (prefers-reduced-motion:reduce){.__wbr_saving_label__, .__wbr_saving_label__.__wbr_stage_roll__, .__wbr_saving_label__::after,.__wbr_saving_orb__::before,:host(:not([data-layout="mobile"]).__wbr_saving__:not([data-wbr-saving-kind="discard"])) .__wbr_saving_track__, .__wbr_saving_track_fill__::after{animation:none;}}
.__wbr_dock_btn__{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:9999px;background:transparent;color:rgba(255,255,255,0.56);cursor:pointer;flex-shrink:0;transition:background .15s ease,color .15s ease,transform .12s ease,opacity .11s ease-out,filter .11s ease-out;}
.__wbr_dock_btn__:hover{background:rgba(255,255,255,0.12);color:#ffffff;}
.__wbr_dock_btn__:active{transform:scale(0.94);}
.__wbr_dock_btn__:focus-visible{outline:2px solid rgba(255,255,255,0.65);outline-offset:1px;}
.__wbr_dock_icon__{width:13px;height:13px;flex-shrink:0;pointer-events:none;transition:transform .18s ease;}
:host([data-wbr-dock-side="left"]) .__wbr_dock_icon__{transform:scaleX(-1);}
:host([data-layout="mobile"]) .__wbr_dock_btn__{display:none;}
:host(.__wbr_saving__) .__wbr_dock_btn__{opacity:0;filter:blur(4px);transform:translateX(6px) scale(.94);pointer-events:none;}
:host(:not([data-layout="mobile"]):not([data-wbr-docked="true"]):not(.__wbr_saving__)) .__wbr_dot,:host(:not([data-layout="mobile"]):not([data-wbr-docked="true"]):not(.__wbr_saving__)) [data-wbr-rec-tag],:host(:not([data-layout="mobile"]):not([data-wbr-docked="true"]):not(.__wbr_saving__)) #__wbr_timer_display__{cursor:grab;touch-action:none;}
:host(:not([data-layout="mobile"]):not([data-wbr-docked="true"]):not(.__wbr_saving__)) .__wbr_dot:active,:host(:not([data-layout="mobile"]):not([data-wbr-docked="true"]):not(.__wbr_saving__)) [data-wbr-rec-tag]:active,:host(:not([data-layout="mobile"]):not([data-wbr-docked="true"]):not(.__wbr_saving__)) #__wbr_timer_display__:active{cursor:grabbing;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"][data-wbr-edge="right"]),:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not([data-wbr-edge="left"])){right:0;left:auto;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"][data-wbr-edge="left"]){left:0;right:auto;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .__wbr_drag_handle,:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .__wbr_dock_btn__,:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) [data-wbr-rec-tag],:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .__wbr_divider__,:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .__wbr_btn_group{display:none;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .__wbr_mobile_arrow__{display:inline-block;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .wbr-shell{min-width:72px;max-width:86px;height:32px;padding:4px 10px 4px 11px;justify-content:center;gap:5px;border-radius:16px 0 0 16px;border-right:none;cursor:pointer;touch-action:none;transition:padding .18s ease,opacity .22s ease,background .18s ease,box-shadow .26s ease,border-color .26s ease;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .wbr-shell:hover{padding-right:14px;background:rgba(17,20,26,0.97);}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"][data-wbr-edge="left"]:not(.__wbr_saving__)) .wbr-shell{border-radius:0 16px 16px 0;border-left:none;border-right:1px solid rgba(255,255,255,0.13);padding:4px 11px 4px 10px;flex-direction:row-reverse;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"][data-wbr-edge="left"]:not(.__wbr_saving__)) .wbr-shell:hover{padding-left:14px;padding-right:11px;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"].__wbr_idle_dim__:not(.__wbr_saving__)) .wbr-shell{opacity:.78;}
:host(:not([data-layout="mobile"])[data-wbr-docked="true"].__wbr_idle_dim__:not(.__wbr_saving__)) .wbr-shell:hover{opacity:1;}
@media (prefers-reduced-motion:reduce){.__wbr_dock_btn__,.__wbr_dock_icon__,:host(:not([data-layout="mobile"])[data-wbr-docked="true"]:not(.__wbr_saving__)) .wbr-shell{transition:none;}}
</style>
<div class="wbr-shell"><span class="__wbr_saving_fill__" aria-hidden="true"></span><span class="__wbr_saving_front__" aria-hidden="true"></span><span class="__wbr_drag_handle" title="${t("dragToMove")}">⋮⋮</span><button id="__wbr_dock_btn__" class="__wbr_dock_btn__" type="button" title="${t("widgetDockToEdge")}" aria-label="${t("widgetDockToEdge")}">${DOCK_BTN_ICON}</button><span class="__wbr_dot"></span><span data-wbr-rec-tag data-wbr-rec-idle="true">REC</span><span id="__wbr_timer_display__" class="__wbr_timer" aria-live="polite">00:00</span><span class="__wbr_mobile_arrow__">‹</span><span class="__wbr_divider__" aria-hidden="true"></span><div class="__wbr_btn_group"><span id="__wbr_health_msg__" title=""></span><button id="__wbr_issue_btn__" class="__wbr_btn" title="${t("widgetToolbarIssueTooltip", [shortcutKeyText])}">${ISSUE_BTN_ICON}<span class="__wbr_btn_label__">${t("markIssue")}</span><kbd class="__wbr_kbd_inline__">${shortcutKeyText}</kbd></button><button id="__wbr_ticket_btn__" class="__wbr_btn" title="${t("widgetToolbarTicketTooltip")}">${TICKET_BTN_ICON}<span class="__wbr_btn_label__">${t("createTicket")}</span></button><button id="__wbr_stop_btn__" class="__wbr_btn" title="${t("widgetToolbarStopTooltip", [stopShortcutKeyText])}">${STOP_BTN_ICON}<span class="__wbr_btn_label__">${t("widgetStopAndExport")}</span></button><button id="__wbr_discard_btn__" class="__wbr_btn" title="${t("widgetToolbarDiscardTooltip")}">${DISCARD_BTN_ICON}<span class="__wbr_btn_label__">${t("discardRecording")}</span></button></div></div>`;
}

export function buildMobileMenuHtml(params: {
  edge: DockEdge;
  timerText: string;
  healthMsg?: string;
  statusBadge?: WidgetStatusBadge;
  isSelectingIssue: boolean;
  shortcutKeyText: string;
  stopShortcutKeyText: string;
}): string {
  const dockText =
    params.edge === "right" ? t("widgetDockLeft") : t("widgetDockRight");
  const escapedHealth = params.healthMsg ? escapeHtml(params.healthMsg) : "";
  const statusBadge = params.statusBadge ?? {
    color: "#f53f3f",
    pulsing: true,
    text: "REC",
    textColor: "#fff",
  };
  const statusAnimation = statusBadge.pulsing
    ? "wbr-pulse 1.5s infinite"
    : "none";
  return `<style>
:host{${HOST_BASE}display:block !important;width: max-content;min-width:148px;max-width: min(calc(100vw - 92px), 240px);}
@keyframes wbr-pulse{0%{box-shadow:0 0 0 0 rgba(245,63,63,0.6);}70%{box-shadow:0 0 0 6px rgba(245,63,63,0);}100%{box-shadow:0 0 0 0 rgba(245,63,63,0);}}
.menu-shell{${GLASS}display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:10px;background:rgba(24,27,34,0.94);border-color:rgba(255,255,255,0.14);box-shadow:0 8px 24px rgba(0,0,0,0.36);}
.__wbr_mobile_menu_header__{display:flex;align-items:center;justify-content:space-between;height:22px;padding:0 2px 4px;border-bottom:1px solid rgba(255,255,255,0.08);margin-bottom:4px;font-size:11px;}
.row{display:flex;align-items:center;gap:5px;}.dot{width:6px;height:6px;border-radius:50%;display:inline-block;flex-shrink:0;}.rec{font-weight:600;letter-spacing:.5px;font-size:11px;line-height:1;}
#__wbr_mobile_menu_timer__{font:600 11px/1 ${MONO};color:#e5e6eb;}
.icon-btn{border:none;width:20px;height:20px;padding:0;border-radius:4px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;line-height:1;}
#__wbr_mobile_dock_btn__{background:rgba(255,255,255,0.1);color:rgba(255,255,255,0.9);}#__wbr_mobile_close_btn__{background:transparent;color:rgba(255,255,255,0.6);font-size:13px;}.__wbr_dock_text__{display:none;}
#__wbr_mobile_health_msg__{padding:3px 6px;margin-bottom:3px;font-size:10px;color:#ffc107;background:rgba(255,193,7,0.12);border-radius:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.__wbr_mobile_menu_actions__{display:flex;flex-direction:column;gap:2px;}
.__wbr_mobile_action_btn__{height:26px;padding:0 7px;border-radius:6px;font-size:11.5px;font-weight:500;background:transparent;border:none;color:#f2f3f5;display:flex;align-items:center;justify-content:space-between;gap:8px;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s ease,color .15s ease;}
.__wbr_mobile_action_btn__:hover{background:rgba(255,255,255,0.11);}.shortcut{font:10px/1 ${MONO};color:rgba(255,255,255,0.5);}
#__wbr_mobile_issue_btn__{background:rgba(245,63,63,0.14);}#__wbr_mobile_issue_btn__:hover{background:rgba(245,63,63,0.24);}
#__wbr_mobile_discard_btn__{margin-top:2px;border-top:1px solid rgba(255,255,255,0.07);height:24px;border-radius:4px;color:#9ca3af;justify-content:flex-start;}
#__wbr_mobile_discard_btn__:hover{background:rgba(255,255,255,0.08);color:#f2f3f5;}#__wbr_mobile_discard_btn__.__wbr_confirming__{background:rgba(245,63,63,0.22);color:#ff7875;font-weight:600;}#__wbr_mobile_discard_btn__.__wbr_confirming__:hover{background:rgba(245,63,63,0.32);color:#ffa39e;}
</style>
<div class="menu-shell"><div class="__wbr_mobile_menu_header__"><div class="row"><span class="__wbr_dot dot" style="background:${statusBadge.color};animation:${statusAnimation}"></span><span class="rec" data-wbr-mobile-rec-tag style="color:${statusBadge.textColor}">${escapeHtml(statusBadge.text)}</span><span id="__wbr_mobile_menu_timer__">${params.timerText}</span></div><div class="row" style="gap:4px"><button id="__wbr_mobile_dock_btn__" class="icon-btn" type="button" title="${dockText}" aria-label="${dockText}">${getMobileDockIcon(params.edge)}<span class="__wbr_dock_text__">${dockText}</span></button><button id="__wbr_mobile_close_btn__" class="icon-btn" type="button" title="${t("widgetCloseMenu")}" aria-label="${t("widgetCloseMenu")}">✕</button></div></div><div id="__wbr_mobile_health_msg__" style="display:${params.healthMsg ? "block" : "none"}" title="${escapedHealth}">⚠️ ${escapedHealth}</div><div class="__wbr_mobile_menu_actions__"><button id="__wbr_mobile_issue_btn__" type="button" class="__wbr_mobile_action_btn__" title="${t("widgetToolbarIssueTooltip", [params.shortcutKeyText])}"><span class="row" style="gap:6px"><span class="dot" style="background:#f53f3f"></span><span class="__wbr_mobile_issue_label__">${params.isSelectingIssue ? t("selecting") : t("markIssue")}</span></span><span class="__wbr_mobile_issue_shortcut__ shortcut">${params.shortcutKeyText}</span></button><button id="__wbr_mobile_ticket_btn__" type="button" class="__wbr_mobile_action_btn__" title="${t("widgetToolbarTicketTooltip")}"><span class="row" style="gap:6px"><span class="dot" style="background:#3b82f6"></span><span class="__wbr_mobile_ticket_label__">${t("createTicket")}</span></span></button><button id="__wbr_mobile_stop_btn__" type="button" class="__wbr_mobile_action_btn__" title="${t("widgetToolbarStopTooltip", [params.stopShortcutKeyText])}"><span class="row" style="gap:6px"><span class="dot" style="background:#34d399"></span><span class="__wbr_mobile_stop_label__">${t("widgetStopAndExport")}</span></span><span class="__wbr_mobile_stop_shortcut__ shortcut">${params.stopShortcutKeyText}</span></button><button id="__wbr_mobile_discard_btn__" type="button" class="__wbr_mobile_action_btn__" title="${t("widgetToolbarDiscardTooltip")}"><span class="row" style="gap:6px"><span class="dot" style="background:#9ca3af"></span><span class="__wbr_mobile_discard_label__">${t("discardRecording")}</span></span></button></div></div>`;
}

export function buildGuideBubbleHtml(
  isMobileMode: boolean,
  shortcutKeyText: string
): string {
  const guideHtml = buildBubbleGuideHtml(isMobileMode, shortcutKeyText);
  return `<style>
:host{${HOST_BASE}max-width:min(320px,calc(100vw - 16px));pointer-events:auto;cursor:pointer;opacity:0;transform:translateY(6px);transition:opacity .25s cubic-bezier(.16,1,.3,1),transform .25s cubic-bezier(.16,1,.3,1);}
:host([data-wbr-mobile-bubble="true"]){max-width:min(240px,calc(100vw - 92px));}:host(.__wbr_bubble_visible__){opacity:1;transform:translateY(0);}
.bubble-shell{${GLASS}position:relative;display:flex;align-items:flex-start;gap:8px;padding:8px 12px;border-radius:8px;background:rgba(20,24,31,0.94);border-color:rgba(255,255,255,0.18);box-shadow:0 8px 24px rgba(0,0,0,0.36),0 0 0 1px rgba(22,93,255,0.22);font-size:11.5px;line-height:1.45;}
:host([data-wbr-mobile-bubble="true"]) .bubble-shell{padding:7px 10px;}
.__wbr_kbd__{background:#fff;color:#1d2129;padding:1px 4px;border-radius:3px;font-weight:600;font-size:10px;box-shadow:0 1px 2px rgba(0,0,0,0.2);font-family:inherit;display:inline-block;line-height:14px;height:14px;}
.__wbr_bubble_got_it__{margin-top:6px;display:inline-block;background:#165dff;color:#fff;font-size:11px;line-height:1;font-weight:500;padding:4px 8px;border-radius:4px;border:none;cursor:pointer;}.__wbr_bubble_got_it__:hover{background:#3884ff;}
.__wbr_bubble_close__{color:rgba(255,255,255,0.5);font-size:14px;line-height:1;padding:0 0 0 4px;cursor:pointer;border:none;background:transparent;flex-shrink:0;}.__wbr_bubble_close__:hover{color:#fff;}
#__wbr_widget_bubble_arrow__{position:absolute;bottom:-5px;right:28px;width:8px;height:8px;background:rgba(20,24,31,0.94);transform:rotate(45deg);border-right:1px solid rgba(255,255,255,0.18);border-bottom:1px solid rgba(255,255,255,0.18);}
</style>
<div class="bubble-shell"><span style="font-size:14px;line-height:1.2;flex-shrink:0;">💡</span><div style="flex:1;min-width:0"><div class="__wbr_bubble_guide_text__">${guideHtml}</div><button class="__wbr_bubble_got_it__">${t("widgetBubbleGotIt")}</button></div><button class="__wbr_bubble_close__" aria-label="Close">×</button><div id="__wbr_widget_bubble_arrow__"></div></div>`;
}
