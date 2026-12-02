import { t } from "../../../../shared/i18n.ts";
import {
  animateToastIn,
  animateToastOutAndRemove,
  buildToastInnerHtml,
  FLOATING_TOAST_BASE_CSS,
} from "../../../../shared/ui/toast";
import { getViewportMetrics } from "../../../../shared/ui/mobile-emulation-mode.ts";
import { buildBubbleGuideHtml } from "./templates.ts";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export function showWidgetToast(
  message: string,
  durationMs: number = 4000,
  tone: "normal" | "error" = "normal",
  action?: ToastAction
): void {
  const existing = document.querySelector("#__wbr_toast__");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.id = "__wbr_toast__";
  toast.setAttribute("data-wbr-ignore", "true");
  toast.style.cssText = `${FLOATING_TOAST_BASE_CSS} pointer-events: auto !important;`;

  const actionHtml = action
    ? `<span style="color:#c9cdd4!important;margin:0 4px!important;user-select:none!important;">·</span><span id="__wbr_toast_action__" role="button" tabindex="0" style="color:#165dff!important;cursor:pointer!important;text-decoration:none!important;font-weight:500!important;white-space:normal!important;word-break:break-word!important;transition:color 0.15s ease!important;">${action.label}</span>`
    : "";

  toast.innerHTML = buildToastInnerHtml(message, tone, actionHtml);

  if (action) {
    const btn = toast.querySelector(
      "#__wbr_toast_action__"
    ) as HTMLElement | null;
    if (btn) {
      btn.addEventListener("mouseenter", () => {
        btn.style.color = "#0e42d2";
        btn.style.textDecoration = "underline";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.color = "#165dff";
        btn.style.textDecoration = "none";
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        try {
          action.onClick();
        } catch {
          // 忽略回调执行异常
        }
        animateToastOutAndRemove(toast);
      });
    }
  }
  document.body.appendChild(toast);
  animateToastIn(toast);

  let hideTimeout: number | undefined;
  const startHideTimer = () => {
    hideTimeout = window.setTimeout(() => {
      animateToastOutAndRemove(toast);
    }, durationMs);
  };

  toast.addEventListener("mouseenter", () => {
    if (hideTimeout) {
      window.clearTimeout(hideTimeout);
      hideTimeout = undefined;
    }
  });

  toast.addEventListener("mouseleave", () => {
    startHideTimer();
  });

  startHideTimer();
}

export interface GuideBubbleHost {
  isMobileMode(): boolean;
  getMobileEdge(): "left" | "right";
  isSuppressedForSubflow(): boolean;
  getShortcutKeyText(): string;
  onKeepExpanded(): void;
  onResetCollapseTimer(): void;
}

export class WidgetGuideBubbleController {
  private bubbleShowing = false;
  private bubbleElement?: HTMLElement;
  private bubbleTimer?: number;
  private readonly host: GuideBubbleHost;

  constructor(host: GuideBubbleHost) {
    this.host = host;
  }

  isShowing(): boolean {
    return this.bubbleShowing;
  }

  setHiddenForSubflow(hidden: boolean, root: HTMLElement): void {
    if (!this.bubbleElement) return;
    if (hidden) {
      this.bubbleElement.style.setProperty("display", "none", "important");
    } else {
      this.bubbleElement.style?.removeProperty?.("display");
      this.syncPosition(root);
    }
  }

