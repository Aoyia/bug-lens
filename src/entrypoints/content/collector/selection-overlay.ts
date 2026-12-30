import {
  message,
  type AnnotationModel,
  type ExpectedStatement,
  type TargetDomSnapshot,
} from "../../../shared/protocol";
import { defaultAnnotation } from "../../../domain/issue-scene";
import { buildDomSnapshot, pageElementAtPoint } from "./dom-snapshot";
import {
  buildRegionTargetSnapshot,
  isDragExceededThreshold,
  isValidRegionRect,
  normalizeDragRect,
  resolveRegionAnchorElement,
  type ViewportRect,
} from "./region-target-resolver";
import {
  nextSelectionDragHintStateOnDismiss,
  nextSelectionDragHintStateOnShow,
  nextSelectionDragHintStateOnUsedDrag,
  readSelectionDragHintState,
  SELECTION_DRAG_HINT_AUTO_HIDE_MS,
  shouldShowSelectionDragHint,
  writeSelectionDragHintState,
  type SelectionDragHintState,
} from "./selection-drag-hint";
import { t } from "../../../shared/i18n";
import {
  lockViewportScroll,
  type ScrollLockController,
} from "../../../shared/dom/scroll-lock";
import {
  formatSizeBadge,
  positionSizeBadge,
} from "../../../shared/dom/element-picker";
import {
  isMobileEmulationViewport,
  syncMobileEmulationAttribute,
  observeMobileEmulationMode,
} from "../../../shared/ui/mobile-emulation-mode";

export type SelectedTargetItem = {
  kind: "element" | "region";
  element?: Element;
  docRect?: { left: number; top: number; width: number; height: number };
  target: TargetDomSnapshot;
  box: {
    xRatio: number;
    yRatio: number;
    widthRatio: number;
    heightRatio: number;
  };
  overlayBox: HTMLElement;
  removeBtn?: HTMLElement;
};

export type SelectionOverlayDeps = {
  getSession():
    | {
        sessionId: string;
        nonce: string;
        privacyMode: "safe" | "strict" | "raw";
      }
    | undefined;
  getPendingExpected?(): ExpectedStatement | undefined;
  getPendingSourceInteractionId?(): string | undefined;
  onCaptureComplete(
    scene: {
      id: string;
      page: { viewport: { width: number; height: number } };
      annotation: AnnotationModel;
    },
    dataUrl: string | undefined
  ): void;
  onCancel(): void;
  onError(message: string): void;
  onBeforeCapture?(): void;
  getEditorElement(): HTMLElement | undefined;
  shortcutKeyText: string;
};

const PAD_X = 4;
const PAD_Y = 3;

