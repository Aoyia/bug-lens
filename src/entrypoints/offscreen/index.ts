import {
  isEnvelope,
  message,
  type RuntimeMessage,
  type VideoViewportCropPayload,
} from "../../shared/protocol";
import { initI18nPreference, t } from "../../shared/i18n";
import { db, type MediaChunkRecord } from "../../storage/db";
import { evaluateOffscreenStorageWrite } from "../../storage/storage-health-coordinator";
import { PreviewSessionRuntime } from "../../preview/preview-session-runtime";
import {
  buildEvidencePackage,
  buildClipboardAiPrompt,
  buildTicketTemplate,
  buildTicketBundle,
  type ClipboardPromptSettings,
} from "../../preview/evidence-package";
import { loadStaticReportAssets } from "../../preview/static-report-assets";
import { buildExportManifest } from "../../export/export-manifest";
import {
  writeEvidenceArchive,
  type ArchiveFile,
} from "../../export/export-pipeline";
import { Sha256 } from "../../export/sha256";
import {
  annotateClickImage,
  dataUrlToBlob,
} from "../../shared/click-annotation";
import {
  installProcessFlightRecorder,
  recordFlightLog,
} from "../../diagnostics/diagnostics-store";
import { buildSessionReportFilename } from "../../shared/export-filename";
import type { PerfReportData } from "../../shared/dev-profiler";
import type {
  ExportTraceContext,
  Stage3Metrics,
  Stage4Metrics,
} from "../../export/export-trace";

// 预先加载并初始化用户语言偏好，使 t() 在 offscreen 中与 background 保持一致
void initI18nPreference();

// ---- 录制状态（offscreen 生命周期内共享的模块级单例状态）----
let recorder: MediaRecorder | undefined; // 当前 MediaRecorder 实例
let capturedStream: MediaStream | undefined; // getUserMedia 捕获的标签页媒体流
let playbackContext: AudioContext | undefined; // 本地回放 tab 音频的 AudioContext
let cropWorker: Worker | undefined; // 移动端视频裁剪 Worker
let cropOutputTrack: MediaStreamTrack | undefined; // 裁剪 Worker 输出的视频轨
let sequence = 0; // 分片序号，拼接 (sessionId:sequence) 分片 ID
let activeSessionId: string | undefined; // 当前录制中的会话 ID
installProcessFlightRecorder("offscreen", () => activeSessionId);
let storageWarningSent = false; // 单会话存储上限告警是否已上报
let recordingBlocked = false; // 存储拒写后置位，阻止继续录制
const pendingWrites = new Set<Promise<void>>(); // 进行中的分片写入，停止录制时需等待清空
let activeMediaHash: Sha256 | undefined; // 录制期间实时累加的视频 SHA-256 哈希
let activeMediaBytes = 0; // 录制期间实时累加的视频字节数
const precomputedMediaIntegrityMap = new Map<
  string,
  { byteLength: number; sha256: string }
>();

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  messageText: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(messageText)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

// 优先探测具备高容错流式分片能力的 WebM (VP9/VP8)，异常中断下每个分片均独立可播；MP4 兜底
function chooseMimeType(audio: boolean): string | undefined {
  const candidates = audio
    ? [
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
        "video/mp4;codecs=avc1,mp4a.40.2",
        "video/mp4;codecs=avc1",
        "video/mp4",
      ]
    : [
        "video/webm;codecs=vp9",
        "video/webm;codecs=vp8",
        "video/webm",
        "video/mp4;codecs=avc1",
        "video/mp4",
      ];
  return candidates.find(
    (candidate) =>
      typeof MediaRecorder !== "undefined" &&
      MediaRecorder.isTypeSupported(candidate)
  );
}

type MediaTrackProcessorCtor = new (init: { track: MediaStreamTrack }) => {
  readable: ReadableStream<VideoFrame>;
};

type MediaTrackGeneratorCtor = new (init: {
  kind: "video" | "audio";
}) => MediaStreamTrack & { writable: WritableStream<VideoFrame> };

