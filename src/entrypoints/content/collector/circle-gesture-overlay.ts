import type { CircleGestureEllipse } from "../../../shared/protocol";
import { isEn, t } from "../../../shared/i18n";
import type { ViewportRect } from "./region-target-resolver";

export type CircleOverlayShowParams = {
  trail: Array<{ x: number; y: number }>;
  ellipse: CircleGestureEllipse;
  highlightRect: ViewportRect;
  onMarkIssue: (currentRect: ViewportRect) => void;
  onRectAdjusted?: (currentRect: ViewportRect) => void;
  fadeInDelayMs?: number;
  autoDismissMs?: number;
  trailDurationMs?: number;
};

type DragMode = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

type DragState = {
  mode: DragMode;
  startX: number;
  startY: number;
  startRect: ViewportRect;
};

const OVERLAY_HOST_ID = "__wbr_circle_gesture_overlay__";
const DEFAULT_FADE_IN_DELAY_MS = 50;
const DEFAULT_AUTO_DISMISS_MS = 3_500;
const DEFAULT_TRAIL_DURATION_MS = 800;
const HOVER_RESUME_GRACE_MS = 1_500;
const POST_ADJUST_GRACE_MS = 3_000;
const MIN_ADJUSTED_SIZE_PX = 24;
const FADE_OUT_MS = 160;
const VIEWPORT_MARGIN_PX = 12;
const BUTTON_OUTSIDE_GAP_PX = 12;
const BUTTON_INSIDE_INSET_PX = 12;
const WIDGET_COLLISION_PADDING_PX = 8;
const DEFAULT_BUTTON_WIDTH_PX = 146;
const DEFAULT_BUTTON_HEIGHT_PX = 34;
const RECORDING_WIDGET_HOST_ID = "__wbr_recording_widget__";
const MOVE_EDGES = ["top", "right", "bottom", "left"] as const;
const RESIZE_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

