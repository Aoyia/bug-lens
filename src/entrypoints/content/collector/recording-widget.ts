import { t } from "../../../shared/i18n.ts";
import { getEpochTimestampMs } from "../../../export/export-trace.ts";
import { formatRecordingTimer } from "../../../domain/evidence-clock.ts";
import {
  isMobileEmulationViewport,
  syncMobileEmulationAttribute,
  observeMobileEmulationMode,
  type ViewportMetrics,
} from "../../../shared/ui/mobile-emulation-mode.ts";
import { buildWidgetRootHtml } from "./widget/templates.ts";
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
  /** 点击"标记问题"时触发；anchor 为鼠标点击坐标（用于速记卡就近定位）。 */
  onMarkIssue(anchor?: { x: number; y: number }): void;
  /** 二次确认后触发放弃并删除本次录制。 */
  onDiscard?(): void;
  isPaused?(): boolean;
  getStartedAtEpochMs(): number;
  isIdlePaused(): boolean;
  getPausedDurationMs?(): number;
  getSessionId?(): string | undefined;
  isMac?: boolean;
};

export type WidgetOptions = {
  isMac?: boolean;
};

export class RecordingWidget {
  private container: HTMLDivElement | undefined;
  private timerInterval: number | undefined;
  private autoCollapseTimer: number | undefined;
  private isHovering = false;
  private isManuallyCollapsed = false;
  private cleanupCollapseListeners?: () => void;
  private _isSaving = false;
  private _isClosing = false;
  private isConfirmingDiscard = false;
  private discardConfirmTimer: number | undefined;
  private closeTimer?: number;
  private closePromise?: Promise<void>;
  private closeResolve?: () => void;
  private readonly callbacks: WidgetCallbacks;
  private isMac: boolean;
  shortcutKeyText!: string;
  stopShortcutKeyText!: string;

  // 移动仿真态属性与状态
  private isMobileMode = false;
  private isSuppressedForSubflow = false;
  private cleanupMobileModeObserver?: () => void;
  private currentHealthMessage?: string;
  private isSelectingIssue = false;

  private readonly positionController: WidgetPositionController;
  private readonly mobileMenuController: WidgetMobileMenuController;
  private readonly guideBubbleController: WidgetGuideBubbleController;

  // 保留供单测核验拖拽生命周期状态
  private get isDragging(): boolean {
    return this.positionController.getIsDragging();
  }

  private get cleanupDragListeners(): (() => void) | undefined {
    return this.positionController.getCleanupDragListeners();
  }

  get isSaving(): boolean {
    return this._isSaving;
  }

  get isClosing(): boolean {
    return this._isClosing;
  }

