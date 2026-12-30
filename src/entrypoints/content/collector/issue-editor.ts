import {
  message,
  type AnnotationModel,
  type IssueScene,
} from "../../../shared/protocol";
import { t } from "../../../shared/i18n";
import {
  ANNOTATION_TOOLBAR_CSS,
  ANNOTATION_TOOLBAR_ICONS,
} from "../../../shared/ui/annotation-toolbar";
import {
  attachContainerEventShield,
  attachFieldEventShield as bindFieldEventShield,
  installWindowFocusShield,
} from "../../../shared/dom/focus-shield";
import { escapeHtml } from "../../../shared/html-escape";
import {
  isMobileEmulationViewport,
  syncMobileEmulationAttribute,
  observeMobileEmulationMode,
  clampPositionToViewport,
  getViewportMetrics,
} from "../../../shared/ui/mobile-emulation-mode";
import { AnnotationController } from "../../../screenshot/annotations/annotation-controller";
import {
  RATIO_FULL_SELECTION,
  RATIO_VIEWBOX_SIZE,
  clientToRatioSpace,
  fromUserAnnotations,
  renderAnnotationsToSvg,
  toUserAnnotations,
} from "../../../screenshot/annotations/ratio-svg-adapter";
import type { OverlayPhase } from "../../../screenshot/overlay/overlay-state";

export type IssueSceneInit = {
  id: string;
  page: { viewport: { width: number; height: number } };
  annotation: AnnotationModel;
  narrative?: IssueScene["narrative"];
};

export type IssueEditorDeps = {
  getSession(): { sessionId: string; nonce: string } | undefined;
  onClose(restoreWidget: boolean): void;
  onReselect(): void;
  onStopAfterCommit(): void;
  isMac: boolean;
};

export function shouldWarnEmptyActual(
  actual: string,
  alreadyWarned: boolean
): boolean {
  return actual.trim().length === 0 && !alreadyWarned;
}

export type IssueEditorEscapeTarget = "text-overlay" | "form-field" | "editor";

export function resolveEscapeTarget(
  textOverlayFocused: boolean,
  formFieldFocused: boolean
): IssueEditorEscapeTarget {
  if (textOverlayFocused) return "text-overlay";
  if (formFieldFocused) return "form-field";
  return "editor";
}

export function isEnterCommitKey(e: {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
}): boolean {
  return e.key === "Enter" && !e.isComposing && e.keyCode !== 229;
}

