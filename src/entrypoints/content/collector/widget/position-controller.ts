import {
  getViewportMetrics,
  type ViewportMetrics,
} from "../../../../shared/ui/mobile-emulation-mode.ts";

export interface PositionHost {
  getContainer(): HTMLDivElement | undefined;
  isMobileMode(): boolean;
  isSaving(): boolean;
  isClosing(): boolean;
  isSuppressedForSubflow(): boolean;
  getSessionId(): string | undefined;
  onResetDiscardConfirm(): void;
  onPcDragStart(): void;
  onPcDragMove(root: HTMLElement): void;
  onPcDragEnd(): void;
  onMobileDragStart(): void;
  onMobileTap(): void;
  onMobileEdgeApplied(edge: "left" | "right"): void;
  onViewportResized(root: HTMLElement, isMobile: boolean): void;
  onMobileIdleTouch(): void;
}

export class WidgetPositionController {
  private mobileEdge: "left" | "right" = "right";
  private mobileYRatio = 0.62;
  private dragging = false;
  private cleanupDragListenersFn?: () => void;
  private cleanupDragHandleListenerFn?: () => void;
  private cleanupResizeListenersFn?: () => void;
  private cleanupMobilePointerListenersFn?: () => void;
  private readonly host: PositionHost;

  constructor(host: PositionHost) {
    this.host = host;
  }

  getMobileEdge(): "left" | "right" {
    return this.mobileEdge;
  }

  getMobileYRatio(): number {
    return this.mobileYRatio;
  }

  getIsDragging(): boolean {
    return this.dragging;
  }

  setIsDragging(dragging: boolean): void {
    this.dragging = dragging;
  }

  getCleanupDragListeners(): (() => void) | undefined {
    return this.cleanupDragListenersFn;
  }