  constructor(callbacks: WidgetCallbacks, options?: WidgetOptions) {
    this.callbacks = callbacks;
    const explicitIsMac = options?.isMac ?? callbacks.isMac;
    this.isMac =
      explicitIsMac !== undefined
        ? Boolean(explicitIsMac)
        : typeof navigator !== "undefined" &&
          Boolean(
            /(Mac|iPhone|iPod|iPad)/i.test(
              navigator.platform || navigator.userAgent
            )
          );
    this.syncShortcutTexts();

    this.positionController = new WidgetPositionController({
      getContainer: () => this.container,
      isMobileMode: () => this.isMobileMode,
      isSaving: () => this._isSaving,
      isClosing: () => this._isClosing,
      isSuppressedForSubflow: () => this.isSuppressedForSubflow,
      getSessionId: () => this.callbacks.getSessionId?.(),
      onResetDiscardConfirm: () => this.resetDiscardConfirm(),
      onPcDragStart: () => {
        this.isManuallyCollapsed = false;
        if (this.autoCollapseTimer) {
          window.clearTimeout(this.autoCollapseTimer);
          this.autoCollapseTimer = undefined;
        }
        this.container?.classList.remove("__wbr_collapsed__");
        this.syncCollapseToggleState();
      },
      onPcDragMove: (root) => {
        this.guideBubbleController.syncPosition(root);
      },
      onPcDragEnd: () => {
        this.resetCollapseTimer();
      },
      onMobileDragStart: () => {
        this.mobileMenuController.close();
      },
      onMobileTap: () => {
        this.mobileMenuController.toggle();
      },
      onMobileEdgeApplied: (edge) => {
        this.mobileMenuController.updateDockButton(edge);
        this.mobileMenuController.reposition();
      },
      onViewportResized: (root, isMobile) => {
        if (isMobile) {
          this.mobileMenuController.reposition();
        }
        this.guideBubbleController.syncPosition(root);
      },
      onMobileIdleTouch: () => {
        this.mobileMenuController.resetIdleTimer();
      },
    });

    this.mobileMenuController = new WidgetMobileMenuController({
      getContainer: () => this.container,
      isMobileMode: () => this.isMobileMode,
      isDragging: () => this.positionController.getIsDragging(),
      isSaving: () => this._isSaving,
      isClosing: () => this._isClosing,
      isSelectingIssue: () => this.isSelectingIssue,
      isConfirmingDiscard: () => this.isConfirmingDiscard,
      getMobileEdge: () => this.positionController.getMobileEdge(),
      getMobileYRatio: () => this.positionController.getMobileYRatio(),
      getShortcutKeyText: () => this.shortcutKeyText,
      getStopShortcutKeyText: () => this.stopShortcutKeyText,
      getFormattedTimerText: () => this.getFormattedTimerText(),
      getCurrentHealthMessage: () => this.currentHealthMessage,
      onToggleDock: (nextEdge, yRatio) => {
        this.positionController.setMobileEdgeAndY(nextEdge, yRatio);
      },
      onMarkIssue: () => {
        this.callbacks.onMarkIssue();
      },
      onStop: (exportMode, clickTimestamp, clickEpochMs) => {
        this.callbacks.onStop({ clickTimestamp, clickEpochMs, exportMode });
      },
      onDiscard: () => {
        this.callbacks.onDiscard?.();
      },
      onStartDiscardConfirm: (onTimeout) => {
        this.isConfirmingDiscard = true;
        if (this.discardConfirmTimer) {
          window.clearTimeout(this.discardConfirmTimer);
        }
        this.discardConfirmTimer = window.setTimeout(onTimeout, 3000);
      },
      onResetDiscardConfirm: () => {
        this.resetDiscardConfirm();
      },
    });

    this.guideBubbleController = new WidgetGuideBubbleController({
      isMobileMode: () => this.isMobileMode,
      getMobileEdge: () => this.positionController.getMobileEdge(),
      isSuppressedForSubflow: () => this.isSuppressedForSubflow,
      getShortcutKeyText: () => this.shortcutKeyText,
      onKeepExpanded: () => this.keepExpanded(),
      onResetCollapseTimer: () => this.resetCollapseTimer(),
    });
  }

  private syncShortcutTexts(): void {
    this.shortcutKeyText = this.isMac ? "⌥S" : "Alt+S";
    this.stopShortcutKeyText = this.isMac ? "⇧⌘Y" : "Ctrl+Shift+Y";
  }

  setIsMac(isMac: boolean): void {
    this.isMac = Boolean(isMac);
    this.syncShortcutTexts();
    this.updateLanguage();
  }

  private isCoarseOrNoHoverPointer(): boolean {
    try {
      return (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        Boolean(window.matchMedia("(hover: none), (pointer: coarse)")?.matches)
      );
    } catch {
      return false;
    }
  }

  /**
   * 子流程互斥隐身（仅在移动仿真态生效）。
   * 进入 SelectionOverlay、ExpectedCaptureCard、IssueEditor 或区域截图时成对调用。
   */
  setSuppressedForSubflow(suppressed: boolean): void {
    this.isSuppressedForSubflow = Boolean(suppressed);
    if (!this.container) return;
    if (this.isSuppressedForSubflow) {
      if (this.isMobileMode) {
        this.mobileMenuController.close();
        this.container.setAttribute("data-wbr-suppressed", "true");
        this.guideBubbleController.setHiddenForSubflow(true, this.container);
      }
    } else {
      this.container.removeAttribute?.("data-wbr-suppressed");
      this.guideBubbleController.setHiddenForSubflow(false, this.container);
    }
  }

  /**
   * 新录制会话开始时调用：清除已保存的拖拽位置，挂件回到默认位置。
   */
  resetPosition(): void {
    this.positionController.resetPosition();
  }

