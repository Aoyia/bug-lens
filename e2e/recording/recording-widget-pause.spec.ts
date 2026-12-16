import { test, expect } from "../fixtures/extension.ts";
import { resolveDesktopSavingWidthPx } from "../../src/entrypoints/content/collector/widget/templates.ts";

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E][${new Date().toISOString()}] ${message}${suffix}`
  );
}

test.describe("Bug Lens Recording Widget Compact Controls E2E", () => {
  test("WIDGET-001: renders mark-screenshot and stop controls, triggers silent export on stop", async ({
    context,
    extensionId,
    openActionPopup,
    mediaProbe,
    serverUrl,
  }) => {
    context.on("console", (message) => {
      logE2e(`Browser console.${message.type()}`, {
        url: message.page()?.url() ?? "extension-worker-or-popup",
        text: message.text(),
      });
    });

    // 1. 打开测试网页
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    logE2e("Target page loaded", { url: targetPage.url() });

    // 2. 启动录制
    const startPopup = await openActionPopup(targetPage);
    await startPopup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await startPopup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await startPopup.click('[data-testid="start-recording-btn"]');
    logE2e("Started recording via Action Popup");
    await startPopup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    logE2e("Session recording active", { sessionId: session.id });

    // 3. 验证精简后的挂件控制栏：标记截图 + 结束并导出 + 放弃录制
    const issueButton = targetPage.locator("#__wbr_issue_btn__");
    const stopButton = targetPage.locator("#__wbr_stop_btn__");
    const discardButton = targetPage.locator("#__wbr_discard_btn__");
    const timerDisplay = targetPage.locator("#__wbr_timer_display__");

    await expect(issueButton).toBeVisible({ timeout: 5_000 });
    await expect(stopButton).toBeVisible();
    await expect(discardButton).toBeVisible();
    await expect(timerDisplay).toBeVisible();

    // 按钮文案：标记截图（含快捷键），结束并导出，放弃录制
    // 快捷键文案随平台变化（macOS 显示 Option+S，其余平台 Alt+S）
    await expect(issueButton).toContainText("圈出问题");
    await expect(issueButton).toContainText(/\(?(Alt|Option|⌥)\+?S\)?/);
    await expect(stopButton).toContainText("结束并导出");

    // 已移除的按钮不应存在
    await expect(targetPage.locator("#__wbr_pause_btn__")).toHaveCount(0);
    await expect(targetPage.locator("#__wbr_stop_export_btn__")).toHaveCount(0);

    // 显式切换为第二阶段静默导出模式，验证页内 Toast 与不自动打开预览页契约
    await mediaProbe.evaluateWorker(async () => {
      const stored = await chrome.storage.local.get("app-settings");
      const prev =
        (stored?.["app-settings"] as Record<string, unknown> | undefined) ?? {};
      const prevWorkflow =
        (prev.workflow as Record<string, unknown> | undefined) ?? {};
      await chrome.storage.local.set({
        "app-settings": {
          ...prev,
          workflow: {
            ...prevWorkflow,
            stopAction: "silentExport",
          },
        },
      });
    }, undefined);

    // 4. 点击【结束并导出】：停止录制并直出证据包下载（不打开预览页）
    logE2e("Clicking the compact stop-export control");
    const widgetBeforeSaving = await targetPage
      .locator("#__wbr_recording_widget__")
      .boundingBox();
    expect(widgetBeforeSaving).not.toBeNull();
    await stopButton.click();

    // 验证点击后悬浮条持续展示 Loading 保存状态，不再提前闪退
    const savingWidget = targetPage.locator("#__wbr_recording_widget__");
    await expect(savingWidget).toHaveClass(/__wbr_saving__/);
    const savingShell = savingWidget.locator(".wbr-shell");
    const viewportWidth = await targetPage.evaluate(() => window.innerWidth);
    const expectedSavingWidth = resolveDesktopSavingWidthPx(viewportWidth);
    await expect
      .poll(
        async () =>
          savingShell.evaluate((element, expectedWidth) => {
            const style = getComputedStyle(element);
            const shellWidth = Number.parseFloat(style.width);
            const rawToken = style.getPropertyValue("--wbr-saving-w").trim();
            const tokenValid = /^\d+(?:\.\d+)?px$/.test(rawToken)
              ? Math.abs(Number.parseFloat(rawToken) - expectedWidth) <= 1
              : rawToken.includes("clamp(");
            return Math.abs(shellWidth - expectedWidth) <= 1 && tokenValid;
          }, expectedSavingWidth),
        { timeout: 1_500 }
      )
      .toBe(true);
    const widgetWhileSaving = await savingWidget.boundingBox();
    expect(widgetWhileSaving).not.toBeNull();
    expect(
      Math.abs(
        widgetBeforeSaving!.x +
          widgetBeforeSaving!.width -
          (widgetWhileSaving!.x + widgetWhileSaving!.width)
      )
    ).toBeLessThan(2);

    await expect(savingWidget.locator(".__wbr_saving_orb__")).toBeVisible();
    await expect(savingWidget.locator(".__wbr_saving_ring__")).toHaveCount(0);
    await expect(savingWidget.locator(".__wbr_saving_track__")).toBeVisible();
    await expect(
      savingWidget.locator(".__wbr_saving_grapheme__").first()
    ).toBeVisible();
    const trackFill = savingWidget.locator(".__wbr_saving_track_fill__");
    const trackFillWidth = await trackFill.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).width)
    );
    expect(trackFillWidth).toBeGreaterThan(0);
    const trackFillBackground = await trackFill.evaluate((element) =>
      getComputedStyle(element).getPropertyValue("background-image")
    );
    expect(trackFillBackground).toContain("linear-gradient");
    await expect(savingWidget.locator(".__wbr_saving_fill__")).toBeHidden();
    await expect(savingWidget.locator(".__wbr_saving_front__")).toBeHidden();
    logE2e("Verified viewport-responsive right-anchored fixed-track layout", {
      viewportWidth,
      expectedSavingWidth,
    });

    // 完成态只给光球、边缘光和 12% 色调，胶囊主体仍保持黑曜石底色。
    await savingWidget.evaluate((element) =>
      element.setAttribute("data-wbr-saving-done", "true")
    );
    await expect(savingShell).toHaveCSS(
      "background-color",
      "rgba(17, 20, 26, 0.92)"
    );
    await expect(savingWidget.locator(".__wbr_saving_pct__")).toBeHidden();
    await expect(savingWidget.locator(".__wbr_saving_orb__")).toHaveCSS(
      "background-color",
      "rgb(52, 211, 153)"
    );
    await expect(
      savingWidget.locator(".__wbr_saving_grapheme__").first()
    ).toHaveCSS("color", "rgb(209, 250, 229)");
    const completedTrackBackground = await trackFill.evaluate((element) =>
      getComputedStyle(element).getPropertyValue("background-image")
    );
    expect(completedTrackBackground).toContain("rgb(16, 185, 129)");
    const completionAnimation = await savingShell.evaluate(
      (element) => getComputedStyle(element, "::after").animationName
    );
    expect(completionAnimation).toContain("wbr-border-sweep");
    logE2e("Verified obsidian completion state and green border sweep");

    // Playwright 捕获不到扩展后台发起的下载，改由 chrome.downloads API 轮询验证
    const exportedDownload = await mediaProbe.waitForExportDownload();
    logE2e("Silent export download completed", {
      filename: exportedDownload.filename,
      state: exportedDownload.state,
      totalBytes: exportedDownload.totalBytes,
    });
    expect(exportedDownload.state).toBe("complete");
    expect(exportedDownload.totalBytes ?? 0).toBeGreaterThan(0);

    // 导出完成后弹出 Toast，且悬浮条平滑关闭并正常卸载
    const exportToast = targetPage.locator("#__wbr_toast__");
    await expect(exportToast).toBeVisible({ timeout: 5_000 });
    await expect(targetPage.locator("#__wbr_recording_widget__")).toHaveCount(
      0,
      {
        timeout: 5_000,
      }
    );

    // 静默导出不自动打开 Preview 页
    await targetPage.waitForTimeout(1_000);
    const previewPages = context
      .pages()
      .filter((p) =>
        p.url().includes(`chrome-extension://${extensionId}/preview.html`)
      );
    expect(previewPages.length).toBe(0);

    // 会话进入 PREVIEW_READY、previewPending 清空且 active 已清除
    const exportedSession = await mediaProbe.waitForSessionStatus(
      session.id,
      "PREVIEW_READY"
    );
    expect(exportedSession.status).toBe("PREVIEW_READY");
    expect(exportedSession.previewPending).toBe(false);
    expect(await mediaProbe.activeSession()).toBeUndefined();
  });

  test("WIDGET-002: stays bright while hovering and only soft-dims after mouse leaves without layout shift", async ({
    context,
    mediaProbe,
    openActionPopup,
    serverUrl,
  }) => {
    // 1. 打开测试网页
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    logE2e("Target page loaded", { url: targetPage.url() });

    // 2. 启动录制
    const startPopup = await openActionPopup(targetPage);
    await startPopup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await startPopup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await startPopup.click('[data-testid="start-recording-btn"]');
    logE2e("Started recording via Action Popup");
    await startPopup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    logE2e("Session recording active", { sessionId: session.id });

    // 3. 挂件出现后立即悬停，保持明亮
    const widget = targetPage.locator("#__wbr_recording_widget__");
    await widget.waitFor({ state: "visible", timeout: 5_000 });

    // 首次运行会展示引导气泡；先关闭它，避免气泡展示契约持续保持挂件明亮
    const guideBubble = targetPage.locator("#__wbr_widget_bubble__");
    await guideBubble
      .waitFor({ state: "visible", timeout: 2_000 })
      .catch(() => undefined);
    if (await guideBubble.isVisible()) {
      await guideBubble.click();
      await expect(guideBubble).toBeHidden({ timeout: 2_000 });
      logE2e("Dismissed first-run widget guide bubble");
    }

    await widget.hover();
    await widget.dispatchEvent("mouseenter");
    logE2e("Hovering over recording widget");

    const actionButtons = [
      targetPage.locator("#__wbr_issue_btn__"),
      targetPage.locator("#__wbr_ticket_btn__"),
      targetPage.locator("#__wbr_stop_btn__"),
      targetPage.locator("#__wbr_discard_btn__"),
    ];

    // 4. 悬停期间等待超过闲置倒计时（1.5s），仍然明亮且按钮全部可见
    await targetPage.waitForTimeout(2_500);
    await expect(widget).not.toHaveClass(/__wbr_idle_dim__/);
    for (const button of actionButtons) {
      await expect(button).toBeVisible({ timeout: 2_000 });
    }
    logE2e("Widget stayed bright with all actions visible while hovering");

    const stopBeforeDim = await targetPage
      .locator("#__wbr_stop_btn__")
      .boundingBox();
    const discardBeforeDim = await targetPage
      .locator("#__wbr_discard_btn__")
      .boundingBox();
    expect(stopBeforeDim).not.toBeNull();
    expect(discardBeforeDim).not.toBeNull();

    // 5. 鼠标移出挂件后开始闲置变淡倒计时
    await widget.dispatchEvent("mouseleave");
    await targetPage.mouse.move(10, 10);
    await expect(widget).toHaveClass(/__wbr_idle_dim__/, {
      timeout: 4_000,
    });
    for (const button of actionButtons) {
      await expect(button).toBeVisible({ timeout: 2_000 });
    }

    const stopAfterDim = await targetPage
      .locator("#__wbr_stop_btn__")
      .boundingBox();
    const discardAfterDim = await targetPage
      .locator("#__wbr_discard_btn__")
      .boundingBox();
    expect(stopAfterDim).not.toBeNull();
    expect(discardAfterDim).not.toBeNull();
    expect(Math.abs(stopBeforeDim!.x - stopAfterDim!.x)).toBeLessThan(1);
    expect(Math.abs(discardBeforeDim!.x - discardAfterDim!.x)).toBeLessThan(1);
    logE2e("Widget soft-dimmed with all buttons visible and zero x-shift");

    // 6. 鼠标重新移入挂件后立即恢复完整亮度
    await widget.hover();
    await expect(widget).not.toHaveClass(/__wbr_idle_dim__/, {
      timeout: 1_000,
    });
    logE2e("Widget restored full brightness on hover");
  });

  test("WIDGET-003: renders in English when user language preference is set to English and updates synchronously on language toggle", async ({
    context,
    serviceWorker,
    mediaProbe,
    openActionPopup,
    serverUrl,
  }) => {
    // 1. 设置用户语言偏好为英文
    await serviceWorker.evaluate(async () => {
      await chrome.storage.sync.set({ user_language_preference: "en-US" });
    });
    logE2e("Set user_language_preference to en-US before recording");

    // 2. 打开测试网页
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    // 3. 启动录制
    const startPopup = await openActionPopup(targetPage);
    await startPopup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await startPopup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await startPopup.click('[data-testid="start-recording-btn"]');
    logE2e("Started recording via Action Popup with English preference");
    await startPopup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);

    // 4. 断言：挂件上的所有文本必须是英文，绝不能出现中文
    const widget = targetPage.locator("#__wbr_recording_widget__");
    await widget.waitFor({ state: "visible", timeout: 5_000 });
    await widget.hover(); // 展开挂件

    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    const issueBtn = targetPage.locator("#__wbr_issue_btn__");
    const dragHandle = targetPage.locator(".__wbr_drag_handle");

    await expect(stopBtn).toContainText("Stop & Export");
    await expect(issueBtn).toContainText("Pinpoint Issue");
    await expect(dragHandle).toHaveAttribute("title", "Drag to move");
    logE2e(
      "Widget verified in English: Stop & Export / Pinpoint Issue / Drag to move"
    );

    // 5. 模拟在运行中切换语言为中文 (zh-CN)
    await serviceWorker.evaluate(async () => {
      await chrome.storage.sync.set({ user_language_preference: "zh-CN" });
    });
    await expect(stopBtn).toContainText("结束并导出", { timeout: 3_000 });
    await expect(issueBtn).toContainText("圈出问题", { timeout: 3_000 });
    await expect(dragHandle).toHaveAttribute("title", "拖拽移动位置", {
      timeout: 3_000,
    });
    logE2e("Widget dynamically switched to Chinese upon storage update");

    // 6. 再次切换回英文 (en-US)
    await serviceWorker.evaluate(async () => {
      await chrome.storage.sync.set({ user_language_preference: "en-US" });
    });
    await expect(stopBtn).toContainText("Stop & Export", { timeout: 3_000 });
    await expect(issueBtn).toContainText("Pinpoint Issue", { timeout: 3_000 });
    logE2e("Widget dynamically switched back to English");

    // 7. 停止录制并完成导出
    await stopBtn.click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    logE2e("Export completed cleanly after i18n testing");
  });

  test("WIDGET-004: discards active recording via two-step confirm without exporting ZIP or opening Preview", async ({
    context,
    extensionId,
    openActionPopup,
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

    const startPopup = await openActionPopup(targetPage);
    await startPopup.waitForSelector('[data-testid="record-panel"]');
    await startPopup.click('[data-testid="start-recording-btn"]');
    await startPopup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    await mediaProbe.waitForMediaChunkCountGreaterThan(session.id, 0, 5_000);

    // 产生交互、网络与控制台证据
    await targetPage.locator('[data-testid="test-click-btn"]').click();
    await targetPage.locator('[data-testid="test-fetch-btn"]').click();
    await targetPage.locator('[data-testid="test-error-btn"]').click();
    await mediaProbe.waitForEvidenceCounts(session.id, {
      interactionCount: 3,
      consoleCount: 2,
      networkCount: 1,
    });

    const widget = targetPage.locator("#__wbr_recording_widget__");
    await widget.waitFor({ state: "visible", timeout: 5_000 });
    await widget.hover();

    const discardBtn = targetPage.locator("#__wbr_discard_btn__");
    await expect(discardBtn).toBeVisible();

    // 1. 第一次点击进入确认态，不立即销毁录制
    await discardBtn.click();
    await expect(discardBtn).toHaveClass(/__wbr_confirming__/);
    await expect(discardBtn).toContainText(/(确认丢弃|Confirm Discard)/);
    expect((await mediaProbe.activeSession())?.id).toBe(session.id);

    const baselineDownloads = await mediaProbe.evaluateWorker(async () => {
      const items = await chrome.downloads.search({});
      return items.length;
    }, undefined);

    // 2. 第二次点击确认丢弃
    await discardBtn.click();

    const toast = targetPage.locator("#__wbr_toast__");
    await expect(toast).toBeVisible({ timeout: 5_000 });
    await expect(toast).toContainText(/(已丢弃|discard)/i);

    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
    await expect
      .poll(() => mediaProbe.activeSession(), { timeout: 5_000 })
      .toBeUndefined();
    await expect
      .poll(() => mediaProbe.getSession(session.id), { timeout: 5_000 })
      .toBeUndefined();
    expect(await mediaProbe.isOffscreenRecording(session.id)).toBe(false);
    await expect
      .poll(() => mediaProbe.getBadgeText(targetTabId!), { timeout: 3_000 })
      .toBe("");

    // 不应打开 Preview 且不应新增 ZIP 下载
    await targetPage.waitForTimeout(800);
    const previewPages = context
      .pages()
      .filter((p) =>
        p.url().includes(`chrome-extension://${extensionId}/preview.html`)
      );
    expect(previewPages.length).toBe(0);

    const finalDownloads = await mediaProbe.evaluateWorker(async () => {
      const items = await chrome.downloads.search({});
      return items.length;
    }, undefined);
    expect(finalDownloads).toBe(baselineDownloads);
    logE2e("WIDGET-004 discard recording assertions passed cleanly");
  });
});