  syncPosition(root: HTMLElement): void {
    if (!this.bubbleElement) return;
    const rect = root.getBoundingClientRect();
    const metrics = getViewportMetrics(window);
    const winWidth = metrics.width;
    const winHeight = metrics.height;
    const mobileEdge = this.host.getMobileEdge();

    if (this.host.isMobileMode()) {
      this.bubbleElement.setAttribute("data-wbr-mobile-bubble", "true");
      const widgetWidth = rect.width || 68;
      const maxBubbleWidth = Math.min(
        240,
        Math.max(120, winWidth - widgetWidth - 16)
      );
      this.bubbleElement.style.setProperty(
        "max-width",
        `${maxBubbleWidth}px`,
        "important"
      );
      const bubbleRect = this.bubbleElement.getBoundingClientRect?.();
      const bubbleHeight =
        bubbleRect &&
        Number.isFinite(bubbleRect.height) &&
        bubbleRect.height > 0
          ? bubbleRect.height
          : 76;

      if (mobileEdge === "right") {
        this.bubbleElement.style.setProperty(
          "right",
          `${widgetWidth + 8}px`,
          "important"
        );
        this.bubbleElement.style.setProperty("left", "auto", "important");
      } else {
        this.bubbleElement.style.setProperty(
          "left",
          `${widgetWidth + 8}px`,
          "important"
        );
        this.bubbleElement.style.setProperty("right", "auto", "important");
      }

      const minTop = 56;
      const maxTop = Math.max(minTop, winHeight - 76 - bubbleHeight);
      const targetTop = Math.min(Math.max(minTop, rect.top - 10), maxTop);
      this.bubbleElement.style.setProperty(
        "top",
        `${targetTop}px`,
        "important"
      );
      this.bubbleElement.style.setProperty("bottom", "auto", "important");

      const arrowEl = this.bubbleElement.querySelector?.(
        "#__wbr_widget_bubble_arrow__"
      ) as HTMLElement | null;
      if (arrowEl) {
        if (mobileEdge === "right") {
          arrowEl.style.setProperty("right", "-4px", "important");
          arrowEl.style.setProperty("left", "auto", "important");
          arrowEl.style.setProperty("top", "16px", "important");
          arrowEl.style.setProperty("bottom", "auto", "important");
          arrowEl.style.setProperty("transform", "rotate(-45deg)", "important");
        } else {
          arrowEl.style.setProperty("left", "-4px", "important");
          arrowEl.style.setProperty("right", "auto", "important");
          arrowEl.style.setProperty("top", "16px", "important");
          arrowEl.style.setProperty("bottom", "auto", "important");
          arrowEl.style.setProperty("transform", "rotate(135deg)", "important");
        }
      }
      return;
    }

    // PC 桌面端保持原有定位逻辑
    this.bubbleElement.removeAttribute?.("data-wbr-mobile-bubble");
    const rectLeft = Number.isFinite(rect.left) ? rect.left : 0;
    const rectWidth = Number.isFinite(rect.width) ? rect.width : 0;
    const rectRight = Number.isFinite(rect.right)
      ? rect.right
      : rectLeft + rectWidth;
    const rectTop = Number.isFinite(rect.top) ? rect.top : winHeight - 60;
    const rectHeight = Number.isFinite(rect.height) ? rect.height : 36;
    const rectBottom = Number.isFinite(rect.bottom)
      ? rect.bottom
      : rectTop + rectHeight;

    const maxBubbleWidth = Math.min(320, Math.max(160, winWidth - 16));
    const bubbleRect = this.bubbleElement.getBoundingClientRect?.();
    const bubbleWidth =
      bubbleRect && Number.isFinite(bubbleRect.width) && bubbleRect.width > 0
        ? Math.min(bubbleRect.width, maxBubbleWidth)
        : maxBubbleWidth;
    const bubbleHeight =
      bubbleRect && Number.isFinite(bubbleRect.height) && bubbleRect.height > 0
        ? bubbleRect.height
        : 88;

    const desiredRight = winWidth - rectRight;
    const maxRight = Math.max(8, winWidth - bubbleWidth - 8);
    const right = Math.min(Math.max(8, desiredRight), maxRight);

    const placeBelow =
      rectTop < bubbleHeight + 16 &&
      winHeight - rectBottom >= bubbleHeight + 16;

    if (placeBelow) {
      const top = Math.min(
        Math.max(8, rectBottom + 8),
        Math.max(8, winHeight - bubbleHeight - 8)
      );
      this.bubbleElement.style.setProperty("top", `${top}px`, "important");
      this.bubbleElement.style.setProperty("bottom", "auto", "important");
    } else {
      const maxBottom = Math.max(8, winHeight - bubbleHeight - 8);
      const bottom = Math.min(Math.max(8, winHeight - rectTop + 8), maxBottom);
      this.bubbleElement.style.setProperty(
        "bottom",
        `${bottom}px`,
        "important"
      );
      this.bubbleElement.style.setProperty("top", "auto", "important");
    }

    this.bubbleElement.style.setProperty("right", `${right}px`, "important");
    this.bubbleElement.style.setProperty("left", "auto", "important");

    const arrowEl = this.bubbleElement.querySelector?.(
      "#__wbr_widget_bubble_arrow__"
    ) as HTMLElement | null;
    if (arrowEl) {
      const bubbleRightEdge = winWidth - right;
      const widgetCenterX = rectLeft + rectWidth / 2;
      const rawArrowRight = bubbleRightEdge - widgetCenterX - 4;
      const arrowRight = Math.min(
        Math.max(16, rawArrowRight),
        Math.max(16, bubbleWidth - 24)
      );
      arrowEl.style?.setProperty?.("right", `${arrowRight}px`, "important");
      arrowEl.style?.setProperty?.("left", "auto", "important");
      if (placeBelow) {
        arrowEl.style?.setProperty?.("top", "-5px", "important");
        arrowEl.style?.setProperty?.("bottom", "auto", "important");
        arrowEl.style?.setProperty?.(
          "transform",
          "rotate(225deg)",
          "important"
        );
      } else {
        arrowEl.style?.setProperty?.("bottom", "-5px", "important");
        arrowEl.style?.setProperty?.("top", "auto", "important");
        arrowEl.style?.setProperty?.("transform", "rotate(45deg)", "important");
      }
    }
  }

