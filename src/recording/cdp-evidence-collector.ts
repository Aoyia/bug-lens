import {
  networkDurationMs,
  networkRequestTime,
} from "../domain/evidence-clock.ts";
import {
  deriveCacheEvidence,
  sliceInitiator,
  type CdpInitiator,
} from "../domain/initiator-slicer.ts";
import {
  sanitizeConsoleEntry,
  sanitizeHeaders,
  sanitizeResponseBody,
  sanitizeText,
  sanitizeUrl,
  type PrivacyMode,
} from "../domain/privacy-policy.ts";
import { isTrackedTab } from "../domain/session-admission.ts";
import type { RecordingSessionEvent } from "../domain/recording-session.ts";
import type { EvidenceRepository } from "../storage/db.ts";
import { flushStorageBatchQueue } from "../storage/storage-budget.ts";
import { RECORDING_STATUSES } from "../shared/protocol.ts";
import type {
  CaptureIssue,
  NetworkEntry,
  RecordingOptions,
  RecordingSession,
} from "../shared/protocol.ts";
import { t } from "../shared/i18n.ts";
import type { CdpFinalizeStats } from "../export/export-trace.ts";

type SessionEventWriter = (
  sessionId: string,
  event: RecordingSessionEvent
) => Promise<RecordingSession>;

type PendingNetworkRecord = {
  entryId: string;
  requestId: string;
  reqKey: string;
  tabId: number;
  childSessionId?: string;
  session: RecordingSession;
  entry: NetworkEntry;
  qualityDeltaRecorded?: boolean;
};

