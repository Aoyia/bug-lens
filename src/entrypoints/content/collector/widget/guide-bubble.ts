import { t } from "../../../../shared/i18n.ts";
import {
  animateToastIn,
  animateToastOutAndRemove,
  buildToastInnerHtml,
  FLOATING_TOAST_BASE_CSS,
} from "../../../../shared/ui/toast";
import { getViewportMetrics } from "../../../../shared/ui/mobile-emulation-mode.ts";
import {
  buildBubbleGuideHtml,
  buildGuideBubbleHtml,
  clamp,
  createOverlayHost,
  setBoxPos,
  type WidgetContext,
} from "./templates.ts";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export function showWidgetToast(
  message: string,
  durationMs = 4000,
  tone: "normal" | "error" = "normal",
  action?: ToastAction,
  isMac?: boolean | null
): void {
  document.querySelector("#__wbr_toast__")?.remove();
  const toast = document.createElement("div");
  toast.id = "__wbr_toast__";
  toast.setAttribute("data-wbr-ignore", "true");
  toast.style.cssText = `${FLOATING_TOAST_BASE_CSS} pointer-events: auto !important;`;

  const actionHtml = action
    ? `<span id="__wbr_toast_action__" role="button" tabindex="0" style="display:inline-flex!important;align-items:center!important;padding:4px 9px!important;border-radius:6px!important;color:#165dff!important;background:rgba(22,93,255,0.06)!important;cursor:pointer!important;text-decoration:none!important;font-size:12px!important;font-weight:500!important;line-height:1.2!important;white-space:nowrap!important;transition:color 0.15s ease,background-color 0.15s ease!important;">${action.label}</span>`
    : "";
  toast.innerHTML = buildToastInnerHtml(message, tone, actionHtml, { isMac });

  const btn = action
    ? toast.querySelector<HTMLElement>("#__wbr_toast_action__")
    : null;
  if (btn && action) {
    const triggerAction = (e: Event) => {
      e.stopPropagation();
      try {
        action.onClick();
      } catch {}
      animateToastOutAndRemove(toast);
    };
    btn.addEventListener("mouseenter", () => {
      btn.style.color = "#0e42d2";
      btn.style.backgroundColor = "rgba(22, 93, 255, 0.12)";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.color = "#165dff";
      btn.style.backgroundColor = "rgba(22, 93, 255, 0.06)";
    });
    btn.addEventListener("click", triggerAction);
    btn.addEventListener("keydown", (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === "Enter" || ke.key === " ") {
        ke.preventDefault?.();
        triggerAction(e);
      }
    });
  }

  document.body.appendChild(toast);
  animateToastIn(toast);

  let hideTimeout: number | undefined;
  const startHide = () => {
    hideTimeout = window.setTimeout(
      () => animateToastOutAndRemove(toast),
      durationMs
    );
  };
  toast.addEventListener("mouseenter", () => {
    if (hideTimeout) {
      window.clearTimeout(hideTimeout);
      hideTimeout = undefined;
    }
  });
  toast.addEventListener("mouseleave", startHide);
  startHide();
}

export class WidgetGuideBubbleController {
  private bubbleShowing = false;
  private bubbleHost?: HTMLElement;
  private bubbleRoot?: ParentNode;

  constructor(
    private readonly ctx: WidgetContext,
    private readonly onKeepExpanded: () => void,
    private readonly onResetCollapseTimer: () => void
  ) {}

  isShowing(): boolean {
    return this.bubbleShowing;
  }

  setHiddenForSubflow(hidden: boolean, root: HTMLElement): void {
    if (!this.bubbleHost) return;
    if (hidden)
      this.bubbleHost.style.setProperty("display", "none", "important");
    else {
      this.bubbleHost.style?.removeProperty?.("display");
      this.syncPosition(root);
    }
  }

