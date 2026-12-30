import { t } from "../../../../shared/i18n.ts";
import { getEpochTimestampMs } from "../../../../export/export-trace.ts";
import { getViewportMetrics } from "../../../../shared/ui/mobile-emulation-mode.ts";
import {
  buildMobileMenuHtml,
  clamp,
  createOverlayHost,
  getMobileDockIcon,
  setBoxPos,
  type DockEdge,
  type WidgetContext,
  type WidgetStatusBadge,
} from "./templates.ts";

export class WidgetMobileMenuController {
  private menuHost?: HTMLElement;
  private menuRoot?: ParentNode;
  private backdrop?: HTMLElement;
  private idleTimer?: number;
  private cleanupEsc?: () => void;

  constructor(
    private readonly ctx: WidgetContext,
    private readonly onToggleDock: (nextEdge: DockEdge, yRatio: number) => void
  ) {}

  clearIdleTimer(): void {
    if (this.idleTimer) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  resetIdleTimer(): void {
    this.clearIdleTimer();
    const el = this.ctx.container;
    if (!el || !this.ctx.isMobileMode) return;
    el.classList.remove("__wbr_idle_dim__");
    if (!this.menuHost && !this.ctx.isSaving && !this.ctx.isDragging) {
      this.idleTimer = window.setTimeout(() => {
        if (
          this.ctx.container &&
          this.ctx.isMobileMode &&
          !this.menuHost &&
          !this.ctx.isSaving &&
          !this.ctx.isDragging
        ) {
          this.ctx.container.classList.add("__wbr_idle_dim__");
        }
      }, 3000);
    }
  }

  toggle(): void {
    if (this.menuHost) this.close();
    else this.open();
  }

  open(): void {
    if (
      this.ctx.isSaving ||
      this.ctx.isClosing ||
      !this.ctx.container ||
      !this.ctx.isMobileMode ||
      !document.body ||
      this.menuHost
    )
      return;
    this.resetIdleTimer();
    this.ctx.resetDiscardConfirm();

    const backdrop = document.createElement("div");
    backdrop.id = "__wbr_mobile_menu_backdrop__";
    backdrop.setAttribute("data-wbr-ignore", "true");
    backdrop.style.cssText =
      "position:fixed;inset:0;z-index:2147483646;background:transparent;";
    backdrop.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.close();
    });
    document.body.appendChild(backdrop);
    this.backdrop = backdrop;

    const { host: menu, root: rr } = createOverlayHost(
      "__wbr_mobile_menu__",
      buildMobileMenuHtml({
        edge: this.ctx.mobileEdge,
        timerText: this.ctx.getFormattedTimerText(),
        healthMsg: this.ctx.currentHealthMessage,
        statusBadge: this.ctx.currentStatusBadge,
        isSelectingIssue: this.ctx.isSelectingIssue,
        shortcutKeyText: this.ctx.shortcutKeyText,
        stopShortcutKeyText: this.ctx.stopShortcutKeyText,
      })
    );
    document.body.appendChild(menu);
    this.menuHost = menu;
    this.menuRoot = rr;

