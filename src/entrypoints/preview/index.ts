import { db } from "../../storage/db";
import {
  buildClipboardAiPrompt,
  buildTicketTemplate,
  buildTicketBundle,
} from "../../preview/evidence-package";
import { EvidenceReportView } from "../../preview/evidence-report-view";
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

let currentSessionEdited = false;
let activeUpgradeBannerReason: "strong" | "fallback" | null = null;
let videoEmptyState: { key: string; args?: string | string[] } | undefined;
let refreshPlayerI18n: (() => void) | undefined;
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
        refreshPlayerI18n?.();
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
    bindSingleSeekbarPlayer();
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
    $("#meta").textContent = t("missingSessionId");
    return;
  }
  await Promise.all([
    runtime.load(sessionId),
    exportController.load(),
    refreshClipboardPromptSettings(),
  ]);
  if (!runtime.currentSession) {
    $("#meta").textContent = t("sessionNotFound");
    return;
  }
  applyPrivacyBadge(document, runtime.currentSession);
  window.addEventListener("beforeunload", () => runtime.dispose(), {
    once: true,
  });
  aiHandoff.render();
  reportView.render();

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
  const messageText = t("previewLoadFailed", String(error));
  $("#meta").textContent = messageText;
  reportView.notify(messageText);
});

const formatTime = (seconds: number): string => {
  if (!seconds || !isFinite(seconds) || seconds < 0) return "00:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

function bindSingleSeekbarPlayer(): void {
  const video = $("#video") as HTMLVideoElement;
  const controls = $id<HTMLDivElement>("zen-player-controls");
  if (!video || !controls) return;

  const playBtn = $id<HTMLButtonElement>("play-pause-btn");
  const playIcon = $id("play-icon");
  const pauseIcon = $id("pause-icon");
  const timeText = $id<HTMLDivElement>("video-time-text");
  const checkbox = $id<HTMLInputElement>("skip-annotation-checkbox");
  const seekbarContainer = $id<HTMLDivElement>("zen-seekbar-container");
  const seekbarTrack = $id<HTMLDivElement>("seekbar-track");
  const seekbarFill = $id<HTMLDivElement>("seekbar-fill");
  const seekbarThumb = $id<HTMLDivElement>("seekbar-thumb");

  if (checkbox) {
    const savedState = localStorage.getItem("bug_lens_skip_annotation");
    if (savedState !== null) checkbox.checked = savedState === "true";
    checkbox.addEventListener("change", () =>
      localStorage.setItem("bug_lens_skip_annotation", String(checkbox.checked))
    );
  }
  controls.hidden = false;

  let animFrameId: number | undefined;
  let lastVideoTime = 0;
  let lastWallTime = 0;
  let renderedPercent = 0;
  let segmentsRendered = false;
  let lastScenesRef: unknown;
  let cachedSkipIntervals: Array<{ startSec: number; endSec: number }> = [];
  let lastRenderedTimeText = "";
  let isDragging = false;
  let wasPausedBeforeDrag = true;

  const getSkipIntervals = () => {
    const snapshot = runtime.getReportSnapshot();
    const scenes = snapshot?.issueScenes?.included ?? [];
    if (scenes === lastScenesRef) return cachedSkipIntervals;
    lastScenesRef = scenes;
    const startedAt = snapshot?.session.timeline.startedAtEpochMs;
    if (!startedAt) return (cachedSkipIntervals = []);
    cachedSkipIntervals = scenes.flatMap((item) => {
      const scene = "scene" in item ? item.scene : item;
      const startMs =
        scene.selectionStartedAtEpochMs ?? scene.observedAtEpochMs;
      const endMs = scene.committedAtEpochMs;
      return startMs && endMs && endMs > startMs
        ? [
            {
              startSec: Math.max(0, (startMs - startedAt) / 1000),
              endSec: (endMs - startedAt) / 1000,
            },
          ]
        : [];
    });
    return cachedSkipIntervals;
  };

  const renderYellowSegments = (force = false) => {
    if (
      (!force && segmentsRendered) ||
      !video.duration ||
      !isFinite(video.duration) ||
      !seekbarTrack
    )
      return;
    const durationSec = video.duration;
    const intervals = getSkipIntervals();
    seekbarTrack
      .querySelectorAll(".seekbar-yellow-segment")
      .forEach((el) => el.remove());

    intervals.forEach(({ startSec, endSec }, index) => {
      const clampedEnd = Math.min(durationSec, endSec);
      if (clampedEnd <= startSec) return;
      const segment = document.createElement("div");
      segment.className = "seekbar-yellow-segment";
      segment.style.left = `${(startSec / durationSec) * 100}%`;
      segment.style.width = `${Math.max(0.5, ((clampedEnd - startSec) / durationSec) * 100)}%`;
      segment.title = t("seekbarSegmentTitle", [
        String(index + 1),
        startSec.toFixed(1),
        clampedEnd.toFixed(1),
      ]);
      seekbarTrack.appendChild(segment);
    });
    segmentsRendered = true;
  };

  const syncTimeAnchor = () => {
    lastVideoTime = video.currentTime || 0;
    lastWallTime = performance.now();
  };

  const applyRenderUI = (time: number, duration: number, percent: number) => {
    if (timeText) {
      const next = `${formatTime(time)} / ${formatTime(duration)}`;
      if (next !== lastRenderedTimeText) {
        lastRenderedTimeText = next;
        timeText.textContent = next;
      }
    }
    if (duration > 0) {
      if (seekbarFill) seekbarFill.style.width = `${percent}%`;
      if (seekbarThumb) seekbarThumb.style.left = `${percent}%`;
    }
  };

  const checkAutoSkip = (currentTime: number) => {
    if (!checkbox?.checked || video.paused || video.seeking) return;
    for (const { startSec, endSec } of getSkipIntervals()) {
      if (currentTime >= startSec && currentTime < endSec - 0.1) {
        video.currentTime = endSec;
        syncTimeAnchor();
        break;
      }
    }
  };

  const renderLoop = () => {
    if (
      isDragging ||
      video.paused ||
      video.seeking ||
      !video.duration ||
      !isFinite(video.duration)
    ) {
      animFrameId = undefined;
      return;
    }
    renderYellowSegments();
    const duration = video.duration;
    const elapsedSec =
      ((performance.now() - lastWallTime) / 1000) * (video.playbackRate || 1);
    const estimatedTime = Math.min(
      duration,
      Math.max(0, lastVideoTime + elapsedSec)
    );
    renderedPercent +=
      0.25 * ((estimatedTime / duration) * 100 - renderedPercent);
    applyRenderUI(estimatedTime, duration, renderedPercent);
    checkAutoSkip(estimatedTime);
    animFrameId = requestAnimationFrame(renderLoop);
  };

  const startRenderLoop = () => {
    syncTimeAnchor();
    if (!animFrameId && !isDragging)
      animFrameId = requestAnimationFrame(renderLoop);
  };

  const stopRenderLoop = () => {
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = undefined;
    }
    const duration = video.duration || 0;
    const current = video.currentTime || 0;
    renderedPercent = duration > 0 ? (current / duration) * 100 : 0;
    applyRenderUI(current, duration, renderedPercent);
  };

  const updatePlayState = () => {
    const paused = video.paused;
    playIcon?.toggleAttribute("hidden", !paused);
    pauseIcon?.toggleAttribute("hidden", paused);
    seekbarThumb?.classList.toggle("is-playing", !paused);
    if (paused) stopRenderLoop();
    else startRenderLoop();
  };

  playBtn?.addEventListener("click", () =>
    video.paused ? void video.play() : video.pause()
  );
  video.addEventListener("loadedmetadata", () => renderYellowSegments());
  video.addEventListener("durationchange", () => renderYellowSegments());
  video.addEventListener("play", updatePlayState);
  video.addEventListener("pause", updatePlayState);
  video.addEventListener("seeking", () => {
    syncTimeAnchor();
    if (!isDragging) stopRenderLoop();
  });
  video.addEventListener("seeked", () => {
    syncTimeAnchor();
    if (!video.paused && !isDragging) startRenderLoop();
    else stopRenderLoop();
  });
  video.addEventListener("timeupdate", () => {
    syncTimeAnchor();
    if (video.paused && !isDragging) stopRenderLoop();
  });
  updatePlayState();

  const updateDragSeek = (e: MouseEvent) => {
    if (!video.duration || !isFinite(video.duration) || !seekbarContainer)
      return;
    const rect = seekbarContainer.getBoundingClientRect();
    const ratio =
      rect.width > 0
        ? Math.max(0, Math.min(rect.width, e.clientX - rect.left)) / rect.width
        : 0;
    renderedPercent = ratio * 100;
    const seekTime = ratio * video.duration;
    applyRenderUI(seekTime, video.duration, renderedPercent);
    video.currentTime = seekTime;
    syncTimeAnchor();
  };

  const onPointerMove = (e: MouseEvent) => {
    if (!isDragging) return;
    e.preventDefault();
    updateDragSeek(e);
  };

  const onPointerUp = () => {
    if (!isDragging) return;
    isDragging = false;
    seekbarThumb?.classList.remove("is-dragging");
    seekbarContainer?.classList.remove("is-dragging");
    window.removeEventListener("mousemove", onPointerMove);
    window.removeEventListener("mouseup", onPointerUp);
    syncTimeAnchor();
    if (!wasPausedBeforeDrag) void video.play();
  };

  seekbarContainer?.addEventListener("mousedown", (e) => {
    if (!video.duration || !isFinite(video.duration)) return;
    isDragging = true;
    wasPausedBeforeDrag = video.paused;
    seekbarThumb?.classList.add("is-dragging");
    seekbarContainer.classList.add("is-dragging");
    video.pause();
    updateDragSeek(e);
    window.addEventListener("mousemove", onPointerMove);
    window.addEventListener("mouseup", onPointerUp);
  });

  // 视频播放器键盘快捷键控制与 HUD 提示系统
  const videoContainer = video.closest<HTMLElement>(".zen-video-container");
  if (videoContainer && !videoContainer.hasAttribute("tabindex")) {
    videoContainer.setAttribute("tabindex", "0");
  }

  let hudTimer: ReturnType<typeof setTimeout> | undefined;
  let hudEl = videoContainer?.querySelector<HTMLElement>(".zen-video-hud");
  if (!hudEl && videoContainer) {
    hudEl = document.createElement("div");
    hudEl.className = "zen-video-hud";
    videoContainer.appendChild(hudEl);
  }

  const showHud = (text: string) => {
    if (!hudEl) return;
    hudEl.textContent = text;
    hudEl.classList.add("is-visible");
    if (hudTimer) clearTimeout(hudTimer);
    hudTimer = setTimeout(() => hudEl?.classList.remove("is-visible"), 800);
  };

  const togglePlay = () => {
    if (video.paused) {
      void video.play();
      showHud(t("hudPlay"));
    } else {
      video.pause();
      showHud(t("hudPause"));
    }
  };

  const toggleFullscreen = (withHud = false) => {
    if (!document.fullscreenElement) {
      void videoContainer?.requestFullscreen().catch(() => undefined);
      if (withHud) showHud(t("hudFullscreen"));
    } else {
      void document.exitFullscreen().catch(() => undefined);
      if (withHud) showHud(t("hudExitFullscreen"));
    }
  };

  video.addEventListener("click", () => {
    videoContainer?.focus();
    togglePlay();
  });
  video.addEventListener("dblclick", () => toggleFullscreen(true));

  const fullscreenBtn = $id<HTMLButtonElement>("fullscreen-btn");
  const fullscreenIcon = $id("fullscreen-icon");
  const fullscreenExitIcon = $id("fullscreen-exit-icon");
  fullscreenBtn?.addEventListener("click", () => toggleFullscreen(false));
  const updateFullscreenUI = () => {
    const isFullscreen = !!document.fullscreenElement;
    if (fullscreenIcon) fullscreenIcon.hidden = isFullscreen;
    if (fullscreenExitIcon) fullscreenExitIcon.hidden = !isFullscreen;
    fullscreenBtn?.classList.toggle("active", isFullscreen);
    fullscreenBtn?.setAttribute(
      "title",
      isFullscreen ? t("exitFullscreenEsc") : t("enterFullscreenDblclick")
    );
  };
  document.addEventListener("fullscreenchange", updateFullscreenUI);
  refreshPlayerI18n = () => {
    renderYellowSegments(true);
    updateFullscreenUI();
  };

  window.addEventListener("keydown", (e: KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT" ||
        active.isContentEditable)
    )
      return;
    if (
      !videoContainer ||
      (videoContainer !== active && !videoContainer.contains(active))
    )
      return;

    if (e.code === "Space") {
      e.preventDefault();
      togglePlay();
    } else if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
      e.preventDefault();
      const delta = e.shiftKey ? 1 : 5;
      const step = e.code === "ArrowLeft" ? -delta : delta;
      video.currentTime = Math.max(
        0,
        Math.min(video.duration || 0, (video.currentTime || 0) + step)
      );
      syncTimeAnchor();
      showHud(step > 0 ? `» +${delta}s` : `« -${delta}s`);
    }
  });
}

bindShortcutsPanel();
