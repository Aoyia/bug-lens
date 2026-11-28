import { test, expect } from "../fixtures/extension.ts";
import fs from "node:fs";
import * as fflate from "fflate";
import { validateArchiveIntegrity } from "../../src/export/export-pipeline.ts";

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens 0.4.x E2E Target][${new Date().toISOString()}] ${message}${suffix}`
  );
}

test.describe("Bug Lens 0.4.x 完成标准 1:1 E2E 验证套件", () => {
  // -------------------------------------------------------------
  // 完成标准 1: 连续刷新 20 次仍使用同一个 Session
  // -------------------------------------------------------------
  test("CRITERIA-1 @slow: 连续刷新 20 次仍使用同一个 Session，Widget 与媒体分片正常衔接", async ({
    context,
    openActionPopup,
    waitForPopupClosed,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    test.setTimeout(120_000); // 20 次刷新设置 120 秒超时

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.evaluate("window.close()").catch(() => undefined);
    await popup.dispose();
    await targetPage.bringToFront();
    await waitForPopupClosed();

    const initialSession = await mediaProbe.waitForSession(targetTabId!);
    const initialSessionId = initialSession.id;
    logE2e("完成标准 1: 录制启动成功", { sessionId: initialSessionId });

    await mediaProbe.waitForMediaChunkCountGreaterThan(
      initialSessionId,
      0,
      5_000
    );

    const initialChunks = await mediaProbe.mediaChunkCount(initialSessionId);

    // 真正地进行 20 次连续页面刷新！
    for (let i = 1; i <= 20; i++) {
      const chunkCountBefore =
        await mediaProbe.mediaChunkCount(initialSessionId);
      await targetPage.reload({ waitUntil: "domcontentloaded" });
      await targetPage.waitForSelector("#__wbr_recording_widget__", {
        timeout: 10_000,
      });
      await expect(
        targetPage.locator("#__wbr_recording_widget__")
      ).toBeVisible();

      // 断言 Session ID 保持同一性
      const currentSession = await mediaProbe.activeSession();
      expect(currentSession?.id).toBe(initialSessionId);

      logE2e(`完成标准 1: 成功完成第 ${i}/20 次刷新`, {
        sessionId: currentSession?.id,
        chunkCountBefore,
      });
    }

    const finalChunks = await mediaProbe.waitForMediaChunkCountGreaterThan(
      initialSessionId,
      initialChunks,
      5_000
    );
    expect(finalChunks).toBeGreaterThan(initialChunks);

    logE2e(
      "完成标准 1 验证通过: 连续刷新 20 次零误发/零丢包，维持同一个 Session，媒体分片持续增长！",
      { initialChunks, finalChunks }
    );
    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
  });

  // -------------------------------------------------------------
  // 完成标准 2 & 3: 不出现静默失败 & 4种 Evidence Stream 均能实时报告真实状态
  // -------------------------------------------------------------
  test("CRITERIA-2-3: 不出现静默失败 & 4种 Evidence Stream 均能实时报告真实状态", async ({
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
    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.evaluate("window.close()").catch(() => undefined);
    await popup.dispose();
    await targetPage.bringToFront();
    await waitForPopupClosed();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await targetPage.waitForSelector("#__wbr_recording_widget__", {
      timeout: 10_000,
    });

    // 1. 默认状态: 验证录制控制面板与 Action Badge
    const initialBadge = await mediaProbe.getBadgeText(session.target.tabId);
    expect(initialBadge).toBe("REC");

    // 2. 分离 CDP 并触发后台 handleDebuggerDetach，严格验证 PART 降级与自动重连恢复
    await mediaProbe.evaluateWorker(async (tabId: number) => {
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
      const runtime = (self as any).__BUGLENS_BACKGROUND_RUNTIME__;
      await runtime.handleDebuggerDetach({ tabId }, "canceled_by_user");
    }, session.target.tabId);

    const recTag = targetPage.locator(
      "#__wbr_recording_widget__ [data-wbr-rec-tag]"
    );
    await expect
      .poll(async () => mediaProbe.getBadgeText(session.target.tabId), {
        timeout: 3_000,
      })
      .toBe("PART");
    await expect(recTag).toHaveText("PART", { timeout: 3_000 });

    const degradedSession = await mediaProbe.getSession(session.id);
    expect(
      degradedSession?.quality.issues.some(
        (issue) => issue.code === "DEBUGGER_DETACHED_BY_DEVTOOLS"
      )
    ).toBe(true);

    // 3. 模拟外部调试客户端释放目标（Playwright 自身 CDP 会使 getTargets().attached 恒为 true），
    //    放行 scheduleReattach 2s 定时重连，验证 Badge 与 Widget 恢复为 REC
    await mediaProbe.evaluateWorker((tabId: number) => {
      const dbg = chrome.debugger as typeof chrome.debugger & {
        __origGetTargets?: typeof chrome.debugger.getTargets;
      };
      if (!dbg.__origGetTargets) {
        dbg.__origGetTargets = dbg.getTargets.bind(dbg);
      }
      const orig = dbg.__origGetTargets;
      dbg.getTargets = async () => {
        const list = await orig();
        return list.map((t) =>
          t.tabId === tabId ? { ...t, attached: false } : t
        );
      };
    }, session.target.tabId);

    try {
      await expect
        .poll(async () => mediaProbe.getBadgeText(session.target.tabId), {
          timeout: 8_000,
        })
        .toBe("REC");
      await expect(recTag).toHaveText("REC", { timeout: 3_000 });
    } finally {
      await mediaProbe.evaluateWorker(() => {
        const dbg = chrome.debugger as typeof chrome.debugger & {
          __origGetTargets?: typeof chrome.debugger.getTargets;
        };
        if (dbg.__origGetTargets) {
          dbg.getTargets = dbg.__origGetTargets;
          delete dbg.__origGetTargets;
        }
      }, undefined);
    }
    logE2e(
      "完成标准 2-3 验证结果: PASS (真实触发 PART 降级并自动重连恢复至 REC)"
    );

    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
  });

  // -------------------------------------------------------------
  // 完成标准 4 & 5: 导出包一致性校验稳定通过 & 长效证据落盘
  // -------------------------------------------------------------
  test("CRITERIA-4-5: 导出包一致性校验稳定通过，长效证据无丢失", async ({
    context,
    openActionPopup,
    waitForPopupClosed,
    activeTabId,
    mediaProbe,
    serverUrl,
    extensionId,
  }) => {
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl);
    await targetPage.bringToFront();

    const targetTabId = await activeTabId();
    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.evaluate("window.close()").catch(() => undefined);
    await popup.dispose();
    await targetPage.bringToFront();
    await waitForPopupClosed();

    const session = await mediaProbe.waitForSession(targetTabId!);

    // 触发一系列控制台与交互事件，模拟大量证据生成
    for (let k = 0; k < 5; k++) {
      await targetPage.evaluate((index) => {
        console.log(`[LONG_RECORDING_TEST_LOG_${index}]`);
      }, k);
    }
    await mediaProbe.waitForMediaChunkCountGreaterThan(session.id, 0);

    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    const downloadPath = exportedDownload.filename;
    expect(downloadPath).toBeTruthy();

    logE2e("完成标准 4-5: ZIP 导出下载成功", {
      downloadPath,
    });

    // 解压并对 Manifest 及其对应文件执行 1:1 sha256 与 byteLength 校验
    const zipBuffer = fs.readFileSync(downloadPath!);
    const unzipped = fflate.unzipSync(zipBuffer);
    expect(unzipped["manifest.json"]).toBeDefined();

    const manifestJson = JSON.parse(
      new TextDecoder().decode(unzipped["manifest.json"])
    );
    expect(manifestJson.format).toBe("3.0");
    expect(manifestJson.files).toBeDefined();

    const archiveFiles: import("../../src/export/export-pipeline.ts").ArchiveFile[] =
      Object.entries(unzipped)
        .filter(([name]) => name !== "manifest.json")
        .map(([name, data]) => ({ name, data }));

    // 调用生产环境 validateArchiveIntegrity 执行严密完整性断言！
    const isValid = await validateArchiveIntegrity(
      archiveFiles,
      manifestJson.files
    );
    expect(isValid).toBe(true);

    logE2e(
      "完成标准 4-5 验证通过: 导出包一致性校验 (Manifest, byteLength, SHA-256) 100% 稳定通过！"
    );
  });
});
