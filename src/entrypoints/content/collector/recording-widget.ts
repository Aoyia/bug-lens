import { t } from "../../../shared/i18n.ts";
import { getEpochTimestampMs } from "../../../export/export-trace.ts";
import { formatRecordingTimer } from "../../../domain/evidence-clock.ts";
import {
  isMobileEmulationViewport,
  syncMobileEmulationAttribute,
  observeMobileEmulationMode,
} from "../../../shared/ui/mobile-emulation-mode.ts";
import type { RecordingHealthInfo } from "../../../shared/protocol";
import {
  buildWidgetRootHtml,
  createOverlayHost,
  type WidgetContext,
} from "./widget/templates.ts";
import {
  WidgetGuideBubbleController,
  showWidgetToast,
  type ToastAction,
} from "./widget/guide-bubble.ts";
import { WidgetMobileMenuController } from "./widget/mobile-menu.ts";
import { WidgetPositionController } from "./widget/position-controller.ts";

export type { ToastAction };
export type WidgetClickInfo = {
  clickTimestamp?: number;
  clickEpochMs?: number;
  exportMode?: "ai" | "ticket";
};
export type WidgetCallbacks = {
  onStop(info?: WidgetClickInfo): void;
  onMarkIssue(anchor?: { x: number; y: number }): void;
  onDiscard?(): void;
  isPaused?(): boolean;
  getStartedAtEpochMs(): number;
  isIdlePaused(): boolean;
  getPausedDurationMs?(): number;
  getSessionId?(): string | undefined;
  isMac?: boolean;
};
export type WidgetOptions = { isMac?: boolean };
const cancelTimer = (id?: number): undefined => {
  if (id) window.clearTimeout(id);
  return undefined;
};

export class RecordingWidget {
  private readonly ctx: WidgetContext;
  private readonly callbacks: WidgetCallbacks;
  private readonly positionController: WidgetPositionController;
  private readonly mobileMenuController: WidgetMobileMenuController;
  private readonly guideBubbleController: WidgetGuideBubbleController;

  private isMac: boolean;
  private isHovering = false;
  private timerInterval?: number;
  private autoCollapseTimer?: number;
  private discardConfirmTimer?: number;
  private closeTimer?: number;
  private closePromise?: Promise<void>;
  private closeResolve?: () => void;
  private cleanupCollapseListeners?: () => void;
  private cleanupMobileModeObserver?: () => void;

  get shortcutKeyText(): string {
    return this.ctx.shortcutKeyText;
  }
  get stopShortcutKeyText(): string {
    return this.ctx.stopShortcutKeyText;
  }
  get isSaving(): boolean {
    return this.ctx.isSaving;
  }
  get isClosing(): boolean {
    return this.ctx.isClosing;
  }
  private get container(): HTMLDivElement | undefined {
    return this.ctx.container;
  }
  private get isDragging(): boolean {
    return this.ctx.isDragging;
  }
  private get cleanupDragListeners(): (() => void) | undefined {
    return this.positionController.getCleanupDragListeners();
  }

  constructor(callbacks: WidgetCallbacks, options?: WidgetOptions) {
    this.callbacks = callbacks;
    const explicit = options?.isMac ?? callbacks.isMac;
    this.isMac =
      explicit !== undefined
        ? Boolean(explicit)
        : typeof navigator !== "undefined" &&
          /(Mac|iPhone|iPod|iPad)/i.test(
            navigator.platform || navigator.userAgent
          );

    this.ctx = {
      isMobileMode: false,
      isSaving: false,
      isClosing: false,
      isSuppressed: false,
      isSelectingIssue: false,
      isConfirmingDiscard: false,
      isDragging: false,
      mobileEdge: "right",
      mobileYRatio: 0.62,
      shortcutKeyText: "",
      stopShortcutKeyText: "",
      getSessionId: () => this.callbacks.getSessionId?.(),
      getFormattedTimerText: () =>
        formatRecordingTimer(
          Date.now() -
            this.callbacks.getStartedAtEpochMs() -
            (this.callbacks.getPausedDurationMs?.() ?? 0)
        ),
      onStop: (exportMode, clickTimestamp, clickEpochMs) =>
        this.callbacks.onStop({ clickTimestamp, clickEpochMs, exportMode }),
      onMarkIssue: (anchor) => this.callbacks.onMarkIssue(anchor),
      onDiscard: () => this.callbacks.onDiscard?.(),
      startDiscardConfirm: () => this.startDiscardConfirmTimer(),
      resetDiscardConfirm: () => this.resetDiscardConfirm(),
    };
    this.syncShortcutTexts();

    this.positionController = new WidgetPositionController(this.ctx, {
      onPcDragStart: () => this.keepExpanded(),
      onPcDragMove: (root) => this.guideBubbleController.syncPosition(root),
      onPcDragEnd: () => this.resetCollapseTimer(),
      onMobileDragStart: () => this.mobileMenuController.close(),
      onMobileTap: () => this.mobileMenuController.toggle(),
      onMobileEdgeApplied: (edge) => {
        this.mobileMenuController.updateDockButton(edge);
        this.mobileMenuController.reposition();
      },
      onViewportResized: (root, isMobile) => {
        if (isMobile) this.mobileMenuController.reposition();
        this.guideBubbleController.syncPosition(root);
      },
      onMobileIdleTouch: () => this.mobileMenuController.resetIdleTimer(),
    });
    this.mobileMenuController = new WidgetMobileMenuController(
      this.ctx,
      (e, y) => this.positionController.setMobileEdgeAndY(e, y)
    );
    this.guideBubbleController = new WidgetGuideBubbleController(
      this.ctx,
      () => this.keepExpanded(),
      () => this.resetCollapseTimer()
    );
  }