  private handleModeChange(isMobile: boolean): void {
    if (!this.container) return;
    if (isMobile) {
      if (this.autoCollapseTimer) {
        window.clearTimeout(this.autoCollapseTimer);
        this.autoCollapseTimer = undefined;
      }
      this.container.classList.remove("__wbr_collapsed__");
      if (this.isSuppressedForSubflow) {
        this.container.setAttribute("data-wbr-suppressed", "true");
      }
      this.positionController.restoreMobileSavedPosition(this.container);
      this.positionController.applyMobilePillPosition(this.container);
      this.mobileMenuController.resetIdleTimer();
      this.guideBubbleController.syncPosition(this.container);
    } else {
      this.mobileMenuController.close();
      this.container.removeAttribute?.("data-wbr-suppressed");
      this.container.removeAttribute?.("data-wbr-edge");
      this.container.classList.remove("__wbr_idle_dim__");
      this.mobileMenuController.clearIdleTimer();
      // 切换回 PC 桌面端：先彻底清除移动仿真态写入的 inline 坐标样式，恢复默认 CSS 定位（bottom: 24px; right: 24px;）
      this.container.style?.removeProperty?.("top");
      this.container.style?.removeProperty?.("bottom");
      this.container.style?.removeProperty?.("left");
      this.container.style?.removeProperty?.("right");

      this.positionController.restoreSavedPosition(this.container);
      this.resetCollapseTimer();
      this.guideBubbleController.syncPosition(this.container);
    }
  }

  private getFormattedTimerText(): string {
    const startTime = this.callbacks.getStartedAtEpochMs();
    const pausedDurationMs = this.callbacks.getPausedDurationMs?.() ?? 0;
    return formatRecordingTimer(Date.now() - startTime - pausedDurationMs);
  }

  mount(): void {
    if (this._isClosing) {
      this.unmount();
    }
    if (this.container || window.top !== window) return;
    const root = document.createElement("div");
    root.id = "__wbr_recording_widget__";
    root.className = "__wbr_recording_widget__";
    root.setAttribute("data-wbr-ignore", "true");
    root.innerHTML = buildWidgetRootHtml({
      shortcutKeyText: this.shortcutKeyText,
      stopShortcutKeyText: this.stopShortcutKeyText,
    });

    const attach = () => {
      if (document.body) {
        document.body.appendChild(root);
        this.container = root;

        // 判定当前视口是否属于移动端仿真模式
        this.isMobileMode = isMobileEmulationViewport(window);
        syncMobileEmulationAttribute(root, this.isMobileMode);

        if (this.isMobileMode) {
          if (this.isSuppressedForSubflow) {
            root.setAttribute("data-wbr-suppressed", "true");
          }
          this.positionController.restoreMobileSavedPosition(root);
          this.positionController.applyMobilePillPosition(root);
          this.mobileMenuController.resetIdleTimer();
        } else {
          // PC 桌面端恢复本会话内已保存的拖拽位置（若有）
          this.positionController.restoreSavedPosition(root);
          this.resetCollapseTimer();
        }

        const ticketBtn = root.querySelector("#__wbr_ticket_btn__");
        ticketBtn?.addEventListener(
          "click",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (this._isSaving || this._isClosing) return;
            this.resetDiscardConfirm();
            const clickTimestamp = performance.now();
            const clickEpochMs = getEpochTimestampMs();
            this.callbacks.onStop({
              clickTimestamp,
              clickEpochMs,
              exportMode: "ticket",
            });
          },
          true
        );

        const stopBtn = root.querySelector("#__wbr_stop_btn__");
        stopBtn?.addEventListener(
          "click",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (this._isSaving || this._isClosing) return;
            this.resetDiscardConfirm();
            const clickTimestamp = performance.now();
            const clickEpochMs = getEpochTimestampMs();
            this.callbacks.onStop({
              clickTimestamp,
              clickEpochMs,
              exportMode: "ai",
            });
          },
          true
        );

        const issueBtn = root.querySelector("#__wbr_issue_btn__");
        issueBtn?.addEventListener(
          "click",
          (e: Event) => {
            e.stopPropagation();
            e.preventDefault();
            if (this._isSaving || this._isClosing) return;
            this.resetDiscardConfirm();
            const me = e as MouseEvent;
            this.callbacks.onMarkIssue({ x: me.clientX, y: me.clientY });
          },
          true
        );

        const discardBtn = root.querySelector<HTMLButtonElement>(
          "#__wbr_discard_btn__"
        );
        discardBtn?.addEventListener(
          "click",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (this._isSaving || this._isClosing) return;
            if (!this.isConfirmingDiscard) {
              this.isConfirmingDiscard = true;
              discardBtn.classList?.add("__wbr_confirming__");
              discardBtn.textContent = t("confirmDiscard");
              if (this.discardConfirmTimer) {
                window.clearTimeout(this.discardConfirmTimer);
              }
              this.discardConfirmTimer = window.setTimeout(() => {
                this.resetDiscardConfirm();
              }, 3000);
              return;
            }
            this.resetDiscardConfirm();
            this.callbacks.onDiscard?.();
          },
          true
        );

