import { t } from "../../../../shared/i18n.ts";

export function getMobileDockIcon(edge: "left" | "right"): string {
  if (edge === "right") {
    return `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;pointer-events:none;"><path d="M2 3v10M14 8H6M9 5l-3 3 3 3"/></svg>`;
  }
  return `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;pointer-events:none;"><path d="M14 3v10M2 8h8M7 5l3 3-3 3"/></svg>`;
}

export function getBubbleShortcutHtml(shortcutKeyText: string): string {
  return `<kbd style="background:#ffffff !important;color:#1d2129 !important;padding:1px 4px !important;border-radius:3px !important;font-weight:600 !important;font-size:10px !important;box-shadow:0 1px 2px rgba(0,0,0,0.2) !important;font-family:inherit !important;display:inline-block !important;line-height:14px !important;height:14px !important;vertical-align:baseline !important;">${shortcutKeyText}</kbd>`;
}

export function buildBubbleGuideHtml(
  isMobileMode: boolean,
  shortcutKeyText: string
): string {
  if (isMobileMode) {
    const rawText = t("widgetMobileGuideTip", [shortcutKeyText]);
    return rawText.includes(shortcutKeyText)
      ? rawText.replace(shortcutKeyText, getBubbleShortcutHtml(shortcutKeyText))
      : rawText;
  }
  const rawGuideText = t("widgetBubbleGuide", ["__SHORTCUT_PLACEHOLDER__"]);
  return rawGuideText.includes("__SHORTCUT_PLACEHOLDER__")
    ? rawGuideText.replace(
        "__SHORTCUT_PLACEHOLDER__",
        getBubbleShortcutHtml(shortcutKeyText)
      )
    : rawGuideText;
}