function buildEditorHtml(backfillExpected?: string): string {
  return `<style>
${ANNOTATION_TOOLBAR_CSS}
#__wbr_issue_editor__ .toolbar{position:absolute;top:8px;left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 16px);flex-wrap:wrap;justify-content:center;box-sizing:border-box;z-index:30;background:rgba(255, 255, 255, 0.98);border:1px solid #e5e6eb;border-radius:7px;box-shadow:0 4px 16px rgba(0, 0, 0, 0.45);padding:4px 6px;gap:2px;}
#__wbr_issue_editor__ .toolbar .divider{background:#e5e6eb;}
#__wbr_issue_editor__ .toolbar button{width:auto;min-width:28px;height:28px;padding:0 8px;gap:4px;border-radius:5px;color:#1d2129;font-size:12px;font-weight:500;white-space:nowrap;}
#__wbr_issue_editor__ .toolbar button.undo-btn,#__wbr_issue_editor__ .toolbar button.redo-btn{width:28px;padding:0;}
#__wbr_issue_editor__ .toolbar button svg{flex-shrink:0;}
#__wbr_issue_editor__ .toolbar button:hover:not(:disabled){background:#f2f3f5;color:#1d2129;}
#__wbr_issue_editor__ .toolbar button.active,#__wbr_issue_editor__ .toolbar button.active:hover:not(:disabled){background:#e8f3ff;color:#165dff;}
#__wbr_issue_editor__ .toolbar button:disabled{color:#c9cdd4;cursor:not-allowed;}
#__wbr_issue_editor__ .toolbar button.reselect-btn{color:#4e5969;}
#__wbr_issue_editor__ .toolbar button.cancel-btn{color:#b42318;}
#__wbr_issue_editor__ .toolbar button.cancel-btn:hover:not(:disabled){background:#fde3df;color:#b42318;}
@media (max-width: 680px){
#__wbr_issue_editor__ .toolbar .toolbar-label{display:none !important;}
#__wbr_issue_editor__ .toolbar button{width:28px;padding:0;}
}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] .toolbar .toolbar-label{display:none !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] .toolbar button{width:28px;padding:0;}
#__wbr_issue_editor__ textarea,#__wbr_issue_editor__ input{background:#f7f8fa !important;border:1px solid #e5e6eb !important;color:#1d2129 !important;border-radius:2px !important;transition:all .15s ease !important;pointer-events:auto !important;user-select:text !important;-webkit-user-select:text !important;cursor:text !important;caret-color:#165dff !important;opacity:1 !important;visibility:visible !important;box-sizing:border-box !important;}
#__wbr_issue_editor__ [data-issue-control-card]{pointer-events:auto !important;user-select:auto !important;-webkit-user-select:auto !important;}
#__wbr_issue_editor__ [data-issue-expected-remove]:hover{opacity:1 !important;}
#__wbr_issue_editor__ textarea::placeholder,#__wbr_issue_editor__ input::placeholder{color:#8c97a8 !important;}
#__wbr_issue_editor__ textarea:focus,#__wbr_issue_editor__ input:focus{border-color:#165dff !important;background:#fff !important;box-shadow:0 0 0 2px rgba(22,93,255,0.15) !important;}
#__wbr_issue_editor__ .__wbr_issue_action{transition:all .15s ease !important;border-radius:2px !important;}
#__wbr_issue_editor__ .__wbr_issue_action:hover:not(:disabled){opacity:.9;transform:translateY(-1px);}
#__wbr_issue_editor__ .__wbr_issue_action:active:not(:disabled){transform:translateY(0);}
#__wbr_issue_editor__ .__wbr_issue_action:disabled{opacity:.5;cursor:not-allowed;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"]{display:flex !important;flex-direction:column !important;height:100vh !important;width:100vw !important;overflow:hidden !important;align-items:stretch !important;justify-content:flex-start !important;padding:0 !important;box-sizing:border-box !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] .toolbar{position:relative !important;top:auto !important;left:auto !important;transform:none !important;flex-shrink:0 !important;margin:8px auto !important;width:max-content !important;max-width:calc(100vw - 16px) !important;flex-wrap:nowrap !important;justify-content:center !important;z-index:30 !important;box-sizing:border-box !important;}
@media (max-width: 340px){#__wbr_issue_editor__[data-wbr-mobile-mode="true"] .toolbar{overflow-x:auto !important;justify-content:flex-start !important;padding:0 4px !important;}}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-canvas-container]{flex:1 1 0% !important;min-height:0 !important;width:100% !important;height:auto !important;overflow:hidden !important;display:flex !important;align-items:center !important;justify-content:center !important;padding:8px !important;box-sizing:border-box !important;position:relative !important;container-type: size !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-canvas]{position:relative !important;display: inline-flex !important;align-items:center !important;justify-content:center !important;width:auto !important;height:auto !important;max-width:100% !important;max-height:100% !important;border-radius:2px !important;overflow:hidden !important;box-sizing:border-box !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-image]{display:block !important;width:auto !important;height:auto !important;max-width: calc(100cqw - 16px) !important;max-height: calc(100cqh - 16px) !important;object-fit:contain !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-svg]{position:absolute !important;inset:0 !important;width:100% !important;height:100% !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-control-card]{position:relative !important;flex-shrink:0 !important;width:calc(100% - 16px) !important;max-width:calc(100vw - 16px) !important;margin:0 8px 8px !important;left:auto !important;top:auto !important;transform:none !important;transition:none !important;box-sizing:border-box !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-drag-handle]{display:none !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-expected-pill]{max-width:100% !important;box-sizing:border-box !important;}
#__wbr_issue_editor__[data-wbr-mobile-mode="true"] [data-issue-expected-text]{min-width:0 !important;overflow:hidden !important;text-overflow:ellipsis !important;white-space:nowrap !important;}
</style>
<div class="toolbar">
  <button data-issue-tool="none" class="active" title="${t("issueToolBrowse")}">${ANNOTATION_TOOLBAR_ICONS.select}<span class="toolbar-label">${t("issueToolBrowseShort")}</span></button>
  <button data-issue-tool="rect" title="${t("issueToolRect")}">${ANNOTATION_TOOLBAR_ICONS.rect}<span class="toolbar-label">${t("issueToolRectShort")}</span></button>
  <button data-issue-tool="arrow" title="${t("issueToolArrow")}">${ANNOTATION_TOOLBAR_ICONS.arrow}<span class="toolbar-label">${t("issueToolArrowShort")}</span></button>
  <button data-issue-tool="text" title="${t("issueToolText")}">${ANNOTATION_TOOLBAR_ICONS.text}<span class="toolbar-label">${t("issueToolTextShort")}</span></button>
  <div class="divider"></div>
  <button data-issue-tool-undo class="undo-btn" title="${t("undo")}">${ANNOTATION_TOOLBAR_ICONS.undo}</button>
  <button data-issue-tool-redo class="redo-btn" title="${t("redo")}">${ANNOTATION_TOOLBAR_ICONS.redo}</button>
  <div class="divider"></div>
  <button data-issue-reselect class="reselect-btn" title="${t("issueReselect")}">${ANNOTATION_TOOLBAR_ICONS.reselect}<span class="toolbar-label">${t("issueReselectShort")}</span></button>
  <button data-issue-cancel class="cancel-btn" title="${t("issueCancelClose")}">${ANNOTATION_TOOLBAR_ICONS.cancel}<span class="toolbar-label">${t("issueCancelShort")}</span></button>
</div>
<div data-issue-canvas-container style="width:100vw;height:100vh;display:flex;align-items:center;justify-content:center;padding:52px 12px 24px;box-sizing:border-box;overflow:hidden;position:relative">
  <div data-issue-canvas style="position:relative;display:inline-block;max-width:100%;max-height:100%;border-radius:2px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.15);background:#06080c">
    <img data-issue-image alt="${t("issueOriginalImageAlt")}" style="display:block;max-width:calc(100vw - 24px);max-height:calc(100vh - 80px);object-fit:contain" draggable="false">
    <svg data-issue-svg viewBox="0 0 1000 1000" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;touch-action:none"></svg>
  </div>
</div>
<div data-issue-control-card style="position:fixed;z-index:30;width:min(calc(100vw - 16px),680px);max-width:calc(100vw - 16px);box-sizing:border-box;background:rgba(255,255,255,0.96);backdrop-filter:blur(20px);border:1px solid #e5e6eb;border-radius:4px;box-shadow:0 8px 30px rgba(0,0,0,0.18);padding:8px 12px;display:flex;flex-direction:column;gap:6px;transition:top 0.15s ease-out, left 0.15s ease-out">
  ${
    backfillExpected
      ? `<div data-issue-expected-pill style="display:inline-flex;align-items:center;gap:6px;background:#e8f3ff;color:#165dff;border:1px solid #bedaff;border-radius:12px;padding:2px 8px 2px 10px;font-size:11px;font-weight:500;width:fit-content;max-width:100%;box-sizing:border-box">
    <span data-issue-expected-text style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${t("issueExpectedPillPrefix")}${escapeHtml(backfillExpected)}</span>
    <button data-issue-expected-remove type="button" style="background:none;border:none;color:#165dff;cursor:pointer;padding:0 2px;font-size:13px;line-height:1;display:flex;align-items:center;opacity:0.75;flex-shrink:0" title="${t("issueRemoveExpected")}">✕</button>
  </div>`
      : ""
  }
  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;row-gap:8px">
    <div data-issue-drag-handle style="display:flex;align-items:center;justify-content:center;cursor:grab;padding:0 2px;color:#8c97a8;user-select:none;touch-action:none;flex-shrink:0" title="${t("issueDragHandleTitle")}">
      <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor"><circle cx="3" cy="3" r="1.5"/><circle cx="7" cy="3" r="1.5"/><circle cx="3" cy="8" r="1.5"/><circle cx="7" cy="8" r="1.5"/><circle cx="3" cy="13" r="1.5"/><circle cx="7" cy="13" r="1.5"/></svg>
    </div>
    <input data-issue-actual placeholder="${t("issueActualPlaceholder")}" style="flex:1 1 180px;min-width:140px;box-sizing:border-box;height:34px;padding:0 10px;font-size:12px;font-family:inherit;outline:none;border-radius:2px">
    <button data-issue-save class="__wbr_issue_action" style="display:inline-flex;align-items:center;gap:4px;background:#165dff;color:#fff;border:1px solid #165dff;border-radius:2px;height:34px;padding:0 14px;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;flex-shrink:0">${t("issueSaveContinue")}</button>
    <button data-issue-save-stop class="__wbr_issue_action" style="display:inline-flex;align-items:center;gap:4px;background:#f2f3f5;color:#4e5969;border:1px solid #e5e6eb;border-radius:2px;height:34px;padding:0 12px;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;flex-shrink:0" title="${t("issueSaveStopTitle")}">${t("issueSaveStop")}</button>
  </div>
  <div data-issue-error style="color:#b42318;font-size:12px;padding:6px 10px;border-radius:2px;background:#fde3df;border:1px solid #f99f95;display:none;word-break:break-word;box-sizing:border-box"></div>
</div>`;
}

