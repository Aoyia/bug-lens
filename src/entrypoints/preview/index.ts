import { db } from "../../storage/db";
import {
  buildClipboardAiPrompt,
  buildTicketTemplate,
  buildTicketBundle,
} from "../../preview/evidence-package";
import { EvidenceReportView } from "../../preview/evidence-report-view";
import { createWorkspaceEntrance } from "../../preview/entrance-motion";
import { PreviewAiHandoff } from "../../preview/preview-ai-handoff";
import { PreviewExportController } from "../../preview/preview-export-controller";
import { PreviewSessionRuntime } from "../../preview/preview-session-runtime";
import { applyPrivacyBadge } from "../../preview/privacy-badge";
import { bindPlaywrightScriptModal } from "../../preview/playwright-modal";
import { bindTicketPreviewModal } from "../../preview/ticket-preview-modal";
import { bindShortcutsPanel } from "../../preview/shortcuts-panel.ts";
import { applyI18n, getLocale, initI18nPreference, t } from "../../shared/i18n";
import {
  applyCachedTheme,
  initThemePreference,
  subscribeThemeChanges,
} from "../../shared/theme";
import {
  APP_SETTINGS_STORAGE_KEY,
  DEFAULT_APP_SETTINGS,
  loadAppSettings,
  saveAppSettings,
  type AiSettings,
} from "../../shared/settings";
import {
  recordPreviewEdited,
  recordStage1PreviewOpened,
  recordUpgradeAccepted,
  recordUpgradeDismissed,
  resolveUpgradeBannerReason,
  updateQuickExportGuideState,
} from "../../domain/quick-export-guide";
import "../../shared/ui/truncated-text";

// 首屏同步应用缓存皮肤，消除闪烁
applyCachedTheme();
subscribeThemeChanges();

const i18nReady = (async () => {
  await initI18nPreference();
  applyI18n();
  document.documentElement.lang = getLocale();
  void initThemePreference();
})();

const $ = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const $id = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T | null;

const params = new URLSearchParams(location.search);
const sessionId = params.get("sessionId") ?? undefined;
const autoExport = params.get("autoExport") === "1";
const silentMode = params.get("silent") === "1";
const fromStopExport = params.get("fromStopExport") === "1";
const stopExportMode: "ai" | "ticket" =
  params.get("exportMode") === "ticket" ? "ticket" : "ai";
const runtime = new PreviewSessionRuntime(db);
const workspaceEntrance = createWorkspaceEntrance(document);

window.addEventListener("beforeunload", () => workspaceEntrance.dispose(), {
  once: true,
});

let currentSessionEdited = false;
let activeUpgradeBannerReason: "strong" | "fallback" | null = null;
let videoEmptyState: { key: string; args?: string | string[] } | undefined;
let clipboardPromptSettings: AiSettings | undefined;
let exportController!: PreviewExportController;

function setVideoEmptyMessage(key: string, args?: string | string[]): void {
  videoEmptyState = { key, args };
  const empty = $id("video-empty");
  if (empty) empty.textContent = t(key, args);
}

function setBannerHidden(hidden: boolean): void {
  const banner = $id("quick-export-upgrade-banner");
  if (banner) banner.hidden = hidden;
}

function renderUpgradeBanner(): void {
  const textEl = $id("quick-export-upgrade-text");
  if (!textEl || !activeUpgradeBannerReason || currentSessionEdited) {
    setBannerHidden(true);
    return;
  }
  textEl.textContent =
    activeUpgradeBannerReason === "strong"
      ? t("quickExportBannerStrong")
      : t("quickExportBannerFallback");
  setBannerHidden(false);
}

function markPreviewEdited(): void {
  currentSessionEdited = true;
  activeUpgradeBannerReason = null;
  setBannerHidden(true);
  if (sessionId) {
    void updateQuickExportGuideState((s) =>
      recordPreviewEdited(s, sessionId)
    ).catch(() => undefined);
  }
}

const wrapEdit =
  <A extends unknown[]>(
    fn: (...args: A) => Promise<void>,
    after?: () => void
  ) =>
  async (...args: A) => {
    await fn(...args);
    markPreviewEdited();
    after?.();
  };

const reportView = new EvidenceReportView(document, {
  mode: "editable",
  getSnapshot: () => runtime.getReportSnapshot(),
  renameSession: wrapEdit((title: string) => runtime.renameSession(title)),
  excludeInteraction: wrapEdit((id: string) => runtime.excludeInteraction(id)),
  excludeInteractions: wrapEdit(
    (ids: string[]) => runtime.excludeInteractions(ids),
    () => aiHandoff.render()
  ),
  excludeIssueScene: wrapEdit((id: string) => runtime.excludeIssueScene(id)),
  excludeDiagnostic: wrapEdit((kind, id) =>
    runtime.excludeDiagnostic(kind, id)
  ),
  restore: wrapEdit((kind) => runtime.restore(kind)),
});