export function buildWidgetRootHtml(params: {
  shortcutKeyText: string;
  stopShortcutKeyText: string;
}): string {
  const { shortcutKeyText, stopShortcutKeyText } = params;
  return `
      <style>
        #__wbr_recording_widget__ {
          position: fixed !important;
          top: auto;
          bottom: 24px;
          left: auto;
          right: 24px;
          width: auto !important;
          height: 36px !important;
          min-width: 0 !important;
          max-width: calc(100vw - 16px) !important;
          min-height: 0 !important;
          max-height: none !important;
          margin: 0 !important;
          padding: 6px 14px !important;
          box-sizing: border-box !important;
          z-index: 2147483647 !important;
          display: flex !important;
          flex-direction: row !important;
          align-items: center !important;
          justify-content: flex-start !important;
          gap: 10px !important;
          background: rgba(29, 33, 41, 0.78) !important;
          backdrop-filter: blur(14px) !important;
          -webkit-backdrop-filter: blur(14px) !important;
          border: 1px solid rgba(255, 255, 255, 0.16) !important;
          color: #ffffff !important;
          border-radius: 10px !important;
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28) !important;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif !important;
          font-size: 12px !important;
          line-height: 1 !important;
          user-select: none !important;
          transform: none !important;
          align-self: auto !important;
          overflow: hidden !important;
          transition: height 0.32s cubic-bezier(0.25, 1, 0.5, 1), border-radius 0.32s cubic-bezier(0.25, 1, 0.5, 1), padding 0.32s cubic-bezier(0.25, 1, 0.5, 1), background 0.32s ease, box-shadow 0.32s ease, opacity 0.25s cubic-bezier(0.4, 0, 0.2, 1), transform 0.25s cubic-bezier(0.4, 0, 0.2, 1) !important;
        }

        /* PC 桌面端：彻底隐藏 [▾] 折叠切换按钮，还原 35067f2 造成的桌面端污染 */
        #__wbr_recording_widget__:not([data-wbr-mobile-mode="true"]) #__wbr_collapse_toggle_btn__ {
          display: none !important;
        }

        #__wbr_recording_widget__.__wbr_collapsed__ {
          height: 30px !important;
          padding: 4px 12px !important;
          background: rgba(20, 24, 31, 0.58) !important;
          backdrop-filter: blur(20px) !important;
          -webkit-backdrop-filter: blur(20px) !important;
          border-radius: 15px !important;
          border: 1px solid rgba(255, 255, 255, 0.12) !important;
          box-shadow: 0 2px 10px rgba(0, 0, 0, 0.2) !important;
          opacity: 0.88 !important;
          gap: 8px !important;
          transition: height 0.32s cubic-bezier(0.25, 1, 0.5, 1), border-radius 0.32s cubic-bezier(0.25, 1, 0.5, 1), padding 0.32s cubic-bezier(0.25, 1, 0.5, 1), background 0.32s ease, opacity 0.32s ease !important;
        }
        #__wbr_recording_widget__.__wbr_collapsed__:hover {
          opacity: 1 !important;
          border-color: rgba(255, 255, 255, 0.25) !important;
        }
        @keyframes wbr-spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        .__wbr_spinner {
          display: inline-block !important;
          width: 11px !important;
          height: 11px !important;
          border: 2px solid rgba(255, 255, 255, 0.3) !important;
          border-top-color: #ffffff !important;
          border-radius: 50% !important;
          animation: wbr-spin 0.8s linear infinite !important;
          margin-right: 6px !important;
          vertical-align: -1px !important;
        }
        #__wbr_recording_widget__.__wbr_saving__ {
          height: 30px !important;
          padding: 4px 14px !important;
          background: rgba(20, 24, 31, 0.88) !important;
          backdrop-filter: blur(20px) !important;
          -webkit-backdrop-filter: blur(20px) !important;
          border-radius: 15px !important;
          border: 1px solid rgba(255, 255, 255, 0.2) !important;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3) !important;
          pointer-events: none !important;
        }
        #__wbr_recording_widget__.__wbr_closing__ {
          opacity: 0 !important;
          transform: translateY(8px) scale(0.96) !important;
          pointer-events: none !important;
        }
        #__wbr_recording_widget__.__wbr_saving__ .__wbr_drag_handle,
        #__wbr_recording_widget__.__wbr_saving__ .__wbr_dot,
        #__wbr_recording_widget__.__wbr_saving__ [data-wbr-rec-tag],
        #__wbr_recording_widget__.__wbr_saving__ .__wbr_btn_group,
        #__wbr_recording_widget__.__wbr_saving__ #__wbr_collapse_toggle_btn__ {
          display: none !important;
        }
        #__wbr_collapse_toggle_btn__ {
          border: 1px solid rgba(255, 255, 255, 0.18) !important;
          background: rgba(255, 255, 255, 0.1) !important;
          color: rgba(255, 255, 255, 0.85) !important;
          border-radius: 4px !important;
          padding: 3px 6px !important;
          font-size: 11px !important;
          line-height: 1 !important;
          cursor: pointer !important;
          flex-shrink: 0 !important;
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          outline: none !important;
          margin: 0 !important;
          transition: background 0.15s ease, color 0.15s ease !important;
        }
        .__wbr_btn_group {
          display: flex !important;
          flex-direction: row !important;
          align-items: center !important;
          gap: 8px !important;
          max-width: 600px !important;
          opacity: 1 !important;
          overflow: hidden !important;
          white-space: nowrap !important;
          flex-shrink: 0 !important;
          transition: max-width 0.32s cubic-bezier(0.4, 0.0, 0.2, 1), opacity 0.22s ease-out, transform 0.32s cubic-bezier(0.4, 0.0, 0.2, 1) !important;
          transform: scale(1) !important;
          transform-origin: left center !important;
        }
        #__wbr_recording_widget__.__wbr_collapsed__ .__wbr_btn_group {
          max-width: none !important;
          opacity: 1 !important;
          gap: 0px !important;
          transform: none !important;
          pointer-events: auto !important;
        }
        #__wbr_recording_widget__.__wbr_collapsed__ #__wbr_issue_btn__,
        #__wbr_recording_widget__.__wbr_collapsed__ #__wbr_ticket_btn__,
        #__wbr_recording_widget__.__wbr_collapsed__ #__wbr_discard_btn__,
        #__wbr_recording_widget__.__wbr_collapsed__ #__wbr_health_msg__ {
          display: none !important;
        }
        #__wbr_recording_widget__.__wbr_collapsed__ #__wbr_stop_btn__ {
          padding: 3px 8px !important;
          font-size: 10.5px !important;
          border-radius: 3px !important;
        }
        .__wbr_drag_handle {
          cursor: grab !important;
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
          padding: 0 2px 0 0 !important;
          color: rgba(255, 255, 255, 0.45) !important;
          font-size: 13px !important;
          letter-spacing: -2px !important;
          user-select: none !important;
          line-height: 1 !important;
          flex-shrink: 0 !important;
          touch-action: none !important;
        }
        .__wbr_drag_handle:hover {
          color: rgba(255, 255, 255, 0.9) !important;
        }
        .__wbr_drag_handle:active {
          cursor: grabbing !important;
        }
        @keyframes wbr-pulse {
          0% { box-shadow: 0 0 0 0 rgba(245, 63, 63, 0.6); }
          70% { box-shadow: 0 0 0 6px rgba(245, 63, 63, 0); }
          100% { box-shadow: 0 0 0 0 rgba(245, 63, 63, 0); }
        }
        .__wbr_dot {
          width: 8px !important; height: 8px !important; border-radius: 50% !important; background: #f53f3f;
          display: inline-block !important;
          flex-shrink: 0 !important;
          animation: wbr-pulse 1.5s infinite;
        }
        .__wbr_btn {
          border: none !important; background: #f53f3f !important; color: #fff !important; border-radius: 4px !important;
          padding: 5px 10px !important; font-size: 11px !important; font-weight: 500 !important; cursor: pointer !important;
          transition: background 0.15s ease, color 0.15s ease !important;
          outline: none !important;
          height: auto !important;
          line-height: 1.2 !important;
          margin: 0 !important;
          white-space: nowrap !important;
          flex-shrink: 0 !important;
        }
        .__wbr_btn:hover { background: #f76565 !important; }
        .__wbr_btn:active { background: #cb2727 !important; }
        #__wbr_ticket_btn__:hover { background: #4080ff !important; }
        #__wbr_ticket_btn__:active { background: #0e42d2 !important; }
        #__wbr_discard_btn__ {
          background: rgba(255, 255, 255, 0.12) !important;
          color: rgba(255, 255, 255, 0.78) !important;
        }
        #__wbr_discard_btn__:hover {
          background: rgba(245, 63, 63, 0.25) !important;
          color: #ff7875 !important;
        }
        #__wbr_discard_btn__:active {
          background: rgba(245, 63, 63, 0.4) !important;
          color: #ffffff !important;
        }
        #__wbr_discard_btn__.__wbr_confirming__ {
          background: #f53f3f !important;
          color: #ffffff !important;
        }
        #__wbr_discard_btn__.__wbr_confirming__:hover {
          background: #f76565 !important;
          color: #ffffff !important;
        }
        .__wbr_timer { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important; font-size: 12px !important; color: #e5e6eb !important; font-weight: 600 !important; flex-shrink: 0 !important; }

        /* 移动仿真模式（[data-wbr-mobile-mode="true"]）全新侧边磁吸胶囊 */
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"] {
          position: fixed !important;
          width: auto !important;
          min-width: 68px !important;
          max-width: 80px !important;
          height: 32px !important;
          padding: 4px 8px !important;
          box-sizing: border-box !important;
          z-index: 2147483647 !important;
          display: flex !important;
          flex-direction: row !important;
          align-items: center !important;
          justify-content: center !important;
          gap: 5px !important;
          background: rgba(20, 24, 31, 0.88) !important;
          backdrop-filter: blur(14px) !important;
          -webkit-backdrop-filter: blur(14px) !important;
          border: 1px solid rgba(255, 255, 255, 0.16) !important;
          color: #ffffff !important;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32) !important;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif !important;
          font-size: 11px !important;
          user-select: none !important;
          cursor: grab !important;
          touch-action: none !important;
          opacity: 1 !important;
          transition: opacity 0.28s ease, background 0.2s ease, transform 0.2s ease, border-radius 0.2s ease !important;
        }

        /* 停靠右侧（默认） */
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"][data-wbr-edge="right"],
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"]:not([data-wbr-edge="left"]) {
          right: 0 !important;
          left: auto !important;
          border-radius: 16px 0 0 16px !important;
          border-right: none !important;
        }

        /* 停靠左侧 */
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"][data-wbr-edge="left"] {
          left: 0 !important;
          right: auto !important;
          border-radius: 0 16px 16px 0 !important;
          border-left: none !important;
        }

        /* 静止 3s 透明度微降至 0.78 */
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"].__wbr_idle_dim__ {
          opacity: 0.78 !important;
        }
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"].__wbr_idle_dim__:hover,
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"].__wbr_idle_dim__:active {
          opacity: 1 !important;
        }

        /* 移动胶囊隐藏 PC 端专有组件 */
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"] .__wbr_drag_handle,
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"] [data-wbr-rec-tag],
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"] .__wbr_btn_group,
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"] #__wbr_collapse_toggle_btn__ {
          display: none !important;
        }

        /* 移动端胶囊展开指示符 */
        #__wbr_recording_widget__:not([data-wbr-mobile-mode="true"]) .__wbr_mobile_arrow__ {
          display: none !important;
        }
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"] .__wbr_mobile_arrow__ {
          display: inline-block !important;
          font-size: 13px !important;
          line-height: 1 !important;
          color: rgba(255, 255, 255, 0.75) !important;
          margin-left: 1px !important;
          user-select: none !important;
        }

        /* 移动端保存中态 */
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"].__wbr_saving__ {
          min-width: 82px !important;
          max-width: 104px !important;
          padding: 4px 10px !important;
          cursor: default !important;
          pointer-events: none !important;
        }
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"].__wbr_saving__ .__wbr_mobile_arrow__,
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"].__wbr_saving__ .__wbr_dot {
          display: none !important;
        }

        /* 移动端子流程隐身互斥 */
        #__wbr_recording_widget__[data-wbr-mobile-mode="true"][data-wbr-suppressed="true"] {
          display: none !important;
        }

        /* 移动端侧边紧凑菜单样式（瘦身方案 A：极简轻量桌面级质感） */
        #__wbr_mobile_menu__ {
          position: fixed !important;
          z-index: 2147483647 !important;
          width: max-content !important;
          min-width: 148px !important;
          max-width: min(calc(100vw - 92px), 240px) !important;
          box-sizing: border-box !important;
          padding: 6px !important;
          gap: 2px !important;
          border-radius: 10px !important;
          background: rgba(24, 27, 34, 0.94) !important;
          backdrop-filter: blur(14px) !important;
          -webkit-backdrop-filter: blur(14px) !important;
          border: 1px solid rgba(255, 255, 255, 0.14) !important;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36) !important;
          color: #ffffff !important;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif !important;
          user-select: none !important;
          display: flex !important;
          flex-direction: column !important;
        }

        .__wbr_mobile_menu_actions__ {
          display: flex !important;
          flex-direction: column !important;
          gap: 2px !important;
          padding: 0 !important;
        }

        .__wbr_mobile_action_btn__ {
          height: 26px !important;
          min-height: 26px !important;
          padding: 0 7px !important;
          border-radius: 6px !important;
          font-size: 11.5px !important;
          font-weight: 500 !important;
          background: transparent !important;
          border: none !important;
          color: #f2f3f5 !important;
          display: flex !important;
          align-items: center !important;
          justify-content: space-between !important;
          gap: 8px !important;
          white-space: nowrap !important;
          cursor: pointer !important;
          box-sizing: border-box !important;
          transition: background 0.15s ease, color 0.15s ease !important;
        }
        .__wbr_mobile_action_btn__:hover {
          background: rgba(255, 255, 255, 0.11) !important;
        }

        /* 1. 标记截图（主动作）：淡红底微高亮 */
        #__wbr_mobile_issue_btn__ {
          background: rgba(245, 63, 63, 0.14) !important;
        }
        #__wbr_mobile_issue_btn__:hover {
          background: rgba(245, 63, 63, 0.24) !important;
        }

        /* 4. 丢弃录制：视觉隔离弱灰与二次确认高亮 */
        #__wbr_mobile_discard_btn__ {
          margin-top: 2px !important;
          border-top: 1px solid rgba(255, 255, 255, 0.07) !important;
          height: 24px !important;
          min-height: 24px !important;
          border-radius: 4px !important;
          color: #9ca3af !important;
          justify-content: flex-start !important;
        }
        #__wbr_mobile_discard_btn__:hover {
          background: rgba(255, 255, 255, 0.08) !important;
          color: #f2f3f5 !important;
        }
        #__wbr_mobile_discard_btn__.__wbr_confirming__ {
          background: rgba(245, 63, 63, 0.22) !important;
          color: #ff7875 !important;
          font-weight: 600 !important;
        }
        #__wbr_mobile_discard_btn__.__wbr_confirming__:hover {
          background: rgba(245, 63, 63, 0.32) !important;
          color: #ffa39e !important;
        }
      </style>
      <span class="__wbr_drag_handle" title="${t("dragToMove")}">⋮⋮</span>
      <span class="__wbr_dot"></span>
      <span data-wbr-rec-tag style="font-weight:600;letter-spacing:0.5px;color:#fff;flex-shrink:0;">REC</span>
      <span id="__wbr_timer_display__" class="__wbr_timer">00:00</span>
      <span class="__wbr_mobile_arrow__">‹</span>
      <div class="__wbr_btn_group">
        <span id="__wbr_health_msg__" style="font-size:11px;color:#ffc107;display:none;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title=""></span>
        <button id="__wbr_issue_btn__" class="__wbr_btn" style="background:#b42318;" title="${t("widgetToolbarIssueTooltip", [shortcutKeyText])}">${t("markIssue")} (${shortcutKeyText})</button>
        <button id="__wbr_ticket_btn__" class="__wbr_btn" style="background:#165dff;" title="${t("widgetToolbarTicketTooltip")}">${t("createTicket")}</button>
        <button id="__wbr_stop_btn__" class="__wbr_btn" title="${t("widgetToolbarStopTooltip", [stopShortcutKeyText])}">${t("stopRecording")}</button>
        <button id="__wbr_discard_btn__" class="__wbr_btn" title="${t("widgetToolbarDiscardTooltip")}">${t("discardRecording")}</button>
      </div>
      <button id="__wbr_collapse_toggle_btn__" type="button" title="${t("widgetCollapseTooltip")}" aria-label="${t("widgetCollapseTooltip")}" aria-expanded="true">▾</button>
    `;
}