async function teardownCropPipeline(): Promise<void> {
  const worker = cropWorker;
  cropWorker = undefined;
  if (worker) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => resolve(), 500);
      const onMsg = (ev: MessageEvent<{ type?: string }>) => {
        if (ev.data?.type === "stopped") {
          clearTimeout(timer);
          worker.removeEventListener("message", onMsg);
          resolve();
        }
      };
      worker.addEventListener("message", onMsg);
      try {
        worker.postMessage({ cmd: "stop" });
      } catch {
        clearTimeout(timer);
        worker.removeEventListener("message", onMsg);
        resolve();
      }
    });
    try {
      worker.terminate();
    } catch {}
  }
  if (cropOutputTrack) {
    try {
      cropOutputTrack.stop();
    } catch {}
    cropOutputTrack = undefined;
  }
}

async function startCropPipeline(
  videoTrack: MediaStreamTrack,
  viewportCrop: VideoViewportCropPayload,
  sessionId: string
): Promise<MediaStreamTrack | undefined> {
  const globalScope = globalThis as unknown as {
    MediaStreamTrackProcessor?: MediaTrackProcessorCtor;
    MediaStreamTrackGenerator?: MediaTrackGeneratorCtor;
    Worker?: typeof Worker;
    OffscreenCanvas?: typeof OffscreenCanvas;
  };
  const ProcessorCtor = globalScope.MediaStreamTrackProcessor;
  const GeneratorCtor = globalScope.MediaStreamTrackGenerator;
  if (
    typeof ProcessorCtor !== "function" ||
    typeof GeneratorCtor !== "function" ||
    typeof globalScope.Worker !== "function" ||
    typeof globalScope.OffscreenCanvas !== "function"
  ) {
    return undefined;
  }

  let worker: Worker | undefined;
  let generator:
    (MediaStreamTrack & { writable: WritableStream<VideoFrame> }) | undefined;
  try {
    const workerUrl = chrome.runtime.getURL("video-crop.worker.js");
    worker = new globalScope.Worker(workerUrl);
    const processor = new ProcessorCtor({ track: videoTrack });
    generator = new GeneratorCtor({ kind: "video" });

    const readyPromise = new Promise<void>((resolve, reject) => {
      const onMsg = (ev: MessageEvent<{ type?: string; error?: string }>) => {
        if (ev.data?.type === "ready") {
          worker?.removeEventListener("message", onMsg);
          resolve();
        } else if (ev.data?.type === "error") {
          worker?.removeEventListener("message", onMsg);
          reject(new Error(ev.data.error || "VIDEO_CROP_WORKER_INIT_FAILED"));
        }
      };
      worker!.addEventListener("message", onMsg);
      worker!.addEventListener(
        "error",
        (err) => reject(new Error(err.message || "VIDEO_CROP_WORKER_ERROR")),
        { once: true }
      );
      worker!.postMessage(
        {
          cmd: "start",
          readable: processor.readable,
          writable: generator!.writable,
          lockedWidth: viewportCrop.lockedWidth,
          lockedHeight: viewportCrop.lockedHeight,
          viewport: {
            width: viewportCrop.viewportWidth,
            height: viewportCrop.viewportHeight,
          },
          ...(viewportCrop.tabWidth && viewportCrop.tabHeight
            ? {
                tabSize: {
                  width: viewportCrop.tabWidth,
                  height: viewportCrop.tabHeight,
                },
              }
            : {}),
        },
        [
          processor.readable as unknown as Transferable,
          generator!.writable as unknown as Transferable,
        ]
      );
    });

    await withTimeout(readyPromise, 1500, "VIDEO_CROP_WORKER_TIMEOUT");

    worker.addEventListener("error", (err) => {
      void recordFlightLog({
        level: "warn",
        process: "offscreen",
        sessionId,
        code: "VIDEO_CROP_WORKER_RUNTIME_ERROR",
        message: String(err.message || "Worker runtime error"),
      }).catch(() => undefined);
    });

    cropWorker = worker;
    cropOutputTrack = generator;
    return generator;
  } catch (error) {
    try {
      worker?.terminate();
    } catch {}
    try {
      generator?.stop();
    } catch {}
    void recordFlightLog({
      level: "warn",
      process: "offscreen",
      sessionId,
      code: "VIDEO_CROP_PIPELINE_FALLBACK",
      message: String(error instanceof Error ? error.message : error),
    }).catch(() => undefined);
    return undefined;
  }
}

