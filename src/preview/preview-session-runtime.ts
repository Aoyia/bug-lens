import fixWebmDuration from "fix-webm-duration";
import { getEffectiveVideoDurationMs } from "../domain/tab-video-coverage";
import { migrateSessionForExport } from "../export/export-manifest";
import type {
  ConsoleEntry,
  CustomTicketNarrative,
  EvidenceAsset,
  FrameworkStateEvidence,
  InteractionRecord,
  IssueScene,
  NetworkEntry,
  RecordingSession,
} from "../shared/protocol";
import { t } from "../shared/i18n";
import type { db } from "../storage/db";
import { normalizeExpected } from "../domain/issue-scene";
import { SourceMapCoordinator } from "../sourcemap/index";
import { PreviewController } from "./preview-controller";
import type { EvidencePackageSnapshot } from "./evidence-package";
import type { EvidenceReportSnapshot } from "./evidence-report-view";
import type { IssueScenePreview } from "./issue-scene-view";

export type PreviewStorage = Pick<
  typeof db,
  | "getSession"
  | "saveSession"
  | "getInteractions"
  | "getExportSelection"
  | "saveExportSelection"
  | "getConsole"
  | "getNetwork"
  | "getIssueScenes"
  | "getEvidenceAssets"
  | "getEvidenceAssetsForSession"
  | "getMediaSummary"
  | "getMediaChunks"
  | "getFrameworkStates"
  | "saveNetwork"
>;

export type MediaPreviewResult = { source?: string; error?: string };

const nowMs = () =>
  typeof performance !== "undefined" ? performance.now() : Date.now();
const toObjectUrl = (asset?: EvidenceAsset) =>
  asset
    ? URL.createObjectURL(new Blob([asset.bytes], { type: asset.mimeType }))
    : undefined;

export class PreviewSessionRuntime {
  private sessionId?: string;
  private session?: RecordingSession;
  private interactions: InteractionRecord[] = [];
  private consoleEntries: ConsoleEntry[] = [];
  private networkEntries: NetworkEntry[] = [];
  private issueScenes: IssueScene[] = [];
  private frameworkStates: FrameworkStateEvidence[] = [];
  private issueAssets: EvidenceAsset[] = [];
  private interactionAssets: EvidenceAsset[] = [];
  private issueScenePreviews: IssueScenePreview[] = [];
  private mediaUrl?: string;
  private mediaChunkCount = 0;
  private mediaMimeType = "video/webm";
  private interactionObjectUrls: string[] = [];
  private snapshotVersion = 0;
  private cachedReportSnapshotVersion = -1;
  private cachedReportSnapshot?: EvidenceReportSnapshot;
  private sourceMapPromise?: Promise<boolean>;
  private readonly selection = new PreviewController();
  public lastIdbReadDurationMs = 0;
  public lastSourceMapDurationMs = 0;

  constructor(private readonly storage: PreviewStorage) {}

  get currentSession(): RecordingSession | undefined {
    return this.session;
  }
  get mediaChunks(): number {
    return this.mediaChunkCount;
  }

