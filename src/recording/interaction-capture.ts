import { DevProfiler } from "../shared/dev-profiler.ts";
import { recordMicroOp } from "../diagnostics/diagnostics-store.ts";
import {
  applyInteractionEvent,
  type InteractionEvent,
} from "../domain/interaction-ledger.ts";
import {
  sanitizeInteractionRecord,
  sanitizeText,
} from "../domain/privacy-policy.ts";
import {
  flushStorageBatchQueue,
  type EvidenceRepository,
} from "../storage/db.ts";
import { t } from "../shared/i18n.ts";
import {
  annotateClickImage,
  canAnnotateInCurrentContext,
  dataUrlToBlob,
  type ClickAnnotationPayload,
} from "../shared/click-annotation.ts";
import { getAdmissionRejection } from "../domain/session-admission.ts";
import {
  message,
  type CaptureIssue,
  type InteractionRecord,
  type RecordingSession,
  type RuntimeMessage,
} from "../shared/protocol.ts";
import {
  buildCaptureIssue,
  dataUrlToBytes,
  enqueueByKey,
  toEvidenceImageMimeType,
  withTimeout,
} from "../shared/utils.ts";
import {
  assertTargetTabIsActive,
  captureTabScreenshot,
} from "./tab-screenshot.ts";
import type { RecordingSessionEvent } from "../domain/recording-session.ts";

type InteractionRepository = Pick<
  EvidenceRepository,
  | "getActiveSession"
  | "getInteraction"
  | "saveInteractionWithinBudget"
  | "saveEvidenceAssetWithinBudget"
> & {
  saveInteraction?: (record: InteractionRecord) => Promise<void>;
  getInteractions?: (sessionId: string) => Promise<InteractionRecord[]>;
};

type SessionEventWriter = (
  sessionId: string,
  event: RecordingSessionEvent
) => Promise<RecordingSession>;

type UpdateCircleBoundsPayload = Extract<
  RuntimeMessage,
  { type: "interaction/update-circle-bounds" }
>["payload"];

type CircleRawFrame = {
  rawDataUrl: string;
  viewport: { width: number; height: number };
  capturedAt: number;
};

const issue = (
  code: string,
  messageText: string,
  source: CaptureIssue["source"]
) => buildCaptureIssue(code, messageText, source, true);

export class InteractionCapture {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly pending = new Set<Promise<void>>();
  private readonly repository: InteractionRepository;
  private readonly writeSessionEvent: SessionEventWriter;
  private readonly isStopping: (sessionId: string) => boolean;
  private readonly channelTimeoutMs: number;
  private aborted = false;
  private abortedSessionId?: string;
  private abortController = new AbortController();
  private readonly sessionInteractions = new Map<string, Set<string>>();
  private readonly circleRawFrames = new Map<string, CircleRawFrame>();
  private static readonly CIRCLE_RAW_FRAME_TTL_MS = 15_000;
  private static readonly MAX_CIRCLE_RAW_FRAMES = 5;
  /**
   * CDP 截图熔断：按 tabId 记录熔断截止时间。
   * 单次超时只熔断对应标签页并在冷却后自动恢复，避免一次瞬时卡顿把整场录制永久降级到
   * captureVisibleTab（后者受每秒 2 次配额限制，且 activeTab 授权不覆盖后续纳管的副标签页）。
   */
  private readonly cdpBreakerUntil = new Map<number, number>();
  private static readonly CDP_BREAKER_COOLDOWN_MS = 5000;

  constructor(
    repository: InteractionRepository,
    writeSessionEvent: SessionEventWriter,
    isStopping: (sessionId: string) => boolean,
    channelTimeoutMs = 1000
  ) {
    this.repository = repository;
    this.writeSessionEvent = writeSessionEvent;
    this.isStopping = isStopping;
    this.channelTimeoutMs = channelTimeoutMs;
  }

  handle(
    interaction: InteractionRecord,
    sender: chrome.runtime.MessageSender
  ): Promise<void> {
    return this.track(this.handleInteraction(interaction, sender));
  }

  cancel(
    interactionId: string,
    interaction: InteractionRecord | undefined,
    nonce: string | undefined,
    sender: chrome.runtime.MessageSender
  ): Promise<void> {
    return this.track(
      this.cancelInteraction(interactionId, interaction, nonce, sender)
    );
  }

  updateCircleBounds(
    payload: UpdateCircleBoundsPayload,
    nonce: string | undefined,
    sender: chrome.runtime.MessageSender
  ): Promise<void> {
    return this.track(this.updateCircleBoundsImpl(payload, nonce, sender));
  }

  supersede(sessionId: string, interactionId: string): Promise<void> {
    return this.track(this.supersedeImpl(sessionId, interactionId));
  }

  async upgrade(
    interactionId: string,
    kind: InteractionRecord["kind"]
  ): Promise<void> {
    const session = await this.repository.getActiveSession();
    if (!session) return;
    const previous = await this.repository.getInteraction(interactionId);
    if (!previous || previous.sessionId !== session.id) return;
    if (previous.kind === kind) return;
    await this.repository.saveInteractionWithinBudget({
      ...previous,
      kind,
    });
  }

