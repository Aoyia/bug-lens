import type {
  AIScreenshotPayload,
  AnnotationItem,
} from "../../domain/screenshot-payload";
import { processScreenshot } from "../pipeline/screenshot-processor";
import { initI18nPreference, t } from "../../shared/i18n";
import { createOverlayMarkup } from "./overlay-template";
import {
  renderAnnotations as renderAnnotationsOnContext,
  renderSelectionHandles as drawSelectionHandles,
} from "../annotations/annotation-renderer";
import { InlineTextEditor, MagnifierRenderer } from "./overlay-widgets";
import { SelectionController } from "./selection-controller";
import { AnnotationController } from "../annotations/annotation-controller";
import { OverlayStateMachine } from "./overlay-state";
import {
  animateToastIn,
  animateToastOutAndRemove,
  buildToastInnerHtml,
  FLOATING_TOAST_BASE_CSS,
} from "../../shared/ui/toast";
import { lockViewportScroll } from "../../shared/dom/scroll-lock";

export function buildScreenshotToastMessage(
  promptInjectedWithPath: boolean
): string {
  return promptInjectedWithPath
    ? t("screenshotToastWithPath")
    : t("screenshotToastWithoutPath");
}

function isBrowserPassThroughKey(e: KeyboardEvent): boolean {
  const isRefresh =
    (e.metaKey || e.ctrlKey) &&
    (e.key === "r" || e.key === "R" || e.code === "KeyR");
  const isFnKey = Boolean(
    e.key &&
    e.key.length >= 2 &&
    e.key.startsWith("F") &&
    !isNaN(Number(e.key.slice(1)))
  );
  return isRefresh || isFnKey;
}

export class ScreenshotOverlay {
  private container: HTMLDivElement | null = null;
  private shadowRoot: ShadowRoot | null = null;
  private wrapper: HTMLDivElement | null = null;
  private prevViewportWidth = 0;
  private prevViewportHeight = 0;
  private currentTool: "select" | "rect" | "arrow" | "privacy" | "text" =
    "select";
  private styleAdjustmentMode = true;
  private viewportImage: HTMLImageElement | null = null;
  private cachedViewportDataUrl = "";
  private onCompleteCallback?: (payload: AIScreenshotPayload) => void;
  private onCancelCallback?: () => void;
  private magnifier: MagnifierRenderer | null = null;
  private textEditor: InlineTextEditor | null = null;
  private isConfirming = false;
  private disablePruning = false;
  private unlockScrollFn: (() => void) | null = null;

  private readonly selectionController: SelectionController;
  private readonly annotationController: AnnotationController;
  private readonly stateMachine = new OverlayStateMachine();

  constructor() {
    this.handleKeyDown = this.handleKeyDown.bind(this);
    this.handleKeyUp = this.handleKeyUp.bind(this);
    this.handlePointerDown = this.handlePointerDown.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerUp = this.handlePointerUp.bind(this);
    this.handlePointerCancel = this.handlePointerCancel.bind(this);
    this.stopLegacyEventPropagation =
      this.stopLegacyEventPropagation.bind(this);
    this.handleWindowResize = this.handleWindowResize.bind(this);
    this.handleDoubleClick = this.handleDoubleClick.bind(this);
    this.handleContextMenu = this.handleContextMenu.bind(this);
    this.handleOverlayDblClick = this.handleOverlayDblClick.bind(this);
    this.handleOverlayClick = this.handleOverlayClick.bind(this);

    void initI18nPreference();
    this.selectionController = new SelectionController({
      getShadowRoot: () => this.shadowRoot,
      getAnnotations: () => this.annotationController.annotations,
      getCurrentTool: () => this.currentTool,
      getPhase: () => this.stateMachine.phase,
      rerender: () => this.renderAnnotationsOnCanvas(),
    });
    this.annotationController = new AnnotationController({
      getSelection: () => this.selectionController.selection,
      getCurrentTool: () => this.currentTool,
      getPhase: () => this.stateMachine.phase,
      spawnInlineTextInput: (x, y, initialText) =>
        this.spawnInlineTextInput(x, y, initialText),
      rerender: () => this.renderAnnotationsOnCanvas(),
    });
  }