  async load(
    sessionId: string,
    options?: { forExport?: boolean }
  ): Promise<void> {
    this.sessionId = sessionId;
    const forExport = Boolean(options?.forExport);

    const tIdb0 = nowMs();
    const [
      rawSession,
      allAssetsRaw,
      rawInteractions,
      exportSelection,
      rawConsole,
      networkEntries,
      rawIssueScenes,
      frameworkStates,
      mediaSummary,
    ] = await Promise.all([
      this.storage.getSession(sessionId),
      this.storage.getEvidenceAssetsForSession?.(sessionId) ??
        Promise.resolve([]),
      this.storage.getInteractions(sessionId),
      this.storage.getExportSelection(sessionId),
      this.storage.getConsole(sessionId),
      this.storage.getNetwork(sessionId),
      this.storage.getIssueScenes(sessionId),
      this.storage.getFrameworkStates(sessionId),
      this.storage.getMediaSummary(sessionId),
    ]);
    this.lastIdbReadDurationMs = nowMs() - tIdb0;
    if (!rawSession) return;

    const migrated = migrateSessionForExport(rawSession);
    if (migrated !== rawSession) await this.storage.saveSession(migrated);
    this.session = migrated;

    const allAssets = allAssetsRaw ?? [];
    this.issueAssets = allAssets.filter(
      (a) => a.kind === "issue-original" || a.kind === "issue-annotated"
    );
    this.interactionAssets = allAssets.filter(
      (a) => a.kind === "interaction-screenshot"
    );

    const assetById = new Map<string, EvidenceAsset>();
    const assetByInteractionId = new Map<string, EvidenceAsset>();
    if (!forExport) {
      for (const asset of this.interactionAssets) {
        assetById.set(asset.id, asset);
        if (
          asset.interactionId &&
          !assetByInteractionId.has(asset.interactionId)
        ) {
          assetByInteractionId.set(asset.interactionId, asset);
        }
      }
    }

    const promotedInteractionIds = new Set(
      rawIssueScenes
        .map((scene) => scene.sourceInteractionId)
        .filter((id): id is string => Boolean(id))
    );
    this.interactions = rawInteractions
      .filter(
        (item) =>
          item.status !== "cancelled" && !promotedInteractionIds.has(item.id)
      )
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((item) => {
        const normalized: InteractionRecord =
          item.screenshot?.status === "pending"
            ? {
                ...item,
                screenshot: {
                  ...item.screenshot,
                  status: "unavailable",
                  issue: item.screenshot?.issue ?? t("screenshotUnavailable"),
                },
              }
            : item;
        if (!forExport && normalized.screenshot?.status === "captured") {
          const asset =
            (normalized.screenshot.assetId
              ? assetById.get(normalized.screenshot.assetId)
              : undefined) ?? assetByInteractionId.get(normalized.id);
          const objectUrl = toObjectUrl(asset);
          if (objectUrl) {
            this.interactionObjectUrls.push(objectUrl);
            return {
              ...normalized,
              screenshot: { ...normalized.screenshot, dataUrl: objectUrl },
            };
          }
        }
        return normalized;
      });

    this.selection.loadSelection(exportSelection);
    this.consoleEntries = rawConsole.sort((a, b) => a.createdAt - b.createdAt);
    this.networkEntries = networkEntries;
    this.issueScenes = rawIssueScenes.map((scene) =>
      scene.narrative
        ? {
            ...scene,
            narrative: {
              ...scene.narrative,
              expected: normalizeExpected(scene.narrative.expected),
            },
          }
        : scene
    );
    this.frameworkStates = frameworkStates;

    if (!this.issueAssets.length) {
      this.issueAssets = (
        await Promise.all(
          this.issueScenes.map((scene) =>
            this.storage.getEvidenceAssets(scene.id)
          )
        )
      ).flat();
    }

    this.issueScenePreviews = forExport
      ? []
      : this.issueScenes.map((scene) => {
          const assets = this.issueAssets.filter(
            (a) => a.issueSceneId === scene.id
          );
          return {
            scene,
            originalSource: toObjectUrl(
              assets.find((a) => a.kind === "issue-original")
            ),
            annotatedSource: toObjectUrl(
              assets.find((a) => a.kind === "issue-annotated")
            ),
          };
        });

    await this.finalizePendingNetworkBodies();
    this.mediaChunkCount = mediaSummary.count;
    this.mediaMimeType = mediaSummary.mimeType || "video/webm";
    this.snapshotVersion += 1;

    this.sourceMapPromise = this.enrichSourceMaps(rawIssueScenes);
    if (forExport) await this.sourceMapPromise;
  }

  private async enrichSourceMaps(
    rawIssueScenes: IssueScene[]
  ): Promise<boolean> {
    const tSm0 = nowMs();
    const coordinator = SourceMapCoordinator.getShared();
    try {
      const enriched = await coordinator.enrichEntries(
        this.consoleEntries,
        this.networkEntries,
        { interactions: this.interactions, issueScenes: rawIssueScenes }
      );
      const changed =
        enriched.consoleEntries !== this.consoleEntries ||
        enriched.networkEntries !== this.networkEntries;
      this.consoleEntries = enriched.consoleEntries;
      this.networkEntries = enriched.networkEntries;
      if (changed) this.snapshotVersion += 1;
      return changed;
    } catch {
      return false;
    } finally {
      coordinator.scheduleIdleCleanup();
      this.lastSourceMapDurationMs = nowMs() - tSm0;
    }
  }

  async waitForSourceMaps(): Promise<boolean> {
    return this.sourceMapPromise ? this.sourceMapPromise : false;
  }