        const collapseToggleBtn = root.querySelector<HTMLButtonElement>(
          "#__wbr_collapse_toggle_btn__"
        );
        collapseToggleBtn?.addEventListener(
          "click",
          (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (this._isSaving || this._isClosing) return;
            this.toggleManualCollapse();
          },
          true
        );

        this.positionController.bindInteractions(root);

        this.cleanupMobileModeObserver = observeMobileEmulationMode(
          (isMobile: boolean, metrics: ViewportMetrics) => {
            if (this._isClosing || !this.container) return;
            const modeChanged = this.isMobileMode !== isMobile;
            this.isMobileMode = isMobile;
            syncMobileEmulationAttribute(this.container, isMobile);
            if (modeChanged) {
              this.handleModeChange(isMobile);
            } else {
              this.positionController.handleViewportResize(
                this.container,
                metrics
              );
            }
          }
        );

        // PC 自动折叠逻辑（移动端不执行）
        const onMouseEnter = () => {
          if (this._isSaving || this._isClosing || this.isMobileMode) return;
          if (this.isCoarseOrNoHoverPointer() || this.isManuallyCollapsed) {
            return;
          }
          this.isHovering = true;
          this.keepExpanded();
        };
        const onMouseMove = () => {
          if (this._isSaving || this._isClosing || this.isMobileMode) return;
          if (this.isCoarseOrNoHoverPointer() || this.isManuallyCollapsed) {
            return;
          }
          this.keepExpanded();
        };
        const onFocusIn = () => {
          if (this._isSaving || this._isClosing || this.isMobileMode) return;
          if (this.isManuallyCollapsed) return;
          if (this.isHovering) {
            this.keepExpanded();
          } else {
            this.resetCollapseTimer();
          }
        };

        root.addEventListener("mouseenter", onMouseEnter);
        root.addEventListener("mousemove", onMouseMove);
        root.addEventListener("focusin", onFocusIn);

        const onMouseLeave = () => {
          if (this._isSaving || this._isClosing || this.isMobileMode) return;
          this.isHovering = false;
          if (this.isCoarseOrNoHoverPointer() || this.isManuallyCollapsed) {
            return;
          }
          if (this.autoCollapseTimer) {
            window.clearTimeout(this.autoCollapseTimer);
          }
          if (!this.isDragging) {
            this.autoCollapseTimer = window.setTimeout(() => {
              if (
                this.container &&
                !this.isDragging &&
                !this._isSaving &&
                !this.isMobileMode
              ) {
                this.resetDiscardConfirm();
                this.container.classList.add("__wbr_collapsed__");
                this.syncCollapseToggleState();
              }
            }, 1500);
          }
        };

        root.addEventListener("mouseleave", onMouseLeave);

        this.cleanupCollapseListeners = () => {
          root.removeEventListener("mouseenter", onMouseEnter);
          root.removeEventListener("mousemove", onMouseMove);
          root.removeEventListener("focusin", onFocusIn);
          root.removeEventListener("mouseleave", onMouseLeave);
        };

        this.isManuallyCollapsed = false;
        if (!this.isMobileMode) {
          this.resetCollapseTimer();
        }

        this.setIssueSelecting(false);
        this.updateLanguage();
        this.syncCollapseToggleState();

        this.refreshTimerDisplay();
        this.timerInterval = window.setInterval(
          () => this.refreshTimerDisplay(),
          1000
        );

