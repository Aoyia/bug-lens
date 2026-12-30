import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "preact/hooks";
import {
  type EvidenceSummary,
  type RecordingOptions,
  type RecordingSession,
  type SessionOverview,
  type StorageOverview,
} from "../shared/protocol.ts";
import {
  applyI18n,
  getLocale,
  initI18nPreference,
  onLanguagePreferenceChange,
  t,
} from "../shared/i18n.ts";
import {
  DEFAULT_RECORDING_OPTIONS,
  VIDEO_BITRATE_BY_COMPRESSION,
} from "../domain/storage-policy.ts";
import { formatBytes } from "../domain/byte-format.ts";
import { useRpc } from "../shared/ui/useRpc.ts";
import { Icon } from "../shared/ui/Icon.tsx";
import { copyTextToClipboard } from "../shared/clipboard";
import {
  DEFAULT_APP_SETTINGS,
  loadAppSettings,
  saveAppSettings,
} from "../shared/settings.ts";
import {
  DEFAULT_IDLE_PAUSE_TIMEOUT_MS,
  normalizeIdlePauseTimeoutMs,
} from "../shared/recording-defaults.ts";
import { getSilentExportFailure } from "../domain/silent-export.ts";
import { incrementPromptCopyCount } from "../diagnostics/diagnostics-store";
import { useSessionState } from "../shared/ui/useSessionState.ts";
import { initThemePreference, subscribeThemeChanges } from "../shared/theme";
import { bindConfirmDialogDismiss } from "../shared/confirm-dialog";
import { resolvePopupEscape } from "./popup-escape";
import { focusHistorySearchOnEntry } from "./history-search-focus";
import { RecordPanel } from "./RecordPanel.tsx";
import { OptionsGrid } from "./OptionsGrid.tsx";
import { HistoryList } from "./HistoryList.tsx";

const HISTORY_SEARCH_DEBOUNCE_MS = 300;
const MAX_WORKFLOW_GUIDE_VIEWS = 5;

const EVIDENCE_LABEL_KEYS: Record<string, string> = {
  video: "video",
  audio: "audio",
  screenshots: "clickScreenshots",
  issueScenes: "issueScenes",
  console: "console",
  network: "network",
  networkBodies: "responseBodies",
  frameworkStates: "frameworkStates",
};

const EVIDENCE_STATE_KEYS: Record<string, string> = {
  captured: "statusCaptured",
  partial: "statusPartial",
  failed: "statusFailed",
  redacted: "statusRedacted",
  pending: "statusPending",
  disabled: "statusDisabled",
};

const INITIAL_REC_OPTS = {
  captureVideo: true,
  captureAudio: false,
  captureScreenshots: true,
  captureConsole: true,
  captureNetwork: true,
  captureNetworkBodies: true,
  captureFullResponseBody: false,
  captureFrameworkState: true,
  captureCircleGesture: true,
  idlePauseTimeoutMs: DEFAULT_IDLE_PAUSE_TIMEOUT_MS,
  privacyMode: "safe" as "safe" | "strict" | "raw",
};
type PopupRecOpts = typeof INITIAL_REC_OPTS;

const BASE_RECORDING_DEFAULTS = {
  captureSource: "tab" as const,
  autoTrackDerivedTabs: true,
  mediaTimesliceMs: DEFAULT_RECORDING_OPTIONS.mediaTimesliceMs,
  videoBitsPerSecond: VIDEO_BITRATE_BY_COMPRESSION.balanced,
  maxSessionBytes: DEFAULT_RECORDING_OPTIONS.maxSessionBytes,
  maxResponseBodyBytes: DEFAULT_RECORDING_OPTIONS.maxResponseBodyBytes,
};

const evidenceLabel = (ev: EvidenceSummary) =>
  EVIDENCE_LABEL_KEYS[ev.kind] ? t(EVIDENCE_LABEL_KEYS[ev.kind]) : ev.kind;
const evidenceStateLabel = (st: string) =>
  EVIDENCE_STATE_KEYS[st] ? t(EVIDENCE_STATE_KEYS[st]) : st;