  async loadMediaPreview(): Promise<MediaPreviewResult> {
    if (!this.sessionId || this.mediaUrl) return {};
    try {
      const chunks = (await this.storage.getMediaChunks(this.sessionId)).filter(
        (entry) =>
          entry.chunk instanceof ArrayBuffer && entry.chunk.byteLength > 0
      );
      if (!chunks.length) {
        if (!this.mediaChunkCount) return {};
        throw new Error(t("mediaChunksEmptyOrCorrupt"));
      }
      this.mediaChunkCount = chunks.length;
      const mimeType = chunks[0].mimeType || this.mediaMimeType || "video/webm";
      this.mediaMimeType = mimeType;

      const rawBlob = new Blob(
        chunks.map((entry) => entry.chunk),
        { type: mimeType }
      );
      const recordedSpanMs = Math.max(
        0,
        chunks[chunks.length - 1].recordedAt - chunks[0].recordedAt
      );
      const estimatedDurationMs = Math.max(
        recordedSpanMs + 1000,
        chunks.length * 500
      );
      const activeVideoSpanMs = getEffectiveVideoDurationMs(
        this.session,
        this.interactions
      );
      const effectiveDurationMs =
        activeVideoSpanMs > 0
          ? Math.min(activeVideoSpanMs, estimatedDurationMs)
          : estimatedDurationMs;

      let finalBlob = rawBlob;
      if (mimeType.includes("webm") && effectiveDurationMs > 0) {
        try {
          finalBlob = await fixWebmDuration(rawBlob, effectiveDurationMs, {
            logger: false,
          });
        } catch (fixErr) {
          console.warn(
            "[Bug Lens Preview] fixWebmDuration 降级使用 rawBlob:",
            fixErr
          );
        }
      }

      this.mediaUrl = URL.createObjectURL(finalBlob);
      this.snapshotVersion += 1;
      return { source: this.mediaUrl };
    } catch (error) {
      return { error: String(error) };
    }
  }

  getReportSnapshot(): EvidenceReportSnapshot | undefined {
    if (!this.session) return undefined;
    if (
      this.cachedReportSnapshot &&
      this.cachedReportSnapshotVersion === this.snapshotVersion
    ) {
      return this.cachedReportSnapshot;
    }
    const includedInteractions = this.selection
      .includedInteractions(this.interactions)
      .map((item) =>
        this.selection.isScreenshotExcluded(item.id)
          ? {
              ...item,
              screenshot: {
                ...item.screenshot,
                status: "disabled" as const,
                dataUrl: undefined,
              },
            }
          : item
      );
    this.cachedReportSnapshot = {
      session: this.session,
      interactions: { all: this.interactions, included: includedInteractions },
      consoleEntries: {
        all: this.consoleEntries,
        included: this.selection.includedConsoleEntries(this.consoleEntries),
      },
      networkEntries: {
        all: this.networkEntries,
        included: this.selection.includedNetworkEntries(this.networkEntries),
      },
      issueScenes: {
        all: this.issueScenePreviews,
        included: this.selection.includedIssueScenes(this.issueScenePreviews),
      },
      frameworkStates: this.frameworkStates,
      customStepDescriptions:
        this.selection.ticketCuration().customStepDescriptions,
      hasMedia: Boolean(this.mediaUrl),
    };
    this.cachedReportSnapshotVersion = this.snapshotVersion;
    return this.cachedReportSnapshot;
  }

  getPackageSnapshot(): EvidencePackageSnapshot | undefined {
    if (!this.session) return undefined;
    const includedInteractions = this.selection.includedInteractions(
      this.interactions
    );
    const includedIssueScenes = this.selection.includedIssueScenes(
      this.issueScenes
    );
    const includedSceneIds = new Set(includedIssueScenes.map((s) => s.id));
    const includedInteractionIds = new Set(
      includedInteractions.map((i) => i.id)
    );
    return {
      session: this.session,
      interactions: includedInteractions,
      consoleEntries: this.selection.includedConsoleEntries(
        this.consoleEntries
      ),
      networkEntries: this.selection.includedNetworkEntries(
        this.networkEntries
      ),
      issueScenes: includedIssueScenes,
      frameworkStates: this.frameworkStates,
      issueAssets: this.issueAssets
        .filter(
          (a) =>
            Boolean(a.issueSceneId) && includedSceneIds.has(a.issueSceneId!)
        )
        .map((a) => ({
          sceneId: a.issueSceneId!,
          kind: a.kind as "issue-original" | "issue-annotated",
          bytes: new Uint8Array(a.bytes),
          mimeType: a.mimeType,
        })),
      interactionAssets: this.interactionAssets
        .filter(
          (a) =>
            Boolean(a.interactionId) &&
            includedInteractionIds.has(a.interactionId!) &&
            !this.selection.isScreenshotExcluded(a.interactionId!)
        )
        .map((a) => ({
          interactionId: a.interactionId!,
          bytes: new Uint8Array(a.bytes),
          mimeType: a.mimeType,
          width: a.width,
          height: a.height,
        })),
      excluded: {
        interaction: this.selection.excludedCount("interaction"),
        console: this.selection.excludedCount("console"),
        network: this.selection.excludedCount("network"),
        issueScene: this.selection.excludedCount("issueScene"),
      },
      ticketCuration: this.selection.ticketCuration(),
      hasMedia: this.mediaChunkCount > 0,
    };
  }