const OVERLAY_CSS = `
:host{all:initial;}
.wbr-circle-layer{position:fixed;inset:0;pointer-events:none;overflow:hidden;contain:layout style;}
.wbr-circle-svg{position:fixed;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;}
.wbr-circle-trail-glow{fill:none;stroke:rgba(239,35,60,.26);stroke-width:8;stroke-linecap:round;stroke-linejoin:round;animation:wbr-circle-trail-fade var(--wbr-trail-duration,800ms) ease-out forwards;}
.wbr-circle-trail{fill:none;stroke:#ef233c;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;animation:wbr-circle-trail-fade var(--wbr-trail-duration,800ms) ease-out forwards;}
.wbr-circle-highlight{fill:rgba(239,35,60,.045);stroke:rgba(239,35,60,.82);stroke-width:1.5;stroke-dasharray:5 4;pointer-events:none;}
.wbr-circle-frame{position:fixed;left:0;top:0;box-sizing:border-box;pointer-events:none;will-change:transform;}
.wbr-circle-body{position:absolute;inset:0;pointer-events:auto;cursor:move;background:transparent;touch-action:none;}
.wbr-circle-edge{position:absolute;z-index:1;pointer-events:auto;background:transparent;cursor:move;touch-action:none;}
.wbr-circle-edge[data-circle-edge="top"]{left:0;right:0;top:-5px;height:10px;}
.wbr-circle-edge[data-circle-edge="bottom"]{left:0;right:0;bottom:-5px;height:10px;}
.wbr-circle-edge[data-circle-edge="left"]{top:0;bottom:0;left:-5px;width:10px;}
.wbr-circle-edge[data-circle-edge="right"]{top:0;bottom:0;right:-5px;width:10px;}
.wbr-circle-handle{position:absolute;z-index:2;width:16px;height:16px;border-radius:50%;pointer-events:auto;touch-action:none;}
.wbr-circle-handle::after{content:"";position:absolute;left:3px;top:3px;width:8px;height:8px;box-sizing:border-box;border-radius:50%;background:#fff;border:1.5px solid #ef233c;box-shadow:0 1px 3px rgba(0,0,0,.28);}
.wbr-circle-handle[data-circle-handle="nw"]{left:-8px;top:-8px;cursor:nwse-resize;}
.wbr-circle-handle[data-circle-handle="n"]{left:calc(50% - 8px);top:-8px;cursor:ns-resize;}
.wbr-circle-handle[data-circle-handle="ne"]{right:-8px;top:-8px;cursor:nesw-resize;}
.wbr-circle-handle[data-circle-handle="e"]{right:-8px;top:calc(50% - 8px);cursor:ew-resize;}
.wbr-circle-handle[data-circle-handle="se"]{right:-8px;bottom:-8px;cursor:nwse-resize;}
.wbr-circle-handle[data-circle-handle="s"]{left:calc(50% - 8px);bottom:-8px;cursor:ns-resize;}
.wbr-circle-handle[data-circle-handle="sw"]{left:-8px;bottom:-8px;cursor:nesw-resize;}
.wbr-circle-handle[data-circle-handle="w"]{left:-8px;top:calc(50% - 8px);cursor:ew-resize;}
.wbr-circle-mark{position:fixed;left:0;top:0;display:inline-flex;align-items:center;gap:7px;box-sizing:border-box;min-height:34px;padding:7px 12px;border:1px solid rgba(255,255,255,.16);border-radius:999px;background:#1d2129;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.32);font:600 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;white-space:nowrap;cursor:pointer;pointer-events:auto;touch-action:manipulation;user-select:none;opacity:1;transform:translate3d(var(--wbr-btn-x,0px),var(--wbr-btn-y,0px),0);will-change:transform,opacity;transition:opacity ${FADE_OUT_MS}ms ease,background-color 120ms ease;}
.wbr-circle-mark:hover{background:#252a33;transform:translate3d(var(--wbr-btn-x,0px),calc(var(--wbr-btn-y,0px) - 1px),0);}
.wbr-circle-mark:focus-visible{outline:2px solid #ef233c;outline-offset:2px;}
.wbr-circle-dot{width:7px;height:7px;border-radius:50%;background:#ef233c;box-shadow:0 0 0 3px rgba(239,35,60,.2);flex:none;}
.wbr-circle-layer.is-dragging .wbr-circle-mark{opacity:.22;pointer-events:none;transition:opacity ${FADE_OUT_MS}ms ease;}
.wbr-circle-layer.is-fading .wbr-circle-mark{opacity:0;transform:translate3d(var(--wbr-btn-x,0px),calc(var(--wbr-btn-y,0px) + 2px),0);transition:opacity ${FADE_OUT_MS}ms ease,transform ${FADE_OUT_MS}ms ease;}
@keyframes wbr-circle-trail-fade{from{opacity:.85;}to{opacity:0;}}
@media (prefers-reduced-motion:reduce){.wbr-circle-trail-glow,.wbr-circle-trail{animation-duration:1ms;}.wbr-circle-mark,.wbr-circle-layer.is-fading .wbr-circle-mark{transition:none;}}
`;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeCircleButtonPosition(
  rect: ViewportRect,
  buttonSize: { width: number; height: number },
  viewport: { width: number; height: number },
  avoidRect?: ViewportRect
): {
  x: number;
  y: number;
  placement: "bottom" | "top" | "inside-bottom" | "inside-top";
} {
  const width = Math.max(1, buttonSize.width);
  const height = Math.max(1, buttonSize.height);
  const maxLeft = Math.max(
    VIEWPORT_MARGIN_PX,
    viewport.width - width - VIEWPORT_MARGIN_PX
  );
  const maxTop = Math.max(
    VIEWPORT_MARGIN_PX,
    viewport.height - height - VIEWPORT_MARGIN_PX
  );
  const outsideLeft = clamp(
    rect.width >= width
      ? rect.left + rect.width - width
      : rect.left + (rect.width - width) / 2,
    VIEWPORT_MARGIN_PX,
    maxLeft
  );
  const insideLeft = clamp(
    rect.width >= width + BUTTON_INSIDE_INSET_PX * 2
      ? rect.left + rect.width - width - BUTTON_INSIDE_INSET_PX
      : rect.left + (rect.width - width) / 2,
    VIEWPORT_MARGIN_PX,
    maxLeft
  );

  const overlapsAvoid = (x: number, y: number): boolean => {
    if (!avoidRect || avoidRect.width <= 0 || avoidRect.height <= 0) {
      return false;
    }
    const pad = WIDGET_COLLISION_PADDING_PX;
    return (
      x < avoidRect.left + avoidRect.width + pad &&
      x + width + pad > avoidRect.left &&
      y < avoidRect.top + avoidRect.height + pad &&
      y + height + pad > avoidRect.top
    );
  };

  const belowTop = rect.top + rect.height + BUTTON_OUTSIDE_GAP_PX;
  if (belowTop <= maxTop && !overlapsAvoid(outsideLeft, belowTop)) {
    return {
      x: outsideLeft,
      y: clamp(belowTop, VIEWPORT_MARGIN_PX, maxTop),
      placement: "bottom",
    };
  }

  const aboveTop = rect.top - height - BUTTON_OUTSIDE_GAP_PX;
  if (aboveTop >= VIEWPORT_MARGIN_PX && !overlapsAvoid(outsideLeft, aboveTop)) {
    return {
      x: outsideLeft,
      y: clamp(aboveTop, VIEWPORT_MARGIN_PX, maxTop),
      placement: "top",
    };
  }

  const insideBottomTop = clamp(
    rect.top + rect.height - height - BUTTON_INSIDE_INSET_PX,
    VIEWPORT_MARGIN_PX,
    maxTop
  );
  if (!overlapsAvoid(insideLeft, insideBottomTop)) {
    return {
      x: insideLeft,
      y: insideBottomTop,
      placement: "inside-bottom",
    };
  }

  const insideTopTop = clamp(
    rect.top + BUTTON_INSIDE_INSET_PX,
    VIEWPORT_MARGIN_PX,
    maxTop
  );
  if (!overlapsAvoid(insideLeft, insideTopTop)) {
    return {
      x: insideLeft,
      y: insideTopTop,
      placement: "inside-top",
    };
  }

  if (belowTop <= maxTop) {
    return {
      x: outsideLeft,
      y: clamp(belowTop, VIEWPORT_MARGIN_PX, maxTop),
      placement: "bottom",
    };
  }
  if (aboveTop >= VIEWPORT_MARGIN_PX) {
    return {
      x: outsideLeft,
      y: clamp(aboveTop, VIEWPORT_MARGIN_PX, maxTop),
      placement: "top",
    };
  }
  return {
    x: insideLeft,
    y: insideBottomTop,
    placement: "inside-bottom",
  };
}