  private syncShortcutTexts(): void {
    this.ctx.shortcutKeyText = this.isMac ? "⌥S" : "Alt+S";
    this.ctx.stopShortcutKeyText = this.isMac ? "⇧⌘Y" : "Ctrl+Shift+Y";
  }

  private syncLayout(root: HTMLElement, isMobile: boolean): void {
    root.setAttribute("data-layout", isMobile ? "mobile" : "desktop");
    syncMobileEmulationAttribute(root, isMobile);
  }

  setIsMac(isMac: boolean): void {
    this.isMac = Boolean(isMac);
    this.syncShortcutTexts();
    this.updateLanguage();
  }
  resetPosition(): void {
    this.positionController.resetPosition();
  }

  private isCoarsePointer(): boolean {
    try {
      return Boolean(
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(hover: none), (pointer: coarse)")?.matches
      );
    } catch {
      return false;
    }
  }

  setSuppressedForSubflow(suppressed: boolean): void {
    this.ctx.isSuppressed = Boolean(suppressed);
    const root = this.ctx.container;
    if (!root) return;
    if (this.ctx.isSuppressed) {
      if (this.ctx.isMobileMode) {
        this.mobileMenuController.close();
        root.setAttribute("data-wbr-suppressed", "true");
        this.guideBubbleController.setHiddenForSubflow(true, root);
      }
    } else {
      root.removeAttribute?.("data-wbr-suppressed");
      this.guideBubbleController.setHiddenForSubflow(false, root);
    }
  }

  private handleModeChange(isMobile: boolean): void {
    const root = this.ctx.container;
    if (!root) return;
    if (isMobile) {
      this.clearAutoCollapseTimer();
      root.classList.remove("__wbr_collapsed__");
      if (this.ctx.isSuppressed)
        root.setAttribute("data-wbr-suppressed", "true");
      this.positionController.restorePosition(root);
      this.positionController.applyMobilePillPosition(root);
      this.mobileMenuController.resetIdleTimer();
    } else {
      this.mobileMenuController.close();
      root.removeAttribute?.("data-wbr-suppressed");
      root.removeAttribute?.("data-wbr-edge");
      root.classList.remove("__wbr_idle_dim__");
      this.mobileMenuController.clearIdleTimer();
      for (const prop of ["top", "bottom", "left", "right"])
        root.style?.removeProperty?.(prop);
      this.positionController.restorePosition(root);
      this.resetCollapseTimer();
    }
    this.guideBubbleController.syncPosition(root);
  }