async function startMedia(
  payload: Extract<RuntimeMessage, { type: "offscreen/start-media" }>["payload"]
): Promise<void> {
  // 幂等检查：已有录制进行中则拒绝重复启动
  if (recorder && recorder.state !== "inactive")
    throw new Error(t("mediaAlreadyRecording"));
  // 重置会话级状态：新会话从分片 0 开始重新计数
  activeSessionId = payload.sessionId;
  sequence = 0;
  storageWarningSent = false;
  recordingBlocked = false;
  activeMediaHash = new Sha256();
  activeMediaBytes = 0;
  // 采集源模式：tab（单标签页）或 desktop（窗口/屏幕）+ 对应 streamId
  const sourceMode = payload.sourceType ?? "tab";
  const constraints: MediaStreamConstraints = {
    video: {
      mandatory: {
        chromeMediaSource: sourceMode,
        chromeMediaSourceId: payload.streamId,
      },
    } as unknown as MediaTrackConstraints,
    audio: payload.captureAudio
      ? ({
          mandatory: {
            chromeMediaSource: sourceMode,
            chromeMediaSourceId: payload.streamId,
          },
        } as unknown as MediaTrackConstraints)
      : false,
  };
  try {
    capturedStream = await navigator.mediaDevices.getUserMedia(constraints);
    if (payload.captureAudio && capturedStream.getAudioTracks().length) {
      // 把 tab 音频输出到本地扬声器回放，否则录制期间标签页会被静音
      playbackContext = new AudioContext();
      const source = playbackContext.createMediaStreamSource(
        new MediaStream(capturedStream.getAudioTracks())
      );
      source.connect(playbackContext.destination);
    }
    const rawVideoTracks = capturedStream.getVideoTracks();
    const croppedVideoTrack =
      payload.viewportCrop && rawVideoTracks.length > 0
        ? await startCropPipeline(
            rawVideoTracks[0],
            payload.viewportCrop,
            payload.sessionId
          )
        : undefined;
    const recordingStream = new MediaStream([
      ...(croppedVideoTrack ? [croppedVideoTrack] : rawVideoTracks),
      ...(payload.captureAudio ? capturedStream.getAudioTracks() : []),
    ]);
    recorder = new MediaRecorder(recordingStream, {
      mimeType: chooseMimeType(payload.captureAudio),
      videoBitsPerSecond: payload.videoBitsPerSecond ?? 2_500_000,
      audioBitsPerSecond: payload.captureAudio ? 128_000 : undefined,
    });
    recorder.ondataavailable = (event) => {
      if (!event.data.size || !activeSessionId || recordingBlocked) return;
      const sessionId = activeSessionId;
      const chunkSequence = sequence++;
      const mimeType = event.data.type || recorder?.mimeType || "video/webm";
      let write!: Promise<void>;
      write = event.data
        .arrayBuffer()
        .then(async (buffer) => {
          // 分片 ID 按 (sessionId:sequence) 命名，保证有序且可精确去重
          const chunkRecord: MediaChunkRecord = {
            id: `${sessionId}:${chunkSequence}`,
            sessionId,
            chunk: buffer,
            sequence: chunkSequence,
            mimeType,
            recordedAt: Date.now(),
          };

          // 核心优化：直接独立写入 mediaChunks 单表，杜绝与主进程海量网络/日志事务争抢 sessions 表排他锁导致 Abort；
          // 内置 3 次轻量重试以吸收瞬时 I/O 争抢峰值。
          let writeError: unknown;
          for (let attempt = 0; attempt < 5; attempt++) {
            try {
              await db.saveMediaChunk(chunkRecord);
              writeError = undefined;
              break;
            } catch (err) {
              writeError = err;
              if (attempt < 4) {
                await new Promise((r) =>
                  setTimeout(r, Math.min(400, 50 * Math.pow(2, attempt)))
                );
              }
            }
          }
          if (writeError) {
            throw writeError;
          }

          // 累加哈希与媒体字节数
          activeMediaHash?.update(new Uint8Array(buffer));
          activeMediaBytes += buffer.byteLength;

          // 内存级配额防爆检查：超出最大限制时优雅停止，避免浏览器内存爆满
          const maxBytes = 536_870_912; // 512MB 兜底配额
          if (activeMediaBytes >= maxBytes) {
            recordingBlocked = true;
            await chrome.runtime
              .sendMessage(
                message(
                  "offscreen/media-state",
                  {
                    sessionId,
                    state: "error",
                    error: `SESSION_STORAGE_LIMIT_REACHED: ${t(
                      "mediaStorageLimitReached"
                    )}`,
                  },
                  sessionId,
                  "background"
                )
              )
              .catch(() => undefined);
            if (recorder?.state === "recording") recorder.stop();
          }
        })
        .catch(async (error) => {
          console.warn(
            "[Bug Lens Offscreen] 媒体分片落盘重试后依然异常:",
            error
          );
          void recordFlightLog({
            level: "error",
            process: "offscreen",
            sessionId,
            code: "MEDIA_CHUNK_WRITE_FAILED",
            message: String(error?.message ?? error),
            stack: error instanceof Error ? error.stack : undefined,
          }).catch(() => undefined);
          throw error;
        })
        .finally(() => pendingWrites.delete(write));
      pendingWrites.add(write);
      void write.catch(() => undefined);
    };
    recorder.onerror = (event) => {
      void chrome.runtime.sendMessage(
        message(
          "offscreen/media-state",
          {
            sessionId: activeSessionId,
            state: "error",
            error: String(event.error ?? t("mediaRecorderErrorEvent")),
          },
          activeSessionId,
          "background"
        )
      );
    };
    capturedStream.getTracks().forEach((track) =>
      track.addEventListener("ended", () => {
        // 用户切 Tab 或页面导航导致初始轨结束属于预期操作边界，立刻将缓冲区剩余音视频分片刷盘并优雅收口
        if (recorder && recorder.state === "recording") {
          try {
            recorder.requestData();
          } catch {}
          try {
            recorder.stop();
          } catch {}
          void teardownCropPipeline();
          void chrome.runtime
            .sendMessage(
              message(
                "offscreen/media-state",
                {
                  sessionId: activeSessionId,
                  state: "inactive",
                },
                activeSessionId,
                "background"
              )
            )
            .catch(() => undefined);
        }
      })
    );
    // timeslice 下限 250ms，避免分片过碎增加存储压力
    recorder.start(Math.max(250, payload.timesliceMs));
  } catch (error) {
    await teardownCropPipeline().catch(() => undefined);
    capturedStream?.getTracks().forEach((track) => track.stop());
    capturedStream = undefined;
    recorder = undefined;
    activeSessionId = undefined;
    activeMediaHash = undefined;
    activeMediaBytes = 0;
    await playbackContext?.close().catch(() => undefined);
    playbackContext = undefined;
    throw error;
  }
}

