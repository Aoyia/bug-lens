import fs from "node:fs";
import { unzipSync } from "fflate";
import { test, expect } from "../fixtures/extension.ts";

function parseWindowAssignedJson<T>(jsSource: string, varName: string): T {
  const prefix = `window.${varName} = `;
  const idx = jsSource.indexOf(prefix);
  if (idx === -1) {
    throw new Error(`Missing assignment for ${varName}`);
  }
  const body = jsSource
    .slice(idx + prefix.length)
    .trim()
    .replace(/;$/, "");
  return JSON.parse(body) as T;
}

test.describe("Bug Lens SourceMap, FrameworkState & Network cURL E2E", () => {
  test("SM-FW-001: resolves bundle.js.map in browser Preview, renders Vue 3 FrameworkStateTab, and copies cURL", async ({
    context,
    openActionPopup,
    openPreviewPage,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    await context
      .grantPermissions(["clipboard-read", "clipboard-write"])
      .catch(() => {});

    const origin = new URL(serverUrl).origin;
    const formUrl = `${origin}/triage-workbench/?scene=form`;

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(formUrl, { waitUntil: "domcontentloaded" });
    await expect(
      targetPage.locator('[data-testid="form-meta-summary"]')
    ).toContainText("表单字段: 120", { timeout: 10_000 });

    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });
    const targetTabId = await activeTabId();
    expect(targetTabId).toBeTruthy();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!, 10_000);
    await mediaProbe.waitForActive(session.id, targetTabId!, 10_000);

    // 触发网络请求与 ApprovalFormWorkbench.vue 中的未捕获 TypeError
    await targetPage.click("#btn-precheck");
    await expect(targetPage.locator("#precheck-status")).toBeVisible({
      timeout: 5_000,
    });
    await targetPage.click("#btn-submit-approval");
    await expect(targetPage.locator("#submit-error-banner")).toBeVisible({
      timeout: 5_000,
    });

    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { networkCount: 2, consoleCount: 1 },
      10_000
    );

    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload(20_000);
    expect(exportedDownload.state).toBe("complete");

    const previewPage = await openPreviewPage(session.id);
    await previewPage.waitForSelector(".zen-app-frame", { timeout: 10_000 });

    // 1. 通过 Preview 导出 ZIP（内部等待 runtime.waitForSourceMaps()），验证 SourceMap 浏览器端还原
    const downloadPromise = previewPage.waitForEvent("download");
    await previewPage.locator("#export").click();
    const download = await downloadPromise;
    const zipPath = await download.path();
    expect(zipPath).toBeTruthy();

    const unzipped = unzipSync(new Uint8Array(fs.readFileSync(zipPath!)));
    const decoder = new TextDecoder();
    const sessionDataText = decoder.decode(unzipped["data/session-data.js"]!);
    const aiPromptText = decoder.decode(unzipped["AI_PROMPT.md"]!);

    const sessionData = parseWindowAssignedJson<{
      consoleEntries?: Array<{
        level?: string;
        text?: string;
        sourceMappedLocation?: {
          resolved?: boolean;
          originalFile?: string;
        };
      }>;
    }>(sessionDataText, "__BUG_LENS_DATA__");

    const mappedConsoleError = (sessionData.consoleEntries ?? []).find(
      (entry) =>
        entry.level === "error" &&
        entry.sourceMappedLocation?.resolved === true &&
        entry.sourceMappedLocation.originalFile?.includes(
          "ApprovalFormWorkbench.vue"
        )
    );
    expect(mappedConsoleError).toBeDefined();
    expect(aiPromptText).toContain("ApprovalFormWorkbench.vue");

    // 2. 验证 Preview FrameworkStateTab 真实渲染 Vue 3 框架状态快照
    await previewPage.locator('.zen-tab-btn[data-tab="framework"]').click();
    const frameworkPane = previewPage.locator("#tab-pane-framework");
    await expect(frameworkPane).toBeVisible();
    await expect(frameworkPane.locator(".framework-state-empty")).toHaveCount(
      0
    );
    expect(
      await frameworkPane.locator(".framework-state-card").count()
    ).toBeGreaterThanOrEqual(1);
    const frameworkText = await frameworkPane.innerText();
    expect(frameworkText).toMatch(
      /ApprovalFormWorkbench|triage_workbench_user|standbyWindows/
    );

    // 3. 验证 NetworkTab 点击失败请求行后「复制 cURL」功能
    await previewPage.locator('.zen-tab-btn[data-tab="network"]').click();
    const submitRow = previewPage
      .locator("#tab-pane-network .network-row", {
        hasText: "/api/triage/approval/submit",
      })
      .first();
    await expect(submitRow).toBeVisible({ timeout: 5_000 });
    await submitRow.click();

    const copyCurlBtn = previewPage.locator("#btn-copy-curl");
    await expect(copyCurlBtn).toBeVisible();
    await copyCurlBtn.click();

    const toast = previewPage.locator("#toast-message");
    await expect(toast).toBeVisible({ timeout: 5_000 });
    const clipboardText = await previewPage.evaluate(() =>
      navigator.clipboard.readText()
    );
    expect(clipboardText).toContain("curl");
    expect(clipboardText).toContain("/api/triage/approval/submit");
  });
});
