import { t } from "../../../../shared/i18n.ts";
import { escapeHtml } from "../../../../shared/html-escape.ts";
import { getEpochTimestampMs } from "../../../../export/export-trace.ts";
import { getViewportMetrics } from "../../../../shared/ui/mobile-emulation-mode.ts";
import { getMobileDockIcon } from "./templates.ts";

export interface MobileMenuHost {
  getContainer(): HTMLDivElement | undefined;
  isMobileMode(): boolean;
  isDragging(): boolean;
  isSaving(): boolean;
  isClosing(): boolean;
  isSelectingIssue(): boolean;
  isConfirmingDiscard(): boolean;
  getMobileEdge(): "left" | "right";
  getMobileYRatio(): number;
  getShortcutKeyText(): string;
  getStopShortcutKeyText(): string;
  getFormattedTimerText(): string;
  getCurrentHealthMessage(): string | undefined;
  onToggleDock(nextEdge: "left" | "right", yRatio: number): void;
  onMarkIssue(): void;
  onStop(
    exportMode: "ai" | "ticket",
    clickTimestamp: number,
    clickEpochMs: number
  ): void;
  onDiscard(): void;
  onStartDiscardConfirm(onTimeout: () => void): void;
  onResetDiscardConfirm(): void;
}

export class WidgetMobileMenuController {
  private mobileMenuElement?: HTMLElement;
  private mobileMenuBackdrop?: HTMLElement;
  private mobileIdleTimer?: number;
  private cleanupEscListener?: () => void;
  private readonly host: MobileMenuHost;

  constructor(host: MobileMenuHost) {
    this.host = host;
  }

  isOpen(): boolean {
    return Boolean(this.mobileMenuElement);
  }

  getElement(): HTMLElement | undefined {
    return this.mobileMenuElement;
  }

  clearIdleTimer(): void {
    if (this.mobileIdleTimer) {
      window.clearTimeout(this.mobileIdleTimer);
      this.mobileIdleTimer = undefined;
    }
  }

  resetIdleTimer(): void {
    this.clearIdleTimer();
    const container = this.host.getContainer();
    if (!container || !this.host.isMobileMode()) return;
    container.classList.remove("__wbr_idle_dim__");
    if (
      !this.mobileMenuElement &&
      !this.host.isSaving() &&
      !this.host.isDragging()
    ) {
      this.mobileIdleTimer = window.setTimeout(() => {
        const current = this.host.getContainer();
        if (
          current &&
          this.host.isMobileMode() &&
          !this.mobileMenuElement &&
          !this.host.isSaving() &&
          !this.host.isDragging()
        ) {
          current.classList.add("__wbr_idle_dim__");
        }
      }, 3000);
    }
  }

  toggle(): void {
    if (this.mobileMenuElement) {
      this.close();
    } else {
      this.open();
    }
  }