async function stopMedia(sessionId: string): Promise<void> {
  if (activeSessionId && activeSessionId !== sessionId)
    throw new Error(t("mediaSessionMismatch", activeSessionId));
  let stopError: unknown;
  try {
    if (recorder && recorder.state !== "inactive") {
      await withTimeout(
        new Promise<void>((resolve) => {
          recorder!.addEventListener("stop", () => resolve(), { once: true });
          try {
            recorder!.stop();
          } catch {
            resolve();
          }
        }),
        // 最多等 5s，确保 MediaRecorder 产出最后一段分片
        5_000,
        t("mediaStopTimeout")
      );
    }
  } catch (error) {
    stopError = error;
  }
  // 等待所有分片写入落库后再清理资源，避免丢数据
  const writes = await Promise.allSettled([...pendingWrites]);
  const failures = writes.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected"
  );

  // 记录该会话实时累加的最终媒体完整性校验哈希
  if (activeMediaHash && sessionId) {
    precomputedMediaIntegrityMap.set(sessionId, {
      byteLength: activeMediaBytes,
      sha256: activeMediaHash.digestHex(),
    });
  }

  await teardownCropPipeline().catch(() => undefined);
  capturedStream?.getTracks().forEach((track) => track.stop());
  await playbackContext?.close().catch(() => undefined);
  playbackContext = undefined;
  capturedStream = undefined;
  recorder = undefined;
  activeSessionId = undefined;
  activeMediaHash = undefined;
  const savedBytes = activeMediaBytes;
  activeMediaBytes = 0;
  storageWarningSent = false;
  recordingBlocked = false;

  // 关键容错：若已经有成功落盘的有效媒体分片（savedBytes > 0），绝不因为尾部收口超时或单片失败而整体熔断抛错！
  if (savedBytes > 0) {
    if (stopError || failures.length > 0) {
      console.warn(
        "[Bug Lens Offscreen] 媒体收盘时伴随轻微异常，但已成功保留有效音视频资产:",
        stopError,
        failures
      );
    }
    return;
  }

  if (stopError) throw stopError;
  // 任一既有分片写入失败，则本次停止以 MEDIA_CHUNK_WRITE_FAILED 上报
  if (failures.length)
    throw new Error(
      t(
        "mediaDataChunkWriteFailed",
        failures.map((failure) => String(failure.reason)).join("; ")
      )
    );
}