function buildActiveEvidence(session?: RecordingSession): EvidenceSummary[] {
  if (!session) return [];
  const hasIssue = (source: string) =>
    session.quality.issues.some((e) => e.source === source);
  const st = (enabled: boolean, source: string) =>
    !enabled ? "disabled" : hasIssue(source) ? "partial" : "captured";
  const rows: Array<
    [EvidenceSummary["kind"], EvidenceSummary["state"], number]
  > = [
    ["video", st(session.options.captureVideo, "media"), 0],
    [
      "screenshots",
      st(session.options.captureScreenshots, "screenshot"),
      session.quality.primaryScreenshotCount,
    ],
    [
      "issueScenes",
      hasIssue("issue-scene") ? "partial" : "captured",
      session.quality.issueSceneCount ?? 0,
    ],
    [
      "console",
      st(session.options.captureConsole, "debugger"),
      session.quality.consoleEntryCount,
    ],
    [
      "network",
      st(session.options.captureNetwork, "debugger"),
      session.quality.networkEntryCount,
    ],
    [
      "networkBodies",
      session.options.captureNetworkBodies ? "pending" : "disabled",
      0,
    ],
    [
      "frameworkStates",
      session.options.captureFrameworkState ? "captured" : "disabled",
      0,
    ],
  ];
  return rows.map(([kind, state, count]) => ({
    kind,
    state,
    count,
    sizeBytes: 0,
    detail: "",
  }));
}

function mergeStoredRecOpts(
  prev: PopupRecOpts,
  last: Partial<RecordingOptions>
): PopupRecOpts {
  const pickBool = (v: unknown, fallback: boolean) =>
    typeof v === "boolean" ? v : fallback;
  return {
    captureVideo: pickBool(last.captureVideo, prev.captureVideo),
    captureAudio: pickBool(last.captureAudio, prev.captureAudio),
    captureScreenshots: pickBool(
      last.captureScreenshots,
      prev.captureScreenshots
    ),
    captureConsole: pickBool(last.captureConsole, prev.captureConsole),
    captureNetwork: pickBool(last.captureNetwork, prev.captureNetwork),
    captureNetworkBodies:
      typeof last.captureNetworkBodies === "boolean" || last.captureNetwork
        ? true
        : prev.captureNetworkBodies,
    captureFullResponseBody:
      typeof last.captureFullResponseBody === "boolean"
        ? last.captureFullResponseBody && last.captureNetworkBodies !== false
        : prev.captureFullResponseBody,
    captureFrameworkState: pickBool(
      last.captureFrameworkState,
      prev.captureFrameworkState
    ),
    captureCircleGesture: pickBool(
      last.captureCircleGesture,
      prev.captureCircleGesture
    ),
    idlePauseTimeoutMs:
      last.idlePauseTimeoutMs !== undefined
        ? normalizeIdlePauseTimeoutMs(
            last.idlePauseTimeoutMs,
            prev.idlePauseTimeoutMs
          )
        : prev.idlePauseTimeoutMs,
    privacyMode:
      last.privacyMode === "safe" ||
      last.privacyMode === "strict" ||
      last.privacyMode === "raw"
        ? last.privacyMode
        : prev.privacyMode,
  };
}

async function resolveTargetTab(): Promise<chrome.tabs.Tab | undefined> {
  const forcedTabId = new URLSearchParams(window.location.search).get("tabId");
  let tab = forcedTabId
    ? await chrome.tabs.get(Number(forcedTabId)).catch(() => undefined)
    : undefined;
  if (!tab)
    tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (tab?.url?.startsWith("chrome-extension://")) {
    const webTab = (await chrome.tabs.query({})).find(
      (tb) => tb.url && /^https?:\/\//.test(tb.url)
    );
    if (webTab) tab = webTab;
  }
  return tab;
}