const OVERLAY_SHADOW_CSS = `
.wbr-outline{position:fixed;pointer-events:none;border:2.5px dashed #ef233c;border-radius:2px;background:transparent;display:none;z-index:1;}
.wbr-boxes{position:fixed;inset:0;pointer-events:none;z-index:2;}
.wbr-selection-box{position:fixed;border:2.5px solid #ef233c;border-radius:2px;background:transparent;pointer-events:none;box-sizing:border-box;}
.wbr-selection-remove-btn{position:absolute;top:-9px;right:-9px;width:18px;height:18px;border-radius:50%;background:#ef233c;color:#fff;font-size:11px;font-weight:bold;line-height:18px;text-align:center;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,0.25);user-select:none;z-index:10;}
.wbr-selection-remove-btn::after{content:"";position:absolute;inset: -8px;}
.wbr-selection-hint{position:fixed;left:50%;transform:translateX(-50%);background:rgba(29,33,41,.94);border:1px solid rgba(255,255,255,.2);box-shadow:0 8px 28px rgba(0,0,0,.28);color:#fff;font:600 13px/1.35 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;box-sizing:border-box;pointer-events:auto;touch-action:manipulation;display:flex;align-items:center;z-index:10;scrollbar-width:none;-ms-overflow-style:none;}
.wbr-selection-hint::-webkit-scrollbar{display:none;}
.wbr-mode-group{display:flex;align-items:center;background:rgba(255,255,255,0.12);border-radius:999px;padding:2px;gap:2px;flex-shrink:0;}
.wbr-mode-btn{border:none;border-radius:999px;padding:3px 7px;font-size:11px;cursor:pointer;line-height:1.2;white-space:nowrap;flex-shrink:0;}
.wbr-status-text{min-width:0;max-width:100%;overflow-wrap:anywhere;}
.wbr-btn-group{display:flex;align-items:center;justify-content:center;gap:8px;flex-shrink:0;max-width:100%;}
.wbr-btn{border-radius:999px;font-size:12px;cursor:pointer;white-space:nowrap;flex-shrink:0;}
.wbr-btn-finish{background:#ef233c;color:#fff;border:none;padding:4px 12px;font-weight:600;}
.wbr-btn-clear{background:rgba(255,255,255,0.15);color:#fff;border:1px solid rgba(255,255,255,0.2);padding:4px 10px;font-weight:500;}
.wbr-btn-cancel{background:transparent;color:rgba(255,255,255,0.7);border:none;padding:4px 8px;font-weight:500;}
.wbr-btn-flip{background:rgba(255,255,255,0.15);color:#fff;border:1px solid rgba(255,255,255,0.2);padding:3px 6px;font-weight:600;line-height:1.2;}
.wbr-drag-preview{position:fixed;pointer-events:none;border:2.5px solid #ef233c;border-radius:2px;background:rgba(239,35,60,0.06);box-sizing:border-box;display:none;z-index:3;}
.wbr-drag-badge{position:absolute;top:-24px;left:0;pointer-events:none;background:rgba(29,33,41,.88);color:#fff;font:600 11px/1.2 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:2px 6px;border-radius:4px;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.22);}
.wbr-drag-hint{position:fixed;left:50%;transform:translateX(-50%);z-index:9;pointer-events:none;background:rgba(29,33,41,0.92);border:1px solid rgba(255,255,255,0.18);box-shadow:0 6px 20px rgba(0,0,0,0.28);color:#f2f3f5;font:500 12px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:5px 10px;border-radius:999px;max-width:calc(100vw - 24px);box-sizing:border-box;display:none;align-items:center;gap:8px;user-select:none;}
.wbr-drag-hint-close{pointer-events:auto;background:rgba(255,255,255,0.14);color:#fff;border:none;border-radius:50%;width:18px;height:18px;font-size:11px;line-height:18px;text-align:center;padding:0;cursor:pointer;flex-shrink:0;}
`;

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function isRectOutOfView(rect: ViewportRect, vw: number, vh: number): boolean {
  return (
    rect.top + rect.height <= 0 ||
    rect.top >= vh ||
    rect.left + rect.width <= 0 ||
    rect.left >= vw
  );
}

function computeBoxRatio(rect: ViewportRect, vw: number, vh: number) {
  return {
    xRatio: Math.min(1, Math.max(0, rect.left / vw)),
    yRatio: Math.min(1, Math.max(0, rect.top / vh)),
    widthRatio: Math.min(1, Math.max(0, rect.width / vw)),
    heightRatio: Math.min(1, Math.max(0, rect.height / vh)),
  };
}

export class SelectionOverlay {
  private _isActive = false;
  private startedAtEpochMs: number | undefined;
  private layer: HTMLDivElement | undefined;
  private escapeListener: ((event: KeyboardEvent) => void) | undefined;
  private scrollLockController: ScrollLockController | undefined;
  private unobserveMode: (() => void) | undefined;
  private unobserveScroll: (() => void) | undefined;
  private dragCleanup: (() => void) | undefined;

  private isMobileMode = false;
  private isDockedTop = false;
  private currentSelectionMode: "pick" | "scroll" = "pick";

  constructor(private readonly deps: SelectionOverlayDeps) {}

  get isActive(): boolean {
    return this._isActive;
  }
  get element(): HTMLDivElement | undefined {
    return this.layer;
  }
  get isMobile(): boolean {
    return this.isMobileMode;
  }
  get dockedTop(): boolean {
    return this.isDockedTop;
  }
  get selectionMode(): "pick" | "scroll" {
    return this.currentSelectionMode;
  }

  open(): void {
    if (!this.deps.getSession() || this._isActive) return;
    this._isActive = true;
    this.startedAtEpochMs = Date.now();
    this.isMobileMode = isMobileEmulationViewport(
      typeof window !== "undefined" ? window : undefined
    );
    this.isDockedTop = false;
    this.currentSelectionMode = "pick";
    this.lockScroll();

    const layer = makeEl("div");
    layer.id = "__wbr_issue_selection__";
    Object.assign(layer.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483646",
      cursor: "crosshair",
      background: "transparent",
      touchAction: "none",
      overflow: "hidden",
    });
    syncMobileEmulationAttribute(layer, this.isMobileMode);

