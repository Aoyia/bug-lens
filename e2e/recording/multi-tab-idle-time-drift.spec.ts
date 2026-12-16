import { test, expect } from "../fixtures/extension.ts";

type TabFocusPoint = {
  tabId: number;
  atEpochMs: number;
};

type VideoPausedInterval = {
  startMs: number;
  endMs: number;
};

type SecondaryTabVideoLeakStats = {
  vidOnPrimaryMs: number;
  vidOnSecondaryMs: number;
  totalPausedVideoMs: number;
  activeVideoMs: number;
};

const reproStartedAtEpochMs = Date.now();

function logReproStep(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[REPRO_STEP][${new Date().toISOString()}][+${
      Date.now() - reproStartedAtEpochMs
    }ms] ${message}${suffix}`
  );
}

function parseMmSsValues(text: string): number[] {
  const values: number[] = [];
  const clockPattern = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})/g;
  for (const match of text.matchAll(clockPattern)) {
    const hours = match[1] === undefined ? 0 : Number(match[1]);
    const minutes = Number(match[2]);
    const seconds = Number(match[3]);
    if (
      !Number.isFinite(hours) ||
      !Number.isFinite(minutes) ||
      !Number.isFinite(seconds) ||
      seconds >= 60 ||
      (match[1] !== undefined && minutes >= 60)
    ) {
      continue;
    }
    values.push(hours * 3_600 + minutes * 60 + seconds);
  }
  return values;
}

function parseMmSsToSec(text: string): number | undefined {
  return parseMmSsValues(text)[0];
}

function parseLastMmSsToSec(text: string): number | undefined {
  const values = parseMmSsValues(text);
  return values.at(-1);
}

function parsePreviewMetaSeconds(metaText: string): number | undefined {
  const durationMatches = [
    ...metaText.matchAll(/(\d+)\s*(?:seconds?|secs?|s|秒)(?![\p{L}\p{N}])/giu),
  ];
  const lastMatch = durationMatches.at(-1);
  if (!lastMatch) return undefined;
  const seconds = Number(lastMatch[1]);
  return Number.isFinite(seconds) ? seconds : undefined;
}

function computeSecondaryTabVideoLeakMs(params: {
  startedAtEpochMs: number;
  stoppedAtEpochMs: number;
  primaryTabId: number;
  tabFocusTimeline: TabFocusPoint[];
  videoPausedIntervals: VideoPausedInterval[];
}): SecondaryTabVideoLeakStats {
  const {
    startedAtEpochMs,
    stoppedAtEpochMs,
    primaryTabId,
    tabFocusTimeline,
    videoPausedIntervals,
  } = params;

  if (stoppedAtEpochMs <= startedAtEpochMs) {
    return {
      vidOnPrimaryMs: 0,
      vidOnSecondaryMs: 0,
      totalPausedVideoMs: 0,
      activeVideoMs: 0,
    };
  }

  const sortedPauses = videoPausedIntervals
    .map((interval) => ({
      startMs: Math.max(startedAtEpochMs, interval.startMs),
      endMs: Math.min(stoppedAtEpochMs, interval.endMs),
    }))
    .filter((interval) => interval.endMs > interval.startMs)
    .sort((left, right) => left.startMs - right.startMs);

  const mergedPauses: VideoPausedInterval[] = [];
  for (const interval of sortedPauses) {
    const previous = mergedPauses.at(-1);
    if (previous && interval.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, interval.endMs);
    } else {
      mergedPauses.push({ ...interval });
    }
  }

  const activeSpans: VideoPausedInterval[] = [];
  let activeCursor = startedAtEpochMs;
  for (const pause of mergedPauses) {
    if (pause.startMs > activeCursor) {
      activeSpans.push({ startMs: activeCursor, endMs: pause.startMs });
    }
    activeCursor = Math.max(activeCursor, pause.endMs);
  }
  if (activeCursor < stoppedAtEpochMs) {
    activeSpans.push({
      startMs: activeCursor,
      endMs: stoppedAtEpochMs,
    });
  }

  const sortedFocus = [...tabFocusTimeline].sort(
    (left, right) => left.atEpochMs - right.atEpochMs
  );
  const tabAt = (epochMs: number): number => {
    let activeTabId = primaryTabId;
    for (const event of sortedFocus) {
      if (event.atEpochMs > epochMs) break;
      activeTabId = event.tabId;
    }
    return activeTabId;
  };

  let vidOnPrimaryMs = 0;
  let vidOnSecondaryMs = 0;
  for (const span of activeSpans) {
    const splitPoints = [
      span.startMs,
      ...sortedFocus
        .map((event) => event.atEpochMs)
        .filter(
          (atEpochMs) => atEpochMs > span.startMs && atEpochMs < span.endMs
        ),
      span.endMs,
    ].sort((left, right) => left - right);

    for (let index = 0; index < splitPoints.length - 1; index += 1) {
      const startMs = splitPoints[index]!;
      const endMs = splitPoints[index + 1]!;
      if (endMs <= startMs) continue;
      const durationMs = endMs - startMs;
      if (tabAt((startMs + endMs) / 2) === primaryTabId) {
        vidOnPrimaryMs += durationMs;
      } else {
        vidOnSecondaryMs += durationMs;
      }
    }
  }

  return {
    vidOnPrimaryMs,
    vidOnSecondaryMs,
    totalPausedVideoMs: mergedPauses.reduce(
      (total, interval) => total + interval.endMs - interval.startMs,
      0
    ),
    activeVideoMs: activeSpans.reduce(
      (total, interval) => total + interval.endMs - interval.startMs,
      0
    ),
  };
}

test("REPRO-TIMEDRIFT-001 @slow: multi-tab switch + real 30s idle pause/resume leaks background video and desyncs timers & duration", async ({
  context,
  openActionPopup,
  openPreviewPage,
  mediaProbe,
  serviceWorker,
  serverUrl,
}) => {
  test.setTimeout(120_000);

  logReproStep("Starting primary tab recording journey");
  const tab1Page = context.pages()[0] ?? (await context.newPage());
  const adminUrl = serverUrl.replace("mock-page.html", "admin-page.html");
  await tab1Page.goto(adminUrl);
  await tab1Page.bringToFront();

  const startPopup = await openActionPopup(tab1Page);
  await startPopup.waitForSelector('[data-testid="record-panel"]');
  const tab1Id = await startPopup.evaluate<number | undefined>(
    "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
  );
  expect(tab1Id, "Primary tab id must be resolvable").toBeTruthy();

  await startPopup.click('[data-testid="start-recording-btn"]');
  await startPopup.dispose();
  await tab1Page.bringToFront();
  logReproStep("Recording start requested from primary tab", {
    primaryTabId: tab1Id,
  });

  const session = await mediaProbe.waitForSession(tab1Id!, 10_000);
  await mediaProbe.waitForActive(session.id, tab1Id!, 10_000);
  await tab1Page.bringToFront();
  await mediaProbe.waitForMediaChunkCountGreaterThan(session.id, 1, 8_000);

  const primaryClickButton = tab1Page.locator('[data-testid="test-click-btn"]');
  await expect(primaryClickButton).toBeVisible({ timeout: 5_000 });
  await primaryClickButton.click();
  await tab1Page.waitForTimeout(1_500);
  logReproStep("Primary tab interaction persisted", {
    sessionId: session.id,
  });

  const tab2Page = await context.newPage();
  const clientUrl = serverUrl.replace("mock-page.html", "client-page.html");
  await tab2Page.goto(clientUrl);
  await tab2Page.bringToFront();
  await expect(tab2Page.locator("#__wbr_stop_btn__")).toBeVisible({
    timeout: 8_000,
  });

  const tab2ClickButton = tab2Page.locator('[data-testid="test-click-btn"]');
  await expect(tab2ClickButton).toBeVisible({ timeout: 5_000 });
  await tab2ClickButton.click();
  await tab2Page.waitForTimeout(1_500);

  const tab2Id = await serviceWorker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url?.includes(url))?.id;
  }, "client-page.html");
  expect(tab2Id, "Secondary tab id must be resolvable").toBeTruthy();

  const [chunksAfterSwitch, bytesAfterSwitch] = await Promise.all([
    mediaProbe.mediaChunkCount(session.id),
    mediaProbe.mediaTotalBytes(session.id),
  ]);
  logReproStep("Secondary tab mounted and baseline captured", {
    primaryTabId: tab1Id,
    secondaryTabId: tab2Id,
    chunksAfterSwitch,
    bytesAfterSwitch,
  });

  logReproStep("Waiting for secondary tab's real 30s inactivity timeout");
  const idleTag = tab2Page.locator("[data-wbr-rec-tag]");
  await expect(idleTag).toHaveText(
    /(闲置已暂停|Idle paused|Paused \(Idle\))/i,
    { timeout: 38_000 }
  );
  await tab2Page.waitForTimeout(4_500);

  const [chunksWhileIdle, bytesWhileIdle] = await Promise.all([
    mediaProbe.mediaChunkCount(session.id),
    mediaProbe.mediaTotalBytes(session.id),
  ]);
  logReproStep("Secondary tab idle pause observed for more than 4s", {
    chunksWhileIdle,
    bytesWhileIdle,
    incrementalChunks: chunksWhileIdle - chunksAfterSwitch,
    incrementalBytes: bytesWhileIdle - bytesAfterSwitch,
  });

  logReproStep("Waking secondary tab with real pointer activity");
  await tab2Page.mouse.move(140, 140);
  await tab2ClickButton.click();
  await expect(tab2Page.locator(".__wbr_dot")).toHaveCSS(
    "background-color",
    "rgb(245, 63, 63)",
    { timeout: 5_000 }
  );
  await tab2Page.waitForTimeout(2_000);
  await tab2ClickButton.click();
  await tab2Page.waitForTimeout(2_500);

  const [
    chunksAfterSecondaryWake,
    bytesAfterSecondaryWake,
    tab2TimerBeforeStop,
  ] = await Promise.all([
    mediaProbe.mediaChunkCount(session.id),
    mediaProbe.mediaTotalBytes(session.id),
    tab2Page
      .locator("#__wbr_timer_display__")
      .textContent()
      .then((text) => text?.trim() ?? ""),
  ]);
  logReproStep("Secondary tab wake window recorded", {
    chunksAfterSecondaryWake,
    bytesAfterSecondaryWake,
    incrementalChunksAfterWake: chunksAfterSecondaryWake - chunksWhileIdle,
    incrementalBytesAfterWake: bytesAfterSecondaryWake - bytesWhileIdle,
    tab2TimerBeforeStop,
  });

  const tab1TimerBeforeStop = await tab1Page
    .locator("#__wbr_timer_display__")
    .textContent({ timeout: 3_000 })
    .then((text) => text?.trim() ?? "")
    .catch(() => "");
  const tab1TagBeforeStop = await tab1Page
    .locator("[data-wbr-rec-tag]")
    .textContent({ timeout: 3_000 })
    .then((text) => text?.trim() ?? "")
    .catch(() => "");
  logReproStep("Captured primary tab widget while it remained in background", {
    tab1TimerBeforeStop,
    tab1TagBeforeStop,
  });

  logReproStep("Stopping recording from secondary tab");
  await tab2Page.locator("#__wbr_stop_btn__").click();
  const finalSession = await mediaProbe.waitForSessionStatus(
    session.id,
    "PREVIEW_READY",
    30_000
  );
  const fullEvidence = await mediaProbe.persistedFullEvidence(session.id);
  logReproStep("Recording reached PREVIEW_READY", {
    interactionCount: fullEvidence.interactions.length,
    mediaChunkCount: fullEvidence.mediaChunks.length,
  });

  const previewPage = await openPreviewPage(session.id, {
    waitForAutoOpenMs: 5_000,
  });
  const previewMeta = previewPage.locator("#meta");
  const previewPlayerTime = previewPage.locator("#video-time-text");
  await expect(previewMeta).toBeVisible({ timeout: 10_000 });
  await expect(previewMeta).toHaveText(/\d+\s*(?:seconds?|secs?|s|秒)/i, {
    timeout: 10_000,
  });
  await expect(previewPlayerTime).toBeVisible({ timeout: 10_000 });
  await expect(previewPlayerTime).not.toHaveText(/\/\s*00:00\s*$/, {
    timeout: 10_000,
  });

  const previewMetaText =
    (await previewMeta.innerText()).trim() ||
    (await previewMeta.getAttribute("title"))?.trim() ||
    "";
  const previewPlayerTimeText =
    (await previewPlayerTime.textContent())?.trim() ?? "";
  logReproStep("Preview durations rendered", {
    previewMetaText,
    previewPlayerTimeText,
  });

  const startedAt = finalSession.timeline.startedAtEpochMs;
  const stoppedAt = finalSession.timeline.stoppedAtEpochMs;
  if (startedAt === undefined || stoppedAt === undefined) {
    throw new Error(
      `SESSION_TIMELINE_INCOMPLETE: startedAt=${String(
        startedAt
      )} stoppedAt=${String(stoppedAt)}`
    );
  }

  const wallSpanMs = stoppedAt - startedAt;
  const timelineDurationMs = finalSession.timeline.durationMs ?? 0;
  const pausedDurationMs = finalSession.timeline.pausedDurationMs ?? 0;
  const lastInteractionEpochMs = fullEvidence.interactions.reduce(
    (latest, interaction) => Math.max(latest, interaction.createdAt ?? 0),
    0
  );
  const lastInteractionOffsetMs = lastInteractionEpochMs - startedAt;
  const leakStats = computeSecondaryTabVideoLeakMs({
    startedAtEpochMs: startedAt,
    stoppedAtEpochMs: stoppedAt,
    primaryTabId: tab1Id!,
    tabFocusTimeline: finalSession.tabFocusTimeline ?? [],
    videoPausedIntervals: finalSession.timeline.videoPausedIntervals ?? [],
  });
  const tab1TimerSec = parseMmSsToSec(tab1TimerBeforeStop);
  const tab2TimerSec = parseMmSsToSec(tab2TimerBeforeStop);
  const previewMetaSec = parsePreviewMetaSeconds(previewMetaText);
  const previewPlayerTotalSec = parseLastMmSsToSec(previewPlayerTimeText);

  const metrics = {
    test: "REPRO-TIMEDRIFT-001",
    sessionId: session.id,
    sessionStatus: finalSession.status,
    tabIds: {
      primary: tab1Id,
      secondary: tab2Id,
    },
    timeline: {
      startedAtEpochMs: startedAt,
      stoppedAtEpochMs: stoppedAt,
      wallSpanMs,
      durationMs: timelineDurationMs,
      pausedDurationMs,
      tabFocusTimeline: finalSession.tabFocusTimeline ?? [],
      videoPausedIntervals: finalSession.timeline.videoPausedIntervals ?? [],
    },
    interactions: {
      count: fullEvidence.interactions.length,
      lastInteractionEpochMs,
      lastInteractionOffsetMs,
    },
    media: {
      chunksAfterSwitch,
      bytesAfterSwitch,
      chunksWhileIdle,
      bytesWhileIdle,
      chunksAfterSecondaryWake,
      bytesAfterSecondaryWake,
      incrementalChunksWhileIdle: chunksWhileIdle - chunksAfterSwitch,
      incrementalBytesWhileIdle: bytesWhileIdle - bytesAfterSwitch,
      incrementalChunksAfterWake: chunksAfterSecondaryWake - chunksWhileIdle,
      incrementalBytesAfterWake: bytesAfterSecondaryWake - bytesWhileIdle,
    },
    leak: leakStats,
    widgets: {
      tab1TimerText: tab1TimerBeforeStop,
      tab2TimerText: tab2TimerBeforeStop,
      tab1TimerSec,
      tab2TimerSec,
      timerDivergenceSec:
        tab1TimerSec !== undefined && tab2TimerSec !== undefined
          ? Math.abs(tab1TimerSec - tab2TimerSec)
          : undefined,
      tab1TagBeforeStop,
    },
    preview: {
      metaText: previewMetaText,
      playerTimeText: previewPlayerTimeText,
      metaSec: previewMetaSec,
      playerTotalSec: previewPlayerTotalSec,
      durationDivergenceSec:
        previewMetaSec !== undefined && previewPlayerTotalSec !== undefined
          ? Math.abs(previewMetaSec - previewPlayerTotalSec)
          : undefined,
    },
    capturedAtEpochMs: Date.now(),
  };
  console.log("[REPRO_METRICS]", JSON.stringify(metrics, null, 2));

  expect
    .soft(
      chunksAfterSecondaryWake - chunksWhileIdle,
      "MediaRecorder should NOT emit new chunks after waking from idle on secondary tab"
    )
    .toBe(0);
  expect
    .soft(
      leakStats.vidOnSecondaryMs,
      "Video recorded while focus was on secondary tab should be <= 500ms"
    )
    .toBeLessThanOrEqual(500);

  expect
    .soft(
      Math.abs(timelineDurationMs - Math.max(0, wallSpanMs - pausedDurationMs)),
      "session.timeline.durationMs should accurately equal wallSpanMs - pausedDurationMs"
    )
    .toBeLessThanOrEqual(250);
  expect
    .soft(
      lastInteractionOffsetMs,
      "Latest interaction relative offset must not exceed session wallSpanMs (+250ms tolerance)"
    )
    .toBeLessThanOrEqual(wallSpanMs + 250);
  expect
    .soft(
      previewMetaSec,
      "Preview #meta primary duration must render a parsed wall-span duration"
    )
    .toBeDefined();
  if (previewMetaSec !== undefined) {
    expect
      .soft(
        lastInteractionOffsetMs / 1000,
        "Latest interaction relative offset must not exceed Preview #meta primary duration (+1.5s rounding tolerance)"
      )
      .toBeLessThanOrEqual(previewMetaSec + 1.5);
  }

  expect
    .soft(
      tab1TagBeforeStop,
      "Primary tab widget should not stay stuck on idlePaused after secondary tab resumed"
    )
    .not.toMatch(/(闲置已暂停|Idle paused|Paused \(Idle\))/i);
  if (tab1TimerSec !== undefined && tab2TimerSec !== undefined) {
    expect
      .soft(
        Math.abs(tab1TimerSec - tab2TimerSec),
        "Primary and secondary tab widget timers should stay within 2s"
      )
      .toBeLessThanOrEqual(2);
  }

  if (previewMetaSec !== undefined && previewPlayerTotalSec !== undefined) {
    expect
      .soft(
        Math.abs(previewMetaSec - previewPlayerTotalSec),
        "Preview #meta duration and player total duration should stay within 2s"
      )
      .toBeLessThanOrEqual(2);
  }
});
