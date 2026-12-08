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

function setVideoEmptyMessage(key: string, args?: string | string[]): void {
  videoEmptyState = { key, args };
  const empty = document.querySelector<HTMLElement>("#video-empty");
  if (empty) {
    empty.textContent = t(key, args);
  }
}

function hideUpgradeBanner(): void {
  const banner = document.getElementById("quick-export-upgrade-banner");
  if (banner) {
    banner.hidden = true;
  }
}

function renderUpgradeBanner(): void {
  const banner = document.getElementById("quick-export-upgrade-banner");
  const textEl = document.getElementById("quick-export-upgrade-text");
  if (!banner || !textEl) return;
  if (!activeUpgradeBannerReason || currentSessionEdited) {
    banner.hidden = true;
    return;
  }
  textEl.textContent =
    activeUpgradeBannerReason === "strong"
      ? t("quickExportBannerStrong")
      : t("quickExportBannerFallback");
  banner.hidden = false;
}

function markPreviewEdited(): void {
  currentSessionEdited = true;
  activeUpgradeBannerReason = null;
  hideUpgradeBanner();
  if (sessionId) {
    void updateQuickExportGuideState((s) =>
      recordPreviewEdited(s, sessionId)
    ).catch(() => undefined);
  }
}

const reportView = new EvidenceReportView(document, {
  mode: "editable",
  getSnapshot: () => runtime.getReportSnapshot(),
  renameSession: async (title) => {
    await runtime.renameSession(title);
    markPreviewEdited();
  },
  excludeInteraction: async (id) => {
    await runtime.excludeInteraction(id);
    markPreviewEdited();
  },
  excludeInteractions: async (ids) => {
    await runtime.excludeInteractions(ids);
    markPreviewEdited();
    aiHandoff.render();
  },
  excludeIssueScene: async (id) => {
    await runtime.excludeIssueScene(id);
    markPreviewEdited();
  },
  excludeDiagnostic: async (kind, id) => {
    await runtime.excludeDiagnostic(kind, id);
    markPreviewEdited();
  },
  restore: async (kind) => {
    await runtime.restore(kind);
    markPreviewEdited();
  },
});

if (
  typeof chrome !== "undefined" &&
  chrome.storage &&
  chrome.storage.onChanged
) {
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
  });
}

let exportController!: PreviewExportController;
// 剪贴板提示词模板设置；加载前为 undefined，等价于原有完整模板
let clipboardPromptSettings: AiSettings | undefined;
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
      hideUpgradeBanner();
    }
    aiHandoff.render();
  } catch {
    // 忽略异常，保留默认模板
  }
};
if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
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
  onExportStart: async (mode) => {
    if (mode === "ticket") {
      return await aiHandoff.autoCopyTicketTemplate(true);
    }
    return false;
  },
  onExportComplete: async (mode = "ai") => {
    const copied =
      mode === "ticket"
        ? await aiHandoff.autoCopyTicketTemplate()
        : await aiHandoff.autoCopyPrompt();
    if (silentMode) {
      setTimeout(() => {
        window.close();
      }, 1000);
    }
    return copied;
  },
});

bindPlaywrightScriptModal({
  root: document,
  getReportSnapshot: () => runtime.getReportSnapshot(),
  notify: (message) => reportView.notify(message),
});

