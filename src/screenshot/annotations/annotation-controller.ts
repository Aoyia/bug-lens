import type {
  AnnotationItem,
  RectBounds,
} from "../../domain/screenshot-payload";
import {
  hitTestAnnotation as hitTestAnnotationInList,
  hitTestAnnotationHandle as hitTestAnnotationHandleOf,
} from "./annotation-renderer";
import { getRenderer } from "./renderers/renderer-registry";
import { getToolStrategy, type ToolContext } from "./tools/tool-registry";
import type { OverlayPhase } from "../overlay/overlay-state";
import { UndoManager } from "../../shared/undo-manager";

type PointerLikeEvent =
  PointerEvent | MouseEvent | { clientX: number; clientY: number };

/** AnnotationController 所需的外部依赖（由组合根注入，无双向引用） */
export interface AnnotationControllerOptions {
  getSelection: () => RectBounds | null;
  getCurrentTool: () => string;
  /** 读取组合根状态机当前 phase */
  getPhase: () => OverlayPhase;
  /** 文本批注的浮动输入（组合根的 spawnInlineTextInput；text 工具新建时调用） */
  spawnInlineTextInput: (x: number, y: number, initialText?: string) => void;
  /** 重新渲染遮罩画布（组合根的 renderAnnotationsOnCanvas） */
  rerender: () => void;
  /** 是否允许点击命中已有批注以选中/拖拽/缩放（默认 true；问题编辑器绘制态可关闭） */
  allowSelectExisting?: boolean;
  /** 提交临时批注时的默认颜色与最小有效尺寸过滤（用于避免误触零尺寸批注） */
  defaultColor?: string;
  minCommitSize?: number;
  /** 历史栈变化回调（用于同步 Undo/Redo 按钮可用态） */
  onHistoryChange?: () => void;
}

/**
 * 批注域控制器：负责批注的绘制（rect/arrow/privacy/text）、命中选中、
 * 拖拽平移、Resize 手柄、删除、撤销/重做与文本批注的二次编辑。
 * 被 World B（ScreenshotOverlay）与 World A（IssueEditor）共同复用。
 */
export class AnnotationController {
  annotations: AnnotationItem[] = [];
  activeTempAnnotation: AnnotationItem | null = null;
  selectedAnnotation: AnnotationItem | null = null;

  private startPoint: { x: number; y: number } | null = null;
  private draggedAnnotation: AnnotationItem | null = null;
  private dragStartPoint: { x: number; y: number } | null = null;
  private activeResizeHandle: string | null = null;
  private readonly undoManager = new UndoManager<AnnotationItem[]>();

  constructor(private readonly options: AnnotationControllerOptions) {}

  get canUndo(): boolean {
    return this.undoManager.canUndo;
  }

  get canRedo(): boolean {
    return this.undoManager.canRedo;
  }

  onMouseDown(e: PointerLikeEvent): "resize" | "drag" | "draw" | null {
    if (this.options.allowSelectExisting !== false) {
      const handleHit = this.hitTestAnnotationHandle(e.clientX, e.clientY);
      if (handleHit) {
        this.saveUndoState();
        this.activeResizeHandle = handleHit.handle;
        this.selectedAnnotation = handleHit.ann;
        this.dragStartPoint = { x: e.clientX, y: e.clientY };
        return "resize";
      }

      const hit = this.hitTestAnnotation(e.clientX, e.clientY);
      if (hit) {
        this.selectedAnnotation = hit;
        this.options.rerender();
        this.saveUndoState();
        this.draggedAnnotation = hit;
        this.dragStartPoint = { x: e.clientX, y: e.clientY };
        return "drag";
      } else if (this.selectedAnnotation) {
        this.selectedAnnotation = null;
        this.options.rerender();
      }
    }

    const toolStrategy = getToolStrategy(this.options.getCurrentTool());
    if (
      toolStrategy?.onDown(
        { x: e.clientX, y: e.clientY },
        this.buildToolContext()
      )
    ) {
      return "draw";
    }
    return null;
  }

  onMouseMove(e: PointerLikeEvent): boolean {
    const phase = this.options.getPhase();
    if (
      phase === "resizing-annotation" &&
      this.selectedAnnotation &&
      this.dragStartPoint &&
      this.activeResizeHandle
    ) {
      const dx = e.clientX - this.dragStartPoint.x;
      const dy = e.clientY - this.dragStartPoint.y;
      this.dragStartPoint = { x: e.clientX, y: e.clientY };
      getRenderer(this.selectedAnnotation.type).resize(
        this.selectedAnnotation,
        dx,
        dy,
        this.activeResizeHandle,
        { selection: this.options.getSelection(), viewportImage: null }
      );
      this.options.rerender();
      return true;
    }

    if (
      phase === "dragging-annotation" &&
      this.draggedAnnotation &&
      this.dragStartPoint
    ) {
      const dx = e.clientX - this.dragStartPoint.x;
      const dy = e.clientY - this.dragStartPoint.y;
      this.dragStartPoint = { x: e.clientX, y: e.clientY };
      getRenderer(this.draggedAnnotation.type).drag(
        this.draggedAnnotation,
        dx,
        dy
      );
      this.options.rerender();
      return true;
    }

    if (phase === "drawing" && this.startPoint) {
      const toolStrategy = getToolStrategy(this.options.getCurrentTool());
      if (toolStrategy && this.options.getSelection()) {
        toolStrategy.onMove(
          { x: e.clientX, y: e.clientY },
          this.buildToolContext()
        );
        this.options.rerender();
      }
      return true;
    }

    return false;
  }