const aiHandoff = new PreviewAiHandoff({
  root: document,
  getArtifact: () => exportController?.currentArtifact,
  getPrompt: (zipPath) => {
    const snapshot = runtime.getPackageSnapshot();
    return snapshot
      ? buildClipboardAiPrompt(snapshot, zipPath, clipboardPromptSettings)
      : t("waitForEvidenceLoad");
  },
  getTicketTemplate: (zipPath) => {
    const snapshot = runtime.getPackageSnapshot();
    return snapshot
      ? buildTicketTemplate(snapshot, zipPath)
      : t("waitForEvidenceLoad");
  },
  getTicketBundle: (zipPath) => {
    const snapshot = runtime.getPackageSnapshot();
    return snapshot
      ? buildTicketBundle(snapshot, zipPath)
      : {
          markdown: t("waitForEvidenceLoad"),
          html: `<p>${t("waitForEvidenceLoad")}</p>`,
        };
  },
  notify: (message) => reportView.notify(message),
});

const refreshClipboardPromptSettings = async (): Promise<void> => {
  try {
    const settings = await loadAppSettings();
    clipboardPromptSettings = settings.ai;
    if (settings.workflow.stopAction === "silentExport") {
      activeUpgradeBannerReason = null;
      setBannerHidden(true);
    }
    aiHandoff.render();
  } catch {
    // 忽略异常，保留默认模板
  }
};

if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync" && changes["user_language_preference"]) {
      void (async () => {
        await initI18nPreference();
        applyI18n();
        document.documentElement.lang = getLocale();
        applyPrivacyBadge(document, runtime.currentSession);
        renderUpgradeBanner();
        if (videoEmptyState) {
          setVideoEmptyMessage(videoEmptyState.key, videoEmptyState.args);
        }
        reportView.refreshPlayer();
        if (!sessionId) {
          $("#meta").textContent = t("missingSessionId");
        } else if (!runtime.currentSession) {
          $("#meta").textContent = t("sessionNotFound");
        }
        aiHandoff.render();
        reportView.render();
      })();
    }
    if (areaName === "local" && changes[APP_SETTINGS_STORAGE_KEY]) {
      void refreshClipboardPromptSettings();
    }
  });
}

exportController = new PreviewExportController({
  root: document,
  sessionId,
  storage: db,
  getSnapshot: () => runtime.getPackageSnapshot(),
  getMediaChunkCount: () => runtime.mediaChunks,
  notify: (message) => reportView.notify(message),
  onArtifactChanged: () => aiHandoff.render(),
  beforeExport: () => runtime.waitForSourceMaps(),
  onExportStart: async (mode) =>
    mode === "ticket" ? await aiHandoff.autoCopyTicketTemplate(true) : false,
  onExportComplete: async (mode = "ai") => {
    const copied =
      mode === "ticket"
        ? await aiHandoff.autoCopyTicketTemplate()
        : await aiHandoff.autoCopyPrompt();
    if (silentMode) setTimeout(() => window.close(), 1000);
    return copied;
  },
});

bindPlaywrightScriptModal({
  root: document,
  getReportSnapshot: () => runtime.getReportSnapshot(),
  notify: (message) => reportView.notify(message),
});

const syncCuration = async <T>(
  action: () => Promise<T>,
  tabs?: Array<"steps" | "console" | "network" | "stream">
): Promise<T> => {
  const result = await action();
  if ((result as unknown) !== false) markPreviewEdited();
  if (tabs === undefined || tabs.length > 0) {
    reportView.render(tabs);
    aiHandoff.render();
  }
  return result;
};

bindTicketPreviewModal({
  root: document,
  getPackageSnapshot: () => runtime.getPackageSnapshot(),
  getArtifactFilename: () => exportController?.currentArtifact?.filename,
  notify: (message) => reportView.notify(message),
  openImageViewer: (id, fallback) => reportView.openImageViewer(id, fallback),
  exportTicketZip: () =>
    void exportController?.export("ticket", { skipClipboard: true }),
  curation: {
    excludeInteractions: (ids) =>
      syncCuration(() => runtime.excludeInteractions(ids), ["steps", "stream"]),
    excludeScreenshot: (id) =>
      syncCuration(
        () => runtime.excludeStepScreenshot(id),
        ["steps", "stream"]
      ),
    excludeScreenshots: (ids) =>
      syncCuration(
        () => runtime.excludeStepScreenshots(ids),
        ["steps", "stream"]
      ),
    excludeDiagnostic: (kind, id) =>
      syncCuration(() => runtime.excludeDiagnostic(kind, id), [kind, "stream"]),
    setStepDescription: (id, desc) =>
      syncCuration(() => runtime.setStepDescription(id, desc), ["steps"]),
    setTicketNarrative: (patch, defaults) =>
      syncCuration(() => runtime.setTicketNarrative(patch, defaults), []),
    restoreSteps: () =>
      syncCuration(() => runtime.restore("interaction"), ["steps", "stream"]),
    undo: () => syncCuration(() => runtime.undoSelection()),
    redo: () => syncCuration(() => runtime.redoSelection()),
    resetAll: () => syncCuration(() => runtime.resetTicketCuration()),
    canUndo: () => runtime.selectionHistory.canUndo,
    canRedo: () => runtime.selectionHistory.canRedo,
    hasAnyCuration: () => runtime.selectionHistory.hasAnyCuration,
  },
});