  open(): void {
    const container = this.host.getContainer();
    if (
      this.host.isSaving() ||
      this.host.isClosing() ||
      !container ||
      !this.host.isMobileMode() ||
      !document.body
    ) {
      return;
    }
    if (this.mobileMenuElement) return;

    this.resetIdleTimer();
    this.host.onResetDiscardConfirm();

    // 1. 创建透明点击外部拦截层实现 Light Dismiss
    const backdrop = document.createElement("div");
    backdrop.id = "__wbr_mobile_menu_backdrop__";
    backdrop.setAttribute("data-wbr-ignore", "true");
    backdrop.style.cssText =
      "position: fixed !important; inset: 0 !important; z-index: 2147483646 !important; background: transparent !important;";
    backdrop.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.close();
    });
    document.body.appendChild(backdrop);
    this.mobileMenuBackdrop = backdrop;

    // 2. 创建紧凑操作菜单主体（瘦身方案 A：152~160 × 132~138px）
    const menu = document.createElement("div");
    menu.id = "__wbr_mobile_menu__";
    menu.className = "__wbr_mobile_menu__";
    menu.setAttribute("data-wbr-ignore", "true");

    const edge = this.host.getMobileEdge();
    const dockText =
      edge === "right" ? t("widgetDockLeft") : t("widgetDockRight");
    const healthMsg = this.host.getCurrentHealthMessage();
    const escapedHealthMsg = healthMsg ? escapeHtml(healthMsg) : "";

    menu.innerHTML = `
      <div class="__wbr_mobile_menu_header__" style="display: flex !important; align-items: center !important; justify-content: space-between !important; height: 22px !important; min-height: 22px !important; padding: 0 2px 4px 2px !important; border-bottom: 1px solid rgba(255, 255, 255, 0.08) !important; margin-bottom: 4px !important; font-size: 11px !important;">
        <div style="display: flex !important; align-items: center !important; gap: 5px !important;">
          <span class="__wbr_dot" style="width: 6px !important; height: 6px !important; border-radius: 50% !important; background: #f53f3f !important; display: inline-block !important; animation: wbr-pulse 1.5s infinite !important; flex-shrink: 0 !important;"></span>
          <span style="font-weight: 600 !important; letter-spacing: 0.5px !important; color: #fff !important; font-size: 11px !important; line-height: 1 !important;">REC</span>
          <span id="__wbr_mobile_menu_timer__" style="font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important; font-weight: 600 !important; color: #e5e6eb !important; font-size: 11px !important; line-height: 1 !important;">${this.host.getFormattedTimerText()}</span>
        </div>
        <div style="display: flex !important; align-items: center !important; gap: 4px !important;">
          <button id="__wbr_mobile_dock_btn__" type="button" title="${dockText}" aria-label="${dockText}" style="border: none !important; background: rgba(255, 255, 255, 0.1) !important; color: rgba(255, 255, 255, 0.9) !important; width: 20px !important; height: 20px !important; min-width: 20px !important; padding: 0 !important; border-radius: 4px !important; cursor: pointer !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; line-height: 1 !important;">
            ${getMobileDockIcon(edge)}
            <span class="__wbr_dock_text__" style="display: none !important;">${dockText}</span>
          </button>
          <button id="__wbr_mobile_close_btn__" type="button" title="${t("widgetCloseMenu")}" aria-label="${t("widgetCloseMenu")}" style="border: none !important; background: transparent !important; color: rgba(255, 255, 255, 0.6) !important; width: 20px !important; height: 20px !important; min-width: 20px !important; font-size: 13px !important; line-height: 1 !important; cursor: pointer !important; padding: 0 !important; display: inline-flex !important; align-items: center !important; justify-content: center !important;">
            ✕
          </button>
        </div>
      </div>
      <div id="__wbr_mobile_health_msg__" style="padding: 3px 6px !important; margin-bottom: 3px !important; font-size: 10px !important; color: #ffc107 !important; background: rgba(255, 193, 7, 0.12) !important; border-radius: 4px !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; display: ${healthMsg ? "block" : "none"} !important;" title="${escapedHealthMsg}">
        ⚠️ ${escapedHealthMsg}
      </div>
      <div class="__wbr_mobile_menu_actions__">
        <button id="__wbr_mobile_issue_btn__" type="button" class="__wbr_mobile_action_btn__">
          <span style="display: flex !important; align-items: center !important; gap: 6px !important;">
            <span style="width: 6px !important; height: 6px !important; border-radius: 50% !important; background: #f53f3f !important; display: inline-block !important; flex-shrink: 0 !important;"></span>
            <span class="__wbr_mobile_issue_label__">${this.host.isSelectingIssue() ? t("selecting") : t("markIssue")}</span>
          </span>
          <span class="__wbr_mobile_issue_shortcut__" style="font-size: 10px !important; color: rgba(255, 255, 255, 0.5) !important; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important;">${this.host.getShortcutKeyText()}</span>
        </button>
        <button id="__wbr_mobile_ticket_btn__" type="button" class="__wbr_mobile_action_btn__">
          <span style="display: flex !important; align-items: center !important; gap: 6px !important;">
            <span style="width: 6px !important; height: 6px !important; border-radius: 50% !important; background: #3b82f6 !important; display: inline-block !important; flex-shrink: 0 !important;"></span>
            <span class="__wbr_mobile_ticket_label__">${t("createTicket")}</span>
          </span>
        </button>
        <button id="__wbr_mobile_stop_btn__" type="button" class="__wbr_mobile_action_btn__">
          <span style="display: flex !important; align-items: center !important; gap: 6px !important;">
            <span style="width: 6px !important; height: 6px !important; border-radius: 50% !important; background: #34d399 !important; display: inline-block !important; flex-shrink: 0 !important;"></span>
            <span class="__wbr_mobile_stop_label__">${t("widgetExportAiShort")}</span>
          </span>
          <span class="__wbr_mobile_stop_shortcut__" style="font-size: 10px !important; color: rgba(255, 255, 255, 0.5) !important; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important;">${this.host.getStopShortcutKeyText()}</span>
        </button>
        <button id="__wbr_mobile_discard_btn__" type="button" class="__wbr_mobile_action_btn__">
          <span style="display: flex !important; align-items: center !important; gap: 6px !important;">
            <span style="width: 6px !important; height: 6px !important; border-radius: 50% !important; background: #9ca3af !important; display: inline-block !important; flex-shrink: 0 !important;"></span>
            <span class="__wbr_mobile_discard_label__">${t("discardRecording")}</span>
          </span>
        </button>
      </div>
    `;

    document.body.appendChild(menu);
    this.mobileMenuElement = menu;

    const dockBtn = menu.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_dock_btn__"
    );
    dockBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.host.onToggleDock(
        this.host.getMobileEdge() === "right" ? "left" : "right",
        this.host.getMobileYRatio()
      );
    });

    const closeBtn = menu.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_close_btn__"
    );
    closeBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.close();
    });

    const issueBtn = menu.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_issue_btn__"
    );
    issueBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (this.host.isSaving() || this.host.isClosing()) return;
      this.close();
      this.host.onMarkIssue();
    });

    const ticketBtn = menu.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_ticket_btn__"
    );
    ticketBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (this.host.isSaving() || this.host.isClosing()) return;
      this.close();
      this.host.onStop("ticket", performance.now(), getEpochTimestampMs());
    });

    const stopBtn = menu.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_stop_btn__"
    );
    stopBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (this.host.isSaving() || this.host.isClosing()) return;
      this.close();
      this.host.onStop("ai", performance.now(), getEpochTimestampMs());
    });

    const discardBtn = menu.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_discard_btn__"
    );
    discardBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (this.host.isSaving() || this.host.isClosing()) return;
      if (!this.host.isConfirmingDiscard()) {
        discardBtn.classList.add("__wbr_confirming__");
        const span = discardBtn.querySelector(".__wbr_mobile_discard_label__");
        if (span) span.textContent = t("confirmDiscard");
        this.host.onStartDiscardConfirm(() => {
          this.host.onResetDiscardConfirm();
        });
        return;
      }
      this.host.onResetDiscardConfirm();
      this.close();
      this.host.onDiscard();
    });

    // 监听 Esc 键收起菜单
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Esc") {
        this.close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    this.cleanupEscListener = () => {
      window.removeEventListener("keydown", onKeyDown);
    };

    this.reposition();
  }

  close(): void {
    this.host.onResetDiscardConfirm();
    if (this.cleanupEscListener) {
      this.cleanupEscListener();
      this.cleanupEscListener = undefined;
    }
    if (this.mobileMenuElement) {
      this.mobileMenuElement.remove();
      this.mobileMenuElement = undefined;
    }
    if (this.mobileMenuBackdrop) {
      this.mobileMenuBackdrop.remove();
      this.mobileMenuBackdrop = undefined;
    }
    this.resetIdleTimer();
  }

  reposition(): void {
    const container = this.host.getContainer();
    if (!this.mobileMenuElement || !container) return;
    const menu = this.mobileMenuElement;
    const metrics = getViewportMetrics(window);
    const rect = container.getBoundingClientRect();
    const menuWidth = menu.offsetWidth || 156;
    const menuHeight = menu.offsetHeight || 136;

    if (this.host.getMobileEdge() === "right") {
      const maxRight = Math.max(8, metrics.width - menuWidth - 8);
      const targetRight = Math.min(rect.width + 6, maxRight);
      menu.style.setProperty("right", `${targetRight}px`, "important");
      menu.style.setProperty("left", "auto", "important");
    } else {
      const maxLeft = Math.max(8, metrics.width - menuWidth - 8);
      const targetLeft = Math.min(rect.width + 6, maxLeft);
      menu.style.setProperty("left", `${targetLeft}px`, "important");
      menu.style.setProperty("right", "auto", "important");
    }

    const minTop = 56;
    const maxTop = Math.max(minTop, metrics.height - 76 - menuHeight);
    const targetTop = Math.min(Math.max(minTop, rect.top), maxTop);
    menu.style.setProperty("top", `${targetTop}px`, "important");
    menu.style.setProperty("bottom", "auto", "important");
  }

  updateDockButton(edge: "left" | "right"): void {
    const dockBtn = this.mobileMenuElement?.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_dock_btn__"
    );
    if (!dockBtn) return;
    const nextDockText =
      edge === "right" ? t("widgetDockLeft") : t("widgetDockRight");
    dockBtn.title = nextDockText;
    dockBtn.setAttribute("aria-label", nextDockText);
    dockBtn.innerHTML = `${getMobileDockIcon(edge)}<span class="__wbr_dock_text__" style="display:none !important;">${nextDockText}</span>`;
  }

  updateTimerText(timerText: string): void {
    const mobileTimer = this.mobileMenuElement?.querySelector(
      "#__wbr_mobile_menu_timer__"
    );
    if (mobileTimer) {
      mobileTimer.textContent = timerText;
    }
  }

  setIssueSelecting(selecting: boolean): void {
    const mobileIssueLabel = this.mobileMenuElement?.querySelector(
      ".__wbr_mobile_issue_label__"
    );
    if (mobileIssueLabel) {
      mobileIssueLabel.textContent = selecting
        ? t("selecting")
        : t("markIssue");
    }
  }

  resetDiscardConfirmUi(): void {
    const mobileDiscardBtn =
      this.mobileMenuElement?.querySelector<HTMLButtonElement>(
        "#__wbr_mobile_discard_btn__"
      );
    if (!mobileDiscardBtn) return;
    mobileDiscardBtn.classList?.remove("__wbr_confirming__");
    const label = mobileDiscardBtn.querySelector(
      ".__wbr_mobile_discard_label__"
    );
    if (label) {
      label.textContent = t("discardRecording");
    } else {
      mobileDiscardBtn.textContent = t("discardRecording");
    }
    mobileDiscardBtn.style?.removeProperty?.("background");
    mobileDiscardBtn.style?.removeProperty?.("color");
  }

  updateLanguage(): void {
    if (!this.mobileMenuElement) return;
    this.updateDockButton(this.host.getMobileEdge());

    const closeBtn = this.mobileMenuElement.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_close_btn__"
    );
    if (closeBtn) {
      closeBtn.title = t("widgetCloseMenu");
      closeBtn.setAttribute("aria-label", t("widgetCloseMenu"));
    }
    const mobileIssueLabel = this.mobileMenuElement.querySelector(
      ".__wbr_mobile_issue_label__"
    );
    if (mobileIssueLabel) {
      mobileIssueLabel.textContent = this.host.isSelectingIssue()
        ? t("selecting")
        : t("markIssue");
    }
    const mobileIssueShortcut = this.mobileMenuElement.querySelector(
      ".__wbr_mobile_issue_shortcut__"
    );
    if (mobileIssueShortcut) {
      mobileIssueShortcut.textContent = this.host.getShortcutKeyText();
    }
    const mobileTicketLabel =
      this.mobileMenuElement.querySelector(".__wbr_mobile_ticket_label__") ||
      this.mobileMenuElement.querySelector("#__wbr_mobile_ticket_btn__ span");
    if (mobileTicketLabel) {
      mobileTicketLabel.textContent = t("createTicket");
    }
    const mobileStopLabel =
      this.mobileMenuElement.querySelector(".__wbr_mobile_stop_label__") ||
      this.mobileMenuElement.querySelector(
        "#__wbr_mobile_stop_btn__ span:first-child"
      );
    if (mobileStopLabel) {
      mobileStopLabel.textContent = t("widgetExportAiShort");
    }
    const mobileStopShortcut = this.mobileMenuElement.querySelector(
      ".__wbr_mobile_stop_shortcut__"
    );
    if (mobileStopShortcut) {
      mobileStopShortcut.textContent = this.host.getStopShortcutKeyText();
    }
    const mobileDiscardLabel =
      this.mobileMenuElement.querySelector(".__wbr_mobile_discard_label__") ||
      this.mobileMenuElement.querySelector("#__wbr_mobile_discard_btn__ span");
    if (mobileDiscardLabel) {
      mobileDiscardLabel.textContent = this.host.isConfirmingDiscard()
        ? t("confirmDiscard")
        : t("discardRecording");
    }
  }

  updateHealth(message?: string): void {
    const mobileHealthMsg = this.mobileMenuElement?.querySelector<HTMLElement>(
      "#__wbr_mobile_health_msg__"
    );
    if (!mobileHealthMsg) return;
    if (message) {
      mobileHealthMsg.style.display = "block";
      mobileHealthMsg.textContent = `⚠️ ${message}`;
      mobileHealthMsg.title = message;
    } else {
      mobileHealthMsg.style.display = "none";
      mobileHealthMsg.textContent = "";
    }
  }

  unmount(): void {
    this.close();
    this.clearIdleTimer();
  }
}
