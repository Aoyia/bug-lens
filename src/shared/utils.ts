import type { CaptureIssue, EvidenceAsset } from "./protocol.ts";

/**
 * 为异步 Promise 添加超时与可选 AbortSignal 保护，
 * 无论成功、失败、超时还是中止均立即清理定时器与事件监听，杜绝定时器泄漏。
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  messageText: string,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new Error("CAPTURE_ABORTED"));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("CAPTURE_ABORTED"));
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(messageText));
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      }
    );
  });
}

export type DecodedDataUrl = {
  bytes: Uint8Array;
  buffer: ArrayBuffer;
  mimeType: string;
};

/**
 * 解析 data URL 并解码为二进制字节数组，同时提取真实 MIME 类型。
 */
export function dataUrlToBytes(
  dataUrl: string,
  options?: {
    defaultMimeType?: string;
    invalidErrorMessage?: string;
  }
): DecodedDataUrl {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) {
    throw new Error(options?.invalidErrorMessage ?? "INVALID_DATA_URL");
  }
  const header = dataUrl.slice(0, comma);
  const mimeMatch = header.match(/^data:([^;,]+)/i);
  const mimeType =
    mimeMatch?.[1]?.trim().toLowerCase() ||
    options?.defaultMimeType ||
    "image/png";

  const encoded = dataUrl.slice(comma + 1);
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return {
    bytes,
    buffer: bytes.buffer,
    mimeType,
  };
}

/** 将解析得到的 MIME 字符串收敛为合法的 EvidenceAsset 图片 MIME 类型。 */
export function toEvidenceImageMimeType(
  mimeType: string | undefined,
  fallback: EvidenceAsset["mimeType"] = "image/jpeg"
): EvidenceAsset["mimeType"] {
  const normalized = (mimeType ?? "").trim().toLowerCase();
  if (normalized === "image/png") return "image/png";
  if (normalized === "image/webp") return "image/webp";
  if (normalized === "image/jpeg" || normalized === "image/jpg") {
    return "image/jpeg";
  }
  return fallback;
}

/** 构造统一的采集质量问题对象。 */
export function buildCaptureIssue(
  code: string,
  messageText: string,
  source: CaptureIssue["source"],
  recoverable = true
): CaptureIssue {
  return {
    code,
    message: messageText,
    source,
    recoverable,
    occurredAt: Date.now(),
  };
}

/**
 * 按 key 维护串行异步队列：同 key 任务严格按入队顺序执行，
 * 前序任务异常不阻塞后续任务，队尾完成后自动回收 Map 条目防止内存泄漏。
 */
export function enqueueByKey<T>(
  queues: Map<string, Promise<unknown>>,
  key: string,
  work: () => Promise<T>
): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(work);
  queues.set(key, current);
  void current.then(
    () => {
      if (queues.get(key) === current) queues.delete(key);
    },
    () => {
      if (queues.get(key) === current) queues.delete(key);
    }
  );
  return current;
}