        void this.guideBubbleController.checkAndShowInitial(root);
      } else {
        window.addEventListener("DOMContentLoaded", attach, { once: true });
      }
    };
    attach();
  }

  private syncCollapseToggleState(): void {
    const toggleBtn = this.container?.querySelector<HTMLButtonElement>(
      "#__wbr_collapse_toggle_btn__"
    );
    if (!toggleBtn || !this.container) return;
    const isCollapsed = this.container.classList.contains("__wbr_collapsed__");
    const tooltip = isCollapsed
      ? t("widgetExpandTooltip")
      : t("widgetCollapseTooltip");
    toggleBtn.textContent = isCollapsed ? "▴" : "▾";
    toggleBtn.title = tooltip;
    toggleBtn.setAttribute?.("aria-label", tooltip);
    toggleBtn.setAttribute?.("aria-expanded", isCollapsed ? "false" : "true");
  }

  private toggleManualCollapse(): void {
    if (!this.container || this._isSaving || this._isClosing) return;
    const isCollapsed = this.container.classList.contains("__wbr_collapsed__");
    if (isCollapsed) {
      this.isManuallyCollapsed = false;
      this.container.classList.remove("__wbr_collapsed__");
      this.syncCollapseToggleState();
      this.positionController.applyPosition(this.container, {
        right: this.container.style.right,
        top: this.container.style.top,
      });
      this.guideBubbleController.syncPosition(this.container);
      this.resetCollapseTimer();
    } else {
      this.isManuallyCollapsed = true;
      if (this.autoCollapseTimer) {
        window.clearTimeout(this.autoCollapseTimer);
        this.autoCollapseTimer = undefined;
      }
      this.resetDiscardConfirm();
      this.container.classList.add("__wbr_collapsed__");
      this.syncCollapseToggleState();
      this.guideBubbleController.syncPosition(this.container);
    }
  }

  private resetCollapseTimer(): void {
    if (this._isSaving || this.isMobileMode) return;
    if (this.guideBubbleController.isShowing()) {
      this.keepExpanded();
      return;
    }
    if (this.autoCollapseTimer) {
      window.clearTimeout(this.autoCollapseTimer);
      this.autoCollapseTimer = undefined;
    }
    if (this.isManuallyCollapsed) {
      return;
    }
    if (this.container) {
      this.container.classList.remove("__wbr_collapsed__");
      this.syncCollapseToggleState();
    }
    if (this.isCoarseOrNoHoverPointer()) {
      return;
    }
    if (!this.isDragging && !this.isHovering) {
      this.autoCollapseTimer = window.setTimeout(() => {
        if (
          this.container &&
          !this.isDragging &&
          !this._isSaving &&
          !this.isMobileMode
        ) {
          this.resetDiscardConfirm();
          this.container.classList.add("__wbr_collapsed__");
          this.syncCollapseToggleState();
        }
      }, 1500);
    }
  }

  private resetDiscardConfirm(): void {
    if (this.discardConfirmTimer) {
      window.clearTimeout(this.discardConfirmTimer);
      this.discardConfirmTimer = undefined;
    }
    if (!this.isConfirmingDiscard) return;
    this.isConfirmingDiscard = false;
    const discardBtn = this.container?.querySelector<HTMLButtonElement>(
      "#__wbr_discard_btn__"
    );
    if (discardBtn) {
      discardBtn.classList?.remove("__wbr_confirming__");
      discardBtn.textContent = t("discardRecording");
    }
    this.mobileMenuController.resetDiscardConfirmUi();
  }

  private keepExpanded(): void {
    if (this.autoCollapseTimer) {
      window.clearTimeout(this.autoCollapseTimer);
      this.autoCollapseTimer = undefined;
    }
    if (this.container) {
      this.container.classList.remove("__wbr_collapsed__");
      this.syncCollapseToggleState();
    }
  }

  /**
   * 平滑淡出并卸载悬浮条挂件。
   * 导出完成后展示 Toast 的同时触发，避免突然闪退消失。
   */
  closeSmoothly(durationMs = 260): Promise<void> {
    if (this.closePromise) return this.closePromise;
    if (!this.container) {
      this.unmount();
      return Promise.resolve();
    }
    const safeDuration = Number.isFinite(durationMs)
      ? Math.max(0, durationMs)
      : 260;
    if (
      safeDuration <= 0 ||
      (typeof document !== "undefined" && document.hidden)
    ) {
      this.unmount();
      return Promise.resolve();
    }
    this._isClosing = true;
    this.mobileMenuController.close();
    this.container.classList.add("__wbr_closing__");
    this.closePromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve;
      this.closeTimer = window.setTimeout(() => {
        this.finishClosing();
      }, safeDuration);
    });
    return this.closePromise;
  }

  private finishClosing(): void {
    if (this.closeTimer) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = undefined;
    }
    this.unmount();
  }

  unmount(): void {
    if (this.closeTimer) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = undefined;
    }
    const resolve = this.closeResolve;
    this.closeResolve = undefined;
    this.closePromise = undefined;
    this._isClosing = false;
    this._isSaving = false;
    this.isHovering = false;
    this.isManuallyCollapsed = false;
    this.isSelectingIssue = false;
    this.resetDiscardConfirm();

    this.mobileMenuController.unmount();
    if (this.cleanupMobileModeObserver) {
      this.cleanupMobileModeObserver();
      this.cleanupMobileModeObserver = undefined;
    }
    this.positionController.teardown();
    this.guideBubbleController.unmount();
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = undefined;
    }
    if (this.autoCollapseTimer) {
      window.clearTimeout(this.autoCollapseTimer);
      this.autoCollapseTimer = undefined;
    }
    if (this.cleanupCollapseListeners) {
      this.cleanupCollapseListeners();
      this.cleanupCollapseListeners = undefined;
    }
    if (this.container) {
      this.container.remove();
      this.container = undefined;
    }
    resolve?.();
  }

  setSavingState(saving: boolean, messageText?: string): void {
    if (this._isClosing) return;
    this._isSaving = saving;
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = undefined;
    }
    if (this.autoCollapseTimer) {
      window.clearTimeout(this.autoCollapseTimer);
      this.autoCollapseTimer = undefined;
    }
    this.mobileMenuController.clearIdleTimer();
    if (!this.container) return;
    if (saving) {
      this.mobileMenuController.close();
      this.isHovering = false;
      this.positionController.setIsDragging(false);
      this.isManuallyCollapsed = false;
      this.resetDiscardConfirm();
      this.container.classList.remove("__wbr_collapsed__");
      this.container.classList.remove("__wbr_idle_dim__");
      this.container.classList.add("__wbr_saving__");
      this.syncCollapseToggleState();
      const display = this.container.querySelector("#__wbr_timer_display__");
      if (display) {
        display.innerHTML = `<span class="__wbr_spinner"></span>${messageText || t("saving")}`;
      }
    } else {
      this.container.classList.remove("__wbr_saving__");
      this.refreshTimerDisplay();
      if (!this.timerInterval) {
        this.timerInterval = window.setInterval(
          () => this.refreshTimerDisplay(),
          1000
        );
      }
      if (this.isMobileMode) {
        this.mobileMenuController.resetIdleTimer();
      } else {
        this.resetCollapseTimer();
      }
    }
  }

  /**
   * 刷新录制计时显示（mm:ss）。供 1s 计时器与 setSavingState(false) 恢复共用；
   * 保存期间（_isSaving）不更新，避免覆盖 spinner 文案。
   */
  private refreshTimerDisplay(): void {
    if (this._isSaving) return;
    const isPaused =
      this.callbacks.isPaused?.() || this.callbacks.isIdlePaused();
    this.updatePauseState(isPaused);

    const timerText = this.getFormattedTimerText();
    const display = this.container?.querySelector("#__wbr_timer_display__");
    if (display) {
      display.textContent = timerText;
    }
    this.mobileMenuController.updateTimerText(timerText);
  }

  setIssueSelecting(selecting: boolean): void {
    this.isSelectingIssue = selecting;
    const button =
      this.container?.querySelector<HTMLButtonElement>("#__wbr_issue_btn__");
    if (button) {
      button.disabled = selecting;
      button.textContent = selecting
        ? t("selecting")
        : `${t("markIssue")} (${this.shortcutKeyText})`;
      button.style.opacity = selecting ? ".72" : "1";
    }
    this.mobileMenuController.setIssueSelecting(selecting);
  }

  updateLanguage(): void {
    if (this._isClosing || this._isSaving || !this.container) return;
    const handle =
      this.container.querySelector<HTMLElement>(".__wbr_drag_handle");
    if (handle) handle.title = t("dragToMove");

    const issueBtn =
      this.container.querySelector<HTMLButtonElement>("#__wbr_issue_btn__");
    if (issueBtn) {
      issueBtn.title = t("widgetToolbarIssueTooltip", [this.shortcutKeyText]);
      issueBtn.textContent = this.isSelectingIssue
        ? t("selecting")
        : `${t("markIssue")} (${this.shortcutKeyText})`;
    }

    const ticketBtn = this.container.querySelector<HTMLButtonElement>(
      "#__wbr_ticket_btn__"
    );
    if (ticketBtn) {
      ticketBtn.title = t("widgetToolbarTicketTooltip");
      ticketBtn.textContent = t("createTicket");
    }

    const stopBtn =
      this.container.querySelector<HTMLButtonElement>("#__wbr_stop_btn__");
    if (stopBtn) {
      stopBtn.title = t("widgetToolbarStopTooltip", [this.stopShortcutKeyText]);
      stopBtn.textContent = t("stopRecording");
    }

    const discardBtn = this.container.querySelector<HTMLButtonElement>(
      "#__wbr_discard_btn__"
    );
    if (discardBtn) {
      discardBtn.title = t("widgetToolbarDiscardTooltip");
      discardBtn.textContent = this.isConfirmingDiscard
        ? t("confirmDiscard")
        : t("discardRecording");
    }

    this.syncCollapseToggleState();
    this.mobileMenuController.updateLanguage();
    this.guideBubbleController.updateLanguage();
  }

  updatePauseState(paused: boolean): void {
    if (this._isClosing || this._isSaving || !this.container) return;
    const dot = this.container.querySelector<HTMLElement>(".__wbr_dot");
    const recTag =
      this.container.querySelector<HTMLElement>("[data-wbr-rec-tag]");
    if (dot) {
      dot.style.setProperty(
        "background",
        paused ? "#ffc107" : "#f53f3f",
        "important"
      );
      dot.style.setProperty(
        "animation",
        paused ? "none" : "wbr-pulse 1.5s infinite",
        "important"
      );
    }
    if (recTag) {
      const isIdle = paused && this.callbacks.isIdlePaused();
      recTag.textContent = paused
        ? isIdle
          ? t("idlePaused")
          : t("widgetPaused")
        : "REC";
      recTag.style.color = paused ? "#ffc107" : "#fff";
    }
  }

  updateHealth(
    health?: import("../../../shared/protocol").RecordingHealthInfo
  ): void {
    if (this._isClosing || this._isSaving || !health) return;
    this.currentHealthMessage =
      health.code !== "RECORDING" && health.message
        ? health.message
        : undefined;

    if (!this.container) return;
    const dot = this.container.querySelector<HTMLElement>(".__wbr_dot");
    const recTag =
      this.container.querySelector<HTMLElement>("[data-wbr-rec-tag]");
    const msgEl = this.container.querySelector<HTMLElement>(
      "#__wbr_health_msg__"
    );

    if (dot) {
      dot.style.setProperty("background", health.badgeColor, "important");
      dot.style.setProperty(
        "animation",
        health.code === "RECORDING" ? "wbr-pulse 1.5s infinite" : "none",
        "important"
      );
    }
    if (recTag) {
      recTag.textContent = health.badgeText;
      recTag.style.color = health.badgeColor;
    }
    if (msgEl) {
      if (health.code !== "RECORDING" && health.message) {
        msgEl.style.display = "inline-block";
        msgEl.textContent = `⚠️ ${health.message}`;
        msgEl.title = health.message;
      } else {
        msgEl.style.display = "none";
        msgEl.textContent = "";
      }
    }

    this.mobileMenuController.updateHealth(this.currentHealthMessage);
  }

  showToast(
    message: string,
    durationMs: number = 4000,
    tone: "normal" | "error" = "normal",
    action?: ToastAction
  ): void {
    showWidgetToast(message, durationMs, tone, action);
  }
}
