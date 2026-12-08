import type {
  AnnotationItem,
  RectBounds,
} from "../../domain/screenshot-payload";
import {
  DRAG_THRESHOLD_PX,
  MIN_REGION_SIZE_PX,
  elementAtPoint,
  formatSizeBadge,
  positionSizeBadge,
} from "../../shared/dom/element-picker";
import { getRenderer } from "../annotations/renderers/renderer-registry";
import {
  clampPointToRect,
  computeDraggedPosition,
  computeResizedRect,
  pointInRect,
} from "./overlay-geometry";
import type { OverlayPhase } from "./overlay-state";

const TOOLBAR_VIEWPORT_MARGIN = 8;
const TOOLBAR_SELECTION_GAP = 8;
const TOOLBAR_BOTTOM_SAFE_INSET = 12;

type PointerLikeEvent = PointerEvent | MouseEvent;

export function computeToolbarPosition(
  rect: RectBounds,
  toolbarWidth: number,
  toolbarHeight: number,
  viewW: number,
  viewH: number
): { top: number; left: number; viewportLeft: number; viewportTop: number } {
  const needed =
    toolbarHeight + TOOLBAR_SELECTION_GAP + TOOLBAR_VIEWPORT_MARGIN;
  let viewportTop: number;
  if (viewH - (rect.y + rect.height) >= needed) {
    viewportTop = rect.y + rect.height + TOOLBAR_SELECTION_GAP;
  } else if (rect.y >= needed) {
    viewportTop = rect.y - toolbarHeight - TOOLBAR_SELECTION_GAP;
  } else {
    viewportTop = Math.max(
      TOOLBAR_VIEWPORT_MARGIN,
      viewH - toolbarHeight - TOOLBAR_BOTTOM_SAFE_INSET
    );
  }
  const maxLeft = Math.max(
    TOOLBAR_VIEWPORT_MARGIN,
    viewW - toolbarWidth - TOOLBAR_VIEWPORT_MARGIN
  );
  const viewportLeft = Math.max(
    TOOLBAR_VIEWPORT_MARGIN,
    Math.min(rect.x + rect.width - toolbarWidth, maxLeft)
  );
  return {
    top: viewportTop - rect.y,
    left: viewportLeft - rect.x,
    viewportLeft,
    viewportTop,
  };
}

export interface SelectionControllerOptions {
  getShadowRoot: () => ShadowRoot | null;
  getAnnotations: () => AnnotationItem[];
  getCurrentTool: () => string;
  getPhase: () => OverlayPhase;
  rerender: () => void;
}

export class SelectionController {
  selection: RectBounds | null = null;
  isSelectionLocked = false;

  private dragBoxStartPoint: { x: number; y: number } | null = null;
  private activeHandle: string | null = null;
  private resizeStartPoint: { x: number; y: number } | null = null;
  private initialSelection: RectBounds | null = null;
  private startPoint: { x: number; y: number } | null = null;
  private snappedElement: Element | null = null;

  constructor(private readonly options: SelectionControllerOptions) {}

  get isSelecting(): boolean {
    return this.options.getPhase() === "selecting";
  }
  get isResizing(): boolean {
    return this.options.getPhase() === "resizing-selection";
  }
  get isDraggingSelectionBox(): boolean {
    return this.options.getPhase() === "dragging-selection";
  }
  get isActiveInteraction(): boolean {
    return this.isSelecting || this.isResizing;
  }

  onMouseDown(e: PointerLikeEvent): boolean {
    const handleEl = (e.target as HTMLElement | null)?.closest?.<HTMLElement>(
      ".handle"
    );
    if (handleEl && this.selection) {
      this.activeHandle = handleEl.dataset.handle || null;
      this.resizeStartPoint = { x: e.clientX, y: e.clientY };
      this.initialSelection = { ...this.selection };
      return true;
    }
    return false;
  }

  onSelectOrDrag(
    e: PointerLikeEvent
  ): "selecting" | "dragging-selection" | null {
    if (this.options.getCurrentTool() !== "select") return null;
    if ((e.target as HTMLElement | null)?.closest?.(".toolbar, .size-badge"))
      return null;
    if (!this.isSelectionLocked) {
      this.startPoint = { x: e.clientX, y: e.clientY };
      return "selecting";
    }
    if (this.selection && pointInRect(e.clientX, e.clientY, this.selection)) {
      this.dragBoxStartPoint = { x: e.clientX, y: e.clientY };
      this.initialSelection = { ...this.selection };
      return "dragging-selection";
    }
    return null;
  }

