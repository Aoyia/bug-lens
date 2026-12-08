import { getViewportMetrics } from "../../../../shared/ui/mobile-emulation-mode.ts";
import {
  clamp,
  setBoxPos,
  type DockEdge,
  type WidgetContext,
} from "./templates.ts";

const POS_KEY = "__wbr_widget_pos__";
const TOP_SAFE = 56;
const BOTTOM_SAFE = 76;
const TAP_SLOP_PX = 6;

type SavedPos = {
  sessionId?: string;
  right?: string;
  top?: string;
  edge?: DockEdge;
  yRatio?: number;
};

export interface PositionCallbacks {
  onPcDragStart(): void;
  onPcDragMove(root: HTMLElement): void;
  onPcDragEnd(): void;
  onMobileDragStart(): void;
  onMobileTap(): void;
  onMobileEdgeApplied(edge: DockEdge): void;
  onViewportResized(root: HTMLElement, isMobile: boolean): void;
  onMobileIdleTouch(): void;
}

/** 统一位置存储 + 单一 Pointer 拖拽状态机（桌面端自由定位 / 移动端磁吸胶囊） */
export class WidgetPositionController {
  private cleanupActiveDragFn?: () => void;
  private cleanups: Array<() => void> = [];

  constructor(
    private readonly ctx: WidgetContext,
    private readonly cb: PositionCallbacks
  ) {}

  getCleanupDragListeners(): (() => void) | undefined {
    return this.cleanupActiveDragFn;
  }

  resetPosition(): void {
    try {
      this.ctx.mobileEdge = "right";
      this.ctx.mobileYRatio = 0.62;
      if (typeof sessionStorage !== "undefined")
        sessionStorage.removeItem(POS_KEY);
      if (typeof chrome !== "undefined" && chrome.storage?.local)
        void chrome.storage.local.remove(POS_KEY).catch(() => undefined);
    } catch {}
  }

  private persistPos(pos: SavedPos): void {
    try {
      if (typeof sessionStorage !== "undefined")
        sessionStorage.setItem(POS_KEY, JSON.stringify(pos));
      if (typeof chrome !== "undefined" && chrome.storage?.local)
        void chrome.storage.local
          .set({ [POS_KEY]: pos })
          .catch(() => undefined);
    } catch {}
  }

