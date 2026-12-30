import {
  message,
  type CaptureIssue,
  type RecordingSession,
  type RuntimeMessage,
} from "../../shared/protocol";
import { sanitizeText, sanitizeUrl } from "../../domain/privacy-policy";
import { normalizeRecordingOptions } from "../../domain/storage-policy";
import { createEmptyEvidenceCounts } from "../../storage/evidence-summary";
import { t } from "../../shared/i18n";
import { ensureOffscreenDocument } from "../../shared/offscreen";
import type { BackgroundContext } from "./context";
import type { ExportTraceContext } from "../../export/export-trace";
import { probeTabMobileViewportCrop } from "./lifecycle/viewport-probe.ts";
import { performStopSession as performStopSessionImpl } from "./lifecycle/stop-session.ts";

export type StartSessionPayload = Extract<
  RuntimeMessage,
  { type: "session/start" }
>["payload"];

/** 会话生命周期服务：启动/停止/续录/预览打开/质量对账/媒体控制/暂停状态同步。 */
export interface SessionLifecycle {
  start(payload: StartSessionPayload): Promise<RecordingSession>;
  stop(
    commandId?: string,
    autoExport?: boolean,
    discard?: boolean,
    silentExport?: boolean,
    traceStartMs?: number,
    traceContext?: ExportTraceContext,
    pausedDurationMs?: number,
    exportMode?: "ai" | "ticket",
    originTabId?: number
  ): Promise<RecordingSession | undefined>;
  continueInterrupted(
    sessionId: string,
    commandId: string
  ): Promise<RecordingSession>;
  openPendingPreview(
    session: RecordingSession,
    autoExport?: boolean
  ): Promise<RecordingSession>;
  reconcileSessionQuality(sessionId: string): Promise<void>;
  performStop(
    session: RecordingSession,
    commandId?: string,
    autoExport?: boolean,
    discard?: boolean,
    silentExport?: boolean,
    traceStartMs?: number,
    traceContext?: ExportTraceContext,
    pausedDurationMs?: number,
    exportMode?: "ai" | "ticket",
    originTabId?: number
  ): Promise<RecordingSession | undefined>;
  stopImpl(
    commandId?: string,
    autoExport?: boolean,
    discard?: boolean,
    silentExport?: boolean,
    traceStartMs?: number,
    traceContext?: ExportTraceContext,
    pausedDurationMs?: number,
    exportMode?: "ai" | "ticket",
    originTabId?: number
  ): Promise<RecordingSession | undefined>;
  pauseMedia(sessionId: string): Promise<void>;
  resumeMedia(sessionId: string): Promise<void>;
  updatePauseState(
    sessionId: string,
    isPaused: boolean,
    pausedDurationMs: number,
    atEpochMs: number
  ): Promise<void>;
}

export function collectSessionTabIds(
  session: RecordingSession,
  ctx: Pick<BackgroundContext, "multiTabManager" | "cdpCollector">
): number[] {
  const ids = new Set<number>();
  if (typeof session.target?.tabId === "number") {
    ids.add(session.target.tabId);
  }
  if (Array.isArray(session.targets)) {
    for (const target of session.targets) {
      if (typeof target?.tabId === "number") {
        ids.add(target.tabId);
      }
    }
  }
  if (ctx.multiTabManager) {
    for (const target of ctx.multiTabManager.getTargets()) {
      if (typeof target?.tabId === "number") {
        ids.add(target.tabId);
      }
    }
  }
  const cdpWithTabs = ctx.cdpCollector as {
    getAttachedTabIds?: () => Iterable<number>;
  };
  if (typeof cdpWithTabs?.getAttachedTabIds === "function") {
    for (const tid of cdpWithTabs.getAttachedTabIds()) {
      if (typeof tid === "number") {
        ids.add(tid);
      }
    }
  }
  return Array.from(ids);
}

