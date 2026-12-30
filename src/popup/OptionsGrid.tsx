import { memo } from "preact/compat";
import { t } from "../shared/i18n";
import { Icon } from "../shared/ui/Icon";
import { Select, type SelectOption } from "../shared/ui/Select";
import {
  applyRecordingOptionPatch,
  normalizeResponseBodyPolicy,
} from "../domain/recording-options-patch";
import { DEFAULT_IDLE_PAUSE_TIMEOUT_MS } from "../shared/recording-defaults";

export type ResponseBodyPolicy = "disabled" | "standard" | "full";

export interface OptionsGridProps {
  controlsLocked: boolean;
  advancedOpen: boolean;
  captureVideo: boolean;
  captureAudio: boolean;
  captureScreenshots: boolean;
  captureConsole: boolean;
  captureNetwork: boolean;
  captureNetworkBodies?: boolean;
  captureFullResponseBody?: boolean;
  responseBodyPolicy?: ResponseBodyPolicy;
  captureFrameworkState: boolean;
  captureCircleGesture?: boolean;
  idlePauseTimeoutMs?: number;
  privacyMode: "safe" | "strict" | "raw";
  onToggleAdvanced: () => void;
  onSetCaptureVideo: (val: boolean) => void;
  onSetCaptureAudio: (val: boolean) => void;
  onSetCaptureScreenshots: (val: boolean) => void;
  onSetCaptureConsole: (val: boolean) => void;
  onSetCaptureNetwork: (val: boolean) => void;
  onSetCaptureNetworkBodies?: (val: boolean) => void;
  onSetCaptureFullResponseBody?: (val: boolean) => void;
  onSetResponseBodyPolicy?: (policy: ResponseBodyPolicy) => void;
  onSetCaptureFrameworkState: (val: boolean) => void;
  onSetCaptureCircleGesture?: (val: boolean) => void;
  onSetIdlePauseTimeoutMs?: (ms: number) => void;
  onSetPrivacyMode: (mode: "safe" | "strict" | "raw") => void;
}

