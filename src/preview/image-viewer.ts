import type { InteractionRecord } from "../shared/protocol";
import type { IssueScenePreview } from "./issue-scene-view";
import { groupInteractions } from "../domain/interaction-grouping.ts";
import { getLocale, t } from "../shared/i18n.ts";
import { formatTime } from "../shared/intl-formatter.ts";

type ViewerImageItem = {
  id: string;
  kind: "interaction" | "scene" | "fallback";
  interactionId?: string;
  title: string;
  downloadName: string;
  dataUrl: string;
};

export type ImageViewerCallbacks = {
  onLocateStep?: (interactionId: string) => void;
};

function dataUrlToBlob(dataUrl: string): Blob {
  const [metadata, encoded = ""] = dataUrl.split(",", 2);
  const mimeType = metadata.match(/^data:([^;,]+)/)?.[1] || "image/png";
  if (metadata.includes(";base64")) {
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new Blob([bytes], { type: mimeType });
  }
  return new Blob([decodeURIComponent(encoded)], { type: mimeType });
}

export class ImageViewer {
  private readonly root: Document;
  private readonly notify: (message: string) => void;
  private readonly callbacks: ImageViewerCallbacks;
  private items: ViewerImageItem[] = [];
  private currentIndex = 0;
  private scale = 1;
  private translateX = 0;
  private translateY = 0;
  private rotation = 0;
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;

  constructor(
    root: Document,
    notify: (message: string) => void,
    callbacks: ImageViewerCallbacks = {}
  ) {
    this.root = root;
    this.notify = notify;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  open(
    interactions: InteractionRecord[],
    interactionId: string,
    fallback?: { title: string; dataUrl: string; downloadName?: string }
  ): void {
    const grouped = groupInteractions(interactions, t);
    const stepNumberById = new Map<string, number>();
    grouped.forEach((card, cardIndex) => {
      for (const child of card.children) {
        stepNumberById.set(child.id, cardIndex + 1);
      }
    });

    const items: ViewerImageItem[] = interactions.flatMap((interaction, i) => {
      const dataUrl = interaction.screenshot.dataUrl;
      const stepNumber = stepNumberById.get(interaction.id) ?? i + 1;
      return dataUrl
        ? [
            {
              id: interaction.id,
              kind: "interaction" as const,
              interactionId: interaction.id,
              title: t("stepScreenshotTitle", [
                String(stepNumber),
                interaction.element.text || interaction.element.tagName,
              ]),
              downloadName: `step-${i + 1}-screenshot.png`,
              dataUrl,
            },
          ]
        : [];
    });
    if (fallback?.dataUrl && !items.some((item) => item.id === interactionId)) {
      items.push({
        id: interactionId || "fallback-screenshot",
        kind: "fallback",
        title: fallback.title,
        downloadName: fallback.downloadName || "step-screenshot.png",
        dataUrl: fallback.dataUrl,
      });
    }
    this.openItems(items, interactionId);
  }

  openScenes(
    scenes: IssueScenePreview[],
    sceneId: string,
    mode: "original" | "annotated" = "annotated"
  ): void {
    const items: ViewerImageItem[] = [];
    let selectedId: string | undefined;
    for (const [sceneIndex, item] of scenes.entries()) {
      const scene = item.scene;
      let sceneFirstId: string | undefined;
      for (const [m, url] of [
        ["annotated", item.annotatedSource],
        ["original", item.originalSource],
      ] as const) {
        if (!url) continue;
        const id = `${scene.id}:${m}`;
        items.push({
          id,
          kind: "scene",
          title: t("issueSceneTitle", [
            String(sceneIndex + 1),
            formatTime(scene.observedAtEpochMs, undefined, getLocale()),
            m === "annotated"
              ? t("imageModeAnnotated")
              : t("imageModeOriginal"),
          ]),
          downloadName: `issue-scene-${sceneIndex + 1}-${m}.png`,
          dataUrl: url,
        });
        if (!sceneFirstId) sceneFirstId = id;
        if (scene.id === sceneId && m === mode) selectedId = id;
      }
      if (scene.id === sceneId && !selectedId && sceneFirstId) {
        selectedId = sceneFirstId;
      }
    }
    this.openItems(items, selectedId);
  }

  private openItems(items: ViewerImageItem[], selectedId?: string): void {
    this.items = items;
    const selectedIndex = selectedId
      ? this.items.findIndex((item) => item.id === selectedId)
      : -1;
    this.currentIndex = selectedIndex < 0 ? 0 : selectedIndex;
    if (!this.items.length) return;
    this.updateView();
    this.el("#image-modal").hidden = false;
  }

  private el<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.root.querySelector<T>(selector)!;
  }

