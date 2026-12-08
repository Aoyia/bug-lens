import { t } from "../../../../shared/i18n.ts";
import { escapeHtml } from "../../../../shared/html-escape.ts";

export type DockEdge = "left" | "right";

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
  mobileEdge: DockEdge;
  mobileYRatio: number;
  shortcutKeyText: string;
  stopShortcutKeyText: string;
  currentHealthMessage?: string;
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

export function buildWidgetRootHtml(params: {
  shortcutKeyText: string;
  stopShortcutKeyText: string;
}): string {
  const { shortcutKeyText, stopShortcutKeyText } = params;
  return `<style>
:host{${HOST_BASE}bottom:24px;right:24px;display:block !important;max-width:calc(100vw - 16px);}
:host([data-layout="mobile"][data-wbr-edge="right"]),:host([data-layout="mobile"]:not([data-wbr-edge="left"])){right:0;left:auto;}
:host([data-layout="mobile"][data-wbr-edge="left"]){left:0;right:auto;}
:host([data-layout="mobile"][data-wbr-suppressed="true"]){display:none !important;}
:host(.__wbr_saving__),:host(.__wbr_closing__){pointer-events:none;}
.wbr-shell{${GLASS}display:flex;align-items:center;gap:10px;height:36px;padding:6px 14px;background:rgba(29,33,41,0.78);border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,0.28);font:12px/1 ${FONT};overflow:hidden;transition:height .32s cubic-bezier(.25,1,.5,1),border-radius .32s cubic-bezier(.25,1,.5,1),padding .32s cubic-bezier(.25,1,.5,1),background .32s ease,box-shadow .32s ease,opacity .25s cubic-bezier(.4,0,.2,1),transform .25s cubic-bezier(.4,0,.2,1);}
:host(.__wbr_collapsed__) .wbr-shell{height:30px;padding:4px 12px;background:rgba(20,24,31,0.58);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border-radius:15px;border-color:rgba(255,255,255,0.12);box-shadow:0 2px 10px rgba(0,0,0,0.2);opacity:.88;gap:8px;}
:host(.__wbr_collapsed__) .wbr-shell:hover{opacity:1;border-color:rgba(255,255,255,0.25);}
:host(.__wbr_saving__) .wbr-shell{height:30px;padding:4px 14px;background:rgba(20,24,31,0.88);border-radius:15px;border-color:rgba(255,255,255,0.2);box-shadow:0 4px 16px rgba(0,0,0,0.3);}
:host(.__wbr_closing__) .wbr-shell{opacity:0;transform:translateY(8px) scale(.96);}
:host(.__wbr_saving__) .__wbr_drag_handle,:host(.__wbr_saving__) .__wbr_dot,:host(.__wbr_saving__) [data-wbr-rec-tag],:host(.__wbr_saving__) .__wbr_btn_group,:host([data-layout="mobile"]) .__wbr_drag_handle,:host([data-layout="mobile"]) [data-wbr-rec-tag],:host([data-layout="mobile"]) .__wbr_btn_group,:host(:not([data-layout="mobile"])) .__wbr_mobile_arrow__,:host([data-layout="mobile"].__wbr_saving__) .__wbr_mobile_arrow__,:host([data-layout="mobile"].__wbr_saving__) .__wbr_dot,:host(.__wbr_collapsed__) #__wbr_issue_btn__,:host(.__wbr_collapsed__) #__wbr_ticket_btn__,:host(.__wbr_collapsed__) #__wbr_discard_btn__,:host(.__wbr_collapsed__) #__wbr_health_msg__{display:none;}
:host([data-layout="mobile"]) .wbr-shell{min-width:68px;max-width:80px;height:32px;padding:4px 8px;justify-content:center;gap:5px;background:rgba(20,24,31,0.88);box-shadow:0 4px 16px rgba(0,0,0,0.32);font-size:11px;cursor:grab;touch-action:none;border-radius:16px 0 0 16px;border-right:none;}
:host([data-layout="mobile"][data-wbr-edge="left"]) .wbr-shell{border-radius:0 16px 16px 0;border-right:1px solid rgba(255,255,255,0.16);border-left:none;}
:host([data-layout="mobile"].__wbr_idle_dim__) .wbr-shell{opacity:.78;}
:host([data-layout="mobile"].__wbr_idle_dim__) .wbr-shell:hover,:host([data-layout="mobile"].__wbr_idle_dim__) .wbr-shell:active{opacity:1;}
:host([data-layout="mobile"].__wbr_saving__) .wbr-shell{min-width:82px;max-width:104px;padding:4px 10px;cursor:default;}
@keyframes wbr-spin{to{transform:rotate(360deg);}}
@keyframes wbr-pulse{0%{box-shadow:0 0 0 0 rgba(245,63,63,0.6);}70%{box-shadow:0 0 0 6px rgba(245,63,63,0);}100%{box-shadow:0 0 0 0 rgba(245,63,63,0);}}
.__wbr_spinner{display:inline-block;width:11px;height:11px;border:2px solid rgba(255,255,255,0.3);border-top-color:#fff;border-radius:50%;animation:wbr-spin .8s linear infinite;margin-right:6px;vertical-align:-1px;}
.__wbr_drag_handle{cursor:grab;display:flex;align-items:center;padding-right:2px;color:rgba(255,255,255,0.45);font-size:13px;letter-spacing:-2px;flex-shrink:0;touch-action:none;}
.__wbr_drag_handle:hover{color:rgba(255,255,255,0.9);}.__wbr_drag_handle:active{cursor:grabbing;}
.__wbr_dot{width:8px;height:8px;border-radius:50%;background:#f53f3f;display:inline-block;flex-shrink:0;animation:wbr-pulse 1.5s infinite;}
[data-wbr-rec-tag]{font-weight:600;letter-spacing:.5px;color:#fff;flex-shrink:0;}
.__wbr_timer{font:600 12px/1 ${MONO};color:#e5e6eb;flex-shrink:0;}
.__wbr_mobile_arrow__{display:inline-block;font-size:13px;line-height:1;color:rgba(255,255,255,0.75);margin-left:1px;}
.__wbr_btn_group{display:flex;align-items:center;gap:8px;white-space:nowrap;flex-shrink:0;}:host(.__wbr_collapsed__) .__wbr_btn_group{gap:0;}
#__wbr_health_msg__{font-size:11px;color:#ffc107;display:none;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.__wbr_btn{border:none;background:#f53f3f;color:#fff;border-radius:4px;padding:5px 10px;font-size:11px;font-weight:500;cursor:pointer;line-height:1.2;white-space:nowrap;flex-shrink:0;transition:background .15s ease,color .15s ease;}
.__wbr_btn:hover{background:#f76565;}.__wbr_btn:active{background:#cb2727;}
#__wbr_issue_btn__{background:#b42318;}#__wbr_ticket_btn__{background:#165dff;}#__wbr_ticket_btn__:hover{background:#4080ff;}#__wbr_ticket_btn__:active{background:#0e42d2;}
#__wbr_discard_btn__{background:rgba(255,255,255,0.12);color:rgba(255,255,255,0.78);}#__wbr_discard_btn__:hover{background:rgba(245,63,63,0.25);color:#ff7875;}#__wbr_discard_btn__:active{background:rgba(245,63,63,0.4);color:#fff;}
#__wbr_discard_btn__.__wbr_confirming__{background:#f53f3f;color:#fff;}#__wbr_discard_btn__.__wbr_confirming__:hover{background:#f76565;}
:host(.__wbr_collapsed__) #__wbr_stop_btn__{padding:3px 8px;font-size:10.5px;border-radius:3px;}
</style>
<div class="wbr-shell"><span class="__wbr_drag_handle" title="${t("dragToMove")}">⋮⋮</span><span class="__wbr_dot"></span><span data-wbr-rec-tag>REC</span><span id="__wbr_timer_display__" class="__wbr_timer">00:00</span><span class="__wbr_mobile_arrow__">‹</span><div class="__wbr_btn_group"><span id="__wbr_health_msg__" title=""></span><button id="__wbr_issue_btn__" class="__wbr_btn" title="${t("widgetToolbarIssueTooltip", [shortcutKeyText])}">${t("markIssue")} (${shortcutKeyText})</button><button id="__wbr_ticket_btn__" class="__wbr_btn" title="${t("widgetToolbarTicketTooltip")}">${t("createTicket")}</button><button id="__wbr_stop_btn__" class="__wbr_btn" title="${t("widgetToolbarStopTooltip", [stopShortcutKeyText])}">${t("stopRecording")}</button><button id="__wbr_discard_btn__" class="__wbr_btn" title="${t("widgetToolbarDiscardTooltip")}">${t("discardRecording")}</button></div></div>`;
}

