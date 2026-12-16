import type {
  InteractionRecord,
  IssueScene,
  RecordingSession,
  TabFocusEvent,
  VideoPausedInterval,
} from "../shared/protocol";

export type SkipSceneLike = IssueScene | { scene: IssueScene };

export type SecondaryTabSnapshotView = {
  tabId?: number;
  url: string;
  title: string;
  screenshotUrl?: string;
  interactionId?: string;
  stepIndex?: number;
};

type SecondarySeg = {
  startMs: number;
  endMs: number;
  tabId?: number;
  url: string;
  title: string;
  shotIdx: number[];
  anyIdx: number[];
};

export type CompiledTimeline = {
  readonly originMs: number;
  readonly totalDurationSec: number;
  readonly totalVideoSec: number;
  readonly totalPausedMs: number;
  readonly isSingleTab: boolean;
  readonly hasSecondaryTabs: boolean;
  readonly skipIntervals: ReadonlyArray<{ startSec: number; endSec: number }>;
  toVideoSec(epochMs: number): number;
  toEpochMs(videoSec: number): number;
  isPausedAt(epochMs: number): boolean;
  nextPauseStartAfter(epochMs: number): number | undefined;
  activeInteractionIdAt(epochMs: number): string | undefined;
  secondaryViewAt(
    epochMs: number,
    preferred?: {
      interaction?: InteractionRecord;
      screenshotRecord?: InteractionRecord;
    }
  ): SecondaryTabSnapshotView | undefined;
};

const safeOrigin = (url?: string): string | undefined => {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
};

