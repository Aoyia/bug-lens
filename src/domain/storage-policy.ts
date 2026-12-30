import type { RecordingOptions, StoragePolicy } from "../shared/protocol";
import {
  DEFAULT_RECORDING_OPTIONS,
  DEFAULT_STORAGE_POLICY,
  VIDEO_BITRATE_BY_COMPRESSION,
  normalizeIdlePauseTimeoutMs,
} from "../shared/recording-defaults";

export {
  DEFAULT_RECORDING_OPTIONS,
  DEFAULT_STORAGE_POLICY,
  VIDEO_BITRATE_BY_COMPRESSION,
};

function boundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  const number =
    typeof value === "number" && Number.isFinite(value)
      ? Math.round(value)
      : fallback;
  return Math.min(max, Math.max(min, number));
}

export function normalizeStoragePolicy(
  value: Partial<StoragePolicy> | undefined
): StoragePolicy {
  return {
    retentionDays: boundedInteger(
      value?.retentionDays,
      DEFAULT_STORAGE_POLICY.retentionDays,
      1,
      365
    ),
    maxSessionBytes: boundedInteger(
      value?.maxSessionBytes,
      DEFAULT_STORAGE_POLICY.maxSessionBytes,
      16 * 1024 * 1024,
      4 * 1024 * 1024 * 1024
    ),
    maxResponseBodyBytes: boundedInteger(
      value?.maxResponseBodyBytes,
      DEFAULT_STORAGE_POLICY.maxResponseBodyBytes,
      16 * 1024,
      64 * 1024 * 1024
    ),
    compression:
      value?.compression === "quality" || value?.compression === "small"
        ? value.compression
        : "balanced",
  };
}

export function normalizeRecordingOptions(
  value: Partial<RecordingOptions> | undefined,
  policy = DEFAULT_STORAGE_POLICY
): RecordingOptions {
  return {
    ...DEFAULT_RECORDING_OPTIONS,
    ...value,
    captureVideo: value?.captureVideo !== false,
    captureAudio: Boolean(value?.captureAudio) && value?.captureVideo !== false,
    captureScreenshots: value?.captureScreenshots !== false,
    captureConsole: value?.captureConsole !== false,
    captureNetwork: value?.captureNetwork !== false,
    captureNetworkBodies:
      value?.captureNetworkBodies !== false && value?.captureNetwork !== false,
    captureStaticBodies:
      Boolean(value?.captureStaticBodies) &&
      value?.captureNetworkBodies !== false,
    captureFullResponseBody:
      Boolean(value?.captureFullResponseBody) &&
      value?.captureNetworkBodies !== false &&
      value?.captureNetwork !== false,
    captureFrameworkState: value?.captureFrameworkState !== false,
    captureCircleGesture: value?.captureCircleGesture !== false,
    idlePauseTimeoutMs: normalizeIdlePauseTimeoutMs(value?.idlePauseTimeoutMs),
    mediaTimesliceMs: boundedInteger(
      value?.mediaTimesliceMs,
      1_000,
      250,
      10_000
    ),
    videoBitsPerSecond:
      typeof value?.videoBitsPerSecond === "number" &&
      Number.isFinite(value.videoBitsPerSecond) &&
      value.videoBitsPerSecond >= 300_000 &&
      value.videoBitsPerSecond <= 12_000_000
        ? Math.round(value.videoBitsPerSecond)
        : VIDEO_BITRATE_BY_COMPRESSION[policy.compression],
    maxResponseBodyBytes: boundedInteger(
      value?.maxResponseBodyBytes,
      policy.maxResponseBodyBytes,
      16 * 1024,
      64 * 1024 * 1024
    ),
    maxSessionBytes: boundedInteger(
      value?.maxSessionBytes,
      policy.maxSessionBytes,
      16 * 1024 * 1024,
      4 * 1024 * 1024 * 1024
    ),
  };
}

export function expiresAt(
  createdAtEpochMs: number,
  retentionDays: number
): number {
  return createdAtEpochMs + retentionDays * 24 * 60 * 60 * 1_000;
}

export function isExpired(
  createdAtEpochMs: number,
  retentionDays: number,
  now = Date.now()
): boolean {
  return expiresAt(createdAtEpochMs, retentionDays) <= now;
}

export function utf8ByteLength(str: string): number {
  let bytes = 0;
  const len = str.length;
  for (let i = 0; i < len; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < len) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
          continue;
        }
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function estimateBytes(value: unknown): number {
  const seen = new WeakSet<object>();
  const measure = (current: unknown): number => {
    if (current == null) return 0;
    if (typeof current === "string") return utf8ByteLength(current);
    if (typeof current === "number" || typeof current === "boolean") return 8;
    if (current instanceof ArrayBuffer) return current.byteLength;
    if (ArrayBuffer.isView(current)) return current.byteLength;
    if (Array.isArray(current)) {
      let total = 0;
      for (let i = 0; i < current.length; i += 1) {
        total += measure(current[i]);
      }
      return total;
    }
    if (typeof current === "object") {
      if (seen.has(current)) return 0;
      seen.add(current);
      let total = 0;
      const record = current as Record<string, unknown>;
      for (const key in record) {
        if (Object.prototype.hasOwnProperty.call(record, key)) {
          total += utf8ByteLength(key) + measure(record[key]);
        }
      }
      return total;
    }
    return 0;
  };
  return measure(value);
}
