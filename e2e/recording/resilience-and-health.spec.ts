import { test, expect } from "../fixtures/extension.ts";

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E Resilience][${new Date().toISOString()}] ${message}${suffix}`
  );
}

test.describe("Bug Lens 0.4.x 录制中断防护与场景恢复 E2E 测试", () => {
  test("RES-001: 连续刷新页面保持同一 Recording Session，Widget 与分片流正常衔接", async ({
    context,
    openActionPopup,
    waitForPopupClosed,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    // 启动录制
    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.evaluate("window.close()").catch(() => undefined);
    await popup.dispose();
    await targetPage.bringToFront();
    await waitForPopupClosed();

    const initialSession = await mediaProbe.waitForSession(targetTabId!);
    const initialSessionId = initialSession.id;
    logE2e("录制启动成功", { sessionId: initialSessionId });

    // 等待产生第一个分片
    await mediaProbe.waitForMediaChunkCountGreaterThan(
      initialSessionId,
      0,
      5_000
    );

    // 连续刷新 5 次（在 E2E 环境中 5-10 次验证完全证明 Session 保持逻辑与性能）
    for (let i = 1; i <= 5; i++) {
      logE2e(`执行第 ${i} 次页面刷新...`);
      const chunkBefore = await mediaProbe.mediaChunkCount(initialSessionId);
      await targetPage.reload({ waitUntil: "domcontentloaded" });
      await targetPage.waitForSelector("#__wbr_recording_widget__", {
        timeout: 10_000,
      });
      await expect(
        targetPage.locator("#__wbr_recording_widget__")
      ).toBeVisible();

      // 验证 Session ID 依然完全相同
      const activeSession = await mediaProbe.activeSession();
      expect(activeSession?.id).toBe(initialSessionId);

      // 验证媒体分片依然在持续增加
      const chunkAfter = await mediaProbe.waitForMediaChunkCountGreaterThan(
        initialSessionId,
        chunkBefore,
        5_000
      );
      expect(chunkAfter).toBeGreaterThan(chunkBefore);
    }

    logE2e("连续刷新测试通过， Session ID 与分片流保持无缝衔接。");

    // 停止录制并等待收口完成
    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
  });

  test("RES-002: Widget 展示细化录制健康状态与 Badge 同步 (REC -> FULL -> NO_V -> ERR)", async ({
    context,
    openActionPopup,
    waitForPopupClosed,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    await targetPage.bringToFront();

    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.evaluate("window.close()").catch(() => undefined);
    await popup.dispose();
    await targetPage.bringToFront();
    await waitForPopupClosed();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);

    // 1. 初始健康状态: REC
    const widget = targetPage.locator("#__wbr_recording_widget__");
    await widget.waitFor({ state: "visible", timeout: 10_000 });
    const recTag = targetPage.locator(
      "#__wbr_recording_widget__ [data-wbr-rec-tag]"
    );
    const healthMsg = targetPage.locator("#__wbr_health_msg__");
    await expect(recTag).toHaveText("REC");
    await expect
      .poll(() => mediaProbe.getBadgeText(targetTabId!), { timeout: 3_000 })
      .toBe("REC");

    // 2. 存储近限 (limitReached=true, stored=true) -> FULL
    await mediaProbe.evaluateWorker(async (sessionId: string) => {
      const runtime = (self as any).__BUGLENS_BACKGROUND_RUNTIME__;
      await runtime.handleMessage(
        {
          protocolVersion: 3,
          messageId: crypto.randomUUID(),
          type: "offscreen/storage-state",
          sessionId,
          payload: { sessionId, stored: true, limitReached: true },
          sentAt: Date.now(),
        },
        { url: chrome.runtime.getURL("offscreen.html") }
      );
    }, session.id);

    await expect
      .poll(() => mediaProbe.getBadgeText(targetTabId!), { timeout: 3_000 })
      .toBe("FULL");
    await expect(recTag).toHaveText("FULL", { timeout: 3_000 });
    await widget.hover();
    await expect(healthMsg).toContainText(/存储|90%|storage/i);

    // 3. 媒体采集异常 -> NO_V (优先级高于 FULL)
    await mediaProbe.evaluateWorker(async (sessionId: string) => {
      const runtime = (self as any).__BUGLENS_BACKGROUND_RUNTIME__;
      await runtime.handleMessage(
        {
          protocolVersion: 3,
          messageId: crypto.randomUUID(),
          type: "offscreen/media-state",
          sessionId,
          payload: {
            sessionId,
            state: "error",
            error: "MEDIA_RECORDER_TEST_DISRUPTED",
          },
          sentAt: Date.now(),
        },
        { url: chrome.runtime.getURL("offscreen.html") }
      );
    }, session.id);

    await expect
      .poll(() => mediaProbe.getBadgeText(targetTabId!), { timeout: 3_000 })
      .toBe("NO_V");
    await expect(recTag).toHaveText("NO_V", { timeout: 3_000 });

    // 4. 存储写入失败 (stored=false) -> ERR (最高优先级)
    await mediaProbe.evaluateWorker(async (sessionId: string) => {
      const runtime = (self as any).__BUGLENS_BACKGROUND_RUNTIME__;
      await runtime.handleMessage(
        {
          protocolVersion: 3,
          messageId: crypto.randomUUID(),
          type: "offscreen/storage-state",
          sessionId,
          payload: { sessionId, stored: false, limitReached: true },
          sentAt: Date.now(),
        },
        { url: chrome.runtime.getURL("offscreen.html") }
      );
    }, session.id);

    await expect
      .poll(() => mediaProbe.getBadgeText(targetTabId!), { timeout: 3_000 })
      .toBe("ERR");
    await expect(recTag).toHaveText("ERR", { timeout: 3_000 });

    logE2e(
      "Widget 与 Badge 四级健康状态同步校验通过 (REC -> FULL -> NO_V -> ERR)"
    );

    // 5. 停止录制并等待完整收口与状态复位
    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
    await expect
      .poll(() => mediaProbe.getBadgeText(targetTabId!), { timeout: 3_000 })
      .toBe("");
  });
});
