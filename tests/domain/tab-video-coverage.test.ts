import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compileSessionTimeline,
  epochMsToVideoSec,
  getEffectiveVideoDurationMs,
  isSingleTabVideoSession,
} from "../../src/domain/tab-video-coverage.ts";
import type {
  InteractionRecord,
  RecordingSession,
} from "../../src/shared/protocol.ts";

const T0 = 1_796_783_762_806;
const PRIMARY_URL = "https://localhost:3721/public/zims/finder/index.html";
const FEISHU_URL = "https://zhijian.feishu.cn/base/HZ3ZbM2UVao?table=1";

const makeSession = (over?: Partial<RecordingSession>): RecordingSession => ({
  id: "sess-1",
  schemaVersion: 2,
  extensionVersion: "0.7.50",
  status: "PREVIEW_READY",
  target: {
    tabId: 100,
    windowId: 1,
    initialUrl: PRIMARY_URL,
    initialTitle: "admin",
  },
  options: {
    captureAudio: false,
    captureVideo: true,
    captureScreenshots: true,
    captureConsole: true,
    captureNetwork: true,
    captureNetworkBodies: true,
    privacyMode: "raw",
    mediaTimesliceMs: 1000,
    maxResponseBodyBytes: 10000,
    maxSessionBytes: 50000000,
    captureSource: "tab",
    autoTrackDerivedTabs: true,
  },
  timeline: {
    createdAtEpochMs: T0 - 100,
    startedAtEpochMs: T0,
    stoppedAtEpochMs: T0 + 51_270,
    durationMs: 51_270,
  },
  quality: {
    overall: "complete",
    interactionCount: 0,
    confirmedInteractionCount: 0,
    primaryScreenshotCount: 0,
    fallbackScreenshotCount: 0,
    unavailableScreenshotCount: 0,
    consoleEntryCount: 0,
    networkEntryCount: 0,
    issues: [],
  },
  nonce: "nonce-1",
  ...over,
});

const makeStep = (
  id: string,
  sec: number,
  url: string,
  opts?: { tabId?: number; title?: string; shot?: string }
): InteractionRecord => ({
  id,
  sessionId: "sess-1",
  kind: "click",
  status: "confirmed",
  createdAt: T0 + Math.round(sec * 1000),
  page: {
    url,
    title: opts?.title ?? url,
    frameId: 0,
    ...(opts?.tabId != null ? { tabId: opts.tabId } : {}),
  },
  input: { pointerType: "mouse", button: 0, isTrusted: true },
  coordinates: {
    clientX: 0,
    clientY: 0,
    pageX: 0,
    pageY: 0,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
    viewport: { width: 1440, height: 900 },
  },
  element: {
    tagName: "canvas",
    classNames: [],
    attributes: {},
    boundingBox: { x: 0, y: 0, width: 10, height: 10 },
    locators: [],
  },
  screenshot: opts?.shot
    ? { status: "captured", source: "primary", dataUrl: opts.shot }
    : { status: "unavailable" },
});

test("window 录屏模式不触发副标签页快照接管", () => {
  const session = makeSession({ captureSource: "window" });
  const step = makeStep("i-1", 20, FEISHU_URL, {
    tabId: 200,
    shot: "screenshots/step-1.jpg",
  });
  const tl = compileSessionTimeline(session, [step]);
  assert.equal(isSingleTabVideoSession(session), false);
  assert.equal(tl.hasSecondaryTabs, false);
  assert.equal(
    tl.secondaryViewAt(T0 + 20_000, { interaction: step }),
    undefined
  );
});

test("CompiledTimeline - 新包按 page.tabId 与 tabFocusTimeline 精确区分同 URL/跨站副标签页", () => {
  const session = makeSession({
    targets: [
      {
        tabId: 100,
        url: PRIMARY_URL,
        title: "admin",
        isPrimary: true,
        addedAtEpochMs: T0,
      },
      {
        tabId: 200,
        url: PRIMARY_URL,
        title: "admin-2",
        isPrimary: false,
        addedAtEpochMs: T0 + 10_000,
      },
      {
        tabId: 300,
        url: FEISHU_URL,
        title: "飞书",
        isPrimary: false,
        addedAtEpochMs: T0 + 30_000,
      },
    ],
    tabFocusTimeline: [
      { tabId: 100, atEpochMs: T0, url: PRIMARY_URL, title: "admin" },
      {
        tabId: 200,
        atEpochMs: T0 + 10_000,
        url: PRIMARY_URL,
        title: "admin-2",
      },
      { tabId: 100, atEpochMs: T0 + 20_000, url: PRIMARY_URL, title: "admin" },
      { tabId: 300, atEpochMs: T0 + 30_000, url: FEISHU_URL, title: "飞书" },
    ],
  });
  const s1 = makeStep("p1", 5, PRIMARY_URL, {
    tabId: 100,
    shot: "screenshots/step-1.jpg",
  });
  const s2 = makeStep("s1", 12, PRIMARY_URL, {
    tabId: 200,
    shot: "screenshots/step-2.jpg",
  });
  const s3 = makeStep("s2", 41.7, FEISHU_URL, {
    tabId: 300,
    title: "飞书",
    shot: "screenshots/step-3.jpg",
  });
  const tl = compileSessionTimeline(session, [s1, s2, s3]);

  assert.equal(tl.hasSecondaryTabs, true);
  assert.equal(tl.secondaryViewAt(T0 + 25_000), undefined);
  assert.equal(
    tl.secondaryViewAt(T0 + 42_000)?.screenshotUrl,
    "screenshots/step-3.jpg"
  );
  assert.equal(tl.secondaryViewAt(T0 + 5_000, { interaction: s1 }), undefined);
  assert.equal(
    tl.secondaryViewAt(T0 + 12_000, { interaction: s2 })?.screenshotUrl,
    "screenshots/step-2.jpg"
  );
});