  private readPos(apply: (saved: SavedPos) => boolean): void {
    try {
      if (typeof sessionStorage !== "undefined") {
        const raw = sessionStorage.getItem(POS_KEY);
        if (raw && apply(JSON.parse(raw) as SavedPos)) return;
      }
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        void chrome.storage.local
          .get([POS_KEY])
          .then((r) => {
            if (r?.[POS_KEY]) apply(r[POS_KEY] as SavedPos);
          })
          .catch(() => undefined);
      }
    } catch {}
  }

  private isSessionMatch(saved: SavedPos): boolean {
    const cur = this.ctx.getSessionId();
    return !saved.sessionId || !cur || saved.sessionId === cur;
  }

  applyPosition(root: HTMLElement, saved: SavedPos): boolean {
    if (
      this.ctx.isMobileMode ||
      saved.edge !== undefined ||
      saved.yRatio !== undefined ||
      !this.isSessionMatch(saved)
    )
      return false;
    const rightPx = Number.parseFloat(saved.right ?? "");
    const topPx = Number.parseFloat(saved.top ?? "");
    if (!Number.isFinite(rightPx) || !Number.isFinite(topPx)) return false;
    const vw =
      window.innerWidth || document.documentElement?.clientWidth || 1024;
    const vh =
      window.innerHeight || document.documentElement?.clientHeight || 768;
    const rect = root.getBoundingClientRect();
    setBoxPos(root, {
      top: `${clamp(topPx, 0, Math.max(0, vh - rect.height))}px`,
      right: `${clamp(rightPx, 0, Math.max(0, vw - rect.width))}px`,
      bottom: "auto",
      left: "auto",
    });
    return true;
  }

  applyMobilePillPosition(root: HTMLElement): void {
    const { height } = getViewportMetrics(window);
    const maxTop = Math.max(
      TOP_SAFE,
      height - BOTTOM_SAFE - (root.offsetHeight || 32)
    );
    const top = clamp(
      Math.round(this.ctx.mobileYRatio * height),
      TOP_SAFE,
      maxTop
    );
    const isRight = this.ctx.mobileEdge === "right";
    root.setAttribute("data-wbr-edge", this.ctx.mobileEdge);
    setBoxPos(root, {
      top: `${top}px`,
      bottom: "auto",
      right: isRight ? "0px" : "auto",
      left: isRight ? "auto" : "0px",
    });
    const arrow = this.ctx.renderRoot?.querySelector(".__wbr_mobile_arrow__");
    if (arrow) arrow.textContent = isRight ? "‹" : "›";
  }

  restorePosition(root: HTMLElement): void {
    this.readPos((saved) => {
      if (this.ctx.container !== root || !this.isSessionMatch(saved))
        return false;
      if (!this.ctx.isMobileMode) return this.applyPosition(root, saved);
      if (saved.edge === "left" || saved.edge === "right")
        this.ctx.mobileEdge = saved.edge;
      if (typeof saved.yRatio === "number" && Number.isFinite(saved.yRatio)) {
        this.ctx.mobileYRatio = clamp(saved.yRatio, 0.08, 0.92);
      } else if (saved.top) {
        const topPx = Number.parseFloat(saved.top);
        const vh = window.innerHeight || 768;
        if (Number.isFinite(topPx) && vh > 0)
          this.ctx.mobileYRatio = clamp(topPx / vh, 0.08, 0.92);
      }
      this.applyMobilePillPosition(root);
      return true;
    });
  }

  setMobileEdgeAndY(edge: DockEdge, yRatio: number): void {
    this.ctx.mobileEdge = edge;
    this.ctx.mobileYRatio = clamp(yRatio, 0.08, 0.92);
    if (this.ctx.container) this.applyMobilePillPosition(this.ctx.container);
    this.persistPos({
      sessionId: this.ctx.getSessionId(),
      edge: this.ctx.mobileEdge,
      yRatio: this.ctx.mobileYRatio,
    });
    this.cb.onMobileEdgeApplied(this.ctx.mobileEdge);
  }

  handleViewportResize(root: HTMLElement): void {
    if (this.ctx.isMobileMode) {
      if (!this.ctx.isDragging) this.applyMobilePillPosition(root);
    } else {
      this.applyPosition(root, {
        right: root.style.right,
        top: root.style.top,
      });
    }
    this.cb.onViewportResized(root, this.ctx.isMobileMode);
  }

  bindInteractions(root: HTMLElement, renderRoot: ParentNode): void {
    const startDrag = (
      e: PointerEvent,
      mode: "desktop" | "mobile",
      captureEl: HTMLElement
    ) => {
      if (
        (typeof e.button === "number" && e.button !== 0) ||
        this.ctx.isSaving ||
        this.ctx.isClosing
      )
        return;
      if (mode === "mobile" && this.ctx.isSuppressed) return;
      e.stopPropagation();
      e.preventDefault();
      this.ctx.resetDiscardConfirm();
      if (mode === "mobile") this.cb.onMobileIdleTouch();

      const pid = e.pointerId;
      try {
        (captureEl as any).setPointerCapture?.(pid);
      } catch {}
      const startRect = root.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const offsetX = startX - startRect.left;
      const offsetY = startY - startRect.top;
      let active = true;
      let moved = mode === "desktop";
      if (mode === "desktop") {
        this.ctx.isDragging = true;
        this.cb.onPcDragStart();
      }

      const ignore = (evt?: PointerEvent) =>
        evt != null &&
        pid !== undefined &&
        evt.pointerId !== undefined &&
        evt.pointerId !== pid;
      const onMove = (ev: PointerEvent) => {
        if (!active || ignore(ev)) return;
        ev.preventDefault?.();
        if (mode === "desktop") {
          const vw =
            window.innerWidth || document.documentElement?.clientWidth || 1024;
          const vh =
            window.innerHeight || document.documentElement?.clientHeight || 768;
          const cur = root.getBoundingClientRect();
          const w = Number.isFinite(cur.width) ? cur.width : startRect.width;
          const h = Number.isFinite(cur.height) ? cur.height : startRect.height;
          const left = clamp(ev.clientX - offsetX, 0, Math.max(0, vw - w));
          setBoxPos(root, {
            top: `${clamp(ev.clientY - offsetY, 0, Math.max(0, vh - h))}px`,
            right: `${Math.max(0, vw - left - w)}px`,
            bottom: "auto",
            left: "auto",
          });
          this.cb.onPcDragMove(root);
          return;
        }
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!moved && Math.hypot(dx, dy) >= TAP_SLOP_PX) {
          moved = true;
          this.ctx.isDragging = true;
          this.cb.onMobileDragStart();
        }
        if (moved) {
          const m = getViewportMetrics(window);
          setBoxPos(root, {
            left: `${clamp(startRect.left + dx, 0, m.width - (root.offsetWidth || 68))}px`,
            top: `${clamp(startRect.top + dy, TOP_SAFE, Math.max(TOP_SAFE, m.height - BOTTOM_SAFE - (root.offsetHeight || 32)))}px`,
            right: "auto",
            bottom: "auto",
          });
          root.style.setProperty("cursor", "grabbing");
        }
      };

      const cleanup = () => {
        active = false;
        this.ctx.isDragging = false;
        for (const t of ["pointermove", "pointerup", "pointercancel"]) {
          window.removeEventListener?.(
            t,
            (t === "pointermove" ? onMove : onEnd) as EventListener
          );
        }
        if (mode === "mobile") root.style?.removeProperty?.("cursor");
        try {
          if (pid !== undefined)
            (captureEl as any).releasePointerCapture?.(pid);
        } catch {}
        this.cleanupActiveDragFn = undefined;
      };

      const onEnd = (ev?: PointerEvent) => {
        if (!active || ignore(ev)) return;
        cleanup();
        if (mode === "desktop") {
          this.persistPos({
            sessionId: this.ctx.getSessionId(),
            right: root.style.right,
            top: root.style.top,
          });
          this.cb.onPcDragEnd();
          return;
        }
        if (!moved) {
          this.cb.onMobileTap();
        } else {
          const m = getViewportMetrics(window);
          const cur = root.getBoundingClientRect();
          const edge: DockEdge =
            cur.left + cur.width / 2 < m.width / 2 ? "left" : "right";
          const top = clamp(
            cur.top,
            TOP_SAFE,
            Math.max(TOP_SAFE, m.height - BOTTOM_SAFE - cur.height)
          );
          this.setMobileEdgeAndY(edge, top / m.height);
        }
        this.cb.onMobileIdleTouch();
      };

      this.cleanupActiveDragFn?.();
      this.cleanupActiveDragFn = cleanup;
      window.addEventListener?.("pointermove", onMove as EventListener);
      window.addEventListener?.("pointerup", onEnd as EventListener);
      window.addEventListener?.("pointercancel", onEnd as EventListener);
    };

    const handle = renderRoot.querySelector<HTMLElement>(".__wbr_drag_handle");
    if (handle) {
      const onPcDown = (e: Event) => {
        if (!this.ctx.isMobileMode)
          startDrag(e as PointerEvent, "desktop", handle);
      };
      handle.addEventListener("pointerdown", onPcDown);
      this.cleanups.push(() =>
        handle.removeEventListener?.("pointerdown", onPcDown)
      );
    }
    const onMobileDown = (e: Event) => {
      if (this.ctx.isMobileMode) startDrag(e as PointerEvent, "mobile", root);
    };
    root.addEventListener("pointerdown", onMobileDown);
    this.cleanups.push(() =>
      root.removeEventListener("pointerdown", onMobileDown)
    );

    const onResize = () => {
      if (!this.ctx.isClosing && this.ctx.container)
        this.handleViewportResize(root);
    };
    window.addEventListener?.("resize", onResize);
    window.visualViewport?.addEventListener?.("resize", onResize);
    this.cleanups.push(() => {
      window.removeEventListener?.("resize", onResize);
      window.visualViewport?.removeEventListener?.("resize", onResize);
    });
  }

  teardown(): void {
    this.ctx.isDragging = false;
    this.cleanupActiveDragFn?.();
    this.cleanupActiveDragFn = undefined;
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
  }
}
