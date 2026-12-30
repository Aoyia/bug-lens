import type { ComponentChildren } from "preact";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useMemo,
} from "preact/hooks";
import {
  type AppSettings,
  DEFAULT_APP_SETTINGS,
  loadAppSettings,
  saveAppSettings,
} from "../shared/settings";
import {
  applyI18n,
  getLanguagePreference,
  getLocale,
  initI18nPreference,
  onLanguagePreferenceChange,
  setUserLanguagePreference,
  t,
  isEn,
  type LanguagePreference,
} from "../shared/i18n";
import { useRpc } from "../shared/ui/useRpc";
import { Icon, type IconName } from "../shared/ui/Icon";
import {
  buildAiPrompt,
  buildCompactAiPrompt,
  type EvidencePackageSnapshot,
} from "../preview/evidence-package";
import { DiagnosticsTab } from "./DiagnosticsTab";
import { ThemeSelector } from "./ThemeSelector";
import { Select } from "../shared/ui/Select";
import { bindConfirmDialogDismiss } from "../shared/confirm-dialog";
import {
  applyTheme,
  initThemePreference,
  subscribeThemeChanges,
  type ThemeId,
} from "../shared/theme";
import {
  applyRecordingOptionPatch,
  normalizeResponseBodyPolicy,
} from "../domain/recording-options-patch";
import {
  recordManualStopActionChange,
  updateQuickExportGuideState,
} from "../domain/quick-export-guide";

type NavTab =
  | "workflow"
  | "ai"
  | "recording"
  | "privacy"
  | "storage"
  | "shortcuts"
  | "diagnostics";

interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  isDanger?: boolean;
  onConfirm: () => void | Promise<void>;
}

const SAMPLE_URL = "https://app.example.com/checkout";

function createSampleSnapshot(): EvidencePackageSnapshot {
  const now = Date.now();
  const page = { url: SAMPLE_URL, title: "Checkout Page", frameId: 0 };
  const btnElement = {
    tagName: "button",
    classNames: ["btn-submit-order", "primary"],
    attributes: { id: "checkout-submit-btn" },
    text: "Confirm & Pay ($99.00)",
    accessibleName: "Confirm & Pay",
    locators: [
      {
        kind: "id",
        expression: "#checkout-submit-btn",
        confidence: 1,
        reasons: ["Unique ID"],
      },
    ],
  };
  return {
    interactions: [
      {
        id: "int-1",
        sessionId: "mock-session-001",
        kind: "click",
        status: "confirmed",
        createdAt: now - 6000,
        page,
        input: { pointerType: "mouse", button: 0, isTrusted: true },
        coordinates: {
          clientX: 320,
          clientY: 480,
          pageX: 320,
          pageY: 480,
          scrollX: 0,
          scrollY: 0,
          devicePixelRatio: 2,
          viewport: { width: 1440, height: 900 },
        },
        element: btnElement,
        screenshot: {
          status: "captured",
          bounds: { x: 300, y: 460, width: 160, height: 44 },
        },
      } as any,
    ],
    consoleEntries: [
      {
        timestampEpochMs: now - 3500,
        level: "error",
        text: "Uncaught TypeError: Cannot read properties of undefined (reading 'token')",
        url: "https://app.example.com/static/js/checkout-bundle.js",
        category: "javascript",
      } as any,
    ],
    networkEntries: [
      {
        id: "req-1",
        url: "https://api.example.com/v1/orders/pay",
        method: "POST",
        status: 500,
        statusText: "Internal Server Error",
        requestHeaders: { Authorization: "Bearer [REDACTED]" },
        responseHeaders: { "content-type": "application/json" },
        durationMs: 320,
      } as any,
    ],
    issueScenes: [
      {
        id: "scene-1",
        sessionId: "mock-session-001",
        capturedAtEpochMs: now - 2000,
        observedTimestampMs: now - 2000,
        page,
        target: {
          capturedAtEpochMs: now - 2000,
          element: btnElement,
          ancestors: [],
          computedStyle: {},
        },
        narrative: {
          actual:
            "点击支付按钮后页面无跳转，控制台抛出 TypeError 且支付接口返回 500",
          expected: {
            text: "应当正确校验支付网关状态并跳转至已完成页面",
            confidence: "explicit",
          },
        },
        annotation: {},
        issues: [
          {
            type: "error",
            message: "500 Internal Server Error / Payment Failed",
          },
        ],
      } as any,
    ],
    session: {
      id: "mock-session-001",
      schemaVersion: 2,
      extensionVersion: "0.7.54",
      status: "PREVIEW_READY",
      target: {
        initialUrl: SAMPLE_URL,
        initialTitle: "Checkout App",
        environment: {
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
          platform: "MacIntel",
          language: "zh-CN",
          screenWidth: 1920,
          screenHeight: 1080,
          devicePixelRatio: 2,
          viewportWidth: 1440,
          viewportHeight: 900,
        },
      },
      options: {} as any,
      timeline: { createdAtEpochMs: now - 10000 },
      quality: { overall: "healthy", issues: [] },
    } as any,
    excluded: { interaction: 0, console: 0, network: 0, issueScene: 0 },
    hasMedia: false,
  };
}