async function loadMediaPreview(): Promise<void> {
  const result = await runtime.loadMediaPreview();
  const video = $("#video") as HTMLVideoElement;
  const empty = $("#video-empty");
  if (result.source) {
    video.src = result.source;
    video.hidden = false;
    empty.hidden = true;
    videoEmptyState = undefined;
    video.addEventListener(
      "error",
      () => {
        video.hidden = true;
        empty.hidden = false;
        setVideoEmptyMessage("videoDecodeFailedHint");
      },
      { once: true }
    );
    reportView.bindPlayer();
    return;
  }
  empty.hidden = false;
  if (result.error) {
    setVideoEmptyMessage("videoLoadFailed", String(result.error));
  } else if (runtime.mediaChunks) {
    setVideoEmptyMessage("videoUnreadable");
  } else {
    setVideoEmptyMessage("noMediaChunks");
  }
}

function bindQuickExportUpgradeBanner(): void {
  $id("quick-export-enable-btn")?.addEventListener("click", () => {
    void (async () => {
      await saveAppSettings((prev) => ({
        ...prev,
        workflow: { ...prev.workflow, stopAction: "silentExport" },
      }));
      await updateQuickExportGuideState(recordUpgradeAccepted);
      activeUpgradeBannerReason = null;
      setBannerHidden(true);
      reportView.notify(t("quickExportEnabledToast"));
    })();
  });

  const handleDismiss = () => {
    activeUpgradeBannerReason = null;
    setBannerHidden(true);
    void updateQuickExportGuideState(recordUpgradeDismissed).catch(
      () => undefined
    );
  };
  $id("quick-export-keep-btn")?.addEventListener("click", handleDismiss);
  $id("quick-export-close-btn")?.addEventListener("click", handleDismiss);
}

bindQuickExportUpgradeBanner();

async function load(): Promise<void> {
  await i18nReady;
  if (!sessionId) {
    workspaceEntrance.fail();
    $("#meta").textContent = t("missingSessionId");
    return;
  }
  await Promise.all([
    runtime.load(sessionId),
    exportController.load(),
    refreshClipboardPromptSettings(),
  ]);
  if (!runtime.currentSession) {
    workspaceEntrance.fail();
    $("#meta").textContent = t("sessionNotFound");
    return;
  }
  applyPrivacyBadge(document, runtime.currentSession);
  window.addEventListener("beforeunload", () => runtime.dispose(), {
    once: true,
  });
  aiHandoff.render();
  reportView.render();
  workspaceEntrance.enter();

  if (runtime.mediaChunks) {
    setVideoEmptyMessage("loadingVideoChunks", String(runtime.mediaChunks));
  }
  void loadMediaPreview().then(() => {
    if (runtime.getReportSnapshot()?.hasMedia) reportView.render(["steps"]);
  });

  void runtime.waitForSourceMaps().then((changed) => {
    if (changed) {
      aiHandoff.render();
      reportView.render(["console", "network", "stream"]);
    }
  });

  if (fromStopExport) {
    const cleanUrl = new URL(location.href);
    cleanUrl.searchParams.delete("fromStopExport");
    cleanUrl.searchParams.delete("exportMode");
    history.replaceState(null, "", cleanUrl.toString());

    const appSettings = await loadAppSettings().catch(
      () => DEFAULT_APP_SETTINGS
    );
    const shouldAutoCopy = appSettings.workflow.autoCopyPrompt !== false;
    reportView.notify(
      shouldAutoCopy
        ? stopExportMode === "ticket"
          ? t("exportSuccessTicketCopied")
          : t("exportSuccessCopied")
        : t("exportSuccessCanCopy")
    );
    const nextGuideState = await updateQuickExportGuideState((s) =>
      recordStage1PreviewOpened(s, sessionId)
    );
    activeUpgradeBannerReason = resolveUpgradeBannerReason(nextGuideState, {
      stopAction: appSettings.workflow.stopAction,
      fromStopExport: true,
      currentSessionEdited,
    });
    renderUpgradeBanner();
  }

  if (autoExport) {
    if (exportController.currentArtifact?.state !== "complete") {
      void exportController.export();
    }
    const cleanUrl = new URL(location.href);
    cleanUrl.searchParams.delete("autoExport");
    history.replaceState(null, "", cleanUrl.toString());
  }
}

void load().catch((error) => {
  workspaceEntrance.fail();
  const messageText = t("previewLoadFailed", String(error));
  $("#meta").textContent = messageText;
  reportView.notify(messageText);
});

bindShortcutsPanel();
