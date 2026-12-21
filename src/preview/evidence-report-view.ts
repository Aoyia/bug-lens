import { h, render } from "preact";
import {
  getSessionTitle,
  type ConsoleEntry,
  type FrameworkStateEvidence,
  type InteractionRecord,
  type NetworkEntry,
  type RecordingSession,
} from "../shared/protocol";
import { ImageViewer } from "./image-viewer";
import { PreviewPageShell, type PreviewTab } from "./page-shell";
import type { IssueScenePreview } from "./issue-scene-view";
import { t } from "../shared/i18n.ts";
import { ConsoleTab } from "./ConsoleTab";
import { NetworkTab } from "./NetworkTab";
import { InteractionsTab } from "./InteractionsTab";
import { IssueSceneTab } from "./IssueSceneTab";
import { FrameworkStateTab } from "./FrameworkStateTab";
import { StreamTab } from "./StreamTab";
import { formatElapsedEpochTime } from "../domain/evidence-clock";
import { exportVideoClip } from "./video-clip-exporter";
import { formatEnvironmentSummary } from "../domain/environment-capture";
import {
  epochMsToVideoSec,
  getEffectiveVideoDurationMs,
  getSessionWallSpanMs,
} from "../domain/tab-video-coverage";
import {
  SessionTimelinePlayer,
  type SeekVideoContext,
} from "./session-timeline-player";

// 引入网络详情逻辑类型支持
declare global {
  interface Window {
    __BUG_LENS_NETWORK_DETAILS__?: Record<string, any>;
  }
}

type EvidenceCollection<T> = { all: T[]; included: T[] };

export type EvidenceReportSnapshot = {
  session: RecordingSession;
  interactions: EvidenceCollection<InteractionRecord>;
  consoleEntries: EvidenceCollection<ConsoleEntry>;
  networkEntries: EvidenceCollection<NetworkEntry>;
  issueScenes?: EvidenceCollection<IssueScenePreview>;
  frameworkStates?: FrameworkStateEvidence[];
  customStepDescriptions?: Record<string, string>;
  hasMedia: boolean;
};

type ReadOnlyReportAdapter = {
  mode: "read-only";
  getSnapshot(): EvidenceReportSnapshot | undefined;
};

type EditableReportAdapter = {
  mode: "editable";
  getSnapshot(): EvidenceReportSnapshot | undefined;
  renameSession?(title: string): Promise<void>;
  excludeInteraction(interactionId: string): Promise<void>;
  excludeInteractions?(interactionIds: string[]): Promise<void>;
  excludeDiagnostic(kind: "console" | "network", id: string): Promise<void>;
  excludeIssueScene?(issueSceneId: string): Promise<void>;
  restore(
    kind: "interaction" | "console" | "network" | "issueScene"
  ): Promise<void>;
};

export type EvidenceReportAdapter =
  ReadOnlyReportAdapter | EditableReportAdapter;

const ALL_PREVIEW_TABS: PreviewTab[] = [
  "issues",
  "steps",
  "console",
  "network",
  "framework",
  "stream",
];

export class EvidenceReportView {
  private readonly shell: PreviewPageShell;
  private readonly imageViewer: ImageViewer;
  private readonly player: SessionTimelinePlayer;
  private activeInteractionId: string | undefined;
  private readonly cardByInteractionId = new Map<string, HTMLElement>();
  private activeCardEl: HTMLElement | null = null;
  private locatingCardEl: HTMLElement | null = null;
  private locateHighlightTimer: number | undefined;
  private hasInitializedDefaultTab = false;
  private readonly dirtyTabs = new Set<PreviewTab>();

  // Preact 挂载容器
  private readonly consoleContainer: HTMLElement;
  private readonly networkContainer: HTMLElement;
  private readonly interactionsContainer: HTMLElement;
  private readonly issueScenesContainer: HTMLElement;
  private readonly frameworkStatesContainer: HTMLElement | null;
  private readonly streamContainer: HTMLElement | null;

