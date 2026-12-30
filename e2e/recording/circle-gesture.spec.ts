import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, safeUrlForLog } from "../fixtures/extension.ts";
import type { CdpPopup } from "../fixtures/cdp-popup.ts";
import type { MediaProbe } from "../fixtures/media-probe.ts";

type DrawMouseCircleOptions = {
  rx?: number;
  ry?: number;
  turns?: number;
  steps?: number;
  durationMs?: number;
  holdButton?: boolean;
};

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E][${new Date().toISOString()}] ${message}${suffix}`
  );
}

function watchBrowserConsole(context: BrowserContext): void {
  context.on("console", (message) => {
    logE2e(`Browser console.${message.type()}`, {
      url: safeUrlForLog(message.page()?.url()) ?? "extension-worker-or-popup",
    });
  });
}

async function waitForPopupChecked(
  popup: CdpPopup,
  selector: string,
  expected: boolean,
  timeoutMs = 2_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const checked = await popup.evaluate<boolean>(
      `Boolean(document.querySelector(${JSON.stringify(selector)})?.checked)`
    );
    if (checked === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const actual = await popup.evaluate<boolean>(
    `Boolean(document.querySelector(${JSON.stringify(selector)})?.checked)`
  );
  throw new Error(
    `ACTION_POPUP_CHECKBOX_TIMEOUT: ${selector} expected=${expected} actual=${actual}`
  );
}

async function drawMouseCircle(
  page: Page,
  cx: number,
  cy: number,
  options: DrawMouseCircleOptions = {}
): Promise<void> {
  const rx = options.rx ?? 72;
  const ry = options.ry ?? 72;
  const turns = options.turns ?? 1.75;
  const steps = options.steps ?? 70;
  const durationMs = options.durationMs ?? 900;
  const holdButton = options.holdButton ?? false;

  if (steps < 1 || durationMs < 1) {
    throw new Error("drawMouseCircle requires positive steps and durationMs");
  }

  await page.mouse.move(cx + rx, cy);
  await page.waitForTimeout(30);
  if (holdButton) await page.mouse.down();

  const startedAt = Date.now();
  try {
    for (let i = 1; i <= steps; i += 1) {
      const nextMoveAt = startedAt + Math.round((durationMs * i) / steps);
      const remainingMs = nextMoveAt - Date.now();
      await page.waitForTimeout(Math.max(10, Math.round(remainingMs)));

      const angle = (i / steps) * turns * Math.PI * 2;
      await page.mouse.move(
        cx + rx * Math.cos(angle),
        cy + ry * Math.sin(angle)
      );
    }
  } finally {
    if (holdButton) await page.mouse.up();
  }
}

async function loadFocusedIssuePage(
  context: BrowserContext,
  issuePageUrl: string
): Promise<Page> {
  let targetPage = context.pages()[0];
  if (!targetPage) targetPage = await context.newPage();
  await targetPage.goto(issuePageUrl);
  await targetPage.bringToFront();
  await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
    timeout: 2_000,
  });
  return targetPage;
}

async function stopAndWaitForExport(
  targetPage: Page,
  mediaProbe: MediaProbe
): Promise<void> {
  const stopButton = targetPage.locator("#__wbr_stop_btn__");
  await expect(stopButton).toBeVisible({ timeout: 5_000 });
  await stopButton.click();
  const exportedDownload = await mediaProbe.waitForExportDownload();
  expect(exportedDownload.state).toBe("complete");
}

test.describe("Bug Lens Chrome Extension circle gesture scene shortcut", () => {
  test("CIRCLE-001: natural circling persists one highlighted step while button-held drag-circling stays ignored", async ({
    context,
    openActionPopup,
    openPreviewPage,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    watchBrowserConsole(context);
    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");
    const targetPage = await loadFocusedIssuePage(context, issuePageUrl);
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    const activeMedia = await mediaProbe.waitForActive(
      session.id,
      targetTabId!
    );
    expect(activeMedia.capture?.status).toBe("active");
    expect(activeMedia.offscreenActive).toBe(true);
    await expect(targetPage.locator("#__wbr_issue_btn__")).toBeVisible({
      timeout: 5_000,
    });

    const targetBox = await targetPage
      .locator('[data-testid="issue-target"]')
      .boundingBox();
    expect(targetBox).toBeTruthy();
    const cx = targetBox!.x + targetBox!.width / 2;
    const cy = targetBox!.y + targetBox!.height / 2;

    await drawMouseCircle(targetPage, cx, cy);

    const overlay = targetPage.locator("#__wbr_circle_gesture_overlay__");
    const markIssueButton = targetPage.locator(
      "#__wbr_circle_gesture_overlay__ [data-circle-mark-issue]"
    );
    await expect(overlay).toBeVisible({ timeout: 3_000 });
    await expect(markIssueButton).toBeVisible();
    logE2e("Natural mouse circle detected and overlay mounted");

    await expect(overlay).toBeHidden({ timeout: 6_000 });
    await expect
      .poll(
        async () => {
          const evidence = await mediaProbe.persistedFullEvidence(session.id);
          return evidence.interactions.length;
        },
        { timeout: 5_000 }
      )
      .toBe(1);

    const circleEvidence = await mediaProbe.persistedFullEvidence(session.id);
    expect(circleEvidence.interactions).toHaveLength(1);
    expect(circleEvidence.interactions[0]).toMatchObject({
      kind: "circle_highlight",
      status: "confirmed",
    });
    expect(
      circleEvidence.evidenceAssets.filter(
        (asset) => asset.kind === "interaction-screenshot"
      )
    ).toHaveLength(1);

    await drawMouseCircle(targetPage, cx + 240, cy, { holdButton: true });
    await targetPage.waitForTimeout(300);
    await expect(overlay).toHaveCount(0);
    const evidenceAfterDrag = await mediaProbe.persistedFullEvidence(
      session.id
    );
    expect(
      evidenceAfterDrag.interactions.filter(
        (interaction) => interaction.kind === "circle_highlight"
      )
    ).toHaveLength(1);
    logE2e("Button-held circling was suppressed as expected");

    await stopAndWaitForExport(targetPage, mediaProbe);

    const previewPage = await openPreviewPage(session.id);
    const stepsTab = previewPage.locator('.zen-tab-btn[data-tab="steps"]');
    await expect(stepsTab).toBeVisible({ timeout: 10_000 });
    await stepsTab.click();
    await expect(previewPage.locator("#tab-pane-steps")).toBeVisible();
    await expect(
      previewPage.locator(
        "#tab-pane-steps article.item:has(.badge-circle-highlight)"
      )
    ).toHaveCount(1);
    await expect(previewPage.locator("#tab-pane-steps")).toContainText(
      "画圈聚焦"
    );
    await expect(previewPage.locator(".badge-circle-highlight")).toHaveCount(1);
    logE2e("Unpromoted circle persisted as one highlighted Preview step");
  });

  test("CIRCLE-002: Mark Scene promotes the circle into one IssueScene and removes the duplicate step", async ({
    context,
    openActionPopup,
    openPreviewPage,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    watchBrowserConsole(context);
    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");
    const targetPage = await loadFocusedIssuePage(context, issuePageUrl);
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    await expect(targetPage.locator("#__wbr_issue_btn__")).toBeVisible({
      timeout: 5_000,
    });

    const targetBox = await targetPage
      .locator('[data-testid="issue-target"]')
      .boundingBox();
    expect(targetBox).toBeTruthy();
    await drawMouseCircle(
      targetPage,
      targetBox!.x + targetBox!.width / 2,
      targetBox!.y + targetBox!.height / 2
    );

    const markIssueButton = targetPage.locator(
      "#__wbr_circle_gesture_overlay__ [data-circle-mark-issue]"
    );
    await expect(markIssueButton).toBeVisible({ timeout: 3_000 });
    await markIssueButton.click();

    await expect(targetPage.locator("#__wbr_expected_card__")).toHaveCount(0);
    await expect(targetPage.locator("#__wbr_issue_selection__")).toHaveCount(0);

    const issueEditor = targetPage.locator("#__wbr_issue_editor__");
    await expect(issueEditor).toBeVisible({ timeout: 5_000 });
    const actualText = "画圈直达标记的异常按钮";
    await issueEditor.locator("[data-issue-actual]").fill(actualText);
    await issueEditor.locator("[data-issue-save]").click();
    await expect(issueEditor).toBeHidden({ timeout: 5_000 });

    await expect
      .poll(
        async () => {
          const evidence = await mediaProbe.persistedFullEvidence(session.id);
          return evidence.issueScenes.filter(
            (scene) => scene.status === "complete"
          ).length;
        },
        { timeout: 5_000 }
      )
      .toBe(1);

    const promotedEvidence = await mediaProbe.persistedFullEvidence(session.id);
    expect(promotedEvidence.issueScenes).toHaveLength(1);
    const issueScene = promotedEvidence.issueScenes[0]!;
    expect(issueScene.status).toBe("complete");
    expect(issueScene.narrative?.actual).toBe(actualText);
    expect(issueScene.sourceInteractionId).toBeTruthy();
    const promotedCircles = promotedEvidence.interactions.filter(
      (interaction) => interaction.kind === "circle_highlight"
    );
    expect(promotedCircles).toHaveLength(1);
    expect(promotedCircles[0]!.id).toBe(issueScene.sourceInteractionId);
    expect(promotedCircles[0]!.status).toBe("cancelled");
    logE2e(
      "Circle promotion superseded its source without duplicating evidence"
    );

    await stopAndWaitForExport(targetPage, mediaProbe);

    const previewPage = await openPreviewPage(session.id);
    await previewPage.waitForSelector("#tab-pane-issues", {
      timeout: 10_000,
    });
    const issueCards = previewPage.locator(
      "#tab-pane-issues .issue-scene-card"
    );
    await expect(issueCards).toHaveCount(1);
    await expect(issueCards.first()).toContainText(actualText);

    await previewPage.locator('.zen-tab-btn[data-tab="steps"]').click();
    await expect(previewPage.locator("#tab-pane-steps")).toBeVisible();
    await expect(
      previewPage.locator("#tab-pane-steps article.item")
    ).toHaveCount(0);
    await expect(previewPage.locator("#tab-pane-steps")).not.toContainText(
      "画圈聚焦"
    );
    await expect(previewPage.locator("#tab-pane-steps")).not.toContainText(
      '点击 "标记现场"'
    );
    await expect(previewPage.locator(".badge-circle-highlight")).toHaveCount(0);
    logE2e("Preview shows one promoted issue and no duplicate circle step");
  });

  test("CIRCLE-003: disabling circle-gesture option in Popup suppresses detection", async ({
    context,
    openActionPopup,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    watchBrowserConsole(context);
    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");
    const targetPage = await loadFocusedIssuePage(context, issuePageUrl);
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click("#toggle-options");
    await popup.waitForSelector(".advanced-panel-wrapper.open");
    await popup.waitForSelector("#advanced-options");
    await expect
      .poll(
        () =>
          popup.evaluate<boolean>(
            "Boolean(document.querySelector('#circle-gesture')?.checked)"
          ),
        { timeout: 2_000 }
      )
      .toBe(true);

    await popup.click("#circle-gesture");
    await waitForPopupChecked(popup, "#circle-gesture", false);
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    expect(session.options.captureCircleGesture).toBe(false);
    await expect(targetPage.locator("#__wbr_issue_btn__")).toBeVisible({
      timeout: 5_000,
    });

    const targetBox = await targetPage
      .locator('[data-testid="issue-target"]')
      .boundingBox();
    expect(targetBox).toBeTruthy();
    await drawMouseCircle(
      targetPage,
      targetBox!.x + targetBox!.width / 2,
      targetBox!.y + targetBox!.height / 2
    );
    await targetPage.waitForTimeout(300);

    await expect(
      targetPage.locator("#__wbr_circle_gesture_overlay__")
    ).toHaveCount(0);
    const disabledEvidence = await mediaProbe.persistedFullEvidence(session.id);
    expect(disabledEvidence.interactions).toHaveLength(0);

    const widget = targetPage.locator("#__wbr_recording_widget__");
    await widget.hover();
    const discardButton = targetPage.locator("#__wbr_discard_btn__");
    await expect(discardButton).toBeVisible();
    await discardButton.click();
    await expect(discardButton).toHaveClass(/__wbr_confirming__/);
    await discardButton.click();
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
    await expect
      .poll(() => mediaProbe.activeSession(), { timeout: 5_000 })
      .toBeUndefined();
    await expect
      .poll(() => mediaProbe.getSession(session.id), { timeout: 5_000 })
      .toBeUndefined();
    logE2e("Circle detection stayed disabled and recording was discarded");
  });

  test("CIRCLE-004: cancelling the IssueEditor removes the draft scene and preserves the circle step", async ({
    context,
    openActionPopup,
    openPreviewPage,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    watchBrowserConsole(context);
    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");
    const targetPage = await loadFocusedIssuePage(context, issuePageUrl);
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    await expect(targetPage.locator("#__wbr_issue_btn__")).toBeVisible({
      timeout: 5_000,
    });

    const targetBox = await targetPage
      .locator('[data-testid="issue-target"]')
      .boundingBox();
    expect(targetBox).toBeTruthy();
    await drawMouseCircle(
      targetPage,
      targetBox!.x + targetBox!.width / 2,
      targetBox!.y + targetBox!.height / 2
    );

    const markIssueButton = targetPage.locator(
      "#__wbr_circle_gesture_overlay__ [data-circle-mark-issue]"
    );
    await expect(markIssueButton).toBeVisible({ timeout: 3_000 });
    await expect
      .poll(async () => {
        const evidence = await mediaProbe.persistedFullEvidence(session.id);
        return evidence.interactions.filter(
          (interaction) => interaction.kind === "circle_highlight"
        ).length;
      })
      .toBe(1);
    await markIssueButton.click();

    const issueEditor = targetPage.locator("#__wbr_issue_editor__");
    await expect(issueEditor).toBeVisible({ timeout: 5_000 });
    await expect
      .poll(async () => {
        const evidence = await mediaProbe.persistedFullEvidence(session.id);
        return evidence.issueScenes.length;
      })
      .toBe(1);

    await issueEditor.locator("[data-issue-cancel]").click();
    await expect(issueEditor).toBeHidden({ timeout: 5_000 });
    await expect
      .poll(async () => {
        const evidence = await mediaProbe.persistedFullEvidence(session.id);
        return evidence.issueScenes.length;
      })
      .toBe(0);

    const evidenceAfterCancel = await mediaProbe.persistedFullEvidence(
      session.id
    );
    const survivingCircles = evidenceAfterCancel.interactions.filter(
      (interaction) => interaction.kind === "circle_highlight"
    );
    expect(survivingCircles).toHaveLength(1);
    expect(survivingCircles[0]!.status).toBe("confirmed");
    logE2e(
      "Cancelling IssueEditor deleted the draft and kept its circle source"
    );

    await stopAndWaitForExport(targetPage, mediaProbe);

    const previewPage = await openPreviewPage(session.id);
    const issuesTab = previewPage.locator('.zen-tab-btn[data-tab="issues"]');
    await expect(issuesTab).toBeVisible({ timeout: 10_000 });
    await issuesTab.click();
    await expect(previewPage.locator("#tab-pane-issues")).toBeVisible();
    await expect(
      previewPage.locator("#tab-pane-issues .issue-scene-card")
    ).toHaveCount(0);
    await previewPage.locator('.zen-tab-btn[data-tab="steps"]').click();
    await expect(previewPage.locator("#tab-pane-steps")).toBeVisible();
    await expect(
      previewPage.locator("#tab-pane-steps article.item")
    ).toHaveCount(1);
    await expect(previewPage.locator("#tab-pane-steps")).toContainText(
      "画圈聚焦"
    );
    await expect(previewPage.locator(".badge-circle-highlight")).toHaveCount(1);
    logE2e("Preview still shows the preserved circle step after editor cancel");
  });
});