export function createSessionLifecycle(
  ctx: BackgroundContext
): SessionLifecycle {
  const {
    db,
    extensionVersion: EXTENSION_VERSION,
    browserEpochPromise,
    streamHealthMonitor,
    recordingCoordinator,
    contentScripts,
    cdpCollector,
    interactionCapture,
    navigationCapture,
  } = ctx;

  /** 并行读取交互/控制台/网络/问题现场四类证据，重算质量快照写入会话。 */
  async function reconcileSessionQuality(sessionId: string): Promise<void> {
    const [interactions, consoleEntries, networkEntries, issueScenes] =
      await Promise.all([
        db.getInteractions(sessionId),
        db.getConsole(sessionId),
        db.getNetwork(sessionId),
        db.getIssueScenes(sessionId),
      ]);
    const promotedInteractionIds = new Set(
      issueScenes
        .map((scene) => scene.sourceInteractionId)
        .filter((id): id is string => Boolean(id))
    );
    const included = interactions.filter(
      (entry) =>
        entry.status !== "cancelled" && !promotedInteractionIds.has(entry.id)
    );
    await ctx.applySessionEvent(sessionId, {
      type: "quality-snapshot",
      counts: {
        interactionCount: included.length,
        confirmedInteractionCount: included.filter(
          (entry) => entry.status === "confirmed"
        ).length,
        primaryScreenshotCount: included.filter(
          (entry) =>
            entry.screenshot?.status === "captured" &&
            entry.screenshot?.source === "primary"
        ).length,
        fallbackScreenshotCount: included.filter(
          (entry) =>
            entry.screenshot?.status === "captured" &&
            (entry.screenshot?.source === "fallback" ||
              entry.screenshot?.source === "video-frame")
        ).length,
        unavailableScreenshotCount: included.filter(
          (entry) => entry.screenshot?.status === "unavailable"
        ).length,
        issueSceneCount: issueScenes.length,
        partialIssueSceneCount: issueScenes.filter(
          (entry) => entry.status === "partial" || entry.status === "failed"
        ).length,
        consoleEntryCount: consoleEntries.length,
        networkEntryCount: networkEntries.length,
      },
    });
    if (
      issueScenes.some(
        (scene) => scene.status === "partial" || scene.status === "failed"
      )
    ) {
      await ctx.applySessionEvent(sessionId, {
        type: "capture-issue",
        issue: ctx.issue(
          "ISSUE_SCENE_PARTIAL",
          t("qualityIssueScenePartial"),
          "issue-scene"
        ),
      });
    }
  }

  /**
   * 启动录制主流程：claimSession 互斥抢占 → 取媒体流 → 拉起 offscreen 文档
   * → 注入 content script → CDP attach → offscreen/start-media → 落 started 事件；
   * 任一步失败则回滚已启动的资源并落 failed 事件。
   */
  async function startSessionImpl(
    payload: StartSessionPayload
  ): Promise<RecordingSession> {
    const previousCommand = await db.getCommand(payload.commandId);
    if (previousCommand) {
      if (previousCommand.kind !== "start")
        throw new Error(
          `指令类型冲突 (COMMAND_KIND_CONFLICT:${payload.commandId})`
        );
      const previousSession = await db.getSession(previousCommand.sessionId);
      if (previousSession) return previousSession;
      throw new Error(
        `指令对应会话不存在 (COMMAND_SESSION_MISSING:${payload.commandId})`
      );
    }
    const tab = await chrome.tabs.get(payload.tabId);
    const options = normalizeRecordingOptions(
      payload.options,
      await db.getStoragePolicy()
    );
    const browserEpoch = await browserEpochPromise;
    const session: RecordingSession = {
      id: crypto.randomUUID(),
      schemaVersion: 2,
      extensionVersion: EXTENSION_VERSION,
      status: "PREPARING",
      target: {
        tabId: payload.tabId,
        windowId: tab.windowId,
        initialUrl: sanitizeUrl(tab.url ?? "", options.privacyMode),
        initialTitle: sanitizeText(tab.title ?? "", options.privacyMode, 256),
      },
      options,
      timeline: { createdAtEpochMs: Date.now() },
      quality: {
        overall: "complete",
        interactionCount: 0,
        confirmedInteractionCount: 0,
        primaryScreenshotCount: 0,
        fallbackScreenshotCount: 0,
        unavailableScreenshotCount: 0,
        issueSceneCount: 0,
        partialIssueSceneCount: 0,
        consoleEntryCount: 0,
        networkEntryCount: 0,
        issues: [],
      },
      nonce: crypto.randomUUID(),
      commandIds: { start: payload.commandId },
      browserEpoch,
      resumedFromSessionId: payload.resumedFromSessionId,
      storage: { usedBytes: 0 },
      evidenceCounts: createEmptyEvidenceCounts(),
    };
    const claim = await db.claimSession(session);
    if (!claim.claimed) {
      if (claim.session.commandIds?.start === payload.commandId)
        return claim.session;
      throw new Error(
        `已有活动会话在录制中 (SESSION_ALREADY_ACTIVE:${claim.session.id})`
      );
    }
    cdpCollector.setActiveSession?.(session);

    let mediaStarted = false;
    try {
      // 1. 紧随用户手势第一时间获取主 Tab 媒体流 ID（纯单 Tab 捕获，零系统/窗口弹窗，秒级启动）
      const streamId = !options.captureVideo
        ? undefined
        : payload.streamId
          ? payload.streamId
          : await new Promise<string>((resolve, reject) =>
              chrome.tabCapture.getMediaStreamId(
                { targetTabId: payload.tabId },
                (id) =>
                  id
                    ? resolve(id)
                    : reject(
                        chrome.runtime.lastError ?? new Error("未返回媒体流 ID")
                      )
              )
            ).catch(() => undefined);

      await ensureOffscreenDocument([
        "USER_MEDIA" as chrome.offscreen.Reason,
        "BLOBS" as chrome.offscreen.Reason,
      ]);
      await contentScripts.activate(payload.tabId);
      const debuggerIssue =
        options.captureConsole || options.captureNetwork
          ? await cdpCollector.attach(payload.tabId, session)
          : undefined;
      const issues: CaptureIssue[] = debuggerIssue ? [debuggerIssue] : [];
      if (streamId) {
        const currentTab = await chrome.tabs
          .get(payload.tabId)
          .catch(() => tab);
        const viewportCrop = await probeTabMobileViewportCrop(payload.tabId, {
          width: currentTab.width,
          height: currentTab.height,
        });
        const mediaResponse = await chrome.runtime
          .sendMessage(
            message(
              "offscreen/start-media",
              {
                streamId,
                sessionId: session.id,
                captureAudio: options.captureAudio,
                timesliceMs: options.mediaTimesliceMs,
                videoBitsPerSecond: options.videoBitsPerSecond,
                viewportCrop,
              },
              session.id,
              "offscreen"
            )
          )
          .catch((error) => ({ ok: false, error: String(error) }));
        if (mediaResponse?.ok) mediaStarted = true;
        else
          issues.push(
            ctx.issue(
              "MEDIA_RECORDER_FAILED",
              sanitizeText(
                mediaResponse?.error ?? t("mediaRecorderFailed"),
                options.privacyMode
              ),
              "media",
              false
            )
          );
      } else if (options.captureVideo) {
        issues.push(
          ctx.issue(
            "MEDIA_STREAM_ID_FAILED",
            t("qualityMediaStreamIdFailed"),
            "media",
            false
          )
        );
      }
      const started = await ctx.applySessionEvent(session.id, {
        type: "started",
        atEpochMs: Date.now(),
        issues,
      });
      if (["RECORDING", "DEGRADED"].includes(started.status)) {
        cdpCollector.setActiveSession?.(started);
        interactionCapture.reset?.();
        navigationCapture.attach();
        navigationCapture.setCurrentUrl(tab.url ?? "");
        ctx.multiTabManager?.initSession(started);
        streamHealthMonitor.initialize(payload.tabId, session.id, {
          captureVideo: options.captureVideo && mediaStarted,
          captureConsoleOrNetwork:
            (options.captureConsole || options.captureNetwork) &&
            !debuggerIssue,
        });
        if (debuggerIssue) streamHealthMonitor.updateStream("cdp", "disrupted");
        if (options.captureVideo && !mediaStarted)
          streamHealthMonitor.updateStream("media", "disrupted");
      } else if (mediaStarted) {
        cdpCollector.invalidateActiveSession?.();
        await chrome.runtime
          .sendMessage(
            message(
              "offscreen/stop-media",
              { sessionId: session.id },
              session.id,
              "offscreen"
            )
          )
          .catch(() => undefined);
      }
      return started;
    } catch (error) {
      navigationCapture.detach();
      if (mediaStarted)
        await chrome.runtime
          .sendMessage(
            message(
              "offscreen/stop-media",
              { sessionId: session.id },
              session.id,
              "offscreen"
            )
          )
          .catch(() => undefined);
      const failure = ctx.issue(
        "SESSION_START_FAILED",
        sanitizeText(String(error), options.privacyMode),
        "media",
        false
      );
      const failed = await ctx.applySessionEvent(session.id, {
        type: "failed",
        issue: failure,
      });
      await db.clearActive(session.id);
      cdpCollector.invalidateActiveSession?.();
      await cdpCollector.detach(payload.tabId);
      await contentScripts.remove(payload.tabId);
      streamHealthMonitor.reset(payload.tabId);
      return failed;
    }
  }

  /** runLifecycle 串行包装，防止与停止等其他生命周期操作并发。 */
  function startSession(
    payload: StartSessionPayload
  ): Promise<RecordingSession> {
    return recordingCoordinator.runLifecycle(() => startSessionImpl(payload));
  }

  /** 续录：仅当会话已带 SESSION_* 或 MEDIA_CONTEXT_LOST 可恢复问题（边界校验）时，以当前激活标签页为目标重新走 startSession。 */
  async function continueInterruptedSession(
    sessionId: string,
    commandId: string
  ): Promise<RecordingSession> {
    const previous = await db.getSession(sessionId);
    if (!previous) throw new Error(t("resumeSessionNotFound", sessionId));
    if (
      !previous.quality.issues.some(
        (entry) =>
          entry.code.startsWith("SESSION_") ||
          entry.code === "MEDIA_CONTEXT_LOST"
      )
    ) {
      throw new Error(t("sessionNotContinuable"));
    }
    const tab =
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0] ??
      (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] ??
      (await chrome.tabs.query({ active: true })).find(
        (entry) =>
          typeof entry.id === "number" &&
          Boolean(entry.url && /^https?:/.test(entry.url))
      );
    if (!tab?.id) throw new Error(t("failedToReadTabForResume"));
    return startSession({
      tabId: tab.id,
      options: previous.options,
      commandId,
      resumedFromSessionId: previous.id,
    });
  }

  function performStopSession(
    session: RecordingSession,
    commandId?: string,
    autoExport = false,
    discard = false,
    silentExport = false,
    traceStartMs?: number,
    traceContext?: ExportTraceContext,
    pausedDurationMs?: number,
    exportMode?: "ai" | "ticket",
    originTabId?: number
  ): Promise<RecordingSession | undefined> {
    cdpCollector.invalidateActiveSession?.();
    return performStopSessionImpl(
      ctx,
      {
        collectSessionTabIds: (s) => collectSessionTabIds(s, ctx),
        reconcileSessionQuality,
        openPendingPreview,
      },
      session,
      commandId,
      autoExport,
      discard,
      silentExport,
      traceStartMs,
      traceContext,
      pausedDurationMs,
      exportMode,
      originTabId
    );
  }

  /** 幂等停止：同 commandId 已入库则直接复用其关联会话，保证一条停止指令只执行一次。 */
  async function stopSessionImpl(
    commandId?: string,
    autoExport = false,
    discard = false,
    silentExport = false,
    traceStartMs?: number,
    traceContext?: ExportTraceContext,
    pausedDurationMs?: number,
    exportMode?: "ai" | "ticket",
    originTabId?: number
  ): Promise<RecordingSession | undefined> {
    let session: RecordingSession | undefined;
    if (commandId) {
      const previousCommand = await db.getCommand(commandId);
      if (previousCommand) {
        if (previousCommand.kind !== "stop")
          throw new Error(`指令类型冲突 (COMMAND_KIND_CONFLICT:${commandId})`);
        session = await db.getSession(previousCommand.sessionId);
        if (!session)
          throw new Error(
            `指令对应会话不存在 (COMMAND_SESSION_MISSING:${commandId})`
          );
      }
    }
    if (!session) session = await db.getActiveSession();
    if (!session) return undefined;
    if (commandId && !(await db.getCommand(commandId))) {
      const claimed = await db.claimCommand({
        commandId,
        kind: "stop",
        sessionId: session.id,
        createdAtEpochMs: Date.now(),
      });
      if (!claimed.claimed) {
        if (claimed.command.kind !== "stop")
          throw new Error(`指令类型冲突 (COMMAND_KIND_CONFLICT:${commandId})`);
        session = (await db.getSession(claimed.command.sessionId)) ?? session;
      }
    }
    return recordingCoordinator.runStop(session.id, () =>
      performStopSession(
        session!,
        commandId,
        autoExport,
        discard,
        silentExport,
        traceStartMs,
        traceContext,
        pausedDurationMs,
        exportMode,
        originTabId
      )
    );
  }

  /** runLifecycle 串行包装，与启动等生命周期操作互斥。 */
  function stopSession(
    commandId?: string,
    autoExport = false,
    discard = false,
    silentExport = false,
    traceStartMs?: number,
    traceContext?: ExportTraceContext,
    pausedDurationMs?: number,
    exportMode?: "ai" | "ticket",
    originTabId?: number
  ): Promise<RecordingSession | undefined> {
    return recordingCoordinator.runLifecycle(() =>
      stopSessionImpl(
        commandId,
        autoExport,
        discard,
        silentExport,
        traceStartMs,
        traceContext,
        pausedDurationMs,
        exportMode,
        originTabId
      )
    );
  }

  /** 打开 preview 页：同一 sessionId 已有标签页则复用不重复开页，成功后清 previewPending。 */
  async function openPendingPreview(
    session: RecordingSession,
    autoExport = false
  ): Promise<RecordingSession> {
    if (!session.previewPending) return session;
    const previewUrl = chrome.runtime.getURL(
      `preview.html?sessionId=${encodeURIComponent(session.id)}${autoExport ? "&autoExport=1" : ""}`
    );
    const previewBaseUrl = chrome.runtime.getURL("preview.html");
    const existing = await chrome.tabs.query({}).then(
      (tabs) =>
        tabs.some((tab) => {
          if (!tab.url || !tab.url.startsWith(previewBaseUrl)) return false;
          try {
            return (
              new URL(tab.url).searchParams.get("sessionId") === session.id
            );
          } catch {
            return false;
          }
        }),
      () => false
    );
    const opened =
      existing ||
      (await chrome.tabs
        .create({ url: previewUrl })
        .then(() => true)
        .catch(async () =>
          chrome.windows
            .create({ url: previewUrl })
            .then(() => true)
            .catch(() => false)
        ));
    if (!opened) {
      await db.clearActive(session.id);
      return session;
    }
    return (
      (await db.updateSessionAndClearActive(session.id, (current) => ({
        ...current,
        previewPending: false,
      }))) ?? { ...session, previewPending: false }
    );
  }

  async function pauseMediaSession(sessionId: string): Promise<void> {
    const session = await db.getSession(sessionId);
    if (session && session.options.captureVideo) {
      await chrome.runtime
        .sendMessage(
          message(
            "offscreen/pause-media",
            { sessionId },
            sessionId,
            "offscreen"
          )
        )
        .catch(() => undefined);
    }
  }

  async function resumeMediaSession(sessionId: string): Promise<void> {
    const session = await db.getSession(sessionId);
    if (session && session.options.captureVideo) {
      await chrome.runtime
        .sendMessage(
          message(
            "offscreen/resume-media",
            { sessionId },
            sessionId,
            "offscreen"
          )
        )
        .catch(() => undefined);
    }
  }

  async function updatePauseState(
    sessionId: string,
    isPaused: boolean,
    pausedDurationMs: number,
    atEpochMs: number
  ): Promise<void> {
    const updated = await ctx.applySessionEvent(sessionId, {
      type: isPaused ? "paused" : "resumed",
      atEpochMs,
      pausedDurationMs,
    });
    cdpCollector.setActiveSession?.(updated);
    if (ctx.multiTabManager) {
      ctx.multiTabManager.syncVideoPauseState(updated);
      ctx.multiTabManager.broadcastStateSync(updated);
    } else if (updated.timeline.isPaused) {
      await pauseMediaSession(sessionId);
    } else {
      await resumeMediaSession(sessionId);
    }
  }

  return {
    start: startSession,
    stop: stopSession,
    continueInterrupted: continueInterruptedSession,
    openPendingPreview,
    reconcileSessionQuality,
    performStop: performStopSession,
    stopImpl: stopSessionImpl,
    pauseMedia: pauseMediaSession,
    resumeMedia: resumeMediaSession,
    updatePauseState,
  };
}