  constructor(
    private readonly root: Document,
    private readonly adapter: EvidenceReportAdapter
  ) {
    this.shell = new PreviewPageShell(root, () => {
      this.flushActiveTabIfDirty();
      this.updateRestoreButtons();
    });
    this.imageViewer = new ImageViewer(
      root,
      (message) => this.shell.notify(message),
      {
        onLocateStep: (interactionId) =>
          this.locateInteractionStep(interactionId),
      }
    );
    this.player = new SessionTimelinePlayer(
      root,
      () => this.adapter.getSnapshot(),
      {
        onOpenImage: (interactionId: string) => {
          const snapshot = this.adapter.getSnapshot();
          if (!snapshot) return;
          this.imageViewer.open(snapshot.interactions.included, interactionId);
        },
        onActiveInteractionChange: (interactionId) => {
          this.activeInteractionId = interactionId;
          this.syncActiveInteractionHighlight(interactionId);
        },
      }
    );

    // 定位挂载目标
    this.consoleContainer =
      root.querySelector<HTMLElement>("#tab-pane-console")!;
    this.networkContainer =
      root.querySelector<HTMLElement>("#tab-pane-network")!;
    this.interactionsContainer =
      root.querySelector<HTMLElement>("#interactions")!;
    this.issueScenesContainer =
      root.querySelector<HTMLElement>("#issue-scenes")!;
    this.frameworkStatesContainer = root.querySelector<HTMLElement>(
      "#tab-pane-framework"
    );
    this.streamContainer = root.querySelector<HTMLElement>("#tab-pane-stream");

    // 恢复按钮绑定（仅 editable 模式）
    if (adapter.mode === "editable") {
      root
        .querySelector<HTMLButtonElement>("#restore")
        ?.addEventListener("click", () => void this.restoreKind("interaction"));
      root
        .querySelector<HTMLButtonElement>("#restore-issues")
        ?.addEventListener("click", () => void this.restoreKind("issueScene"));
      root
        .querySelector<HTMLButtonElement>("#restore-console")
        ?.addEventListener("click", () => void this.restoreKind("console"));
      root
        .querySelector<HTMLButtonElement>("#restore-network")
        ?.addEventListener("click", () => void this.restoreKind("network"));

      this.bindTitleEdit();
    }
  }

  private bindTitleEdit(): void {
    const adapter = this.adapter;
    if (adapter.mode !== "editable" || !adapter.renameSession) return;
    const titleEl = this.root.querySelector<HTMLElement>("#title");
    if (!titleEl || titleEl.dataset.editableBound) return;
    titleEl.dataset.editableBound = "true";
    titleEl.classList.add("editable-title");
    titleEl.setAttribute("tabindex", "0");
    titleEl.setAttribute("role", "button");
    titleEl.setAttribute("title", t("clickToRename"));

    const startEdit = () => {
      const snapshot = adapter.getSnapshot();
      if (!snapshot) return;
      const currentTitle =
        snapshot.session.customTitle ??
        snapshot.session.target.initialTitle ??
        "";
      const input = this.root.createElement("input");
      input.type = "text";
      input.className = "zen-title-input";
      input.value = currentTitle;
      input.placeholder =
        snapshot.session.target.initialTitle || t("recordingPreviewFallback");
      input.setAttribute("aria-label", t("renameSession"));

      let isCommitted = false;
      const commit = async () => {
        if (isCommitted) return;
        isCommitted = true;
        const newTitle = input.value.trim();
        input.replaceWith(titleEl);
        if (newTitle !== currentTitle) {
          await adapter.renameSession?.(newTitle);
          this.render();
        }
      };

      const cancel = () => {
        if (isCommitted) return;
        isCommitted = true;
        input.replaceWith(titleEl);
      };

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      });
      input.addEventListener("blur", () => void commit(), { once: true });

