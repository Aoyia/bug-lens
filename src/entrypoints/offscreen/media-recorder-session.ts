import {
  message,
  type MediaIntegrity,
  type RuntimeMessage,
  type VideoPausedInterval,
  type VideoViewportCropPayload,
} from "../../shared/protocol";
import { t } from "../../shared/i18n";
import { db, type MediaChunkRecord } from "../../storage/db";
import { Sha256 } from "../../export/sha256";
import { recordFlightLog } from "../../diagnostics/diagnostics-store";

// ---- 录制状态（offscreen 生命周期内共享的会话级单例状态）----
let recorder: MediaRecorder | undefined;
let capturedStream: MediaStream | undefined;
let playbackContext: AudioContext | undefined;
let cropWorker: Worker | undefined;
let cropOutputTrack: MediaStreamTrack | undefined;
let sequence = 0;
let activeSessionId: string | undefined;
let storageWarningSent = false;
let recordingBlocked = false;
const pendingWrites = new Set<Promise<void>>();
let activeMediaHash: Sha256 | undefined;
let activeMediaBytes = 0;
let unflushedMediaBytes = 0;
let lastMediaUsageSyncAt = 0;
let activeMaxSessionBytes = 536_870_912; // 512MB 兜底配额
let videoPausedIntervals: VideoPausedInterval[] = [];
let activePauseStartedAt: number | undefined;
let mediaUsageSyncChain: Promise<void> = Promise.resolve();
const MEDIA_USAGE_SYNC_BYTES_THRESHOLD = 2 * 1024 * 1024; // 2MB 低频批量回写阈值
const MEDIA_USAGE_SYNC_INTERVAL_MS = 5_000; // 5s 低频批量回写周期
const precomputedMediaIntegrityMap = new Map<string, MediaIntegrity>();

/**
 * 将已落盘的视频分片增量字节与最终媒体完整性摘要合并写入 RecordingSession，
 * 既纳入会话总用量，又避免每个视频分片争抢 sessions 表排他锁。
 */
function syncSessionMediaStats(
  sessionId: string,
  finalIntegrity?: MediaIntegrity,
  finalPausedIntervals?: VideoPausedInterval[]
): Promise<void> {
  const deltaBytes = unflushedMediaBytes;
  if (deltaBytes === 0 && !finalIntegrity && !finalPausedIntervals?.length) {
    return mediaUsageSyncChain;
  }
  unflushedMediaBytes = 0;
  lastMediaUsageSyncAt = Date.now();
  const task = mediaUsageSyncChain
    .catch(() => undefined)
    .then(async () => {
      try {
        await db.updateSession(sessionId, (current) => {
          const prevUsed = current.storage?.usedBytes ?? 0;
          const nextUsed = prevUsed + deltaBytes;
          const maxBytes =
            current.options?.maxSessionBytes ?? activeMaxSessionBytes;
          const limitReached =
            Boolean(current.storage?.limitReached) ||
            nextUsed >= maxBytes * 0.9;
          return {
            ...current,
            storage: {
              ...current.storage,
              usedBytes: nextUsed,
              limitReached,
            },
            ...(finalPausedIntervals?.length
              ? {
                  timeline: {
                    ...current.timeline,
                    videoPausedIntervals: finalPausedIntervals,
                  },
                }
              : {}),
            ...(finalIntegrity ? { mediaIntegrity: finalIntegrity } : {}),
          };
        });
      } catch {
        // 回写失败时归还未同步字节，待下个周期或停止录制时重试
        if (activeSessionId === sessionId) {
          unflushedMediaBytes += deltaBytes;
        }
      }
    });
  mediaUsageSyncChain = task;
  return task;
}

export function getActiveSessionId(): string | undefined {
  return activeSessionId;
}

export function isSessionActive(sessionId: string): boolean {
  return (
    activeSessionId === sessionId &&
    (recorder?.state === "recording" || recorder?.state === "paused")
  );
}

export function getPrecomputedMediaIntegrity(
  sessionId: string
): { byteLength: number; sha256: string } | undefined {
  return precomputedMediaIntegrityMap.get(sessionId);
}

export function clearPrecomputedMediaIntegrity(sessionId: string): void {
  precomputedMediaIntegrityMap.delete(sessionId);
}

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