const SAMPLE_SNAPSHOT = createSampleSnapshot();

const THEME_SEARCH_CORPUS = [
  "皮肤",
  "外观",
  "主题",
  "落日柔雾",
  "经典瓷白",
  "猫猫",
  "猫",
  "手账",
  "theme",
  "skin",
  "appearance",
  "sunset",
  "sunset mist",
  "classic",
  "classic porcelain",
  "neko",
  "cat",
  "journal",
].join(" ");

const SKILL_INSTALL_SNIPPET = `# Global install (Antigravity / Claude Code / Grok Build)
npx skills add Aoyia/bug-lens-skill -g -y

# Or project-scoped install
npx skills add Aoyia/bug-lens-skill -y

# Update / Uninstall
npx skills update bug-lens-triage
npx skills remove bug-lens-triage -g -y`;

function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (val: T) => void;
  ariaLabel?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [sliderStyle, setSliderStyle] = useState<{
    left: number;
    width: number;
  } | null>(null);

  const updateSlider = useCallback(() => {
    const activeBtn = containerRef.current?.querySelector<HTMLButtonElement>(
      ".segmented-btn.active"
    );
    if (activeBtn) {
      setSliderStyle({
        left: activeBtn.offsetLeft,
        width: activeBtn.offsetWidth,
      });
    }
  }, []);

  useLayoutEffect(() => {
    updateSlider();
  }, [value, options, updateSlider]);

  useEffect(() => {
    window.addEventListener("resize", updateSlider);
    return () => window.removeEventListener("resize", updateSlider);
  }, [updateSlider]);

  const activeIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value)
  );

  return (
    <div
      ref={containerRef}
      className="segmented-control"
      role="radiogroup"
      aria-label={ariaLabel}
      style={
        {
          "--f7-segmented-count": options.length,
          "--f7-segmented-active-index": activeIndex,
        } as any
      }
    >
      <div
        className="segmented-slider segmented-highlight"
        aria-hidden="true"
        style={
          sliderStyle
            ? {
                transform: `translateX(${sliderStyle.left - 2}px)`,
                width: `${sliderStyle.width}px`,
                opacity: 1,
              }
            : undefined
        }
      />
      {options.map((opt, idx) => {
        const isActive = opt.value === value;
        const isPrevActive = idx > 0 && options[idx - 1].value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={isActive}
            className={`segmented-btn ${isActive ? "active" : ""} ${isPrevActive ? "prev-active" : ""}`}
            data-text={opt.label}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function SettingRow({
  label,
  desc,
  stacked,
  children,
}: {
  label: string;
  desc?: string;
  stacked?: boolean;
  children: ComponentChildren;
}) {
  return (
    <div
      className="setting-row"
      style={
        stacked ? { flexDirection: "column", alignItems: "stretch" } : undefined
      }
    >
      <div
        className="setting-info"
        style={stacked ? { maxWidth: "100%" } : undefined}
      >
        <span className="setting-label">{label}</span>
        {desc && <span className="setting-desc">{desc}</span>}
      </div>
      {stacked ? children : <div className="setting-control">{children}</div>}
    </div>
  );
}

function Switch({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span className="slider"></span>
    </label>
  );
}

function CollapsiblePreview({
  open,
  onToggle,
  title,
  badge,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  title: string;
  badge: string;
  children: ComponentChildren;
}) {
  return (
    <div className="inline-prompt-preview-wrap">
      <button type="button" className="btn-inline-toggle" onClick={onToggle}>
        <Icon
          name="chevron-right"
          size={12}
          strokeWidth={2.5}
          style={{
            transform: open ? "rotate(90deg)" : "none",
            transition: "transform 0.15s ease",
          }}
        />
        <span>{title}</span>
        <span className="inline-preview-badge">{badge}</span>
      </button>
      {open && <div className="inline-prompt-preview-box">{children}</div>}
    </div>
  );
}

export function OptionsApp() {
  const { send } = useRpc();
  const [activeTab, setActiveTab] = useState<NavTab>("workflow");
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [showSkillConfig, setShowSkillConfig] = useState(false);
  const [skillCopied, setSkillCopied] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [clearStatus, setClearStatus] = useState("");

  const [customKeysText, setCustomKeysText] = useState("");
  const [excludeUrlsText, setExcludeUrlsText] = useState("");
  const [customInstructionsText, setCustomInstructionsText] = useState("");
  const [localeVersion, setLocaleVersion] = useState(0);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const unsubLang = onLanguagePreferenceChange((nextPref) => {
      applyI18n();
      document.documentElement.lang = getLocale();
      setSettings((prev) =>
        prev.workflow.language === nextPref
          ? prev
          : {
              ...prev,
              workflow: {
                ...prev.workflow,
                language: nextPref,
              },
            }
      );
      setLocaleVersion((v) => v + 1);
    });
    void (async () => {
      await initI18nPreference();
      applyI18n();
      document.documentElement.lang = getLocale();
      await initThemePreference();

      const loadedSettings = await loadAppSettings();
      applyTheme(loadedSettings.workflow.theme);
      setSettings(loadedSettings);
      setCustomKeysText(loadedSettings.privacy.customSensitiveKeys.join(", "));
      setExcludeUrlsText(loadedSettings.privacy.excludeUrlPatterns.join("\n"));
      setCustomInstructionsText(loadedSettings.ai.customInstructions);
      setLoaded(true);
    })();
    return () => {
      unsubLang();
    };
  }, []);

  useEffect(() => {
    return subscribeThemeChanges((nextTheme) => {
      setSettings((prev) =>
        prev.workflow.theme === nextTheme
          ? prev
          : { ...prev, workflow: { ...prev.workflow, theme: nextTheme } }
      );
    });
  }, []);

  const triggerAutoSave = useCallback(async (next: AppSettings) => {
    setSettings(next);
    applyTheme(next.workflow.theme);
    await saveAppSettings(next);
    if (next.workflow.language !== getLanguagePreference()) {
      await setUserLanguagePreference(next.workflow.language);
      applyI18n();
      document.documentElement.lang = getLocale();
      setLocaleVersion((v) => v + 1);
    }
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setSaveStatus(t("savedSuccess"));
    saveTimerRef.current = window.setTimeout(() => setSaveStatus(""), 1500);
  }, []);

  const updateWorkflow = useCallback(
    (patch: Partial<AppSettings["workflow"]>) =>
      void triggerAutoSave({
        ...settings,
        workflow: { ...settings.workflow, ...patch },
      }),
    [settings, triggerAutoSave]
  );

  const updateAi = useCallback(
    (patch: Partial<AppSettings["ai"]>) =>
      void triggerAutoSave({ ...settings, ai: { ...settings.ai, ...patch } }),
    [settings, triggerAutoSave]
  );

  const updateStorage = useCallback(
    (patch: Partial<AppSettings["storage"]>) =>
      void triggerAutoSave({
        ...settings,
        storage: { ...settings.storage, ...patch },
      }),
    [settings, triggerAutoSave]
  );

  const updateRecordingSettings = useCallback(
    (patch: Partial<AppSettings["defaultRecording"]>) =>
      void triggerAutoSave({
        ...settings,
        defaultRecording: applyRecordingOptionPatch(
          settings.defaultRecording,
          patch
        ),
      }),
    [settings, triggerAutoSave]
  );

  const commitTextSettings = useCallback(() => {
    void triggerAutoSave({
      ...settings,
      ai: { ...settings.ai, customInstructions: customInstructionsText },
      privacy: {
        ...settings.privacy,
        customSensitiveKeys: customKeysText
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        excludeUrlPatterns: excludeUrlsText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
      },
    });
  }, [
    settings,
    customInstructionsText,
    customKeysText,
    excludeUrlsText,
    triggerAutoSave,
  ]);

  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(
    null
  );
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const closeConfirmDialog = useCallback(() => {
    setConfirmDialog(null);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!confirmDialog) return;
    return bindConfirmDialogDismiss({
      trigger: triggerRef.current,
      cancelButton: cancelBtnRef.current,
      onCancel: () => setConfirmDialog(null),
    });
  }, [confirmDialog]);

  const handleReset = useCallback(
    (e?: MouseEvent) => {
      triggerRef.current = (e?.currentTarget as HTMLElement) || null;
      setConfirmDialog({
        title: t("resetDefaults"),
        message: t("resetDefaultsPrompt"),
        confirmLabel: t("resetDefaults"),
        isDanger: false,
        onConfirm: async () => {
          setConfirmDialog(null);
          setSettings(DEFAULT_APP_SETTINGS);
          setCustomKeysText(
            DEFAULT_APP_SETTINGS.privacy.customSensitiveKeys.join(", ")
          );
          setExcludeUrlsText(
            DEFAULT_APP_SETTINGS.privacy.excludeUrlPatterns.join("\n")
          );
          setCustomInstructionsText(DEFAULT_APP_SETTINGS.ai.customInstructions);
          await triggerAutoSave(DEFAULT_APP_SETTINGS);
        },
      });
    },
    [triggerAutoSave]
  );

  const handleClearAllData = useCallback(
    (e?: MouseEvent) => {
      triggerRef.current = (e?.currentTarget as HTMLElement) || null;
      setConfirmDialog({
        title: t("clearAllData"),
        message: t("clearHistoryPrompt"),
        confirmLabel: t("clearAllData"),
        isDanger: true,
        onConfirm: async () => {
          setConfirmDialog(null);
          try {
            const res = await send("storage/clear-all", {});
            if (!res.ok) setClearStatus(res.error);
            else {
              setClearStatus(t("clearAllDataSuccess"));
              window.setTimeout(() => setClearStatus(""), 3000);
            }
          } catch (err) {
            setClearStatus(String(err));
          }
        },
      });
    },
    [send]
  );

  const openShortcutsPage = useCallback(() => {
    if (typeof chrome !== "undefined" && chrome.tabs) {
      void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
    }
  }, []);

  const liveAiPrompt = useMemo(() => {
    const promptOpts = {
      targetAssistant: settings.ai.targetAssistant,
      promptLanguage: settings.ai.promptLanguage,
      customInstructions: customInstructionsText,
    };
    const path = "/Users/developer/Downloads/bug-lens-checkout-error.zip";
    return settings.ai.promptTemplate === "compact"
      ? buildCompactAiPrompt(SAMPLE_SNAPSHOT, path, promptOpts)
      : buildAiPrompt(SAMPLE_SNAPSHOT, path, promptOpts);
  }, [
    settings.ai.promptTemplate,
    settings.ai.promptLanguage,
    settings.ai.targetAssistant,
    customInstructionsText,
    localeVersion,
  ]);

  const handleSelectTheme = useCallback(
    (theme: ThemeId) => updateWorkflow({ theme }),
    [updateWorkflow]
  );

  const matchesThemeSearch = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return false;
    if (!/[\u4e00-\u9fff]/.test(q) && q.length < 2) return false;
    return THEME_SEARCH_CORPUS.includes(q);
  }, [searchQuery]);

  if (!loaded) {
    return (
      <div
        style={{ padding: 60, textAlign: "center", color: "var(--ink-muted)" }}
      >
        {t("loading")}
      </div>
    );
  }

  const navItems: Array<{
    id: NavTab;
    icon: IconName;
    label: string;
    subtitle: string;
  }> = [
    {
      id: "workflow",
      icon: "clock",
      label: t("navWorkflow"),
      subtitle: t("settingStopActionDesc"),
    },
    {
      id: "ai",
      icon: "bot",
      label: t("navAi"),
      subtitle: t("settingTargetAssistantDesc"),
    },
    {
      id: "recording",
      icon: "target",
      label: t("navRecording"),
      subtitle: t("defaultSafeCollection"),
    },
    {
      id: "privacy",
      icon: "shield",
      label: t("navPrivacy"),
      subtitle: t("safeMode"),
    },
    {
      id: "storage",
      icon: "database",
      label: t("navStorage"),
      subtitle: t("settingRetentionDesc"),
    },
    {
      id: "shortcuts",
      icon: "keyboard",
      label: t("navShortcuts"),
      subtitle: isEn()
        ? "Global commands and hotkey bindings"
        : "Chrome 浏览器全局命令与热键支持",
    },
    {
      id: "diagnostics",
      icon: "activity",
      label: t("navDiagnostics"),
      subtitle: t("navDiagnosticsDesc"),
    },
  ];
  const currentNav =
    navItems.find((item) => item.id === activeTab) ?? navItems[0];

  const recordingToggles: Array<{
    key:
      | "captureVideo"
      | "captureAudio"
      | "captureScreenshots"
      | "captureConsole"
      | "captureNetwork";
    label: string;
    disabled?: boolean;
  }> = [
    { key: "captureVideo", label: t("video") },
    {
      key: "captureAudio",
      label: t("audio"),
      disabled: !settings.defaultRecording.captureVideo,
    },
    { key: "captureScreenshots", label: t("clickScreenshots") },
    { key: "captureConsole", label: t("console") },
    { key: "captureNetwork", label: t("network") },
  ];

  const shortcutItems = [
    {
      label: t("shortcutStartRecording"),
      desc: t("commandStartRecordingDescription"),
      keys: "Alt + R (macOS: ⌥R)",
    },
    {
      label: t("shortcutTakeScreenshot"),
      desc: t("commandTakeScreenshotDescription"),
      keys: "Alt + X (macOS: ⌥X)",
    },
    {
      label: t("shortcutOpenPopup"),
      desc: "快速呼出 Bug Lens 操作面板",
      keys: "Ctrl + Shift + Y (macOS: ⌘⇧Y)",
    },
  ];

  const languageOptions = [
    { value: "auto", label: t("languageAuto") },
    { value: "zh-CN", label: t("languageZhCN") },
    { value: "en-US", label: t("languageEnUS") },
  ];

  const themeSelectorNode = (
    <ThemeSelector
      theme={settings.workflow.theme}
      onSelectTheme={handleSelectTheme}
    />
  );

  const version =
    typeof chrome !== "undefined" && chrome.runtime?.getManifest?.()?.version
      ? chrome.runtime.getManifest().version
      : "0.7.54";

  return (
    <div className="options-layout">
      <header className="options-topbar">
        <div className="topbar-left">
          <img
            src="icons/icon_idle_32.png"
            alt="Bug Lens"
            className="topbar-logo"
          />
          <h1 className="topbar-title">Bug Lens</h1>
        </div>
        <div className="topbar-center">
          <div className="topbar-search-box">
            <Icon name="search" size={15} className="search-icon" />
            <input
              type="text"
              className="topbar-search-input"
              placeholder={t("searchSettingsPlaceholder")}
              value={searchQuery}
              onInput={(e) => setSearchQuery(e.currentTarget.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear-btn"
                onClick={() => setSearchQuery("")}
              >
                ×
              </button>
            )}
          </div>
        </div>
        <div className="topbar-right">
          {saveStatus && (
            <span className="save-status-badge">
              <Icon name="check" size={13} strokeWidth={2.5} />
              <span>{saveStatus}</span>
            </span>
          )}
          <button className="btn-text-subtle" onClick={handleReset}>
            {t("resetDefaults")}
          </button>
        </div>
      </header>

      <div className="options-center-container">
        <aside className="options-sidebar">
          <nav className="sidebar-nav">
            {navItems.map((item) => (
              <button
                key={item.id}
                className={`nav-item ${activeTab === item.id ? "active" : ""}`}
                onClick={() => setActiveTab(item.id)}
              >
                <Icon name={item.icon} size={15} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-footer">v{version}</div>
        </aside>

        <div className="options-body-scroll">
          <main className="options-main-container">
            <div className="section-header-row">
              <h2 className="section-title">{currentNav.label}</h2>
              <p className="section-subtitle">{currentNav.subtitle}</p>
            </div>

            {activeTab !== "workflow" && matchesThemeSearch && (
              <div
                className="settings-card"
                data-testid="search-matched-theme-card"
              >
                {themeSelectorNode}
              </div>
            )}

            {activeTab === "workflow" && (
              <>
                <div className="settings-card">{themeSelectorNode}</div>
                <div className="settings-card">
                  <SettingRow
                    label={t("settingLanguage")}
                    desc={t("settingLanguageDesc")}
                  >
                    <SegmentedControl
                      ariaLabel={t("settingLanguage")}
                      value={settings.workflow.language}
                      options={languageOptions}
                      onChange={(val) =>
                        updateWorkflow({ language: val as LanguagePreference })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    label={t("settingStopAction")}
                    desc={t("settingStopActionDesc")}
                  >
                    <SegmentedControl
                      ariaLabel={t("settingStopAction")}
                      value={settings.workflow.stopAction}
                      options={[
                        { value: "preview", label: t("stopActionPreview") },
                        {
                          value: "silentExport",
                          label: t("stopActionSilentExport"),
                        },
                      ]}
                      onChange={(val) => {
                        const prevAction = settings.workflow.stopAction;
                        const nextAction = val as "preview" | "silentExport";
                        updateWorkflow({ stopAction: nextAction });
                        void updateQuickExportGuideState((s) =>
                          recordManualStopActionChange(
                            s,
                            prevAction,
                            nextAction
                          )
                        ).catch(() => undefined);
                      }}
                    />
                  </SettingRow>
                  <SettingRow
                    label={t("settingAutoCopyPrompt")}
                    desc={t("settingAutoCopyPromptDesc")}
                  >
                    <Switch
                      checked={settings.workflow.autoCopyPrompt}
                      onChange={(checked) =>
                        updateWorkflow({ autoCopyPrompt: checked })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    label={t("settingShowGuide")}
                    desc={t("settingShowGuideDesc")}
                  >
                    <Switch
                      checked={settings.workflow.showWorkflowGuide}
                      onChange={(checked) =>
                        updateWorkflow({ showWorkflowGuide: checked })
                      }
                    />
                  </SettingRow>
                </div>
              </>
            )}

            {activeTab === "ai" && (
              <div className="settings-card">
                <SettingRow
                  label={t("settingTargetAssistant")}
                  desc={t("settingTargetAssistantDesc")}
                >
                  <Select
                    variant="options"
                    direction="down"
                    value={settings.ai.targetAssistant}
                    ariaLabel={t("settingTargetAssistant")}
                    options={[
                      { value: "generic", label: t("assistantGeneric") },
                      { value: "grok-build", label: t("assistantGrokBuild") },
                      { value: "claude-code", label: t("assistantClaudeCode") },
                      {
                        value: "antigravity",
                        label: t("assistantAntigravity"),
                      },
                    ]}
                    onChange={(val) =>
                      updateAi({ targetAssistant: val as any })
                    }
                  />
                </SettingRow>
                <SettingRow
                  label={t("settingPromptLanguage")}
                  desc={t("settingPromptLanguageDesc")}
                >
                  <SegmentedControl
                    ariaLabel={t("settingPromptLanguage")}
                    value={settings.ai.promptLanguage}
                    options={languageOptions}
                    onChange={(val) => updateAi({ promptLanguage: val as any })}
                  />
                </SettingRow>
                <SettingRow
                  label={t("settingPromptTemplate")}
                  desc={t("settingPromptTemplateDesc")}
                >
                  <SegmentedControl
                    ariaLabel={t("settingPromptTemplate")}
                    value={settings.ai.promptTemplate}
                    options={[
                      { value: "standard", label: t("promptTemplateStandard") },
                      { value: "compact", label: t("promptTemplateCompact") },
                    ]}
                    onChange={(val) => updateAi({ promptTemplate: val as any })}
                  />
                </SettingRow>
                <SettingRow
                  label={t("settingCustomInstructions")}
                  desc={t("settingCustomInstructionsDesc")}
                  stacked
                >
                  <textarea
                    className="textarea-input"
                    style={{ marginTop: 10, minHeight: 110 }}
                    placeholder={t("settingCustomInstructionsPlaceholder")}
                    value={customInstructionsText}
                    onInput={(e) =>
                      setCustomInstructionsText(e.currentTarget.value)
                    }
                    onBlur={commitTextSettings}
                  />

                  <CollapsiblePreview
                    open={showPromptPreview}
                    onToggle={() => setShowPromptPreview(!showPromptPreview)}
                    badge={settings.ai.targetAssistant}
                    title={
                      isEn()
                        ? showPromptPreview
                          ? "Hide Generated AI Prompt Preview"
                          : settings.ai.promptTemplate === "compact"
                            ? "Preview Compact Clipboard Prompt (AI_PROMPT.md stays full)"
                            : "Preview Generated AI Prompt Template (AI_PROMPT.md)"
                        : showPromptPreview
                          ? "收起生成的 AI Prompt 效果预览"
                          : settings.ai.promptTemplate === "compact"
                            ? "展开预览剪贴板精简提示词（AI_PROMPT.md 仍为完整模板）"
                            : "展开预览生成的 AI Prompt 模板 (AI_PROMPT.md)"
                    }
                  >
                    <pre className="inline-code-content">{liveAiPrompt}</pre>
                  </CollapsiblePreview>

                  <CollapsiblePreview
                    open={showSkillConfig}
                    onToggle={() => setShowSkillConfig(!showSkillConfig)}
                    badge="bug-lens-triage"
                    title={
                      isEn()
                        ? showSkillConfig
                          ? "Hide AI Triage Skill Setup"
                          : "View AI Triage Skill Setup (Optional)"
                        : showSkillConfig
                          ? "收起 AI 排障 Skill 安装说明"
                          : "查看 AI 排障 Skill 安装说明 (可选)"
                    }
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 12,
                        marginBottom: 8,
                        paddingBottom: 8,
                        borderBottom: "1px solid rgba(255, 255, 255, 0.1)",
                        fontFamily: "var(--font-sans, sans-serif)",
                        fontSize: 12,
                        color: "#94a3b8",
                      }}
                    >
                      <span>
                        {isEn()
                          ? "Run in terminal (or send to your AI assistant) to install the bug-lens-triage skill with bundled workspace extraction & CLI inspection."
                          : "在终端执行（或复制发给 AI 助手）即可一键安装自带隔离工作区解压与 CLI 检索脚本的 bug-lens-triage 技能。"}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(
                              "npx skills add Aoyia/bug-lens-skill -g -y"
                            )
                            .then(() => {
                              setSkillCopied(true);
                              window.setTimeout(
                                () => setSkillCopied(false),
                                1800
                              );
                            });
                        }}
                        style={{
                          flexShrink: 0,
                          background: "rgba(255, 255, 255, 0.1)",
                          border: "1px solid rgba(255, 255, 255, 0.16)",
                          color: "#e2e8f0",
                          borderRadius: 4,
                          padding: "3px 8px",
                          fontSize: 11.5,
                          cursor: "pointer",
                        }}
                      >
                        {skillCopied
                          ? isEn()
                            ? "Copied"
                            : "已复制"
                          : isEn()
                            ? "Copy"
                            : "复制命令"}
                      </button>
                    </div>
                    <pre className="inline-code-content">
                      {SKILL_INSTALL_SNIPPET}
                    </pre>
                  </CollapsiblePreview>
                </SettingRow>
              </div>
            )}

            {activeTab === "recording" && (
              <div className="settings-card">
                {recordingToggles.map((item) => (
                  <SettingRow key={item.key} label={item.label}>
                    <Switch
                      disabled={item.disabled}
                      checked={settings.defaultRecording[item.key]}
                      onChange={(checked) =>
                        updateRecordingSettings({ [item.key]: checked })
                      }
                    />
                  </SettingRow>
                ))}
                <SettingRow label={t("responseBodiesLabel")}>
                  <SegmentedControl
                    ariaLabel={t("responseBodiesLabel")}
                    value={normalizeResponseBodyPolicy(
                      settings.defaultRecording.responseBodyPolicy
                    )}
                    options={[
                      { value: "standard", label: t("responseBodiesStandard") },
                      { value: "full", label: t("responseBodiesFull") },
                    ]}
                    onChange={(val) =>
                      updateRecordingSettings({
                        responseBodyPolicy: val as any,
                      })
                    }
                  />
                </SettingRow>
                <SettingRow label={t("frameworkStates")}>
                  <Switch
                    checked={settings.defaultRecording.captureFrameworkState}
                    onChange={(checked) =>
                      updateRecordingSettings({
                        captureFrameworkState: checked,
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  label={t("circleGesture")}
                  desc={t("circleGestureDesc")}
                >
                  <Switch
                    checked={settings.defaultRecording.captureCircleGesture}
                    onChange={(checked) =>
                      updateRecordingSettings({
                        captureCircleGesture: checked,
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  label={t("idlePauseTimeoutLabel")}
                  desc={t("idlePauseTimeoutDesc")}
                >
                  <SegmentedControl
                    ariaLabel={t("idlePauseTimeoutLabel")}
                    value={settings.defaultRecording.idlePauseTimeoutMs}
                    options={[
                      { value: 30_000, label: t("idlePause30s") },
                      { value: 60_000, label: t("idlePause1m") },
                      { value: 300_000, label: t("idlePause5m") },
                      { value: 0, label: t("idlePauseNever") },
                    ]}
                    onChange={(val) =>
                      updateRecordingSettings({
                        idlePauseTimeoutMs: val,
                      })
                    }
                  />
                </SettingRow>
                <SettingRow label={t("privacyModeLabel")}>
                  <SegmentedControl
                    ariaLabel={t("privacyModeLabel")}
                    value={settings.defaultRecording.privacyMode}
                    options={[
                      { value: "safe", label: t("safeMode") },
                      { value: "strict", label: t("strictMode") },
                      { value: "raw", label: t("rawMode") },
                    ]}
                    onChange={(val) =>
                      updateRecordingSettings({ privacyMode: val as any })
                    }
                  />
                </SettingRow>
              </div>
            )}

            {activeTab === "privacy" && (
              <div className="settings-card">
                <SettingRow
                  label={t("settingCustomSensitiveKeys")}
                  desc={t("settingCustomSensitiveKeysDesc")}
                  stacked
                >
                  <input
                    type="text"
                    className="text-input"
                    style={{ marginTop: 10 }}
                    placeholder="token, secret, auth_token, user_pin"
                    value={customKeysText}
                    onInput={(e) => setCustomKeysText(e.currentTarget.value)}
                    onBlur={commitTextSettings}
                  />
                </SettingRow>
                <SettingRow
                  label={t("settingExcludeUrls")}
                  desc={t("settingExcludeUrlsDesc")}
                  stacked
                >
                  <textarea
                    className="textarea-input"
                    style={{ marginTop: 10, minHeight: 90 }}
                    placeholder="*.internal-auth.com&#10;analytics.google.com"
                    value={excludeUrlsText}
                    onInput={(e) => setExcludeUrlsText(e.currentTarget.value)}
                    onBlur={commitTextSettings}
                  />
                </SettingRow>
              </div>
            )}

            {activeTab === "storage" && (
              <div className="settings-card">
                <SettingRow
                  label={t("settingVideoQuality")}
                  desc={t("settingVideoQualityDesc")}
                >
                  <SegmentedControl
                    ariaLabel={t("settingVideoQuality")}
                    value={settings.storage.compressionLevel}
                    options={[
                      { value: "small", label: t("qualitySmall") },
                      { value: "balanced", label: t("qualityBalanced") },
                      { value: "quality", label: t("qualityHigh") },
                    ]}
                    onChange={(val) =>
                      updateStorage({ compressionLevel: val as any })
                    }
                  />
                </SettingRow>
                <SettingRow
                  label={t("settingRetention")}
                  desc={t("settingRetentionDesc")}
                >
                  <SegmentedControl
                    ariaLabel={t("settingRetention")}
                    value={settings.storage.retentionDays}
                    options={[7, 14, 30, 90].map((days) => ({
                      value: days,
                      label: t(`retentionDays${days}` as any) || `${days}天`,
                    }))}
                    onChange={(val) => updateStorage({ retentionDays: val })}
                  />
                </SettingRow>
                <SettingRow
                  label={t("settingMaxSessionBytes")}
                  desc={t("settingMaxSessionBytesDesc")}
                >
                  <SegmentedControl
                    ariaLabel={t("settingMaxSessionBytes")}
                    value={settings.storage.maxSessionBytes}
                    options={[
                      { value: 256 * 1024 * 1024, label: "256 MB" },
                      { value: 512 * 1024 * 1024, label: "512 MB" },
                      { value: 1024 * 1024 * 1024, label: "1 GB" },
                    ]}
                    onChange={(val) => updateStorage({ maxSessionBytes: val })}
                  />
                </SettingRow>
                <SettingRow
                  label={t("clearAllData")}
                  desc={t("clearAllDataDesc")}
                >
                  <button
                    className="btn btn-danger"
                    onClick={handleClearAllData}
                  >
                    {t("clearAllData")}
                  </button>
                </SettingRow>
                {clearStatus && (
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "var(--primary)",
                      marginTop: 4,
                    }}
                  >
                    {clearStatus}
                  </div>
                )}
              </div>
            )}

            {activeTab === "shortcuts" && (
              <div className="settings-card">
                {shortcutItems.map((item) => (
                  <SettingRow
                    key={item.keys}
                    label={item.label}
                    desc={item.desc}
                  >
                    <span className="shortcut-badge">{item.keys}</span>
                  </SettingRow>
                ))}
                <div className="setting-row" style={{ paddingTop: 6 }}>
                  <button
                    className="btn btn-default"
                    onClick={openShortcutsPage}
                  >
                    <Icon name="external-link" size={14} />
                    <span>{t("openChromeShortcuts")}</span>
                  </button>
                </div>
              </div>
            )}

            {activeTab === "diagnostics" && (
              <DiagnosticsTab
                onRequestConfirm={(dialog) => {
                  triggerRef.current =
                    (document.activeElement as HTMLElement) || null;
                  setConfirmDialog({
                    ...dialog,
                    onConfirm: async () => {
                      setConfirmDialog(null);
                      await dialog.onConfirm();
                    },
                  });
                }}
              />
            )}
          </main>
        </div>
      </div>

      {confirmDialog && (
        <div
          className="options-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeConfirmDialog();
          }}
        >
          <div
            className="options-modal-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            aria-describedby="confirm-dialog-desc"
          >
            <div className="options-modal-header">
              <div
                className={`options-modal-icon ${confirmDialog.isDanger ? "danger" : "info"}`}
              >
                <Icon
                  name={confirmDialog.isDanger ? "alert-triangle" : "info"}
                  size={18}
                />
              </div>
              <h3 id="confirm-dialog-title" className="options-modal-title">
                {confirmDialog.title}
              </h3>
            </div>
            <p id="confirm-dialog-desc" className="options-modal-body">
              {confirmDialog.message}
            </p>
            <div className="options-modal-footer">
              <button
                ref={cancelBtnRef}
                type="button"
                className="btn btn-default"
                data-testid="modal-cancel-btn"
                onClick={closeConfirmDialog}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                className={`btn ${confirmDialog.isDanger ? "btn-danger-filled" : "btn-primary"}`}
                data-testid="modal-confirm-btn"
                onClick={() => void confirmDialog.onConfirm()}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
