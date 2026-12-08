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
import { copyTextToClipboard } from "../shared/clipboard";
import { DEFAULT_APP_SETTINGS, loadAppSettings } from "../shared/settings.ts";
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

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo(0, 0);
    }
  }, [currentView]);
  const [activeTab, setActiveTab] = useState<chrome.tabs.Tab | undefined>(
    undefined
  );
  const [errorText, setErrorText] = useState<string>("");
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);
  // 启动录制是异步慢操作（权限检查/取流/内容脚本注入）：提交期间置位，
  // 用于禁用开始按钮并提供"正在启动"反馈，防止重复点击触发二次启动。
  const [starting, setStarting] = useState<boolean>(false);
  // 新手 3 步工作流认知卡片展示门控：基于 local storage 计数前 5 次展示
  const [showWorkflowGuide, setShowWorkflowGuide] = useState<boolean>(false);

  // 录制选项状态
  const [captureVideo, setCaptureVideo] = useState<boolean>(true);
  const [captureAudio, setCaptureAudio] = useState<boolean>(false);
  const [captureScreenshots, setCaptureScreenshots] = useState<boolean>(true);
  const [captureConsole, setCaptureConsole] = useState<boolean>(true);
  const [captureNetwork, setCaptureNetwork] = useState<boolean>(true);
  const [captureNetworkBodies, setCaptureNetworkBodies] =
    useState<boolean>(true);
  const [captureFullResponseBody, setCaptureFullResponseBody] =
    useState<boolean>(false);
  const [captureFrameworkState, setCaptureFrameworkState] =
    useState<boolean>(true);
  const [privacyMode, setPrivacyMode] = useState<"safe" | "strict" | "raw">(
    "safe"
  );
  const [i18nVersion, setI18nVersion] = useState<number>(0);

  // 历史记录状态
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState<string>("");
  const [sessions, setSessions] = useState<SessionOverview[]>([]);
  const [storage, setStorage] = useState<StorageOverview | undefined>(
    undefined
  );
  // 历史列表是否正在加载：加载期间禁止渲染"无匹配记录"空状态，
  // 避免后台全量扫描 IndexedDB 期间向用户谎报"没有记录"。
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  // 单调递增请求序号：防抖查询与视图切换可能重叠，只采纳最新一次请求的结果
  const historyRequestIdRef = useRef(0);
  // 录制配置加载守卫：防止初始化前 React 默认值覆盖已存盘的用户配置
  const optionsLoadedRef = useRef(false);
  const [, setLocaleVersion] = useState(0);

  useEffect(() => {
    void initThemePreference();
    const unsubTheme = subscribeThemeChanges();
    const unsubLang = onLanguagePreferenceChange(() => {
      applyI18n();
      document.documentElement.lang = getLocale();
      setLocaleVersion((v) => v + 1);
    });
    void (async () => {
      await initI18nPreference();
      applyI18n();
      document.documentElement.lang = getLocale();
      setLocaleVersion((v) => v + 1);
    })();
    refreshRecord();
    void (async () => {
      try {
        // 首次引导已迁移至 GitHub Pages 网页（安装后自动打开），扩展内不再内嵌引导
        const stored = (await chrome.storage.local.get([
          "last-recording-options",
          "workflowGuideViewCount",
        ])) as {
          "last-recording-options"?: Partial<RecordingOptions>;
          workflowGuideViewCount?: number;
        };
        // 认知卡片前 5 次打开展示门控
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
        // 回填上次录制选项，保证 Popup 与全局快捷键使用一致的配置
        const last = stored?.["last-recording-options"];
        if (last) {
          if (typeof last.captureVideo === "boolean")
            setCaptureVideo(last.captureVideo);
          if (typeof last.captureAudio === "boolean")
            setCaptureAudio(last.captureAudio);
          if (typeof last.captureScreenshots === "boolean")
            setCaptureScreenshots(last.captureScreenshots);
          if (typeof last.captureConsole === "boolean")
            setCaptureConsole(last.captureConsole);
          if (typeof last.captureNetwork === "boolean") {
            setCaptureNetwork(last.captureNetwork);
            if (last.captureNetwork) {
              setCaptureNetworkBodies(true);
            }
          }
          if (typeof last.captureNetworkBodies === "boolean")
            setCaptureNetworkBodies(true);
          if (typeof last.captureFullResponseBody === "boolean")
            setCaptureFullResponseBody(
              last.captureFullResponseBody &&
                last.captureNetworkBodies !== false
            );
          if (typeof last.captureFrameworkState === "boolean")
            setCaptureFrameworkState(last.captureFrameworkState);
          if (
            last.privacyMode === "safe" ||
            last.privacyMode === "strict" ||
            last.privacyMode === "raw"
          )
            setPrivacyMode(last.privacyMode);
        }
      } catch {
        // 存储不可用时静默跳过引导与选项回填
      } finally {
        optionsLoadedRef.current = true;
      }
    })();
    return () => {
      unsubTheme();
      unsubLang();
    };
  }, []);

  // 配置修改即存盘（Auto-save on Change）：用户在 Popup 中切换任意选项即时持久化，
  // 避免未触发录制直接关闭弹窗导致配置丢失，并确保全局快捷键始终同步最新选择。
  useEffect(() => {
    if (!optionsLoadedRef.current) return;
    const options: RecordingOptions = {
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
      privacyMode,
      captureSource: "tab",
      autoTrackDerivedTabs: true,
      mediaTimesliceMs: DEFAULT_RECORDING_OPTIONS.mediaTimesliceMs,
      videoBitsPerSecond: VIDEO_BITRATE_BY_COMPRESSION.balanced,
      maxSessionBytes: DEFAULT_RECORDING_OPTIONS.maxSessionBytes,
      maxResponseBodyBytes: DEFAULT_RECORDING_OPTIONS.maxResponseBodyBytes,
    };
    void chrome.storage.local
      .set({ "last-recording-options": options })
      .catch(() => undefined);
  }, [
    captureVideo,
    captureAudio,
    captureScreenshots,
    captureConsole,
    captureNetwork,
    captureNetworkBodies,
    captureFullResponseBody,
    captureFrameworkState,
    privacyMode,
  ]);

  const responseBodyPolicy: "disabled" | "standard" | "full" = useMemo(() => {
    if (captureFullResponseBody) return "full";
    return "standard";
  }, [captureFullResponseBody]);

  const handleSetResponseBodyPolicy = useCallback(
    (policy: "disabled" | "standard" | "full") => {
      setCaptureNetworkBodies(true);
      setCaptureFullResponseBody(policy === "full");
    },
    []
  );

  // 错误提示自动消失：出现后 6 秒自动清除，避免残留阻塞弹窗空间
  useEffect(() => {
    if (!errorText) return;
    const timer = window.setTimeout(() => setErrorText(""), 6000);
    return () => window.clearTimeout(timer);
  }, [errorText]);

  const activeEvidence = useCallback(
    (session?: RecordingSession): EvidenceSummary[] => {
      if (!session) return [];
      const issue = (source: string) =>
        session.quality.issues.some((entry) => entry.source === source);
      const state = (enabled: boolean, source: string) =>
        !enabled ? "disabled" : issue(source) ? "partial" : "captured";
      return [
        {
          kind: "video",
          state: state(session.options.captureVideo, "media"),
          count: 0,
          sizeBytes: 0,
          detail: "",
        },
        {
          kind: "screenshots",
          state: state(session.options.captureScreenshots, "screenshot"),
          count: session.quality.primaryScreenshotCount,
          sizeBytes: 0,
          detail: "",
        },
        {
          kind: "issueScenes",
          state: session.quality.issues.some(
            (entry) => entry.source === "issue-scene"
          )
            ? "partial"
            : "captured",
          count: session.quality.issueSceneCount ?? 0,
          sizeBytes: 0,
          detail: "",
        },
        {
          kind: "console",
          state: state(session.options.captureConsole, "debugger"),
          count: session.quality.consoleEntryCount,
          sizeBytes: 0,
          detail: "",
        },
        {
          kind: "network",
          state: state(session.options.captureNetwork, "debugger"),
          count: session.quality.networkEntryCount,
          sizeBytes: 0,
          detail: "",
        },
        {
          kind: "networkBodies",
          state: !session.options.captureNetworkBodies ? "disabled" : "pending",
          count: 0,
          sizeBytes: 0,
          detail: "",
        },
        {
          kind: "frameworkStates",
          state: !session.options.captureFrameworkState
            ? "disabled"
            : "captured",
          count: 0,
          sizeBytes: 0,
          detail: "",
        },
      ];
    },
    []
  );

  const evidenceLabel = useCallback((evidence: EvidenceSummary): string => {
    const map: Record<string, string> = {
      video: t("video"),
      audio: t("audio"),
      screenshots: t("clickScreenshots"),
      issueScenes: t("issueScenes"),
      console: t("console"),
      network: t("network"),
      networkBodies: t("responseBodies"),
      frameworkStates: t("frameworkStates"),
    };
    return map[evidence.kind] ?? evidence.kind;
  }, []);

  const evidenceStateLabel = useCallback((state: string): string => {
    const map: Record<string, string> = {
      captured: t("statusCaptured"),
      partial: t("statusPartial"),
      failed: t("statusFailed"),
      redacted: t("statusRedacted"),
      pending: t("statusPending"),
      disabled: t("statusDisabled"),
    };
    return map[state] ?? state;
  }, []);

  const refreshRecord = async () => {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const forcedTabId = urlParams.get("tabId");
      let targetTab: chrome.tabs.Tab | undefined;
      if (forcedTabId) {
        targetTab = await chrome.tabs
          .get(Number(forcedTabId))
          .catch(() => undefined);
      }
      if (!targetTab) {
        const tabs = await chrome.tabs.query({
          active: true,
          currentWindow: true,
        });
        targetTab = tabs[0];
      }
      if (targetTab?.url?.startsWith("chrome-extension://")) {
        const allTabs = await chrome.tabs.query({});
        const webTab = allTabs.find(
          (t) =>
            t.url &&
            (t.url.startsWith("http://") || t.url.startsWith("https://"))
        );
        if (webTab) targetTab = webTab;
      }
      setActiveTab(targetTab);
      const result = await send("session/status", {});
      if (result.ok) updateSessionState(result.data?.session);
    } catch (err) {
      setErrorText(String(err));
    }
  };

  const refreshHistory = async (query = searchQuery) => {
    const requestId = ++historyRequestIdRef.current;
    setHistoryLoading(true);
    try {
      const [sessionsResult, storageResult] = await Promise.all([
        send("session/list", { query }),
        send("storage/get", {}),
      ]);
      // 仅采纳最新一次请求的结果，防止防抖查询与视图切换的竞态覆盖
      if (requestId !== historyRequestIdRef.current) return;
      if (sessionsResult.ok)
        setSessions((sessionsResult.data?.sessions ?? []) as SessionOverview[]);
      if (storageResult.ok && storageResult.data?.storage) {
        setStorage(storageResult.data.storage as StorageOverview);
      }
    } catch (err) {
      if (requestId === historyRequestIdRef.current) {
        setErrorText(String(err));
      }
    } finally {
      if (requestId === historyRequestIdRef.current) {
        setHistoryLoading(false);
      }
    }
  };

  // 历史搜索只在用户暂停输入后查询，首次打开历史页仍立即加载。
  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearchQuery(searchQuery),
      HISTORY_SEARCH_DEBOUNCE_MS
    );
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (currentView === "history") {
      void refreshHistory(debouncedSearchQuery);
    }
  }, [currentView, debouncedSearchQuery]);

  // 进入历史视图时把焦点交给搜索框（主操作控件直达）：历史视图的核心任务
  // 是检索会话，搜索框是唯一主输入控件，进入即聚焦可省去「点历史图标 → 再点
  // 搜索框」的一次多余点击；同时让 popup-escape 的两段式语义（焦点在搜索框
  // 且有关键词 → 第一下 Escape 清空搜索）成为进入历史视图的自然默认态。
  useEffect(() => {
    focusHistorySearchOnEntry({
      currentView,
      getSearchInput: () => document.getElementById("search"),
    });
  }, [currentView]);

  // 扩展内自定义确认弹窗的状态（替代浏览器原生 window.confirm）
  const [confirmModal, setConfirmModal] = useState<{
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);

  // 确认框的标准对话框交互：打开聚焦安全默认操作（取消）、Escape 取消、
  // 关闭后焦点归还触发元素（与全应用「Escape 取消当前层」惯例保持一致）
  useEffect(() => {
    if (!confirmModal) return;
    const active = document.activeElement;
    const trigger =
      active && active !== document.body ? (active as HTMLElement) : null;
    return bindConfirmDialogDismiss({
      trigger,
      cancelButton: confirmCancelRef.current,
      onCancel: () => setConfirmModal(null),
    });
  }, [confirmModal]);

  // 历史视图的 Escape 语义（两段式，对齐全应用「Escape 取消当前层」惯例）：
  // 搜索框有词时第一下清空搜索，其余情况返回录制视图；根层或确认弹窗
  // 打开时完全放行（弹窗由 bindConfirmDialogDismiss 自理，避免双重触发）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const active = document.activeElement as HTMLElement | null;
      const action = resolvePopupEscape({
        view: currentView,
        modalOpen: Boolean(confirmModal),
        searchFocused: active?.id === "search",
        searchQuery,
      });
      if (action.kind === "none") return;
      // 阻止默认行为与传播，避免浏览器把 Escape 当作「关闭整个 popup」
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
      captureVideo,
      captureAudio: captureVideo ? captureAudio : false,
      captureScreenshots,
      captureConsole,
      captureNetwork,
      captureNetworkBodies: captureNetwork ? captureNetworkBodies : false,
      captureFullResponseBody:
        captureNetwork && captureNetworkBodies
          ? captureFullResponseBody
          : false,
      captureFrameworkState,
      privacyMode,
      captureSource: "tab",
      autoTrackDerivedTabs: true,
      mediaTimesliceMs: DEFAULT_RECORDING_OPTIONS.mediaTimesliceMs,
      videoBitsPerSecond: VIDEO_BITRATE_BY_COMPRESSION.balanced,
      maxSessionBytes: DEFAULT_RECORDING_OPTIONS.maxSessionBytes,
      maxResponseBodyBytes: DEFAULT_RECORDING_OPTIONS.maxResponseBodyBytes,
    };

    // 持久化最近一次选项，供全局快捷键一键录制与弹窗回填复用
    const persistedOptions: RecordingOptions = {
      ...options,
      captureNetworkBodies,
      captureFullResponseBody: captureNetworkBodies
        ? captureFullResponseBody
        : false,
    };
    void chrome.storage.local
      .set({ "last-recording-options": persistedOptions })
      .catch(() => undefined);

    setErrorText("");
    setStarting(true);
    try {
      // 非 localhost 的 http/https 页面需要全站访问权限才能注入采集脚本；
      // 未授权时引导用户到权限授权中转页主动授权（走用户授权流程）。
      const isLocalhost =
        activeTab.url?.includes("127.0.0.1") ||
        activeTab.url?.includes("localhost");
      const isHttpOrHttps =
        (activeTab.url?.startsWith("http://") ||
          activeTab.url?.startsWith("https://")) &&
        !isLocalhost;
      if (isHttpOrHttps) {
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
      // 无论成功/失败/授权跳转，都在启动流程结束后复位 pending 状态
      setStarting(false);
    }
  }, [
    activeTab,
    captureVideo,
    captureAudio,
    captureScreenshots,
    captureConsole,
    captureNetwork,
    captureNetworkBodies,
    captureFullResponseBody,
    captureFrameworkState,
    privacyMode,
  ]);

  const handleStop = useCallback(async () => {
    setErrorText("");
    try {
      const appSettings = await loadAppSettings().catch(
        () => DEFAULT_APP_SETTINGS
      );
      const shouldAutoCopy = appSettings.workflow.autoCopyPrompt !== false;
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
      if (prompt && shouldAutoCopy) {
        try {
          await copyTextToClipboard(prompt);
          void incrementPromptCopyCount().catch(() => undefined);
        } catch {
          // 忽略
        }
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
  }, []);

  const handleOpenPreview = useCallback(
    (sessionId?: string) => {
      const id = sessionId || activeSession?.id;
      if (id) {
        void send("session/open-preview", { sessionId: id });
      }
    },
    [activeSession]
  );

  const handleStartNew = useCallback(() => {
    // 重置客户端会话状态回到闲置态：已完成的会话仍保留在历史中，
    // 用户可重新调整选项并点击「开始录制」开启下一次录制。
    updateSessionState(undefined);
  }, [updateSessionState]);

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      const result = await send("session/delete", { sessionId });
      if (!result.ok) setErrorText(result.error || t("deleteFailed"));
      else await refreshHistory();
    },
    [searchQuery]
  );

  const handleRenameSession = useCallback(
    async (sessionId: string, title: string) => {
      const result = await send("session/rename", { sessionId, title });
      if (!result.ok) {
        setErrorText(result.error || t("renameFailed"));
      } else {
        setSessions((prev) =>
          prev.map((item) =>
            item.session.id === sessionId
              ? {
                  ...item,
                  session: {
                    ...item.session,
                    customTitle: title.trim() || undefined,
                  },
                }
              : item
          )
        );
      }
    },
    [send]
  );

  const handleResumeSession = useCallback(async (sessionId: string) => {
    const result = await send("session/resume", {
      sessionId,
      commandId: crypto.randomUUID(),
    });
    if (!result.ok) setErrorText(result.error || t("resumeFailed"));
    else {
      setCurrentView("record");
      updateSessionState(result.data?.session);
    }
  }, []);

  const handleClearHistory = useCallback(() => {
    setConfirmModal({
      message: t("clearHistoryPrompt"),
      onConfirm: async () => {
        const result = await send("storage/clear-all", {});
        if (!result.ok) setErrorText(result.error || t("clearHistoryFailed"));
        else await refreshHistory();
      },
    });
  }, [searchQuery]);

  const getStatusText = useCallback(() => {
    if (active) {
      if (activeSession?.timeline.isPaused) return t("idlePaused");
      if (activeSession?.status === "PREPARING") return t("recordingStarting");
      if (activeSession?.status === "DEGRADED") return t("recordingDegraded");
      return t("recording");
    }
    if (previewReady) return t("recordingCompleted");
    return t("notRecording");
  }, [
    active,
    previewReady,
    activeSession?.status,
    activeSession?.timeline.isPaused,
  ]);

  return (
    <main className="shell" key={i18nVersion}>
      {/* 动态主 Header (录制模式) */}
      <header
        id="main-header"
        className="brand"
        style={{ display: currentView === "record" ? "flex" : "none" }}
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
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
          </button>
          <button
            className="icon-action-btn tab"
            onClick={() => {
              if (
                typeof chrome !== "undefined" &&
                chrome.runtime?.openOptionsPage
              ) {
                void chrome.runtime.openOptionsPage();
              }
            }}
            title={t("settingsTitle")}
            data-tooltip={t("settingsTitle")}
            data-tooltip-pos="down"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </header>

      {/* 动态主 Header (历史记录模式) */}
      <header
        id="history-header"
        className="history-header-bar"
        style={{ display: currentView === "history" ? "flex" : "none" }}
      >
        <button
          className="back-btn tab"
          onClick={() => setCurrentView("record")}
          title={t("backToRecord")}
          data-tooltip={t("backToRecord")}
          data-tooltip-pos="down"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="19" y1="12" x2="5" y2="12"></line>
            <polyline points="12 19 5 12 12 5"></polyline>
          </svg>
          <span>{t("history")}</span>
        </button>
        <div className="history-actions">
          <button
            id="cleanup"
            className="icon-action-btn"
            onClick={handleClearHistory}
            title={t("cleanupExpired")}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      </header>

      {/* 录制视图 */}
      <section
        id="record-view"
        style={{ display: currentView === "record" ? "block" : "none" }}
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
          activeEvidence={activeEvidence}
          evidenceLabel={evidenceLabel}
          evidenceStateLabel={evidenceStateLabel}
          onStart={handleStart}
          onStop={handleStop}
          onOpenPreview={() => handleOpenPreview()}
          onStartNew={handleStartNew}
          onError={setErrorText}
        />

        <OptionsGrid
          controlsLocked={controlsLocked}
          advancedOpen={advancedOpen}
          captureVideo={captureVideo}
          captureAudio={captureAudio}
          captureScreenshots={captureScreenshots}
          captureConsole={captureConsole}
          captureNetwork={captureNetwork}
          captureNetworkBodies={captureNetworkBodies}
          captureFullResponseBody={captureFullResponseBody}
          responseBodyPolicy={responseBodyPolicy}
          captureFrameworkState={captureFrameworkState}
          privacyMode={privacyMode}
          onToggleAdvanced={() => setAdvancedOpen(!advancedOpen)}
          onSetCaptureVideo={setCaptureVideo}
          onSetCaptureAudio={setCaptureAudio}
          onSetCaptureScreenshots={setCaptureScreenshots}
          onSetCaptureConsole={setCaptureConsole}
          onSetCaptureNetwork={setCaptureNetwork}
          onSetCaptureNetworkBodies={setCaptureNetworkBodies}
          onSetCaptureFullResponseBody={setCaptureFullResponseBody}
          onSetResponseBodyPolicy={handleSetResponseBodyPolicy}
          onSetCaptureFrameworkState={setCaptureFrameworkState}
          onSetPrivacyMode={setPrivacyMode}
        />
      </section>

      {/* 历史记录视图 */}
      <section
        id="history-view"
        style={{ display: currentView === "history" ? "block" : "none" }}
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
          onOpenPreview={(id) => handleOpenPreview(id)}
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

      {/* 自定义内联 Confirm 模态框 */}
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