  mount(): void {
    if (this.ctx.isClosing) this.unmount();
    if (this.ctx.container || window.top !== window) return;

    const { host: root, root: renderRoot } = createOverlayHost(
      "__wbr_recording_widget__",
      buildWidgetRootHtml({
        shortcutKeyText: this.ctx.shortcutKeyText,
        stopShortcutKeyText: this.ctx.stopShortcutKeyText,
      })
    );

    const attach = () => {
      if (!document.body) {
        window.addEventListener("DOMContentLoaded", attach, { once: true });
        return;
      }
      document.body.appendChild(root);
      this.ctx.container = root;
      this.ctx.renderRoot = renderRoot;
      this.ctx.isMobileMode = isMobileEmulationViewport(window);
      this.syncLayout(root, this.ctx.isMobileMode);

      if (this.ctx.isMobileMode) {
        if (this.ctx.isSuppressed)
          root.setAttribute("data-wbr-suppressed", "true");
        this.positionController.restorePosition(root);
        this.positionController.applyMobilePillPosition(root);
        this.mobileMenuController.resetIdleTimer();
      } else {
        this.positionController.restorePosition(root);
        this.resetCollapseTimer();
      }

      const bindBtn = (
        sel: string,
        fn: (e: Event, btn: HTMLButtonElement) => void
      ) => {
        const btn = renderRoot.querySelector<HTMLButtonElement>(sel);
        btn?.addEventListener(
          "click",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (!this.ctx.isSaving && !this.ctx.isClosing) fn(e, btn);
          },
          true
        );
      };
      bindBtn("#__wbr_ticket_btn__", () => {
        this.resetDiscardConfirm();
        this.ctx.onStop("ticket", performance.now(), getEpochTimestampMs());
      });
      bindBtn("#__wbr_stop_btn__", () => {
        this.resetDiscardConfirm();
        this.ctx.onStop("ai", performance.now(), getEpochTimestampMs());
      });
      bindBtn("#__wbr_issue_btn__", (e) => {
        this.resetDiscardConfirm();
        const me = e as MouseEvent;
        this.ctx.onMarkIssue({ x: me.clientX, y: me.clientY });
      });
      bindBtn("#__wbr_discard_btn__", (_e, btn) => {
        if (!this.ctx.isConfirmingDiscard) {
          btn.classList?.add("__wbr_confirming__");
          btn.textContent = t("confirmDiscard");
          this.startDiscardConfirmTimer();
          return;
        }
        this.resetDiscardConfirm();
        this.ctx.onDiscard();
      });

      this.positionController.bindInteractions(root, renderRoot);
      this.cleanupMobileModeObserver = observeMobileEmulationMode(
        (isMobile) => {
          if (this.ctx.isClosing || !this.ctx.container) return;
          const changed = this.ctx.isMobileMode !== isMobile;
          this.ctx.isMobileMode = isMobile;
          this.syncLayout(this.ctx.container, isMobile);
          if (changed) this.handleModeChange(isMobile);
          else this.positionController.handleViewportResize(this.ctx.container);
        }
      );

      const canHover = () =>
        !this.ctx.isSaving &&
        !this.ctx.isClosing &&
        !this.ctx.isMobileMode &&
        !this.isCoarsePointer();
      const onEnter = () => {
        if (canHover()) {
          this.isHovering = true;
          this.keepExpanded();
        }
      };
      const onMove = () => {
        if (canHover()) this.keepExpanded();
      };
      const onFocus = () => {
        if (
          !this.ctx.isSaving &&
          !this.ctx.isClosing &&
          !this.ctx.isMobileMode
        ) {
          if (this.isHovering) this.keepExpanded();
          else this.resetCollapseTimer();
        }
      };
      const onLeave = () => {
        if (
          !this.ctx.isSaving &&
          !this.ctx.isClosing &&
          !this.ctx.isMobileMode
        ) {
          this.isHovering = false;
          if (!this.isCoarsePointer()) this.scheduleAutoCollapse();
        }
      };
      root.addEventListener("mouseenter", onEnter);
      root.addEventListener("mousemove", onMove);
      root.addEventListener("focusin", onFocus);
      root.addEventListener("mouseleave", onLeave);
      this.cleanupCollapseListeners = () => {
        root.removeEventListener("mouseenter", onEnter);
        root.removeEventListener("mousemove", onMove);
        root.removeEventListener("focusin", onFocus);
        root.removeEventListener("mouseleave", onLeave);
      };

      if (!this.ctx.isMobileMode) this.resetCollapseTimer();
      this.setIssueSelecting(false);
      this.updateLanguage();
      this.refreshTimerDisplay();
      this.timerInterval = window.setInterval(
        () => this.refreshTimerDisplay(),
        1000
      );
      void this.guideBubbleController.checkAndShowInitial(root);
    };
    attach();
  }

  private clearAutoCollapseTimer(): void {
    this.autoCollapseTimer = cancelTimer(this.autoCollapseTimer);
  }

  private scheduleAutoCollapse(): void {
    this.clearAutoCollapseTimer();
    if (this.ctx.isDragging || this.isHovering) return;
    this.autoCollapseTimer = window.setTimeout(() => {
      if (
        this.ctx.container &&
        !this.ctx.isDragging &&
        !this.ctx.isSaving &&
        !this.ctx.isMobileMode
      ) {
        this.resetDiscardConfirm();
        this.ctx.container.classList.add("__wbr_collapsed__");
      }
    }, 1500);
  }

  private resetCollapseTimer(): void {
    if (this.ctx.isSaving || this.ctx.isMobileMode) return;
    if (this.guideBubbleController.isShowing()) {
      this.keepExpanded();
      return;
    }
    this.clearAutoCollapseTimer();
    this.ctx.container?.classList.remove("__wbr_collapsed__");
    if (!this.isCoarsePointer()) this.scheduleAutoCollapse();
  }

  private keepExpanded(): void {
    this.clearAutoCollapseTimer();
    this.ctx.container?.classList.remove("__wbr_collapsed__");
  }

  private startDiscardConfirmTimer(): void {
    this.ctx.isConfirmingDiscard = true;
    this.discardConfirmTimer = cancelTimer(this.discardConfirmTimer);
    this.discardConfirmTimer = window.setTimeout(
      () => this.resetDiscardConfirm(),
      3000
    );
  }

  private resetDiscardConfirm(): void {
    this.discardConfirmTimer = cancelTimer(this.discardConfirmTimer);
    if (!this.ctx.isConfirmingDiscard) return;
    this.ctx.isConfirmingDiscard = false;
    const btn = this.ctx.renderRoot?.querySelector<HTMLButtonElement>(
      "#__wbr_discard_btn__"
    );
    if (btn) {
      btn.classList?.remove("__wbr_confirming__");
      btn.textContent = t("discardRecording");
    }
    this.mobileMenuController.resetDiscardConfirmUi();
  }

  closeSmoothly(durationMs = 260): Promise<void> {
    if (this.closePromise) return this.closePromise;
    const safe = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 260;
    if (
      !this.ctx.container ||
      safe <= 0 ||
      (typeof document !== "undefined" && document.hidden)
    ) {
      this.unmount();
      return Promise.resolve();
    }
    this.ctx.isClosing = true;
    this.mobileMenuController.close();
    this.ctx.container.classList.add("__wbr_closing__");
    this.closePromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve;
      this.closeTimer = window.setTimeout(() => this.unmount(), safe);
    });
    return this.closePromise;
  }

  unmount(): void {
    this.closeTimer = cancelTimer(this.closeTimer);
    const resolve = this.closeResolve;
    this.closeResolve = this.closePromise = undefined;
    this.ctx.isClosing =
      this.ctx.isSaving =
      this.ctx.isSelectingIssue =
      this.isHovering =
        false;
    this.resetDiscardConfirm();
    this.mobileMenuController.unmount();
    this.cleanupMobileModeObserver?.();
    this.cleanupMobileModeObserver = undefined;
    this.positionController.teardown();
    this.guideBubbleController.unmount();
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = undefined;
    }
    this.clearAutoCollapseTimer();
    this.cleanupCollapseListeners?.();
    this.cleanupCollapseListeners = undefined;
    this.ctx.container?.remove();
    this.ctx.container = this.ctx.renderRoot = undefined;
    resolve?.();
  }

  setSavingState(saving: boolean, messageText?: string): void {
    if (this.ctx.isClosing) return;
    this.ctx.isSaving = saving;
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = undefined;
    }
    this.clearAutoCollapseTimer();
    this.mobileMenuController.clearIdleTimer();
    const root = this.ctx.container;
    if (!root) return;
    if (saving) {
      this.mobileMenuController.close();
      this.isHovering = this.ctx.isDragging = false;
      this.resetDiscardConfirm();
      root.classList.remove("__wbr_collapsed__");
      root.classList.remove("__wbr_idle_dim__");
      root.classList.add("__wbr_saving__");
      const display = this.ctx.renderRoot?.querySelector(
        "#__wbr_timer_display__"
      );
      if (display)
        display.innerHTML = `<span class="__wbr_spinner"></span>${messageText || t("saving")}`;
    } else {
      root.classList.remove("__wbr_saving__");
      this.refreshTimerDisplay();
      this.timerInterval = window.setInterval(
        () => this.refreshTimerDisplay(),
        1000
      );
      if (this.ctx.isMobileMode) this.mobileMenuController.resetIdleTimer();
      else this.resetCollapseTimer();
    }
  }

  private refreshTimerDisplay(): void {
    if (this.ctx.isSaving) return;
    this.updatePauseState(
      Boolean(this.callbacks.isPaused?.() || this.callbacks.isIdlePaused())
    );
    const text = this.ctx.getFormattedTimerText();
    const display = this.ctx.renderRoot?.querySelector(
      "#__wbr_timer_display__"
    );
    if (display) display.textContent = text;
    this.mobileMenuController.updateTimerText(text);
  }

  setIssueSelecting(selecting: boolean): void {
    this.ctx.isSelectingIssue = selecting;
    const btn =
      this.ctx.renderRoot?.querySelector<HTMLButtonElement>(
        "#__wbr_issue_btn__"
      );
    if (btn) {
      btn.disabled = selecting;
      btn.textContent = selecting
        ? t("selecting")
        : `${t("markIssue")} (${this.ctx.shortcutKeyText})`;
      btn.style.opacity = selecting ? ".72" : "1";
    }
    this.mobileMenuController.setIssueSelecting(selecting);
  }

  updateLanguage(): void {
    if (this.ctx.isClosing || this.ctx.isSaving || !this.ctx.renderRoot) return;
    const rr = this.ctx.renderRoot;
    const handle = rr.querySelector<HTMLElement>(".__wbr_drag_handle");
    if (handle) handle.title = t("dragToMove");
    const items: Array<[string, string, string]> = [
      [
        "#__wbr_issue_btn__",
        t("widgetToolbarIssueTooltip", [this.ctx.shortcutKeyText]),
        this.ctx.isSelectingIssue
          ? t("selecting")
          : `${t("markIssue")} (${this.ctx.shortcutKeyText})`,
      ],
      [
        "#__wbr_ticket_btn__",
        t("widgetToolbarTicketTooltip"),
        t("createTicket"),
      ],
      [
        "#__wbr_stop_btn__",
        t("widgetToolbarStopTooltip", [this.ctx.stopShortcutKeyText]),
        t("stopRecording"),
      ],
      [
        "#__wbr_discard_btn__",
        t("widgetToolbarDiscardTooltip"),
        this.ctx.isConfirmingDiscard
          ? t("confirmDiscard")
          : t("discardRecording"),
      ],
    ];
    for (const [sel, title, text] of items) {
      const btn = rr.querySelector<HTMLButtonElement>(sel);
      if (btn) {
        btn.title = title;
        btn.textContent = text;
      }
    }
    this.mobileMenuController.updateLanguage();
    this.guideBubbleController.updateLanguage();
  }

  private applyStatusBadge(
    color: string,
    pulsing: boolean,
    text: string,
    textColor: string
  ): void {
    const dot = this.ctx.renderRoot?.querySelector<HTMLElement>(".__wbr_dot");
    const tag =
      this.ctx.renderRoot?.querySelector<HTMLElement>("[data-wbr-rec-tag]");
    if (dot) {
      dot.style.background = color;
      dot.style.animation = pulsing ? "wbr-pulse 1.5s infinite" : "none";
    }
    if (tag) {
      tag.textContent = text;
      tag.style.color = textColor;
    }
  }

  updatePauseState(paused: boolean): void {
    if (this.ctx.isClosing || this.ctx.isSaving || !this.ctx.renderRoot) return;
    this.applyStatusBadge(
      paused ? "#ffc107" : "#f53f3f",
      !paused,
      paused
        ? this.callbacks.isIdlePaused()
          ? t("idlePaused")
          : t("widgetPaused")
        : "REC",
      paused ? "#ffc107" : "#fff"
    );
  }

  updateHealth(health?: RecordingHealthInfo): void {
    if (this.ctx.isClosing || this.ctx.isSaving || !health) return;
    this.ctx.currentHealthMessage =
      health.code !== "RECORDING" && health.message
        ? health.message
        : undefined;
    if (!this.ctx.renderRoot) return;
    this.applyStatusBadge(
      health.badgeColor,
      health.code === "RECORDING",
      health.badgeText,
      health.badgeColor
    );
    const msg = this.ctx.renderRoot.querySelector<HTMLElement>(
      "#__wbr_health_msg__"
    );
    if (msg) {
      const show = Boolean(this.ctx.currentHealthMessage);
      msg.style.display = show ? "inline-block" : "none";
      msg.textContent = show ? `⚠️ ${this.ctx.currentHealthMessage}` : "";
      if (show && this.ctx.currentHealthMessage)
        msg.title = this.ctx.currentHealthMessage;
    }
    this.mobileMenuController.updateHealth(this.ctx.currentHealthMessage);
  }

  showToast(
    message: string,
    durationMs = 4000,
    tone: "normal" | "error" = "normal",
    action?: ToastAction
  ): void {
    showWidgetToast(message, durationMs, tone, action);
  }
}