export const OptionsGrid = memo(function OptionsGrid({
  controlsLocked,
  advancedOpen,
  captureVideo,
  captureAudio,
  captureScreenshots,
  captureConsole,
  captureNetwork,
  captureNetworkBodies,
  captureFullResponseBody,
  responseBodyPolicy,
  captureFrameworkState,
  captureCircleGesture = true,
  idlePauseTimeoutMs = DEFAULT_IDLE_PAUSE_TIMEOUT_MS,
  privacyMode,
  onToggleAdvanced,
  onSetCaptureVideo,
  onSetCaptureAudio,
  onSetCaptureScreenshots,
  onSetCaptureConsole,
  onSetCaptureNetwork,
  onSetCaptureNetworkBodies,
  onSetCaptureFullResponseBody,
  onSetResponseBodyPolicy,
  onSetCaptureFrameworkState,
  onSetCaptureCircleGesture,
  onSetIdlePauseTimeoutMs,
  onSetPrivacyMode,
}: OptionsGridProps) {
  const lockedTitle = controlsLocked
    ? t("configLockedDuringRecording")
    : undefined;

  const currentResponseBodyPolicy: ResponseBodyPolicy =
    normalizeResponseBodyPolicy(responseBodyPolicy, captureFullResponseBody);

  const responseBodiesTitle = lockedTitle;

  const handleResponseBodyPolicyChange = (policy: ResponseBodyPolicy) => {
    const nextPolicy: ResponseBodyPolicy = normalizeResponseBodyPolicy(policy);
    if (onSetResponseBodyPolicy) {
      onSetResponseBodyPolicy(nextPolicy);
    }
    if (onSetCaptureNetworkBodies) {
      onSetCaptureNetworkBodies(true);
    }
    if (onSetCaptureFullResponseBody) {
      onSetCaptureFullResponseBody(nextPolicy === "full");
    }
  };

  const responseBodyOptions: SelectOption<ResponseBodyPolicy>[] = [
    { value: "standard", label: t("responseBodiesStandard") },
    { value: "full", label: t("responseBodiesFull") },
  ];

  const privacyModeOptions: SelectOption<"safe" | "strict" | "raw">[] = [
    { value: "safe", label: t("safeMode") },
    { value: "strict", label: t("strictMode") },
    { value: "raw", label: t("rawMode") },
  ];

  const idlePauseTimeoutOptions: SelectOption<number>[] = [
    { value: 30_000, label: t("idlePause30s") },
    { value: 60_000, label: t("idlePause1m") },
    { value: 300_000, label: t("idlePause5m") },
    { value: 0, label: t("idlePauseNever") },
  ];

  return (
    <div>
      <div className="inline-config">
        <button
          id="toggle-options"
          className={`toggle-options-btn ${advancedOpen ? "open" : ""}`}
          onClick={onToggleAdvanced}
        >
          <span>{t("config")}</span>
          <Icon name="chevron-down" size={12} />
        </button>
      </div>

      <div
        className={`advanced-panel-wrapper ${advancedOpen ? "open" : ""}`}
        aria-hidden={!advancedOpen}
      >
        <div className="advanced-panel-inner">
          <div id="advanced-options" className="advanced-panel">
            <div className="scopes-grid">
              <label className="scope-chip" title={lockedTitle}>
                <input
                  id="video"
                  type="checkbox"
                  checked={captureVideo}
                  disabled={controlsLocked}
                  onChange={(e) => {
                    const next = applyRecordingOptionPatch(
                      { captureVideo, captureAudio },
                      { captureVideo: e.currentTarget.checked }
                    );
                    onSetCaptureVideo(next.captureVideo);
                    if (next.captureAudio !== captureAudio) {
                      onSetCaptureAudio(next.captureAudio);
                    }
                  }}
                />
                <span>{t("video")}</span>
              </label>
              <label
                className="scope-chip"
                title={
                  lockedTitle ??
                  (!captureVideo ? t("audioNeedsVideo") : undefined)
                }
              >
                <input
                  id="audio"
                  type="checkbox"
                  checked={captureAudio}
                  disabled={controlsLocked || !captureVideo}
                  onChange={(e) => onSetCaptureAudio(e.currentTarget.checked)}
                />
                <span>{t("audio")}</span>
              </label>
              <label className="scope-chip" title={lockedTitle}>
                <input
                  id="screenshots"
                  type="checkbox"
                  checked={captureScreenshots}
                  disabled={controlsLocked}
                  onChange={(e) =>
                    onSetCaptureScreenshots(e.currentTarget.checked)
                  }
                />
                <span>{t("clickScreenshots")}</span>
              </label>
              <label className="scope-chip" title={lockedTitle}>
                <input
                  id="console"
                  type="checkbox"
                  checked={captureConsole}
                  disabled={controlsLocked}
                  onChange={(e) => onSetCaptureConsole(e.currentTarget.checked)}
                />
                <span>{t("console")}</span>
              </label>
              <label className="scope-chip" title={lockedTitle}>
                <input
                  id="network"
                  type="checkbox"
                  checked={captureNetwork}
                  disabled={controlsLocked}
                  onChange={(e) => {
                    onSetCaptureNetwork(e.currentTarget.checked);
                  }}
                />
                <span>{t("network")}</span>
              </label>
              <label className="scope-chip" title={lockedTitle}>
                <input
                  id="framework-state"
                  type="checkbox"
                  checked={captureFrameworkState}
                  disabled={controlsLocked}
                  onChange={(e) =>
                    onSetCaptureFrameworkState(e.currentTarget.checked)
                  }
                />
                <span>{t("frameworkStates")}</span>
              </label>
              <label
                className="scope-chip"
                title={lockedTitle ?? t("circleGestureDesc")}
              >
                <input
                  id="circle-gesture"
                  type="checkbox"
                  checked={captureCircleGesture}
                  disabled={controlsLocked}
                  onChange={(e) =>
                    onSetCaptureCircleGesture?.(e.currentTarget.checked)
                  }
                />
                <span>{t("circleGesture")}</span>
              </label>
            </div>
            {captureNetwork && (
              <div className="video-quality-row" title={responseBodiesTitle}>
                <span className="video-quality-label">
                  {t("responseBodiesLabel")}
                </span>
                <Select
                  id="response-bodies"
                  className="privacy-select"
                  value={currentResponseBodyPolicy}
                  options={responseBodyOptions}
                  disabled={controlsLocked}
                  title={responseBodiesTitle}
                  onChange={handleResponseBodyPolicyChange}
                />
              </div>
            )}
            <div className="video-quality-row" title={lockedTitle}>
              <span className="video-quality-label">
                {t("privacyModeLabel")}
              </span>
              <div className="privacy-select-field">
                <Select
                  id="privacy"
                  className="privacy-select"
                  value={privacyMode}
                  options={privacyModeOptions}
                  disabled={controlsLocked}
                  title={lockedTitle}
                  onChange={onSetPrivacyMode}
                  suffix={
                    privacyMode === "raw" ? (
                      <span
                        className="raw-mode-inline-warning privacy-warning-icon"
                        role="note"
                        tabIndex={0}
                        aria-label={t("rawModeWarning")}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Icon name="alert-circle" size={12} />
                        <span className="privacy-tooltip-bubble" role="tooltip">
                          {t("rawModeWarning")}
                        </span>
                      </span>
                    ) : undefined
                  }
                />
              </div>
            </div>
            <div
              className="video-quality-row"
              title={lockedTitle ?? t("idlePauseTimeoutDesc")}
            >
              <span className="video-quality-label">
                {t("idlePauseTimeoutLabel")}
              </span>
              <Select
                id="idle-pause-timeout"
                className="privacy-select"
                value={idlePauseTimeoutMs}
                options={idlePauseTimeoutOptions}
                disabled={controlsLocked}
                title={lockedTitle ?? t("idlePauseTimeoutDesc")}
                onChange={(v) => onSetIdlePauseTimeoutMs?.(v)}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
