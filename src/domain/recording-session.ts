import type {
  CaptureIssue,
  QualitySummary,
  RecordingSession,
} from "../shared/protocol";

type QualityCounters = Pick<
  QualitySummary,
  | "interactionCount"
  | "confirmedInteractionCount"
  | "primaryScreenshotCount"
  | "fallbackScreenshotCount"
  | "unavailableScreenshotCount"
  | "issueSceneCount"
  | "partialIssueSceneCount"
  | "consoleEntryCount"
  | "networkEntryCount"
>;

/**
 * 录制会话的状态机事件。
 * 每一个事件都会通过 `applySessionEvent` 函数产生新的 RecordingSession 状态。
 */
export type RecordingSessionEvent =
  | { type: "started"; atEpochMs: number; issues?: CaptureIssue[] }
  | { type: "paused"; atEpochMs: number; pausedDurationMs: number }
  | { type: "resumed"; atEpochMs: number; pausedDurationMs: number }
  | { type: "capture-issue"; issue: CaptureIssue }
  | { type: "quality-delta"; delta: Partial<QualityCounters> }
  | { type: "quality-snapshot"; counts: QualityCounters }
  | { type: "stop-requested"; atEpochMs: number; commandId?: string }
  | {
      type: "stop-completed";
      atEpochMs?: number;
      issue?: CaptureIssue;
      pausedDurationMs?: number;
    }
  | { type: "recover"; atEpochMs: number; issue: CaptureIssue }
  | { type: "failed"; issue: CaptureIssue };

const ACTIVE_STATUSES = new Set<RecordingSession["status"]>([
  "PREPARING",
  "RECORDING",
  "DEGRADED",
  "STOPPING",
]);

function appendIssue(
  quality: QualitySummary,
  nextIssue: CaptureIssue
): QualitySummary {
  const duplicate = quality.issues.some(
    (item) => item.code === nextIssue.code && item.message === nextIssue.message
  );
  return {
    ...quality,
    overall: "partial",
    issues: duplicate ? quality.issues : [...quality.issues, nextIssue],
  };
}

function stoppedTimeline(
  session: RecordingSession,
  stoppedAtEpochMs: number,
  pausedDurationMs?: number
): RecordingSession["timeline"] {
  const startedAt =
    session.timeline.startedAtEpochMs ?? session.timeline.createdAtEpochMs;
  const openPauseDelta =
    session.timeline.isPaused && session.timeline.pausedAtEpochMs != null
      ? Math.max(0, stoppedAtEpochMs - session.timeline.pausedAtEpochMs)
      : 0;
  const paused = Math.max(
    pausedDurationMs ?? 0,
    (session.timeline.pausedDurationMs ?? 0) + openPauseDelta
  );
  return {
    ...session.timeline,
    stoppedAtEpochMs,
    pausedDurationMs: paused,
    isPaused: false,
    pausedAtEpochMs: undefined,
    durationMs: Math.max(0, stoppedAtEpochMs - startedAt - paused),
  };
}

/**
 * 录制会话状态机的核心 Reducer 函数。
 * 接收当前会话状态和一个领域事件，纯函数地计算出下一个状态。
 *
 * @param session 当前的录制会话状态
 * @param event 触发的状态跃迁事件
 * @returns 演进后的新录制会话状态
 */
export function applySessionEvent(
  session: RecordingSession,
  event: RecordingSessionEvent
): RecordingSession {
  switch (event.type) {
    case "started": {
      if (session.status !== "PREPARING" && session.status !== "DEGRADED")
        return session;
      const quality = (event.issues ?? []).reduce(appendIssue, session.quality);
      const degraded =
        session.status === "DEGRADED" || quality.issues.length > 0;
      return {
        ...session,
        status: degraded ? "DEGRADED" : "RECORDING",
        timeline: {
          ...session.timeline,
          startedAtEpochMs:
            session.timeline.startedAtEpochMs ?? event.atEpochMs,
        },
        quality,
      };
    }

    case "paused": {
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      if (session.timeline.isPaused) return session;
      return {
        ...session,
        timeline: {
          ...session.timeline,
          isPaused: true,
          pausedAtEpochMs: event.atEpochMs,
          pausedDurationMs: Math.max(
            session.timeline.pausedDurationMs ?? 0,
            event.pausedDurationMs ?? 0
          ),
        },
      };
    }

    case "resumed": {
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      if (!session.timeline.isPaused) return session;
      const prevPaused = session.timeline.pausedDurationMs ?? 0;
      const elapsedPause =
        session.timeline.pausedAtEpochMs != null
          ? Math.max(0, event.atEpochMs - session.timeline.pausedAtEpochMs)
          : 0;
      return {
        ...session,
        timeline: {
          ...session.timeline,
          isPaused: false,
          pausedAtEpochMs: undefined,
          pausedDurationMs: Math.max(
            prevPaused + elapsedPause,
            event.pausedDurationMs ?? 0
          ),
        },
      };
    }

    case "capture-issue":
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      return {
        ...session,
        status:
          session.status === "PREPARING" || session.status === "RECORDING"
            ? "DEGRADED"
            : session.status,
        quality: appendIssue(session.quality, event.issue),
      };

    case "quality-delta": {
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      const quality = { ...session.quality };
      for (const [key, delta] of Object.entries(event.delta) as Array<
        [keyof QualityCounters, number | undefined]
      >) {
        if (delta != null)
          quality[key] = Math.max(0, (quality[key] ?? 0) + delta);
      }
      return { ...session, quality };
    }

    case "quality-snapshot":
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      return { ...session, quality: { ...session.quality, ...event.counts } };

    case "stop-requested":
      if (session.status === "STOPPING") {
        if (!event.commandId || session.commandIds?.stop === event.commandId)
          return session;
        if (session.commandIds?.stop) return session;
        return {
          ...session,
          commandIds: session.commandIds
            ? { ...session.commandIds, stop: event.commandId }
            : undefined,
        };
      }
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      return {
        ...session,
        status: "STOPPING",
        timeline: {
          ...session.timeline,
          stoppedAtEpochMs: event.atEpochMs,
        },
        commandIds: session.commandIds
          ? {
              ...session.commandIds,
              stop: event.commandId ?? session.commandIds.stop,
            }
          : undefined,
      };

    case "stop-completed": {
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      const stoppedAt =
        event.atEpochMs ?? session.timeline.stoppedAtEpochMs ?? Date.now();
      return {
        ...session,
        status: "PREVIEW_READY",
        timeline: stoppedTimeline(session, stoppedAt, event.pausedDurationMs),
        quality: event.issue
          ? appendIssue(session.quality, event.issue)
          : session.quality,
      };
    }

    case "recover":
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      return {
        ...session,
        status: "PREVIEW_READY",
        timeline: stoppedTimeline(session, event.atEpochMs),
        quality: appendIssue(session.quality, event.issue),
      };

    case "failed":
      if (!ACTIVE_STATUSES.has(session.status)) return session;
      return {
        ...session,
        status: "FAILED",
        error: event.issue,
        quality: {
          ...appendIssue(session.quality, event.issue),
          overall: "failed",
        },
      };
  }
}
