import type {
  BrowserContext,
  CDPSession,
  Locator,
  Page,
} from "@playwright/test";
import { test, expect } from "../fixtures/extension.ts";
import type { MediaProbe } from "../fixtures/media-probe.ts";
import type {
  RecordingSession,
  IssueScene,
} from "../../src/shared/protocol.ts";

const ACTUAL = "点击保存后页面没有显示成功结果";
const EXPECTED = "保存成功后应显示成功提示";

async function configureStopWorkflow(
  mediaProbe: MediaProbe,
  stopAction: "preview" | "silentExport"
): Promise<void> {
  await mediaProbe.evaluateWorker(async (action) => {
    const stored = await chrome.storage.local.get("app-settings");
    const previous =
      (stored?.["app-settings"] as Record<string, unknown> | undefined) ?? {};
    const workflow =
      (previous.workflow as Record<string, unknown> | undefined) ?? {};
    await chrome.storage.local.set({
      "app-settings": {
        ...previous,
        workflow: { ...workflow, stopAction: action },
      },
      hasSeenWidgetBubble: true,
    });
  }, stopAction);
}

async function startRecording(
  targetPage: Page,
  targetTabId: number,
  openActionPopup: (page: Page) => Promise<{
    click: (selector: string) => Promise<void>;
    dispose: () => Promise<void>;
    waitForSelector: (selector: string) => Promise<void>;
  }>,
  mediaProbe: MediaProbe
): Promise<RecordingSession> {
  const popup = await openActionPopup(targetPage);
  await popup.waitForSelector('[data-testid="record-panel"]');
  await popup.click('[data-testid="start-recording-btn"]');
  await popup.dispose();

  const session = await mediaProbe.waitForSession(targetTabId);
  await mediaProbe.waitForActive(session.id, targetTabId);
  return session;
}

async function enableMobileViewport(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
  });
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await cdp.send("Emulation.setEmitTouchEventsForMouse", {
    enabled: true,
  });
  return cdp;
}

async function installResponsiveViewportMeta(page: Page): Promise<void> {
  await page.route("**/*.html*", async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const viewportMeta =
      '<meta name="viewport" content="width=device-width, initial-scale=1.0" /><style>html,body{max-width:100vw!important;overflow-x:hidden!important;}</style>';
    const injected = html.includes('<meta name="viewport"')
      ? html
      : html.replace("<head>", `<head>${viewportMeta}`);
    await route.fulfill({ response, body: injected });
  });
}

async function tap(cdp: CDPSession, x: number, y: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

async function tapLocator(cdp: CDPSession, locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).toBeTruthy();
  await tap(cdp, box!.x + box!.width / 2, box!.y + box!.height / 2);
}

async function markIssueAndSaveStop(
  targetPage: Page,
  mobileCdp?: CDPSession
): Promise<void> {
  if (mobileCdp) {
    const widget = targetPage.locator("#__wbr_recording_widget__");
    await expect(widget).toBeVisible({ timeout: 5_000 });
    await expect(widget).toHaveAttribute("data-wbr-mobile-mode", "true");
    await tapLocator(mobileCdp, widget);
    await tapLocator(
      mobileCdp,
      targetPage.locator("#__wbr_mobile_issue_btn__")
    );
  } else {
    const markIssueButton = targetPage.locator("#__wbr_issue_btn__");
    await expect(markIssueButton).toBeVisible({ timeout: 5_000 });
    await markIssueButton.click();
  }

  const expectedCard = targetPage.locator("#__wbr_expected_card__");
  await expect(expectedCard).toBeVisible({ timeout: 3_000 });
  await expectedCard.locator("[data-expected-input]").fill(EXPECTED);
  const confirmExpected = expectedCard.locator("[data-expected-confirm]");
  if (mobileCdp) await tapLocator(mobileCdp, confirmExpected);
  else await confirmExpected.click();
  await expect(expectedCard).toBeHidden();

  const target = targetPage.locator('[data-testid="issue-target"]');
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const targetX = box!.x + box!.width / 2;
  const targetY = box!.y + box!.height / 2;
  if (mobileCdp) await tap(mobileCdp, targetX, targetY);
  else await targetPage.mouse.click(targetX, targetY);

  const selection = targetPage.locator("#__wbr_issue_selection__");
  await expect(selection).toBeVisible({ timeout: 3_000 });
  const finish = selection.locator("button", { hasText: "进入截图" });
  await expect(finish).toBeVisible();
  if (mobileCdp) await tapLocator(mobileCdp, finish);
  else await finish.click();

  const editor = targetPage.locator("#__wbr_issue_editor__");
  await expect(editor).toBeVisible({ timeout: 5_000 });
  await editor.locator("[data-issue-actual]").fill(ACTUAL);
  const saveStop = editor.locator("[data-issue-save-stop]");
  if (mobileCdp) await tapLocator(mobileCdp, saveStop);
  else await saveStop.click();
}