async function settleWithBudget<T>(
  promises: Iterable<Promise<T>>,
  deadlineEpochMs: number
): Promise<{ settled?: PromiseSettledResult<T>[]; timedOut: boolean }> {
  const list = Array.from(promises);
  if (list.length === 0) return { settled: [], timedOut: false };
  const remainingMs = Math.max(1, deadlineEpochMs - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<"__TIMEOUT__">((resolve) => {
      timer = setTimeout(() => resolve("__TIMEOUT__"), remainingMs);
    });
    const outcome = await Promise.race([
      Promise.allSettled(list),
      timeoutPromise,
    ]);
    if (outcome === "__TIMEOUT__") return { timedOut: true };
    return { settled: outcome, timedOut: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  messageText: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(messageText)), timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();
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

const TEXTUAL_MIME_PATTERNS = [
  /^application\/json/i,
  /^application\/.*xml/i,
  /^application\/javascript/i,
  /^application\/x-javascript/i,
  /^text\//i,
  /^application\/x-www-form-urlencoded/i,
];

const STATIC_RESOURCE_TYPES = new Set([
  "script",
  "stylesheet",
  "image",
  "media",
  "font",
  "other",
  "manifest",
]);

export function isStaticResource(
  resourceType?: string,
  mimeType?: string
): boolean {
  const resType = (resourceType || "").toLowerCase();
  const mime = (mimeType || "").toLowerCase();
  return (
    STATIC_RESOURCE_TYPES.has(resType) ||
    mime.includes("javascript") ||
    mime.includes("css") ||
    mime.startsWith("image/") ||
    mime.startsWith("font/") ||
    mime.startsWith("audio/") ||
    mime.startsWith("video/")
  );
}

export function shouldCaptureResponseBody(
  mimeType?: string,
  url?: string
): boolean {
  if (!mimeType) {
    if (url) {
      const lowerUrl = url.toLowerCase();
      if (
        /\.(png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|mp4|webm|mp3|zip|pdf|gz)$/i.test(
          lowerUrl
        )
      ) {
        return false;
      }
    }
    return true;
  }
  return TEXTUAL_MIME_PATTERNS.some((pattern) => pattern.test(mimeType));
}

function shouldSkipResponseBody(
  entry: NetworkEntry,
  options: RecordingOptions
): boolean {
  if (!options.captureNetworkBodies) return true;
  if (entry.method === "HEAD" || entry.status === 204 || entry.status === 304) {
    return true;
  }
  if (!shouldCaptureResponseBody(entry.response?.mimeType, entry.url)) {
    return true;
  }
  if (
    isStaticResource(entry.type, entry.response?.mimeType) &&
    !options.captureStaticBodies
  ) {
    return true;
  }
  return false;
}

function captureIssue(
  code: string,
  message: string,
  source: CaptureIssue["source"] = "debugger"
): CaptureIssue {
  return { code, message, source, recoverable: true, occurredAt: Date.now() };
}

export function getNetworkEnableParams(options?: RecordingOptions): {
  maxTotalBufferSize: number;
  maxResourceBufferSize: number;
  maxPostDataSize: number;
} {
  const isFullCapture = Boolean(options?.captureFullResponseBody);
  return {
    maxTotalBufferSize: isFullCapture ? 200 * 1024 * 1024 : 50 * 1024 * 1024,
    maxResourceBufferSize: isFullCapture ? 100 * 1024 * 1024 : 10 * 1024 * 1024,
    maxPostDataSize: 1024 * 1024,
  };
}

function sanitizeRequestBody(postData: string, mode: PrivacyMode): string {
  if (mode === "raw") return postData;
  if (/^[\s]*[\[{]/.test(postData)) {
    const sanitized = sanitizeResponseBody({
      body: postData,
      base64Encoded: false,
      mode,
    });
    if (sanitized.body) return sanitized.body;
  }
  return sanitizeText(postData, mode);
}

export interface AttachedTargetInfo {
  targetId: string;
  type: string;
  title?: string;
  url: string;
  attached?: boolean;
  canAccessOpener?: boolean;
  openerId?: string;
  browserContextId?: string;
  parentFrameId?: string;
}

export class CdpEvidenceCollector {
  private static readonly MAX_CONCURRENT_BODY_FETCHES = 4;
  private static readonly MAX_PENDING_NETWORK_ENTRIES = 2_000;

  private readonly attachedTabs = new Set<number>();
  private readonly pendingBodyCaptures = new Set<Promise<void>>();
  private readonly eventQueues = new Map<string, Promise<void>>();
  private readonly pendingHandlers = new Set<Promise<void>>();
  private readonly memoryCacheRequests = new Set<string>();
  private readonly childSessions = new Map<string, AttachedTargetInfo>();
  private readonly childSessionTabIds = new Map<string, number>();
  private readonly executionContexts = new Map<
    string,
    { frameId?: string; origin?: string }
  >();
  private readonly requestSessionMap = new Map<string, string>();
  private readonly requestTabMap = new Map<string, number>();
  private readonly pendingNetworkEntries = new Map<
    string,
    PendingNetworkRecord
  >();

  private cachedActiveSession: RecordingSession | undefined;
  private inFlightActiveSessionRead:
    Promise<RecordingSession | undefined> | undefined;
  private bodyFetchInFlight = 0;
  private readonly bodyFetchWaiters: Array<() => void> = [];

  private readonly repository: EvidenceRepository;
  private readonly writeSessionEvent: SessionEventWriter;
  private readonly isStopping: (sessionId: string) => boolean;

  constructor(
    repository: EvidenceRepository,
    writeSessionEvent: SessionEventWriter,
    isStopping: (sessionId: string) => boolean
  ) {
    this.repository = repository;
    this.writeSessionEvent = writeSessionEvent;
    this.isStopping = isStopping;
  }

  private readonly pendingConsoleDeltas = new Map<string, number>();
  private readonly pendingNetworkDeltas = new Map<string, number>();
  private readonly consoleDeltaTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly activeQualityFlush = new Map<string, Promise<void>>();
  private readonly pendingQualityFlushes = new Set<Promise<void>>();

  private readonly reattachTimers = new Map<
    number,
    ReturnType<typeof setTimeout>
  >();
  private readonly reportedStorageLimits = new Set<string>();

  /** 同步更新内存态活跃会话缓存，消除高频 CDP 事件重复读 IDB。 */
  setActiveSession(session: RecordingSession | undefined): void {
    if (
      session &&
      RECORDING_STATUSES.includes(session.status) &&
      !this.isStopping(session.id)
    ) {
      this.cachedActiveSession = session;
    } else {
      this.cachedActiveSession = undefined;
    }
  }

  /** 主动使内存态活跃会话缓存失效，下次事件将回退查 DB。 */
  invalidateActiveSession(): void {
    this.cachedActiveSession = undefined;
  }

  private async resolveActiveSession(): Promise<RecordingSession | undefined> {
    const cached = this.cachedActiveSession;
    if (cached) {
      if (
        RECORDING_STATUSES.includes(cached.status) &&
        !this.isStopping(cached.id)
      ) {
        return cached;
      }
      this.cachedActiveSession = undefined;
    }
    if (!this.inFlightActiveSessionRead) {
      this.inFlightActiveSessionRead = this.repository
        .getActiveSession()
        .then((session) => {
          const resolved = session ?? undefined;
          if (
            resolved &&
            RECORDING_STATUSES.includes(resolved.status) &&
            !this.isStopping(resolved.id)
          ) {
            this.cachedActiveSession = resolved;
          }
          return resolved;
        })
        .finally(() => {
          this.inFlightActiveSessionRead = undefined;
        });
    }
    return this.inFlightActiveSessionRead;
  }

  private async withBodyFetchSlot<T>(work: () => Promise<T>): Promise<T> {
    if (
      this.bodyFetchInFlight < CdpEvidenceCollector.MAX_CONCURRENT_BODY_FETCHES
    ) {
      this.bodyFetchInFlight += 1;
    } else {
      await new Promise<void>((resolve) => {
        this.bodyFetchWaiters.push(resolve);
      });
    }
    try {
      return await work();
    } finally {
      const next = this.bodyFetchWaiters.shift();
      if (next) {
        next();
      } else {
        this.bodyFetchInFlight = Math.max(0, this.bodyFetchInFlight - 1);
      }
    }
  }

  private syncSessionFromWriteResult(
    sessionId: string,
    updated: RecordingSession | undefined
  ): void {
    if (
      updated &&
      updated.id === sessionId &&
      updated.options &&
      updated.target &&
      this.cachedActiveSession?.id === sessionId
    ) {
      this.setActiveSession(updated);
    }
  }

  private cleanupRequestTracking(entryId: string, reqKey?: string): void {
    this.requestTabMap.delete(entryId);
    this.requestSessionMap.delete(entryId);
    if (reqKey) {
      this.memoryCacheRequests.delete(reqKey);
    }
  }

  private async flushPendingNetworkEntry(
    entryId: string,
    finalized: boolean,
    fallbackRecord?: PendingNetworkRecord
  ): Promise<void> {
    const record = this.pendingNetworkEntries.get(entryId) ?? fallbackRecord;
    if (!record) return;
    this.pendingNetworkEntries.delete(entryId);

    const keepTrackingForFinalize =
      !finalized && record.entry.response?.bodyStatus === "pending";
    if (!keepTrackingForFinalize) {
      this.cleanupRequestTracking(entryId, record.reqKey);
    }

    const stored = await this.repository.saveNetworkWithinBudget(record.entry);
    if (stored.stored) {
      if (!record.qualityDeltaRecorded) {
        record.qualityDeltaRecorded = true;
        this.recordNetworkQualityDelta(record.session.id, 1);
      }
    } else if (!this.reportedStorageLimits.has(record.session.id)) {
      this.reportedStorageLimits.add(record.session.id);
      const updated = await this.writeSessionEvent(record.session.id, {
        type: "capture-issue",
        issue: captureIssue(
          "SESSION_STORAGE_LIMIT_REACHED",
          record.entry.response?.body
            ? t("networkBodyStorageLimitReached")
            : t("networkStorageLimitReached"),
          "storage"
        ),
      });
      this.syncSessionFromWriteResult(record.session.id, updated);
    }
  }

  private scheduleOrFlushQualityDelta(sessionId: string): void {
    // If an active flush loop is already running for this session, it will automatically drain new deltas in its next iteration
    if (this.activeQualityFlush.has(sessionId)) {
      return;
    }

    const totalPending =
      (this.pendingConsoleDeltas.get(sessionId) ?? 0) +
      (this.pendingNetworkDeltas.get(sessionId) ?? 0);

    if (totalPending >= 100) {
      void this.flushConsoleQualityDelta(sessionId);
      return;
    }

    if (!this.consoleDeltaTimers.has(sessionId)) {
      const timer = setTimeout(() => {
        this.consoleDeltaTimers.delete(sessionId);
        void this.flushConsoleQualityDelta(sessionId);
      }, 100);
      (timer as { unref?: () => void }).unref?.();
      this.consoleDeltaTimers.set(sessionId, timer);
    }
  }

  private recordConsoleQualityDelta(sessionId: string, count = 1): void {
    const current = (this.pendingConsoleDeltas.get(sessionId) ?? 0) + count;
    this.pendingConsoleDeltas.set(sessionId, current);
    this.scheduleOrFlushQualityDelta(sessionId);
  }

  private recordNetworkQualityDelta(sessionId: string, count = 1): void {
    const current = (this.pendingNetworkDeltas.get(sessionId) ?? 0) + count;
    this.pendingNetworkDeltas.set(sessionId, current);
    this.scheduleOrFlushQualityDelta(sessionId);
  }

  async flushConsoleQualityDelta(sessionId?: string): Promise<void> {
    if (!sessionId) {
      const sessionIds = Array.from(
        new Set([
          ...this.pendingConsoleDeltas.keys(),
          ...this.pendingNetworkDeltas.keys(),
          ...this.activeQualityFlush.keys(),
          ...this.consoleDeltaTimers.keys(),
        ])
      );
      await Promise.all(
        sessionIds.map((id) => this.flushConsoleQualityDelta(id))
      );
      return;
    }

    while (true) {
      const timer = this.consoleDeltaTimers.get(sessionId);
      if (timer) {
        clearTimeout(timer);
        this.consoleDeltaTimers.delete(sessionId);
      }

      // 1. Wait for any currently active flush on this session to finish
      if (this.activeQualityFlush.has(sessionId)) {
        await this.activeQualityFlush.get(sessionId);
        const postTimer = this.consoleDeltaTimers.get(sessionId);
        if (postTimer) {
          clearTimeout(postTimer);
          this.consoleDeltaTimers.delete(sessionId);
        }
        continue;
      }

      const consoleDelta = this.pendingConsoleDeltas.get(sessionId) ?? 0;
      const networkDelta = this.pendingNetworkDeltas.get(sessionId) ?? 0;
      if (consoleDelta <= 0 && networkDelta <= 0) {
        this.pendingConsoleDeltas.delete(sessionId);
        this.pendingNetworkDeltas.delete(sessionId);
        break;
      }

      this.pendingConsoleDeltas.delete(sessionId);
      this.pendingNetworkDeltas.delete(sessionId);

      const deltaPayload: {
        consoleEntryCount?: number;
        networkEntryCount?: number;
      } = {};
      if (consoleDelta > 0) deltaPayload.consoleEntryCount = consoleDelta;
      if (networkDelta > 0) deltaPayload.networkEntryCount = networkDelta;

      const task = (async () => {
        try {
          const updated = await this.writeSessionEvent(sessionId, {
            type: "quality-delta",
            delta: deltaPayload,
          });
          this.syncSessionFromWriteResult(sessionId, updated);
        } catch {
          // Ignored: session may be stopping or completed
        }
      })();

      this.activeQualityFlush.set(sessionId, task);
      this.pendingQualityFlushes.add(task);

      try {
        await task;
      } finally {
        if (this.activeQualityFlush.get(sessionId) === task) {
          this.activeQualityFlush.delete(sessionId);
        }
        this.pendingQualityFlushes.delete(task);
      }
    }
  }

  async flush(): Promise<void> {
    await this.flushConsoleQualityDelta();
  }

  markAttached(tabId: number): void {
    this.cancelReattach(tabId);
    this.attachedTabs.add(tabId);
  }

  async verifyOwnership(tabId: number): Promise<boolean> {
    try {
      await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
        expression: "1",
      });
      this.cancelReattach(tabId);
      this.attachedTabs.add(tabId);
      return true;
    } catch {
      this.attachedTabs.delete(tabId);
      return false;
    }
  }

  async attach(
    tabId: number,
    session: RecordingSession
  ): Promise<CaptureIssue | undefined> {
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
      this.cancelReattach(tabId);
      this.attachedTabs.add(tabId);
      this.setActiveSession(session);
      if (session.options.captureConsole) {
        await withTimeout(
          chrome.debugger.sendCommand({ tabId }, "Runtime.enable"),
          5_000,
          "CDP_RUNTIME_ENABLE_TIMEOUT"
        ).catch(() => undefined);
        await withTimeout(
          chrome.debugger.sendCommand({ tabId }, "Log.enable"),
          5_000,
          "CDP_LOG_ENABLE_TIMEOUT"
        ).catch(() => undefined);
      }
      if (session.options.captureNetwork) {
        await withTimeout(
          chrome.debugger.sendCommand(
            { tabId },
            "Network.enable",
            getNetworkEnableParams(session.options)
          ),
          5_000,
          "CDP_NETWORK_ENABLE_TIMEOUT"
        ).catch(() => undefined);
      }
      await withTimeout(
        chrome.debugger.sendCommand({ tabId }, "Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
        }),
        5_000,
        "CDP_AUTO_ATTACH_TIMEOUT"
      ).catch(() => undefined);
      return undefined;
    } catch (error) {
      return captureIssue(
        "DEBUGGER_ATTACH_FAILED",
        sanitizeText(String(error), session.options.privacyMode)
      );
    }
  }

  getAttachedTabIds(): number[] {
    return Array.from(this.attachedTabs);
  }

  async detach(tabId: number): Promise<void> {
    this.cancelReattach(tabId);
    this.attachedTabs.delete(tabId);
    await this.flushConsoleQualityDelta();
    for (const [sessionId, tid] of this.childSessionTabIds.entries()) {
      if (tid === tabId) {
        this.childSessionTabIds.delete(sessionId);
        this.childSessions.delete(sessionId);
      }
    }
    if (this.attachedTabs.size === 0) {
      for (const timer of this.consoleDeltaTimers.values()) {
        clearTimeout(timer);
      }
      this.consoleDeltaTimers.clear();
      this.executionContexts.clear();
      this.pendingNetworkEntries.clear();
      this.memoryCacheRequests.clear();
      this.requestSessionMap.clear();
      this.requestTabMap.clear();
      this.reportedStorageLimits.clear();
      this.invalidateActiveSession();
    }
    await flushStorageBatchQueue();
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }

  handleEvent(
    source: chrome.debugger.DebuggerSession,
    method: string,
    params?: object
  ): void {
    const tabId =
      source.tabId ??
      (source.sessionId
        ? this.childSessionTabIds.get(source.sessionId)
        : undefined);
    if (typeof tabId !== "number") return;
    const task = this.processEvent(source, tabId, method, params);
    this.pendingHandlers.add(task);
    void task.then(
      () => this.pendingHandlers.delete(task),
      () => this.pendingHandlers.delete(task)
    );
  }

  async handleDetach(
    source: chrome.debugger.Debuggee,
    reason: string,
    onReattachSuccess?: () => void
  ): Promise<void> {
    if (typeof source.tabId !== "number") return;
    const tabId = source.tabId;
    this.attachedTabs.delete(tabId);
    this.cancelReattach(tabId);
    for (const [sessionId, tid] of this.childSessionTabIds.entries()) {
      if (tid === tabId) {
        this.childSessionTabIds.delete(sessionId);
        this.childSessions.delete(sessionId);
      }
    }
    if (reason === "target_closed") return;

    const session = await this.repository.getActiveSession();
    if (
      !session ||
      session.status === "STOPPING" ||
      this.isStopping(session.id) ||
      session.target.tabId !== tabId
    )
      return;
    await this.writeSessionEvent(session.id, {
      type: "capture-issue",
      issue: captureIssue("DEBUGGER_DETACHED_BY_DEVTOOLS", reason),
    });
    this.scheduleReattach(tabId, session, 2000, onReattachSuccess);
  }

  private scheduleReattach(
    tabId: number,
    session: RecordingSession,
    delayMs: number,
    onReattachSuccess?: () => void
  ): void {
    if (this.reattachTimers.has(tabId))
      clearTimeout(this.reattachTimers.get(tabId));
    const timer = setTimeout(async () => {
      this.reattachTimers.delete(tabId);
      const current = await this.repository.getActiveSession();
      if (
        !current ||
        current.id !== session.id ||
        current.status === "STOPPING" ||
        this.isStopping(current.id)
      )
        return;
      const targets = await chrome.debugger.getTargets().catch(() => []);
      const target = targets.find((t) => t.tabId === tabId);
      if (target?.attached && this.attachedTabs.has(tabId)) {
        return;
      }
      if (target?.attached && !this.attachedTabs.has(tabId)) {
        const nextDelay = Math.min(delayMs * 2, 10000);
        this.scheduleReattach(tabId, current, nextDelay, onReattachSuccess);
        return;
      }
      const attachError = await this.attach(tabId, current);
      if (attachError) {
        const nextDelay = Math.min(delayMs * 2, 10000);
        this.scheduleReattach(tabId, current, nextDelay, onReattachSuccess);
      } else {
        onReattachSuccess?.();
      }
    }, delayMs);
    this.reattachTimers.set(tabId, timer);
  }

  cancelReattach(tabId?: number): void {
    if (typeof tabId === "number") {
      const timer = this.reattachTimers.get(tabId);
      if (timer) {
        clearTimeout(timer);
        this.reattachTimers.delete(tabId);
      }
    } else {
      for (const timer of this.reattachTimers.values()) clearTimeout(timer);
      this.reattachTimers.clear();
    }
  }

  async drain(timeoutMs = 3_000): Promise<string[]> {
    const errors: string[] = [];
    const deadline = Date.now() + Math.max(1, timeoutMs);
    await flushStorageBatchQueue();
    for (
      let round = 0;
      round < 3 && this.pendingHandlers.size && Date.now() < deadline;
      round += 1
    ) {
      const { settled, timedOut } = await settleWithBudget(
        this.pendingHandlers,
        deadline
      );
      if (timedOut) {
        errors.push(t("debugEventWritePending", "CDP_DRAIN_TIMEOUT"));
        break;
      }
      for (const result of settled ?? [])
        if (result.status === "rejected")
          errors.push(t("debugEventWritePending", String(result.reason)));
    }
    for (
      let round = 0;
      round < 3 && this.eventQueues.size && Date.now() < deadline;
      round += 1
    ) {
      const { settled, timedOut } = await settleWithBudget(
        this.eventQueues.values(),
        deadline
      );
      if (timedOut) {
        errors.push(t("networkWritePending", "CDP_DRAIN_TIMEOUT"));
        break;
      }
      for (const result of settled ?? [])
        if (result.status === "rejected")
          errors.push(t("networkWritePending", String(result.reason)));
    }
    // 将仍在内存中聚合、尚未收到 loadingFinished/Failed 的在途网络请求统一经 WAL 批刷落盘
    if (this.pendingNetworkEntries.size > 0 && Date.now() < deadline) {
      const remainingIds = Array.from(this.pendingNetworkEntries.keys());
      const { settled, timedOut } = await settleWithBudget(
        remainingIds.map((entryId) =>
          this.flushPendingNetworkEntry(entryId, false)
        ),
        deadline
      );
      if (timedOut) {
        errors.push(t("networkWritePending", "CDP_DRAIN_TIMEOUT"));
      } else {
        for (const result of settled ?? []) {
          if (result.status === "rejected") {
            errors.push(t("networkWritePending", String(result.reason)));
          }
        }
      }
    }
    await this.flushConsoleQualityDelta();
    if (this.pendingQualityFlushes.size && Date.now() < deadline) {
      await settleWithBudget(this.pendingQualityFlushes, deadline);
    }
    await flushStorageBatchQueue();
    await this.flushConsoleQualityDelta();
    if (this.pendingQualityFlushes.size && Date.now() < deadline) {
      await settleWithBudget(this.pendingQualityFlushes, deadline);
    }
    return errors;
  }

  async finalizeNetworkBodies(
    session: RecordingSession
  ): Promise<CdpFinalizeStats> {
    const startTime = performance.now();
    let successCount = 0;
    let failureCount = 0;
    let totalBodyBytes = 0;
    let totalRequests = 0;

    if (!session.options.captureNetworkBodies) {
      return {
        totalRequests: 0,
        successCount: 0,
        failureCount: 0,
        totalBodyBytes: 0,
        avgDurationMs: 0,
        durationMs: 0,
        throughputMBps: 0,
      };
    }

    try {
      const bodyCaptureDeadline = Date.now() + 5_000;
      for (
        let round = 0;
        round < 3 &&
        this.pendingBodyCaptures.size &&
        Date.now() < bodyCaptureDeadline;
        round += 1
      ) {
        const { timedOut } = await settleWithBudget(
          this.pendingBodyCaptures,
          bodyCaptureDeadline
        );
        if (timedOut) break;
      }

      const pending = (await this.repository.getNetwork(session.id)).filter(
        (entry) => entry.response?.bodyStatus === "pending"
      );
      totalRequests = pending.length;
      if (totalRequests === 0) {
        const durationMs = performance.now() - startTime;
        return {
          totalRequests: 0,
          successCount: 0,
          failureCount: 0,
          totalBodyBytes: 0,
          avgDurationMs: 0,
          durationMs,
          throughputMBps: 0,
        };
      }

      let cursor = 0;
      const deadline = Date.now() + 5_000;
      const workers = Array.from(
        { length: Math.min(4, pending.length) },
        async () => {
          while (cursor < pending.length && Date.now() < deadline) {
            const entry = pending[cursor++];
            const requestId = entry.id.startsWith(`${session.id}:`)
              ? entry.id.slice(session.id.length + 1)
              : "";
            if (requestId) {
              const childSessionId = this.requestSessionMap.get(entry.id);
              const requestTabId =
                this.requestTabMap.get(entry.id) ?? session.target.tabId;
              await this.captureResponseBody(
                {
                  tabId: requestTabId,
                  ...(childSessionId ? { sessionId: childSessionId } : {}),
                },
                session,
                requestId
              ).catch(() => undefined);
            }
          }
        }
      );
      await Promise.allSettled(workers);

      // 消除重复全表扫描：仅针对原始 pending 列表中的条目逐个按 key 结算未决状态并累计指标
      await Promise.all(
        pending.map(async (p) => {
          let entry = await this.repository.getNetworkEntry(p.id);
          if (entry?.response?.bodyStatus === "pending") {
            entry = await this.repository.updateNetworkEntry(
              p.id,
              (current) => ({
                ...current,
                response: {
                  ...current.response,
                  bodyStatus: "unavailable",
                  error: `RESPONSE_BODY_INCOMPLETE: ${t("responseBodyIncomplete")}`,
                },
              })
            );
          }
          this.cleanupRequestTracking(p.id);
          if (entry) {
            if (
              entry.response?.bodyStatus === "captured" ||
              entry.response?.truncated ||
              entry.response?.bodyStatus === "redacted"
            ) {
              successCount += 1;
              totalBodyBytes +=
                entry.response?.byteLength ?? entry.response?.body?.length ?? 0;
            } else {
              failureCount += 1;
            }
          } else {
            failureCount += 1;
          }
        })
      );
    } catch {
      // 容错兜底：即使部分数据库或网络查询异常，仍确保计算回传统计数据，不阻塞主流程
      failureCount = Math.max(0, totalRequests - successCount);
    }

    const durationMs = performance.now() - startTime;
    const avgDurationMs = totalRequests > 0 ? durationMs / totalRequests : 0;
    const throughputMBps =
      durationMs > 0 && totalBodyBytes > 0
        ? totalBodyBytes / (1024 * 1024) / (durationMs / 1000)
        : 0;

    return {
      totalRequests,
      successCount,
      failureCount,
      totalBodyBytes,
      avgDurationMs,
      durationMs,
      throughputMBps,
    };
  }

  private enqueue(key: string, work: () => Promise<void>): Promise<void> {
    const previous = this.eventQueues.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(work);
    this.eventQueues.set(key, current);
    void current.then(
      () => {
        if (this.eventQueues.get(key) === current) this.eventQueues.delete(key);
      },
      () => {
        if (this.eventQueues.get(key) === current) this.eventQueues.delete(key);
      }
    );
    return current;
  }

  private trackBodyCapture(task: Promise<void>): void {
    this.pendingBodyCaptures.add(task);
    void task.then(
      () => this.pendingBodyCaptures.delete(task),
      () => this.pendingBodyCaptures.delete(task)
    );
  }

  private async fetchSanitizedResponseBody(
    source: chrome.debugger.DebuggerSession,
    session: RecordingSession,
    requestId: string,
    entry: NetworkEntry
  ): Promise<NonNullable<NetworkEntry["response"]>> {
    const id = entry.id;
    const childSessionId = source.sessionId ?? this.requestSessionMap.get(id);
    const target: chrome.debugger.DebuggerSession = {
      tabId: source.tabId ?? session.target.tabId,
      ...(childSessionId ? { sessionId: childSessionId } : {}),
    };

    try {
      const result = await this.withBodyFetchSlot(async () => {
        const command = chrome.debugger.sendCommand(
          target,
          "Network.getResponseBody",
          { requestId }
        ) as Promise<{ body?: string; base64Encoded?: boolean }>;
        return withTimeout(
          command,
          3_000,
          `RESPONSE_BODY_TIMEOUT: ${t("responseBodyTimeout")}`
        );
      });
      const rawBody = result.body ?? "";
      const base64Encoded = Boolean(result.base64Encoded);
      const sanitized = sanitizeResponseBody({
        body: rawBody,
        base64Encoded,
        mimeType: entry.response?.mimeType,
        resourceType: entry.type,
        mode: session.options.privacyMode,
        maxBytes: session.options.maxResponseBodyBytes,
        captureFullResponseBody: session.options.captureFullResponseBody,
      });
      return { ...entry.response, ...sanitized };
    } catch (error) {
      return {
        ...entry.response,
        bodyStatus: "unavailable",
        error: sanitizeText(String(error), session.options.privacyMode),
      };
    }
  }

  private async captureResponseBody(
    source: chrome.debugger.DebuggerSession,
    session: RecordingSession,
    requestId: string
  ): Promise<void> {
    const id = `${session.id}:${requestId}`;
    const current = await this.repository.getNetworkEntry(id);
    if (!current) {
      this.cleanupRequestTracking(id);
      return;
    }
    if (shouldSkipResponseBody(current, session.options)) {
      await this.repository.updateNetworkEntry(id, (entry) => ({
        ...entry,
        response: { ...entry.response, bodyStatus: "not-present" },
      }));
      this.cleanupRequestTracking(id);
      return;
    }

    const nextResponse = await this.fetchSanitizedResponseBody(
      source,
      session,
      requestId,
      current
    );
    if (nextResponse.bodyStatus === "unavailable") {
      await this.repository.updateNetworkEntry(id, (entry) => ({
        ...entry,
        response: nextResponse,
      }));
      this.cleanupRequestTracking(id);
      return;
    }
    const stored = await this.repository.updateNetworkEntryWithinBudget(
      id,
      (entry) => ({
        ...entry,
        response: { ...entry.response, ...nextResponse },
      })
    );
    this.cleanupRequestTracking(id);
    if (!stored.stored && !this.reportedStorageLimits.has(session.id)) {
      this.reportedStorageLimits.add(session.id);
      const updated = await this.writeSessionEvent(session.id, {
        type: "capture-issue",
        issue: captureIssue(
          "SESSION_STORAGE_LIMIT_REACHED",
          t("networkBodyStorageLimitReached"),
          "storage"
        ),
      });
      this.syncSessionFromWriteResult(session.id, updated);
    }
  }

  private async processEvent(
    source: chrome.debugger.DebuggerSession,
    tabId: number,
    method: string,
    params?: object
  ): Promise<void> {
    let session = this.cachedActiveSession;
    if (
      !session ||
      !RECORDING_STATUSES.includes(session.status) ||
      this.isStopping(session.id)
    ) {
      session = await this.resolveActiveSession();
    }
    const isTargetTab = isTrackedTab(session, tabId, this.attachedTabs);
    if (
      !session ||
      !RECORDING_STATUSES.includes(session.status) ||
      this.isStopping(session.id) ||
      !isTargetTab
    )
      return;

    if (method === "Target.attachedToTarget") {
      const value = params as {
        sessionId?: string;
        targetInfo?: AttachedTargetInfo;
        waitingForDebugger?: boolean;
      };
      if (value?.sessionId && value.targetInfo) {
        const childSessionId = value.sessionId;
        this.childSessions.set(childSessionId, value.targetInfo);
        this.childSessionTabIds.set(childSessionId, tabId);

        const childTarget: chrome.debugger.DebuggerSession = {
          tabId,
          sessionId: childSessionId,
        };

        const runChildCmd = (
          cmd: string,
          cmdParams?: Record<string, unknown>
        ) =>
          withTimeout(
            chrome.debugger.sendCommand(childTarget, cmd, cmdParams),
            2_000,
            "CHILD_TARGET_INIT_TIMEOUT"
          ).catch(() => undefined);

        const initTasks: Promise<unknown>[] = [];
        if (session.options.captureConsole) {
          initTasks.push(runChildCmd("Runtime.enable"));
          initTasks.push(runChildCmd("Log.enable"));
        }
        if (session.options.captureNetwork) {
          initTasks.push(
            runChildCmd(
              "Network.enable",
              getNetworkEnableParams(session.options)
            )
          );
        }
        initTasks.push(
          runChildCmd("Target.setAutoAttach", {
            autoAttach: true,
            waitForDebuggerOnStart: false,
            flatten: true,
          })
        );
        if (value.waitingForDebugger) {
          initTasks.push(runChildCmd("Runtime.runIfWaitingForDebugger"));
        }
        await Promise.allSettled(initTasks);
      }
      return;
    }

    if (method === "Target.detachedFromTarget") {
      const value = params as { sessionId?: string; targetId?: string };
      if (value?.sessionId) {
        this.childSessions.delete(value.sessionId);
        this.childSessionTabIds.delete(value.sessionId);
      }
      return;
    }

    if (method === "Runtime.executionContextCreated") {
      const value = params as {
        context?: {
          id: number;
          origin?: string;
          auxData?: { isDefault?: boolean; frameId?: string };
        };
      };
      if (value?.context) {
        const key = `${source.sessionId ?? ""}:${value.context.id}`;
        this.executionContexts.set(key, {
          frameId: value.context.auxData?.frameId,
          origin: value.context.origin,
        });
      }
      return;
    }

    if (method === "Runtime.executionContextDestroyed") {
      const value = params as { executionContextId?: number };
      if (value?.executionContextId != null) {
        const key = `${source.sessionId ?? ""}:${value.executionContextId}`;
        this.executionContexts.delete(key);
      }
      return;
    }

    if (
      session.options.captureConsole &&
      method === "Runtime.consoleAPICalled"
    ) {
      const value = params as {
        type?: string;
        args?: Array<{ value?: unknown; description?: string }>;
        timestamp?: number;
        executionContextId?: number;
        stackTrace?: {
          callFrames?: Array<{
            url?: string;
            lineNumber?: number;
            columnNumber?: number;
          }>;
        };
      };
      const childSessionId = source.sessionId;
      const childTarget = childSessionId
        ? this.childSessions.get(childSessionId)
        : undefined;
      const ctxKey =
        value.executionContextId != null
          ? `${childSessionId ?? ""}:${value.executionContextId}`
          : undefined;
      const ctxInfo = ctxKey ? this.executionContexts.get(ctxKey) : undefined;
      const frameId = ctxInfo?.frameId ?? childTarget?.targetId;
      const topCallFrame = value.stackTrace?.callFrames?.[0];
      const sourceUrl =
        topCallFrame?.url || childTarget?.url || ctxInfo?.origin;

      const stored = await this.repository.saveConsoleWithinBudget(
        sanitizeConsoleEntry(
          {
            id: crypto.randomUUID(),
            sessionId: session.id,
            createdAt:
              value.timestamp != null
                ? value.timestamp > 1e12
                  ? Math.round(value.timestamp)
                  : Math.round(value.timestamp * 1000)
                : Date.now(),
            level: value.type ?? "log",
            text: (value.args ?? [])
              .map((arg) =>
                typeof arg.value === "string"
                  ? arg.value
                  : (arg.description ?? String(arg.value ?? ""))
              )
              .join(" "),
            source: sourceUrl,
            url: sourceUrl,
            frameId,
            executionContextId: value.executionContextId,
            lineNumber: topCallFrame?.lineNumber,
            columnNumber: topCallFrame?.columnNumber,
          },
          session.options.privacyMode
        )
      );
      if (stored.stored) {
        this.recordConsoleQualityDelta(session.id);
      } else if (!this.reportedStorageLimits.has(session.id)) {
        this.reportedStorageLimits.add(session.id);
        await this.writeSessionEvent(session.id, {
          type: "capture-issue",
          issue: captureIssue(
            "SESSION_STORAGE_LIMIT_REACHED",
            t("consoleStorageLimitReached"),
            "storage"
          ),
        });
      }
      return;
    }

    if (
      session.options.captureConsole &&
      method === "Runtime.exceptionThrown"
    ) {
      const value = params as {
        timestamp?: number;
        exceptionDetails?: {
          text?: string;
          url?: string;
          lineNumber?: number;
          columnNumber?: number;
          executionContextId?: number;
          exception?: { description?: string };
          stackTrace?: {
            callFrames?: Array<{
              url?: string;
              lineNumber?: number;
              columnNumber?: number;
            }>;
          };
        };
      };
      const details = value.exceptionDetails;
      const childSessionId = source.sessionId;
      const childTarget = childSessionId
        ? this.childSessions.get(childSessionId)
        : undefined;
      const ctxKey =
        details?.executionContextId != null
          ? `${childSessionId ?? ""}:${details.executionContextId}`
          : undefined;
      const ctxInfo = ctxKey ? this.executionContexts.get(ctxKey) : undefined;
      const frameId = ctxInfo?.frameId ?? childTarget?.targetId;
      const sourceUrl = details?.url || childTarget?.url || ctxInfo?.origin;

      const stored = await this.repository.saveConsoleWithinBudget(
        sanitizeConsoleEntry(
          {
            id: crypto.randomUUID(),
            sessionId: session.id,
            createdAt:
              value.timestamp != null
                ? value.timestamp > 1e12
                  ? Math.round(value.timestamp)
                  : Math.round(value.timestamp * 1000)
                : Date.now(),
            level: "error",
            text:
              details?.exception?.description ??
              details?.text ??
              t("uncaughtException"),
            source: sourceUrl,
            url: sourceUrl,
            frameId,
            executionContextId: details?.executionContextId,
            lineNumber: details?.lineNumber,
            columnNumber: details?.columnNumber,
          },
          session.options.privacyMode
        )
      );
      if (stored.stored) {
        this.recordConsoleQualityDelta(session.id);
      } else if (!this.reportedStorageLimits.has(session.id)) {
        this.reportedStorageLimits.add(session.id);
        await this.writeSessionEvent(session.id, {
          type: "capture-issue",
          issue: captureIssue(
            "SESSION_STORAGE_LIMIT_REACHED",
            t("consoleStorageLimitReached"),
            "storage"
          ),
        });
      }
      return;
    }

    if (session.options.captureConsole && method === "Log.entryAdded") {
      const value = params as {
        entry?: {
          timestamp?: number;
          level?: string;
          text?: string;
          url?: string;
          lineNumber?: number;
          networkRequestId?: string;
        };
      };
      if (!value.entry) return;
      const childSessionId = source.sessionId;
      const childTarget = childSessionId
        ? this.childSessions.get(childSessionId)
        : undefined;
      const frameId = childTarget?.targetId;
      const sourceUrl = value.entry.url || childTarget?.url;

      const stored = await this.repository.saveConsoleWithinBudget(
        sanitizeConsoleEntry(
          {
            id: crypto.randomUUID(),
            sessionId: session.id,
            createdAt:
              value.entry.timestamp != null
                ? value.entry.timestamp > 1e12
                  ? Math.round(value.entry.timestamp)
                  : Math.round(value.entry.timestamp * 1000)
                : Date.now(),
            level: value.entry.level ?? "info",
            text: value.entry.text ?? "",
            source: sourceUrl,
            url: sourceUrl,
            frameId,
            lineNumber: value.entry.lineNumber,
            networkRequestId: value.entry.networkRequestId,
          },
          session.options.privacyMode
        )
      );
      if (stored.stored) {
        this.recordConsoleQualityDelta(session.id);
      } else if (!this.reportedStorageLimits.has(session.id)) {
        this.reportedStorageLimits.add(session.id);
        await this.writeSessionEvent(session.id, {
          type: "capture-issue",
          issue: captureIssue(
            "SESSION_STORAGE_LIMIT_REACHED",
            t("consoleStorageLimitReached"),
            "storage"
          ),
        });
      }
      return;
    }

    if (
      session.options.captureNetwork &&
      method === "Network.requestServedFromCache"
    ) {
      const reqId = (params as { requestId?: string })?.requestId;
      if (reqId)
        this.memoryCacheRequests.add(
          `${tabId}:${source.sessionId ?? ""}:${reqId}`
        );
      return;
    }

    if (
      session.options.captureNetwork &&
      method === "Network.requestWillBeSent"
    ) {
      const value = params as {
        request?: {
          url?: string;
          method?: string;
          headers?: Record<string, string>;
          postData?: string;
        };
        initiator?: CdpInitiator;
        type?: string;
        timestamp?: number;
        wallTime?: number;
        requestId?: string;
        frameId?: string;
        documentURL?: string;
      };
      if (!value.request?.url) return;
      const requestId = value.requestId ?? crypto.randomUUID();
      const childSessionId = source.sessionId;
      const childTarget = childSessionId
        ? this.childSessions.get(childSessionId)
        : undefined;
      const frameId = value.frameId ?? childTarget?.targetId;
      const documentUrl = value.documentURL ?? childTarget?.url;

      const entryId = `${session.id}:${requestId}`;
      const reqKey = `${tabId}:${childSessionId ?? ""}:${requestId}`;
      this.requestTabMap.set(entryId, tabId);
      if (childSessionId) {
        this.requestSessionMap.set(entryId, childSessionId);
      }

      const activeSession = session;
      await this.enqueue(reqKey, async () => {
        const timing = networkRequestTime({
          timestamp: value.timestamp,
          wallTime: value.wallTime,
        });
        const rawInitiator = value.initiator;
        const conciseInitiator = sliceInitiator(
          rawInitiator,
          activeSession.options.privacyMode
        );
        const entry: NetworkEntry = {
          id: entryId,
          sessionId: activeSession.id,
          createdAt: timing.createdAtEpochMs,
          startedAtMonotonicMs: timing.startedAtMonotonicMs,
          url: sanitizeUrl(
            value.request!.url!,
            activeSession.options.privacyMode
          ),
          method: value.request!.method ?? "GET",
          type: value.type,
          frameId,
          documentUrl: documentUrl
            ? sanitizeUrl(documentUrl, activeSession.options.privacyMode)
            : undefined,
          initiator: rawInitiator
            ? {
                type: rawInitiator.type || "other",
                url: rawInitiator.url
                  ? sanitizeUrl(
                      rawInitiator.url,
                      activeSession.options.privacyMode
                    )
                  : undefined,
                lineNumber: rawInitiator.lineNumber,
                columnNumber: rawInitiator.columnNumber,
                concise: conciseInitiator,
              }
            : undefined,
          requestHeaders: value.request?.headers
            ? sanitizeHeaders(
                value.request.headers,
                activeSession.options.privacyMode
              )
            : undefined,
          requestBody: value.request?.postData
            ? sanitizeRequestBody(
                value.request.postData,
                activeSession.options.privacyMode
              )
            : undefined,
        };
        // 内存中聚合请求生命周期，待 loadingFinished/Failed 或 drain 时统一 WAL 批刷 1 次
        this.pendingNetworkEntries.set(entryId, {
          entryId,
          requestId,
          reqKey,
          tabId,
          childSessionId,
          session: activeSession,
          entry,
        });
        if (
          this.pendingNetworkEntries.size >
          CdpEvidenceCollector.MAX_PENDING_NETWORK_ENTRIES
        ) {
          const oldestId = this.pendingNetworkEntries.keys().next().value;
          if (oldestId && oldestId !== entryId) {
            await this.flushPendingNetworkEntry(oldestId, false);
          }
        }
      });
      return;
    }

    if (!session.options.captureNetwork) return;

    const requestId = (params as { requestId?: string })?.requestId;
    if (!requestId) return;
    const id = `${session.id}:${requestId}`;
    const reqKey = `${tabId}:${source.sessionId ?? ""}:${requestId}`;
    const activeSession = session;

    if (method === "Network.responseReceived") {
      const value = params as {
        response?: {
          status?: number;
          mimeType?: string;
          headers?: Record<string, unknown>;
          protocol?: string;
          fromDiskCache?: boolean;
          fromServiceWorker?: boolean;
          fromPrefetchCache?: boolean;
          encodedDataLength?: number;
        };
      };
      const servedFromMemory = this.memoryCacheRequests.has(reqKey);
      const cacheEvidence = deriveCacheEvidence(
        {
          fromDiskCache: value.response?.fromDiskCache,
          fromServiceWorker: value.response?.fromServiceWorker,
          fromPrefetchCache: value.response?.fromPrefetchCache,
          status: value.response?.status,
          protocol: value.response?.protocol,
        },
        servedFromMemory
      );
      const sanitizedResponse: NonNullable<NetworkEntry["response"]> = {
        mimeType: value.response?.mimeType,
        headers: sanitizeHeaders(
          value.response?.headers,
          activeSession.options.privacyMode
        ),
        bodyStatus: "pending",
        cache: cacheEvidence,
        encodedDataLength:
          typeof value.response?.encodedDataLength === "number"
            ? value.response.encodedDataLength
            : undefined,
      };

      await this.enqueue(reqKey, async () => {
        const pending = this.pendingNetworkEntries.get(id);
        if (pending) {
          pending.entry = {
            ...pending.entry,
            status: value.response?.status,
            response: sanitizedResponse,
          };
          return;
        }
        // 兜底：若条目已提前刷盘则回退更新 DB
        await this.repository.updateNetworkEntry(id, (current) => ({
          ...current,
          status: value.response?.status,
          response: sanitizedResponse,
        }));
      });
    } else if (method === "Network.loadingFinished") {
      const value = params as {
        timestamp?: number;
        encodedDataLength?: number;
      };
      this.memoryCacheRequests.delete(reqKey);
      this.trackBodyCapture(
        this.enqueue(reqKey, async () => {
          const pending = this.pendingNetworkEntries.get(id);
          if (pending) {
            // 立即从 pendingNetworkEntries 摘除以声明独占所有权，避免在 fetchSanitizedResponseBody
            // 挂起期间被 MAX_PENDING_NETWORK_ENTRIES 淘汰或 drain() 提前刷盘引发竞态；
            // 同时向 flushPendingNetworkEntry 传入 fallbackRecord 确保终态必然落盘且清理追踪 Map。
            this.pendingNetworkEntries.delete(id);

            const skipBody = shouldSkipResponseBody(
              pending.entry,
              activeSession.options
            );
            const baseResponse = pending.entry.response
              ? {
                  ...pending.entry.response,
                  encodedDataLength:
                    typeof value.encodedDataLength === "number"
                      ? value.encodedDataLength
                      : pending.entry.response.encodedDataLength,
                  ...(skipBody ? { bodyStatus: "not-present" as const } : {}),
                }
              : skipBody
                ? { bodyStatus: "not-present" as const }
                : pending.entry.response;

            pending.entry = {
              ...pending.entry,
              durationMs: networkDurationMs(
                pending.entry.startedAtMonotonicMs,
                value.timestamp
              ),
              response: baseResponse,
            };

            // 前置 isStaticResource / 非文本过滤命中时：不发 getResponseBody、不查 IDB，直接单次批刷
            if (!skipBody) {
              const bodyResponse = await this.fetchSanitizedResponseBody(
                source,
                activeSession,
                requestId,
                pending.entry
              );
              pending.entry = {
                ...pending.entry,
                response: bodyResponse,
              };
            }
            await this.flushPendingNetworkEntry(id, true, pending);
            return;
          }

          // 兜底路径：针对极少数已提前刷盘的条目
          let shouldFetchBody = false;
          await this.repository.updateNetworkEntry(id, (current) => {
            const skipBody = shouldSkipResponseBody(
              current,
              activeSession.options
            );
            shouldFetchBody = !skipBody;
            return {
              ...current,
              durationMs: networkDurationMs(
                current.startedAtMonotonicMs,
                value.timestamp
              ),
              response: current.response
                ? {
                    ...current.response,
                    encodedDataLength:
                      typeof value.encodedDataLength === "number"
                        ? value.encodedDataLength
                        : current.response.encodedDataLength,
                    ...(skipBody ? { bodyStatus: "not-present" as const } : {}),
                  }
                : skipBody
                  ? { bodyStatus: "not-present" as const }
                  : current.response,
            };
          });
          if (shouldFetchBody) {
            await this.captureResponseBody(source, activeSession, requestId);
          } else {
            this.cleanupRequestTracking(id, reqKey);
          }
        })
      );
    } else if (method === "Network.loadingFailed") {
      const value = params as { errorText?: string; timestamp?: number };
      this.memoryCacheRequests.delete(reqKey);
      const safeError = sanitizeText(
        value.errorText ?? t("requestFailed"),
        activeSession.options.privacyMode
      );
      await this.enqueue(reqKey, async () => {
        const pending = this.pendingNetworkEntries.get(id);
        if (pending) {
          pending.entry = {
            ...pending.entry,
            durationMs: networkDurationMs(
              pending.entry.startedAtMonotonicMs,
              value.timestamp
            ),
            error: safeError,
            response: {
              ...pending.entry.response,
              bodyStatus: "unavailable",
              error: safeError,
            },
          };
          await this.flushPendingNetworkEntry(id, true);
          return;
        }
        await this.repository.updateNetworkEntry(id, (current) => ({
          ...current,
          durationMs: networkDurationMs(
            current.startedAtMonotonicMs,
            value.timestamp
          ),
          error: safeError,
          response: {
            ...current.response,
            bodyStatus: "unavailable",
            error: safeError,
          },
        }));
        this.cleanupRequestTracking(id, reqKey);
      });
    }
  }
}