  get isSelectionLocked(): boolean {
    return this.selectionController.isSelectionLocked;
  }

  show(options: {
    viewportDataUrl: string;
    onComplete: (payload: any) => void;
    onCancel?: () => void;
  }): void {
    void initI18nPreference();
    this.cachedViewportDataUrl = options.viewportDataUrl;
    this.onCompleteCallback = options.onComplete;
    this.onCancelCallback = options.onCancel;
    if (this.container) this.destroy();

    const img = new Image();
    img.src = options.viewportDataUrl;
    img.onload = () => {
      this.viewportImage = img;
    };

    const oldHost = document.getElementById("bug-lens-screenshot-host");
    oldHost?.parentElement?.removeChild(oldHost);

    this.container = document.createElement("div");
    this.container.id = "bug-lens-screenshot-host";
    this.container.style.cssText =
      "position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;user-select:none;cursor:crosshair;";
    this.shadowRoot = this.container.attachShadow({ mode: "closed" });

    const wrapper = document.createElement("div");
    wrapper.className = "overlay-wrapper";
    wrapper.innerHTML = createOverlayMarkup();
    this.wrapper = wrapper;
    this.shadowRoot.appendChild(wrapper);
    document.body.appendChild(this.container);

    this.magnifier = new MagnifierRenderer({
      shadowRoot: this.shadowRoot,
      getViewportImage: () => this.viewportImage,
      shouldHide: () =>
        Boolean(
          this.selectionController.selection &&
          !this.selectionController.isActiveInteraction
        ),
    });
    const finishText = (ann: AnnotationItem) => {
      this.annotationController.addAnnotation(ann);
      this.renderAnnotationsOnCanvas();
      this.stateMachine.transition("locked");
    };
    this.textEditor = new InlineTextEditor({
      wrapper,
      getSelection: () => this.selectionController.selection,
      commitAnnotation: finishText,
      cancelAnnotation: finishText,
      onClose: () => this.stateMachine.transition("locked"),
      rerender: () => this.renderAnnotationsOnCanvas(),
    });

    window.addEventListener("keydown", this.handleKeyDown, true);
    window.addEventListener("keyup", this.handleKeyUp, true);
    window.addEventListener("contextmenu", this.handleContextMenu, true);
    window.addEventListener?.("resize", this.handleWindowResize);
    this.unlockScrollFn = lockViewportScroll({
      lockOverflow: false,
      allowEditableKeys: true,
      shadowRoot: this.shadowRoot,
    });

    wrapper.addEventListener("pointerdown", this.handlePointerDown);
    wrapper.addEventListener("pointermove", this.handlePointerMove);
    wrapper.addEventListener("pointerup", this.handlePointerUp);
    wrapper.addEventListener("pointercancel", this.handlePointerCancel);
    for (const legacy of [
      "mousedown",
      "mousemove",
      "mouseup",
      "touchstart",
      "touchmove",
      "touchend",
    ]) {
      wrapper.addEventListener(legacy, this.stopLegacyEventPropagation);
    }
    wrapper.addEventListener("dblclick", this.handleOverlayDblClick);
    wrapper.addEventListener("dblclick", this.handleDoubleClick);
    wrapper.addEventListener("click", this.handleOverlayClick);

    const toolbar = wrapper.querySelector(".toolbar");
    if (toolbar) {
      toolbar
        .querySelector<HTMLButtonElement>('button[data-tool="style-adjust"]')
        ?.classList.toggle("active", this.styleAdjustmentMode);
      toolbar
        .querySelector<HTMLButtonElement>('button[data-tool="pruning-toggle"]')
        ?.classList.toggle("active", this.disablePruning);
      toolbar.addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement).closest("button");
        if (!btn) return;
        e.stopPropagation();
        const { tool, action } = btn.dataset;
        if (tool === "style-adjust") {
          this.styleAdjustmentMode = !this.styleAdjustmentMode;
          btn.classList.toggle("active", this.styleAdjustmentMode);
        } else if (tool === "pruning-toggle") {
          this.disablePruning = !this.disablePruning;
          btn.classList.toggle("active", this.disablePruning);
        } else if (tool) this.setTool(tool);
        else if (action === "undo") this.undo();
        else if (action === "clear") this.annotationController.clear();
        else if (action === "cancel") this.cancel();
        else if (action === "confirm")
          void this.confirm(this.cachedViewportDataUrl);
      });
    }

    this.updateCanvasDimensions();
    this.prevViewportWidth = window.innerWidth;
    this.prevViewportHeight = window.innerHeight;
    this.selectionController.selection = {
      x: 0,
      y: 0,
      width: window.innerWidth,
      height: window.innerHeight,
    };
    this.selectionController.renderSelectionBox();
  }

  private handleWindowResize(): void {
    this.updateCanvasDimensions();
    const sel = this.selectionController.selection;
    if (
      !this.selectionController.isSelectionLocked &&
      this.stateMachine.phase === "idle" &&
      sel &&
      sel.x === 0 &&
      sel.y === 0 &&
      sel.width === this.prevViewportWidth &&
      sel.height === this.prevViewportHeight
    ) {
      this.selectionController.selection = {
        x: 0,
        y: 0,
        width: window.innerWidth,
        height: window.innerHeight,
      };
    }
    this.prevViewportWidth = window.innerWidth;
    this.prevViewportHeight = window.innerHeight;
    if (this.selectionController.selection)
      this.selectionController.renderSelectionBox();
    else this.renderAnnotationsOnCanvas();
  }

  private updateCanvasDimensions(): void {
    const canvas =
      this.shadowRoot?.querySelector<HTMLCanvasElement>(".canvas-layer");
    if (canvas) {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
  }

  private setTool(tool: string): void {
    this.textEditor?.cancelEdit();
    this.currentTool = tool as typeof this.currentTool;
    const toolbar = this.shadowRoot?.querySelector(".toolbar");
    toolbar
      ?.querySelectorAll<HTMLButtonElement>("button[data-tool]")
      .forEach((b) => {
        if (
          b.dataset.tool !== "style-adjust" &&
          b.dataset.tool !== "pruning-toggle"
        ) {
          b.classList.toggle("active", b.dataset.tool === tool);
        }
      });
  }

  private isEditingText(): boolean {
    const active = this.shadowRoot?.activeElement;
    return Boolean(
      active &&
      (active.tagName === "TEXTAREA" ||
        active.tagName === "INPUT" ||
        active.classList.contains("inline-text-input"))
    );
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const editing = this.isEditingText();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (editing) {
        this.textEditor?.cancelEdit();
        return;
      }
      window.addEventListener(
        "keyup",
        (ke: KeyboardEvent) => {
          if (ke.key === "Escape") {
            ke.preventDefault();
            ke.stopPropagation();
          }
        },
        { capture: true, once: true }
      );
      this.cancel();
    } else if (e.key === "Enter" && !editing) {
      e.preventDefault();
      e.stopPropagation();
      void this.confirm(this.cachedViewportDataUrl);
    } else if ((e.key === "v" || e.key === "V") && !editing) {
      e.preventDefault();
      e.stopPropagation();
      this.setTool("select");
    } else if (
      (e.key === "z" || e.key === "Z" || e.code === "KeyZ") &&
      (e.metaKey || e.ctrlKey)
    ) {
      if (!editing) {
        e.preventDefault();
        e.stopPropagation();
        this.undo();
      }
    } else if (
      (e.key === "Delete" ||
        e.key === "Backspace" ||
        e.code === "Backspace" ||
        e.code === "Delete") &&
      this.annotationController.selectedAnnotation
    ) {
      if (!editing) {
        e.preventDefault();
        e.stopPropagation();
        this.deleteSelectedAnnotation();
      }
    } else if (!editing && !isBrowserPassThroughKey(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (this.isEditingText() || isBrowserPassThroughKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
  }

  private handleContextMenu(e: Event): void {
    e.preventDefault();
    e.stopPropagation();
  }

  private handleOverlayDblClick(e: MouseEvent): void {
    if ((e.target as HTMLElement)?.closest(".inline-text-input")) return;
    e.preventDefault();
    e.stopPropagation();
  }

  private handleOverlayClick(e: MouseEvent): void {
    if ((e.target as HTMLElement)?.closest(".inline-text-input")) return;
    e.preventDefault();
    e.stopPropagation();
  }

  private stopLegacyEventPropagation(e: Event): void {
    e.stopPropagation();
  }

  private releasePointerCaptureSafely(pointerId?: number): void {
    if (typeof pointerId !== "number") return;
    try {
      const w = this.wrapper as any;
      if (w?.hasPointerCapture?.(pointerId) !== false)
        w?.releasePointerCapture?.(pointerId);
    } catch {}
  }

  private handlePointerDown(e: PointerEvent): void {
    if ((e as { isPrimary?: boolean }).isPrimary === false) {
      e.stopPropagation();
      return;
    }
    const target = e.target as HTMLElement | null;
    if (
      target?.closest?.(".inline-text-input") ||
      target?.closest?.(".toolbar, .size-badge")
    ) {
      e.stopPropagation();
      return;
    }
    if (typeof e.pointerId === "number") {
      try {
        (this.wrapper as any)?.setPointerCapture?.(e.pointerId);
      } catch {}
    }
    if (this.selectionController.onMouseDown(e)) {
      this.stateMachine.transition("resizing-selection");
      e.stopPropagation();
      return;
    }
    const annIntent = this.annotationController.onMouseDown(e);
    if (annIntent) {
      this.stateMachine.transition(
        annIntent === "resize"
          ? "resizing-annotation"
          : annIntent === "drag"
            ? "dragging-annotation"
            : "drawing"
      );
      e.stopPropagation();
      return;
    }
    const selIntent = this.selectionController.onSelectOrDrag(e);
    if (selIntent) this.stateMachine.transition(selIntent);
    e.stopPropagation();
  }

  private handlePointerMove(e: PointerEvent): void {
    if ((e as { isPrimary?: boolean }).isPrimary === false) {
      e.stopPropagation();
      return;
    }
    this.renderMagnifier(e.clientX, e.clientY);
    if (
      this.selectionController.onMouseMove(e) ||
      this.annotationController.onMouseMove(e)
    ) {
      e.stopPropagation();
      return;
    }
    this.updateHoverCursor(e.clientX, e.clientY);
    e.stopPropagation();
  }

  private updateHoverCursor(x: number, y: number): void {
    const box =
      this.shadowRoot?.querySelector<HTMLDivElement>(".selection-box");
    if (!box) return;
    const annCursor = this.annotationController.getHoverCursor(x, y);
    if (annCursor) box.style.cursor = annCursor;
    else if (this.currentTool !== "select") box.style.cursor = "crosshair";
  }

  private handlePointerUp(e: PointerEvent): void {
    if ((e as { isPrimary?: boolean }).isPrimary === false) {
      e.stopPropagation();
      return;
    }
    this.releasePointerCaptureSafely(e.pointerId);
    this.magnifier?.hide();
    const annUp = this.annotationController.onMouseUp(e);
    if (annUp) {
      this.stateMachine.transition(
        annUp === "spawned-text" ? "editing-text" : "locked"
      );
      e.stopPropagation();
      return;
    }
    if (this.selectionController.onMouseUp(e))
      this.stateMachine.transition("locked");
    e.stopPropagation();
  }

  private handlePointerCancel(e: PointerEvent): void {
    this.releasePointerCaptureSafely(e.pointerId);
    this.magnifier?.hide();
    const phase = this.stateMachine.phase;
    if (phase === "drawing") {
      this.annotationController.activeTempAnnotation = null;
      this.stateMachine.transition("locked");
      this.renderAnnotationsOnCanvas();
    } else if (
      phase === "dragging-annotation" ||
      phase === "resizing-annotation"
    ) {
      this.annotationController.onMouseUp(e);
      this.stateMachine.transition("locked");
    } else if (
      phase === "selecting" ||
      phase === "resizing-selection" ||
      phase === "dragging-selection"
    ) {
      this.selectionController.onMouseUp(e);
      this.stateMachine.transition("locked");
    }
    e.stopPropagation();
  }

  private handleDoubleClick(e: MouseEvent): void {
    const hit = this.annotationController.hitTestAnnotation(
      e.clientX,
      e.clientY
    );
    if (hit && hit.type === "text") {
      e.stopPropagation();
      e.preventDefault();
      this.annotationController.saveUndoState();
      this.annotationController.removeAnnotationById(hit.id);
      this.renderAnnotationsOnCanvas();
      this.spawnInlineTextInput(
        hit.position.x,
        hit.position.y,
        hit.text,
        hit.color
      );
      this.stateMachine.transition("editing-text");
    }
  }

  private renderMagnifier(x: number, y: number): void {
    if (!this.magnifier) return;
    if (
      this.selectionController.isSelectionLocked &&
      !this.selectionController.isActiveInteraction
    ) {
      this.magnifier.hide();
      return;
    }
    this.magnifier.render(x, y);
  }

  private renderSelectionBox(): void {
    this.selectionController.renderSelectionBox();
  }

  private renderAnnotationsOnCanvas(): void {
    const ctx = this.shadowRoot
      ?.querySelector<HTMLCanvasElement>(".canvas-layer")
      ?.getContext("2d");
    if (!ctx) return;
    renderAnnotationsOnContext(ctx, {
      selection: this.selectionController.selection,
      annotations: this.annotationController.annotations,
      tempAnnotation: this.annotationController.activeTempAnnotation,
      selectedAnnotation: this.annotationController.selectedAnnotation,
      viewportImage: this.viewportImage,
    });
  }

  private spawnInlineTextInput(
    x: number,
    y: number,
    initialText?: string,
    color?: string
  ): void {
    if (
      !this.shadowRoot?.querySelector<HTMLDivElement>(".overlay-wrapper") ||
      !this.textEditor
    )
      return;
    this.textEditor.spawn(x, y, initialText, color);
  }

  private showToast(
    message: string,
    durationMs = 2800,
    tone: "success" | "error" | "loading" = "success"
  ) {
    if (!document.body)
      return {
        update: () => {},
        success: () => {},
        error: () => {},
        dismiss: () => {},
      };
    if (!document.getElementById("__wbr_screenshot_spin_style__")) {
      const style = document.createElement("style");
      style.id = "__wbr_screenshot_spin_style__";
      style.textContent =
        "@keyframes wbr-screenshot-spin{0%{transform:rotate(0deg);}100%{transform:rotate(360deg);}}";
      document.head.appendChild(style);
    }
    document.querySelector("#__wbr_screenshot_toast__")?.remove();
    const toast = document.createElement("div");
    toast.id = "__wbr_screenshot_toast__";
    toast.setAttribute("data-wbr-ignore", "true");
    toast.style.cssText = `${FLOATING_TOAST_BASE_CSS} align-items: center !important; gap: 8px !important; pointer-events: none !important;`;

    let dismissTimer: ReturnType<typeof setTimeout> | null = null;
    const renderContent = (
      msg: string,
      currentTone: "success" | "error" | "loading"
    ) => {
      toast.style.padding = msg.includes("\n") ? "10px 18px" : "6px 16px";
      toast.innerHTML = buildToastInnerHtml(msg, currentTone);
    };
    const scheduleDismiss = (ms: number) => {
      if (dismissTimer) clearTimeout(dismissTimer);
      if (ms > 0)
        dismissTimer = setTimeout(() => animateToastOutAndRemove(toast), ms);
    };

    renderContent(message, tone);
    document.body.appendChild(toast);
    animateToastIn(toast);
    if (durationMs > 0) scheduleDismiss(durationMs);

    const controller = {
      update: (
        newMsg: string,
        newTone: "success" | "error" | "loading" = "success",
        newDuration = 2800
      ) => {
        renderContent(newMsg, newTone);
        scheduleDismiss(newDuration);
      },
      success: (newMsg: string, newDuration = 2800) =>
        controller.update(newMsg, "success", newDuration),
      error: (newMsg: string, newDuration = 3000) =>
        controller.update(newMsg, "error", newDuration),
      dismiss: () => {
        if (dismissTimer) clearTimeout(dismissTimer);
        animateToastOutAndRemove(toast);
      },
    };
    return controller;
  }

  async confirm(viewportDataUrl: string): Promise<void> {
    if (this.isConfirming) return;
    this.isConfirming = true;
    this.removeEventListeners();
    const selection = this.selectionController.selection;
    if (!selection) {
      this.isConfirming = false;
      return;
    }
    if (this.container) this.container.style.display = "none";
    const toastHandle = this.showToast(t("screenshotProcessing"), 0, "loading");
    try {
      const { payload, promptInjectedWithPath } = await processScreenshot({
        viewportDataUrl,
        viewportImage: this.viewportImage,
        cropBounds: selection,
        annotations: this.annotationController.annotations,
        styleAdjustmentMode: this.styleAdjustmentMode,
        disablePruning: this.disablePruning,
      });
      toastHandle.success(buildScreenshotToastMessage(promptInjectedWithPath));
      this.onCompleteCallback?.(payload);
    } catch (err) {
      console.error("Bug Lens: Screenshot process failed", err);
      toastHandle.error(t("screenshotFailed"));
    } finally {
      this.isConfirming = false;
      this.destroy();
    }
  }

  private saveUndoState(): void {
    this.annotationController.saveUndoState();
  }
  public undo(): void {
    this.annotationController.undo();
  }
  private deleteSelectedAnnotation(): void {
    this.annotationController.deleteSelectedAnnotation();
  }
  private hitTestAnnotation(x: number, y: number): AnnotationItem | null {
    return this.annotationController.hitTestAnnotation(x, y);
  }
  private renderSelectionHandles(
    ctx: CanvasRenderingContext2D,
    ann: AnnotationItem
  ): void {
    drawSelectionHandles(ctx, ann);
  }

  cancel(): void {
    this.removeEventListeners();
    this.magnifier?.hide();
    this.onCancelCallback?.();
    this.destroy();
  }

  private removeEventListeners(): void {
    window.removeEventListener("keydown", this.handleKeyDown, true);
    window.removeEventListener("keyup", this.handleKeyUp, true);
    window.removeEventListener("contextmenu", this.handleContextMenu, true);
    window.removeEventListener?.("resize", this.handleWindowResize);
    this.unlockScrollFn?.();
    this.unlockScrollFn = null;
  }

  destroy(): void {
    this.removeEventListeners();
    this.magnifier?.hide();
    this.container?.parentElement?.removeChild(this.container);
    this.container =
      this.shadowRoot =
      this.wrapper =
      this.viewportImage =
      this.magnifier =
      this.textEditor =
        null;
    this.selectionController.reset();
    this.annotationController.reset();
    this.stateMachine.reset();
  }
}