  private resetTransform(): void {
    this.scale = 1;
    this.translateX = 0;
    this.translateY = 0;
    this.rotation = 0;
    this.applyTransform();
  }

  private applyTransform(): void {
    this.el("#modal-img-container").style.transform =
      `translate(${this.translateX}px, ${this.translateY}px) scale(${this.scale}) rotate(${this.rotation}deg)`;
    this.el("#modal-zoom-ratio").textContent =
      `${Math.round(this.scale * 100)}%`;
  }

  private zoom(factor: number): void {
    this.scale = Number(
      Math.min(Math.max(0.25, this.scale * factor), 5).toFixed(2)
    );
    this.applyTransform();
  }

  private rotate(): void {
    this.rotation = (this.rotation + 90) % 360;
    this.applyTransform();
  }

  private step(delta: number): void {
    const next = this.currentIndex + delta;
    if (next >= 0 && next < this.items.length) {
      this.currentIndex = next;
      this.updateView();
    }
  }

  private updateView(): void {
    const current = this.items[this.currentIndex];
    if (!current) return;
    this.el<HTMLImageElement>("#modal-image").src = current.dataUrl;
    this.el("#modal-step-title").textContent = current.title;
    this.el("#modal-step-counter").textContent =
      `${this.currentIndex + 1} / ${this.items.length}`;
    this.el<HTMLButtonElement>("#modal-prev-btn").disabled =
      this.currentIndex === 0;
    this.el<HTMLButtonElement>("#modal-next-btn").disabled =
      this.currentIndex === this.items.length - 1;
    const copyText = this.root.querySelector<HTMLElement>("#modal-copy-text");
    if (copyText) copyText.textContent = t("copyShort");
    this.el("#modal-copy-btn").classList.remove("copied");
    const locateBtn =
      this.root.querySelector<HTMLButtonElement>("#modal-locate-btn");
    if (locateBtn) {
      const canLocate = this.canLocateItem(current);
      locateBtn.hidden = !canLocate;
      locateBtn.disabled = !canLocate;
    }
    this.resetTransform();
  }

  private canLocateItem(item: ViewerImageItem | undefined): boolean {
    return Boolean(
      this.callbacks.onLocateStep &&
      item?.kind === "interaction" &&
      item.interactionId
    );
  }

  private locateCurrent(): void {
    const current = this.items[this.currentIndex];
    if (!this.canLocateItem(current) || !current?.interactionId) return;
    const interactionId = current.interactionId;
    this.close();
    this.callbacks.onLocateStep?.(interactionId);
  }

  private close(): void {
    this.el("#image-modal").hidden = true;
    this.resetTransform();
  }

  private async copyCurrent(): Promise<void> {
    const dataUrl = this.items[this.currentIndex]?.dataUrl;
    if (!dataUrl) return;
    try {
      const blob = dataUrlToBlob(dataUrl);
      await navigator.clipboard.write([
        new ClipboardItem({ [blob.type || "image/png"]: blob }),
      ]);
      const copyText = this.root.querySelector<HTMLElement>("#modal-copy-text");
      if (copyText) copyText.textContent = t("copiedShort");
      this.el("#modal-copy-btn").classList.add("copied");
      this.notify(t("copiedImageToast"));
    } catch (error) {
      this.notify(t("copyFailed", String(error)));
    }
  }

