import { test, expect } from "../fixtures/extension.ts";
import type { InteractionRecord } from "../../src/shared/protocol.ts";
import fs from "node:fs";
import { unzipSync } from "fflate";

test.describe("Bug Lens CDP 截屏超时降级本地确定性测试", () => {
  test("REPRO-CDP-TIMEOUT-002: 底层 CDP 截屏挂起时，通道平稳超时降级至 captureVisibleTab，队列不阻塞且不残留 pending", async ({
    context,
    serviceWorker,
    openActionPopup,
    openPreviewPage,
    mediaProbe,
    serverUrl,
  }) => {
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();

    await targetPage.goto(serverUrl, { waitUntil: "domcontentloaded" });

    // 在 Service Worker 中安装探针：使 CDP Page.captureScreenshot 永久挂起
    await serviceWorker.evaluate(() => {
      const originalSendCommand = chrome.debugger.sendCommand.bind(
        chrome.debugger
      );
      (chrome.debugger as any).sendCommand = async function (
        target: chrome.debugger.DebuggerSession,
        method: string,
        params?: object
      ) {
        if (method === "Page.captureScreenshot") {
          return new Promise(() => {}); // 模拟底层 CDP 挂起
        }
        return (originalSendCommand as any)(target, method, params);
      };
    });

    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const startPopup = await openActionPopup(targetPage);
    await startPopup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await startPopup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();
    await startPopup.click('[data-testid="start-recording-btn"]');
    await startPopup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!, 15_000);
    await mediaProbe.waitForActive(session.id, targetTabId!, 15_000);

    await targetPage.bringToFront();
    await targetPage.waitForTimeout(300);

    await targetPage.locator('[data-testid="test-click-btn"]').click();
    await targetPage.waitForTimeout(1300); // 等待超时降级至 captureVisibleTab

    const textInput = targetPage.locator('[data-testid="test-text-input"]');
    await textInput.fill("E2E 超时降级验证");
    await targetPage.waitForTimeout(1300);

    const stopButton = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopButton).toBeVisible({ timeout: 10_000 });
    await stopButton.click();

    const exportedDownload = await mediaProbe.waitForExportDownload(45_000);
    expect(exportedDownload.state).toBe("complete");

    const fullEvidence = await mediaProbe.persistedFullEvidence(session.id);
    expect(fullEvidence.interactions.length).toBeGreaterThanOrEqual(2);
    const pendingList = fullEvidence.interactions.filter(
      (i: InteractionRecord) => i.screenshot?.status === "pending"
    );
    expect(pendingList.length).toBe(0);

    const capturedList = fullEvidence.interactions.filter(
      (i: InteractionRecord) => i.screenshot?.status === "captured"
    );
    expect(capturedList.length).toBeGreaterThanOrEqual(1);

    if (exportedDownload.filename && fs.existsSync(exportedDownload.filename)) {
      const zipBuffer = fs.readFileSync(exportedDownload.filename);
      const unzipped = unzipSync(new Uint8Array(zipBuffer));
      if (unzipped["data/session-data.js"]) {
        const sessionDataCode = new TextDecoder().decode(
          unzipped["data/session-data.js"]
        );
        expect(sessionDataCode).not.toMatch(/"status":\s*"pending"/);
      }
    }

    const previewPage = await openPreviewPage(session.id);
    const stepsTab = previewPage.locator('.zen-tab-btn[data-tab="steps"]');
    if (await stepsTab.isVisible()) {
      await stepsTab.click();
    }
    const pendingBadges = previewPage.locator(".badge:has-text('pending')");
    expect(await pendingBadges.count()).toBe(0);
  });
});