bindTicketPreviewModal({
  root: document,
  getPackageSnapshot: () => runtime.getPackageSnapshot(),
  getArtifactFilename: () => exportController?.currentArtifact?.filename,
  notify: (message) => reportView.notify(message),
  openImageViewer: (interactionId, fallback) =>
    reportView.openImageViewer(interactionId, fallback),
  exportTicketZip: () => {
    void exportController?.export("ticket", { skipClipboard: true });
  },
  curation: (() => {
    // 工单内的删改按影响范围定向刷新主界面，避免改写工单文案时整页无效重绘
    const sync = async <T>(
      action: () => Promise<T>,
      tabs?: Array<"steps" | "console" | "network" | "stream">
    ): Promise<T> => {
      const result = await action();
      if ((result as unknown) !== false) {
        markPreviewEdited();
      }
      if (tabs === undefined) {
        reportView.render();
        aiHandoff.render();
      } else if (tabs.length > 0) {
        reportView.render(tabs);
        aiHandoff.render();
      }
      return result;
    };
    return {
      excludeInteractions: (ids: string[]) =>
        sync(() => runtime.excludeInteractions(ids), ["steps", "stream"]),
      excludeScreenshot: (id: string) =>
        sync(() => runtime.excludeStepScreenshot(id), ["steps", "stream"]),
      excludeScreenshots: (ids: string[]) =>
        sync(() => runtime.excludeStepScreenshots(ids), ["steps", "stream"]),
      excludeDiagnostic: (kind: "console" | "network", id: string) =>
        sync(() => runtime.excludeDiagnostic(kind, id), [kind, "stream"]),
      setStepDescription: (id: string, desc: string | undefined) =>
        sync(() => runtime.setStepDescription(id, desc), ["steps"]),
      setTicketNarrative: (
        patch: { actual?: string; expected?: string },
        defaults?: { actual?: string; expected?: string }
      ) => sync(() => runtime.setTicketNarrative(patch, defaults), []),
      restoreSteps: () =>
        sync(() => runtime.restore("interaction"), ["steps", "stream"]),
      undo: () => sync(() => runtime.undoSelection()),
      redo: () => sync(() => runtime.redoSelection()),
      resetAll: () => sync(() => runtime.resetTicketCuration()),
      canUndo: () => runtime.selectionHistory.canUndo,
      canRedo: () => runtime.selectionHistory.canRedo,
      hasAnyCuration: () => runtime.selectionHistory.hasAnyCuration,
    };
  })(),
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
  const enableBtn = document.getElementById(
    "quick-export-enable-btn"
  ) as HTMLButtonElement | null;
  const keepBtn = document.getElementById(
    "quick-export-keep-btn"
  ) as HTMLButtonElement | null;
  const closeBtn = document.getElementById(
    "quick-export-close-btn"
  ) as HTMLButtonElement | null;

  enableBtn?.addEventListener("click", () => {
    void (async () => {
      await saveAppSettings((prev) => ({
        ...prev,
        workflow: {
          ...prev.workflow,
          stopAction: "silentExport",
        },
      }));
      await updateQuickExportGuideState(recordUpgradeAccepted);
      activeUpgradeBannerReason = null;
      hideUpgradeBanner();
      reportView.notify(t("quickExportEnabledToast"));
    })();
  });

  const handleDismiss = () => {
    activeUpgradeBannerReason = null;
    hideUpgradeBanner();
    void updateQuickExportGuideState(recordUpgradeDismissed).catch(
      () => undefined
    );
  };

  keepBtn?.addEventListener("click", handleDismiss);
  closeBtn?.addEventListener("click", handleDismiss);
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
    if (runtime.getReportSnapshot()?.hasMedia) {
      reportView.render(["steps"]);
    }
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

function formatTime(seconds: number): string {
  if (!seconds || !isFinite(seconds) || seconds < 0) return "00:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function bindSingleSeekbarPlayer(): void {
  const video = $("#video") as HTMLVideoElement;
  const controls = $("#zen-player-controls") as HTMLDivElement | null;
  const playBtn = $("#play-pause-btn") as HTMLButtonElement | null;
  const playIcon = $("#play-icon") as HTMLElement | null;
  const pauseIcon = $("#pause-icon") as HTMLElement | null;
  const timeText = $("#video-time-text") as HTMLDivElement | null;
  const checkbox = $("#skip-annotation-checkbox") as HTMLInputElement | null;
  const seekbarContainer = $("#zen-seekbar-container") as HTMLDivElement | null;
  const seekbarTrack = $("#seekbar-track") as HTMLDivElement | null;
  const seekbarFill = $("#seekbar-fill") as HTMLDivElement | null;
  const seekbarThumb = $("#seekbar-thumb") as HTMLDivElement | null;

  if (!video || !controls) return;

  if (checkbox) {
    const savedState = localStorage.getItem("bug_lens_skip_annotation");
    if (savedState !== null) checkbox.checked = savedState === "true";
    checkbox.addEventListener("change", () => {
      localStorage.setItem(
        "bug_lens_skip_annotation",
        String(checkbox.checked)
      );
    });
  }

  controls.hidden = false;

  let animFrameId: number | undefined;
  let lastVideoTime = 0;
  let lastWallTime = 0;
  let renderedPercent = 0;

  const updatePlayState = () => {
    if (video.paused) {
      playIcon?.removeAttribute("hidden");
      pauseIcon?.setAttribute("hidden", "");
      seekbarThumb?.classList.remove("is-playing");
      stopRenderLoop();
    } else {
      playIcon?.setAttribute("hidden", "");
      pauseIcon?.removeAttribute("hidden");
      seekbarThumb?.classList.add("is-playing");
      startRenderLoop();
    }
  };

  playBtn?.addEventListener("click", () => {
    if (video.paused) {
      void video.play();
    } else {
      video.pause();
    }
  });

  let segmentsRendered = false;
  let lastScenesRef: unknown;
  let cachedSkipIntervals: Array<{ startSec: number; endSec: number }> = [];

  const getSkipIntervals = () => {
    const snapshot = runtime.getReportSnapshot();
    if (!snapshot) return [];
    const scenes = snapshot.issueScenes?.included ?? [];
    if (scenes === lastScenesRef) {
      return cachedSkipIntervals;
    }
    lastScenesRef = scenes;
    const startedAt = snapshot.session.timeline.startedAtEpochMs;
    if (!startedAt) {
      cachedSkipIntervals = [];
      return cachedSkipIntervals;
    }
    const intervals: Array<{ startSec: number; endSec: number }> = [];
    for (const item of scenes) {
      const scene = "scene" in item ? item.scene : item;
      const startMs =
        scene.selectionStartedAtEpochMs ?? scene.observedAtEpochMs;
      const endMs = scene.committedAtEpochMs;
      if (!startMs || !endMs || endMs <= startMs) continue;
      intervals.push({
        startSec: Math.max(0, (startMs - startedAt) / 1000),
        endSec: (endMs - startedAt) / 1000,
      });
    }
    cachedSkipIntervals = intervals;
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
    const snapshot = runtime.getReportSnapshot();
    if (!snapshot) return;
    const startedAt = snapshot.session.timeline.startedAtEpochMs;
    if (!startedAt) return;

    const durationSec = video.duration;
    const scenes = snapshot.issueScenes?.included ?? [];

    seekbarTrack
      .querySelectorAll(".seekbar-yellow-segment")
      .forEach((el) => el.remove());

    for (let index = 0; index < scenes.length; index += 1) {
      const item = scenes[index];
      const scene = "scene" in item ? item.scene : item;
      const startMs =
        scene.selectionStartedAtEpochMs ?? scene.observedAtEpochMs;
      const endMs = scene.committedAtEpochMs;
      if (!startMs || !endMs || endMs <= startMs) continue;

      const startSec = Math.max(0, (startMs - startedAt) / 1000);
      const endSec = Math.min(durationSec, (endMs - startedAt) / 1000);
      if (endSec > startSec) {
        const leftPercent = (startSec / durationSec) * 100;
        const widthPercent = Math.max(
          0.5,
          ((endSec - startSec) / durationSec) * 100
        );

        const segment = document.createElement("div");
        segment.className = "seekbar-yellow-segment";
        segment.style.left = `${leftPercent}%`;
        segment.style.width = `${widthPercent}%`;
        segment.title = t("seekbarSegmentTitle", [
          String(index + 1),
          startSec.toFixed(1),
          endSec.toFixed(1),
        ]);
        seekbarTrack.appendChild(segment);
      }
    }
    segmentsRendered = true;
  };

  video.addEventListener("loadedmetadata", () => renderYellowSegments());
  video.addEventListener("durationchange", () => renderYellowSegments());

  const checkAutoSkip = (currentTime: number) => {
    if (!checkbox || !checkbox.checked || video.paused || video.seeking) return;
    const intervals = getSkipIntervals();
    for (let i = 0; i < intervals.length; i += 1) {
      const { startSec, endSec } = intervals[i]!;
      if (currentTime >= startSec && currentTime < endSec - 0.1) {
        video.currentTime = endSec;
        syncTimeAnchor();
        break;
      }
    }
  };

  const syncTimeAnchor = () => {
    lastVideoTime = video.currentTime || 0;
    lastWallTime = performance.now();
  };

  let lastRenderedTimeText = "";

  const applyRenderUI = (time: number, duration: number, percent: number) => {
    if (timeText) {
      const nextTimeText = `${formatTime(time)} / ${formatTime(duration)}`;
      if (nextTimeText !== lastRenderedTimeText) {
        lastRenderedTimeText = nextTimeText;
        timeText.textContent = nextTimeText;
      }
    }
    if (duration > 0) {
      if (seekbarFill) seekbarFill.style.width = `${percent}%`;
      if (seekbarThumb) seekbarThumb.style.left = `${percent}%`;
    }
  };

  let isDragging = false;
  let wasPausedBeforeDrag = true;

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
    const now = performance.now();
    const elapsedSec =
      ((now - lastWallTime) / 1000) * (video.playbackRate || 1);
    const estimatedTime = Math.min(
      duration,
      Math.max(0, lastVideoTime + elapsedSec)
    );
    const targetPercent = (estimatedTime / duration) * 100;

    renderedPercent =
      renderedPercent + 0.25 * (targetPercent - renderedPercent);

    applyRenderUI(estimatedTime, duration, renderedPercent);
    checkAutoSkip(estimatedTime);

    animFrameId = requestAnimationFrame(renderLoop);
  };

  const startRenderLoop = () => {
    syncTimeAnchor();
    if (!animFrameId && !isDragging) {
      animFrameId = requestAnimationFrame(renderLoop);
    }
  };

  const stopRenderLoop = () => {
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = undefined;
    }
    const duration = video.duration || 0;
    const current = video.currentTime || 0;
    const percent = duration > 0 ? (current / duration) * 100 : 0;
    renderedPercent = percent;
    applyRenderUI(current, duration, percent);
  };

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
    if (video.paused && !isDragging) {
      stopRenderLoop();
    }
  });

  updatePlayState();

  const updateDragSeek = (e: MouseEvent) => {
    if (!video.duration || !isFinite(video.duration) || !seekbarContainer)
      return;
    const rect = seekbarContainer.getBoundingClientRect();
    const clickX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const ratio = rect.width > 0 ? clickX / rect.width : 0;
    const seekTime = ratio * video.duration;
    const percent = ratio * 100;

    renderedPercent = percent;
    applyRenderUI(seekTime, video.duration, percent);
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
    if (!wasPausedBeforeDrag) {
      void video.play();
    }
  };

  if (seekbarContainer) {
    seekbarContainer.addEventListener("mousedown", (e) => {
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
  }

  // 视频播放器键盘快捷键控制与 HUD 提示系统
  const videoContainer = video.closest(
    ".zen-video-container"
  ) as HTMLElement | null;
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
    hudTimer = setTimeout(() => {
      hudEl?.classList.remove("is-visible");
    }, 800);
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

  video.addEventListener("click", () => {
    videoContainer?.focus();
    togglePlay();
  });

  video.addEventListener("dblclick", () => {
    if (!document.fullscreenElement) {
      void videoContainer?.requestFullscreen().catch(() => undefined);
      showHud(t("hudFullscreen"));
    } else {
      void document.exitFullscreen().catch(() => undefined);
      showHud(t("hudExitFullscreen"));
    }
  });

  // 全屏按钮
  const fullscreenBtn = document.getElementById(
    "fullscreen-btn"
  ) as HTMLButtonElement | null;
  const fullscreenIcon = document.getElementById(
    "fullscreen-icon"
  ) as HTMLElement | null;
  const fullscreenExitIcon = document.getElementById(
    "fullscreen-exit-icon"
  ) as HTMLElement | null;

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

  fullscreenBtn?.addEventListener("click", () => {
    if (!document.fullscreenElement) {
      void videoContainer?.requestFullscreen().catch(() => undefined);
    } else {
      void document.exitFullscreen().catch(() => undefined);
    }
  });

  document.addEventListener("fullscreenchange", updateFullscreenUI);
  refreshPlayerI18n = () => {
    renderYellowSegments(true);
    updateFullscreenUI();
  };

  window.addEventListener("keydown", (e: KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    // 屏蔽在输入框、文本域或富文本编辑区打字时的快捷键
    if (
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT" ||
        active.isContentEditable)
    ) {
      return;
    }

    const isVideoFocused = !!(
      videoContainer &&
      (videoContainer === active || videoContainer.contains(active))
    );
    if (!isVideoFocused) return;

    const code = e.code;
    if (code === "Space") {
      e.preventDefault();
      togglePlay();
    } else if (code === "ArrowLeft" || code === "ArrowRight") {
      e.preventDefault();
      const delta = e.shiftKey ? 1 : 5;
      const step = code === "ArrowLeft" ? -delta : delta;
      const target = Math.max(
        0,
        Math.min(video.duration || 0, (video.currentTime || 0) + step)
      );
      video.currentTime = target;
      syncTimeAnchor();
      showHud(step > 0 ? `» +${delta}s` : `« -${delta}s`);
    }
  });
}

import { bindShortcutsPanel } from "../../preview/shortcuts-panel.ts";

bindShortcutsPanel();