  /**
   * 新录制会话开始时调用：清除已保存的拖拽位置，挂件回到默认位置。
   * 与 restoreSavedPosition 配合：同一会话内重挂载（标记问题后返回/页面刷新）保留用户拖拽的位置，
   * 仅真正开始新会话时重置，避免挂件反复跳回默认位置遮挡页面内容。
   */
  resetPosition(): void {
    try {
      this.mobileEdge = "right";
      this.mobileYRatio = 0.62;
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.removeItem("__wbr_widget_pos__");
      }
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        void chrome.storage.local
          .remove("__wbr_widget_pos__")
          .catch(() => undefined);
      }
    } catch {}
  }

  /**
   * PC 端：应用位置并做视口边界钳制（right/top 定位）。
   */
  applyPosition(
    root: HTMLElement,
    saved: {
      sessionId?: string;
      right?: string;
      top?: string;
      edge?: string;
      yRatio?: number;
    }
  ): boolean {
    if (this.host.isMobileMode()) return false;
    if (saved?.edge !== undefined || saved?.yRatio !== undefined) return false;
    const currentSessionId = this.host.getSessionId();
    if (
      saved.sessionId &&
      currentSessionId &&
      saved.sessionId !== currentSessionId
    ) {
      return false;
    }
    const rightPx = Number.parseFloat(saved?.right ?? "");
    const topPx = Number.parseFloat(saved?.top ?? "");
    if (!Number.isFinite(rightPx) || !Number.isFinite(topPx)) return false;

    const winWidth =
      window.innerWidth || document.documentElement?.clientWidth || 1024;
    const winHeight =
      window.innerHeight || document.documentElement?.clientHeight || 768;
    const rect = root.getBoundingClientRect();
    const maxRight = Math.max(0, winWidth - rect.width);
    const maxTop = Math.max(0, winHeight - rect.height);
    const right = Math.min(Math.max(0, rightPx), maxRight);
    const top = Math.min(Math.max(0, topPx), maxTop);

    root.style.setProperty("top", `${top}px`, "important");
    root.style.setProperty("right", `${right}px`, "important");
    root.style.setProperty("bottom", "auto", "important");
    root.style.setProperty("left", "auto", "important");
    return true;
  }

  /**
   * PC 端：恢复本会话内已保存的拖拽位置（right/top 定位）。
   */
  restoreSavedPosition(root: HTMLElement): void {
    if (this.host.isMobileMode()) return;
    try {
      let restored = false;
      if (typeof sessionStorage !== "undefined") {
        const raw = sessionStorage.getItem("__wbr_widget_pos__");
        if (raw) {
          const saved = JSON.parse(raw) as {
            sessionId?: string;
            right?: string;
            top?: string;
            edge?: "left" | "right";
            yRatio?: number;
          };
          if (saved && !saved.edge && saved.yRatio === undefined) {
            restored = this.applyPosition(root, saved);
          }
        }
      }
      if (!restored && typeof chrome !== "undefined" && chrome.storage?.local) {
        void chrome.storage.local
          .get(["__wbr_widget_pos__"])
          .then((res) => {
            if (
              res?.__wbr_widget_pos__ &&
              this.host.getContainer() === root &&
              !this.host.isMobileMode()
            ) {
              const saved = res.__wbr_widget_pos__ as {
                sessionId?: string;
                right?: string;
                top?: string;
                edge?: "left" | "right";
                yRatio?: number;
              };
              if (saved && !saved.edge && saved.yRatio === undefined) {
                this.applyPosition(root, saved);
              }
            }
          })
          .catch(() => undefined);
      }
    } catch {
      // 存储不可用或数据损坏时静默回退默认位置
    }
  }

  /**
   * 移动仿真态：停靠胶囊吸附位置计算与应用（避开顶部 56px 与底部 76px 保护区）。
   */
  applyMobilePillPosition(root: HTMLElement): void {
    const metrics = getViewportMetrics(window);
    const h = root.offsetHeight || 32;
    const top = Math.round(this.mobileYRatio * metrics.height);
    const minTop = 56;
    const maxTop = Math.max(minTop, metrics.height - 76 - h);
    const clampedTop = Math.min(Math.max(minTop, top), maxTop);

    root.setAttribute("data-wbr-edge", this.mobileEdge);
    root.style.setProperty("top", `${clampedTop}px`, "important");
    root.style.setProperty("bottom", "auto", "important");
    if (this.mobileEdge === "right") {
      root.style.setProperty("right", "0px", "important");
      root.style.setProperty("left", "auto", "important");
    } else {
      root.style.setProperty("left", "0px", "important");
      root.style.setProperty("right", "auto", "important");
    }

    const arrowEl = root.querySelector(".__wbr_mobile_arrow__");
    if (arrowEl) {
      arrowEl.textContent = this.mobileEdge === "right" ? "‹" : "›";
    }
  }

  /**
   * 移动仿真态：恢复会话内保存的贴边状态 { edge, yRatio }。
   */
  restoreMobileSavedPosition(root: HTMLElement): void {
    try {
      let restored = false;
      if (typeof sessionStorage !== "undefined") {
        const raw = sessionStorage.getItem("__wbr_widget_pos__");
        if (raw) {
          const saved = JSON.parse(raw) as {
            sessionId?: string;
            edge?: "left" | "right";
            yRatio?: number;
            top?: string;
          };
          const currentSessionId = this.host.getSessionId();
          if (
            !saved.sessionId ||
            !currentSessionId ||
            saved.sessionId === currentSessionId
          ) {
            if (saved.edge === "left" || saved.edge === "right") {
              this.mobileEdge = saved.edge;
            }
            if (
              typeof saved.yRatio === "number" &&
              Number.isFinite(saved.yRatio)
            ) {
              this.mobileYRatio = Math.min(Math.max(0.08, saved.yRatio), 0.92);
            } else if (saved.top) {
              const topPx = Number.parseFloat(saved.top);
              const vh = window.innerHeight || 768;
              if (Number.isFinite(topPx) && vh > 0) {
                this.mobileYRatio = Math.min(Math.max(0.08, topPx / vh), 0.92);
              }
            }
            restored = true;
          }
        }
      }
      if (!restored && typeof chrome !== "undefined" && chrome.storage?.local) {
        void chrome.storage.local
          .get(["__wbr_widget_pos__"])
          .then((res) => {
            if (
              res?.__wbr_widget_pos__ &&
              this.host.getContainer() === root &&
              this.host.isMobileMode()
            ) {
              const saved = res.__wbr_widget_pos__ as
                | {
                    sessionId?: string;
                    edge?: "left" | "right";
                    yRatio?: number;
                    top?: string;
                  }
                | undefined;
              if (!saved) return;
              const currentSessionId = this.host.getSessionId();
              if (
                !saved.sessionId ||
                !currentSessionId ||
                saved.sessionId === currentSessionId
              ) {
                if (saved.edge === "left" || saved.edge === "right") {
                  this.mobileEdge = saved.edge;
                }
                if (
                  typeof saved.yRatio === "number" &&
                  Number.isFinite(saved.yRatio)
                ) {
                  this.mobileYRatio = Math.min(
                    Math.max(0.08, saved.yRatio),
                    0.92
                  );
                }
                this.applyMobilePillPosition(root);
              }
            }
          })
          .catch(() => undefined);
      }
    } catch {}
  }

  /**
   * 移动仿真态：更新贴边方向与 Y 比例并持久化。
   */
  setMobileEdgeAndY(edge: "left" | "right", yRatio: number): void {
    this.mobileEdge = edge;
    this.mobileYRatio = Math.min(Math.max(0.08, yRatio), 0.92);
    const container = this.host.getContainer();
    if (container) {
      this.applyMobilePillPosition(container);
    }
    try {
      const currentSessionId = this.host.getSessionId();
      const savedPos = {
        sessionId: currentSessionId,
        edge: this.mobileEdge,
        yRatio: this.mobileYRatio,
      };
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem("__wbr_widget_pos__", JSON.stringify(savedPos));
      }
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        void chrome.storage.local
          .set({ __wbr_widget_pos__: savedPos })
          .catch(() => undefined);
      }
    } catch {}

    this.host.onMobileEdgeApplied(this.mobileEdge);
  }

  handleViewportResize(root: HTMLElement, _metrics: ViewportMetrics): void {
    if (this.host.isMobileMode()) {
      if (!this.dragging) {
        this.applyMobilePillPosition(root);
      }
      this.host.onViewportResized(root, true);
    } else {
      this.applyPosition(root, {
        right: root.style.right,
        top: root.style.top,
      });
      this.host.onViewportResized(root, false);
    }
  }

  bindInteractions(root: HTMLElement): void {
    // PC 拖拽手柄逻辑（Pointer Events 兼容鼠标）
    const dragHandle = root.querySelector<HTMLElement>(".__wbr_drag_handle");
    if (dragHandle) {
      const onPointerDown = (e: PointerEvent) => {
        if (this.host.isMobileMode()) return;
        if (typeof e.button === "number" && e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        if (this.host.isSaving() || this.host.isClosing()) return;
        this.host.onResetDiscardConfirm();
        this.dragging = true;
        this.host.onPcDragStart();

        const pointerId = e.pointerId;
        try {
          (dragHandle as any).setPointerCapture?.(pointerId);
        } catch {}

        const rect = root.getBoundingClientRect();
        const offsetX = e.clientX - rect.left;
        const offsetY = e.clientY - rect.top;

        const onPointerMove = (moveEvt: PointerEvent) => {
          if (
            pointerId !== undefined &&
            moveEvt.pointerId !== undefined &&
            moveEvt.pointerId !== pointerId
          ) {
            return;
          }
          moveEvt.preventDefault?.();
          const winWidth =
            window.innerWidth || document.documentElement?.clientWidth || 1024;
          const winHeight =
            window.innerHeight || document.documentElement?.clientHeight || 768;
          const currentRect = root.getBoundingClientRect();
          const widgetWidth = Number.isFinite(currentRect.width)
            ? currentRect.width
            : rect.width;
          const widgetHeight = Number.isFinite(currentRect.height)
            ? currentRect.height
            : rect.height;

          let left = moveEvt.clientX - offsetX;
          let top = moveEvt.clientY - offsetY;

          const maxLeft = Math.max(0, winWidth - widgetWidth);
          const maxTop = Math.max(0, winHeight - widgetHeight);
          left = Math.min(Math.max(0, left), maxLeft);
          top = Math.min(Math.max(0, top), maxTop);

          const right = Math.max(0, winWidth - (left + widgetWidth));

          const topPx = `${top}px`;
          const rightPx = `${right}px`;
          root.style.setProperty("top", topPx, "important");
          root.style.setProperty("right", rightPx, "important");
          root.style.setProperty("bottom", "auto", "important");
          root.style.setProperty("left", "auto", "important");
          this.host.onPcDragMove(root);
        };

        const cleanupActiveDrag = () => {
          this.dragging = false;
          window.removeEventListener?.(
            "pointermove",
            onPointerMove as EventListener
          );
          window.removeEventListener?.(
            "pointerup",
            onPointerEnd as EventListener
          );
          window.removeEventListener?.(
            "pointercancel",
            onPointerEnd as EventListener
          );
          try {
            if (pointerId !== undefined) {
              (dragHandle as any).releasePointerCapture?.(pointerId);
            }
          } catch {}
        };

        const onPointerEnd = (endEvt?: PointerEvent) => {
          if (
            endEvt &&
            pointerId !== undefined &&
            endEvt.pointerId !== undefined &&
            endEvt.pointerId !== pointerId
          ) {
            return;
          }
          if (!this.dragging) return;
          cleanupActiveDrag();
          this.cleanupDragListenersFn = undefined;

          try {
            const currentSessionId = this.host.getSessionId();
            const savedPos = {
              sessionId: currentSessionId,
              right: root.style.right,
              top: root.style.top,
            };
            if (typeof sessionStorage !== "undefined") {
              sessionStorage.setItem(
                "__wbr_widget_pos__",
                JSON.stringify(savedPos)
              );
            }
            if (typeof chrome !== "undefined" && chrome.storage?.local) {
              void chrome.storage.local
                .set({ __wbr_widget_pos__: savedPos })
                .catch(() => undefined);
            }
          } catch {}

          this.host.onPcDragEnd();
        };

        this.cleanupDragListenersFn?.();
        this.cleanupDragListenersFn = cleanupActiveDrag;
        window.addEventListener?.(
          "pointermove",
          onPointerMove as EventListener
        );
        window.addEventListener?.("pointerup", onPointerEnd as EventListener);
        window.addEventListener?.(
          "pointercancel",
          onPointerEnd as EventListener
        );
      };

      dragHandle.addEventListener(
        "pointerdown",
        onPointerDown as EventListener
      );
      this.cleanupDragHandleListenerFn = () => {
        dragHandle.removeEventListener?.(
          "pointerdown",
          onPointerDown as EventListener
        );
      };
    }

    // 移动仿真态：全胶囊拖拽 + 自动左右磁吸 + 轻点展开侧边菜单
    let mobilePointerDown = false;
    let mobileStartX = 0;
    let mobileStartY = 0;
    let mobileInitialLeft = 0;
    let mobileInitialTop = 0;
    let mobileMoved = false;

    const onRootPointerDown = (e: PointerEvent) => {
      if (!this.host.isMobileMode()) return;
      if (typeof e.button === "number" && e.button !== 0) return;
      if (
        this.host.isSaving() ||
        this.host.isClosing() ||
        this.host.isSuppressedForSubflow()
      )
        return;
      e.stopPropagation();
      e.preventDefault();

      this.host.onResetDiscardConfirm();
      this.host.onMobileIdleTouch();

      const pointerId = e.pointerId;
      try {
        (root as any).setPointerCapture?.(pointerId);
      } catch {}

      const rect = root.getBoundingClientRect();
      mobilePointerDown = true;
      mobileMoved = false;
      mobileStartX = e.clientX;
      mobileStartY = e.clientY;
      mobileInitialLeft = rect.left;
      mobileInitialTop = rect.top;

      const onPointerMove = (moveEvt: PointerEvent) => {
        if (!mobilePointerDown) return;
        if (
          pointerId !== undefined &&
          moveEvt.pointerId !== undefined &&
          moveEvt.pointerId !== pointerId
        ) {
          return;
        }
        moveEvt.preventDefault?.();

        const dx = moveEvt.clientX - mobileStartX;
        const dy = moveEvt.clientY - mobileStartY;
        const dist = Math.hypot(dx, dy);

        if (!mobileMoved) {
          if (dist >= 6) {
            mobileMoved = true;
            this.dragging = true;
            this.host.onMobileDragStart();
          }
        }

        if (mobileMoved) {
          const metrics = getViewportMetrics(window);
          const w = root.offsetWidth || 68;
          const h = root.offsetHeight || 32;

          let currentLeft = mobileInitialLeft + dx;
          let currentTop = mobileInitialTop + dy;

          currentLeft = Math.min(Math.max(0, currentLeft), metrics.width - w);
          currentTop = Math.min(
            Math.max(56, currentTop),
            Math.max(56, metrics.height - 76 - h)
          );

          root.style.setProperty("left", `${currentLeft}px`, "important");
          root.style.setProperty("top", `${currentTop}px`, "important");
          root.style.setProperty("right", "auto", "important");
          root.style.setProperty("bottom", "auto", "important");
          root.style.setProperty("cursor", "grabbing", "important");
        }
      };

      const cleanupMobileDrag = () => {
        mobilePointerDown = false;
        window.removeEventListener?.(
          "pointermove",
          onPointerMove as EventListener
        );
        window.removeEventListener?.(
          "pointerup",
          onPointerEnd as EventListener
        );
        window.removeEventListener?.(
          "pointercancel",
          onPointerEnd as EventListener
        );
        root.style?.removeProperty?.("cursor");
        try {
          if (pointerId !== undefined) {
            (root as any).releasePointerCapture?.(pointerId);
          }
        } catch {}
        this.cleanupDragListenersFn = undefined;
      };

      this.cleanupDragListenersFn?.();
      this.cleanupDragListenersFn = cleanupMobileDrag;

      const onPointerEnd = (endEvt?: PointerEvent) => {
        if (!mobilePointerDown) return;
        if (
          endEvt &&
          pointerId !== undefined &&
          endEvt.pointerId !== undefined &&
          endEvt.pointerId !== pointerId
        ) {
          return;
        }
        cleanupMobileDrag();

        if (!mobileMoved) {
          // 移动距离 < 6px：判为轻点，展开/收起侧边紧凑菜单
          this.dragging = false;
          this.host.onMobileTap();
        } else {
          // 移动距离 >= 6px：松手自动沿 X 轴吸附最近左/右边缘
          this.dragging = false;
          const metrics = getViewportMetrics(window);
          const currentRect = root.getBoundingClientRect();
          const centerX = currentRect.left + currentRect.width / 2;
          const targetEdge: "left" | "right" =
            centerX < metrics.width / 2 ? "left" : "right";
          const clampedTop = Math.min(
            Math.max(56, currentRect.top),
            Math.max(56, metrics.height - 76 - currentRect.height)
          );
          this.setMobileEdgeAndY(targetEdge, clampedTop / metrics.height);
        }
        this.host.onMobileIdleTouch();
      };

      window.addEventListener?.("pointermove", onPointerMove as EventListener);
      window.addEventListener?.("pointerup", onPointerEnd as EventListener);
      window.addEventListener?.("pointercancel", onPointerEnd as EventListener);
    };

    root.addEventListener("pointerdown", onRootPointerDown as EventListener);
    this.cleanupMobilePointerListenersFn = () => {
      root.removeEventListener(
        "pointerdown",
        onRootPointerDown as EventListener
      );
    };

    // 视口与移动仿真模式响应监听
    const onViewportResize = () => {
      if (this.host.isClosing() || !this.host.getContainer()) return;
      if (this.host.isMobileMode()) {
        if (!this.dragging) {
          this.applyMobilePillPosition(root);
        }
        this.host.onViewportResized(root, true);
      } else {
        this.applyPosition(root, {
          right: root.style.right,
          top: root.style.top,
        });
        this.host.onViewportResized(root, false);
      }
    };
    window.addEventListener?.("resize", onViewportResize);
    window.visualViewport?.addEventListener?.("resize", onViewportResize);
    this.cleanupResizeListenersFn = () => {
      window.removeEventListener?.("resize", onViewportResize);
      window.visualViewport?.removeEventListener?.("resize", onViewportResize);
    };
  }

  teardown(): void {
    this.dragging = false;
    if (this.cleanupMobilePointerListenersFn) {
      this.cleanupMobilePointerListenersFn();
      this.cleanupMobilePointerListenersFn = undefined;
    }
    if (this.cleanupDragListenersFn) {
      this.cleanupDragListenersFn();
      this.cleanupDragListenersFn = undefined;
    }
    if (this.cleanupDragHandleListenerFn) {
      this.cleanupDragHandleListenerFn();
      this.cleanupDragHandleListenerFn = undefined;
    }
    if (this.cleanupResizeListenersFn) {
      this.cleanupResizeListenersFn();
      this.cleanupResizeListenersFn = undefined;
    }
  }
}
