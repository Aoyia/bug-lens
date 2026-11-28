import fs from "node:fs";
import { unzipSync } from "fflate";
import { test, expect } from "../fixtures/extension.ts";
import { parseChromeShortcut } from "../fixtures/native-shortcut.ts";
import { withOsInteractionLock } from "../fixtures/os-mutex.ts";

test.describe("Bug Lens Screenshot Entrypoints & Mutual Exclusion E2E", () => {
  test("SHOT-ENTRY-001: triggers independent screenshot via real Action Popup button and exports valid ZIP", async ({
    context,
    openActionPopup,
    waitForPopupClosed,
    serverUrl,
  }) => {
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl, { waitUntil: "domcontentloaded" });
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="take-screenshot-btn"]');
    await popup.click('[data-testid="take-screenshot-btn"]');
    await popup.dispose();
    await waitForPopupClosed();

    const host = targetPage.locator("#bug-lens-screenshot-host");
    await expect(host).toBeVisible({ timeout: 5_000 });

    await targetPage.mouse.move(220, 220);
    await targetPage.mouse.down();
    await targetPage.mouse.move(680, 480, { steps: 8 });
    await targetPage.mouse.up();

    const downloadPromise = targetPage.waitForEvent("download");
    await targetPage.keyboard.press("Enter");
    const download = await downloadPromise;

    await expect(host).toBeHidden({ timeout: 5_000 });
    expect(download.suggestedFilename()).toMatch(
      /^bug-lens-screenshot-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.zip$/
    );

    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const unzipped = unzipSync(new Uint8Array(fs.readFileSync(downloadPath!)));
    expect(unzipped["screenshot.jpg"]).toBeDefined();
    expect(unzipped["ai-prompt.md"]).toBeDefined();
    expect(unzipped["dom-context.json"]).toBeDefined();
    expect(unzipped["environment.json"]).toBeDefined();
  });

  test("SHOT-ENTRY-002: triggers independent screenshot via global take-screenshot shortcut and cancels with Escape", async ({
    context,
    serviceWorker,
    nativeShortcutDriver,
    serverUrl,
  }) => {
    const commands = await serviceWorker.evaluate(async () =>
      chrome.commands.getAll()
    );
    const shotCommand = commands.find(
      (entry) => entry.name === "take-screenshot"
    );
    expect(shotCommand?.shortcut).toBeTruthy();

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl, { waitUntil: "domcontentloaded" });

    await withOsInteractionLock(
      async () => {
        await targetPage.bringToFront();
        await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
          timeout: 2_000,
        });
        await nativeShortcutDriver.press(
          parseChromeShortcut(shotCommand!.shortcut!)
        );
      },
      { label: "take-screenshot-shortcut" }
    );

    const host = targetPage.locator("#bug-lens-screenshot-host");
    await expect(host).toBeVisible({ timeout: 5_000 });

    await targetPage.keyboard.press("Escape");
    await expect(host).toBeHidden({ timeout: 5_000 });
  });

  test("SHOT-MUTEX-001: enforces bidirectional mutual exclusion between screenshot overlay and video recording", async ({
    context,
    serviceWorker,
    openActionPopup,
    activeTabId,
    mediaProbe,
    nativeShortcutDriver,
    serverUrl,
  }) => {
    const commands = await serviceWorker.evaluate(async () =>
      chrome.commands.getAll()
    );
    const shotShortcut = commands.find(
      (entry) => entry.name === "take-screenshot"
    )?.shortcut;
    const recordShortcut = commands.find(
      (entry) => entry.name === "start-recording"
    )?.shortcut;
    expect(shotShortcut).toBeTruthy();
    expect(recordShortcut).toBeTruthy();

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl, { waitUntil: "domcontentloaded" });
    await targetPage.bringToFront();
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    // 1. 截图激活期间禁止启动录制（快捷键 + 后台消息双重验证）
    await withOsInteractionLock(
      async () => {
        await targetPage.bringToFront();
        await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
          timeout: 2_000,
        });
        await nativeShortcutDriver.press(parseChromeShortcut(shotShortcut!));
      },
      { label: "mutex-open-screenshot" }
    );

    const host = targetPage.locator("#bug-lens-screenshot-host");
    await expect(host).toBeVisible({ timeout: 5_000 });

    await withOsInteractionLock(
      async () => {
        await nativeShortcutDriver.press(parseChromeShortcut(recordShortcut!));
      },
      { label: "mutex-try-start-recording" }
    );
    await targetPage.waitForTimeout(300);
    expect(await mediaProbe.activeSession()).toBeUndefined();

    const startWhileShotRes = await mediaProbe.evaluateWorker(
      async (tabId: number) => {
        const runtime = (self as any).__BUGLENS_BACKGROUND_RUNTIME__;
        return runtime.handleMessage(
          {
            protocolVersion: 3,
            messageId: crypto.randomUUID(),
            target: "background",
            type: "session/start",
            payload: {
              tabId,
              commandId: crypto.randomUUID(),
              options: { captureVideo: true },
            },
            sentAt: Date.now(),
          },
          {}
        );
      },
      targetTabId!
    );
    expect((startWhileShotRes as { ok?: boolean }).ok).toBe(false);
    expect(await mediaProbe.activeSession()).toBeUndefined();

    await targetPage.keyboard.press("Escape");
    await expect(host).toBeHidden({ timeout: 5_000 });

    // 2. 录制进行期间禁止触发独立截图（快捷键 + screenshot/trigger 双重验证）
    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="start-recording-btn"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);

    await withOsInteractionLock(
      async () => {
        await targetPage.bringToFront();
        await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
          timeout: 2_000,
        });
        await nativeShortcutDriver.press(parseChromeShortcut(shotShortcut!));
      },
      { label: "mutex-try-screenshot-during-record" }
    );
    await targetPage.waitForTimeout(300);
    await expect(host).toHaveCount(0);

    await mediaProbe.evaluateWorker(async (tabId: number) => {
      const runtime = (self as any).__BUGLENS_BACKGROUND_RUNTIME__;
      await runtime.handleMessage(
        {
          protocolVersion: 3,
          messageId: crypto.randomUUID(),
          target: "background",
          type: "screenshot/trigger",
          payload: { tabId },
          sentAt: Date.now(),
        },
        {}
      );
    }, targetTabId!);
    await targetPage.waitForTimeout(200);
    await expect(host).toHaveCount(0);
    expect((await mediaProbe.activeSession())?.id).toBe(session.id);

    // 清理停止录制
    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
  });
});