  private downloadCurrent(): void {
    const current = this.items[this.currentIndex];
    if (!current?.dataUrl) return;
    const link = this.root.createElement("a");
    link.href = current.dataUrl;
    link.download = current.downloadName;
    this.root.body.appendChild(link);
    link.click();
    link.remove();
    this.notify(t("imageDownloadStarted"));
  }

  private bindEvents(): void {
    const modal = this.el("#image-modal");
    const stage = this.el("#modal-stage");
    const image = this.el("#modal-image");

    const bindBtn = (selector: string, fn: () => void, stop = true) => {
      this.el(selector).addEventListener("click", (event) => {
        if (stop) event.stopPropagation();
        fn();
      });
    };

    bindBtn("#modal-close-btn", () => this.close(), false);
    bindBtn("#modal-prev-btn", () => this.step(-1));
    bindBtn("#modal-next-btn", () => this.step(1));
    bindBtn("#modal-copy-btn", () => void this.copyCurrent());
    bindBtn("#modal-download-btn", () => this.downloadCurrent());
    this.root
      .querySelector<HTMLButtonElement>("#modal-locate-btn")
      ?.addEventListener("click", (event) => {
        event.stopPropagation();
        this.locateCurrent();
      });
    bindBtn("#modal-zoom-in-btn", () => this.zoom(1.25));
    bindBtn("#modal-zoom-out-btn", () => this.zoom(0.8));
    bindBtn("#modal-rotate-btn", () => this.rotate());
    bindBtn("#modal-reset-btn", () => {
      if (
        this.scale !== 1 ||
        this.translateX ||
        this.translateY ||
        this.rotation
      )
        this.resetTransform();
      else this.zoom(2);
    });

    stage.addEventListener("click", (event) => {
      if (
        event.target === stage ||
        event.target === this.el("#modal-img-container")
      )
        this.close();
    });
    stage.addEventListener("mousedown", (event) => {
      if (
        (event.target as HTMLElement).closest(
          ".arco-preview-nav-btn, .arco-preview-toolbar"
        )
      )
        return;
      this.isDragging = true;
      this.dragStartX = event.clientX - this.translateX;
      this.dragStartY = event.clientY - this.translateY;
      stage.classList.add("is-dragging");
    });
    window.addEventListener("mousemove", (event) => {
      if (!this.isDragging) return;
      this.translateX = event.clientX - this.dragStartX;
      this.translateY = event.clientY - this.dragStartY;
      this.applyTransform();
    });
    window.addEventListener("mouseup", () => {
      if (!this.isDragging) return;
      this.isDragging = false;
      stage.classList.remove("is-dragging");
    });
    stage.addEventListener(
      "wheel",
      (event) => {
        if (modal.hidden) return;
        event.preventDefault();
        this.zoom(event.deltaY < 0 ? 1.15 : 0.85);
      },
      { passive: false }
    );
    image.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      if (this.scale === 1) this.scale = 2;
      else {
        this.scale = 1;
        this.translateX = 0;
        this.translateY = 0;
      }
      this.applyTransform();
    });
    window.addEventListener("keydown", (event) => {
      if (modal.hidden) return;
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        this.close();
      } else if (["ArrowLeft", "a", "A"].includes(event.key)) this.step(-1);
      else if (["ArrowRight", "d", "D"].includes(event.key)) this.step(1);
      else if (["+", "="].includes(event.key)) this.zoom(1.25);
      else if (["-", "_"].includes(event.key)) this.zoom(0.8);
      else if (["r", "R"].includes(event.key)) this.rotate();
      else if (
        ["l", "L"].includes(event.key) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        this.locateCurrent();
      } else if (event.key === "0") this.resetTransform();
    });
  }
}