test("CompiledTimeline - 历史旧包（无 tabId/tabFocusTimeline）按 targets/URL 兜底识别副标签页", () => {
  const session = makeSession({
    targets: [
      {
        tabId: 100,
        url: PRIMARY_URL,
        title: "admin",
        isPrimary: true,
        addedAtEpochMs: T0,
      },
      {
        tabId: 90,
        url: FEISHU_URL,
        title: "飞书",
        isPrimary: false,
        addedAtEpochMs: T0 + 39_740,
      },
    ],
  });
  const p = makeStep("l1", 5, PRIMARY_URL, { shot: "screenshots/step-1.jpg" });
  const f = makeStep("l2", 41.74, FEISHU_URL, {
    title: "飞书",
    shot: "screenshots/step-28.jpg",
  });
  const tl = compileSessionTimeline(session, [p, f]);

  assert.equal(
    tl.secondaryViewAt(f.createdAt, { interaction: f })?.screenshotUrl,
    "screenshots/step-28.jpg"
  );
  assert.equal(
    tl.secondaryViewAt(T0 + 42_000)?.screenshotUrl,
    "screenshots/step-28.jpg"
  );
  assert.equal(tl.secondaryViewAt(T0 + 5_000), undefined);
});

test("CompiledTimeline - 多段暂停双向 O(log P) 映射、离线 Infinity 兜底与消除手动暂停双扣", () => {
  // 场景：总墙钟 60s，含手动暂停 15s (timeline.durationMs = 45s) + 切页自动暂停 20s，
  // videoPausedIntervals 已完整涵盖两者共 35s -> 真实有效录像必须精确等于 25s（绝非 45-35=10s 双扣！）
  const session = makeSession({
    timeline: {
      createdAtEpochMs: T0 - 100,
      startedAtEpochMs: T0,
      stoppedAtEpochMs: T0 + 60_000,
      pausedDurationMs: 15_000,
      durationMs: 45_000,
      videoPausedIntervals: [
        { startMs: T0 + 10_000, endMs: T0 + 30_000 }, // 切页自动暂停 20s
        { startMs: T0 + 40_000, endMs: T0 + 55_000 }, // 手动暂停 15s
      ],
    },
  });
  const steps = [
    makeStep("step-a", 3, PRIMARY_URL),
    makeStep("step-b", 14, FEISHU_URL),
    makeStep("step-c", 36, PRIMARY_URL),
  ];

  // 模拟离线 WebM 加载时浏览器报 duration === Infinity
  const tl = compileSessionTimeline(
    session,
    steps,
    [],
    Number.POSITIVE_INFINITY
  );

  assert.equal(tl.totalPausedMs, 35_000);
  assert.equal(tl.totalDurationSec, 60);
  assert.equal(tl.totalVideoSec, 25);
  assert.equal(getEffectiveVideoDurationMs(session, steps), 25_000);

  // 正反向精确互逆
  assert.equal(tl.toVideoSec(T0 + 5_000), 5);
  assert.equal(tl.toEpochMs(5), T0 + 5_000);
  assert.equal(tl.toVideoSec(T0 + 22_000), 10);
  assert.equal(tl.toVideoSec(T0 + 35_000), 15);
  assert.equal(tl.toEpochMs(15), T0 + 35_000);
  assert.equal(tl.toVideoSec(T0 + 58_000), 23);
  assert.equal(tl.toEpochMs(23), T0 + 58_000);
  assert.equal(epochMsToVideoSec(session, T0 + 58_000), 23);

  // 暂停区间判定与交互二分定位
  assert.equal(tl.isPausedAt(T0 + 15_000), true);
  assert.equal(tl.isPausedAt(T0 + 35_000), false);
  assert.equal(tl.nextPauseStartAfter(T0 + 5_000), T0 + 10_000);
  assert.equal(tl.nextPauseStartAfter(T0 + 35_000), T0 + 40_000);
  assert.equal(tl.activeInteractionIdAt(T0 + 1_000), undefined);
  assert.equal(tl.activeInteractionIdAt(T0 + 14_000), "step-b");
  assert.equal(tl.activeInteractionIdAt(T0 + 40_000), "step-c");
});