  onMouseUp(
    e: PointerLikeEvent
  ): "resize" | "drag" | "committed" | "spawned-text" | null {
    const phase = this.options.getPhase();
    if (phase === "dragging-annotation") {
      this.draggedAnnotation = null;
      this.dragStartPoint = null;
      return "drag";
    }
    if (phase === "resizing-annotation") {
      this.activeResizeHandle = null;
      this.dragStartPoint = null;
      return "resize";
    }
    if (phase === "drawing") {
      const toolStrategy = getToolStrategy(this.options.getCurrentTool());
      const outcome = toolStrategy
        ? toolStrategy.onUp(
            { x: e.clientX, y: e.clientY },
            this.buildToolContext()
          )
        : "committed";
      this.options.rerender();
      return outcome;
    }
    return null;
  }

  private isValidCommit(ann: AnnotationItem): boolean {
    const min = this.options.minCommitSize ?? 0;
    if (min <= 0) return true;
    if (ann.type === "rect" || ann.type === "privacy") {
      return ann.bounds.width > min || ann.bounds.height > min;
    }
    if (ann.type === "arrow") {
      return (
        Math.abs(ann.endPoint.x - ann.startPoint.x) > min ||
        Math.abs(ann.endPoint.y - ann.startPoint.y) > min
      );
    }
    return true;
  }

  private buildToolContext(): ToolContext {
    return {
      selection: this.options.getSelection(),
      getPhase: this.options.getPhase,
      getStartPoint: () => this.startPoint,
      setStartPoint: (p) => {
        this.startPoint = p;
      },
      setTempAnnotation: (ann) => {
        if (ann && !ann.color && this.options.defaultColor) {
          ann.color = this.options.defaultColor;
        }
        this.activeTempAnnotation = ann;
      },
      commitTemp: () => {
        const temp = this.activeTempAnnotation;
        this.activeTempAnnotation = null;
        if (temp && this.isValidCommit(temp)) {
          this.saveUndoState();
          this.annotations.push(temp);
          this.options.onHistoryChange?.();
        }
      },
      spawnInlineTextInput: (x, y) => this.options.spawnInlineTextInput(x, y),
      rerender: this.options.rerender,
    };
  }

  addAnnotation(ann: AnnotationItem, recordUndo = false): void {
    if (recordUndo) this.saveUndoState();
    this.annotations.push(ann);
    this.options.onHistoryChange?.();
  }

  removeAnnotationById(id: string): void {
    this.annotations = this.annotations.filter((a) => a.id !== id);
  }

  deleteSelectedAnnotation(): void {
    if (!this.selectedAnnotation) return;
    this.saveUndoState();
    const targetId = this.selectedAnnotation.id;
    this.annotations = this.annotations.filter((a) => a.id !== targetId);
    this.selectedAnnotation = null;
    this.options.rerender();
    this.options.onHistoryChange?.();
  }

  saveUndoState(): void {
    this.undoManager.record(this.annotations);
    this.options.onHistoryChange?.();
  }

  undo(): void {
    this.annotations = this.undoManager.undo(this.annotations);
    this.options.rerender();
    this.options.onHistoryChange?.();
  }

  redo(): void {
    if (!this.undoManager.canRedo) return;
    this.annotations = this.undoManager.redo(this.annotations);
    this.options.rerender();
    this.options.onHistoryChange?.();
  }

  clear(): void {
    this.saveUndoState();
    this.annotations = [];
    this.selectedAnnotation = null;
    this.options.rerender();
    this.options.onHistoryChange?.();
  }

  hitTestAnnotation(x: number, y: number): AnnotationItem | null {
    return hitTestAnnotationInList(this.annotations, x, y);
  }

  getHoverCursor(x: number, y: number): string | null {
    const handleHit = this.hitTestAnnotationHandle(x, y);
    if (handleHit) {
      const h = handleHit.handle;
      if (h === "nw" || h === "se") return "nwse-resize";
      if (h === "ne" || h === "sw") return "nesw-resize";
      return "move";
    }
    return this.hitTestAnnotation(x, y) ? "move" : null;
  }

  private hitTestAnnotationHandle(
    x: number,
    y: number
  ): { ann: AnnotationItem; handle: string } | null {
    if (!this.selectedAnnotation) return null;
    return hitTestAnnotationHandleOf(this.selectedAnnotation, x, y);
  }

  reset(): void {
    this.annotations = [];
    this.activeTempAnnotation = null;
    this.selectedAnnotation = null;
    this.startPoint = null;
    this.draggedAnnotation = null;
    this.dragStartPoint = null;
    this.activeResizeHandle = null;
    this.undoManager.reset();
    this.options.onHistoryChange?.();
  }
}