export async function startMedia(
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
  unflushedMediaBytes = 0;
  videoPausedIntervals = [];
  activePauseStartedAt = undefined;
  lastMediaUsageSyncAt = Date.now();
  const currentSession = await db
    .getSession(payload.sessionId)
    .catch(() => undefined);
  activeMaxSessionBytes =
    currentSession?.options?.maxSessionBytes ?? 536_870_912;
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

          // 累加哈希与媒体字节数，并低频批量同步到会话存储用量
          activeMediaHash?.update(new Uint8Array(buffer));
          activeMediaBytes += buffer.byteLength;
          unflushedMediaBytes += buffer.byteLength;
          if (
            unflushedMediaBytes >= MEDIA_USAGE_SYNC_BYTES_THRESHOLD ||
            Date.now() - lastMediaUsageSyncAt >= MEDIA_USAGE_SYNC_INTERVAL_MS
          ) {
            void syncSessionMediaStats(sessionId);
          }

          // 内存级配额防爆检查：超出最大限制时优雅停止，避免浏览器内存爆满
          const maxBytes = activeMaxSessionBytes;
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
    unflushedMediaBytes = 0;
    await playbackContext?.close().catch(() => undefined);
    playbackContext = undefined;
    throw error;
  }
}

export async function stopMedia(sessionId: string): Promise<void> {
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

  // 闭合未结束的暂停区间（例如在切离主标签页期间直接结束录制）
  if (activePauseStartedAt != null) {
    const endMs = Date.now();
    if (endMs > activePauseStartedAt) {
      videoPausedIntervals.push({ startMs: activePauseStartedAt, endMs });
    }
    activePauseStartedAt = undefined;
  }
  const finalPausedIntervals = videoPausedIntervals.length
    ? videoPausedIntervals.map((seg) => ({ ...seg }))
    : undefined;

  // 记录该会话实时累加的最终媒体完整性校验哈希，并将剩余媒体用量 + mediaIntegrity + 真实暂停区间持久化
  let finalMediaIntegrity: MediaIntegrity | undefined;
  if (activeMediaHash && sessionId && activeMediaBytes > 0) {
    finalMediaIntegrity = {
      byteLength: activeMediaBytes,
      sha256: activeMediaHash.digestHex(),
    };
    precomputedMediaIntegrityMap.set(sessionId, finalMediaIntegrity);
  }
  if (sessionId) {
    await syncSessionMediaStats(
      sessionId,
      finalMediaIntegrity,
      finalPausedIntervals
    ).catch(() => undefined);
  }

  await teardownCropPipeline().catch(() => undefined);
  capturedStream?.getTracks().forEach((track) => track.stop());
  await playbackContext?.close().catch(() => undefined);
  playbackContext = undefined;
  capturedStream = undefined;
  recorder = undefined;
  activeSessionId = undefined;
  activeMediaHash = undefined;
  videoPausedIntervals = [];
  activePauseStartedAt = undefined;
  const savedBytes = activeMediaBytes;
  activeMediaBytes = 0;
  unflushedMediaBytes = 0;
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

export function flushMedia(): void {
  if (recorder && recorder.state === "recording") {
    try {
      recorder.requestData();
    } catch (e) {
      console.warn("[Bug Lens Offscreen] 刷新媒体分片异常:", e);
    }
  }
}

export async function pauseMedia(sessionId: string): Promise<void> {
  if (activeSessionId && activeSessionId !== sessionId) return;
  if (recorder && recorder.state === "recording") {
    try {
      recorder.requestData();
    } catch {}
    recorder.pause();
    activePauseStartedAt = Date.now();
  }
}

export async function resumeMedia(sessionId: string): Promise<void> {
  if (activeSessionId && activeSessionId !== sessionId) return;
  if (recorder && recorder.state === "paused") {
    recorder.resume();
    if (activePauseStartedAt != null) {
      const endMs = Date.now();
      if (endMs > activePauseStartedAt) {
        videoPausedIntervals.push({ startMs: activePauseStartedAt, endMs });
        if (sessionId) {
          void syncSessionMediaStats(
            sessionId,
            undefined,
            videoPausedIntervals.map((seg) => ({ ...seg }))
          );
        }
      }
      activePauseStartedAt = undefined;
    }
  }
}

export function updateViewport(
  payload: Extract<
    RuntimeMessage,
    { type: "offscreen/update-viewport" }
  >["payload"]
): void {
  if (cropWorker && activeSessionId === payload.sessionId) {
    cropWorker.postMessage({
      cmd: "update-viewport",
      viewport: {
        width: payload.width,
        height: payload.height,
      },
      ...(payload.tabWidth && payload.tabHeight
        ? {
            tabSize: {
              width: payload.tabWidth,
              height: payload.tabHeight,
            },
          }
        : {}),
    });
  }
}