    const shadow = layer.attachShadow({ mode: "open" });
    const outline = makeEl("div", "wbr-outline");
    outline.style.display = "none";
    const boxesContainer = makeEl("div", "wbr-boxes");
    const hint = makeEl("div", "wbr-selection-hint");
    hint.style.pointerEvents = "auto";
    const styleEl = document.createElement("style");
    styleEl.textContent = OVERLAY_SHADOW_CSS;

    const modeToggleGroup = makeEl("div", "wbr-mode-group");
    const pickBtn = makeEl("button", "wbr-mode-btn", t("selectionModePick"));
    const scrollBtn = makeEl(
      "button",
      "wbr-mode-btn",
      t("selectionModeScroll")
    );
    modeToggleGroup.append(pickBtn, scrollBtn);

    const statusText = makeEl(
      "span",
      "wbr-status-text",
      t("markModeHint", this.deps.shortcutKeyText)
    );
    const btnGroup = makeEl("div", "wbr-btn-group");
    const finishBtn = makeEl(
      "button",
      "wbr-btn wbr-btn-finish",
      t("enterScreenshot", "0")
    );
    finishBtn.title = t("enterScreenshotByEnter");
    const clearBtn = makeEl("button", "wbr-btn wbr-btn-clear", t("clearShort"));
    const cancelBtn = makeEl(
      "button",
      "wbr-btn wbr-btn-cancel",
      t("cancelShort")
    );
    const flipBtn = makeEl("button", "wbr-btn wbr-btn-flip", "⇅");
    flipBtn.title = t("selectionMoveTop");
    flipBtn.setAttribute?.("aria-label", t("selectionMoveTop"));

    btnGroup.append(finishBtn, clearBtn, cancelBtn, flipBtn);
    hint.append(modeToggleGroup, statusText, btnGroup);

    const dragPreviewBox = makeEl("div", "wbr-drag-preview");
    dragPreviewBox.style.display = "none";
    const dragSizeBadge = makeEl("div", "wbr-drag-badge");
    dragPreviewBox.appendChild(dragSizeBadge);

    const dragHintToast = makeEl("div", "wbr-drag-hint");
    dragHintToast.setAttribute?.("data-selection-drag-hint", "true");
    dragHintToast.setAttribute?.("role", "status");
    dragHintToast.style.display = "none";
    const dragHintText = makeEl("span");
    dragHintText.style.minWidth = "0";
    const dragHintCloseBtn = makeEl("button", "wbr-drag-hint-close", "✕");
    dragHintCloseBtn.type = "button";
    const dismissLabel = t("selectionDragHintDismiss");
    dragHintCloseBtn.title = dismissLabel;
    dragHintCloseBtn.setAttribute?.("aria-label", dismissLabel);
    dragHintToast.append(dragHintText, dragHintCloseBtn);

    // 保持索引顺序：outline(0) / boxesContainer(1) / hint(2) / styleEl(3) / dragPreviewBox(4) / dragHintToast(5)
    shadow.append(
      outline,
      boxesContainer,
      hint,
      styleEl,
      dragPreviewBox,
      dragHintToast
    );
    document.documentElement.appendChild(layer);
    this.layer = layer;

    const selectedItems: SelectedTargetItem[] = [];
    let currentHovered:
      { element: Element; clientX: number; clientY: number } | undefined;
    let dragState: {
      startX: number;
      startY: number;
      pointerId?: number;
      active: boolean;
      rect?: ViewportRect;
    } | null = null;
    let suppressNextClick = false;
    let suppressClickTimer: ReturnType<typeof setTimeout> | undefined;
    let dragHintState: SelectionDragHintState = {};
    let dragHintDismissTimer: ReturnType<typeof setTimeout> | undefined;
    let dragHintSuppressedForOpen = false;

    const syncDragHintPosition = () => {
      if (this.isMobileMode) {
        dragHintText.textContent = t("selectionDragHintMobile");
        Object.assign(dragHintToast.style, {
          whiteSpace: "normal",
          textAlign: "left",
          borderRadius: "14px",
          top: this.isDockedTop ? "58px" : "auto",
          bottom: this.isDockedTop ? "auto" : "58px",
        });
      } else {
        dragHintText.textContent = t("selectionDragHintDesktop");
        Object.assign(dragHintToast.style, {
          whiteSpace: "nowrap",
          textAlign: "center",
          borderRadius: "999px",
          top: "64px",
          bottom: "auto",
        });
      }
    };

    const hideDragHintToast = () => {
      if (dragHintDismissTimer !== undefined) {
        clearTimeout(dragHintDismissTimer);
        dragHintDismissTimer = undefined;
      }
      dragHintToast.style.display = "none";
    };

