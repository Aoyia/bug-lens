import {
  copyDataUrlImageToClipboard,
  copyRichTextToClipboard,
} from "../shared/clipboard.ts";
import {
  buildTicketBundle,
  type EvidencePackageSnapshot,
} from "./evidence-package.ts";
import { t } from "../shared/i18n.ts";
import { renderIconSvg } from "../shared/ui/Icon.tsx";

export interface TicketCurationDeps {
  excludeInteractions(ids: string[]): Promise<void>;
  excludeScreenshot(interactionId: string): Promise<void>;
  excludeScreenshots?(ids: string[]): Promise<void>;
  excludeDiagnostic(kind: "console" | "network", id: string): Promise<void>;
  setStepDescription(
    interactionId: string,
    desc: string | undefined
  ): Promise<void>;
  setTicketNarrative(
    patch: { actual?: string; expected?: string },
    defaults?: { actual?: string; expected?: string }
  ): Promise<void>;
  restoreSteps(): Promise<void>;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
  resetAll(): Promise<void>;
  canUndo(): boolean;
  canRedo(): boolean;
  hasAnyCuration(): boolean;
}

export interface TicketPreviewModalDeps {
  root?: Document;
  getPackageSnapshot: () => EvidencePackageSnapshot | undefined;
  getArtifactFilename: () => string | undefined;
  notify: (message: string) => void;
  openImageViewer: (
    interactionId: string,
    fallback: { title: string; dataUrl: string }
  ) => void;
  exportTicketZip: () => void;
  curation?: TicketCurationDeps;
}

const ICONS = {
  copy: renderIconSvg("copy", { size: 12 }),
  edit: renderIconSvg("edit", { size: 12 }),
  trash: renderIconSvg("trash", { size: 12 }),
  undo: renderIconSvg("undo", { size: 12 }),
  redo: renderIconSvg("redo", { size: 12 }),
  reset: renderIconSvg("reset", { size: 12 }),
  check: renderIconSvg("check", { size: 13, strokeWidth: 2.4 }),
  cancel: renderIconSvg("close", { size: 13, strokeWidth: 2.2 }),
};

const isMacPlatform = (): boolean =>
  typeof navigator !== "undefined" &&
  /mac/i.test(navigator.platform || navigator.userAgent || "");