async function pauseMedia(sessionId: string): Promise<void> {
  if (activeSessionId && activeSessionId !== sessionId) return;
  if (recorder && recorder.state === "recording") {
    recorder.pause();
  }
}

async function resumeMedia(sessionId: string): Promise<void> {
  if (activeSessionId && activeSessionId !== sessionId) return;
  if (recorder && recorder.state === "paused") {
    recorder.resume();
  }
}

async function annotateImage(
  payload: Extract<
    RuntimeMessage,
    { type: "offscreen/annotate-image" }
  >["payload"]
): Promise<string> {
  // 绘制逻辑与 Background 本地标注共用 click-annotation，避免两份实现漂移
  const blob = await annotateClickImage(
    dataUrlToBlob(payload.dataUrl),
    payload
  );
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function renderIssueImage(
  payload: Extract<
    RuntimeMessage,
    { type: "offscreen/render-issue-image" }
  >["payload"]
): Promise<{ annotatedAssetId: string }> {
  const original = await db.getEvidenceAsset(payload.originalAssetId);
  if (!original)
    throw new Error(
      `ISSUE_ORIGINAL_ASSET_MISSING: ${t("issueOriginalAssetMissing")}`
    );
  // 以原始问题现场截图为基础绘制批注
  const bitmap = await createImageBitmap(
    new Blob([original.bytes], { type: original.mimeType })
  );
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("canvasContextUnavailable"));
    // JPEG 格式不支持透明度，预先填充纯白背景
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, bitmap.width, bitmap.height);

    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0);
    const x =
      bitmap.width * Math.min(1, Math.max(0, payload.annotation.point.xRatio));
    const y =
      bitmap.height * Math.min(1, Math.max(0, payload.annotation.point.yRatio));
    const unit = Math.max(2, Math.min(bitmap.width, bitmap.height) / 220);
    const red = payload.annotation.color || "#ef233c";
    // 兼容单框 targetBox 与多框 targetBoxes 两种结构
    const boxes = payload.annotation.targetBoxes?.length
      ? payload.annotation.targetBoxes
      : payload.annotation.targetBox
        ? [payload.annotation.targetBox]
        : [];
    const dpr =
      payload.devicePixelRatio || Math.max(1, Math.round(bitmap.width / 1200));
    const borderWidth = Math.max(1, Math.round(1 * dpr));
    const radius = Math.max(2, Math.round(2 * dpr));

    for (const box of boxes) {
      const bx = Math.round(bitmap.width * box.xRatio);
      const by = Math.round(bitmap.height * box.yRatio);
      const bw = Math.round(bitmap.width * box.widthRatio);
      const bh = Math.round(bitmap.height * box.heightRatio);
      const r = Math.min(radius, bh * 0.1, bw * 0.1);

      context.save();
      context.strokeStyle = "#ef233c";
      context.lineWidth = borderWidth;
      if (typeof context.roundRect === "function") {
        context.beginPath();
        context.roundRect(bx, by, bw, bh, r);
        context.stroke();
      } else {
        context.strokeRect(bx, by, bw, bh);
      }
      context.restore();
    }
    if (payload.annotation.label) {
      context.save();
      context.font = `600 ${Math.max(14, unit * 12)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      const label = payload.annotation.label.slice(0, 80);
      const metrics = context.measureText(label);
      const padding = unit * 8;
      const labelX = Math.max(
        padding,
        Math.min(bitmap.width - metrics.width - padding * 2, x + unit * 18)
      );
      const labelY = Math.max(
        padding + unit * 14,
        Math.min(bitmap.height - padding, y - unit * 18)
      );
      context.fillStyle = "rgba(29,33,41,.9)";
      context.fillRect(
        labelX,
        labelY - unit * 18,
        metrics.width + padding * 2,
        unit * 26
      );
      context.fillStyle = "#ffffff";
      context.fillText(label, labelX + padding, labelY);
      context.restore();
    }
    if (payload.annotation.userAnnotations?.length) {
      // 绘制用户手动批注：矩形 / 箭头 / 文字
      const userBorderWidth = Math.max(2, Math.round(2.5 * dpr));
      for (const item of payload.annotation.userAnnotations) {
        context.save();
        const strokeColor = item.color || "#165dff";
        context.strokeStyle = strokeColor;
        context.fillStyle = strokeColor;
        context.lineWidth = userBorderWidth;

        if (item.type === "rect") {
          const rx = Math.round(bitmap.width * item.xRatio);
          const ry = Math.round(bitmap.height * item.yRatio);
          const rw = Math.round(bitmap.width * item.widthRatio);
          const rh = Math.round(bitmap.height * item.heightRatio);
          context.strokeRect(rx, ry, rw, rh);
        } else if (item.type === "arrow") {
          const sx = Math.round(bitmap.width * item.startXRatio);
          const sy = Math.round(bitmap.height * item.startYRatio);
          const ex = Math.round(bitmap.width * item.endXRatio);
          const ey = Math.round(bitmap.height * item.endYRatio);

          context.beginPath();
          context.moveTo(sx, sy);
          context.lineTo(ex, ey);
          context.stroke();

          const angle = Math.atan2(ey - sy, ex - sx);
          const headLen = Math.max(12, Math.round(14 * dpr));
          context.beginPath();
          context.moveTo(ex, ey);
          context.lineTo(
            ex - headLen * Math.cos(angle - Math.PI / 6),
            ey - headLen * Math.sin(angle - Math.PI / 6)
          );
          context.lineTo(
            ex - headLen * Math.cos(angle + Math.PI / 6),
            ey - headLen * Math.sin(angle + Math.PI / 6)
          );
          context.closePath();
          context.fill();
        } else if (item.type === "text" && item.text) {
          const tx = Math.round(bitmap.width * item.xRatio);
          const ty = Math.round(bitmap.height * item.yRatio);
          const fontSize = Math.max(
            14,
            Math.round((item.fontSize || 16) * dpr)
          );
          context.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
          const pad = Math.round(4 * dpr);

          context.fillStyle = strokeColor;
          context.fillText(item.text, tx, ty - pad / 2);
        }
        context.restore();
      }
    }
    const bytes = await (
      await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })
    ).arrayBuffer();
    // 批注结果作为新的证据资产落库
    const stored = await db.saveEvidenceAssetWithinBudget({
      id: payload.annotatedAssetId,
      sessionId: payload.sessionId,
      issueSceneId: payload.issueSceneId,
      kind: "issue-annotated",
      mimeType: "image/jpeg",
      bytes,
      width: bitmap.width,
      height: bitmap.height,
      createdAtEpochMs: Date.now(),
    });
    if (!stored.stored)
      throw new Error(
        `SESSION_STORAGE_LIMIT_REACHED: ${t("issueAnnotationImageNotSaved")}`
      );
    return { annotatedAssetId: payload.annotatedAssetId };
  } finally {
    bitmap.close();
  }
}

async function exportPack(payload: {
  sessionId: string;
  traceContext?: ExportTraceContext;
  promptSettings?: ClipboardPromptSettings;
}): Promise<{
  prompt: string;
  ticketTemplate?: string;
  ticketHtml?: string;
  blobUrl: string;
  filename: string;
  perfReport?: PerfReportData;
  queryTimeMs?: number;
  packTimeMs?: number;
  totalEntries?: number;
  totalBytes?: number;
  stage3Metrics?: Stage3Metrics;
  stage4Metrics?: Stage4Metrics;
  traceContext?: ExportTraceContext;
}> {
  try {
    const t0 = performance.now();
    // 1. PreviewSessionRuntime 从 IndexedDB 批量查询各表耗时
    const tDbStart = performance.now();
    const runtime = new PreviewSessionRuntime(db);
    await runtime.load(payload.sessionId, { forExport: true });
    const snapshot = runtime.getPackageSnapshot();
    if (!snapshot) {
      throw new Error(`FAILED_TO_LOAD_SNAPSHOT: ${t("failedToLoadSnapshot")}`);
    }
    const dbQueryDurationMs = performance.now() - tDbStart;

    const filename = buildSessionReportFilename(payload.sessionId);

    // 2. 静态报告模版加载耗时
    const tTemplateStart = performance.now();
    const reportAssets = await loadStaticReportAssets();
    const templateLoadDurationMs = performance.now() - tTemplateStart;

    // 3. 离线 HTML/JSON 组装耗时
    const tAssembleStart = performance.now();
    const packageFiles = buildEvidencePackage(snapshot, reportAssets);
    const assembleDurationMs = performance.now() - tAssembleStart;

    // 4. AI Prompt 提示词与工单模板渲染耗时与字符规模
    const tPromptStart = performance.now();
    const prompt = buildClipboardAiPrompt(
      snapshot,
      filename,
      payload.promptSettings
    );
    const ticketBundle = buildTicketBundle(snapshot, filename);
    const promptRenderDurationMs = performance.now() - tPromptStart;
    const promptCharCount = prompt.length;

    const stage3Metrics: Stage3Metrics = {
      dbQueryDurationMs,
      idbReadDurationMs: runtime.lastIdbReadDurationMs,
      sourceMapDurationMs: runtime.lastSourceMapDurationMs,
      templateLoadDurationMs,
      assembleDurationMs,
      promptRenderDurationMs,
      promptCharCount,
      totalDurationMs:
        dbQueryDurationMs +
        templateLoadDurationMs +
        assembleDurationMs +
        promptRenderDurationMs,
    };

    const t1 = performance.now();
    const queryTimeMs = t1 - t0;

    const zipChunks: Uint8Array[] = [];
    const sink = {
      write: async (chunk: Uint8Array) => {
        zipChunks.push(chunk);
      },
      close: async () => {},
      abort: async () => {},
    };

    const precomputedMediaIntegrity = precomputedMediaIntegrityMap.get(
      payload.sessionId
    );

    let collectedPerfReport: PerfReportData | undefined;

    // 4. 流式 ZIP 封包与哈希管线 (Stage 4)
    const progress = await writeEvidenceArchive({
      files: packageFiles as ArchiveFile[],
      sessionId: payload.sessionId,
      mediaSource: db,
      sink,
      precomputedMediaIntegrity,
      onPerfReport: (report) => {
        collectedPerfReport = report;
      },
      createManifest: (integrity) => ({
        name: "manifest.json",
        data: new TextEncoder().encode(
          JSON.stringify(
            buildExportManifest(snapshot.session, integrity),
            null,
            2
          )
        ),
      }),
    });

    const t2 = performance.now();
    const packTimeMs = t2 - t1;

    const zipBlob = new Blob(zipChunks as BlobPart[], {
      type: "application/zip",
    });
    // 生成可下载的 Blob URL，交由后台侧触发下载
    const blobUrl = URL.createObjectURL(zipBlob);

    const traceContext = payload.traceContext;
    if (traceContext) {
      traceContext.stage3 = stage3Metrics;
      if (progress.stage4Metrics) {
        traceContext.stage4 = progress.stage4Metrics;
      }
    }

    return {
      prompt,
      ticketTemplate: ticketBundle.markdown,
      ticketHtml: ticketBundle.html,
      blobUrl,
      filename,
      perfReport: collectedPerfReport,
      queryTimeMs,
      packTimeMs,
      totalEntries: progress.entriesWritten,
      totalBytes: progress.bytesWritten,
      stage3Metrics,
      stage4Metrics: progress.stage4Metrics,
      traceContext,
    };
  } finally {
    precomputedMediaIntegrityMap.delete(payload.sessionId);
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!isEnvelope(raw)) return;
  const incoming = raw as RuntimeMessage;
  // 仅处理明确指定发给 offscreen 的消息，其余消息直接忽略
  if (incoming.target && incoming.target !== "offscreen") return;

  (async () => {
    try {
      if (incoming.type === "offscreen/start-media") {
        await startMedia(incoming.payload);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/stop-media") {
        await stopMedia(incoming.payload.sessionId);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/flush-media") {
        if (recorder && recorder.state === "recording") {
          try {
            recorder.requestData();
          } catch (e) {
            console.warn("[Bug Lens Offscreen] 刷新媒体分片异常:", e);
          }
        }
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/pause-media") {
        await pauseMedia(incoming.payload.sessionId);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/resume-media") {
        await resumeMedia(incoming.payload.sessionId);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/update-viewport") {
        if (cropWorker && activeSessionId === incoming.payload.sessionId) {
          cropWorker.postMessage({
            cmd: "update-viewport",
            viewport: {
              width: incoming.payload.width,
              height: incoming.payload.height,
            },
            ...(incoming.payload.tabWidth && incoming.payload.tabHeight
              ? {
                  tabSize: {
                    width: incoming.payload.tabWidth,
                    height: incoming.payload.tabHeight,
                  },
                }
              : {}),
          });
        }
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/status") {
        sendResponse({
          ok: true,
          active:
            activeSessionId === incoming.payload.sessionId &&
            (recorder?.state === "recording" || recorder?.state === "paused"),
        });
      } else if (incoming.type === "offscreen/annotate-image") {
        const dataUrl = await annotateImage(incoming.payload);
        sendResponse({ ok: true, dataUrl });
      } else if (incoming.type === "offscreen/render-issue-image") {
        const result = await renderIssueImage(incoming.payload);
        sendResponse({ ok: true, ...result });
      } else if (incoming.type === "offscreen/preload-export") {
        void loadStaticReportAssets().catch(() => {});
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/export-pack") {
        const result = await exportPack(incoming.payload);
        sendResponse({ ok: true, ...result });
      }
    } catch (error) {
      sendResponse({ ok: false, error: String(error) });
    }
  })();

  return true;
});