/**
 * 问题现场编辑器（World A）：批注绘制/撤销重做统一复用 src/screenshot/annotations/ 引擎。
 */
export class IssueEditor {
  private editorElement: HTMLDivElement | undefined;
  private keydownListener: ((e: KeyboardEvent) => void) | undefined;
  private unobserveMobile: (() => void) | undefined;
  private removeFocusShield: (() => void) | undefined;

  constructor(private readonly deps: IssueEditorDeps) {}

  get isOpen(): boolean {
    return Boolean(this.editorElement);
  }
  get element(): HTMLDivElement | undefined {
    return this.editorElement;
  }

  close(restoreWidget = true): void {
    if (this.keydownListener) {
      window.removeEventListener("keydown", this.keydownListener, true);
      this.keydownListener = undefined;
    }
    this.unobserveMobile?.();
    this.unobserveMobile = undefined;
    this.removeFocusShield?.();
    this.removeFocusShield = undefined;
    this.editorElement?.remove();
    this.editorElement = undefined;
    if (restoreWidget) this.deps.onClose(true);
  }

  open(scene: IssueSceneInit, dataUrl?: string): void {
    const session = this.deps.getSession();
    if (!session) return;
    let currentExpected = scene.narrative?.expected;

    const root = document.createElement("div");
    root.id = "__wbr_issue_editor__";
    root.className = "__wbr_issue_editor_modal__";
    Object.assign(root.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483647",
      background: "#0a0d12",
      color: "#1d2129",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      fontFamily: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif`,
    });
    syncMobileEmulationAttribute(root, isMobileEmulationViewport(window));
    root.innerHTML = buildEditorHtml(scene.narrative?.expected?.text?.trim());
    document.documentElement.appendChild(root);
    this.editorElement = root;

    const image = root.querySelector<HTMLImageElement>("[data-issue-image]")!;
    if (dataUrl) image.src = dataUrl;
    const svg = root.querySelector<SVGSVGElement>("[data-issue-svg]")!;
    const controlCard = root.querySelector<HTMLElement>(
      "[data-issue-control-card]"
    )!;
    const actualInput = root.querySelector<HTMLInputElement>(
      "[data-issue-actual]"
    );
    if (actualInput && scene.narrative?.actual)
      actualInput.value = scene.narrative.actual;

    const annotation: AnnotationModel = {
      ...scene.annotation,
      point: { ...scene.annotation.point },
      targetBox: scene.annotation.targetBox
        ? { ...scene.annotation.targetBox }
        : undefined,
      userAnnotations: [...(scene.annotation.userAnnotations ?? [])],
    };

    // ─── Shared Annotation Engine (World A -> World B AnnotationController) ───
    let activeTool: "none" | "rect" | "arrow" | "text" = "none";
    let drawPhase: OverlayPhase = "locked";
    const undoBtn = root.querySelector<HTMLButtonElement>(
      "[data-issue-tool-undo]"
    );
    const redoBtn = root.querySelector<HTMLButtonElement>(
      "[data-issue-tool-redo]"
    );
    if (undoBtn)
      undoBtn.title = `${t("undo")} (${this.deps.isMac ? "⌘Z" : "Ctrl+Z"})`;
    if (redoBtn)
      redoBtn.title = `${t("redo")} (${this.deps.isMac ? "⇧⌘Z" : "Ctrl+Shift+Z"})`;

    const syncUndoButtons = () => {
      if (undoBtn) undoBtn.disabled = !annController.canUndo;
      if (redoBtn) redoBtn.disabled = !annController.canRedo;
    };

    const rerenderSvg = () => {
      annotation.userAnnotations = toUserAnnotations(annController.annotations);
      renderAnnotationsToSvg(svg, {
        annotation,
        items: annController.annotations,
        tempItem: annController.activeTempAnnotation,
      });
    };

    const annController = new AnnotationController({
      getSelection: () => RATIO_FULL_SELECTION,
      getCurrentTool: () => activeTool,
      getPhase: () => drawPhase,
      allowSelectExisting: false,
      defaultColor: "#165dff",
      minCommitSize: 5,
      spawnInlineTextInput: () => {},
      rerender: rerenderSvg,
      onHistoryChange: syncUndoButtons,
    });
    annController.annotations = fromUserAnnotations(annotation.userAnnotations);
    if (annController.annotations.length > 0) annController.saveUndoState();
    rerenderSvg();
    syncUndoButtons();

    // ─── Control Card Positioning & Drag ───
    let userMovedCard = false;
    let cardDrag: {
      startX: number;
      startY: number;
      initLeft: number;
      initTop: number;
    } | null = null;

    const getCardMetrics = () => {
      const maxW = Math.max(240, window.innerWidth - 16);
      const maxH = Math.max(48, window.innerHeight - 16);
      return {
        w: Math.min(maxW, controlCard.offsetWidth || Math.min(340, maxW)),
        h: Math.min(maxH, controlCard.offsetHeight || 52),
      };
    };

    const clampCard = (rawLeft: number, rawTop: number) => {
      const { w, h } = getCardMetrics();
      return {
        left: Math.max(
          8,
          Math.min(Math.max(8, window.innerWidth - w - 8), rawLeft)
        ),
        top: Math.max(
          8,
          Math.min(Math.max(8, window.innerHeight - h - 8), rawTop)
        ),
      };
    };

    const dragHandle = root.querySelector<HTMLElement>(
      "[data-issue-drag-handle]"
    );
    dragHandle?.addEventListener("pointerdown", (event) => {
      userMovedCard = true;
      dragHandle.setPointerCapture?.(event.pointerId);
      dragHandle.style.cursor = "grabbing";
      controlCard.style.transition = "none";
      const parsedL = Number.parseFloat(controlCard.style.left);
      const parsedT = Number.parseFloat(controlCard.style.top);
      cardDrag = {
        startX: event.clientX,
        startY: event.clientY,
        initLeft: Number.isFinite(parsedL)
          ? parsedL
          : controlCard.offsetLeft || 0,
        initTop: Number.isFinite(parsedT)
          ? parsedT
          : controlCard.offsetTop || 0,
      };
      event.preventDefault();
    });
    dragHandle?.addEventListener("pointermove", (event) => {
      if (!cardDrag) return;
      const { left, top } = clampCard(
        cardDrag.initLeft + (event.clientX - cardDrag.startX),
        cardDrag.initTop + (event.clientY - cardDrag.startY)
      );
      controlCard.style.left = `${left}px`;
      controlCard.style.top = `${top}px`;
    });
    const finishCardDrag = (event?: PointerEvent) => {
      if (!cardDrag) return;
      cardDrag = null;
      if (event) dragHandle?.releasePointerCapture?.(event.pointerId);
      if (dragHandle) dragHandle.style.cursor = "grab";
      controlCard.style.transition = "top 0.15s ease-out, left 0.15s ease-out";
    };
    dragHandle?.addEventListener("pointerup", finishCardDrag);
    dragHandle?.addEventListener("pointercancel", finishCardDrag);

    const positionControlCard = () => {
      if (!controlCard || !svg) return;
      if (isMobileEmulationViewport(window)) {
        controlCard.style.left = "";
        controlCard.style.top = "";
        return;
      }
      if (userMovedCard) return;
      const rect = svg.getBoundingClientRect();
      const box = annotation.targetBox || annotation.targetBoxes?.[0];
      const tx = box
        ? box.xRatio + box.widthRatio / 2
        : annotation.point.xRatio;
      const tyBottom = box
        ? box.yRatio + box.heightRatio
        : annotation.point.yRatio;
      const tyTop = box ? box.yRatio : annotation.point.yRatio;
      const { w, h } = getCardMetrics();
      const left = Math.max(
        8,
        Math.min(
          Math.max(8, window.innerWidth - w - 8),
          rect.left + tx * rect.width - w / 2
        )
      );
      let top = rect.top + tyBottom * rect.height + 14;
      if (top + h > window.innerHeight - 8)
        top = rect.top + tyTop * rect.height - h - 14;
      const maxTop = Math.max(8, window.innerHeight - h - 8);
      top = Math.max(Math.min(64, maxTop), Math.min(maxTop, top));
      Object.assign(controlCard.style, { left: `${left}px`, top: `${top}px` });
    };

    if (image.complete) positionControlCard();
    else image.addEventListener("load", positionControlCard);
    this.unobserveMobile?.();
    this.unobserveMobile = observeMobileEmulationMode(() => {
      if (!this.isOpen || !this.editorElement) return;
      const isMobile = isMobileEmulationViewport(window);
      syncMobileEmulationAttribute(this.editorElement, isMobile);
      if (isMobile) {
        controlCard.style.left = "";
        controlCard.style.top = "";
        return;
      }
      if (userMovedCard) {
        const curL = Number.parseFloat(controlCard.style.left);
        const curT = Number.parseFloat(controlCard.style.top);
        const { left, top } = clampCard(
          Number.isFinite(curL) ? curL : controlCard.offsetLeft || 0,
          Number.isFinite(curT) ? curT : controlCard.offsetTop || 0
        );
        Object.assign(controlCard.style, {
          left: `${left}px`,
          top: `${top}px`,
        });
      } else {
        positionControlCard();
      }
    }, window);
    requestAnimationFrame(positionControlCard);

    root
      .querySelector<HTMLButtonElement>("[data-issue-expected-remove]")
      ?.addEventListener("click", (e) => {
        e.stopPropagation?.();
        currentExpected = undefined;
        root.querySelector("[data-issue-expected-pill]")?.remove();
        positionControlCard();
        actualInput?.focus();
      });

    // ─── Focus Shield & Text Overlay ───
    let textInputOverlay: HTMLInputElement | undefined;
    let activeField: HTMLElement | null = actualInput;
    const updateActiveField = (target: EventTarget | null) => {
      if (
        target === actualInput ||
        (textInputOverlay && target === textInputOverlay)
      ) {
        activeField = target as HTMLElement;
      }
    };
    const removeTextInputOverlay = () => {
      if (!textInputOverlay) return;
      textInputOverlay.remove();
      textInputOverlay = undefined;
      activeField = actualInput;
    };

    bindFieldEventShield(actualInput, { onFocusOrPointer: updateActiveField });
    attachContainerEventShield(controlCard);
    this.removeFocusShield = installWindowFocusShield({
      root,
      isOpen: () => this.isOpen,
      getActiveField: () =>
        activeField && (root.contains?.(activeField) ?? false)
          ? activeField
          : null,
    });
    setTimeout(() => actualInput?.focus(), 50);

    // ─── Toolbar & Pointer Wiring ───
    const toolButtons =
      root.querySelectorAll<HTMLButtonElement>("[data-issue-tool]");
    toolButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTool = btn.getAttribute("data-issue-tool") as typeof activeTool;
        toolButtons.forEach((b) =>
          b === btn ? b.classList.add("active") : b.classList.remove("active")
        );
        svg.style.cursor = activeTool === "none" ? "default" : "crosshair";
      });
    });
    undoBtn?.addEventListener("click", () => annController.undo());
    redoBtn?.addEventListener("click", () => annController.redo());

    let targetHandleDragging = false;
    svg.addEventListener("pointerdown", (event) => {
      if (
        activeTool === "none" &&
        (event.target as Element).closest?.("[data-issue-handle]")
      ) {
        targetHandleDragging = true;
        svg.setPointerCapture?.(event.pointerId);
        event.preventDefault();
        return;
      }
      const rect = svg.getBoundingClientRect();
      const pt = clientToRatioSpace(event.clientX, event.clientY, rect);
      if (activeTool === "rect" || activeTool === "arrow") {
        removeTextInputOverlay();
        if (
          annController.onMouseDown({ clientX: pt.x, clientY: pt.y }) === "draw"
        ) {
          drawPhase = "drawing";
          svg.setPointerCapture?.(event.pointerId);
          event.preventDefault();
        }
      } else if (activeTool === "text") {
        removeTextInputOverlay();
        const input = document.createElement("input");
        input.type = "text";
        input.placeholder = t("issueTextAnnotationPlaceholder");
        const rootRect = root.getBoundingClientRect();
        const estimatedW = 168;
        const estimatedH = 28;
        const clamped = clampPositionToViewport(
          event.clientX - rootRect.left,
          event.clientY - rootRect.top - 14,
          estimatedW,
          estimatedH,
          8,
          window
        );
        const { width: vw } = getViewportMetrics(window);
        const svgTop = Math.max(8, rect.top - rootRect.top + 4);
        const svgBottom = Math.max(
          svgTop,
          rect.bottom - rootRect.top - estimatedH - 4
        );
        Object.assign(input.style, {
          position: "absolute",
          left: `${clamped.x}px`,
          top: `${Math.min(svgBottom, Math.max(svgTop, clamped.y))}px`,
          maxWidth: `${Math.max(120, vw - clamped.x - 8)}px`,
          boxSizing: "border-box",
          zIndex: "40",
          background: "rgba(255, 255, 255, 0.95)",
          color: "#165dff",
          border: "1px solid #165dff",
          borderRadius: "2px",
          padding: "2px 6px",
          fontSize: "13px",
          fontWeight: "600",
          outline: "none",
          boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
          minWidth: "100px",
          pointerEvents: "auto",
          userSelect: "text",
          cursor: "text",
          caretColor: "#165dff",
        });
        root.appendChild(input);
        textInputOverlay = input;
        bindFieldEventShield(input, { onFocusOrPointer: updateActiveField });
        updateActiveField(input);
        setTimeout(() => input.focus(), 10);
        const submitText = () => {
          const val = input.value.trim();
          if (val) {
            annController.addAnnotation(
              {
                id: `ann_${Date.now()}`,
                type: "text",
                color: "#165dff",
                position: pt,
                text: val,
              },
              true
            );
            rerenderSvg();
          }
          removeTextInputOverlay();
        };
        input.addEventListener("keydown", (e) => {
          e.stopPropagation?.();
          if (e.key === "Enter") {
            e.preventDefault?.();
            submitText();
          } else if (e.key === "Escape") removeTextInputOverlay();
        });
        input.addEventListener("blur", submitText);
      }
    });

    svg.addEventListener("pointermove", (event) => {
      const rect = svg.getBoundingClientRect();
      const pt = clientToRatioSpace(event.clientX, event.clientY, rect);
      if (targetHandleDragging && activeTool === "none") {
        annotation.point = {
          xRatio: pt.x / RATIO_VIEWBOX_SIZE,
          yRatio: pt.y / RATIO_VIEWBOX_SIZE,
        };
        rerenderSvg();
        positionControlCard();
        return;
      }
      if (drawPhase === "drawing") {
        annController.onMouseMove({ clientX: pt.x, clientY: pt.y });
      }
    });

    svg.addEventListener("pointerup", (event) => {
      targetHandleDragging = false;
      if (drawPhase === "drawing") {
        const pt = clientToRatioSpace(
          event.clientX,
          event.clientY,
          svg.getBoundingClientRect()
        );
        annController.onMouseUp({ clientX: pt.x, clientY: pt.y });
        drawPhase = "locked";
      }
    });

    // ─── Keyboard Navigation & Shortcuts ───
    const errorEl = root.querySelector<HTMLElement>("[data-issue-error]")!;
    const setBanner = (msg: string, warn = false) => {
      errorEl.textContent = msg;
      errorEl.style.display = msg ? "block" : "none";
      errorEl.style.color = warn ? "#9a6700" : "#b42318";
      errorEl.style.background = warn ? "#fff7e6" : "#fde3df";
      errorEl.style.borderColor = warn ? "#ffd591" : "#f99f95";
    };
    const cancel = () => {
      void chrome.runtime.sendMessage(
        message(
          "issue-scene/cancel",
          { issueSceneId: scene.id, nonce: session.nonce },
          session.sessionId
        )
      );
      this.close();
    };

    this.keydownListener = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        const focusables = [
          "[data-issue-actual]",
          "[data-issue-save]",
          "[data-issue-save-stop]",
        ]
          .map((sel) => root.querySelector<HTMLElement>(sel))
          .filter((el): el is HTMLElement =>
            Boolean(el && !el.hasAttribute("disabled"))
          );
        const idx = focusables.indexOf(document.activeElement as HTMLElement);
        if (idx !== -1) {
          e.preventDefault();
          e.stopPropagation();
          const next =
            focusables[
              (idx + (e.shiftKey ? -1 : 1) + focusables.length) %
                focusables.length
            ];
          next?.focus();
          updateActiveField(next);
          return;
        }
      }
      if (e.key === "Escape") {
        const activeEl = document.activeElement;
        const target = resolveEscapeTarget(
          activeEl === textInputOverlay,
          activeEl === actualInput
        );
        e.preventDefault();
        e.stopPropagation();
        if (target === "text-overlay") removeTextInputOverlay();
        else if (target === "form-field") (activeEl as HTMLElement).blur();
        else cancel();
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")
      )
        return;
      const key = e.key.toLowerCase();
      if (key === "z" && e.shiftKey) {
        e.preventDefault();
        annController.redo();
      } else if (key === "z") {
        e.preventDefault();
        annController.undo();
      } else if (key === "y" && !e.shiftKey) {
        e.preventDefault();
        annController.redo();
      }
    };
    window.addEventListener("keydown", this.keydownListener, true);

    // ─── Form & Commit ───
    root
      .querySelector("[data-issue-cancel]")
      ?.addEventListener("click", cancel);
    root
      .querySelector("[data-issue-reselect]")
      ?.addEventListener("click", () => {
        cancel();
        this.deps.onReselect();
      });

    let emptyActualWarned = false;
    const setButtonsDisabled = (disabled: boolean) => {
      root.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
        b.disabled = disabled;
      });
    };
    const commit = (stopAfterCommit: boolean) => {
      const actual = (actualInput?.value ?? "").trim();
      if (shouldWarnEmptyActual(actual, emptyActualWarned)) {
        emptyActualWarned = true;
        setBanner(t("issueEmptyActualWarning"), true);
        actualInput?.focus();
        return;
      }
      setButtonsDisabled(true);
      annotation.userAnnotations = toUserAnnotations(annController.annotations);
      void chrome.runtime
        .sendMessage(
          message(
            "issue-scene/commit",
            {
              issueSceneId: scene.id,
              nonce: session.nonce,
              narrative: { actual, expected: currentExpected, note: undefined },
              annotation,
              stopAfterCommit: false,
            },
            session.sessionId
          )
        )
        .then((res) => {
          if (!res?.ok) {
            setBanner(t("issueSaveFailed", res?.error ?? t("unknownError")));
            setButtonsDisabled(false);
            return;
          }
          this.close(!stopAfterCommit);
          if (stopAfterCommit) this.deps.onStopAfterCommit();
        })
        .catch((err) => {
          setBanner(t("issueSaveFailed", String(err)));
          setButtonsDisabled(false);
        });
    };

    root
      .querySelector("[data-issue-save]")
      ?.addEventListener("click", () => commit(false));
    root
      .querySelector("[data-issue-save-stop]")
      ?.addEventListener("click", () => commit(true));
    const saveBtnEl =
      root.querySelector<HTMLButtonElement>("[data-issue-save]");
    actualInput?.addEventListener("keydown", (e) => {
      if (!isEnterCommitKey(e)) return;
      e.preventDefault();
      if (!saveBtnEl?.disabled) commit(false);
    });
  }
}