  private async commitSelection(): Promise<void> {
    this.snapshotVersion += 1;
    if (this.sessionId) {
      await this.storage.saveExportSelection(
        this.selection.toSelection(this.sessionId)
      );
    }
  }

  async excludeInteraction(id: string): Promise<void> {
    this.selection.exclude("interaction", id);
    await this.commitSelection();
  }
  async excludeDiagnostic(
    kind: "console" | "network",
    id: string
  ): Promise<void> {
    this.selection.exclude(kind, id);
    await this.commitSelection();
  }
  async excludeIssueScene(id: string): Promise<void> {
    this.selection.exclude("issueScene", id);
    await this.commitSelection();
  }
  async excludeInteractions(ids: string[]): Promise<void> {
    this.selection.excludeMany("interaction", ids);
    await this.commitSelection();
  }
  async excludeStepScreenshot(interactionId: string): Promise<void> {
    await this.excludeStepScreenshots([interactionId]);
  }
  async excludeStepScreenshots(ids: string[]): Promise<void> {
    this.selection.excludeScreenshots(ids);
    await this.commitSelection();
  }
  async setStepDescription(
    interactionId: string,
    desc: string | undefined
  ): Promise<void> {
    this.selection.setStepDescription(interactionId, desc);
    await this.commitSelection();
  }
  async setTicketNarrative(
    patch: CustomTicketNarrative,
    defaults?: { actual?: string; expected?: string }
  ): Promise<void> {
    this.selection.setTicketNarrative(patch, defaults);
    await this.commitSelection();
  }
  async undoSelection(): Promise<boolean> {
    if (!this.selection.undo()) return false;
    await this.commitSelection();
    return true;
  }
  async redoSelection(): Promise<boolean> {
    if (!this.selection.redo()) return false;
    await this.commitSelection();
    return true;
  }
  async resetTicketCuration(): Promise<void> {
    this.selection.resetTicketCuration();
    await this.commitSelection();
  }
  async restore(
    kind: "interaction" | "console" | "network" | "issueScene"
  ): Promise<void> {
    this.selection.restore(kind);
    await this.commitSelection();
  }

  get selectionHistory() {
    return {
      canUndo: this.selection.canUndo,
      canRedo: this.selection.canRedo,
      hasAnyCuration: this.selection.hasAnyCuration(),
    };
  }

  async renameSession(title: string): Promise<void> {
    if (!this.session) return;
    this.session = { ...this.session, customTitle: title.trim() || undefined };
    this.snapshotVersion += 1;
    await this.storage.saveSession(this.session);
  }

  dispose(): void {
    if (this.mediaUrl) URL.revokeObjectURL(this.mediaUrl);
    this.mediaUrl = undefined;
    for (const preview of this.issueScenePreviews) {
      if (preview.originalSource) URL.revokeObjectURL(preview.originalSource);
      if (preview.annotatedSource) URL.revokeObjectURL(preview.annotatedSource);
    }
    this.issueScenePreviews = [];
    for (const url of this.interactionObjectUrls) URL.revokeObjectURL(url);
    this.interactionObjectUrls = [];
    this.cachedReportSnapshot = undefined;
    this.snapshotVersion += 1;
  }

  private async finalizePendingNetworkBodies(): Promise<void> {
    if (
      !this.session ||
      !["PREVIEW_READY", "EXPORTED"].includes(this.session.status)
    )
      return;
    const staleIds = new Set(
      this.networkEntries
        .filter((e) => e.response?.bodyStatus === "pending")
        .map((e) => e.id)
    );
    if (!staleIds.size) return;
    this.networkEntries = this.networkEntries.map((entry) =>
      staleIds.has(entry.id)
        ? {
            ...entry,
            response: {
              ...entry.response,
              bodyStatus: "unavailable" as const,
              error: `RESPONSE_BODY_INCOMPLETE: ${t("responseBodyIncomplete")}`,
            },
          }
        : entry
    );
    await Promise.all(
      this.networkEntries
        .filter((entry) => staleIds.has(entry.id))
        .map((entry) => this.storage.saveNetwork(entry))
    );
  }
}