  syncPosition(root: HTMLElement): void {
    if (!this.bubbleHost) return;
    const bubble = this.bubbleHost;
    const rect = root.getBoundingClientRect();
    const { width: vw, height: vh } = getViewportMetrics(window);
    const arrow = this.bubbleRoot?.querySelector?.(
      "#__wbr_widget_bubble_arrow__"
    ) as HTMLElement | null;
    const bRect = bubble.getBoundingClientRect?.();

    if (this.ctx.isMobileMode) {
      bubble.setAttribute("data-wbr-mobile-bubble", "true");
      const w = rect.width || 68;
      const bH =
        bRect && Number.isFinite(bRect.height) && bRect.height > 0
          ? bRect.height
          : 76;
      const isRight = this.ctx.mobileEdge === "right";
      bubble.style.setProperty(
        "max-width",
        `${Math.min(240, Math.max(120, vw - w - 16))}px`
      );
      setBoxPos(bubble, {
        right: isRight ? `${w + 8}px` : "auto",
        left: isRight ? "auto" : `${w + 8}px`,
        top: `${clamp(rect.top - 10, 56, Math.max(56, vh - 76 - bH))}px`,
        bottom: "auto",
      });
      if (arrow) {
        setBoxPos(arrow, {
          right: isRight ? "-4px" : "auto",
          left: isRight ? "auto" : "-4px",
          top: "16px",
          bottom: "auto",
        });
        arrow.style.setProperty(
          "transform",
          isRight ? "rotate(-45deg)" : "rotate(135deg)"
        );
      }
      return;
    }

    bubble.removeAttribute?.("data-wbr-mobile-bubble");
    const rLeft = Number.isFinite(rect.left) ? rect.left : 0;
    const rW = Number.isFinite(rect.width) ? rect.width : 0;
    const rRight = Number.isFinite(rect.right) ? rect.right : rLeft + rW;
    const rTop = Number.isFinite(rect.top) ? rect.top : vh - 60;
    const rBottom = Number.isFinite(rect.bottom)
      ? rect.bottom
      : rTop + (Number.isFinite(rect.height) ? rect.height : 36);
    const maxW = Math.min(320, Math.max(160, vw - 16));
    const bW =
      bRect && Number.isFinite(bRect.width) && bRect.width > 0
        ? Math.min(bRect.width, maxW)
        : maxW;
    const bH =
      bRect && Number.isFinite(bRect.height) && bRect.height > 0
        ? bRect.height
        : 88;
    const right = clamp(vw - rRight, 8, Math.max(8, vw - bW - 8));
    const below = rTop < bH + 16 && vh - rBottom >= bH + 16;

    setBoxPos(bubble, {
      top: below
        ? `${clamp(rBottom + 8, 8, Math.max(8, vh - bH - 8))}px`
        : "auto",
      bottom: below
        ? "auto"
        : `${clamp(vh - rTop + 8, 8, Math.max(8, vh - bH - 8))}px`,
      right: `${right}px`,
      left: "auto",
    });
    if (arrow) {
      setBoxPos(arrow, {
        right: `${clamp(vw - right - (rLeft + rW / 2) - 4, 16, Math.max(16, bW - 24))}px`,
        left: "auto",
        top: below ? "-5px" : "auto",
        bottom: below ? "auto" : "-5px",
      });
      arrow.style?.setProperty?.(
        "transform",
        below ? "rotate(225deg)" : "rotate(45deg)"
      );
    }
  }

  async checkAndShowInitial(root: HTMLElement): Promise<void> {
    if (this.ctx.isSaving || this.ctx.isClosing) return;
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        if (
          (
            (await chrome.storage.local.get(["hasSeenWidgetBubble"])) as {
              hasSeenWidgetBubble?: boolean;
            }
          )?.hasSeenWidgetBubble
        )
          return;
      } else if (
        typeof localStorage !== "undefined" &&
        localStorage.getItem("__wbr_widget_bubble_seen__")
      ) {
        return;
      }
    } catch {
      return;
    }
    if (this.ctx.isSaving || this.ctx.isClosing) return;
    this.show(root);
  }

  show(root: HTMLElement): void {
    if (
      this.bubbleHost ||
      !document.body ||
      this.ctx.isSaving ||
      this.ctx.isClosing ||
      (this.ctx.isSuppressed && this.ctx.isMobileMode)
    )
      return;
    this.bubbleShowing = true;
    this.onKeepExpanded();

    const { host: bubble, root: rr } = createOverlayHost(
      "__wbr_widget_bubble__",
      buildGuideBubbleHtml(this.ctx.isMobileMode, this.ctx.shortcutKeyText),
      { role: "status", "aria-live": "polite" }
    );
    this.bubbleRoot = rr;
    document.body.appendChild(bubble);
    this.bubbleHost = bubble;
    this.syncPosition(root);

    const schedule =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (fn: FrameRequestCallback) => setTimeout(fn, 0);
    schedule(() => bubble.classList.add("__wbr_bubble_visible__"));
    bubble.addEventListener("click", (e) => {
      e?.stopPropagation?.();
      this.dismiss();
    });
  }

  dismiss(): void {
    if (!this.bubbleHost) return;
    const el = this.bubbleHost;
    this.bubbleHost = undefined;
    this.bubbleRoot = undefined;
    this.bubbleShowing = false;
    el.classList.remove("__wbr_bubble_visible__");
    window.setTimeout(() => el.remove(), 250);
    if (!this.ctx.isMobileMode) this.onResetCollapseTimer();
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local)
        void chrome.storage.local
          .set({ hasSeenWidgetBubble: true })
          .catch(() => undefined);
      if (typeof localStorage !== "undefined")
        localStorage.setItem("__wbr_widget_bubble_seen__", "true");
    } catch {}
  }

  updateLanguage(): void {
    if (!this.bubbleRoot) return;
    const guideEl = this.bubbleRoot.querySelector?.(
      ".__wbr_bubble_guide_text__"
    );
    if (guideEl)
      guideEl.innerHTML = buildBubbleGuideHtml(
        this.ctx.isMobileMode,
        this.ctx.shortcutKeyText
      );
    const gotIt = this.bubbleRoot.querySelector?.(".__wbr_bubble_got_it__");
    if (gotIt) gotIt.textContent = t("widgetBubbleGotIt");
  }

  unmount(): void {
    this.bubbleShowing = false;
    this.bubbleHost?.remove();
    this.bubbleHost = undefined;
    this.bubbleRoot = undefined;
  }
}