    const persistDragHintUpdate = (
      updater: (prev: SelectionDragHintState) => SelectionDragHintState
    ) => {
      dragHintState = updater(dragHintState);
      void readSelectionDragHintState().then((latest) => {
        dragHintState = updater(latest);
        return writeSelectionDragHintState(dragHintState);
      });
    };

    const updateFlipBtn = () => {
      const label = this.isDockedTop
        ? t("selectionMoveBottom")
        : t("selectionMoveTop");
      flipBtn.title = label;
      flipBtn.setAttribute?.("aria-label", label);
    };

    const updateModeUI = () => {
      const isPick = this.currentSelectionMode === "pick";
      Object.assign(pickBtn.style, {
        background: isPick ? "rgba(255,255,255,0.25)" : "transparent",
        color: isPick ? "#ffffff" : "rgba(255,255,255,0.7)",
        fontWeight: isPick ? "600" : "normal",
      });
      Object.assign(scrollBtn.style, {
        background: isPick ? "transparent" : "#2563eb",
        color: isPick ? "rgba(255,255,255,0.7)" : "#ffffff",
        fontWeight: isPick ? "normal" : "600",
      });
    };

    const applyBoxToOverlay = (
      boxEl: HTMLElement,
      rect: ViewportRect,
      vw: number,
      vh: number
    ) => {
      if (isRectOutOfView(rect, vw, vh)) {
        boxEl.style.display = "none";
      } else {
        Object.assign(boxEl.style, {
          display: "block",
          left: `${rect.left}px`,
          top: `${rect.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        });
      }
      return computeBoxRatio(rect, vw, vh);
    };

    const syncSelectedBoxes = () => {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      for (const item of selectedItems) {
        if (item.kind === "region" && item.docRect) {
          const rect: ViewportRect = {
            left: item.docRect.left - (window.scrollX || 0),
            top: item.docRect.top - (window.scrollY || 0),
            width: item.docRect.width,
            height: item.docRect.height,
          };
          item.target.element.boundingBox = {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
          item.box = applyBoxToOverlay(item.overlayBox, rect, vw, vh);
          continue;
        }
        if (
          !item.element ||
          typeof item.element.getBoundingClientRect !== "function"
        )
          continue;
        const r = item.element.getBoundingClientRect();
        item.box = applyBoxToOverlay(
          item.overlayBox,
          {
            left: r.left - PAD_X,
            top: r.top - PAD_Y,
            width: r.width + PAD_X * 2,
            height: r.height + PAD_Y * 2,
          },
          vw,
          vh
        );
      }
      if (
        currentHovered?.element &&
        typeof currentHovered.element.getBoundingClientRect === "function"
      ) {
        const r = currentHovered.element.getBoundingClientRect();
        applyBoxToOverlay(
          outline,
          {
            left: r.left - PAD_X,
            top: r.top - PAD_Y,
            width: r.width + PAD_X * 2,
            height: r.height + PAD_Y * 2,
          },
          vw,
          vh
        );
      }
    };

    const applyInteractionMode = () => {
      const isScroll =
        this.isMobileMode && this.currentSelectionMode === "scroll";
      layer.style.pointerEvents = isScroll ? "none" : "auto";
      if (isScroll) {
        hint.style.pointerEvents = "auto";
        outline.style.display = "none";
        currentHovered = undefined;
        this.scrollLockController?.pause();
      } else {
        layer.style.cursor = "crosshair";
        this.scrollLockController?.resume();
        this.scrollLockController?.update(
          this.isMobileMode
            ? { lockOverflow: false, allowWheel: true, allowTouchMove: false }
            : { lockOverflow: true, allowWheel: false, allowTouchMove: false }
        );
      }
      for (const item of selectedItems) {
        item.overlayBox.style.pointerEvents = "none";
        if (item.removeBtn)
          item.removeBtn.style.pointerEvents = isScroll ? "none" : "auto";
      }
    };

    const applyEmulationMode = (isMobile: boolean) => {
      this.isMobileMode = isMobile;
      syncMobileEmulationAttribute(layer, isMobile);
      if (isMobile) {
        statusText.style.display = "none";
        modeToggleGroup.style.display = "flex";
        flipBtn.style.display = "inline-flex";
        Object.assign(hint.style, {
          overflowX: "auto",
          scrollbarWidth: "none",
          width: "max-content",
          maxWidth: "calc(100vw - 16px)",
          padding: "4px 6px",
          borderRadius: "20px",
          gap: "4px",
          whiteSpace: "nowrap",
          flexWrap: "nowrap",
          top: this.isDockedTop ? "12px" : "auto",
          bottom: this.isDockedTop ? "auto" : "12px",
        });
        btnGroup.style.gap = "4px";
        Object.assign(finishBtn.style, {
          fontSize: "11px",
          padding: "3px 7px",
        });
        Object.assign(clearBtn.style, { fontSize: "11px", padding: "3px 5px" });
        Object.assign(cancelBtn.style, {
          fontSize: "11px",
          padding: "3px 5px",
        });
        Object.assign(flipBtn.style, { fontSize: "12px", padding: "3px 5px" });
        updateFlipBtn();
      } else {
        this.currentSelectionMode = "pick";
        statusText.style.display = "inline";
        modeToggleGroup.style.display = "none";
        flipBtn.style.display = "none";
        Object.assign(hint.style, {
          overflowX: "visible",
          scrollbarWidth: "auto",
          width: "max-content",
          maxWidth: "calc(100vw - 32px)",
          padding: "8px 16px",
          borderRadius: "999px",
          gap: "12px",
          whiteSpace: "nowrap",
          flexWrap: "nowrap",
          top: "18px",
          bottom: "auto",
        });
        btnGroup.style.gap = "8px";
        Object.assign(finishBtn.style, {
          fontSize: "12px",
          padding: "4px 12px",
        });
        Object.assign(clearBtn.style, {
          fontSize: "12px",
          padding: "4px 10px",
        });
        Object.assign(cancelBtn.style, {
          fontSize: "12px",
          padding: "4px 8px",
        });
      }
      updateModeUI();
      applyInteractionMode();
      syncDragHintPosition();
      syncSelectedBoxes();
    };

    const updateUI = () => {
      finishBtn.textContent = t(
        "enterScreenshot",
        String(selectedItems.length)
      );
      statusText.textContent =
        selectedItems.length > 0
          ? t("selectedCountHint", String(selectedItems.length))
          : t("markModeHint", this.deps.shortcutKeyText);
    };

    const appendOverlaySelectionBox = (
      base: Omit<SelectedTargetItem, "box" | "overlayBox">,
      rect: ViewportRect
    ) => {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      const overlayBox = makeEl("div", "wbr-selection-box");
      Object.assign(overlayBox.style, {
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        pointerEvents: "none",
      });
      const removeBtn = makeEl("div", "wbr-selection-remove-btn", "✕");
      removeBtn.title = t("removeSelectionMark");
      removeBtn.style.pointerEvents =
        this.isMobileMode && this.currentSelectionMode === "scroll"
          ? "none"
          : "auto";

      const item: SelectedTargetItem = {
        ...base,
        box: computeBoxRatio(rect, vw, vh),
        overlayBox,
        removeBtn,
      };
      removeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        const idx = selectedItems.indexOf(item);
        if (idx >= 0) {
          selectedItems.splice(idx, 1);
          item.overlayBox.remove();
          updateUI();
        }
      });
      overlayBox.appendChild(removeBtn);
      boxesContainer.appendChild(overlayBox);
      selectedItems.push(item);
      updateUI();
    };

    const addTarget = (el: Element) => {
      if (
        selectedItems.some(
          (item) => item.kind === "element" && item.element === el
        )
      )
        return;
      const rect = el.getBoundingClientRect();
      const target = buildDomSnapshot(
        el,
        this.deps.getSession()?.privacyMode ?? "safe",
        rect
      );
      appendOverlaySelectionBox(
        { kind: "element", element: el, target },
        {
          left: rect.left - PAD_X,
          top: rect.top - PAD_Y,
          width: rect.width + PAD_X * 2,
          height: rect.height + PAD_Y * 2,
        }
      );
    };

    const addRegionTarget = (rect: ViewportRect) => {
      dragHintSuppressedForOpen = true;
      hideDragHintToast();
      if (!dragHintState.usedDrag)
        persistDragHintUpdate(nextSelectionDragHintStateOnUsedDrag);
      const privacyMode = this.deps.getSession()?.privacyMode ?? "safe";
      const anchorEl = resolveRegionAnchorElement(
        rect,
        (x, y) =>
          pageElementAtPoint(x, y, this.layer, this.deps.getEditorElement()),
        typeof document !== "undefined"
          ? (document.body ?? document.documentElement)
          : undefined
      );
      appendOverlaySelectionBox(
        {
          kind: "region",
          docRect: {
            left: rect.left + (window.scrollX || 0),
            top: rect.top + (window.scrollY || 0),
            width: rect.width,
            height: rect.height,
          },
          target: buildRegionTargetSnapshot(rect, anchorEl, privacyMode),
        },
        rect
      );
    };

    const handleDragMove = (event: PointerEvent) => {
      if (!dragState || this.currentSelectionMode === "scroll") return;
      if (
        typeof event.clientX !== "number" ||
        typeof event.clientY !== "number"
      )
        return;
      if (!dragState.active) {
        if (
          !isDragExceededThreshold(
            { x: dragState.startX, y: dragState.startY },
            { x: event.clientX, y: event.clientY }
          )
        )
          return;
        dragState.active = true;
        dragHintSuppressedForOpen = true;
        hideDragHintToast();
        outline.style.display = "none";
        currentHovered = undefined;
      }
      const rect = normalizeDragRect(
        { x: dragState.startX, y: dragState.startY },
        { x: event.clientX, y: event.clientY },
        { width: window.innerWidth, height: window.innerHeight }
      );
      dragState.rect = rect;
      Object.assign(dragPreviewBox.style, {
        display: "block",
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      dragSizeBadge.textContent = formatSizeBadge(rect.width, rect.height, "×");
      positionSizeBadge(dragSizeBadge, rect.top);
    };

    const resetDragState = () => {
      const pointerId = dragState?.pointerId;
      dragState = null;
      window.removeEventListener("pointermove", handleDragMove, true);
      window.removeEventListener("pointerup", handleDragEnd, true);
      window.removeEventListener("pointercancel", handleDragCancel, true);
      dragPreviewBox.style.display = "none";
      if (
        pointerId != null &&
        typeof (layer as any).releasePointerCapture === "function"
      ) {
        try {
          (layer as any).releasePointerCapture(pointerId);
        } catch {}
      }
    };

    const finishDrag = (event: PointerEvent | undefined, canceled: boolean) => {
      const snap = dragState;
      if (!snap) return;
      resetDragState();
      if (!snap.active) return;
      suppressNextClick = true;
      if (suppressClickTimer !== undefined) clearTimeout(suppressClickTimer);
      suppressClickTimer = setTimeout(() => {
        suppressNextClick = false;
        suppressClickTimer = undefined;
      }, 0);
      if (canceled) return;
      const finalRect =
        event &&
        typeof event.clientX === "number" &&
        typeof event.clientY === "number"
          ? normalizeDragRect(
              { x: snap.startX, y: snap.startY },
              { x: event.clientX, y: event.clientY },
              { width: window.innerWidth, height: window.innerHeight }
            )
          : snap.rect;
      if (finalRect && isValidRegionRect(finalRect)) addRegionTarget(finalRect);
    };
    function handleDragEnd(event: PointerEvent) {
      finishDrag(event, false);
    }
    function handleDragCancel() {
      finishDrag(undefined, true);
    }

    this.dragCleanup = () => {
      resetDragState();
      dragHintSuppressedForOpen = true;
      hideDragHintToast();
      if (suppressClickTimer !== undefined) {
        clearTimeout(suppressClickTimer);
        suppressClickTimer = undefined;
      }
      suppressNextClick = false;
    };

    const setSelectionMode = (mode: "pick" | "scroll") => {
      if (this.currentSelectionMode === mode) return;
      if (mode === "scroll") finishDrag(undefined, true);
      this.currentSelectionMode = mode;
      updateModeUI();
      applyInteractionMode();
    };

    const doFinish = () => {
      if (selectedItems.length === 0 && !currentHovered) return;
      dragHintSuppressedForOpen = true;
      hideDragHintToast();
      this.dragCleanup?.();
      shadow.querySelectorAll("div").forEach((el) => {
        if (el.textContent === "✕") el.style.display = "none";
      });
      hint.style.display = "none";
      outline.style.display = "none";
      dragPreviewBox.style.display = "none";
      syncSelectedBoxes();
      this.captureMulti(selectedItems, currentHovered);
    };

    applyEmulationMode(this.isMobileMode);

    const stopDown = (el: HTMLElement) =>
      el.addEventListener("pointerdown", (e) => e.stopPropagation());
    const onBtnClick = (
      el: HTMLElement,
      fn: () => void,
      withStopDown = false
    ) => {
      if (withStopDown) stopDown(el);
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        fn();
      });
    };

    stopDown(hint);
    hint.addEventListener("click", (e) => e.stopPropagation());
    onBtnClick(
      dragHintCloseBtn,
      () => {
        dragHintSuppressedForOpen = true;
        hideDragHintToast();
        persistDragHintUpdate(nextSelectionDragHintStateOnDismiss);
      },
      true
    );
    onBtnClick(pickBtn, () => setSelectionMode("pick"), true);
    onBtnClick(scrollBtn, () => setSelectionMode("scroll"), true);
    onBtnClick(
      flipBtn,
      () => {
        this.isDockedTop = !this.isDockedTop;
        hint.style.top = this.isDockedTop ? "12px" : "auto";
        hint.style.bottom = this.isDockedTop ? "auto" : "12px";
        syncDragHintPosition();
        updateFlipBtn();
      },
      true
    );
    onBtnClick(finishBtn, doFinish);
    onBtnClick(clearBtn, () => {
      selectedItems.forEach((item) => item.overlayBox.remove());
      selectedItems.length = 0;
      updateUI();
    });
    onBtnClick(cancelBtn, () => {
      this.close();
      this.deps.onCancel();
    });

    layer.addEventListener("pointermove", (event) => {
      if (this.currentSelectionMode === "scroll" || dragState?.active) return;
      const candidate = pageElementAtPoint(
        event.clientX,
        event.clientY,
        this.layer,
        this.deps.getEditorElement()
      );
      if (
        !candidate ||
        selectedItems.some(
          (item) => item.kind === "element" && item.element === candidate
        )
      ) {
        outline.style.display = "none";
        currentHovered = undefined;
        return;
      }
      currentHovered = {
        element: candidate,
        clientX: event.clientX,
        clientY: event.clientY,
      };
      const r = candidate.getBoundingClientRect();
      Object.assign(outline.style, {
        display: "block",
        left: `${r.left - PAD_X}px`,
        top: `${r.top - PAD_Y}px`,
        width: `${r.width + PAD_X * 2}px`,
        height: `${r.height + PAD_Y * 2}px`,
      });
    });

    layer.addEventListener("pointerdown", (event) => {
      if (this.currentSelectionMode === "scroll") return;
      event.stopPropagation();
      if (
        (event.button != null && event.button !== 0) ||
        typeof event.clientX !== "number" ||
        typeof event.clientY !== "number"
      )
        return;
      resetDragState();
      dragState = {
        startX: event.clientX,
        startY: event.clientY,
        pointerId: event.pointerId,
        active: false,
      };
      if (
        event.pointerId != null &&
        typeof (layer as any).setPointerCapture === "function"
      ) {
        try {
          (layer as any).setPointerCapture(event.pointerId);
        } catch {}
      }
      window.addEventListener("pointermove", handleDragMove, true);
      window.addEventListener("pointerup", handleDragEnd, true);
      window.addEventListener("pointercancel", handleDragCancel, true);
    });

    layer.addEventListener(
      "click",
      (event) => {
        if (this.currentSelectionMode === "scroll") return;
        event.preventDefault();
        event.stopPropagation();
        if (suppressNextClick) {
          suppressNextClick = false;
          if (suppressClickTimer !== undefined) {
            clearTimeout(suppressClickTimer);
            suppressClickTimer = undefined;
          }
          return;
        }
        if (event.button != null && event.button !== 0) return;
        const candidate = pageElementAtPoint(
          event.clientX,
          event.clientY,
          this.layer,
          this.deps.getEditorElement()
        );
        if (candidate) addTarget(candidate);
      },
      { passive: false }
    );

    const handleScroll = () => syncSelectedBoxes();
    window.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    this.unobserveScroll = () =>
      window.removeEventListener("scroll", handleScroll, true);
    this.unobserveMode = observeMobileEmulationMode((isMobile) =>
      applyEmulationMode(isMobile)
    );

    this.escapeListener = (event: KeyboardEvent) => {
      if (!this._isActive) return;
      if (event.key === "Escape") {
        event.preventDefault();
        this.close();
        this.deps.onCancel();
      } else if (event.key === "Enter") {
        event.preventDefault();
        doFinish();
      }
    };
    window.addEventListener("keydown", this.escapeListener, true);

    void readSelectionDragHintState().then((state) => {
      dragHintState = state;
      if (
        !this._isActive ||
        this.layer !== layer ||
        dragHintSuppressedForOpen ||
        !shouldShowSelectionDragHint(state)
      )
        return;
      syncDragHintPosition();
      dragHintToast.style.display = "flex";
      dragHintState = nextSelectionDragHintStateOnShow(state);
      void writeSelectionDragHintState(dragHintState);
      dragHintDismissTimer = setTimeout(() => {
        dragHintToast.style.display = "none";
        dragHintDismissTimer = undefined;
      }, SELECTION_DRAG_HINT_AUTO_HIDE_MS);
    });
  }

  private teardownUi(): void {
    this.dragCleanup?.();
    this.dragCleanup = undefined;
    this.unlockScroll();
    this.unobserveMode?.();
    this.unobserveMode = undefined;
    this.unobserveScroll?.();
    this.unobserveScroll = undefined;
    if (this.escapeListener) {
      window.removeEventListener("keydown", this.escapeListener, true);
      this.escapeListener = undefined;
    }
    this.layer?.remove();
    this.layer = undefined;
  }

  close(): void {
    this._isActive = false;
    this.teardownUi();
  }

  private lockScroll(): void {
    if (this.scrollLockController) return;
    this.scrollLockController = lockViewportScroll(
      this.isMobileMode
        ? {
            lockOverflow: false,
            allowWheel: true,
            allowTouchMove: false,
            allowEditableKeys: false,
          }
        : {
            lockOverflow: true,
            allowWheel: false,
            allowTouchMove: false,
            allowEditableKeys: false,
          }
    );
  }

  private unlockScroll(): void {
    this.scrollLockController?.release();
    this.scrollLockController = undefined;
  }

  private captureMulti(
    items: SelectedTargetItem[],
    fallbackCandidate?: { element: Element; clientX: number; clientY: number }
  ): void {
    const session = this.deps.getSession();
    if (!session || !this._isActive) return;
    this._isActive = false;

    const finalItems = [...items];
    if (finalItems.length === 0 && fallbackCandidate) {
      const rect = fallbackCandidate.element.getBoundingClientRect();
      const target = buildDomSnapshot(
        fallbackCandidate.element,
        session.privacyMode,
        rect
      );
      const box = computeBoxRatio(
        {
          left: Math.max(0, rect.left - PAD_X),
          top: Math.max(0, rect.top - PAD_Y),
          width: rect.width + PAD_X * 2,
          height: rect.height + PAD_Y * 2,
        },
        Math.max(1, window.innerWidth),
        Math.max(1, window.innerHeight)
      );
      finalItems.push({
        kind: "element",
        element: fallbackCandidate.element,
        target,
        box,
        overlayBox: document.createElement("div"),
      });
    }

    this.teardownUi();
    if (finalItems.length === 0) {
      this.deps.onCancel();
      return;
    }

    this.deps.onBeforeCapture?.();

    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const targets = finalItems.map((item) => item.target);
    const targetBoxes = finalItems.map((item) => item.box);
    const primaryTarget = targets[0];
    const primaryBox = targetBoxes[0];
    const annotation = {
      ...defaultAnnotation(
        {
          clientX:
            (primaryBox.xRatio + primaryBox.widthRatio / 2) * viewport.width,
          clientY:
            (primaryBox.yRatio + primaryBox.heightRatio / 2) * viewport.height,
        },
        viewport,
        primaryTarget.element.boundingBox
      ),
      targetBox: primaryBox,
      targetBoxes,
    };

    const selectionStartedAtEpochMs = this.startedAtEpochMs;
    this.startedAtEpochMs = undefined;
    const sourceInteractionId = this.deps.getPendingSourceInteractionId?.();
    void new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )
      .then(() =>
        chrome.runtime.sendMessage(
          message(
            "issue-scene/capture",
            {
              captureId: crypto.randomUUID(),
              nonce: session.nonce,
              ...(sourceInteractionId ? { sourceInteractionId } : {}),
              observedAtEpochMs: Date.now(),
              selectionStartedAtEpochMs,
              expectedAtMarkTime: this.deps.getPendingExpected?.(),
              page: {
                url: location.href,
                title: document.title,
                frameId: 0,
                viewport,
                scrollX: window.scrollX,
                scrollY: window.scrollY,
                devicePixelRatio: window.devicePixelRatio,
              },
              target: primaryTarget,
              targets,
              annotation,
            },
            session.sessionId
          )
        )
      )
      .then((res) => {
        if (!res?.ok || !res.scene) {
          this.deps.onError(
            t("issueSceneCaptureFailed", [res?.error ?? t("unknownError")])
          );
          this.deps.onCancel();
          return;
        }
        this.deps.onCaptureComplete(res.scene, res.dataUrl);
      })
      .catch((error) => {
        this.deps.onError(t("issueSceneCaptureFailed", [String(error)]));
        this.deps.onCancel();
      });
  }
}
