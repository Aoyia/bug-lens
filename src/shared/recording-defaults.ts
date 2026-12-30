import type { RecordingOptions, StoragePolicy } from "./protocol";

/** 闲置自动暂停默认阈值（ms）：30 秒；0 表示关闭自动暂停（一直录制）。 */
export const DEFAULT_IDLE_PAUSE_TIMEOUT_MS = 30_000;
export const MIN_IDLE_PAUSE_TIMEOUT_MS = 5_000;
export const MAX_IDLE_PAUSE_TIMEOUT_MS = 3_600_000;

/**
 * 归一化闲置自动暂停阈值：
 * - 0 表示禁用自动暂停（一直录制）
 * - 正有限数钳制到 [5s, 60min]
 * - 缺失、负数或非法值回退 fallback（默认 30s）
 */
export function normalizeIdlePauseTimeoutMs(
  value: unknown,
  fallback: number = DEFAULT_IDLE_PAUSE_TIMEOUT_MS
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  if (value === 0) return 0;
  if (value < 0) return fallback;
  return Math.min(
    MAX_IDLE_PAUSE_TIMEOUT_MS,
    Math.max(MIN_IDLE_PAUSE_TIMEOUT_MS, Math.round(value))
  );
}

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
  idlePauseTimeoutMs: DEFAULT_IDLE_PAUSE_TIMEOUT_MS,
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