function markIssueLabel(): string {
  const translated = t("circleGestureMarkIssue");
  return translated && translated !== "circleGestureMarkIssue"
    ? translated
    : isEn()
      ? "Mark Scene"
      : "标记现场";
}

function viewportSize(): { width: number; height: number } {
  return {
    width: Math.max(1, window.innerWidth || 0),
    height: Math.max(1, window.innerHeight || 0),
  };
}

function clampRectToViewport(
  rect: ViewportRect,
  viewport: { width: number; height: number }
): ViewportRect {
  const minWidth = Math.min(MIN_ADJUSTED_SIZE_PX, viewport.width);
  const minHeight = Math.min(MIN_ADJUSTED_SIZE_PX, viewport.height);
  const width = clamp(
    Number.isFinite(rect.width) ? rect.width : minWidth,
    minWidth,
    viewport.width
  );
  const height = clamp(
    Number.isFinite(rect.height) ? rect.height : minHeight,
    minHeight,
    viewport.height
  );
  return {
    left: clamp(
      Number.isFinite(rect.left) ? rect.left : 0,
      0,
      viewport.width - width
    ),
    top: clamp(
      Number.isFinite(rect.top) ? rect.top : 0,
      0,
      viewport.height - height
    ),
    width,
    height,
  };
}

