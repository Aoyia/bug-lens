import { t } from "../../../shared/i18n.ts";
import { getEpochTimestampMs } from "../../../export/export-trace.ts";
import { formatRecordingTimer } from "../../../domain/evidence-clock.ts";
import {
  isMobileEmulationViewport,
  syncMobileEmulationAttribute,
  observeMobileEmulationMode,
} from "../../../shared/ui/mobile-emulation-mode.ts";
import type {
  ExportProgressPayload,
  ExportProgressPhase,
  RecordingHealthInfo,
} from "../../../shared/protocol";
import {
  buildSavingContentHtml,
  buildWidgetRootHtml,
  createOverlayHost,
  resolveDesktopSavingWidthPx,
  type WidgetContext,
} from "./widget/templates.ts";
import {
  WidgetGuideBubbleController,
  showWidgetToast,
  type ToastAction,
} from "./widget/guide-bubble.ts";
import { WidgetMobileMenuController } from "./widget/mobile-menu.ts";
import { WidgetPositionController } from "./widget/position-controller.ts";
import {
  SavingLabelShimmer,
  segmentSavingLabel,
} from "./widget/saving-label-shimmer.ts";
import { SavingProgressController } from "./widget/saving-progress.ts";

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
  getPausedAtEpochMs?(): number | undefined;
  getSessionId?(): string | undefined;
  isMac?: boolean;
};
export type WidgetOptions = { isMac?: boolean };
const cancelTimer = (id?: number): undefined => {
  if (id) window.clearTimeout(id);
  return undefined;
};
const SAVING_LABEL_FG = [241, 245, 249] as const;
const SAVING_LABEL_BG = [17, 20, 26] as const;
const SAVING_LABEL_MIN_DWELL_MS = 420;
const getSavingLabelNow = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

const setBtnText = (
  btn: HTMLButtonElement | null | undefined,
  label: string,
  kbdText?: string
): void => {
  if (!btn) return;
  const labelEl = btn.querySelector?.(".__wbr_btn_label__");
  if (labelEl) {
    labelEl.textContent = label;
    const kbdEl = btn.querySelector?.<HTMLElement>(".__wbr_kbd_inline__");
    if (kbdEl) {
      kbdEl.textContent = kbdText ?? "";
      kbdEl.style.display = kbdText ? "" : "none";
    }
    return;
  }
  btn.textContent = kbdText ? `${label} (${kbdText})` : label;
};

const getSavingPhaseLabel = (
  phase: ExportProgressPhase,
  exportMode: "ai" | "ticket"
): string => {
  switch (phase) {
    case "finalizing":
      return t("savingPhaseFinalizing");
    case "assembling":
      return t("savingPhaseAssembling");
    case "packing":
      return t("savingPhasePacking");
    case "downloading":
      return t("savingPhaseDownloading");
    case "done":
      return exportMode === "ticket"
        ? t("savingDoneTicket")
        : t("savingDoneAi");
  }
};

export class RecordingWidget {
  private readonly ctx: WidgetContext;
  private readonly callbacks: WidgetCallbacks;
  private readonly positionController: WidgetPositionController;
  private readonly mobileMenuController: WidgetMobileMenuController;
  private readonly guideBubbleController: WidgetGuideBubbleController;
  private readonly savingProgress: SavingProgressController;
  private readonly savingLabelShimmer: SavingLabelShimmer;
  private savingLabelSpans: HTMLElement[] = [];