export function PopupApp() {
  const { send } = useRpc();
  const {
    activeSession,
    timerText,
    active,
    previewReady,
    controlsLocked,
    updateSessionState,
  } = useSessionState();

  const [currentView, setCurrentView] = useState<"record" | "history">(
    "record"
  );
  const [activeTab, setActiveTab] = useState<chrome.tabs.Tab | undefined>();
  const [errorText, setErrorText] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [showWorkflowGuide, setShowWorkflowGuide] = useState(false);
  const [recOpts, setRecOpts] = useState<PopupRecOpts>(INITIAL_REC_OPTS);
  const [i18nVersion, setI18nVersion] = useState(0);

  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [sessions, setSessions] = useState<SessionOverview[]>([]);
  const [storage, setStorage] = useState<StorageOverview | undefined>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyRequestIdRef = useRef(0);
  const optionsLoadedRef = useRef(false);

  const [confirmModal, setConfirmModal] = useState<{
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);

  const {
    captureVideo,
    captureAudio,
    captureScreenshots,
    captureConsole,
    captureNetwork,
    captureNetworkBodies,
    captureFullResponseBody,
    captureFrameworkState,
    captureCircleGesture,
    idlePauseTimeoutMs,
    privacyMode,
  } = recOpts;

  const setOpt = useCallback(
    <K extends keyof PopupRecOpts>(key: K, value: PopupRecOpts[K]) =>
      setRecOpts((prev) => ({ ...prev, [key]: value })),
    []
  );

  const refreshRecord = useCallback(async () => {
    try {
      setActiveTab(await resolveTargetTab());
      const result = await send("session/status", {});
      if (result.ok) updateSessionState(result.data?.session);
    } catch (err) {
      setErrorText(String(err));
    }
  }, [send, updateSessionState]);

  const refreshHistory = useCallback(
    async (query = searchQuery) => {
      const requestId = ++historyRequestIdRef.current;
      setHistoryLoading(true);
      try {
        const [sessionsResult, storageResult] = await Promise.all([
          send("session/list", { query }),
          send("storage/get", {}),
        ]);
        if (requestId !== historyRequestIdRef.current) return;
        if (sessionsResult.ok)
          setSessions(
            (sessionsResult.data?.sessions ?? []) as SessionOverview[]
          );
        if (storageResult.ok && storageResult.data?.storage) {
          setStorage(storageResult.data.storage as StorageOverview);
        }
      } catch (err) {
        if (requestId === historyRequestIdRef.current)
          setErrorText(String(err));
      } finally {
        if (requestId === historyRequestIdRef.current) setHistoryLoading(false);
      }
    },
    [searchQuery, send]
  );

  useEffect(() => {
    if (typeof window !== "undefined") window.scrollTo(0, 0);
    focusHistorySearchOnEntry({
      currentView,
      getSearchInput: () => document.getElementById("search"),
    });
  }, [currentView]);

  useEffect(() => {
    void initThemePreference();
    const unsubTheme = subscribeThemeChanges();
    const unsubLang = onLanguagePreferenceChange(() => {
      applyI18n();
      document.documentElement.lang = getLocale();
      setI18nVersion((v) => v + 1);
    });
    void initI18nPreference().then(() => {
      applyI18n();
      document.documentElement.lang = getLocale();
      setI18nVersion((v) => v + 1);
    });
    void refreshRecord();
    void (async () => {
      try {
        const stored = (await chrome.storage.local.get([
          "last-recording-options",
          "workflowGuideViewCount",
        ])) as {
          "last-recording-options"?: Partial<RecordingOptions>;
          workflowGuideViewCount?: number;
        };
        const viewCount =
          typeof stored?.workflowGuideViewCount === "number"
            ? stored.workflowGuideViewCount
            : 0;
        if (viewCount < MAX_WORKFLOW_GUIDE_VIEWS) {
          setShowWorkflowGuide(true);
          void chrome.storage.local
            .set({ workflowGuideViewCount: viewCount + 1 })
            .catch(() => undefined);
        }
        if (stored?.["last-recording-options"]) {
          setRecOpts((prev) =>
            mergeStoredRecOpts(prev, stored["last-recording-options"]!)
          );
        }
      } catch {
        // 存储不可用时静默跳过
      } finally {
        optionsLoadedRef.current = true;
      }
    })();
    return () => {
      unsubTheme();
      unsubLang();
    };
  }, []);

  useEffect(() => {
    if (!optionsLoadedRef.current) return;
    const options: RecordingOptions = {
      ...BASE_RECORDING_DEFAULTS,
      captureVideo,
      captureAudio: captureVideo ? captureAudio : false,
      captureScreenshots,
      captureConsole,
      captureNetwork,
      captureNetworkBodies,
      captureFullResponseBody: captureNetworkBodies
        ? captureFullResponseBody
        : false,
      captureFrameworkState,
      captureCircleGesture,
      idlePauseTimeoutMs,
      privacyMode,
    };
    void chrome.storage.local
      .set({ "last-recording-options": options })
      .catch(() => undefined);
  }, [recOpts]);

  const responseBodyPolicy: "disabled" | "standard" | "full" = useMemo(
    () => (captureFullResponseBody ? "full" : "standard"),
    [captureFullResponseBody]
  );

  const handleSetResponseBodyPolicy = useCallback(
    (policy: "disabled" | "standard" | "full") =>
      setRecOpts((prev) => ({
        ...prev,
        captureNetworkBodies: true,
        captureFullResponseBody: policy === "full",
      })),
    []
  );

  const handleSetIdlePauseTimeoutMs = useCallback(
    (ms: number) => {
      const normalized = normalizeIdlePauseTimeoutMs(ms);
      setOpt("idlePauseTimeoutMs", normalized);
      // 同步回 app-settings 且不反向覆盖 last-recording-options，避免与 Options 设置页状态分叉
      void saveAppSettings(
        (prev) => ({
          ...prev,
          defaultRecording: {
            ...prev.defaultRecording,
            idlePauseTimeoutMs: normalized,
          },
        }),
        { mirrorLegacy: false }
      ).catch(() => undefined);
    },
    [setOpt]
  );

  useEffect(() => {
    if (!errorText) return;
    const timer = window.setTimeout(() => setErrorText(""), 6000);
    return () => window.clearTimeout(timer);
  }, [errorText]);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearchQuery(searchQuery),
      HISTORY_SEARCH_DEBOUNCE_MS
    );
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (currentView === "history") void refreshHistory(debouncedSearchQuery);
  }, [currentView, debouncedSearchQuery]);

  useEffect(() => {
    if (!confirmModal) return;
    const activeEl = document.activeElement;
    return bindConfirmDialogDismiss({
      trigger:
        activeEl && activeEl !== document.body
          ? (activeEl as HTMLElement)
          : null,
      cancelButton: confirmCancelRef.current,
      onCancel: () => setConfirmModal(null),
    });
  }, [confirmModal]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const action = resolvePopupEscape({
        view: currentView,
        modalOpen: Boolean(confirmModal),
        searchFocused:
          (document.activeElement as HTMLElement | null)?.id === "search",
        searchQuery,
      });
      if (action.kind === "none") return;
      event.preventDefault();
      event.stopPropagation();
      if (action.kind === "clear-search") setSearchQuery("");
      else setCurrentView("record");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentView, confirmModal, searchQuery]);

  const handleStart = useCallback(async () => {
    if (!activeTab?.id) return;
    if (!captureVideo && captureAudio) {
      setErrorText(t("audioNeedsVideo"));
      return;
    }
    const options: RecordingOptions = {
      ...BASE_RECORDING_DEFAULTS,
      ...recOpts,
      captureAudio: captureVideo ? captureAudio : false,
      captureNetworkBodies: captureNetwork ? captureNetworkBodies : false,
      captureFullResponseBody:
        captureNetwork && captureNetworkBodies
          ? captureFullResponseBody
          : false,
      captureCircleGesture,
      idlePauseTimeoutMs,
    };
    void chrome.storage.local
      .set({
        "last-recording-options": {
          ...options,
          captureNetworkBodies,
          captureFullResponseBody: captureNetworkBodies
            ? captureFullResponseBody
            : false,
        },
      })
      .catch(() => undefined);

    setErrorText("");
    setStarting(true);
    try {
      const url = activeTab.url ?? "";
      const isRemoteHttp =
        /^https?:\/\//.test(url) &&
        !url.includes("127.0.0.1") &&
        !url.includes("localhost");
      if (isRemoteHttp) {
        const hasPermission = await chrome.permissions
          .contains({ origins: ["http://*/*", "https://*/*"] })
          .catch(() => false);
        if (!hasPermission) {
          await chrome.storage.local.set({
            pendingRecordingRequest: { tabId: activeTab.id, options },
          });
          await chrome.tabs.create({
            url: chrome.runtime.getURL("permission.html"),
          });
          window.close();
          return;
        }
      }
      const result = await send("session/start", {
        tabId: activeTab.id!,
        options,
        commandId: crypto.randomUUID(),
      });
      if (!result.ok) throw new Error(result.error || t("startFailed"));
      updateSessionState(result.data?.session);
    } catch (error) {
      setErrorText(String(error));
      await refreshRecord();
    } finally {
      setStarting(false);
    }
  }, [activeTab, recOpts, refreshRecord, send, updateSessionState]);

  const handleStop = useCallback(async () => {
    setErrorText("");
    try {
      const appSettings = await loadAppSettings().catch(
        () => DEFAULT_APP_SETTINGS
      );
      const result = await send("session/stop", {
        commandId: crypto.randomUUID(),
        silentExport: true,
      });
      if (!result.ok) throw new Error(result.error || t("stopFailed"));
      const exportFailure = getSilentExportFailure(
        { ok: result.ok, session: result.data?.session },
        t("stopFailed")
      );
      if (exportFailure) {
        updateSessionState(result.data?.session);
        throw new Error(exportFailure);
      }
      const prompt = result.data?.session?.silentPrompt;
      if (prompt && appSettings.workflow.autoCopyPrompt !== false) {
        await copyTextToClipboard(prompt)
          .then(() => void incrementPromptCopyCount().catch(() => undefined))
          .catch(() => undefined);
      }
      updateSessionState(result.data?.session);
      const stoppedSessionId = result.data?.session?.id;
      if (appSettings.workflow.stopAction === "preview" && stoppedSessionId) {
        await send("session/open-preview", {
          sessionId: stoppedSessionId,
          fromStopExport: true,
          exportMode: "ai",
        });
      }
    } catch (error) {
      setErrorText(String(error));
    }
  }, [send, updateSessionState]);

  const handleOpenPreview = useCallback(
    (sessionId?: string) => {
      const id = sessionId || activeSession?.id;
      if (id) void send("session/open-preview", { sessionId: id });
    },
    [activeSession, send]
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      const res = await send("session/delete", { sessionId });
      if (!res.ok) setErrorText(res.error || t("deleteFailed"));
      else await refreshHistory();
    },
    [refreshHistory, send]
  );

  const handleRenameSession = useCallback(
    async (sessionId: string, title: string) => {
      const res = await send("session/rename", { sessionId, title });
      if (!res.ok) return setErrorText(res.error || t("renameFailed"));
      const customTitle = title.trim() || undefined;
      setSessions((prev) =>
        prev.map((it) =>
          it.session.id === sessionId
            ? { ...it, session: { ...it.session, customTitle } }
            : it
        )
      );
    },
    [send]
  );

  const handleResumeSession = useCallback(
    async (sessionId: string) => {
      const res = await send("session/resume", {
        sessionId,
        commandId: crypto.randomUUID(),
      });
      if (!res.ok) setErrorText(res.error || t("resumeFailed"));
      else {
        setCurrentView("record");
        updateSessionState(res.data?.session);
      }
    },
    [send, updateSessionState]
  );

  const handleClearHistory = useCallback(() => {
    setConfirmModal({
      message: t("clearHistoryPrompt"),
      onConfirm: async () => {
        const res = await send("storage/clear-all", {});
        if (!res.ok) setErrorText(res.error || t("clearHistoryFailed"));
        else await refreshHistory();
      },
    });
  }, [refreshHistory, send]);

  const getStatusText = useCallback(() => {
    if (active) {
      if (activeSession?.timeline.isPaused) return t("idlePaused");
      if (activeSession?.status === "PREPARING") return t("recordingStarting");
      if (activeSession?.status === "DEGRADED") return t("recordingDegraded");
      return t("recording");
    }
    return previewReady ? t("recordingCompleted") : t("notRecording");
  }, [
    active,
    previewReady,
    activeSession?.status,
    activeSession?.timeline.isPaused,
  ]);

  const isRecord = currentView === "record";

  return (
    <main className="shell" key={i18nVersion}>
      <header
        id="main-header"
        className="brand"
        style={{ display: isRecord ? "flex" : "none" }}
      >
        <div className="brand-left">
          <img src="icons/icon_idle_48.png" alt="Bug Lens" />
          <h1>Bug Lens</h1>
        </div>
        <div className="header-actions">
          <button
            className="icon-action-btn tab"
            onClick={() => setCurrentView("history")}
            title={t("history")}
            data-tooltip={t("history")}
            data-tooltip-pos="down"
          >
            <Icon name="clock" size={15} />
          </button>
          <button
            className="icon-action-btn tab"
            onClick={() =>
              typeof chrome !== "undefined" &&
              void chrome.runtime?.openOptionsPage?.()
            }
            title={t("settingsTitle")}
            data-tooltip={t("settingsTitle")}
            data-tooltip-pos="down"
          >
            <Icon name="settings" size={15} />
          </button>
        </div>
      </header>

      <header
        id="history-header"
        className="history-header-bar"
        style={{ display: isRecord ? "none" : "flex" }}
      >
        <button
          className="back-btn tab"
          onClick={() => setCurrentView("record")}
          title={t("backToRecord")}
          data-tooltip={t("backToRecord")}
          data-tooltip-pos="down"
        >
          <Icon name="arrow-left" size={14} />
          <span>{t("history")}</span>
        </button>
        <div className="history-actions">
          <button
            id="cleanup"
            className="icon-action-btn"
            onClick={handleClearHistory}
            title={t("cleanupExpired")}
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      </header>

      <section
        id="record-view"
        style={{ display: isRecord ? "block" : "none" }}
      >
        <RecordPanel
          activeSession={activeSession}
          activeTab={activeTab}
          active={active}
          ready={previewReady}
          timerText={timerText}
          starting={starting}
          showWorkflowGuide={showWorkflowGuide}
          getStatusText={getStatusText}
          activeEvidence={buildActiveEvidence}
          evidenceLabel={evidenceLabel}
          evidenceStateLabel={evidenceStateLabel}
          onStart={handleStart}
          onStop={handleStop}
          onOpenPreview={() => handleOpenPreview()}
          onStartNew={() => updateSessionState(undefined)}
          onError={setErrorText}
        />
        <OptionsGrid
          controlsLocked={controlsLocked}
          advancedOpen={advancedOpen}
          {...recOpts}
          responseBodyPolicy={responseBodyPolicy}
          onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
          onSetCaptureVideo={(v) => setOpt("captureVideo", v)}
          onSetCaptureAudio={(v) => setOpt("captureAudio", v)}
          onSetCaptureScreenshots={(v) => setOpt("captureScreenshots", v)}
          onSetCaptureConsole={(v) => setOpt("captureConsole", v)}
          onSetCaptureNetwork={(v) => setOpt("captureNetwork", v)}
          onSetCaptureNetworkBodies={(v) => setOpt("captureNetworkBodies", v)}
          onSetCaptureFullResponseBody={(v) =>
            setOpt("captureFullResponseBody", v)
          }
          onSetResponseBodyPolicy={handleSetResponseBodyPolicy}
          onSetCaptureFrameworkState={(v) => setOpt("captureFrameworkState", v)}
          onSetCaptureCircleGesture={(v) => setOpt("captureCircleGesture", v)}
          onSetIdlePauseTimeoutMs={handleSetIdlePauseTimeoutMs}
          onSetPrivacyMode={(v) => setOpt("privacyMode", v)}
        />
      </section>

      <section
        id="history-view"
        style={{ display: isRecord ? "none" : "block" }}
      >
        <HistoryList
          searchQuery={searchQuery}
          sessions={sessions}
          storage={storage}
          loading={historyLoading}
          formatBytes={formatBytes}
          evidenceLabel={evidenceLabel}
          evidenceStateLabel={evidenceStateLabel}
          onSearchChange={setSearchQuery}
          onOpenPreview={handleOpenPreview}
          onDeleteSession={handleDeleteSession}
          onRenameSession={handleRenameSession}
          onResumeSession={handleResumeSession}
        />
      </section>

      {errorText && (
        <div id="error" className="error" role="alert">
          <span className="error-text">{errorText}</span>
          <button
            id="error-close"
            className="error-close"
            aria-label={t("dismissError")}
            title={t("dismissError")}
            onClick={() => setErrorText("")}
          >
            ×
          </button>
        </div>
      )}

      {confirmModal && (
        <div className="confirm-overlay">
          <div
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-message"
          >
            <div id="confirm-message" className="confirm-message">
              {confirmModal.message}
            </div>
            <div className="confirm-actions">
              <button
                ref={confirmCancelRef}
                className="btn-confirm-cancel"
                onClick={() => setConfirmModal(null)}
              >
                {t("cancelShort")}
              </button>
              <button
                className="btn-confirm-danger"
                onClick={() => {
                  confirmModal.onConfirm();
                  setConfirmModal(null);
                }}
              >
                {t("expectedConfirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