  onMouseMove(e: PointerLikeEvent): boolean {
    if (
      this.isResizing &&
      this.resizeStartPoint &&
      this.initialSelection &&
      this.activeHandle
    ) {
      this.selection = computeResizedRect(
        this.activeHandle,
        this.initialSelection,
        e.clientX - this.resizeStartPoint.x,
        e.clientY - this.resizeStartPoint.y
      );
      this.renderSelectionBox();
      return true;
    }

    if (
      this.options.getCurrentTool() === "select" &&
      this.isSelectionLocked &&
      this.selection
    ) {
      const box = this.options
        .getShadowRoot()
        ?.querySelector<HTMLDivElement>(".selection-box");
      if (box)
        box.style.cursor = pointInRect(e.clientX, e.clientY, this.selection)
          ? "move"
          : "crosshair";
    }

    if (
      this.isDraggingSelectionBox &&
      this.dragBoxStartPoint &&
      this.initialSelection
    ) {
      const dx = e.clientX - this.dragBoxStartPoint.x;
      const dy = e.clientY - this.dragBoxStartPoint.y;
      if (Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX)
        return true;

      const { x: newX, y: newY } = computeDraggedPosition(
        this.initialSelection,
        dx,
        dy
      );
      if (this.selection) {
        const frameDx = newX - this.selection.x;
        const frameDy = newY - this.selection.y;
        if (frameDx !== 0 || frameDy !== 0) {
          this.selection = {
            x: newX,
            y: newY,
            width: this.initialSelection.width,
            height: this.initialSelection.height,
          };
          for (const ann of this.options.getAnnotations()) {
            getRenderer(ann.type).drag(ann, frameDx, frameDy);
          }
          this.renderSelectionBox();
          this.options.rerender();
        }
      }
      return true;
    }

    if (this.isSelecting && this.startPoint) {
      this.selection = {
        x: Math.min(this.startPoint.x, e.clientX),
        y: Math.min(this.startPoint.y, e.clientY),
        width: Math.abs(e.clientX - this.startPoint.x),
        height: Math.abs(e.clientY - this.startPoint.y),
      };
      this.renderSelectionBox();
    } else if (!this.selection) {
      this.renderSnapBox(e.clientX, e.clientY);
    }
    return false;
  }

  onMouseUp(e: PointerLikeEvent): boolean {
    if (this.isResizing) {
      this.activeHandle = this.resizeStartPoint = this.initialSelection = null;
      return true;
    }
    if (this.isDraggingSelectionBox) {
      this.dragBoxStartPoint = this.initialSelection = null;
      return true;
    }
    if (this.isSelecting) {
      const isClickOnly =
        this.startPoint &&
        Math.abs(e.clientX - this.startPoint.x) < DRAG_THRESHOLD_PX &&
        Math.abs(e.clientY - this.startPoint.y) < DRAG_THRESHOLD_PX;
      if (isClickOnly && this.snappedElement) {
        const r = this.snappedElement.getBoundingClientRect();
        this.selection = {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
        };
      } else if (
        this.selection &&
        (this.selection.width < MIN_REGION_SIZE_PX ||
          this.selection.height < MIN_REGION_SIZE_PX)
      ) {
        this.selection = {
          x: 0,
          y: 0,
          width: window.innerWidth,
          height: window.innerHeight,
        };
      }
      const snapBox = this.options
        .getShadowRoot()
        ?.querySelector<HTMLDivElement>(".snap-box");
      if (snapBox) snapBox.style.display = "none";
      this.isSelectionLocked = true;
      this.renderSelectionBox();
      return true;
    }
    return false;
  }

  renderSelectionBox(): void {
    const sr = this.options.getShadowRoot();
    if (!sr) return;
    const box = sr.querySelector<HTMLDivElement>(".selection-box");
    const badge = sr.querySelector<HTMLDivElement>(".size-badge");
    const toolbar = sr.querySelector<HTMLDivElement>(".toolbar");

    if (box && this.selection) {
      Object.assign(box.style, {
        display: "block",
        left: `${this.selection.x}px`,
        top: `${this.selection.y}px`,
        width: `${this.selection.width}px`,
        height: `${this.selection.height}px`,
      });
      if (badge) {
        badge.textContent = formatSizeBadge(
          this.selection.width,
          this.selection.height,
          "x"
        );
        positionSizeBadge(badge, this.selection.y, {
          threshold: 30,
          aboveTop: "-28px",
        });
      }
      if (toolbar) {
        const pos = computeToolbarPosition(
          this.selection,
          toolbar.offsetWidth || 357,
          toolbar.offsetHeight || 40,
          window.innerWidth,
          window.innerHeight
        );
        Object.assign(toolbar.style, {
          top: `${pos.top}px`,
          bottom: "auto",
          left: `${pos.left}px`,
          right: "auto",
        });
      }
    }
    this.options.rerender();
  }

  renderSnapBox(x: number, y: number): void {
    const sr = this.options.getShadowRoot();
    if (!sr || this.selection) return;
    const snapBox = sr.querySelector<HTMLDivElement>(".snap-box");
    if (!snapBox) return;

    const el = elementAtPoint(x, y, { excludeRoot: true });
    if (!el) {
      snapBox.style.display = "none";
      this.snappedElement = null;
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      this.snappedElement = el;
      Object.assign(snapBox.style, {
        display: "block",
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
    } else {
      snapBox.style.display = "none";
      this.snappedElement = null;
    }
  }

  clampPointToSelection(p: { x: number; y: number }): { x: number; y: number } {
    return this.selection ? clampPointToRect(p, this.selection) : p;
  }

  reset(): void {
    this.selection = null;
    this.isSelectionLocked = false;
    this.dragBoxStartPoint =
      this.activeHandle =
      this.resizeStartPoint =
      this.initialSelection =
      this.startPoint =
      this.snappedElement =
        null;
  }
}