async function waitForCommittedScene(
  mediaProbe: MediaProbe,
  sessionId: string
): Promise<IssueScene> {
  await expect
    .poll(
      async () => {
        const evidence = await mediaProbe.persistedFullEvidence(sessionId);
        return evidence.issueScenes.find(
          (scene) => scene.narrative?.actual === ACTUAL
        )?.status;
      },
      { timeout: 10_000 }
    )
    .toBe("complete");

  const evidence = await mediaProbe.persistedFullEvidence(sessionId);
  const scene = evidence.issueScenes.find(
    (candidate) => candidate.narrative?.actual === ACTUAL
  );
  expect(scene).toBeTruthy();
  expect(scene?.sessionId).toBe(sessionId);
  expect(scene?.committedAtEpochMs).toBeTruthy();
  expect(scene?.narrative?.expected?.text).toBe(EXPECTED);
  return scene!;
}

function previewPages(context: BrowserContext): Page[] {
  return context.pages().filter((page) => page.url().includes("preview.html"));
}

test.describe("IssueEditor 保存并结束导出工作流", () => {
  test("ISSUE-STOP-001: 桌面静默导出下载证据包且不打开预览页", async ({
    context,
    openActionPopup,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    await configureStopWorkflow(mediaProbe, "silentExport");
    const targetPage = context.pages()[0] ?? (await context.newPage());
    await targetPage.goto(
      serverUrl.replace("mock-page.html", "issue-page.html")
    );
    await targetPage.bringToFront();
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();
    const session = await startRecording(
      targetPage,
      targetTabId!,
      openActionPopup,
      mediaProbe
    );

    await markIssueAndSaveStop(targetPage);
    const download = await mediaProbe.waitForExportDownload();
    expect(download.state).toBe("complete");
    expect(download.totalBytes ?? 0).toBeGreaterThan(0);
    await expect(targetPage.locator("#__wbr_recording_widget__")).toBeHidden({
      timeout: 15_000,
    });

    expect(previewPages(context)).toHaveLength(0);
    await waitForCommittedScene(mediaProbe, session.id);
  });

  test("ISSUE-STOP-002: 桌面预览导出下载证据包并打开当前会话的问题现场", async ({
    context,
    openActionPopup,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    await configureStopWorkflow(mediaProbe, "preview");
    const targetPage = context.pages()[0] ?? (await context.newPage());
    await targetPage.goto(
      serverUrl.replace("mock-page.html", "issue-page.html")
    );
    await targetPage.bringToFront();
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();
    const session = await startRecording(
      targetPage,
      targetTabId!,
      openActionPopup,
      mediaProbe
    );

    const previewPagePromise = context.waitForEvent("page");
    await markIssueAndSaveStop(targetPage);
    const [download, previewPage] = await Promise.all([
      mediaProbe.waitForExportDownload(),
      previewPagePromise,
    ]);
    expect(download.state).toBe("complete");
    expect(download.totalBytes ?? 0).toBeGreaterThan(0);

    await expect
      .poll(() => previewPage.url())
      .toContain(`preview.html?sessionId=${encodeURIComponent(session.id)}`);
    const scene = await waitForCommittedScene(mediaProbe, session.id);
    const sceneCard = previewPage.locator(
      `[data-issue-scene-id="${scene.id}"]`
    );
    await expect(sceneCard).toBeVisible({ timeout: 10_000 });
    await expect(sceneCard).toContainText(ACTUAL);
    await expect(sceneCard).toContainText(EXPECTED);
  });

  test("ISSUE-STOP-003: 移动仿真视口遵循静默导出配置并持久化问题现场", async ({
    context,
    openActionPopup,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    await configureStopWorkflow(mediaProbe, "silentExport");
    const targetPage = context.pages()[0] ?? (await context.newPage());
    const mobileCdp = await enableMobileViewport(targetPage);
    try {
      await installResponsiveViewportMeta(targetPage);
      await targetPage.goto(
        serverUrl.replace("mock-page.html", "issue-page.html")
      );
      await targetPage.bringToFront();
      expect(
        await targetPage.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
        }))
      ).toEqual({ width: 390, height: 844 });
      const targetTabId = await activeTabId();
      expect(targetTabId).toBeTruthy();
      const session = await startRecording(
        targetPage,
        targetTabId!,
        openActionPopup,
        mediaProbe
      );

      await markIssueAndSaveStop(targetPage, mobileCdp);
      const download = await mediaProbe.waitForExportDownload();
      expect(download.state).toBe("complete");
      expect(download.totalBytes ?? 0).toBeGreaterThan(0);
      await expect(targetPage.locator("#__wbr_recording_widget__")).toBeHidden({
        timeout: 15_000,
      });

      expect(previewPages(context)).toHaveLength(0);
      await waitForCommittedScene(mediaProbe, session.id);
    } finally {
      await targetPage.unroute("**/*.html*").catch(() => undefined);
      await mobileCdp.detach().catch(() => undefined);
    }
  });
});