export function buildMobileMenuHtml(params: {
  edge: DockEdge;
  timerText: string;
  healthMsg?: string;
  isSelectingIssue: boolean;
  shortcutKeyText: string;
  stopShortcutKeyText: string;
}): string {
  const dockText =
    params.edge === "right" ? t("widgetDockLeft") : t("widgetDockRight");
  const escapedHealth = params.healthMsg ? escapeHtml(params.healthMsg) : "";
  return `<style>
:host{${HOST_BASE}display:block !important;width: max-content;min-width:148px;max-width: min(calc(100vw - 92px), 240px);}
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
<div class="menu-shell"><div class="__wbr_mobile_menu_header__"><div class="row"><span class="__wbr_dot dot" style="background:#f53f3f"></span><span class="rec">REC</span><span id="__wbr_mobile_menu_timer__">${params.timerText}</span></div><div class="row" style="gap:4px"><button id="__wbr_mobile_dock_btn__" class="icon-btn" type="button" title="${dockText}" aria-label="${dockText}">${getMobileDockIcon(params.edge)}<span class="__wbr_dock_text__">${dockText}</span></button><button id="__wbr_mobile_close_btn__" class="icon-btn" type="button" title="${t("widgetCloseMenu")}" aria-label="${t("widgetCloseMenu")}">✕</button></div></div><div id="__wbr_mobile_health_msg__" style="display:${params.healthMsg ? "block" : "none"}" title="${escapedHealth}">⚠️ ${escapedHealth}</div><div class="__wbr_mobile_menu_actions__"><button id="__wbr_mobile_issue_btn__" type="button" class="__wbr_mobile_action_btn__"><span class="row" style="gap:6px"><span class="dot" style="background:#f53f3f"></span><span class="__wbr_mobile_issue_label__">${params.isSelectingIssue ? t("selecting") : t("markIssue")}</span></span><span class="__wbr_mobile_issue_shortcut__ shortcut">${params.shortcutKeyText}</span></button><button id="__wbr_mobile_ticket_btn__" type="button" class="__wbr_mobile_action_btn__"><span class="row" style="gap:6px"><span class="dot" style="background:#3b82f6"></span><span class="__wbr_mobile_ticket_label__">${t("createTicket")}</span></span></button><button id="__wbr_mobile_stop_btn__" type="button" class="__wbr_mobile_action_btn__"><span class="row" style="gap:6px"><span class="dot" style="background:#34d399"></span><span class="__wbr_mobile_stop_label__">${t("widgetExportAiShort")}</span></span><span class="__wbr_mobile_stop_shortcut__ shortcut">${params.stopShortcutKeyText}</span></button><button id="__wbr_mobile_discard_btn__" type="button" class="__wbr_mobile_action_btn__"><span class="row" style="gap:6px"><span class="dot" style="background:#9ca3af"></span><span class="__wbr_mobile_discard_label__">${t("discardRecording")}</span></span></button></div></div>`;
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
