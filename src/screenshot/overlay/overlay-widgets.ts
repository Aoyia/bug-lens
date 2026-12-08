import type {
  AnnotationItem,
  RectBounds,
} from "../../domain/screenshot-payload";
import {
  estimateTextWidth,
  getTextHaloColor,
  TEXT_ANNOTATION_FONT_FAMILY,
  TEXT_ANNOTATION_FONT_SIZE,
  TEXT_ANNOTATION_FONT_WEIGHT,
  TEXT_DEFAULT_COLOR,
  TEXT_LINE_HEIGHT,
  TEXT_MAX_WIDTH,
} from "../annotations/text-layout";
import { t } from "../../shared/i18n";
import { elementAtPoint } from "../../shared/dom/element-picker";
import {
  clampPositionToViewport,
  getViewportMetrics,
} from "../../shared/ui/mobile-emulation-mode";

export interface MagnifierRendererOptions {
  shadowRoot: ShadowRoot;
  getViewportImage: () => HTMLImageElement | null;
  shouldHide: () => boolean;
}

export class MagnifierRenderer {
  constructor(private readonly options: MagnifierRendererOptions) {}

  hide(): void {
    const magBox =
      this.options.shadowRoot.querySelector<HTMLDivElement>(".magnifier-box");
    if (magBox) magBox.style.display = "none";
  }

  render(x: number, y: number): void {
    const sr = this.options.shadowRoot;
    const magBox = sr.querySelector<HTMLDivElement>(".magnifier-box");
    const magCanvas = sr.querySelector<HTMLCanvasElement>(".magnifier-canvas");
    if (!magBox || !magCanvas) return;

    if (this.options.shouldHide()) {
      magBox.style.display = "none";
      return;
    }

    magBox.style.display = "flex";
    const magPos = sr.querySelector<HTMLDivElement>(".mag-pos");
    if (magPos) magPos.textContent = `X: ${Math.round(x)}, Y: ${Math.round(y)}`;

    const el = elementAtPoint(x, y, { excludeRoot: true });
    const magTag = sr.querySelector<HTMLDivElement>(".mag-tag");
    if (magTag) {
      magTag.textContent = el
        ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}`.slice(0, 18)
        : "";
    }

    const rect = magBox.getBoundingClientRect();
    const realW = rect.width > 0 ? rect.width : magBox.offsetWidth || 130;
    const realH = rect.height > 0 ? rect.height : magBox.offsetHeight || 174;
    const { width: vw, height: vh } = getViewportMetrics(window);
    const rawX = x + 15 + realW > vw - 8 ? x - realW - 15 : x + 15;
    const rawY = y + 15 + realH > vh - 8 ? y - realH - 15 : y + 15;
    const clamped = clampPositionToViewport(
      rawX,
      rawY,
      realW,
      realH,
      8,
      window
    );
    magBox.style.left = `${clamped.x}px`;
    magBox.style.top = `${clamped.y}px`;

    const ctx = magCanvas.getContext("2d", { willReadFrequently: true });
    const viewportImage = this.options.getViewportImage();
    if (!ctx || !viewportImage) return;

    ctx.imageSmoothingEnabled = false;
    const dpr = window.devicePixelRatio || 1;
    const srcW = 40;
    const srcH = 30;
    ctx.drawImage(
      viewportImage,
      (x - srcW / 2) * dpr,
      (y - srcH / 2) * dpr,
      srcW * dpr,
      srcH * dpr,
      0,
      0,
      magCanvas.width,
      magCanvas.height
    );

    const cx = magCanvas.width / 2;
    const cy = magCanvas.height / 2;
    ctx.strokeStyle = "#FA5252";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 8, cy);
    ctx.lineTo(cx + 8, cy);
    ctx.moveTo(cx, cy - 8);
    ctx.lineTo(cx, cy + 8);
    ctx.stroke();

    try {
      const p = ctx.getImageData(cx, cy, 1, 1).data;
      const magColor = sr.querySelector<HTMLDivElement>(".mag-color");
      if (magColor) {
        magColor.textContent = `#${((1 << 24) + (p[0] << 16) + (p[1] << 8) + p[2]).toString(16).slice(1).toUpperCase()}`;
      }
    } catch {}
  }
}

export interface InlineTextEditorOptions {
  wrapper: HTMLDivElement;
  getSelection: () => RectBounds | null;
  commitAnnotation: (ann: AnnotationItem) => void;
  cancelAnnotation: (ann: AnnotationItem) => void;
  onClose: () => void;
  rerender: () => void;
}

export class InlineTextEditor {
  private activeInput: HTMLElement | null = null;
  private activeInitialText = "";
  private activeColor: string | undefined;
  private activePosition = { x: 0, y: 0 };
  private activeIsHandled = false;

  constructor(private readonly options: InlineTextEditorOptions) {}