/** 通用二分：返回最后一个满足 at(i) <= x 的索引，不存在返回 -1。 */
function upperBound(len: number, at: (i: number) => number, x: number): number {
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (at(mid) <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export const isSingleTabVideoSession = (
  session?: RecordingSession
): session is RecordingSession =>
  Boolean(
    session &&
    (session.captureSource ?? session.options?.captureSource ?? "tab") === "tab"
  );

export const getSessionOriginEpochMs = (
  session?: RecordingSession
): number | undefined =>
  session?.timeline.startedAtEpochMs ?? session?.timeline.createdAtEpochMs;

/** 一次性编译不可变会话时间轴（O(N log N)）；所有 60fps 帧内查询均为 O(log N) 零堆分配。 */
export function compileSessionTimeline(
  session: RecordingSession | undefined,
  interactions: readonly InteractionRecord[],
  issueScenes: readonly SkipSceneLike[] = [],
  videoDurationSec = 0
): CompiledTimeline {
  const originMs = getSessionOriginEpochMs(session) ?? 0;
  const singleTab = isSingleTabVideoSession(session);
  const primaryTabId = session?.target.tabId;

  // 1. 交互时间索引
  const n = interactions.length;
  const intTimes = new Float64Array(n);
  const intIds = new Array<string>(n);
  const idxById = new Map<string, number>();
  let maxEventMs = originMs;
  for (let i = 0; i < n; i += 1) {
    const it = interactions[i];
    intTimes[i] = it.createdAt;
    intIds[i] = it.id;
    idxById.set(it.id, i);
    if (it.createdAt > maxEventMs) maxEventMs = it.createdAt;
  }

  // 2. 合并真实视频暂停区间并构建前缀和
  const pauses: VideoPausedInterval[] = [];
  for (const seg of [...(session?.timeline.videoPausedIntervals ?? [])].sort(
    (a, b) => a.startMs - b.startMs
  )) {
    const s = Math.max(originMs, seg.startMs);
    if (seg.endMs <= s) continue;
    if (seg.endMs > maxEventMs) maxEventMs = seg.endMs;
    const last = pauses[pauses.length - 1];
    if (last && s <= last.endMs) last.endMs = Math.max(last.endMs, seg.endMs);
    else pauses.push({ startMs: s, endMs: seg.endMs });
  }
  const pLen = pauses.length;
  const pStarts = new Float64Array(pLen);
  const pEnds = new Float64Array(pLen);
  const pPrefix = new Float64Array(pLen + 1);
  const pVideoSec = new Float64Array(pLen);
  for (let i = 0; i < pLen; i += 1) {
    pStarts[i] = pauses[i].startMs;
    pEnds[i] = pauses[i].endMs;
    pVideoSec[i] = Math.max(0, (pStarts[i] - originMs - pPrefix[i]) / 1000);
    pPrefix[i + 1] = pPrefix[i] + (pEnds[i] - pStarts[i]);
  }
  const totalPausedMs = pPrefix[pLen];

  // 3. 统一总时长与有效录像时长（绝对墙钟跨度扣减 totalPausedMs，根治手动暂停双扣与离线 Infinity）
  const wallEndMs = Math.max(
    maxEventMs,
    session?.timeline.stoppedAtEpochMs ?? 0,
    originMs + (session?.timeline.durationMs ?? 0)
  );
  const wallSpanMs = Math.max(0, wallEndMs - originMs);
  const finiteVideo =
    videoDurationSec > 0 && isFinite(videoDurationSec) ? videoDurationSec : 0;
  const totalDurationSec = Math.max(wallSpanMs / 1000, finiteVideo);
  const totalVideoSec =
    Math.max(
      0,
      pLen > 0
        ? wallSpanMs - totalPausedMs
        : (session?.timeline.durationMs ?? wallSpanMs)
    ) / 1000;

  // 4. 一次预判每条交互的主/副归属（兼容无 tabId/tabFocusTimeline 的历史旧包）
  const secTargets = singleTab
    ? (session?.targets ?? []).filter((t) => t.tabId !== primaryTabId)
    : [];
  const priUrls = new Set(
    [
      session?.target.initialUrl,
      ...(session?.targets ?? [])
        .filter((t) => t.tabId === primaryTabId)
        .map((t) => t.url),
    ].filter((u): u is string => Boolean(u))
  );
  const priOrigins = new Set([...priUrls].map(safeOrigin).filter(Boolean));
  const secUrls = new Set(secTargets.map((t) => t.url).filter(Boolean));
  const secOrigins = new Set(
    secTargets.map((t) => safeOrigin(t.url)).filter(Boolean)
  );
  const rawFocus = session?.tabFocusTimeline?.length
    ? [...session.tabFocusTimeline].sort((a, b) => a.atEpochMs - b.atEpochMs)
    : undefined;

  const isSecInteraction = (it: InteractionRecord): boolean => {
    if (!singleTab || primaryTabId == null) return false;
    if (typeof it.page?.tabId === "number")
      return it.page.tabId !== primaryTabId;
    if (rawFocus) {
      const fi = upperBound(
        rawFocus.length,
        (i) => rawFocus[i].atEpochMs,
        it.createdAt
      );
      if (fi >= 0) return rawFocus[fi].tabId !== primaryTabId;
    }
    const url = it.page?.url;
    if (!secTargets.length || !url || priUrls.has(url)) return false;
    if (secUrls.has(url)) return true;
    const o = safeOrigin(url);
    return Boolean(o && !priOrigins.has(o) && secOrigins.has(o));
  };

  const intIsSec = new Uint8Array(n);
  for (let i = 0; i < n; i += 1)
    if (isSecInteraction(interactions[i])) intIsSec[i] = 1;

  // 5. 构建有序副标签页分段表并一次性归桶
  const secSegs: SecondarySeg[] = [];
  if (
    singleTab &&
    primaryTabId != null &&
    (rawFocus?.length || secTargets.length)
  ) {
    const timeline: TabFocusEvent[] =
      rawFocus ??
      (() => {
        const evs: TabFocusEvent[] = [];
        for (const t of secTargets) {
          if (typeof t.addedAtEpochMs === "number") {
            evs.push({
              tabId: t.tabId,
              atEpochMs: t.addedAtEpochMs,
              url: t.url,
              title: t.title,
            });
          }
        }
        for (let i = 0; i < n; i += 1) {
          const it = interactions[i];
          const isSec = intIsSec[i] === 1;
          const hit = isSec
            ? secTargets.find(
                (t) =>
                  t.url === it.page?.url ||
                  (safeOrigin(t.url) &&
                    safeOrigin(t.url) === safeOrigin(it.page?.url))
              )
            : undefined;
          evs.push({
            tabId: isSec ? (it.page?.tabId ?? hit?.tabId ?? -1) : primaryTabId,
            atEpochMs: it.createdAt,
            url: it.page?.url,
            title: it.page?.title,
          });
        }
        evs.sort((a, b) => a.atEpochMs - b.atEpochMs);
        return evs.filter((ev, idx, arr) => {
          const prev = arr[idx - 1];
          return !(
            prev &&
            prev.tabId === ev.tabId &&
            (prev.tabId === primaryTabId || !ev.url || prev.url === ev.url)
          );
        });
      })();

    for (let i = 0; i < timeline.length; i += 1) {
      const cur = timeline[i];
      if (cur.tabId === primaryTabId) continue;
      const startMs = Math.max(originMs, cur.atEpochMs);
      const endMs = Math.max(
        startMs,
        timeline[i + 1]
          ? Math.min(wallEndMs, timeline[i + 1].atEpochMs)
          : wallEndMs
      );
      if (endMs <= startMs) continue;
      const fb = secTargets.find(
        (t) => t.tabId === cur.tabId || (cur.url && t.url === cur.url)
      );
      secSegs.push({
        startMs,
        endMs,
        tabId: cur.tabId >= 0 ? cur.tabId : fb?.tabId,
        url: cur.url ?? fb?.url ?? "",
        title: cur.title ?? fb?.title ?? "",
        shotIdx: [],
        anyIdx: [],
      });
    }

    for (let i = 0; i < n; i += 1) {
      if (intIsSec[i] !== 1) continue;
      const it = interactions[i];
      const itOrigin = safeOrigin(it.page?.url);
      for (const seg of secSegs) {
        if (it.createdAt < seg.startMs - 500 || it.createdAt > seg.endMs + 500)
          continue;
        const ok =
          seg.tabId != null && it.page?.tabId != null
            ? seg.tabId === it.page.tabId
            : !seg.url ||
              !it.page?.url ||
              seg.url === it.page.url ||
              safeOrigin(seg.url) === itOrigin;
        if (!ok) continue;
        seg.anyIdx.push(i);
        if (it.screenshot?.dataUrl) seg.shotIdx.push(i);
      }
    }
  }

  // 6. 批注跳过区间
  const skipIntervals = issueScenes.flatMap((item) => {
    const s =
      ("scene" in item ? item.scene : item).selectionStartedAtEpochMs ??
      ("scene" in item ? item.scene : item).observedAtEpochMs;
    const e = ("scene" in item ? item.scene : item).committedAtEpochMs;
    return s && e && e > s
      ? [
          {
            startSec: Math.max(0, (s - originMs) / 1000),
            endSec: Math.max(0, (e - originMs) / 1000),
          },
        ]
      : [];
  });

  const pickAt = (arr: number[], epochMs: number) => {
    if (!arr.length) return -1;
    const pos = upperBound(arr.length, (i) => intTimes[arr[i]], epochMs);
    return pos >= 0 ? arr[pos] : arr[0];
  };

  return {
    originMs,
    totalDurationSec,
    totalVideoSec,
    totalPausedMs,
    isSingleTab: singleTab,
    hasSecondaryTabs: secSegs.length > 0,
    skipIntervals,
    toVideoSec(epochMs) {
      if (epochMs <= originMs) return 0;
      if (!pLen) return (epochMs - originMs) / 1000;
      const i = upperBound(pLen, (k) => pStarts[k], epochMs);
      const paused =
        i < 0
          ? 0
          : pPrefix[i] + Math.min(epochMs - pStarts[i], pEnds[i] - pStarts[i]);
      return Math.max(0, (epochMs - originMs - paused) / 1000);
    },
    toEpochMs(videoSec) {
      const v = Math.max(0, videoSec);
      if (!pLen) return originMs + v * 1000;
      const i = upperBound(pLen, (k) => pVideoSec[k], v);
      return originMs + v * 1000 + (i < 0 ? 0 : pPrefix[i + 1]);
    },
    isPausedAt(epochMs) {
      if (!pLen) return false;
      const i = upperBound(pLen, (k) => pStarts[k], epochMs);
      return i >= 0 && epochMs < pEnds[i];
    },
    nextPauseStartAfter(epochMs) {
      if (!pLen) return undefined;
      const next = upperBound(pLen, (k) => pStarts[k], epochMs) + 1;
      return next < pLen ? pStarts[next] : undefined;
    },
    activeInteractionIdAt(epochMs) {
      if (!n) return undefined;
      const i = upperBound(n, (k) => intTimes[k], epochMs + 150);
      return i >= 0 ? intIds[i] : undefined;
    },
    secondaryViewAt(epochMs, preferred) {
      if (!singleTab) return undefined;
      if (preferred?.interaction) {
        const it = preferred.interaction;
        const idx = idxById.get(it.id);
        if (!(idx != null ? intIsSec[idx] === 1 : isSecInteraction(it)))
          return undefined;
        return {
          tabId: it.page?.tabId,
          url: it.page?.url ?? "",
          title: it.page?.title ?? "",
          screenshotUrl:
            preferred.screenshotRecord?.screenshot?.dataUrl ||
            it.screenshot?.dataUrl ||
            undefined,
          interactionId: it.id,
          stepIndex: idx != null ? idx + 1 : undefined,
        };
      }
      if (!secSegs.length) return undefined;
      const si = upperBound(secSegs.length, (k) => secSegs[k].startMs, epochMs);
      if (si < 0 || epochMs > secSegs[si].endMs) return undefined;
      const seg = secSegs[si];
      const idx = seg.shotIdx.length
        ? pickAt(seg.shotIdx, epochMs)
        : pickAt(seg.anyIdx, epochMs);
      const picked = idx >= 0 ? interactions[idx] : undefined;
      return {
        tabId: picked?.page?.tabId ?? seg.tabId,
        url: picked?.page?.url ?? seg.url,
        title: picked?.page?.title ?? seg.title,
        screenshotUrl: picked?.screenshot?.dataUrl || undefined,
        interactionId: picked?.id,
        stepIndex: idx >= 0 ? idx + 1 : undefined,
      };
    },
  };
}

export const getSessionWallSpanMs = (
  session: RecordingSession | undefined,
  interactions: readonly InteractionRecord[] = []
): number => {
  if (!session) return 0;
  return Math.round(
    compileSessionTimeline(session, interactions).totalDurationSec * 1000
  );
};

export const getEffectiveVideoDurationMs = (
  session: RecordingSession | undefined,
  interactions: readonly InteractionRecord[] = []
): number =>
  Math.round(
    compileSessionTimeline(session, interactions).totalVideoSec * 1000
  );

export const epochMsToVideoSec = (
  session: RecordingSession | undefined,
  epochMs: number
): number => compileSessionTimeline(session, []).toVideoSec(epochMs);