  reset(): void {
    this.aborted = false;
    this.abortedSessionId = undefined;
    this.abortController = new AbortController();
    this.captureQueue = Promise.resolve();
    this.cdpBreakerUntil.clear();
    this.latestTopViewport = undefined;
    this.lastCaptureTime = 0;
    this.lastCapturedFrame = null;
    this.pending.clear();
    this.sessionInteractions.clear();
    this.circleRawFrames.clear();
  }

  /** 停止时调用：立即熔断取消在途未截取的队列，并在超时保护下等待当前执行完成 */
  abortPending(sessionId?: string): void {
    this.aborted = true;
    if (sessionId) {
      this.abortedSessionId = sessionId;
    }
    this.abortController.abort();
  }

  /** 收敛会话中仍处于 pending 状态的交互截图为 unavailable 终态 */
  async finalizePending(sessionId: string): Promise<void> {
    await flushStorageBatchQueue().catch(() => {});
    let records: InteractionRecord[] = [];
    if (this.repository.getInteractions) {
      records = await this.repository.getInteractions(sessionId);
    }
    const ids = this.sessionInteractions.get(sessionId);
    if (ids) {
      const existingIds = new Set(records.map((r) => r.id));
      const missingIds = Array.from(ids).filter((id) => !existingIds.has(id));
      if (missingIds.length > 0) {
        const fetched = await Promise.all(
          missingIds.map((id) => this.repository.getInteraction(id))
        );
        for (const f of fetched) {
          if (f) records.push(f);
        }
      }
    }

    const pending = records.filter((i) => i.screenshot?.status === "pending");
    if (!pending.length) return;

    await Promise.all(
      pending.map(async (item) => {
        await this.enqueue(`${sessionId}:${item.id}`, async () => {
          const current = await this.repository.getInteraction(item.id);
          if (current && current.screenshot?.status === "pending") {
            const next: InteractionRecord = {
              ...current,
              screenshot: {
                status: "unavailable",
                issue: t("screenshotUnavailable"),
              },
            };
            const res = await this.repository.saveInteractionWithinBudget(next);
            if (!res.stored && this.repository.saveInteraction) {
              await this.repository.saveInteraction(next);
            }
          }
        });
      })
    );
    await flushStorageBatchQueue().catch(() => {});
  }

  async drain(timeoutMs = 1200, sessionId?: string): Promise<string[]> {
    const errors: string[] = [];
    await flushStorageBatchQueue().catch(() => {});
    if (this.pending.size) {
      // 1. 给予优雅排空窗口：短超时（单测 <=500ms）设为 150ms 保证挂起时快速熔断；正常停止（>=1000ms）给予充裕窗口排空真实在途交互
      const gracePeriodMs =
        timeoutMs <= 500 ? 150 : Math.max(0, timeoutMs - 250);
      let graceTimer: any;
      const gracePromise = new Promise<void>((resolve) => {
        graceTimer = setTimeout(resolve, gracePeriodMs);
      });
      const inFlightPromise = Promise.allSettled(Array.from(this.pending));

      await Promise.race([inFlightPromise, gracePromise]);
      if (graceTimer) clearTimeout(graceTimer);

      // 2. 优雅期结束后，若仍有排队未完成的任务（例如卡死/挂起），立即触发 abort 熔断中断在途阻塞
      this.abortPending(sessionId);

      // 3. 在剩余的超时窗口内等待熔断清理完成
      const remainingTimeoutMs = Math.max(0, timeoutMs - gracePeriodMs);
      let hardTimer: any;
      const hardTimeoutPromise = new Promise<void>((resolve) => {
        hardTimer = setTimeout(resolve, remainingTimeoutMs);
      });
      const drainPromise = inFlightPromise.then((results) => {
        for (const res of results) {
          if (
            res.status === "rejected" &&
            res.reason?.message !== "CAPTURE_ABORTED"
          ) {
            errors.push(
              t("cleanupInteractionWriteFailed", [String(res.reason)])
            );
          }
        }
      });

      await Promise.race([drainPromise, hardTimeoutPromise]);
      if (hardTimer) clearTimeout(hardTimer);
      this.pending.clear();
    } else {
      this.abortPending(sessionId);
    }

    try {
      const targetSessionIds = new Set<string>();
      if (sessionId) targetSessionIds.add(sessionId);
      if (this.abortedSessionId) targetSessionIds.add(this.abortedSessionId);
      const activeSession = await this.repository
        .getActiveSession()
        .catch(() => undefined);
      if (activeSession?.id) targetSessionIds.add(activeSession.id);
      for (const sid of this.sessionInteractions.keys()) {
        targetSessionIds.add(sid);
      }

      for (const sid of targetSessionIds) {
        await this.finalizePending(sid);
        this.sessionInteractions.delete(sid);
      }
    } catch (err) {
      errors.push(String(err));
    }
    await flushStorageBatchQueue().catch(() => {});

    return errors;
  }