function adjustedRect(
  startRect: ViewportRect,
  mode: DragMode,
  dx: number,
  dy: number,
  viewport: { width: number; height: number }
): ViewportRect {
  if (mode === "move") {
    const width = Math.min(startRect.width, viewport.width);
    const height = Math.min(startRect.height, viewport.height);
    return {
      left: clamp(startRect.left + dx, 0, viewport.width - width),
      top: clamp(startRect.top + dy, 0, viewport.height - height),
      width,
      height,
    };
  }

  const minWidth = Math.min(MIN_ADJUSTED_SIZE_PX, viewport.width);
  const minHeight = Math.min(MIN_ADJUSTED_SIZE_PX, viewport.height);
  let left = startRect.left;
  let top = startRect.top;
  let right = startRect.left + startRect.width;
  let bottom = startRect.top + startRect.height;

  if (mode.includes("w")) {
    left = clamp(startRect.left + dx, 0, right - minWidth);
  }
  if (mode.includes("e")) {
    right = clamp(
      startRect.left + startRect.width + dx,
      left + minWidth,
      viewport.width
    );
  }
  if (mode.includes("n")) {
    top = clamp(startRect.top + dy, 0, bottom - minHeight);
  }
  if (mode.includes("s")) {
    bottom = clamp(
      startRect.top + startRect.height + dy,
      top + minHeight,
      viewport.height
    );
  }

  return {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };
}

function rectChanged(a: ViewportRect, b: ViewportRect): boolean {
  return (
    Math.abs(a.left - b.left) >= 1 ||
    Math.abs(a.top - b.top) >= 1 ||
    Math.abs(a.width - b.width) >= 1 ||
    Math.abs(a.height - b.height) >= 1
  );
}

function makeSvgElement<K extends keyof SVGElementTagNameMap>(
  tag: K
): SVGElementTagNameMap[K] {
  return document.createElementNS("http://www.w3.org/2000/svg", tag);
}

export class CircleGestureOverlay {
  private host: HTMLDivElement | undefined;
  private button: HTMLButtonElement | undefined;
  private layer: HTMLDivElement | undefined;
  private frame: HTMLDivElement | undefined;
  private highlight: SVGRectElement | undefined;
  private showTimer: ReturnType<typeof setTimeout> | undefined;
  private dismissTimer: ReturnType<typeof setTimeout> | undefined;
  private fadeTimer: ReturnType<typeof setTimeout> | undefined;
  private remainingAutoDismissMs: number | undefined;
  private autoDismissStartedAtMs: number | undefined;
  private pausedAtMs: number | undefined;
  private generation = 0;
  private visible = false;
  private listenersAttached = false;
  private currentShow: CircleOverlayShowParams | undefined;
  private currentRect: ViewportRect | undefined;
  private dragState: DragState | undefined;
  private widgetAvoidRect: ViewportRect | undefined;

  show(params: CircleOverlayShowParams): void {
    this.dismissImmediately();
    if (typeof document === "undefined" || !document.documentElement) return;

    const generation = this.generation;
    this.currentShow = params;
    this.currentRect = { ...params.highlightRect };
    this.visible = true;
    this.remainingAutoDismissMs =
      params.autoDismissMs ?? DEFAULT_AUTO_DISMISS_MS;
    const delay = Math.max(0, params.fadeInDelayMs ?? DEFAULT_FADE_IN_DELAY_MS);
    if (delay === 0) {
      this.mount(generation);
      return;
    }
    this.showTimer = setTimeout(() => {
      this.showTimer = undefined;
      this.mount(generation);
    }, delay);
  }