  async checkAndShowInitial(root: HTMLElement): Promise<void> {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const stored = (await chrome.storage.local.get([
          "hasSeenWidgetBubble",
        ])) as {
          hasSeenWidgetBubble?: boolean;
        };
        if (stored?.hasSeenWidgetBubble) return;
      } else if (typeof localStorage !== "undefined") {
        if (localStorage.getItem("__wbr_widget_bubble_seen__")) return;
      }
    } catch {
      return;
    }

    this.show(root);
  }

  show(root: HTMLElement): void {
    if (this.bubbleElement || !document.body) return;
    if (this.host.isSuppressedForSubflow() && this.host.isMobileMode()) return;

    this.bubbleShowing = true;
    this.host.onKeepExpanded();

    const bubble = document.createElement("div");
    bubble.id = "__wbr_widget_bubble__";
    bubble.className = "__wbr_widget_bubble__";
    bubble.setAttribute("data-wbr-ignore", "true");
    bubble.setAttribute("role", "status");
    bubble.setAttribute("aria-live", "polite");

    const guideHtml = buildBubbleGuideHtml(
      this.host.isMobileMode(),
      this.host.getShortcutKeyText()
    );

    bubble.innerHTML = `
      <style>
        #__wbr_widget_bubble__ {
          position: fixed !important;
          z-index: 2147483647 !important;
          max-width: min(320px, calc(100vw - 16px)) !important;
          box-sizing: border-box !important;
          background: rgba(20, 24, 31, 0.94) !important;
          backdrop-filter: blur(16px) !important;
          -webkit-backdrop-filter: blur(16px) !important;
          border: 1px solid rgba(255, 255, 255, 0.18) !important;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36), 0 0 0 1px rgba(22, 93, 255, 0.22) !important;
          color: #ffffff !important;
          border-radius: 8px !important;
          padding: 8px 12px !important;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif !important;
          font-size: 12px !important;
          line-height: 1.45 !important;
          display: flex !important;
          flex-direction: row !important;
          align-items: flex-start !important;
          gap: 8px !important;
          pointer-events: auto !important;
          cursor: pointer !important;
          user-select: none !important;
          opacity: 0 !important;
          transform: translateY(6px) !important;
          transition: opacity 0.25s cubic-bezier(0.16, 1, 0.3, 1), transform 0.25s cubic-bezier(0.16, 1, 0.3, 1) !important;
        }
        #__wbr_widget_bubble__[data-wbr-mobile-bubble="true"] {
          max-width: min(240px, calc(100vw - 92px)) !important;
          font-size: 11.5px !important;
          padding: 7px 10px !important;
        }
        #__wbr_widget_bubble__.__wbr_bubble_visible__ {
          opacity: 1 !important;
          transform: translateY(0) !important;
        }
        #__wbr_widget_bubble_arrow__ {
          position: absolute !important;
          bottom: -5px !important;
          right: 28px !important;
          width: 8px !important;
          height: 8px !important;
          background: rgba(20, 24, 31, 0.94) !important;
          transform: rotate(45deg) !important;
          border-right: 1px solid rgba(255, 255, 255, 0.18) !important;
          border-bottom: 1px solid rgba(255, 255, 255, 0.18) !important;
        }
        .__wbr_bubble_close__ {
          color: rgba(255, 255, 255, 0.5) !important;
          font-size: 14px !important;
          line-height: 1 !important;
          padding: 0 0 0 4px !important;
          cursor: pointer !important;
          border: none !important;
          background: transparent !important;
          flex-shrink: 0 !important;
          margin-top: 1px !important;
        }
        .__wbr_bubble_close__:hover {
          color: #ffffff !important;
        }
        .__wbr_bubble_got_it__ {
          margin-top: 6px !important;
          display: inline-block !important;
          background: #165DFF !important;
          color: #ffffff !important;
          font-size: 11px !important;
          line-height: 1 !important;
          font-weight: 500 !important;
          padding: 4px 8px !important;
          border-radius: 4px !important;
          border: none !important;
          cursor: pointer !important;
          transition: background 0.15s ease !important;
        }
        .__wbr_bubble_got_it__:hover {
          background: #3884FF !important;
        }
      </style>
      <span style="font-size:14px;line-height:1.2;flex-shrink:0;">💡</span>
      <div style="flex:1;min-width:0;color:#ffffff;font-size:11.5px;line-height:1.45;">
        <div class="__wbr_bubble_guide_text__">${guideHtml}</div>
        <button class="__wbr_bubble_got_it__">${t("widgetBubbleGotIt")}</button>
      </div>
      <button class="__wbr_bubble_close__" aria-label="Close">×</button>
      <div id="__wbr_widget_bubble_arrow__"></div>
    `;

    document.body.appendChild(bubble);
    this.bubbleElement = bubble;
    this.syncPosition(root);

    const rAF =
      typeof requestAnimationFrame === "function"
        ? (fn: FrameRequestCallback) => requestAnimationFrame(fn)
        : (fn: FrameRequestCallback) => setTimeout(fn, 0);
    rAF(() => {
      bubble.classList.add("__wbr_bubble_visible__");
    });

    bubble.addEventListener("click", (e) => {
      e?.stopPropagation?.();
      this.dismiss();
    });
  }

  dismiss(): void {
    if (this.bubbleTimer) {
      window.clearTimeout(this.bubbleTimer);
      this.bubbleTimer = undefined;
    }
    if (!this.bubbleElement) return;

    const el = this.bubbleElement;
    this.bubbleElement = undefined;
    this.bubbleShowing = false;

    el.classList.remove("__wbr_bubble_visible__");
    window.setTimeout(() => {
      el.remove();
    }, 250);

    if (!this.host.isMobileMode()) {
      this.host.onResetCollapseTimer();
    }

    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        void chrome.storage.local
          .set({ hasSeenWidgetBubble: true })
          .catch(() => undefined);
      }
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("__wbr_widget_bubble_seen__", "true");
      }
    } catch {}
  }

  updateLanguage(): void {
    if (!this.bubbleElement) return;
    const guideTextEl = this.bubbleElement.querySelector?.(
      ".__wbr_bubble_guide_text__"
    );
    if (guideTextEl) {
      guideTextEl.innerHTML = buildBubbleGuideHtml(
        this.host.isMobileMode(),
        this.host.getShortcutKeyText()
      );
    }
    const gotItBtn = this.bubbleElement.querySelector?.(
      ".__wbr_bubble_got_it__"
    );
    if (gotItBtn) {
      gotItBtn.textContent = t("widgetBubbleGotIt");
    }
  }

  unmount(): void {
    this.bubbleShowing = false;
    if (this.bubbleTimer) {
      window.clearTimeout(this.bubbleTimer);
      this.bubbleTimer = undefined;
    }
    if (this.bubbleElement) {
      this.bubbleElement.remove();
      this.bubbleElement = undefined;
    }
  }
}
