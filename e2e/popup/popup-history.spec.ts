import { test, expect } from "../fixtures/extension.ts";

test.describe("Bug Lens Popup History Management E2E", () => {
  test("POPUP-HIST-001: covers history switch, search, two-stage Escape, inline rename, preview open, delete, and resume", async ({
    context,
    openActionPopup,
    waitForPopupClosed,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(serverUrl, { waitUntil: "domcontentloaded" });
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    // 1. 录制一条真实会话并停止（切换到 silentExport 保持当前页面流转不被预览页打断）
    await mediaProbe.evaluateWorker(async () => {
      const stored = await chrome.storage.local.get("app-settings");
      const prev =
        (stored?.["app-settings"] as Record<string, unknown> | undefined) ?? {};
      const prevWorkflow =
        (prev.workflow as Record<string, unknown> | undefined) ?? {};
      await chrome.storage.local.set({
        "app-settings": {
          ...prev,
          workflow: { ...prevWorkflow, stopAction: "silentExport" },
        },
      });
    }, undefined);

    const startPopup = await openActionPopup(targetPage);
    await startPopup.waitForSelector('[data-testid="start-recording-btn"]');
    await startPopup.click('[data-testid="start-recording-btn"]');
    await startPopup.evaluate("window.close()").catch(() => undefined);
    await startPopup.dispose();
    await targetPage.bringToFront();
    await waitForPopupClosed();

    const realSession = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(realSession.id, targetTabId!);

    await targetPage.locator('[data-testid="test-click-btn"]').click();
    await mediaProbe.waitForEvidenceCounts(realSession.id, {
      interactionCount: 1,
    });

    await targetPage.locator("#__wbr_stop_btn__").click();
    const firstDownload = await mediaProbe.waitForExportDownload();
    expect(firstDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);

    // 2. 注入第 2 条带可恢复中断标记的会话到 IndexedDB
    const interruptedId = `interrupted-${Date.now()}`;
    await mediaProbe.evaluateWorker(
      async ({ sessionId, url }: { sessionId: string; url: string }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open("web-bug-recorder", 7);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const now = Date.now();
        const record = {
          id: sessionId,
          schemaVersion: 2,
          extensionVersion: chrome.runtime.getManifest().version,
          status: "PREVIEW_READY",
          target: {
            tabId: 999999,
            initialUrl: url,
            initialTitle: "Interrupted Checkout Bug",
          },
          options: {
            captureVideo: true,
            captureAudio: false,
            captureScreenshots: true,
            captureConsole: true,
            captureNetwork: true,
            captureNetworkBodies: true,
            captureFullResponseBody: false,
            captureFrameworkState: true,
            privacyMode: "safe",
            captureSource: "tab",
            autoTrackDerivedTabs: true,
            mediaTimesliceMs: 1000,
            videoBitsPerSecond: 2500000,
            maxSessionBytes: 52428800,
            maxResponseBodyBytes: 131072,
          },
          timeline: {
            createdAtEpochMs: now - 60_000,
            startedAtEpochMs: now - 59_000,
            stoppedAtEpochMs: now - 30_000,
            durationMs: 29_000,
          },
          quality: {
            overall: "partial",
            interactionCount: 0,
            confirmedInteractionCount: 0,
            primaryScreenshotCount: 0,
            fallbackScreenshotCount: 0,
            unavailableScreenshotCount: 0,
            issueSceneCount: 0,
            partialIssueSceneCount: 0,
            consoleEntryCount: 0,
            networkEntryCount: 0,
            issues: [
              {
                code: "SESSION_INTERRUPTED_BY_BROWSER_RESTART",
                message: "Browser restarted during recording",
                source: "storage",
                recoverable: true,
                occurredAt: now - 30_000,
              },
            ],
          },
          nonce: crypto.randomUUID(),
          storage: { usedBytes: 1024 },
        };
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("sessions", "readwrite");
          tx.objectStore("sessions").put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      },
      { sessionId: interruptedId, url: serverUrl }
    );

    // 3. 打开 Popup 切至历史视图，验证搜索框自动聚焦与两段式 Escape
    let popup = await openActionPopup(targetPage);
    await popup.waitForSelector("#main-header .header-actions button");
    await popup.click("#main-header .header-actions button:first-child");
    await popup.waitForSelector("#history-header");

    await expect
      .poll(async () => popup.isVisible("#history-header"), { timeout: 3_000 })
      .toBe(true);
    await expect
      .poll(
        async () => popup.evaluate<string>("document.activeElement?.id || ''"),
        { timeout: 3_000 }
      )
      .toBe("search");
    await expect
      .poll(
        async () =>
          popup.evaluate<number>(
            "document.querySelectorAll('#sessions .session').length"
          ),
        { timeout: 5_000 }
      )
      .toBe(2);

    // 搜索过滤（防抖 300ms）
    await popup.fill("#search", "Interrupted");
    await expect
      .poll(
        async () =>
          popup.evaluate<number>(
            "document.querySelectorAll('#sessions .session').length"
          ),
        { timeout: 3_000 }
      )
      .toBe(1);

    // 第一下 Escape：仅清空搜索词，停留在历史视图
    await popup.pressKey("Escape", 27, "Escape");
    await expect
      .poll(
        async () =>
          popup.evaluate<string>(
            "document.querySelector('#search')?.value ?? ''"
          ),
        { timeout: 3_000 }
      )
      .toBe("");
    await expect
      .poll(
        async () =>
          popup.evaluate<number>(
            "document.querySelectorAll('#sessions .session').length"
          ),
        { timeout: 3_000 }
      )
      .toBe(2);
    expect(await popup.isVisible("#history-header")).toBe(true);

    // 第二下 Escape：返回录制视图
    await popup.pressKey("Escape", 27, "Escape");
    await expect
      .poll(async () => popup.isVisible("#record-view"), { timeout: 3_000 })
      .toBe(true);
    expect(await popup.isVisible("#history-header")).toBe(false);

    // 4. 切回历史视图，内联重命名真实会话并验证持久化
    await popup.click("#main-header .header-actions button:first-child");
    await expect
      .poll(async () => popup.isVisible("#history-header"), { timeout: 3_000 })
      .toBe(true);

    await popup.evaluate(
      `(() => {
        const cards = Array.from(document.querySelectorAll('#sessions .session'));
        const target = cards.find((c) => !c.getAttribute('aria-label')?.includes('Interrupted Checkout Bug'));
        const editBtn = target?.querySelector('.btn-edit-title');
        if (!(editBtn instanceof HTMLElement)) throw new Error('missing .btn-edit-title');
        editBtn.click();
      })()`
    );
    await popup.fill(".session-title-input", "E2E 重命名会话");
    await popup.pressKey("Enter", 13, "Enter");

    await expect
      .poll(
        async () => (await mediaProbe.getSession(realSession.id))?.customTitle,
        { timeout: 5_000 }
      )
      .toBe("E2E 重命名会话");

    // 5. 从历史卡片打开 Preview，验证打开后关闭并回到目标页
    await popup.evaluate(
      `(() => {
        const card = Array.from(document.querySelectorAll('#sessions .session')).find(
          (c) => c.getAttribute('aria-label') === 'E2E 重命名会话'
        );
        const btn = card?.querySelector('.btn-open-preview');
        if (!(btn instanceof HTMLElement)) throw new Error('missing .btn-open-preview');
        btn.click();
      })()`
    );
    await popup.evaluate("window.close()").catch(() => undefined);
    await popup.dispose();
    await waitForPopupClosed();

    const previewTargetSubstr = `/preview.html?sessionId=${realSession.id}`;
    await expect
      .poll(
        () =>
          context.pages().find((p) => p.url().includes(previewTargetSubstr)),
        { timeout: 5_000 }
      )
      .toBeDefined();
    const openedPreview = context
      .pages()
      .find((p) => p.url().includes(previewTargetSubstr))!;
    await openedPreview.close();

    // 6. 重新打开 Popup 删除已重命名会话，再点击「继续录制」续录中断会话
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });
    popup = await openActionPopup(targetPage);
    await popup.waitForSelector("#main-header .header-actions button");
    await popup.click("#main-header .header-actions button:first-child");
    await expect
      .poll(
        async () =>
          popup.evaluate<number>(
            "document.querySelectorAll('#sessions .session').length"
          ),
        { timeout: 5_000 }
      )
      .toBe(2);

    await popup.evaluate(
      `(() => {
        const card = Array.from(document.querySelectorAll('#sessions .session')).find(
          (c) => c.getAttribute('aria-label') === 'E2E 重命名会话'
        );
        const delBtn = card?.querySelector('.btn-delete-icon');
        if (!(delBtn instanceof HTMLElement)) throw new Error('missing .btn-delete-icon');
        delBtn.click();
      })()`
    );
    await expect
      .poll(
        async () =>
          popup.evaluate<number>(
            "document.querySelectorAll('#sessions .session').length"
          ),
        { timeout: 5_000 }
      )
      .toBe(1);
    expect(await mediaProbe.getSession(realSession.id)).toBeUndefined();

    // 点击中断会话的「继续录制」
    await popup.click(".btn-continue-sm");
    await expect
      .poll(
        async () => {
          const err = await popup.evaluate<string>(
            "document.querySelector('#error .error-text')?.textContent?.trim() || ''"
          );
          if (err) return `ERR:${err}`;
          const recVisible = await popup.isVisible("#record-view");
          return recVisible ? "RECORD_VIEW" : "WAITING";
        },
        { timeout: 5_000 }
      )
      .toBe("RECORD_VIEW");
    await popup.evaluate("window.close()").catch(() => undefined);
    await popup.dispose();
    await waitForPopupClosed();

    const resumedSession = await mediaProbe.waitForSession(
      targetTabId!,
      10_000,
      (s) => s.resumedFromSessionId === interruptedId
    );
    expect(resumedSession.resumedFromSessionId).toBe(interruptedId);
    await mediaProbe.waitForActive(resumedSession.id, targetTabId!, 10_000);

    await targetPage.bringToFront();
    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopBtn).toBeVisible({ timeout: 5_000 });
    await stopBtn.click();
    const resumedDownload = await mediaProbe.waitForExportDownload();
    expect(resumedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
  });
});