  spawn(x: number, y: number, initialText?: string, color?: string): void {
    const { wrapper } = this.options;
    wrapper.querySelector(".inline-text-input")?.remove();

    const selection = this.options.getSelection();
    const boundsRight = selection
      ? selection.x + selection.width
      : window.innerWidth;
    const placeholder = t("shotTextPlaceholder");
    const minSafeWidth = Math.max(80, estimateTextWidth(placeholder) + 8);
    const minLeft = selection ? selection.x + 4 : 4;
    const spawnX =
      boundsRight - x < minSafeWidth
        ? Math.max(minLeft, boundsRight - minSafeWidth)
        : x;
    const maxWidth = Math.max(
      minSafeWidth,
      Math.min(TEXT_MAX_WIDTH, boundsRight - spawnX - 8)
    );

    const input = document.createElement("div");
    input.className = "inline-text-input";
    input.contentEditable = "true";
    input.setAttribute?.("role", "textbox");
    input.setAttribute?.("aria-multiline", "true");
    input.setAttribute?.("data-placeholder", placeholder);
    input.setAttribute?.("spellcheck", "false");
    Object.defineProperty(input, "value", {
      get() {
        return (
          this.innerText !== undefined ? this.innerText : this.textContent || ""
        ).replace(/\r\n/g, "\n");
      },
      set(v: string) {
        this.textContent = v;
      },
      configurable: true,
    });

    const textColor = color || TEXT_DEFAULT_COLOR;
    const haloColor = getTextHaloColor(textColor);
    input.style.cssText = `position: absolute; left: ${spawnX}px; top: ${y}px; display: inline-block; max-width: ${maxWidth}px; min-width: 24px; background: transparent; color: ${textColor}; border: none; outline: 1px dashed rgba(2, 132, 199, 0.65); outline-offset: 2px; border-radius: 2px; padding: 0; margin: 0; font-size: ${TEXT_ANNOTATION_FONT_SIZE}px; font-weight: ${TEXT_ANNOTATION_FONT_WEIGHT}; line-height: ${TEXT_LINE_HEIGHT}px; font-family: ${TEXT_ANNOTATION_FONT_FAMILY}; text-shadow: 0 0 3px ${haloColor}, 0 0 1px ${haloColor}; z-index: 100; white-space: pre-wrap; word-break: break-word; box-sizing: content-box; overflow: visible; cursor: text; user-select: text;`;

    if (!(wrapper as any).__inlineTextStyleInjected) {
      const style = document.createElement("style");
      style.id = "inline-text-input-style";
      style.textContent = `.inline-text-input:empty::before,.inline-text-input::placeholder{content:attr(data-placeholder);color:rgba(100,116,139,0.75);text-shadow:0 1px 2px rgba(255,255,255,0.9);font-weight:500;pointer-events:none;}`;
      wrapper.appendChild(style);
      (wrapper as any).__inlineTextStyleInjected = true;
    }

    if (initialText) input.textContent = initialText;
    this.activeInput = input;
    this.activeInitialText = initialText || "";
    this.activeColor = color;
    this.activePosition = { x: spawnX, y };
    this.activeIsHandled = false;

    input.addEventListener("paste", (e) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") || "";
      if (typeof document.execCommand === "function") {
        document.execCommand("insertText", false, text);
      } else {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          range.insertNode(document.createTextNode(text));
          range.collapse(false);
        }
      }
    });
    input.addEventListener("input", () => {});

    const commitText = () => {
      if (this.activeIsHandled) return;
      this.activeIsHandled = true;
      const text = (
        input.innerText !== undefined
          ? input.innerText
          : input.textContent || ""
      ).trim();
      if (text) {
        this.options.commitAnnotation({
          id: `ann_${Date.now()}`,
          type: "text",
          position: { ...this.activePosition },
          text,
          color: this.activeColor,
        });
      } else {
        if (this.activeInitialText) this.options.rerender();
        this.options.onClose();
      }
      this.activeInput = null;
      input.remove();
    };

    input.addEventListener("keydown", (e) => {
      e.stopPropagation?.();
      if (e.key === "Escape") this.cancelEdit();
    });
    for (const type of ["keyup", "keypress", "pointerdown", "mousedown"]) {
      input.addEventListener(type, (e) => e.stopPropagation?.());
    }
    input.addEventListener("blur", commitText);

    wrapper.appendChild(input);
    setTimeout(() => {
      input.focus();
      if (input.textContent) {
        try {
          const sel = window.getSelection();
          if (sel) {
            const range = document.createRange();
            range.selectNodeContents(input);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } catch {}
      }
    }, 20);
  }

  cancelEdit(): void {
    const input = this.activeInput;
    if (!input || this.activeIsHandled) return;
    this.activeIsHandled = true;
    if (this.activeInitialText) {
      this.options.cancelAnnotation({
        id: `ann_${Date.now()}`,
        type: "text",
        position: { ...this.activePosition },
        text: this.activeInitialText,
        color: this.activeColor,
      });
    } else {
      this.options.onClose();
    }
    this.activeInput = null;
    input.remove();
  }
}