export function bindTicketPreviewModal(
  deps: TicketPreviewModalDeps
): () => void {
  const root = deps.root ?? document;
  const $id = <T extends HTMLElement = HTMLElement>(id: string) =>
    root.getElementById(id) as T | null;
  const ticketModal = $id("ticket-modal");
  if (!ticketModal) return () => {};
  const curation = deps.curation;

  const previewTicketBtn = $id<HTMLButtonElement>("preview-ticket-btn");
  const ticketClose = $id<HTMLButtonElement>("ticket-modal-close");
  const ticketCloseBtn = $id<HTMLButtonElement>("ticket-modal-close-btn");
  const ticketTabRich = $id<HTMLButtonElement>("ticket-tab-rich");
  const ticketTabPlain = $id<HTMLButtonElement>("ticket-tab-plain");
  const ticketRichView = $id("ticket-rich-view");
  const ticketPlainView = $id("ticket-plain-view");
  const ticketSummary = $id("ticket-modal-summary");
  const ticketModalCopyBtn = $id<HTMLButtonElement>("ticket-modal-copy-btn");
  const ticketModalCreateBtn = $id<HTMLButtonElement>(
    "ticket-modal-create-btn"
  );

  let currentTicketBundle: { markdown: string; html: string } | undefined;
  let activeHeightTransitionTimeout: number | undefined;
  let flushActiveEditor: (() => Promise<void>) | null = null;
  let actionQueue: Promise<void> = Promise.resolve();
  let isBusyExporting = false;
  let pendingHighlightKey: string | null = null;
  const cleanups: Array<() => void> = [];

  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
  ): HTMLElementTagNameMap[K] => {
    const node = root.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function on<T extends EventTarget>(
    target: T | null | undefined,
    type: string,
    handler: EventListener
  ): void {
    if (!target) return;
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  }

  const getModalParts = () => ({
    contentEl: ticketModal.querySelector<HTMLElement>(".ticket-modal-content"),
    bodyEl: ticketModal.querySelector<HTMLElement>(".ticket-modal-body"),
  });

  function clearTicketHeightTransition(): void {
    if (activeHeightTransitionTimeout !== undefined) {
      window.clearTimeout(activeHeightTransitionTimeout);
      activeHeightTransitionTimeout = undefined;
    }
    const { contentEl, bodyEl } = getModalParts();
    if (contentEl) {
      contentEl.style.height = "";
      contentEl.style.transition = "";
    }
    if (bodyEl) bodyEl.style.overflowY = "";
  }

  function makeBtn(
    className: string,
    title: string,
    onClick: () => void,
    options?: { iconSvg?: string; label?: string }
  ): HTMLButtonElement {
    const btn = el("button", className);
    btn.type = "button";
    btn.setAttribute("title", title);
    if (options?.iconSvg) {
      btn.setAttribute("aria-label", title);
      btn.innerHTML = options.iconSvg;
      if (options.label) btn.appendChild(el("span", undefined, options.label));
    } else if (options?.label !== undefined) {
      btn.textContent = options.label;
    }
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      event.preventDefault();
      onClick();
    });
    return btn;
  }

  function runAction(action: () => Promise<unknown>): Promise<void> {
    const next = actionQueue.then(async () => {
      try {
        await action();
        if (!ticketModal!.hidden) renderTicketContent(true);
      } catch (error) {
        deps.notify(t("ticketCurationFailed", String(error)));
      }
    });
    actionQueue = next;
    return next;
  }

  async function flushAndSyncBundle(): Promise<void> {
    if (flushActiveEditor) await flushActiveEditor();
    await actionQueue;
    if (!curation) return;
    const snapshot = deps.getPackageSnapshot();
    if (!snapshot) return;
    const bundle = buildTicketBundle(snapshot, deps.getArtifactFilename());
    currentTicketBundle = bundle;
    if (ticketPlainView) ticketPlainView.textContent = bundle.markdown;
  }

  function mountEditor(
    target: HTMLElement,
    options: {
      multiline: boolean;
      initial: string;
      placeholder?: string;
      hostEl?: HTMLElement | null;
      saveKey?: string;
      onSave: (value: string) => Promise<unknown>;
    }
  ): void {
    flushActiveEditor?.();

    const editorWrap = el(
      "span",
      options.multiline
        ? "ticket-inline-editor is-multiline"
        : "ticket-inline-editor"
    );
    const input = el(
      options.multiline ? "textarea" : "input",
      "ticket-inline-input"
    ) as HTMLInputElement | HTMLTextAreaElement;
    input.value = options.initial;
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.multiline) (input as HTMLTextAreaElement).rows = 2;
    else (input as HTMLInputElement).type = "text";

    let settled = false;
    const finish = (save: boolean): Promise<void> => {
      if (settled) return Promise.resolve();
      settled = true;
      flushActiveEditor = null;
      options.hostEl?.classList.remove("is-editing");
      const value = input.value.trim();
      if (!save || value === options.initial.trim()) {
        editorWrap.replaceWith(target);
        return Promise.resolve();
      }
      if (options.saveKey) pendingHighlightKey = options.saveKey;
      return runAction(() => options.onSave(value));
    };
    flushActiveEditor = () => finish(true);

    const actions = el("span", "ticket-inline-editor-actions");
    const confirmBtn = makeBtn(
      "ticket-inline-action ticket-inline-confirm",
      "Enter",
      () => finish(true),
      { iconSvg: ICONS.check }
    );
    const cancelBtn = makeBtn(
      "ticket-inline-action ticket-inline-cancel",
      "Esc",
      () => finish(false),
      { iconSvg: ICONS.cancel }
    );
    confirmBtn.addEventListener("mousedown", (e) => e.preventDefault());
    cancelBtn.addEventListener("mousedown", (e) => e.preventDefault());
    actions.appendChild(confirmBtn);
    actions.appendChild(cancelBtn);
    editorWrap.appendChild(input);
    editorWrap.appendChild(actions);

    input.addEventListener("keydown", (rawEvent: Event) => {
      const event = rawEvent as KeyboardEvent;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        finish(true);
      }
    });
    input.addEventListener("blur", () => finish(true));

    options.hostEl?.classList.add("is-editing");
    target.replaceWith(editorWrap);
    input.focus();
    input.select();
  }

  function enhanceImages(): void {
    ticketRichView?.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
      const interactionId = img.getAttribute("data-interaction-id") || "";
      const wrapper = el("div", "ticket-image-wrapper");
      img.parentNode?.insertBefore(wrapper, img);
      wrapper.appendChild(img);

      const actionsBar = el("div", "ticket-image-actions");
      if (curation && interactionId) {
        const stepIds = (
          img.closest<HTMLElement>('[data-ticket-block="step"]')?.dataset
            .stepIds ?? ""
        )
          .split(",")
          .filter(Boolean);
        const targetIds = stepIds.length > 0 ? stepIds : [interactionId];
        actionsBar.appendChild(
          makeBtn(
            "ticket-image-remove-btn",
            t("ticketRemoveImage"),
            () =>
              runAction(() =>
                curation.excludeScreenshots
                  ? curation.excludeScreenshots(targetIds)
                  : curation.excludeScreenshot(interactionId)
              ),
            { iconSvg: ICONS.trash, label: t("ticketRemoveImage") }
          )
        );
      }

      const copyBtn = makeBtn(
        "ticket-image-copy-btn",
        t("copyImage"),
        async () => {
          try {
            await copyDataUrlImageToClipboard(img.src);
            deps.notify(t("stepImageCopied"));
            const textSpan = copyBtn.querySelector("span");
            if (textSpan) {
              const originalText = textSpan.textContent;
              textSpan.textContent = t("copiedTitle");
              copyBtn.classList.add("copied");
              window.setTimeout(() => {
                textSpan.textContent = originalText;
                copyBtn.classList.remove("copied");
              }, 1500);
            }
          } catch (error) {
            deps.notify(t("copyFailed", String(error)));
          }
        },
        { iconSvg: ICONS.copy, label: t("copyShort") }
      );

      actionsBar.appendChild(copyBtn);
      wrapper.appendChild(actionsBar);
      img.addEventListener("click", () => {
        deps.openImageViewer(interactionId, {
          title: img.alt || t("screenshotModalAlt"),
          dataUrl: img.src,
        });
      });
    });
  }

  function readSlotMeta(slot: HTMLElement) {
    const block = slot.closest<HTMLElement>('[data-ticket-block="step"]');
    const host = slot.closest<HTMLElement>("p");
    const kind = slot.dataset.ticketSlot ?? "";
    const stepId = block?.dataset.interactionId ?? "";
    return {
      kind,
      stepId,
      defaultDesc: block?.dataset.defaultDesc ?? "",
      defaultText: host?.dataset.defaultText,
      hostEl: block ?? host,
      saveKey: kind === "step-desc" ? `step:${stepId}` : kind,
    };
  }

  function saveSlot(
    meta: ReturnType<typeof readSlotMeta>,
    value: string | undefined
  ): Promise<unknown> {
    if (meta.kind === "step-desc") {
      return curation!.setStepDescription(
        meta.stepId,
        value === undefined || value === meta.defaultDesc ? undefined : value
      );
    }
    const field = meta.kind === "narrative-actual" ? "actual" : "expected";
    return curation!.setTicketNarrative(
      { [field]: field === "actual" ? value || undefined : value },
      meta.defaultText !== undefined ? { [field]: meta.defaultText } : undefined
    );
  }

  function startSlotEdit(slot: HTMLElement): void {
    const meta = readSlotMeta(slot);
    const isPlaceholder = slot.dataset.placeholder === "true";
    mountEditor(slot, {
      multiline: meta.kind !== "step-desc",
      initial: isPlaceholder ? "" : (slot.textContent ?? ""),
      placeholder: isPlaceholder ? (slot.textContent ?? "") : undefined,
      hostEl: meta.hostEl,
      saveKey: meta.saveKey,
      onSave: (value) => saveSlot(meta, value),
    });
  }

  function enhanceSlots(): void {
    const highlightKey = pendingHighlightKey;
    pendingHighlightKey = null;

    ticketRichView
      ?.querySelectorAll<HTMLElement>("[data-ticket-slot]")
      .forEach((slot) => {
        const meta = readSlotMeta(slot);
        if (meta.kind !== "step-desc") {
          slot.closest<HTMLElement>("p")?.classList.add("ticket-narrative-row");
        }
        slot.classList.add("ticket-slot-editable");
        slot.setAttribute("title", t("ticketInlineEditHint"));
        slot.addEventListener("click", () => startSlotEdit(slot));
        if (highlightKey && highlightKey === meta.saveKey) {
          slot.classList.add("ticket-slot-just-saved");
        }
        if (
          slot.closest<HTMLElement>("[data-custom]")?.dataset.custom === "true"
        ) {
          slot.after(
            makeBtn(
              "ticket-slot-reset-btn",
              t("ticketRestoreDefault"),
              () => runAction(() => saveSlot(meta, undefined)),
              { iconSvg: ICONS.reset }
            )
          );
        }
      });
  }

  function enhanceBlocks(): void {
    ticketRichView
      ?.querySelectorAll<HTMLElement>("[data-ticket-block]")
      .forEach((block) => {
        const kind = block.dataset.ticketBlock;
        block.classList.add("ticket-curation-block");
        const actions = el("div", "ticket-block-actions");

        if (kind === "step") {
          actions.appendChild(
            makeBtn(
              "ticket-block-btn",
              t("ticketEditStep"),
              () => {
                const slot = block.querySelector<HTMLElement>(
                  '[data-ticket-slot="step-desc"]'
                );
                if (slot) startSlotEdit(slot);
              },
              { iconSvg: ICONS.edit }
            )
          );
          actions.appendChild(el("span", "ticket-block-divider"));
          actions.appendChild(
            makeBtn(
              "ticket-block-btn danger",
              t("ticketDeleteStep"),
              () => {
                const ids = (block.dataset.stepIds ?? "")
                  .split(",")
                  .filter(Boolean);
                runAction(() => curation!.excludeInteractions(ids));
              },
              { iconSvg: ICONS.trash }
            )
          );
        } else if (kind === "network" || kind === "console") {
          actions.appendChild(
            makeBtn(
              "ticket-block-btn danger",
              t("ticketRemoveItem"),
              () =>
                runAction(() =>
                  curation!.excludeDiagnostic(kind, block.dataset.entryId ?? "")
                ),
              { iconSvg: ICONS.trash }
            )
          );
        }
        block.appendChild(actions);
      });
  }

  function enhanceEmptySteps(snapshot: EvidencePackageSnapshot): void {
    const empty = ticketRichView?.querySelector<HTMLElement>(
      '[data-ticket-empty="steps"]'
    );
    if (!empty || !curation) return;
    if ((snapshot.excluded?.interaction ?? 0) <= 0 && !curation.canUndo())
      return;
    empty.textContent = `${t("ticketAllStepsHidden")} `;
    if (curation.canUndo()) {
      empty.appendChild(
        makeBtn(
          "ticket-inline-link",
          t("ticketUndo"),
          () => runAction(() => curation.undo()),
          { label: t("ticketUndo") }
        )
      );
    }
    if ((snapshot.excluded?.interaction ?? 0) > 0) {
      empty.appendChild(
        makeBtn(
          "ticket-inline-link",
          t("ticketRestoreAllSteps"),
          () => runAction(() => curation.restoreSteps()),
          { label: t("ticketRestoreAllSteps") }
        )
      );
    }
  }

  function enhanceAddExpected(): void {
    const actualSlot = ticketRichView?.querySelector<HTMLElement>(
      '[data-ticket-slot="narrative-actual"]'
    );
    if (
      !actualSlot ||
      ticketRichView?.querySelector('[data-ticket-slot="narrative-expected"]')
    )
      return;
    const host = actualSlot.closest<HTMLElement>("p");
    if (!host) return;
    const row = el("div", "ticket-add-expected-row");
    const addBtn = makeBtn(
      "ticket-add-expected-btn",
      t("ticketAddExpected"),
      () =>
        mountEditor(addBtn, {
          multiline: true,
          initial: "",
          placeholder: t("ticketAddExpected"),
          saveKey: "narrative-expected",
          onSave: (value) =>
            curation!.setTicketNarrative(
              { expected: value },
              { expected: host.dataset.baseExpected ?? "" }
            ),
        }),
      { label: t("ticketAddExpected") }
    );
    row.appendChild(addBtn);
    if (host.dataset.expectedCleared === "true") {
      row.appendChild(
        makeBtn(
          "ticket-slot-reset-btn",
          t("ticketRestoreExpected"),
          () =>
            runAction(() =>
              curation!.setTicketNarrative({ expected: undefined })
            ),
          { iconSvg: ICONS.reset, label: t("ticketRestoreExpected") }
        )
      );
    }
    host.after(row);
  }

  function renderFooter(): void {
    if (!ticketSummary || !ticketRichView) return;
    const stepCount = ticketRichView.querySelectorAll(
      '[data-ticket-block="step"]'
    ).length;
    const imageCount = ticketRichView.querySelectorAll(
      "img[data-interaction-id]"
    ).length;
    ticketSummary.textContent = t("ticketStepsSummary", [
      String(stepCount),
      String(imageCount),
    ]);
    if (!curation) return;

    const mac = isMacPlatform();
    const controls: Array<[boolean, string, string, () => Promise<unknown>]> = [
      [
        curation.canUndo(),
        ICONS.undo,
        `${t("ticketUndo")} (${mac ? "⌘Z" : "Ctrl+Z"})`,
        () => curation.undo(),
      ],
      [
        curation.canRedo(),
        ICONS.redo,
        `${t("ticketRedo")} (${mac ? "⇧⌘Z" : "Ctrl+Y"})`,
        () => curation.redo(),
      ],
      [
        curation.hasAnyCuration(),
        ICONS.reset,
        t("ticketResetDraft"),
        () => curation.resetAll(),
      ],
    ];
    const activeControls = controls.filter(([show]) => show);
    if (activeControls.length === 0) return;

    ticketSummary.appendChild(el("span", "ticket-footer-divider"));
    const group = el("span", "ticket-curation-controls");
    for (const [, iconSvg, title, action] of activeControls) {
      group.appendChild(
        makeBtn("ticket-curation-btn", title, () => runAction(action), {
          iconSvg,
        })
      );
    }
    ticketSummary.appendChild(group);
  }

  function renderTicketContent(preserveScroll: boolean): boolean {
    const snapshot = deps.getPackageSnapshot();
    if (!snapshot) {
      deps.notify(t("waitForEvidenceLoad"));
      return false;
    }
    flushActiveEditor = null;
    const { bodyEl } = getModalParts();
    const scrollTop = preserveScroll && bodyEl ? bodyEl.scrollTop : 0;

    const bundle = buildTicketBundle(snapshot, deps.getArtifactFilename());
    currentTicketBundle = bundle;

    if (ticketPlainView) ticketPlainView.textContent = bundle.markdown;
    if (ticketRichView) {
      ticketRichView.innerHTML = bundle.html;
      enhanceImages();
      if (curation) {
        enhanceSlots();
        enhanceBlocks();
        enhanceEmptySteps(snapshot);
        enhanceAddExpected();
      }
    }
    renderFooter();
    if (bodyEl) bodyEl.scrollTop = scrollTop;
    return true;
  }

  function openTicketPreview(): void {
    pendingHighlightKey = null;
    if (!renderTicketContent(false)) return;
    clearTicketHeightTransition();
    ticketTabRich?.classList.add("active");
    ticketTabPlain?.classList.remove("active");
    for (const [view, hidden] of [
      [ticketRichView, false],
      [ticketPlainView, true],
    ] as const) {
      if (view) {
        view.hidden = hidden;
        view.classList.remove("ticket-view-fade-in");
      }
    }
    ticketModal!.hidden = false;
    const aiDrawer = $id("ai-drawer");
    if (aiDrawer) aiDrawer.hidden = true;
  }

  on(previewTicketBtn, "click", openTicketPreview);

  function switchTicketTab(mode: "rich" | "plain"): void {
    if (
      !ticketTabRich ||
      !ticketTabPlain ||
      !ticketRichView ||
      !ticketPlainView
    )
      return;
    const isRich = mode === "rich";
    if (isRich === ticketTabRich.classList.contains("active")) return;
    if (!isRich) void flushAndSyncBundle();

    const { contentEl, bodyEl } = getModalParts();
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    const applyTabVisibility = () => {
      ticketTabRich.classList.toggle("active", isRich);
      ticketTabPlain.classList.toggle("active", !isRich);
      ticketRichView.hidden = !isRich;
      ticketPlainView.hidden = isRich;
    };

    if (!contentEl || !bodyEl || prefersReducedMotion) {
      applyTabVisibility();
      return;
    }

    if (activeHeightTransitionTimeout !== undefined) {
      window.clearTimeout(activeHeightTransitionTimeout);
      activeHeightTransitionTimeout = undefined;
    }

    const startHeight = contentEl.getBoundingClientRect().height;
    contentEl.style.transition = "";
    contentEl.style.height = "";
    applyTabVisibility();

    const activeView = isRich ? ticketRichView : ticketPlainView;
    activeView.classList.remove("ticket-view-fade-in");
    void activeView.offsetWidth;
    activeView.classList.add("ticket-view-fade-in");

    const targetHeight = Math.min(
      contentEl.getBoundingClientRect().height,
      window.innerHeight * 0.85
    );
    if (Math.abs(startHeight - targetHeight) < 2) {
      contentEl.style.height = "";
      return;
    }

    contentEl.style.height = `${startHeight}px`;
    bodyEl.style.overflowY = "hidden";
    void contentEl.offsetHeight;
    contentEl.style.transition = "height 260ms cubic-bezier(0.16, 1, 0.3, 1)";
    contentEl.style.height = `${targetHeight}px`;

    const onTransitionEnd = () => {
      clearTicketHeightTransition();
      contentEl.removeEventListener("transitionend", handleTransitionEnd);
    };
    const handleTransitionEnd = (e: TransitionEvent) => {
      if (e.target === contentEl && e.propertyName === "height")
        onTransitionEnd();
    };
    contentEl.addEventListener("transitionend", handleTransitionEnd);
    activeHeightTransitionTimeout = window.setTimeout(onTransitionEnd, 280);
  }

  on(ticketTabRich, "click", () => switchTicketTab("rich"));
  on(ticketTabPlain, "click", () => switchTicketTab("plain"));

  function closeTicketModal(): void {
    flushActiveEditor = null;
    pendingHighlightKey = null;
    clearTicketHeightTransition();
    ticketModal!.hidden = true;
  }

  on(ticketClose, "click", closeTicketModal);
  on(ticketCloseBtn, "click", closeTicketModal);
  on(ticketModal, "click", (e) => {
    if (e.target === ticketModal) closeTicketModal();
  });

  on(root, "keydown", (rawEvent: Event) => {
    if (ticketModal.hidden) return;
    const imageModal = $id("image-modal");
    if (imageModal && !imageModal.hidden) return;

    const event = rawEvent as KeyboardEvent;
    const target = event.target as HTMLElement | null;
    const isTyping = Boolean(
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    );
    if (event.key === "Escape") {
      if (!isTyping) closeTicketModal();
      return;
    }
    if (
      !curation ||
      isTyping ||
      !(event.metaKey || event.ctrlKey) ||
      event.altKey
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      runAction(() => curation.undo());
    } else if ((key === "z" && event.shiftKey) || key === "y") {
      event.preventDefault();
      runAction(() => curation.redo());
    }
  });

  const runExclusive = (fn: () => Promise<void>) => async () => {
    if (isBusyExporting) return;
    isBusyExporting = true;
    try {
      await fn();
    } finally {
      isBusyExporting = false;
    }
  };

  on(
    ticketModalCopyBtn,
    "click",
    runExclusive(async () => {
      try {
        await flushAndSyncBundle();
        if (!currentTicketBundle) return;
        await copyRichTextToClipboard(
          {
            html: currentTicketBundle.html,
            text: currentTicketBundle.markdown,
          },
          root
        );
        deps.notify(t("ticketTemplateCopied"));
      } catch (error) {
        deps.notify(t("copyFailed", String(error)));
      }
    })
  );

  on(
    ticketModalCreateBtn,
    "click",
    runExclusive(async () => {
      await flushAndSyncBundle();
      if (currentTicketBundle) {
        await copyRichTextToClipboard(
          {
            html: currentTicketBundle.html,
            text: currentTicketBundle.markdown,
          },
          root
        ).catch(() => undefined);
      }
      closeTicketModal();
      deps.exportTicketZip();
    })
  );

  return () => {
    clearTicketHeightTransition();
    for (const fn of cleanups) fn();
  };
}