      titleEl.replaceWith(input);
      input.focus();
      input.select();
    };

    titleEl.addEventListener("click", startEdit);
    titleEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        startEdit();
      }
    });
  }

  notify(message: string): void {
    this.shell.notify(message);
  }

  openImageViewer(
    interactionId: string,
    fallback?: { title: string; dataUrl: string; downloadName?: string }
  ): void {
    const snapshot = this.adapter.getSnapshot();
    const interactions = snapshot?.interactions.included ?? [];
    this.imageViewer.open(interactions, interactionId, fallback);
  }

  bindPlayer(): void {
    this.player.bind();
  }

  refreshPlayer(): void {
    this.player.refresh();
  }

  private rebuildInteractionCardIndex(): void {
    this.cardByInteractionId.clear();
    this.activeCardEl = null;
    const cards =
      this.interactionsContainer.querySelectorAll<HTMLElement>(".grouped-card");
    cards.forEach((card) => {
      if (card.classList.contains("active")) this.activeCardEl = card;
      const raw = card.dataset.interactionIds;
      if (!raw) return;
      for (const id of raw.split(",")) {
        if (id) this.cardByInteractionId.set(id, card);
      }
    });
  }

  private syncActiveInteractionHighlight(
    interactionId: string | undefined
  ): void {
    if (this.cardByInteractionId.size === 0) {
      this.rebuildInteractionCardIndex();
    }
    const nextCard = interactionId
      ? (this.cardByInteractionId.get(interactionId) ?? null)
      : null;
    if (nextCard === this.activeCardEl) return;
    this.activeCardEl?.classList.remove("active");
    nextCard?.classList.add("active");
    this.activeCardEl = nextCard;
  }

  private locateInteractionStep(interactionId: string): void {
    // 若从工单预览弹窗内打开图片，关闭上层弹窗以露出步骤列表
    const ticketModal = this.root.querySelector<HTMLElement>("#ticket-modal");
    if (ticketModal && !ticketModal.hidden) {
      const ticketClose = this.root.querySelector<HTMLButtonElement>(
        "#ticket-modal-close"
      );
      if (ticketClose) ticketClose.click();
      else ticketModal.hidden = true;
    }

    this.activeInteractionId = interactionId;
    if (this.shell.activeTab !== "steps") {
      this.shell.selectTab("steps");
    }
    this.flushActiveTabIfDirty();
    if (this.cardByInteractionId.size === 0) {
      this.rebuildInteractionCardIndex();
    }

    const card = this.cardByInteractionId.get(interactionId);
    if (!card) {
      this.shell.notify(t("stepNotFoundInList"));
      return;
    }

    this.syncActiveInteractionHighlight(interactionId);
    card.scrollIntoView({ behavior: "smooth", block: "center" });

    if (this.locateHighlightTimer !== undefined) {
      window.clearTimeout(this.locateHighlightTimer);
      this.locateHighlightTimer = undefined;
    }
    if (this.locatingCardEl && this.locatingCardEl !== card) {
      this.locatingCardEl.classList.remove("is-locating");
    }
    card.classList.remove("is-locating");
    void card.offsetWidth;
    card.classList.add("is-locating");
    this.locatingCardEl = card;
    this.locateHighlightTimer = window.setTimeout(() => {
      card.classList.remove("is-locating");
      if (this.locatingCardEl === card) this.locatingCardEl = null;
      this.locateHighlightTimer = undefined;
    }, 1400);

    const snapshot = this.adapter.getSnapshot();
    const record = snapshot?.interactions.included.find(
      (item) => item.id === interactionId
    );
    if (snapshot?.hasMedia && record) {
      this.player.seekToEpoch(record.createdAt, {
        interaction: record,
        screenshotRecord: record,
      });
    }

    const stepLabel = card.dataset.step;
    this.shell.notify(
      stepLabel
        ? t("locatedStepToast", stepLabel)
        : t("locatedStepToastFallback")
    );
  }

  render(targetTabs?: PreviewTab[]): void {
    const snapshot = this.adapter.getSnapshot();
    if (!snapshot) return;

    if (!this.hasInitializedDefaultTab) {
      const issueCount = snapshot.issueScenes?.included.length ?? 0;
      const stepCount = snapshot.interactions.included.length;
      const consoleCount = snapshot.consoleEntries.included.length;
      const networkCount = snapshot.networkEntries.included.length;

      let defaultTab: PreviewTab = "issues";
      if (issueCount > 0) {
        defaultTab = "issues";
      } else if (stepCount > 0) {
        defaultTab = "steps";
      } else if (consoleCount > 0) {
        defaultTab = "console";
      } else if (networkCount > 0) {
        defaultTab = "network";
      } else {
        defaultTab = "issues";
      }

      this.shell.selectTab(defaultTab);
      this.hasInitializedDefaultTab = true;
    }

    // 标题与元信息（主时长统一采用会话墙钟跨度，与播放器总时长及事件相对时间 1:1 对齐；有暂停差时附注有效录像时长）
    const titleText = getSessionTitle(
      snapshot.session,
      t("recordingPreviewFallback")
    );
    const wallSpanMs = getSessionWallSpanMs(
      snapshot.session,
      snapshot.interactions.all
    );
    const primaryDurationMs =
      wallSpanMs > 0 ? wallSpanMs : (snapshot.session.timeline.durationMs ?? 0);
    const effectiveVideoMs = snapshot.hasMedia
      ? getEffectiveVideoDurationMs(snapshot.session, snapshot.interactions.all)
      : 0;
    const formatMmSs = (ms: number): string => {
      const totalSec = Math.max(0, Math.round(ms / 1000));
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    };
    const effectiveVideoSuffix =
      snapshot.hasMedia &&
      effectiveVideoMs > 0 &&
      primaryDurationMs - effectiveVideoMs >= 1000
        ? ` · ${t("previewEffectiveVideoDuration", [formatMmSs(effectiveVideoMs)])}`
        : "";
    const metaText = `${snapshot.session.target.initialUrl} · ${
      primaryDurationMs > 0
        ? t("previewDuration", [String(Math.round(primaryDurationMs / 1000))])
        : t("unknownDuration")
    }${effectiveVideoSuffix}`;
    const titleEl = this.root.querySelector<HTMLElement>("#title");
    if (titleEl) {
      titleEl.textContent = titleText;
      if (this.adapter.mode === "editable") {
        titleEl.setAttribute("title", t("clickToRename"));
      } else {
        titleEl.setAttribute("title", titleText);
      }
    }
    const metaEl = this.root.querySelector<HTMLElement>("#meta");
    if (metaEl) {
      metaEl.textContent = metaText;
      metaEl.setAttribute("title", metaText);
    }
    // 运行环境信息（系统/浏览器/分辨率）由录制握手时自动附带
    const environmentEl = this.root.querySelector<HTMLElement>(
      "#environment-summary"
    );
    if (environmentEl) {
      const environmentText = formatEnvironmentSummary(
        snapshot.session.target.environment
      );
      environmentEl.hidden = !environmentText;
      environmentEl.textContent = environmentText;
      if (environmentText) environmentEl.setAttribute("title", environmentText);
    }

    this.renderSummary();
    this.player.refresh();

    const tabsToMark = targetTabs ?? ALL_PREVIEW_TABS;
    for (const tab of tabsToMark) {
      this.dirtyTabs.add(tab);
    }

    this.flushActiveTabIfDirty(snapshot);
  }

  private flushActiveTabIfDirty(snapshot?: EvidenceReportSnapshot): void {
    const activeTab = this.shell.activeTab;
    if (!this.dirtyTabs.has(activeTab)) return;
    const snap = snapshot ?? this.adapter.getSnapshot();
    if (!snap) return;
    this.dirtyTabs.delete(activeTab);
    this.renderSingleTab(activeTab, snap);
  }

  private renderSingleTab(
    tab: PreviewTab,
    snapshot: EvidenceReportSnapshot
  ): void {
    const editable = this.adapter.mode === "editable";
    const seekVideo = (timestampMs: number, context?: SeekVideoContext) => {
      this.player.seekToEpoch(timestampMs, context);
    };

    switch (tab) {
      case "console":
        render(
          h(ConsoleTab, {
            snapshot: {
              session: snapshot.session,
              all: snapshot.consoleEntries.all,
              included: snapshot.consoleEntries.included,
            },
            editable,
            onExclude: editable
              ? async (id: string) => {
                  if (this.adapter.mode !== "editable") return;
                  await this.adapter.excludeDiagnostic("console", id);
                  this.render(["console", "stream"]);
                }
              : undefined,
            onSelectionChanged: () => this.renderSummary(),
            onSeekVideo: seekVideo,
          }),
          this.consoleContainer
        );
        break;

      case "network":
        render(
          h(NetworkTab, {
            snapshot: {
              session: snapshot.session,
              all: snapshot.networkEntries.all,
              included: snapshot.networkEntries.included,
            },
            editable,
            onExclude: editable
              ? async (id: string) => {
                  if (this.adapter.mode !== "editable") return;
                  await this.adapter.excludeDiagnostic("network", id);
                  this.render(["network", "stream"]);
                }
              : undefined,
            onSelectionChanged: () => this.renderSummary(),
            onSeekVideo: seekVideo,
            onNotify: (message: string) => this.shell.notify(message),
          }),
          this.networkContainer
        );
        break;

      case "steps":
        render(
          h(InteractionsTab, {
            snapshot: {
              all: snapshot.interactions.all,
              included: snapshot.interactions.included,
              hasMedia: snapshot.hasMedia,
              startedAtEpochMs: snapshot.session.timeline.startedAtEpochMs,
              customStepDescriptions: snapshot.customStepDescriptions,
            },
            activeInteractionId: this.activeInteractionId,
            editable,
            onExclude: editable
              ? (id: string) => {
                  if (this.adapter.mode !== "editable") return;
                  void this.adapter
                    .excludeInteraction(id)
                    .then(() => this.render(["steps", "stream"]));
                }
              : undefined,
            onExcludeMany: editable
              ? (ids: string[]) => {
                  if (this.adapter.mode !== "editable") return;
                  const run = this.adapter.excludeInteractions
                    ? this.adapter.excludeInteractions(ids)
                    : Promise.all(
                        ids.map((id) =>
                          (
                            this.adapter as EditableReportAdapter
                          ).excludeInteraction(id)
                        )
                      ).then(() => undefined);
                  void run.then(() => this.render(["steps", "stream"]));
                }
              : undefined,
            onOpenImage: (interactionId: string) => {
              const interactions = snapshot.interactions.included;
              this.imageViewer.open(interactions, interactionId);
            },
            onSeekVideo: seekVideo,
            onNotify: (message: string) => this.shell.notify(message),
          }),
          this.interactionsContainer
        );
        this.rebuildInteractionCardIndex();
        break;

      case "issues": {
        const issueScenes = snapshot.issueScenes ?? { all: [], included: [] };
        render(
          h(IssueSceneTab, {
            collection: issueScenes,
            startedAtEpochMs: snapshot.session.timeline.startedAtEpochMs,
            editable,
            onExclude: editable
              ? async (id: string) => {
                  if (this.adapter.mode !== "editable") return;
                  await this.adapter.excludeIssueScene?.(id);
                  this.render(["issues"]);
                }
              : undefined,
            onSeekVideo: seekVideo,
            onOpenImage: (sceneId, mode) => {
              this.imageViewer.openScenes(issueScenes.included, sceneId, mode);
            },
            onNotify: (message: string) => this.shell.notify(message),
          }),
          this.issueScenesContainer
        );
        break;
      }

      case "framework":
        if (this.frameworkStatesContainer) {
          render(
            h(FrameworkStateTab, {
              states: snapshot.frameworkStates ?? [],
              startedAtEpochMs: snapshot.session.timeline.startedAtEpochMs,
            }),
            this.frameworkStatesContainer
          );
        }
        break;

      case "stream":
        if (this.streamContainer) {
          render(
            h(StreamTab, {
              snapshot: {
                session: snapshot.session,
                interactions: snapshot.interactions.included,
                consoleEntries: snapshot.consoleEntries.included,
                networkEntries: snapshot.networkEntries.included,
              },
              onSeekVideo: seekVideo,
              onExportClip: (timestamp: number) => {
                seekVideo(timestamp);
                const originEpochMs =
                  snapshot.session.timeline.startedAtEpochMs ??
                  snapshot.session.timeline.createdAtEpochMs;
                const timeStr =
                  originEpochMs != null
                    ? formatElapsedEpochTime(timestamp, originEpochMs)
                    : "00-00";

                const video =
                  this.root.querySelector<HTMLVideoElement>("#video");
                if (!video || video.hidden || !video.src) {
                  this.shell.notify(t("clipExportNoVideo"));
                  return;
                }

                const relSec = epochMsToVideoSec(snapshot.session, timestamp);
                const startSec = Math.max(0, relSec - 2.5);
                const endSec = Math.min(video.duration || 0, relSec + 2.5);
                const safeName = `clip-${(timeStr || "00-00").replace(/:/g, "-")}.mp4`;

                void exportVideoClip(video, startSec, endSec, safeName, (msg) =>
                  this.shell.notify(msg)
                );
              },
            }),
            this.streamContainer
          );
        }
        break;
    }
  }

  // ---------- 摘要与恢复 ----------

  private renderSummary(): void {
    const snapshot = this.adapter.getSnapshot();
    if (!snapshot) return;
    const included = snapshot.interactions.included;
    const metrics = [
      { key: "steps", value: included.length, label: t("metricSteps") },
      ...(this.adapter.mode === "editable"
        ? [
            {
              key: "deleted",
              value: this.excludedCount(),
              label: t("metricDeleted"),
            },
          ]
        : []),
      {
        key: "screenshots",
        value: included.filter((item) => item.screenshot.status === "captured")
          .length,
        label: t("metricScreenshots"),
      },
      {
        key: "console",
        value: snapshot.consoleEntries.included.length,
        label: t("console"),
      },
      {
        key: "network",
        value: snapshot.networkEntries.included.length,
        label: t("network"),
      },
      {
        key: "issues",
        value: snapshot.issueScenes?.included.length ?? 0,
        label: t("issueScenes"),
      },
    ];
    this.root.querySelector<HTMLElement>("#metrics")!.innerHTML = metrics
      .map(
        (item) =>
          `<div class="metric metric-${item.key}"><strong>${item.value}</strong><span>${item.label}</span></div>`
      )
      .join("");
    this.updateRestoreButtons();
  }

  private excludedCount(
    kind?: "interaction" | "console" | "network" | "issueScene"
  ): number {
    const snapshot = this.adapter.getSnapshot();
    if (!snapshot) return 0;
    const counts = {
      interaction:
        snapshot.interactions.all.length -
        snapshot.interactions.included.length,
      console:
        snapshot.consoleEntries.all.length -
        snapshot.consoleEntries.included.length,
      network:
        snapshot.networkEntries.all.length -
        snapshot.networkEntries.included.length,
      issueScene:
        (snapshot.issueScenes?.all.length ?? 0) -
        (snapshot.issueScenes?.included.length ?? 0),
    };
    return kind
      ? counts[kind]
      : counts.interaction +
          counts.console +
          counts.network +
          counts.issueScene;
  }

  private updateRestoreButtons(): void {
    if (this.adapter.mode !== "editable") return;
    const buttons = [
      {
        selector: "#restore",
        kind: "interaction" as const,
        tab: "steps",
        label: t("restoreLabelSteps"),
      },
      {
        selector: "#restore-console",
        kind: "console" as const,
        tab: "console",
        label: t("restoreLabelLogs"),
      },
      {
        selector: "#restore-network",
        kind: "network" as const,
        tab: "network",
        label: t("restoreLabelRequests"),
      },
      {
        selector: "#restore-issues",
        kind: "issueScene" as const,
        tab: "issues",
        label: t("issueScenes"),
      },
    ];
    for (const item of buttons) {
      const button = this.root.querySelector<HTMLButtonElement>(item.selector);
      if (!button) continue;
      const count = this.excludedCount(item.kind);
      button.hidden = count === 0 || this.shell.activeTab !== item.tab;
      button.textContent = t("restoreWithCount", [item.label, String(count)]);
    }
  }

  private async restoreKind(
    kind: "interaction" | "console" | "network" | "issueScene"
  ): Promise<void> {
    if (this.adapter.mode !== "editable") return;
    await this.adapter.restore(kind);
    const affectedTabs: Record<
      "interaction" | "console" | "network" | "issueScene",
      PreviewTab[]
    > = {
      interaction: ["steps", "stream"],
      console: ["console", "stream"],
      network: ["network", "stream"],
      issueScene: ["issues"],
    };
    this.render(affectedTabs[kind]);
  }
}