  private track(task: Promise<void>): Promise<void> {
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task)
    );
    return task;
  }

  private enqueue<T>(key: string, work: () => Promise<T>): Promise<T> {
    return enqueueByKey(this.queues, key, work);
  }

  /**
   * 以 sessionId:interactionId 为 key 的串行队列执行 applyInteractionEvent：
   * 同一交互的并发事件（候选→确认、截图落库等）按到达顺序合并，避免读-改-写竞争。
   */
  private persist(
    sessionId: string,
    interactionId: string,
    event: InteractionEvent
  ): Promise<{
    previous?: InteractionRecord;
    next?: InteractionRecord;
    budgetRejected?: boolean;
  }> {
    return this.enqueue(`${sessionId}:${interactionId}`, async () => {
      const previous = await this.repository.getInteraction(interactionId);
      const next = applyInteractionEvent(previous, event);
      if (next && next !== previous) {
        const stored = await this.repository.saveInteractionWithinBudget(next);
        if (!stored.stored) {
          if (
            event.type === "screenshot-unavailable" &&
            this.repository.saveInteraction
          ) {
            await this.repository.saveInteraction(next);
            return { previous, next };
          }
          return { previous, next: previous, budgetRejected: true };
        }
      }
      return { previous, next };
    });
  }

  /**
   * 准入校验链：会话存在、非停止中、状态在录制状态集内，且消息来自录制目标
   * tab、nonce 与会话匹配（防串会话 / 伪造请求）。
   */
  private isAccepted(
    session: RecordingSession | undefined,
    sender: chrome.runtime.MessageSender,
    nonce: string | undefined
  ): session is RecordingSession {
    return (
      getAdmissionRejection({
        session,
        tabId: sender.tab?.id,
        nonce,
        isStopping: this.isStopping,
      }) === undefined
    );
  }

  private latestTopViewport?: { width: number; height: number };

  /**
   * 多级权威顶层视口决议策略：
   * 1. 来自主帧 (frameId === 0) 的最新交互视口；
   * 2. 之前已确立的最新主帧视口缓存（抵消子 frame 局部退化尺寸）；
   * 3. 会话启动时主帧上报的权威环境快照 (session.target.environment)；
   * 4. 自身已成功解析的视口；
   * 5. 桌面标准基线兜底 (1280x720)。
   */
  private resolveTopViewport(
    session: RecordingSession,
    interaction: InteractionRecord,
    frameId: number
  ): { width: number; height: number } {
    const incomingVp = interaction.coordinates?.viewport;
    const hasIncomingVp = Boolean(
      incomingVp && incomingVp.width > 0 && incomingVp.height > 0
    );

    // 1. 若交互来自主帧，其视口为最新权威顶层视口
    if (frameId === 0 && hasIncomingVp) {
      this.latestTopViewport = {
        width: incomingVp.width,
        height: incomingVp.height,
      };
      return this.latestTopViewport;
    }

    // 2. 若已有之前由主帧交互确立的最新顶层视口
    if (
      this.latestTopViewport &&
      this.latestTopViewport.width > 0 &&
      this.latestTopViewport.height > 0
    ) {
      if (frameId !== 0) {
        return this.latestTopViewport;
      }
    }

    // 3. 检查会话录制启动时主帧上报的权威环境快照中的视口
    const env = session.target.environment;
    if (env && env.viewportWidth > 0 && env.viewportHeight > 0) {
      const envViewport = {
        width: env.viewportWidth,
        height: env.viewportHeight,
      };
      this.latestTopViewport = envViewport;
      return envViewport;
    }

    // 4. 若子 frame 自身已成功解析到有效视口
    if (hasIncomingVp) {
      return {
        width: incomingVp.width,
        height: incomingVp.height,
      };
    }

    // 5. 最终安全兜底
    return { width: 1280, height: 720 };
  }

  private async handleInteraction(
    interaction: InteractionRecord,
    sender: chrome.runtime.MessageSender
  ): Promise<void> {
    const session = await this.repository.getActiveSession();
    if (!this.isAccepted(session, sender, interaction.sessionId)) return;

    if (this.aborted && !this.isStopping(session.id)) {
      this.reset();
    }

    const authoritativeFrameId =
      typeof sender.frameId === "number"
        ? sender.frameId
        : interaction.page.frameId >= 0
          ? interaction.page.frameId
          : 0;

    const effectiveViewport = this.resolveTopViewport(
      session,
      interaction,
      authoritativeFrameId
    );

    // 脱敏后落库：强制绑定当前会话 id 并按隐私模式过滤，同时按会话选项
    // 关闭截图存储（captureScreenshots 未开启时置 disabled）
    const incoming = sanitizeInteractionRecord(
      {
        ...interaction,
        sessionId: session.id,
        page: {
          ...interaction.page,
          frameId: authoritativeFrameId,
          ...(typeof sender.tab?.id === "number"
            ? { tabId: sender.tab.id }
            : {}),
        },
        coordinates: {
          ...interaction.coordinates,
          viewport: effectiveViewport,
        },
        screenshot: session.options.captureScreenshots
          ? interaction.screenshot
          : { status: "disabled" },
      },
      session.options.privacyMode
    );
    let interactionSet = this.sessionInteractions.get(session.id);
    if (!interactionSet) {
      interactionSet = new Set<string>();
      this.sessionInteractions.set(session.id, interactionSet);
    }
    const isFirstSeen = !interactionSet.has(incoming.id);
    interactionSet.add(incoming.id);

    // 关键时序保证：pointerdown (candidate) 到达后必须立即启动视口截屏，
    // 绝不能被下方 persist() 的 IndexedDB 200ms 批量合并窗口阻塞，否则截屏将延后至 click 触发弹窗/过渡动画之后（导致半透明重影模糊）
    const preCapturedFrame =
      session.options.captureScreenshots && isFirstSeen && !this.aborted
        ? this.captureRawFrame(session, sender)
        : undefined;
    preCapturedFrame?.catch(() => undefined);

    const event: InteractionEvent =
      incoming.status === "confirmed"
        ? { type: "confirmed", interaction: incoming }
        : { type: "candidate", interaction: incoming };
    const { previous, next, budgetRejected } = await this.persist(
      session.id,
      incoming.id,
      event
    );
    if (budgetRejected) {
      await this.writeSessionEvent(session.id, {
        type: "capture-issue",
        issue: issue(
          "SESSION_STORAGE_LIMIT_REACHED",
          t("interactionStorageLimitReached"),
          "storage"
        ),
      });
      return;
    }
    if (!next) return;
    const interactionDelta = {
      interactionCount: previous ? 0 : 1,
      confirmedInteractionCount:
        next.status === "confirmed" && previous?.status !== "confirmed" ? 1 : 0,
    };
    // 仅在计数有净变化时推送 quality-delta（新增交互 / 首次确认），供质量统计
    if (
      interactionDelta.interactionCount ||
      interactionDelta.confirmedInteractionCount
    ) {
      await this.writeSessionEvent(session.id, {
        type: "quality-delta",
        delta: interactionDelta,
      });
    }
    if (session.options.captureScreenshots && !previous && !this.aborted) {
      await this.captureScreenshot(session, next, sender, preCapturedFrame);
    } else if (
      session.options.captureScreenshots &&
      !previous &&
      this.aborted
    ) {
      await this.persist(session.id, next.id, {
        type: "screenshot-unavailable",
        issue: t("screenshotUnavailable"),
      });
    }
  }

  private lastCaptureTime = 0;
  private captureQueue = Promise.resolve();
  private lastCapturedFrame: {
    tabId: number;
    dataUrl: string;
    capturedAt: number;
  } | null = null;

  /**
   * 优先通过 CDP Page.captureScreenshot 获取视口高保真原始帧（无 2次/秒 配额限制，耗时仅 30-50ms）
   * 优雅降级兼容 chrome.tabs.captureVisibleTab 并具备高频点击底图复用保护
   */
  private async executeCaptureScreenshot(
    session: RecordingSession,
    targetTabId?: number,
    targetWindowId?: number
  ): Promise<string> {
    const task = this.captureQueue.then(async () => {
      if (this.aborted) {
        throw new Error("CAPTURE_ABORTED");
      }

      const elapsed = Date.now() - this.lastCaptureTime;
      // 轻量防抖 40ms（支持高达 25fps 密集点击截屏）
      if (elapsed < 40) {
        await new Promise((resolve) => setTimeout(resolve, 40 - elapsed));
      }
      if (this.aborted) {
        throw new Error("CAPTURE_ABORTED");
      }

      this.lastCaptureTime = Date.now();
      // 使用发生交互的真实 Tab ID（副 Tab 操作时指向副 Tab，而非主 Tab）
      const tabId = targetTabId ?? session.target.tabId;

      try {
        const dataUrl = await captureTabScreenshot({
          tabId,
          windowId: targetWindowId,
          skipCdp: (this.cdpBreakerUntil.get(tabId) ?? 0) > Date.now(),
          cdpTimeoutMs: this.channelTimeoutMs,
          visibleTabTimeoutMs: this.channelTimeoutMs,
          quality: 92,
          signal: this.abortController.signal,
          onCdpTimeout: (timedOutTabId) => {
            this.cdpBreakerUntil.set(
              timedOutTabId,
              Date.now() + InteractionCapture.CDP_BREAKER_COOLDOWN_MS
            );
          },
        });
        this.lastCapturedFrame = {
          tabId,
          dataUrl,
          capturedAt: Date.now(),
        };
        return dataUrl;
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (this.aborted || errMsg === "CAPTURE_ABORTED") {
          throw err;
        }
        // 高频点击配额/超时/通道缺失保护：复用最近 3000ms 内同一 Tab 的底图并继续完成红圈标注
        const isQuota =
          errMsg.includes("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND") ||
          errMsg.includes("QUOTA_EXCEEDED") ||
          errMsg.includes("quota") ||
          errMsg.includes("rate limit") ||
          errMsg.includes("invocation rate");
        const hasRecentFrame =
          this.lastCapturedFrame &&
          this.lastCapturedFrame.tabId === tabId &&
          Date.now() - this.lastCapturedFrame.capturedAt < 3000;
        if (
          hasRecentFrame &&
          (isQuota ||
            errMsg.includes("TIMEOUT") ||
            errMsg === "NO_SCREENSHOT_CHANNEL_AVAILABLE")
        ) {
          return this.lastCapturedFrame!.dataUrl;
        }
        throw err;
      }
    });

    this.captureQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  private async captureRawFrame(
    session: RecordingSession,
    sender: chrome.runtime.MessageSender
  ): Promise<{ rawDataUrl: string; capDuration: number }> {
    await assertTargetTabIsActive({
      session,
      targetTabId: sender.tab?.id,
      errorMessage: t("targetTabNotActiveForScreenshot"),
    });
    const capStartTime = performance.now();
    const realTabId = sender.tab?.id ?? session.target.tabId;
    const realWindowId = sender.tab?.windowId ?? session.target.windowId;
    const rawDataUrl = await this.executeCaptureScreenshot(
      session,
      realTabId,
      realWindowId
    );
    return {
      rawDataUrl,
      capDuration: performance.now() - capStartTime,
    };
  }

  private async annotateRawFrame(
    session: RecordingSession,
    rawDataUrl: string,
    payload: ClickAnnotationPayload
  ): Promise<ArrayBuffer | undefined> {
    const annotateTask: Promise<ArrayBuffer | undefined> =
      canAnnotateInCurrentContext()
        ? annotateClickImage(dataUrlToBlob(rawDataUrl), payload).then((blob) =>
            blob.arrayBuffer()
          )
        : (
            Promise.resolve().then(() =>
              chrome.runtime.sendMessage(
                message(
                  "offscreen/annotate-image",
                  { dataUrl: rawDataUrl, ...payload },
                  session.id,
                  "offscreen"
                )
              )
            ) as Promise<{ ok?: boolean; dataUrl?: string; error?: string }>
          ).then((annotated) =>
            annotated?.ok && typeof annotated.dataUrl === "string"
              ? dataUrlToBytes(annotated.dataUrl, {
                  defaultMimeType: "image/jpeg",
                }).buffer
              : undefined
          );
    return withTimeout(
      annotateTask,
      1500,
      "ANNOTATION_TIMEOUT",
      this.abortController.signal
    );
  }

  private async saveCircleScreenshotAssetIfActive(
    session: RecordingSession,
    interaction: InteractionRecord,
    asset: Parameters<
      InteractionRepository["saveEvidenceAssetWithinBudget"]
    >[0],
    rawDataUrl: string,
    viewport: { width: number; height: number }
  ) {
    return this.enqueue(`${session.id}:${interaction.id}`, async () => {
      const current = await this.repository.getInteraction(interaction.id);
      if (
        !current ||
        current.sessionId !== session.id ||
        current.status === "cancelled"
      ) {
        return undefined;
      }

      let nextAsset = asset;
      const originalBounds = interaction.metadata?.circleGesture?.bounds;
      const currentBounds = current.metadata?.circleGesture?.bounds;
      const boundsChanged =
        currentBounds &&
        (!originalBounds ||
          currentBounds.left !== originalBounds.left ||
          currentBounds.top !== originalBounds.top ||
          currentBounds.width !== originalBounds.width ||
          currentBounds.height !== originalBounds.height);
      if (boundsChanged && currentBounds) {
        try {
          const bytes = await this.annotateRawFrame(session, rawDataUrl, {
            clientX: current.coordinates.clientX,
            clientY: current.coordinates.clientY,
            viewportWidth: viewport.width,
            viewportHeight: viewport.height,
            highlightBox: currentBounds,
          });
          if (bytes) {
            nextAsset = { ...asset, mimeType: "image/jpeg", bytes };
          }
        } catch {
          // 重绘失败时仍保留本次已得到的截图，避免整次捕获降级为无图。
        }
      }
      return this.repository.saveEvidenceAssetWithinBudget(nextAsset);
    });
  }

  private async captureScreenshot(
    session: RecordingSession,
    interaction: InteractionRecord,
    sender: chrome.runtime.MessageSender,
    preCapturedFrame?: Promise<{ rawDataUrl: string; capDuration: number }>
  ): Promise<void> {
    if (this.aborted) {
      await this.persist(session.id, interaction.id, {
        type: "screenshot-unavailable",
        issue: t("screenshotUnavailable"),
      });
      return;
    }
    const endStepTimer = DevProfiler.time(`交互截图生成 #${interaction.id}`);
    try {
      const realTabId = sender.tab?.id ?? session.target.tabId;
      const { rawDataUrl, capDuration } = await (preCapturedFrame ??
        this.captureRawFrame(session, sender));
      if (this.aborted) {
        throw new Error("CAPTURE_ABORTED");
      }
      const markStartTime = performance.now();
      if (this.aborted) {
        throw new Error("CAPTURE_ABORTED");
      }

      let source: "primary" | "fallback" = "primary";

      const vp =
        interaction.coordinates?.viewport?.width > 0 &&
        interaction.coordinates?.viewport?.height > 0
          ? interaction.coordinates.viewport
          : this.resolveTopViewport(
              session,
              interaction,
              interaction.page.frameId
            );

      if (interaction.kind === "circle_highlight") {
        const cacheKey = `${session.id}:${interaction.id}`;
        await this.enqueue(cacheKey, async () => {
          const current = await this.repository.getInteraction(interaction.id);
          if (
            current?.sessionId === session.id &&
            current.status !== "cancelled"
          ) {
            this.rememberCircleRawFrame(cacheKey, {
              rawDataUrl,
              viewport: { width: vp.width, height: vp.height },
              capturedAt: Date.now(),
            });
          }
        }).catch(() => undefined);
      }

      let annotatedBytes: ArrayBuffer | undefined;
      try {
        const annotatePayload: ClickAnnotationPayload = {
          clientX: interaction.coordinates.clientX,
          clientY: interaction.coordinates.clientY,
          viewportWidth: vp.width,
          viewportHeight: vp.height,
          ...(interaction.kind === "circle_highlight" &&
          interaction.metadata?.circleGesture?.bounds
            ? { highlightBox: interaction.metadata.circleGesture.bounds }
            : {}),
        };
        // 优先在 Service Worker 内本地标注：免去 Offscreen IPC 往返、两次 base64 编解码，
        // 以及隐藏文档 convertToBlob 空闲任务调度带来的约 1s 固定延迟；不具备能力时回退 Offscreen
        annotatedBytes = await this.annotateRawFrame(
          session,
          rawDataUrl,
          annotatePayload
        );

        if (!annotatedBytes) {
          source = "fallback";
        }
      } catch (annotateErr: any) {
        if (this.aborted || annotateErr?.message === "CAPTURE_ABORTED") {
          throw annotateErr;
        }
        source = "fallback";
      }

      if (this.aborted) {
        throw new Error("CAPTURE_ABORTED");
      }
      const markDuration = performance.now() - markStartTime;
      const assetId = `asset-interaction-${interaction.id}`;
      const rawDecoded = annotatedBytes
        ? undefined
        : dataUrlToBytes(rawDataUrl, { defaultMimeType: "image/jpeg" });
      const bytes = annotatedBytes ?? rawDecoded!.buffer;
      const assetMimeType = annotatedBytes
        ? "image/jpeg"
        : toEvidenceImageMimeType(rawDecoded?.mimeType, "image/jpeg");
      endStepTimer({
        视口截屏: `${capDuration.toFixed(1)} ms`,
        Offscreen标注与压缩: `${markDuration.toFixed(1)} ms`,
        单图大小: `${(bytes.byteLength / 1024).toFixed(1)} KB`,
        来源: source,
      });
      recordMicroOp(session.id, {
        category: "interaction-screenshot",
        name: `capture:${source}`,
        durationMs: capDuration + markDuration,
        status: source === "primary" ? "ok" : "degraded",
        detail: {
          interactionId: interaction.id,
          kind: interaction.kind,
          captureMs: Math.round(capDuration * 10) / 10,
          annotateMs: Math.round(markDuration * 10) / 10,
          bytes: bytes.byteLength,
          tabId: realTabId,
        },
      });
      const asset: Parameters<
        InteractionRepository["saveEvidenceAssetWithinBudget"]
      >[0] = {
        id: assetId,
        sessionId: session.id,
        interactionId: interaction.id,
        kind: "interaction-screenshot",
        mimeType: assetMimeType,
        bytes,
        width: vp.width,
        height: vp.height,
        createdAtEpochMs: Date.now(),
      };
      const assetResult =
        interaction.kind === "circle_highlight"
          ? await this.saveCircleScreenshotAssetIfActive(
              session,
              interaction,
              asset,
              rawDataUrl,
              vp
            )
          : await this.repository.saveEvidenceAssetWithinBudget(asset);
      if (!assetResult) return;
      if (!assetResult.stored) {
        await this.persist(session.id, interaction.id, {
          type: "screenshot-unavailable",
          issue: t("screenshotStorageLimitReached"),
        });
        await this.writeSessionEvent(session.id, {
          type: "capture-issue",
          issue: issue(
            "SESSION_STORAGE_LIMIT_REACHED",
            t("screenshotStorageLimitReached"),
            "storage"
          ),
        });
        return;
      }
      const result = await this.persist(session.id, interaction.id, {
        type: "screenshot-captured",
        source,
        assetId,
      });
      if (result.budgetRejected) {
        await this.writeSessionEvent(session.id, {
          type: "capture-issue",
          issue: issue(
            "SESSION_STORAGE_LIMIT_REACHED",
            t("screenshotStorageLimitReached"),
            "storage"
          ),
        });
      } else if (
        result.previous?.status !== "cancelled" &&
        result.previous?.screenshot.status !== "captured"
      ) {
        await this.writeSessionEvent(session.id, {
          type: "quality-delta",
          delta:
            source === "primary"
              ? { primaryScreenshotCount: 1 }
              : { fallbackScreenshotCount: 1 },
        });
      }
    } catch (error) {
      const raw = String(error);
      const safeError = sanitizeText(raw, session.options.privacyMode);
      // iframe 截图暂不支持：将开发者错误映射为面向用户的纯文案，避免展示内部前缀
      const isFrameGeometry = raw.includes("FRAME_GEOMETRY_UNAVAILABLE");
      const isAborted = raw.includes("CAPTURE_ABORTED");
      const isTimeout =
        raw.includes("CDP_CAPTURE_TIMEOUT") ||
        raw.includes("CAPTURE_VISIBLE_TAB_TIMEOUT");
      const userMessage = isFrameGeometry
        ? t("iframeCaptureUnsupported")
        : isAborted
          ? t("screenshotUnavailable")
          : safeError;
      const issueCode = isFrameGeometry
        ? "IFRAME_CAPTURE_UNSUPPORTED"
        : isAborted
          ? "SCREENSHOT_ABORTED"
          : isTimeout
            ? "SCREENSHOT_TIMEOUT"
            : safeError.includes("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND")
              ? "SCREENSHOT_QUOTA_EXCEEDED"
              : safeError.includes("TARGET_TAB_NOT_ACTIVE")
                ? "VISIBLE_TAB_NOT_ACTIVE"
                : "SCREENSHOT_CAPTURE_FAILED";
      const result = await this.persist(session.id, interaction.id, {
        type: "screenshot-unavailable",
        issue: userMessage,
      });
      if (!isAborted) {
        recordMicroOp(session.id, {
          category: "interaction-screenshot",
          name: `failed:${issueCode}`,
          durationMs: 0,
          status: "error",
          detail: {
            interactionId: interaction.id,
            kind: interaction.kind,
            issueCode,
            error: raw,
          },
        });
      }
      if (
        !result.budgetRejected &&
        result.previous?.status !== "cancelled" &&
        result.previous?.screenshot.status !== "unavailable"
      ) {
        await this.writeSessionEvent(session.id, {
          type: "quality-delta",
          delta: { unavailableScreenshotCount: 1 },
        });
        // 用户主动停止会话导致的截图熔断，不应记为质量问题
        if (!this.isStopping(session.id)) {
          await this.writeSessionEvent(session.id, {
            type: "capture-issue",
            issue: issue(issueCode, userMessage, "screenshot"),
          });
        }
      }
    }
  }

  private rememberCircleRawFrame(key: string, frame: CircleRawFrame): void {
    this.pruneCircleRawFrames(frame.capturedAt);
    // 重新插入可把最新帧移到 Map 尾部，保证容量淘汰时先删最旧项。
    this.circleRawFrames.delete(key);
    this.circleRawFrames.set(key, frame);
    while (
      this.circleRawFrames.size > InteractionCapture.MAX_CIRCLE_RAW_FRAMES
    ) {
      const oldestKey = this.circleRawFrames.keys().next().value;
      if (oldestKey === undefined) break;
      this.circleRawFrames.delete(oldestKey);
    }
  }

  private pruneCircleRawFrames(now = Date.now()): void {
    for (const [key, frame] of this.circleRawFrames) {
      if (now - frame.capturedAt > InteractionCapture.CIRCLE_RAW_FRAME_TTL_MS) {
        this.circleRawFrames.delete(key);
      }
    }
  }

  private async updateCircleBoundsImpl(
    payload: UpdateCircleBoundsPayload,
    nonce: string | undefined,
    sender: chrome.runtime.MessageSender
  ): Promise<void> {
    const session = await this.repository.getActiveSession();
    if (!session || !this.isAccepted(session, sender, nonce ?? session.nonce))
      return;

    const key = `${session.id}:${payload.interactionId}`;
    await this.enqueue(key, async () => {
      const previous = await this.repository.getInteraction(
        payload.interactionId
      );
      if (
        !previous ||
        previous.sessionId !== session.id ||
        previous.status === "cancelled" ||
        previous.kind !== "circle_highlight"
      ) {
        return;
      }

      const updated = applyInteractionEvent(previous, {
        type: "circle-bounds-updated",
        bounds: payload.bounds,
        ellipse: payload.ellipse,
        coordinates: payload.coordinates,
        element: payload.element,
      });
      if (!updated || updated === previous) return;
      const next = sanitizeInteractionRecord(
        updated,
        session.options.privacyMode
      );
      const stored = await this.repository.saveInteractionWithinBudget(next);
      if (!stored.stored) return;

      const rawFrame = this.circleRawFrames.get(key);
      if (
        !session.options.captureScreenshots ||
        !rawFrame ||
        Date.now() - rawFrame.capturedAt >
          InteractionCapture.CIRCLE_RAW_FRAME_TTL_MS
      ) {
        return;
      }

      try {
        const bytes = await this.annotateRawFrame(
          session,
          rawFrame.rawDataUrl,
          {
            clientX: next.coordinates.clientX,
            clientY: next.coordinates.clientY,
            viewportWidth: rawFrame.viewport.width,
            viewportHeight: rawFrame.viewport.height,
            highlightBox: payload.bounds,
          }
        );
        if (!bytes) return;
        await this.repository.saveEvidenceAssetWithinBudget({
          id: `asset-interaction-${payload.interactionId}`,
          sessionId: session.id,
          interactionId: payload.interactionId,
          kind: "interaction-screenshot",
          mimeType: "image/jpeg",
          bytes,
          width: rawFrame.viewport.width,
          height: rawFrame.viewport.height,
          createdAtEpochMs: Date.now(),
        });
      } catch {
        // 边界元数据已成功落库，截图重绘失败不应把有效更新回退为失败。
      }
    });
  }

  private async supersedeImpl(
    sessionId: string,
    interactionId: string
  ): Promise<void> {
    const key = `${sessionId}:${interactionId}`;
    this.circleRawFrames.delete(key);
    const result = await this.enqueue(key, async () => {
      // 排队中的截图可能刚写入缓存，进入临界区后再删一次，避免缓存复活。
      this.circleRawFrames.delete(key);
      const previous = await this.repository.getInteraction(interactionId);
      if (
        !previous ||
        previous.sessionId !== sessionId ||
        previous.status === "cancelled"
      ) {
        return { persisted: false as const };
      }

      let next = applyInteractionEvent(previous, { type: "superseded" });
      if (!next || next === previous) return { persisted: false as const };
      if (next.screenshot?.status === "pending") {
        next = {
          ...next,
          screenshot: {
            status: "unavailable",
            issue: t("screenshotUnavailable"),
          },
        };
      }

      const stored = await this.repository.saveInteractionWithinBudget(next);
      if (!stored.stored) {
        if (!this.repository.saveInteraction) {
          return { persisted: false as const };
        }
        await this.repository.saveInteraction(next);
      }
      return { persisted: true as const, previous };
    });
    if (!result.persisted) return;

    const previous = result.previous;
    const delta: Extract<RecordingSessionEvent, { type: "quality-delta" }> = {
      type: "quality-delta",
      delta: {
        interactionCount: -1,
        ...(previous.status === "confirmed"
          ? { confirmedInteractionCount: -1 }
          : {}),
      },
    };
    if (previous.screenshot.status === "captured") {
      if (previous.screenshot.source === "primary") {
        delta.delta.primaryScreenshotCount = -1;
      } else {
        delta.delta.fallbackScreenshotCount = -1;
      }
    } else if (previous.screenshot.status === "unavailable") {
      delta.delta.unavailableScreenshotCount = -1;
    }
    await this.writeSessionEvent(sessionId, delta);
  }

  private async cancelInteraction(
    interactionId: string,
    interaction: InteractionRecord | undefined,
    nonce: string | undefined,
    sender: chrome.runtime.MessageSender
  ): Promise<void> {
    const session = await this.repository.getActiveSession();
    if (!this.isAccepted(session, sender, nonce)) return;
    const cancelled = interaction
      ? sanitizeInteractionRecord(
          { ...interaction, sessionId: session.id, status: "cancelled" },
          session.options.privacyMode
        )
      : undefined;

    let interactionSet = this.sessionInteractions.get(session.id);
    if (!interactionSet) {
      interactionSet = new Set<string>();
      this.sessionInteractions.set(session.id, interactionSet);
    }
    interactionSet.add(interactionId);

    const { previous, next } = await this.enqueue(
      `${session.id}:${interactionId}`,
      async () => {
        const previous = await this.repository.getInteraction(interactionId);
        let next = applyInteractionEvent(previous, {
          type: "cancelled",
          interaction: cancelled,
        });
        if (next && next.screenshot?.status === "pending") {
          next = {
            ...next,
            screenshot: {
              status: "unavailable",
              issue: t("screenshotUnavailable"),
            },
          };
        }
        if (next && next !== previous) {
          const stored =
            await this.repository.saveInteractionWithinBudget(next);
          if (!stored.stored) {
            if (this.repository.saveInteraction) {
              await this.repository.saveInteraction(next);
              return { previous, next };
            }
            return { previous, next: previous, budgetRejected: true };
          }
        }
        return { previous, next };
      }
    );
    if (
      !previous ||
      next?.status !== "cancelled" ||
      previous.status === "cancelled"
    )
      return;
    const delta: Extract<RecordingSessionEvent, { type: "quality-delta" }> = {
      type: "quality-delta",
      delta: { interactionCount: -1 },
    };
    if (previous.screenshot.status === "captured") {
      if (previous.screenshot.source === "primary")
        delta.delta.primaryScreenshotCount = -1;
      else delta.delta.fallbackScreenshotCount = -1;
    } else if (previous.screenshot.status === "unavailable") {
      delta.delta.unavailableScreenshotCount = -1;
    }
    await this.writeSessionEvent(session.id, delta);
  }
}
