import type { RecordingOptions, StoragePolicy } from "./protocol";

export const DEFAULT_STORAGE_POLICY: StoragePolicy = {
  retentionDays: 14,
  maxSessionBytes: 512 * 1024 * 1024,
  maxResponseBodyBytes: 2 * 1024 * 1024,
  compression: "balanced",
};

export const DEFAULT_RECORDING_OPTIONS: RecordingOptions = {
  captureAudio: false,
  captureVideo: true,
  captureScreenshots: true,
  captureConsole: true,
  captureNetwork: true,
  captureNetworkBodies: true,
  captureStaticBodies: false,
  captureFullResponseBody: false,
  captureFrameworkState: true,
  captureCircleGesture: true,
  privacyMode: "safe",
  mediaTimesliceMs: 1_000,
  maxResponseBodyBytes: DEFAULT_STORAGE_POLICY.maxResponseBodyBytes,
  maxSessionBytes: DEFAULT_STORAGE_POLICY.maxSessionBytes,
};

/** 录像码率（bps）按存储策略压缩档位映射，作为未显式指定时的默认值。 */
export const VIDEO_BITRATE_BY_COMPRESSION = {
  quality: 4_000_000,
  balanced: 2_500_000,
  small: 1_200_000,
} as const;