  dismissImmediately(): void {
    this.generation += 1;
    this.visible = false;
    this.currentShow = undefined;
    this.currentRect = undefined;
    this.dragState = undefined;
    this.widgetAvoidRect = undefined;
    if (this.showTimer !== undefined) {
      clearTimeout(this.showTimer);
      this.showTimer = undefined;
    }
    if (this.dismissTimer !== undefined) {
      clearTimeout(this.dismissTimer);
      this.dismissTimer = undefined;
    }
    if (this.fadeTimer !== undefined) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = undefined;
    }
    this.remainingAutoDismissMs = undefined;
    this.autoDismissStartedAtMs = undefined;
    this.pausedAtMs = undefined;
    this.detachWindowListeners();
    this.host?.remove();
    this.host = undefined;
    this.button = undefined;
    this.layer = undefined;
    this.frame = undefined;
    this.highlight = undefined;
  }

  isVisible(): boolean {
    return this.visible;
  }

  private mount(generation: number): void {
    if (
      !this.visible ||
      generation !== this.generation ||
      !this.currentShow ||
      typeof document === "undefined"
    ) {
      return;
    }

    const params = this.currentShow;
    const host = document.createElement("div");
    host.id = OVERLAY_HOST_ID;
    host.setAttribute("data-wbr-ignore", "true");
    Object.assign(host.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483645",
      pointerEvents: "none",
    });

    const shadow = host.attachShadow({ mode: "open" });
    const layer = document.createElement("div");
    layer.className = "wbr-circle-layer";
    layer.setAttribute("data-wbr-ignore", "true");

    const svg = makeSvgElement("svg");
    svg.classList.add("wbr-circle-svg");
    svg.setAttribute("aria-hidden", "true");

    const trailGlow = makeSvgElement("polyline");
    trailGlow.classList.add("wbr-circle-trail-glow");
    trailGlow.setAttribute(
      "points",
      params.trail.map((point) => `${point.x},${point.y}`).join(" ")
    );

    const trail = makeSvgElement("polyline");
    trail.classList.add("wbr-circle-trail");
    trail.setAttribute(
      "points",
      params.trail.map((point) => `${point.x},${point.y}`).join(" ")
    );
    trail.style.setProperty(
      "--wbr-trail-duration",
      `${Math.max(0, params.trailDurationMs ?? DEFAULT_TRAIL_DURATION_MS)}ms`
    );

    const highlight = makeSvgElement("rect");
    highlight.classList.add("wbr-circle-highlight");
    highlight.setAttribute("rx", "5");
    highlight.setAttribute("ry", "5");

    svg.append(highlight, trailGlow, trail);

    const frame = document.createElement("div");
    frame.className = "wbr-circle-frame";
    frame.classList.add("wbr-circle-frame");
    frame.setAttribute("data-wbr-ignore", "true");
    frame.style.pointerEvents = "none";

    const body = document.createElement("div");
    body.className = "wbr-circle-body";
    body.setAttribute("data-circle-body", "true");
    frame.appendChild(body);

    for (const edge of MOVE_EDGES) {
      const strip = document.createElement("div");
      strip.className = "wbr-circle-edge";
      strip.setAttribute("data-circle-edge", edge);
      strip.style.pointerEvents = "auto";
      strip.style.cursor = "move";
      frame.appendChild(strip);
    }

    for (const handle of RESIZE_HANDLES) {
      const dot = document.createElement("div");
      dot.className = "wbr-circle-handle";
      dot.setAttribute("data-circle-handle", handle);
      dot.style.pointerEvents = "auto";
      frame.appendChild(dot);
    }

    const button = document.createElement("button");
    button.type = "button";
    button.className = "wbr-circle-mark";
    button.setAttribute("data-wbr-ignore", "true");
    button.setAttribute("data-circle-mark-issue", "true");
    const dot = document.createElement("span");
    dot.className = "wbr-circle-dot";
    const label = document.createElement("span");
    label.textContent = markIssueLabel();
    button.append(dot, label);
    button.style.pointerEvents = "auto";
    button.setAttribute("aria-label", markIssueLabel());

    const style = document.createElement("style");
    style.textContent = OVERLAY_CSS;
    shadow.append(style, layer);
    layer.append(svg, frame, button);
    document.documentElement.appendChild(host);

    this.host = host;
    this.layer = layer;
    this.button = button;
    this.frame = frame;
    this.highlight = highlight;
    this.currentRect = clampRectToViewport(
      this.currentRect ?? params.highlightRect,
      viewportSize()
    );
    this.widgetAvoidRect = this.readRecordingWidgetRect();
    this.syncGeometry();
    this.positionButton();
    this.attachWindowListeners();

    const stopPointer = (event: Event) => event.stopPropagation();
    const beginDrag = (mode: DragMode) => (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!this.currentRect || this.dragState) return;
      this.pauseAutoDismiss();
      this.widgetAvoidRect = this.readRecordingWidgetRect();
      this.layer?.classList.add("is-dragging");
      this.dragState = {
        mode,
        startX: event.clientX,
        startY: event.clientY,
        startRect: { ...this.currentRect },
      };
      window.addEventListener("pointermove", this.onDragPointerMove, {
        passive: false,
      });
      window.addEventListener("pointerup", this.onDragPointerEnd, true);
      window.addEventListener("pointercancel", this.onDragPointerEnd, true);
    };

    body.addEventListener("pointerdown", beginDrag("move"));
    body.addEventListener("mousedown", stopPointer);
    body.addEventListener("click", stopPointer);

    for (const strip of Array.from(frame.children) as HTMLElement[]) {
      if (strip === body) continue;
      strip.addEventListener(
        "pointerdown",
        beginDrag(
          strip.getAttribute("data-circle-edge")
            ? "move"
            : (strip.getAttribute("data-circle-handle") as DragMode)
        )
      );
      strip.addEventListener("mousedown", stopPointer);
      strip.addEventListener("click", stopPointer);
    }

    button.addEventListener("pointerdown", stopPointer);
    button.addEventListener("mousedown", stopPointer);
    button.addEventListener("pointerenter", () => this.pauseAutoDismiss());
    button.addEventListener("pointerleave", () => this.resumeAutoDismiss());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const finalRect = this.currentRect
        ? { ...this.currentRect }
        : { ...params.highlightRect };
      this.dismissImmediately();
      params.onMarkIssue(finalRect);
    });

    this.startAutoDismiss(
      this.remainingAutoDismissMs ?? DEFAULT_AUTO_DISMISS_MS
    );
  }

  private attachWindowListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    window.addEventListener("resize", this.onViewportChange, { passive: true });
    window.addEventListener("keydown", this.onKeydown, true);
    window.addEventListener("pointerdown", this.onOutsidePointerdown, true);
  }

  private detachWindowListeners(): void {
    if (!this.listenersAttached || typeof window === "undefined") return;
    this.listenersAttached = false;
    window.removeEventListener("resize", this.onViewportChange);
    window.removeEventListener("keydown", this.onKeydown, true);
    window.removeEventListener("pointerdown", this.onOutsidePointerdown, true);
    this.detachDragListeners();
  }

  private readonly onViewportChange = (): void => {
    if (this.currentRect) {
      this.currentRect = clampRectToViewport(this.currentRect, viewportSize());
      this.syncGeometry();
    }
    this.widgetAvoidRect = this.readRecordingWidgetRect();
    this.positionButton();
  };

  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !this.visible) return;
    event.preventDefault();
    event.stopPropagation();
    this.dismissImmediately();
  };

  private readonly onOutsidePointerdown = (event: PointerEvent): void => {
    if (!this.visible || !this.button) return;
    const path =
      typeof event.composedPath === "function" ? event.composedPath() : [];
    if (
      this.dragState ||
      path.includes(this.button) ||
      (this.frame !== undefined && path.includes(this.frame)) ||
      event.target === this.button
    ) {
      return;
    }
    this.dismissImmediately();
  };

  private readonly onDragPointerMove = (event: PointerEvent): void => {
    const drag = this.dragState;
    if (!drag) return;
    event.preventDefault();
    this.currentRect = adjustedRect(
      drag.startRect,
      drag.mode,
      event.clientX - drag.startX,
      event.clientY - drag.startY,
      viewportSize()
    );
    this.syncGeometry();
    this.positionButton();
  };

  private readonly onDragPointerEnd = (): void => {
    this.finishDrag();
  };

  private finishDrag(): void {
    this.layer?.classList.remove("is-dragging");
    const drag = this.dragState;
    if (!drag) return;
    this.dragState = undefined;
    this.detachDragListeners();
    const currentRect = this.currentRect;
    if (currentRect && rectChanged(drag.startRect, currentRect)) {
      this.currentShow?.onRectAdjusted?.({ ...currentRect });
    }
    this.pausedAtMs = undefined;
    this.startAutoDismiss(POST_ADJUST_GRACE_MS);
  }

  private detachDragListeners(): void {
    if (typeof window === "undefined") return;
    window.removeEventListener("pointermove", this.onDragPointerMove);
    window.removeEventListener("pointerup", this.onDragPointerEnd, true);
    window.removeEventListener("pointercancel", this.onDragPointerEnd, true);
  }

  private syncGeometry(): void {
    const rect = this.currentRect;
    if (!rect) return;
    this.highlight?.setAttribute("x", String(rect.left));
    this.highlight?.setAttribute("y", String(rect.top));
    this.highlight?.setAttribute("width", String(rect.width));
    this.highlight?.setAttribute("height", String(rect.height));
    if (this.frame) {
      this.frame.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
      this.frame.style.width = `${rect.width}px`;
      this.frame.style.height = `${rect.height}px`;
    }
  }

  private pauseAutoDismiss(): void {
    if (this.pausedAtMs !== undefined) return;
    const now = Date.now();
    if (this.dismissTimer !== undefined) {
      const elapsed = Math.max(0, now - (this.autoDismissStartedAtMs ?? now));
      clearTimeout(this.dismissTimer);
      this.dismissTimer = undefined;
      this.remainingAutoDismissMs = Math.max(
        0,
        (this.remainingAutoDismissMs ?? DEFAULT_AUTO_DISMISS_MS) - elapsed
      );
    } else if (this.fadeTimer !== undefined) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = undefined;
      this.layer?.classList.remove("is-fading");
      this.remainingAutoDismissMs = 0;
    } else {
      return;
    }
    this.pausedAtMs = now;
  }

  private resumeAutoDismiss(): void {
    if (this.pausedAtMs === undefined || this.dragState) return;
    const graceMs = Math.min(
      this.remainingAutoDismissMs ?? DEFAULT_AUTO_DISMISS_MS,
      HOVER_RESUME_GRACE_MS
    );
    this.startAutoDismiss(graceMs);
  }

  private startAutoDismiss(delayMs: number): void {
    if (!this.visible || this.generation === 0) return;
    if (this.dismissTimer !== undefined) {
      clearTimeout(this.dismissTimer);
    }
    if (this.fadeTimer !== undefined) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = undefined;
      this.layer?.classList.remove("is-fading");
    }
    this.remainingAutoDismissMs = Math.max(0, delayMs);
    this.pausedAtMs = undefined;
    this.autoDismissStartedAtMs = Date.now();
    const generation = this.generation;
    this.dismissTimer = setTimeout(
      () => this.dismissWithFade(generation),
      this.remainingAutoDismissMs
    );
  }

  private positionButton(): void {
    if (!this.button) return;
    const viewport = viewportSize();
    const rect = this.currentRect;
    if (!rect) return;
    const position = computeCircleButtonPosition(
      rect,
      {
        width: this.button.offsetWidth || DEFAULT_BUTTON_WIDTH_PX,
        height: this.button.offsetHeight || DEFAULT_BUTTON_HEIGHT_PX,
      },
      viewport,
      this.widgetAvoidRect
    );

    this.button.setAttribute(
      "data-circle-button-placement",
      position.placement
    );
    this.button.style.setProperty("--wbr-btn-x", `${position.x}px`);
    this.button.style.setProperty("--wbr-btn-y", `${position.y}px`);
  }

  private readRecordingWidgetRect(): ViewportRect | undefined {
    if (typeof document === "undefined") return undefined;
    const host = document.getElementById?.(RECORDING_WIDGET_HOST_ID);
    const rect = host?.getBoundingClientRect?.();
    if (!rect) return undefined;
    const widgetRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    if (
      !Number.isFinite(widgetRect.left) ||
      !Number.isFinite(widgetRect.top) ||
      !Number.isFinite(widgetRect.width) ||
      !Number.isFinite(widgetRect.height) ||
      widgetRect.width <= 0 ||
      widgetRect.height <= 0
    ) {
      return undefined;
    }
    return widgetRect;
  }

  private dismissWithFade(generation: number): void {
    if (generation !== this.generation || !this.visible) return;
    this.dismissTimer = undefined;
    this.layer?.classList.add("is-fading");
    this.fadeTimer = setTimeout(() => {
      this.fadeTimer = undefined;
      if (generation === this.generation) this.dismissImmediately();
    }, FADE_OUT_MS);
  }
}
