import fs from "node:fs";
import { unzipSync } from "fflate";
import { test, expect, safeUrlForLog } from "../fixtures/extension.ts";
import type { CdpPopup } from "../fixtures/cdp-popup.ts";

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E][${new Date().toISOString()}] ${message}${suffix}`
  );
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

function countCanaryOccurrences(obj: unknown, canary: string): number {
  if (!canary) return 0;
  let count = 0;
  function walk(value: unknown, depth = 0): void {
    if (depth > 50 || value == null) return;
    if (typeof value === "string") {
      let idx = 0;
      while ((idx = value.indexOf(canary, idx)) !== -1) {
        count += 1;
        idx += canary.length;
      }
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") return;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (typeof value === "object") {
      for (const val of Object.values(value)) walk(val, depth + 1);
    }
  }
  walk(obj);
  return count;
}

test.describe("Bug Lens Chrome Extension E2E PRIV-003: Strict Mode Redaction", () => {
  test("PRIV-003: strict mode redacts all URL query params, all input values, and all sensitive canaries across DB and exported ZIP", async ({
    context,
    openActionPopup,
    openPreviewPage,
    mediaProbe,
    serverUrl,
  }) => {
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const emailCanary = `canary-user-${runId}@test-privacy-strict.org`;
    const passwordCanary = `P@ssw0rd-Canary-Strict-${runId}-Secret!`;
    const tokenCanary = `Bearer-Token-Canary-Strict-${runId}-AbCdEf12345`;
    const apiKeyCanary = `ApiKey-Canary-Strict-${runId}-XyZ987654321`;
    const nestedSecretCanary = `Nested-Secret-Canary-Strict-${runId}-TopSecret999`;
    // 非敏感普通查询参数：safe 模式会保留，strict 模式必须全量脱敏
    const plainNoteCanary = `PlainStrictNote-${runId}`;

    const canaries = [
      { name: "emailCanary", value: emailCanary },
      { name: "passwordCanary", value: passwordCanary },
      { name: "tokenCanary", value: tokenCanary },
      { name: "apiKeyCanary", value: apiKeyCanary },
      { name: "nestedSecretCanary", value: nestedSecretCanary },
      { name: "plainNoteCanary", value: plainNoteCanary },
    ];

    const privacyUrl = serverUrl.replace(
      "mock-page.html",
      `privacy-page.html?token=${encodeURIComponent(tokenCanary)}&email=${encodeURIComponent(emailCanary)}&note=${encodeURIComponent(plainNoteCanary)}`
    );

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(privacyUrl);

    await targetPage.evaluate(
      ({ apiKey, secret }) => {
        (window as unknown as Record<string, string>).__CANARY_API_KEY__ =
          apiKey;
        (window as unknown as Record<string, string>).__CANARY_NESTED_SECRET__ =
          secret;
      },
      { apiKey: apiKeyCanary, secret: nestedSecretCanary }
    );

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await popup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    if (!(await popup.isVisible("#privacy"))) {
      await popup.click("#toggle-options");
      await popup.waitForSelector(".advanced-panel-wrapper.open");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await popup.waitForSelector("#privacy");
    await popup.selectOptionByKeys("#privacy", "strict");
    expect(
      await popup.evaluate<string>(
        "document.querySelector('#privacy')?.value || ''"
      )
    ).toBe("strict");

    await popup.click("#video");
    await waitForPopupChecked(popup, "#video", false);
    await popup.click("#screenshots");
    await waitForPopupChecked(popup, "#screenshots", false);

    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    expect(session.status).toBe("RECORDING");
    expect(session.options.privacyMode).toBe("strict");

    await targetPage.bringToFront();
    await targetPage.fill('[data-testid="email-input"]', emailCanary);
    await targetPage.fill('[data-testid="password-input"]', passwordCanary);
    await targetPage.fill('[data-testid="token-input"]', tokenCanary);
    await targetPage.click('[data-testid="send-sensitive-request-btn"]');
    await expect(
      targetPage.locator('[data-testid="status-output"]')
    ).toHaveText("请求完成", { timeout: 5_000 });

    await mediaProbe.waitForEvidenceCounts(session.id, {
      networkCount: 1,
      interactionCount: 3,
    });

    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");

    const previewPage = await openPreviewPage(session.id);

    // 1. 校验 IndexedDB 中 Strict 模式全量脱敏
    const fullEvidence = await mediaProbe.persistedFullEvidence(session.id);
    expect(fullEvidence.session?.status).toBe("PREVIEW_READY");
    expect(fullEvidence.session?.options.privacyMode).toBe("strict");

    const initialUrl = fullEvidence.session?.target.initialUrl ?? "";
    expect(initialUrl).toContain("note=[REDACTED]");
    expect(initialUrl).toContain("token=[REDACTED]");
    expect(initialUrl).toContain("email=[REDACTED]");

    for (const interaction of fullEvidence.interactions) {
      if (interaction.kind === "input" || interaction.kind === "change") {
        expect(interaction.metadata?.value).toBeUndefined();
        expect(interaction.metadata?.valueRedacted).toBe(true);
      }
    }

    for (const c of canaries) {
      const leaks =
        countCanaryOccurrences(fullEvidence.session, c.value) +
        countCanaryOccurrences(fullEvidence.interactions, c.value) +
        countCanaryOccurrences(fullEvidence.consoleEntries, c.value) +
        countCanaryOccurrences(fullEvidence.networkEntries, c.value) +
        countCanaryOccurrences(fullEvidence.evidenceAssets, c.value);
      expect(leaks, `IndexedDB leaked ${c.name}`).toBe(0);
    }

    // 2. 校验导出 ZIP 包中无任何 Canary 泄漏
    const downloadPromise = previewPage.waitForEvent("download");
    await previewPage.locator("#export").click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();

    const unzipped = unzipSync(new Uint8Array(fs.readFileSync(downloadPath!)));
    const decoder = new TextDecoder();
    for (const key of [
      "data/session-data.js",
      "data/network-details.js",
      "AI_PROMPT.md",
    ]) {
      expect(unzipped[key], `Missing ${key} in ZIP`).toBeDefined();
      const text = decoder.decode(unzipped[key]!);
      for (const c of canaries) {
        expect(text.includes(c.value), `ZIP ${key} leaked ${c.name}`).toBe(
          false
        );
      }
    }

    logE2e("PRIV-003 strict mode redaction passed cleanly", {
      url: safeUrlForLog(initialUrl),
    });
  });
});
