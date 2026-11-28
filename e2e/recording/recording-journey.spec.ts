import { test, expect } from "../fixtures/extension.ts";

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E][${new Date().toISOString()}] ${message}${suffix}`
  );
}

test.describe("Bug Lens Chrome Extension E2E User Journey", () => {
  test("REC-001: records the active tab through a trusted extension invocation", async ({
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

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    logE2e("Target page loaded", { url: targetPage.url() });

    const startPopup = await openActionPopup(targetPage);
    await startPopup.waitForSelector('[data-testid="record-panel"]');
    expect(await startPopup.isVisible('[data-testid="record-panel"]')).toBe(
      true
    );
    expect(await startPopup.text("#url")).toBe(serverUrl);
    const targetTabId = await startPopup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();
    logE2e("Real Action Popup is ready", { targetTabId, targetUrl: serverUrl });
    await startPopup.click('[data-testid="start-recording-btn"]');
    logE2e("Clicked start recording through the real Action Popup");
    await startPopup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    const activeMedia = await mediaProbe.waitForActive(
      session.id,
      targetTabId!
    );
    logE2e("Recording became active", {
      sessionId: session.id,
      sessionStatus: activeMedia.session?.status,
      captureStatus: activeMedia.capture?.status,
      offscreenActive: activeMedia.offscreenActive,
    });
    expect(await mediaProbe.isOffscreenRecording(session.id)).toBe(true);

    await targetPage.bringToFront();
    // 页面焦点为截图关键前置条件，若未获得焦点应显式超时报错
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    // 控制极简敏捷间隔（已在产品层面由 captureVisibleTab 队列保护频次）
    await targetPage.locator('[data-testid="test-click-btn"]').click();
    await expect(targetPage.locator("#output")).toContainText(
      "点击已被成功记录"
    );
    logE2e("Recorded click interaction");

    await targetPage.waitForTimeout(350);

    await targetPage.locator('[data-testid="test-fetch-btn"]').click();
    await expect(targetPage.locator("#output")).toContainText("Fetch 请求成功");
    logE2e("Recorded fetch interaction");

    await targetPage.waitForTimeout(350);

    await targetPage.locator('[data-testid="test-error-btn"]').click();
    await expect(targetPage.locator("#output")).toHaveText("控制台报错已触发");
    logE2e("Recorded console error interaction");

    const stopButton = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopButton).toBeVisible();
    await mediaProbe.waitForMediaChunkCountGreaterThan(session.id, 0, 5_000);

    // 显式切换为第二阶段静默导出模式，验证静默直出契约（不打开预览页）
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

    // 业务契约：静默导出模式下点击「结束并导出」应直出证据包下载，不打开预览页
    logE2e("Clicking the visible in-page stop control");
    await stopButton.click();
    // Playwright 捕获不到扩展后台发起的下载，改由 chrome.downloads API 轮询验证
    const exportedDownload = await mediaProbe.waitForExportDownload();
    logE2e("Silent export download completed", {
      filename: exportedDownload.filename,
      state: exportedDownload.state,
      totalBytes: exportedDownload.totalBytes,
    });
    expect(exportedDownload.state).toBe("complete");
    expect(exportedDownload.totalBytes ?? 0).toBeGreaterThan(0);

    const evidence = await mediaProbe.persistedEvidence(session.id);
    const totalMediaBytes = evidence.mediaChunks.reduce(
      (total, chunk) => total + chunk.byteLength,
      0
    );
    logE2e("Persisted evidence loaded", {
      sessionStatus: evidence.session?.status,
      overallQuality: evidence.session?.quality.overall,
      mediaChunks: evidence.mediaChunks.length,
      mediaBytes: totalMediaBytes,
      interactions: evidence.interactionCount,
      consoleEntries: evidence.consoleCount,
      networkEntries: evidence.networkCount,
      qualityIssues: evidence.session?.quality.issues,
    });

    // --- 二、收紧质量契约与确定性断言 ---
    expect(evidence.session?.status).toBe("PREVIEW_READY");
    expect(evidence.session?.quality.overall).toBe("complete");
    expect(evidence.session?.quality.issues).toEqual([]);

    // 验证 session.target.tabId 与实际录制标签一致
    expect(evidence.session?.target.tabId).toBe(targetTabId);

    // 精确数量断言（与测试动作精确对应）
    expect(evidence.interactionCount).toBe(3);
    expect(evidence.consoleCount).toBe(2);
    expect(evidence.networkCount).toBe(1);
    expect(evidence.session?.quality.primaryScreenshotCount).toBe(3);

    // 验证 3 条交互的截图状态均为 captured，且具有 assetId
    expect(evidence.interactions.length).toBe(3);
    for (const interaction of evidence.interactions) {
      expect(interaction.screenshot.status).toBe("captured");
      expect(interaction.screenshot.assetId).toBeTruthy();
    }

    // 验证截图资产真实存在且非空
    const screenshotAssets = evidence.evidenceAssets.filter(
      (asset) => asset.kind === "interaction-screenshot"
    );
    expect(screenshotAssets.length).toBe(3);
    for (const asset of screenshotAssets) {
      expect(asset.byteLength).toBeGreaterThan(0);
      expect(["image/png", "image/jpeg"]).toContain(asset.mimeType);
    }

    // 验证媒体分片连续且非空
    expect(evidence.mediaChunks.length).toBeGreaterThan(0);
    expect(totalMediaBytes).toBeGreaterThan(0);
    expect(
      evidence.mediaChunks.every((chunk, index) => chunk.sequence === index)
    ).toBe(true);
    expect(
      evidence.mediaChunks.every(
        (chunk) =>
          chunk.mimeType.includes("video/webm") ||
          chunk.mimeType.includes("video/mp4")
      )
    ).toBe(true);

    // 严格时间戳校验：必须持久化真实的 startedAtEpochMs/stoppedAtEpochMs/durationMs，不使用 Date.now() 兜底
    const startedAt = evidence.session?.timeline.startedAtEpochMs;
    const stoppedAt = evidence.session?.timeline.stoppedAtEpochMs;
    const durationMs = evidence.session?.timeline.durationMs;

    expect(typeof startedAt).toBe("number");
    expect(typeof stoppedAt).toBe("number");
    expect(typeof durationMs).toBe("number");
    expect(startedAt!).toBeGreaterThan(0);
    expect(stoppedAt!).toBeGreaterThanOrEqual(startedAt!);
    expect(durationMs!).toBe(stoppedAt! - startedAt!);
    expect(durationMs!).toBeGreaterThan(0);

    const allEvidenceItems = [
      ...evidence.interactions,
      ...evidence.consoleEntries,
      ...evidence.networkEntries,
    ];
    for (const item of allEvidenceItems) {
      let timestamp =
        item.createdAt ??
        item.createdAtEpochMs ??
        item.occurredAt ??
        item.timestamp ??
        0;
      if (timestamp > 1e14) {
        timestamp = Math.floor(timestamp / 1000);
      }
      expect(timestamp).toBeGreaterThanOrEqual(startedAt!);
      expect(timestamp).toBeLessThanOrEqual(stoppedAt! + 1000); // 1s 宽松缓冲以适应时间戳记录时序
    }

    // 静默导出成功：会话停留在 PREVIEW_READY 且不挂起预览（previewPending 清空）
    expect(evidence.session?.previewPending).toBe(false);

    // 验证证据包已真实落盘且为合法 ZIP（静默导出不打开 Preview，直接产出证据包）
    const archivePath = exportedDownload.filename;
    expect(archivePath).toBeTruthy();
    const { readFileSync, mkdtempSync, mkdirSync, writeFileSync } =
      await import("node:fs");
    const path = await import("node:path");
    const os = await import("node:os");
    const { unzipSync } = await import("fflate");

    const zipBuffer = readFileSync(archivePath);
    const zipHeader = zipBuffer.subarray(0, 4);
    expect(zipHeader.toString("latin1").startsWith("PK")).toBe(true);

    const unzipped = unzipSync(new Uint8Array(zipBuffer));
    expect(unzipped["README.md"]).toBeDefined();
    expect(unzipped["AI_PROMPT.md"]).toBeDefined();
    expect(unzipped["report.html"]).toBeDefined();
    expect(unzipped["report.html"]!.byteLength).toBeGreaterThan(500);
    expect(unzipped["assets/report.js"]).toBeDefined();
    expect(unzipped["assets/report.js"]!.byteLength).toBeGreaterThan(0);
    expect(unzipped["assets/report.css"]).toBeDefined();
    expect(unzipped["assets/report.css"]!.byteLength).toBeGreaterThan(0);
    expect(unzipped["assets/icon_idle.png"]).toBeDefined();
    expect(unzipped["assets/icon_idle.png"]!.byteLength).toBeGreaterThan(0);
    expect(unzipped["data/session-data.js"]).toBeDefined();
    expect(unzipped["data/network-details.js"]).toBeDefined();

    // 验证解压后离线报告可直接在无服务器环境下本地打开并正确渲染
    const extractDir = mkdtempSync(
      path.join(os.tmpdir(), "playwright-silent-export-")
    );
    for (const [key, data] of Object.entries(unzipped)) {
      const targetPath = path.join(extractDir, key);
      mkdirSync(path.dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, data);
    }
    const offlineReportUrl = `file://${path.join(extractDir, "report.html")}`;
    const reportPage = await context.newPage();
    await reportPage.goto(offlineReportUrl, {
      waitUntil: "domcontentloaded",
    });
    await expect(reportPage.locator("#title")).toHaveText(
      evidence.session?.target.initialTitle ?? ""
    );
    await reportPage.close();

    logE2e("Silent export archive and offline report.html verified", {
      path: archivePath,
      htmlBytes: unzipped["report.html"]!.byteLength,
    });

    // --- 三、停止后的资源清理断言 ---
    // 1. 目标 tab 不再处于 active/pending tabCapture
    const stoppedCapture = await mediaProbe.evaluateWorker(
      async () => chrome.tabCapture.getCapturedTabs(),
      undefined
    );
    const targetTabCapture = stoppedCapture.find(
      (entry) => entry.tabId === targetTabId
    );
    expect(targetTabCapture?.status).not.toBe("active");
    expect(targetTabCapture?.status).not.toBe("pending");

    // 2. Offscreen Recorder 不再 recording/paused
    expect(await mediaProbe.isOffscreenRecording(session.id)).toBe(false);

    // 3. 页面内 Bug Lens 录制浮层已经移除
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);

    // 4. IndexedDB 中不存在错误的 active-session 指针
    //    clearActive 在静默导出成功分支执行；短轮询规避与下载落盘之间的时序抖动
    const activeDeadline = Date.now() + 3_000;
    let activeSessionAfterStop = await mediaProbe.activeSession();
    while (activeSessionAfterStop && Date.now() < activeDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      activeSessionAfterStop = await mediaProbe.activeSession();
    }
    expect(activeSessionAfterStop).toBeUndefined();

    // 5. 静默导出不自动打开 Preview（直出导出，业务契约）
    const previewPages = context
      .pages()
      .filter((p) =>
        p.url().includes(`chrome-extension://${extensionId}/preview.html`)
      );
    expect(previewPages.length).toBe(0);

    // 6. Chrome Action badge 恢复为空闲状态
    const badgeText = await mediaProbe.getBadgeText(targetTabId!);
    expect(badgeText).toBe("");

    logE2e("All REC-001 Golden Path assertions passed cleanly");
  });
});