    const bind = (sel: string, fn: (btn: HTMLButtonElement) => void) => {
      const btn = rr.querySelector<HTMLButtonElement>(sel);
      btn?.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        fn(btn);
      });
    };
    const activeGuard = (fn: () => void) => {
      if (!this.ctx.isSaving && !this.ctx.isClosing) fn();
    };

    bind("#__wbr_mobile_dock_btn__", () =>
      this.onToggleDock(
        this.ctx.mobileEdge === "right" ? "left" : "right",
        this.ctx.mobileYRatio
      )
    );
    bind("#__wbr_mobile_close_btn__", () => this.close());
    bind("#__wbr_mobile_issue_btn__", () =>
      activeGuard(() => {
        this.close();
        this.ctx.onMarkIssue();
      })
    );
    bind("#__wbr_mobile_ticket_btn__", () =>
      activeGuard(() => {
        this.close();
        this.ctx.onStop("ticket", performance.now(), getEpochTimestampMs());
      })
    );
    bind("#__wbr_mobile_stop_btn__", () =>
      activeGuard(() => {
        this.close();
        this.ctx.onStop("ai", performance.now(), getEpochTimestampMs());
      })
    );
    bind("#__wbr_mobile_discard_btn__", (btn) =>
      activeGuard(() => {
        if (!this.ctx.isConfirmingDiscard) {
          btn.classList?.add("__wbr_confirming__");
          const span = btn.querySelector?.(".__wbr_mobile_discard_label__");
          if (span) span.textContent = t("confirmDiscard");
          this.ctx.startDiscardConfirm();
          return;
        }
        this.ctx.resetDiscardConfirm();
        this.close();
        this.ctx.onDiscard();
      })
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Esc") this.close();
    };
    window.addEventListener("keydown", onKeyDown);
    this.cleanupEsc = () => window.removeEventListener("keydown", onKeyDown);
    this.reposition();
  }

  close(): void {
    this.ctx.resetDiscardConfirm();
    this.cleanupEsc?.();
    this.cleanupEsc = undefined;
    this.menuHost?.remove();
    this.menuHost = undefined;
    this.menuRoot = undefined;
    this.backdrop?.remove();
    this.backdrop = undefined;
    this.resetIdleTimer();
  }

  reposition(): void {
    const container = this.ctx.container;
    if (!this.menuHost || !container) return;
    const { width: vw, height: vh } = getViewportMetrics(window);
    const rect = container.getBoundingClientRect();
    const offset = Math.min(
      rect.width + 6,
      Math.max(8, vw - (this.menuHost.offsetWidth || 156) - 8)
    );
    const isRight = this.ctx.mobileEdge === "right";
    setBoxPos(this.menuHost, {
      right: isRight ? `${offset}px` : "auto",
      left: isRight ? "auto" : `${offset}px`,
      top: `${clamp(rect.top, 56, Math.max(56, vh - 76 - (this.menuHost.offsetHeight || 136)))}px`,
      bottom: "auto",
    });
  }

  updateDockButton(edge: DockEdge): void {
    const btn = this.menuRoot?.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_dock_btn__"
    );
    if (!btn) return;
    const text = edge === "right" ? t("widgetDockLeft") : t("widgetDockRight");
    btn.title = text;
    btn.setAttribute("aria-label", text);
    btn.innerHTML = `${getMobileDockIcon(edge)}<span class="__wbr_dock_text__">${text}</span>`;
  }

  updateTimerText(text: string): void {
    const el = this.menuRoot?.querySelector("#__wbr_mobile_menu_timer__");
    if (el) el.textContent = text;
  }

  updateStatusBadge(badge: WidgetStatusBadge): void {
    const dot = this.menuRoot?.querySelector<HTMLElement>(
      ".__wbr_mobile_menu_header__ .__wbr_dot"
    );
    if (dot) {
      dot.style.background = badge.color;
      dot.style.animation = badge.pulsing ? "wbr-pulse 1.5s infinite" : "none";
    }
    const tag = this.menuRoot?.querySelector<HTMLElement>(
      "[data-wbr-mobile-rec-tag]"
    );
    if (tag) {
      tag.textContent = badge.text;
      tag.style.color = badge.textColor;
    }
  }

  setIssueSelecting(selecting: boolean): void {
    const el = this.menuRoot?.querySelector(".__wbr_mobile_issue_label__");
    if (el) el.textContent = selecting ? t("selecting") : t("markIssue");
  }

  resetDiscardConfirmUi(): void {
    const btn = this.menuRoot?.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_discard_btn__"
    );
    if (!btn) return;
    btn.classList?.remove("__wbr_confirming__");
    (btn.querySelector?.(".__wbr_mobile_discard_label__") ?? btn).textContent =
      t("discardRecording");
  }

  updateLanguage(): void {
    if (!this.menuRoot) return;
    this.updateDockButton(this.ctx.mobileEdge);
    const closeBtn = this.menuRoot.querySelector<HTMLButtonElement>(
      "#__wbr_mobile_close_btn__"
    );
    if (closeBtn) {
      closeBtn.title = t("widgetCloseMenu");
      closeBtn.setAttribute("aria-label", t("widgetCloseMenu"));
    }
    const pairs: Array<[string, string]> = [
      [
        ".__wbr_mobile_issue_label__",
        this.ctx.isSelectingIssue ? t("selecting") : t("markIssue"),
      ],
      [".__wbr_mobile_issue_shortcut__", this.ctx.shortcutKeyText],
      [".__wbr_mobile_ticket_label__", t("createTicket")],
      [".__wbr_mobile_stop_label__", t("widgetStopAndExport")],
      [".__wbr_mobile_stop_shortcut__", this.ctx.stopShortcutKeyText],
      [
        ".__wbr_mobile_discard_label__",
        this.ctx.isConfirmingDiscard
          ? t("confirmDiscard")
          : t("discardRecording"),
      ],
    ];
    for (const [sel, text] of pairs) {
      const el = this.menuRoot.querySelector(sel);
      if (el) el.textContent = text;
    }
    const tooltips: Array<[string, string]> = [
      [
        "#__wbr_mobile_issue_btn__",
        t("widgetToolbarIssueTooltip", [this.ctx.shortcutKeyText]),
      ],
      ["#__wbr_mobile_ticket_btn__", t("widgetToolbarTicketTooltip")],
      [
        "#__wbr_mobile_stop_btn__",
        t("widgetToolbarStopTooltip", [this.ctx.stopShortcutKeyText]),
      ],
      ["#__wbr_mobile_discard_btn__", t("widgetToolbarDiscardTooltip")],
    ];
    for (const [sel, title] of tooltips) {
      const btn = this.menuRoot.querySelector<HTMLButtonElement>(sel);
      if (btn) btn.title = title;
    }
  }

  updateHealth(message?: string): void {
    const el = this.menuRoot?.querySelector<HTMLElement>(
      "#__wbr_mobile_health_msg__"
    );
    if (!el) return;
    el.style.display = message ? "block" : "none";
    el.textContent = message ? `⚠️ ${message}` : "";
    if (message) el.title = message;
  }

  unmount(): void {
    this.close();
    this.clearIdleTimer();
  }
}