  private isMac: boolean;
  private explicitIsMac: boolean | null = null;
  private isHovering = false;
  private savingKind: "export" | "discard" = "export";
  private savingExportMode: "ai" | "ticket" = "ai";
  private savingCustomLabel?: string;
  private lastSavingLabel?: string;
  private savingLabelShownAt = 0;
  private pendingSavingLabel?: string;
  private savingLabelTimer?: number;
  private savingLabelDone = false;
  private timerInterval?: number;
  private idleDimTimer?: number;
  private discardConfirmTimer?: number;
  private closeTimer?: number;
  private savingMorphTimer?: number;
  private closePromise?: Promise<void>;
  private closeResolve?: () => void;
  private cleanupIdleDimListeners?: () => void;
  private cleanupMobileModeObserver?: () => void;
  private pendingMountCleanup?: () => void;
  private isHiddenForCapture = false;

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
    if (explicit !== undefined) {
      this.explicitIsMac = Boolean(explicit);
    }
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
      isDesktopDocked: false,
      desktopDockEdge: "right",
      desktopDockYRatio: 0.84,
      mobileEdge: "right",
      mobileYRatio: 0.62,
      shortcutKeyText: "",
      stopShortcutKeyText: "",
      getSessionId: () => this.callbacks.getSessionId?.(),
      getFormattedTimerText: () => {
        const isPaused = Boolean(
          this.callbacks.isPaused?.() || this.callbacks.isIdlePaused()
        );
        const pausedAt = isPaused
          ? this.callbacks.getPausedAtEpochMs?.()
          : undefined;
        const refNow = pausedAt !== undefined ? pausedAt : Date.now();
        return formatRecordingTimer(
          refNow -
            this.callbacks.getStartedAtEpochMs() -
            (this.callbacks.getPausedDurationMs?.() ?? 0)
        );
      },
      onStop: (exportMode, clickTimestamp, clickEpochMs) =>
        this.callbacks.onStop({ clickTimestamp, clickEpochMs, exportMode }),
      onMarkIssue: (anchor) => this.callbacks.onMarkIssue(anchor),
      onDiscard: () => this.callbacks.onDiscard?.(),
      startDiscardConfirm: () => this.startDiscardConfirmTimer(),
      resetDiscardConfirm: () => this.resetDiscardConfirm(),
    };
    this.syncShortcutTexts();

    this.positionController = new WidgetPositionController(this.ctx, {
      onPcDragStart: () => this.keepBright(),
      onPcDragMove: (root) => this.guideBubbleController.syncPosition(root),
      onPcDragEnd: () => this.resetIdleDimTimer(),
      onDesktopDockChanged: (_docked, root) => {
        this.resetDiscardConfirm();
        this.guideBubbleController.syncPosition(root);
        this.resetIdleDimTimer();
      },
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
      () => this.keepBright(),
      () => this.resetIdleDimTimer()
    );
    this.savingProgress = new SavingProgressController({
      onRender: (percent, phase) => this.renderSavingProgress(percent, phase),
      prefersReducedMotion: () => this.prefersReducedMotion(),
    });
    this.savingLabelShimmer = new SavingLabelShimmer({
      onPaint: (alphas) => this.paintSavingLabel(alphas),
      prefersReducedMotion: () => this.prefersReducedMotion(),
    });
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
    this.explicitIsMac = Boolean(isMac);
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

  private prefersReducedMotion(): boolean {
    try {
      return Boolean(
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)")?.matches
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
      if (!this.isHiddenForCapture) {
        this.guideBubbleController.setHiddenForSubflow(false, root);
      }
    }
  }

  setHiddenForCapture(hidden: boolean): void {
    this.isHiddenForCapture = Boolean(hidden);
    const root = this.ctx.container;
    if (this.isHiddenForCapture) {
      this.mobileMenuController.close();
      root?.setAttribute("data-wbr-capture-hidden", "true");
      if (root) this.guideBubbleController.setHiddenForSubflow(true, root);
    } else {
      root?.removeAttribute?.("data-wbr-capture-hidden");
      if (root && !(this.ctx.isSuppressed && this.ctx.isMobileMode)) {
        this.guideBubbleController.setHiddenForSubflow(false, root);
      }
    }
  }

  private handleModeChange(isMobile: boolean): void {
    const root = this.ctx.container;
    if (!root) return;
    if (isMobile) {
      this.ctx.isDesktopDocked = false;
      root.removeAttribute?.("data-wbr-docked");
      root.removeAttribute?.("data-wbr-dock-side");
      const shell =
        this.ctx.renderRoot?.querySelector<HTMLElement>(".wbr-shell");
      if (shell) shell.title = "";
      this.clearIdleDimTimer();
      root.classList.remove("__wbr_idle_dim__");
      this.isHovering = false;
      if (this.ctx.isSuppressed)
        root.setAttribute("data-wbr-suppressed", "true");
      this.positionController.restorePosition(root);
      this.positionController.applyMobilePillPosition(root);
      this.mobileMenuController.resetIdleTimer();
    } else {
      this.ctx.isDesktopDocked = false;
      this.mobileMenuController.close();
      root.removeAttribute?.("data-wbr-suppressed");
      root.removeAttribute?.("data-wbr-docked");
      root.removeAttribute?.("data-wbr-edge");
      root.classList.remove("__wbr_idle_dim__");
      this.mobileMenuController.clearIdleTimer();
      this.isHovering = false;
      for (const prop of ["top", "bottom", "left", "right"])
        root.style?.removeProperty?.(prop);
      this.positionController.restorePosition(root);
      this.positionController.syncDesktopDockSide(root);
      this.resetIdleDimTimer();
    }
    if (this.isHiddenForCapture) {
      root.setAttribute("data-wbr-capture-hidden", "true");
    }
    this.guideBubbleController.syncPosition(root);
  }

  mount(): void {
    if (this.ctx.isClosing) this.unmount();
    if (this.ctx.container || this.pendingMountCleanup || window.top !== window)
      return;

    const { host: root, root: renderRoot } = createOverlayHost(
      "__wbr_recording_widget__",
      buildWidgetRootHtml({
        shortcutKeyText: this.ctx.shortcutKeyText,
        stopShortcutKeyText: this.ctx.stopShortcutKeyText,
      })
    );
    if (this.isHiddenForCapture) {
      root.setAttribute("data-wbr-capture-hidden", "true");
    }
    this.ctx.container = root;
    this.ctx.renderRoot = renderRoot;

    const attach = () => {
      if (this.ctx.container !== root || this.ctx.isClosing) return;
      if (!document.body) {
        window.addEventListener("DOMContentLoaded", attach, { once: true });
        this.pendingMountCleanup = () =>
          window.removeEventListener("DOMContentLoaded", attach);
        return;
      }
      this.pendingMountCleanup = undefined;
      if (typeof document.querySelectorAll === "function") {
        const existingHosts = document.querySelectorAll(
          "#__wbr_recording_widget__"
        );
        for (let index = 0; index < existingHosts.length; index += 1) {
          const existing = existingHosts[index];
          if (existing !== root) existing.remove?.();
        }
      }
      document.body.appendChild(root);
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
        this.positionController.syncDesktopDockSide(root);
        if (!this.ctx.isSaving) this.resetIdleDimTimer();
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
      bindBtn("#__wbr_dock_btn__", () => {
        this.resetDiscardConfirm();
        this.positionController.dockDesktopToEdge(root);
      });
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
          setBtnText(btn, t("confirmDiscard"));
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
          this.keepBright();
        }
      };
      const onMove = () => {
        if (canHover()) this.keepBright();
      };
      const onFocus = () => {
        if (
          !this.ctx.isSaving &&
          !this.ctx.isClosing &&
          !this.ctx.isMobileMode
        ) {
          if (this.isHovering) this.keepBright();
          else this.resetIdleDimTimer();
        }
      };
      const onLeave = () => {
        if (
          !this.ctx.isSaving &&
          !this.ctx.isClosing &&
          !this.ctx.isMobileMode
        ) {
          this.isHovering = false;
          if (!this.isCoarsePointer()) this.scheduleIdleDim();
        }
      };
      root.addEventListener("mouseenter", onEnter);
      root.addEventListener("mousemove", onMove);
      root.addEventListener("focusin", onFocus);
      root.addEventListener("mouseleave", onLeave);
      this.cleanupIdleDimListeners = () => {
        root.removeEventListener("mouseenter", onEnter);
        root.removeEventListener("mousemove", onMove);
        root.removeEventListener("focusin", onFocus);
        root.removeEventListener("mouseleave", onLeave);
      };

      if (!this.ctx.isMobileMode && !this.ctx.isSaving) {
        this.resetIdleDimTimer();
      }
      this.setIssueSelecting(false);
      this.updateLanguage();
      this.refreshTimerDisplay();
      if (this.timerInterval) {
        clearInterval(this.timerInterval);
        this.timerInterval = undefined;
      }
      if (!this.ctx.isSaving) {
        this.timerInterval = window.setInterval(
          () => this.refreshTimerDisplay(),
          1000
        );
      }
      void this.guideBubbleController.checkAndShowInitial(root);
    };
    attach();
  }

  private clearIdleDimTimer(): void {
    this.idleDimTimer = cancelTimer(this.idleDimTimer);
  }

  private scheduleIdleDim(): void {
    this.clearIdleDimTimer();
    if (
      this.ctx.isDragging ||
      this.isHovering ||
      this.guideBubbleController.isShowing()
    )
      return;
    this.idleDimTimer = window.setTimeout(() => {
      if (
        this.ctx.container &&
        !this.ctx.isDragging &&
        !this.ctx.isSaving &&
        !this.ctx.isMobileMode
      ) {
        this.resetDiscardConfirm();
        this.ctx.container.classList.add("__wbr_idle_dim__");
      }
    }, 1500);
  }

  private resetIdleDimTimer(): void {
    if (this.ctx.isSaving || this.ctx.isMobileMode) return;
    if (this.guideBubbleController.isShowing()) {
      this.keepBright();
      return;
    }
    this.clearIdleDimTimer();
    this.ctx.container?.classList.remove("__wbr_idle_dim__");
    if (!this.isCoarsePointer()) this.scheduleIdleDim();
  }

  private keepBright(): void {
    this.clearIdleDimTimer();
    this.ctx.container?.classList.remove("__wbr_idle_dim__");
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
      setBtnText(btn, t("discardRecording"));
    }
    this.mobileMenuController.resetDiscardConfirmUi();
  }

  closeSmoothly(durationMs = 220): Promise<void> {
    this.savingProgress.stop();
    this.savingLabelShimmer.stop();
    this.savingLabelTimer = cancelTimer(this.savingLabelTimer);
    this.pendingSavingLabel = undefined;
    if (this.closePromise) return this.closePromise;
    const safe = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 220;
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
    this.pendingMountCleanup?.();
    this.pendingMountCleanup = undefined;
    this.isHiddenForCapture = false;
    this.savingProgress.stop();
    this.savingLabelShimmer.stop();
    this.savingLabelTimer = cancelTimer(this.savingLabelTimer);
    this.pendingSavingLabel = undefined;
    this.closeTimer = cancelTimer(this.closeTimer);
    this.savingMorphTimer = cancelTimer(this.savingMorphTimer);
    const resolve = this.closeResolve;
    this.closeResolve = this.closePromise = undefined;
    this.ctx.isClosing =
      this.ctx.isSaving =
      this.ctx.isSelectingIssue =
      this.ctx.isDesktopDocked =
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
    this.clearIdleDimTimer();
    this.cleanupIdleDimListeners?.();
    this.cleanupIdleDimListeners = undefined;
    this.ctx.container?.remove();
    this.ctx.container = this.ctx.renderRoot = undefined;
    resolve?.();
  }

  setSavingState(
    saving: boolean,
    messageText?: string,
    options?: { kind?: "export" | "discard"; exportMode?: "ai" | "ticket" }
  ): void {
    if (this.ctx.isClosing) return;
    this.ctx.isSaving = saving;
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = undefined;
    }
    this.clearIdleDimTimer();
    this.mobileMenuController.clearIdleTimer();
    const root = this.ctx.container;
    if (!root) return;
    if (saving) {
      if (!this.ctx.isMobileMode && this.ctx.isDesktopDocked) {
        this.positionController.expandDesktopFromDock(root, { persist: false });
      }
      this.savingLabelTimer = cancelTimer(this.savingLabelTimer);
      this.pendingSavingLabel = undefined;
      this.savingLabelDone = false;
      const kind =
        options?.kind ??
        (messageText === t("discarding") ? "discard" : "export");
      this.savingKind = kind;
      this.savingExportMode = options?.exportMode ?? "ai";
      this.mobileMenuController.close();
      this.guideBubbleController.unmount();
      this.isHovering = this.ctx.isDragging = false;
      this.resetDiscardConfirm();
      root.classList.remove("__wbr_idle_dim__");
      this.startSavingMorph(root);
      root.classList.add("__wbr_saving__");
      root.setAttribute?.("data-wbr-saving-kind", kind);
      root.removeAttribute?.("data-wbr-saving-done");
      const display = this.ctx.renderRoot?.querySelector<HTMLElement>(
        "#__wbr_timer_display__"
      );

      if (kind === "discard") {
        this.savingProgress.stop();
        this.savingLabelShimmer.stop();
        this.savingLabelSpans = [];
        this.savingCustomLabel = undefined;
        const label = messageText || t("discarding");
        this.lastSavingLabel = label;
        if (display) {
          display.innerHTML = buildSavingContentHtml({
            kind: "discard",
            label,
          });
        }
        return;
      }

      const customLabel = messageText !== undefined ? messageText : undefined;
      const initialLabel = customLabel ?? t("savingPhaseFinalizing");
      this.savingCustomLabel = customLabel;
      this.lastSavingLabel = initialLabel;
      this.savingLabelShownAt = getSavingLabelNow();
      if (display) {
        display.innerHTML = buildSavingContentHtml({
          kind: "export",
          label: initialLabel,
          percent: 12,
        });
        const labelEl = display.querySelector?.<HTMLElement>(
          ".__wbr_saving_label__"
        );
        if (labelEl) {
          this.renderSavingLabelText(labelEl, initialLabel);
        }
        this.savingLabelShimmer.start();
      }
      this.savingProgress.start("finalizing", 12);
    } else {
      this.savingLabelTimer = cancelTimer(this.savingLabelTimer);
      this.pendingSavingLabel = undefined;
      this.savingLabelDone = false;
      this.savingProgress.stop();
      this.savingLabelShimmer.stop();
      this.savingLabelSpans = [];
      this.resetSavingMorph(root);
      this.savingKind = "export";
      this.savingCustomLabel = undefined;
      this.lastSavingLabel = undefined;
      root.removeAttribute?.("data-wbr-saving-kind");
      root.removeAttribute?.("data-wbr-saving-done");
      root.style?.removeProperty?.("--wbr-save-position");
      this.ctx.renderRoot
        ?.querySelector<HTMLElement>(".wbr-shell")
        ?.style?.removeProperty?.("--wbr-save-position");
      this.ctx.renderRoot
        ?.querySelector<HTMLElement>("#__wbr_timer_display__")
        ?.style?.removeProperty?.("--wbr-save-position");
      root.classList.remove("__wbr_saving__");
      this.refreshTimerDisplay();
      this.timerInterval = window.setInterval(
        () => this.refreshTimerDisplay(),
        1000
      );
      if (this.ctx.isMobileMode) this.mobileMenuController.resetIdleTimer();
      else this.resetIdleDimTimer();
    }
  }

  updateSavingProgress(payload: ExportProgressPayload): void {
    if (
      !this.ctx.isSaving ||
      this.ctx.isClosing ||
      this.savingKind !== "export"
    )
      return;
    if (payload.exportMode) this.savingExportMode = payload.exportMode;
    this.savingCustomLabel = undefined;
    const label = getSavingPhaseLabel(payload.phase, this.savingExportMode);
    const done = payload.phase === "done";
    if (done) {
      this.ctx.container?.setAttribute?.("data-wbr-saving-done", "true");
    }
    this.applySavingLabel(label, done);
    this.savingProgress.advance(payload.phase, payload.percent);
  }

  completeSavingVisual(doneText?: string, holdMs = 560): Promise<void> {
    if (
      !this.ctx.isSaving ||
      this.ctx.isClosing ||
      this.savingKind !== "export"
    )
      return Promise.resolve();
    this.ctx.container?.setAttribute?.("data-wbr-saving-done", "true");
    const label =
      doneText ||
      (this.savingExportMode === "ticket"
        ? t("savingDoneTicket")
        : t("savingDoneAi"));
    this.applySavingLabel(label, true);
    return this.savingProgress.complete(holdMs);
  }

  private applySavingLabel(label: string, done = false): void {
    if (done) {
      this.savingLabelTimer = cancelTimer(this.savingLabelTimer);
      this.pendingSavingLabel = undefined;
      this.commitSavingLabel(label, true);
      return;
    }

    if (
      this.savingLabelDone ||
      this.lastSavingLabel === label ||
      this.pendingSavingLabel === label
    )
      return;

    if (this.prefersReducedMotion()) {
      this.commitSavingLabel(label, false);
      return;
    }

    const elapsed = getSavingLabelNow() - this.savingLabelShownAt;
    if (elapsed >= SAVING_LABEL_MIN_DWELL_MS) {
      this.commitSavingLabel(label, false);
      return;
    }

    this.pendingSavingLabel = label;
    this.savingLabelTimer = cancelTimer(this.savingLabelTimer);
    this.savingLabelTimer = window.setTimeout(() => {
      this.savingLabelTimer = undefined;
      const pending = this.pendingSavingLabel;
      this.pendingSavingLabel = undefined;
      if (!pending || this.savingLabelDone) return;
      this.commitSavingLabel(pending, false);
    }, SAVING_LABEL_MIN_DWELL_MS - elapsed);
  }

  private commitSavingLabel(label: string, done: boolean): void {
    if (this.lastSavingLabel === label && done === this.savingLabelDone) {
      if (done) this.savingLabelShimmer.stop();
      return;
    }
    this.lastSavingLabel = label;
    this.savingLabelShownAt = getSavingLabelNow();
    this.savingLabelDone = done;
    const labelEl = this.ctx.renderRoot?.querySelector<HTMLElement>(
      ".__wbr_saving_label__"
    );
    if (!labelEl) {
      if (done) this.savingLabelShimmer.stop();
      return;
    }
    this.renderSavingLabelText(labelEl, label);
    labelEl.classList?.remove("__wbr_stage_roll__");
    void labelEl.offsetWidth;
    labelEl.classList?.add("__wbr_stage_roll__");
    if (done) this.savingLabelShimmer.stop();
  }

  private renderSavingLabelText(labelEl: HTMLElement, label: string): void {
    const segments = segmentSavingLabel(label);
    const canUseSpans =
      typeof document !== "undefined" &&
      typeof document.createElement === "function" &&
      typeof document.createDocumentFragment === "function" &&
      typeof labelEl.replaceChildren === "function";

    if (!canUseSpans) {
      this.savingLabelSpans = [];
      labelEl.textContent = label;
      this.savingLabelShimmer.setText(label);
      return;
    }

    const fragment = document.createDocumentFragment();
    const spans: HTMLElement[] = [];
    for (const segment of segments) {
      const span = document.createElement("span");
      span.className = "__wbr_saving_grapheme__";
      span.textContent = segment.text;
      fragment.appendChild(span);
      spans.push(span);
    }
    labelEl.replaceChildren(fragment);
    this.savingLabelSpans = spans;
    this.savingLabelShimmer.setText(label);
  }

  private paintSavingLabel(alphas: readonly number[] | null): void {
    const spans = this.savingLabelSpans;
    if (!alphas) {
      for (const span of spans) {
        span.style?.removeProperty?.("color");
      }
      return;
    }
    if (spans.length !== alphas.length) return;

    for (let index = 0; index < spans.length; index += 1) {
      const alpha = Math.min(Math.max(alphas[index] ?? 0.5, 0), 1);
      spans[index].style.color = this.blendSavingLabelColor(alpha);
    }
  }

  private blendSavingLabelColor(alpha: number): string {
    const channels = SAVING_LABEL_FG.map((foreground, index) =>
      Math.round(foreground * alpha + SAVING_LABEL_BG[index] * (1 - alpha))
    );
    return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
  }

  private renderSavingProgress(
    percent: number,
    phase: ExportProgressPhase
  ): void {
    const safePercent = Math.min(Math.max(0, percent), 100);
    const position = `${Math.round(safePercent)}%`;
    const root = this.ctx.container;
    const shell = this.ctx.renderRoot?.querySelector<HTMLElement>(".wbr-shell");
    root?.style?.setProperty?.("--wbr-save-position", position);
    shell?.style?.setProperty?.("--wbr-save-position", position);

    const display = this.ctx.renderRoot?.querySelector<HTMLElement>(
      "#__wbr_timer_display__"
    );
    display?.style?.setProperty?.("--wbr-save-position", position);
    const pct = this.ctx.renderRoot?.querySelector<HTMLElement>(
      ".__wbr_saving_pct__"
    );
    if (pct) pct.textContent = `${Math.round(safePercent)}%`;
    if (phase === "done") {
      root?.setAttribute?.("data-wbr-saving-done", "true");
      this.savingLabelShimmer.stop();
    }
  }

  private resolveSavingTargetWidthPx(shell: HTMLElement): number {
    try {
      const rawWidth = window
        .getComputedStyle?.(shell)
        ?.getPropertyValue?.("--wbr-saving-w");
      const computedWidth = rawWidth?.trim();
      if (computedWidth && /^\d+(?:\.\d+)?px$/.test(computedWidth)) {
        const parsed = Number.parseFloat(computedWidth);
        if (Number.isFinite(parsed) && parsed > 0) {
          return Math.round(parsed * 100) / 100;
        }
      }
    } catch {
      // Some DOM shims expose getComputedStyle without custom-property support.
    }
    return resolveDesktopSavingWidthPx();
  }

  private startSavingMorph(root: HTMLElement): void {
    this.savingMorphTimer = cancelTimer(this.savingMorphTimer);
    if (this.ctx.isMobileMode || this.prefersReducedMotion()) return;

    const shell = this.ctx.renderRoot?.querySelector<HTMLElement>(".wbr-shell");
    if (!shell?.style) return;

    const startWidth = Math.ceil(
      shell.getBoundingClientRect?.().width ||
        root.getBoundingClientRect?.().width ||
        0
    );
    const targetWidth = this.resolveSavingTargetWidthPx(shell);
    if (startWidth <= targetWidth) return;

    shell.style.width = `${startWidth}px`;
    root.classList.add("__wbr_saving_morph__");
    // Force the start width to be committed before switching to the target.
    void shell.offsetWidth;
    shell.style.width = `${targetWidth}px`;
    this.savingMorphTimer = window.setTimeout(() => {
      shell.style.removeProperty?.("width");
      root.classList.remove("__wbr_saving_morph__");
      this.savingMorphTimer = undefined;
    }, 380);
  }

  private resetSavingMorph(root: HTMLElement): void {
    this.savingMorphTimer = cancelTimer(this.savingMorphTimer);
    root.classList.remove("__wbr_saving_morph__");
    this.ctx.renderRoot
      ?.querySelector<HTMLElement>(".wbr-shell")
      ?.style?.removeProperty?.("width");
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
      setBtnText(
        btn,
        selecting ? t("selecting") : t("markIssue"),
        selecting ? undefined : this.ctx.shortcutKeyText
      );
      btn.style.opacity = selecting ? ".72" : "1";
    }
    this.mobileMenuController.setIssueSelecting(selecting);
  }

  updateLanguage(): void {
    if (this.ctx.isClosing || this.ctx.isSaving || !this.ctx.renderRoot) return;
    const rr = this.ctx.renderRoot;
    const handle = rr.querySelector<HTMLElement>(".__wbr_drag_handle");
    if (handle) handle.title = t("dragToMove");
    const dockBtn = rr.querySelector<HTMLButtonElement>("#__wbr_dock_btn__");
    if (dockBtn) {
      const dockTitle = t("widgetDockToEdge");
      dockBtn.title = dockTitle;
      dockBtn.setAttribute?.("aria-label", dockTitle);
    }
    if (!this.ctx.isMobileMode && this.ctx.isDesktopDocked) {
      const shell = rr.querySelector<HTMLElement>(".wbr-shell");
      if (shell) shell.title = t("widgetExpandFromEdge");
    }
    const items: Array<[string, string, string, string?]> = [
      [
        "#__wbr_issue_btn__",
        t("widgetToolbarIssueTooltip", [this.ctx.shortcutKeyText]),
        this.ctx.isSelectingIssue ? t("selecting") : t("markIssue"),
        this.ctx.isSelectingIssue ? undefined : this.ctx.shortcutKeyText,
      ],
      [
        "#__wbr_ticket_btn__",
        t("widgetToolbarTicketTooltip"),
        t("createTicket"),
      ],
      [
        "#__wbr_stop_btn__",
        t("widgetToolbarStopTooltip", [this.ctx.stopShortcutKeyText]),
        t("widgetStopAndExport"),
      ],
      [
        "#__wbr_discard_btn__",
        t("widgetToolbarDiscardTooltip"),
        this.ctx.isConfirmingDiscard
          ? t("confirmDiscard")
          : t("discardRecording"),
      ],
    ];
    for (const [sel, title, label, kbd] of items) {
      const btn = rr.querySelector<HTMLButtonElement>(sel);
      if (btn) {
        btn.title = title;
        setBtnText(btn, label, kbd);
      }
    }
    this.mobileMenuController.updateLanguage();
    this.guideBubbleController.updateLanguage();
    if (Boolean(this.callbacks.isPaused?.() || this.callbacks.isIdlePaused())) {
      this.updatePauseState(true);
    }
  }

  private applyStatusBadge(
    color: string,
    pulsing: boolean,
    text: string,
    textColor: string
  ): void {
    this.ctx.currentStatusBadge = { color, pulsing, text, textColor };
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
      if (text === "REC") {
        tag.setAttribute?.("data-wbr-rec-idle", "true");
      } else {
        tag.removeAttribute?.("data-wbr-rec-idle");
      }
    }
    this.mobileMenuController.updateStatusBadge(this.ctx.currentStatusBadge);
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
    const text = this.ctx.getFormattedTimerText();
    const display = this.ctx.renderRoot.querySelector("#__wbr_timer_display__");
    if (display) display.textContent = text;
    this.mobileMenuController.updateTimerText(text);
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
    showWidgetToast(
      message,
      durationMs,
      tone,
      action,
      this.explicitIsMac ?? undefined
    );
  }
}
