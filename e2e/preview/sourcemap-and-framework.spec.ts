import fs from "node:fs";
import type { Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { test, expect } from "../fixtures/extension.ts";

type ExportedComponentNode = {
  framework?: string;
  version?: number;
  componentName?: string;
  props?: Record<string, unknown>;
  state?: Record<string, unknown>;
  children?: ExportedComponentNode[];
};

type ExportedFrameworkState = {
  id?: string;
  trigger?: string;
  snapshot?: {
    rootComponent?: ExportedComponentNode;
    targetComponent?: ExportedComponentNode;
    parentChain?: ExportedComponentNode[];
  };
  globalState?: Record<string, unknown>;
  webStorage?: {
    localStorage?: Record<string, unknown>;
    sessionStorage?: Record<string, unknown>;
    redactedValues?: boolean;
  };
};

type ExportedConsoleEntry = {
  level?: string;
  text?: string;
  url?: string;
  source?: string;
  lineNumber?: number;
  columnNumber?: number;
  sourceMappedLocation?: {
    resolved?: boolean;
    originalFile?: string;
    failureReason?: string;
  };
};

type ExportedSessionData = {
  consoleEntries?: ExportedConsoleEntry[];
  frameworkStates?: ExportedFrameworkState[];
};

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

function collectComponentNames(
  node: ExportedComponentNode | undefined,
  out: string[] = []
): string[] {
  if (!node) return out;
  if (node.componentName) out.push(node.componentName);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectComponentNames(child, out);
    }
  }
  return out;
}

async function exportZipFromPreview(previewPage: Page): Promise<{
  sessionData: ExportedSessionData;
  aiPromptText: string;
}> {
  const downloadPromise = previewPage.waitForEvent("download");
  await previewPage.locator("#export").click();
  const download = await downloadPromise;
  const zipPath = await download.path();
  expect(zipPath).toBeTruthy();

  const unzipped = unzipSync(new Uint8Array(fs.readFileSync(zipPath!)));
  const decoder = new TextDecoder();
  const sessionDataText = decoder.decode(unzipped["data/session-data.js"]!);
  const aiPromptText = decoder.decode(unzipped["AI_PROMPT.md"]!);
  const sessionData = parseWindowAssignedJson<ExportedSessionData>(
    sessionDataText,
    "__BUG_LENS_DATA__"
  );
  return { sessionData, aiPromptText };
}

test.describe("Bug Lens SourceMap, FrameworkState & Network cURL E2E", () => {
  test("SM-FW-001: resolves bundle.js.map in browser Preview, captures real Vue 3 component tree in frameworkStates, and copies cURL", async ({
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

    // 1. 通过 Preview 导出 ZIP（内部等待 runtime.waitForSourceMaps()），验证 SourceMap 与 Vue 3 组件树落盘
    const { sessionData, aiPromptText } =
      await exportZipFromPreview(previewPage);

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

    // 严格校验 frameworkStates[].snapshot.rootComponent（不再允许仅靠 localStorage 蒙混过关）
    const vue3Snapshot = (sessionData.frameworkStates ?? []).find(
      (state) =>
        state.snapshot?.rootComponent?.framework === "vue" &&
        state.snapshot.rootComponent.version === 3 &&
        collectComponentNames(state.snapshot.rootComponent).includes(
          "ApprovalFormWorkbench"
        )
    );
    expect(vue3Snapshot).toBeDefined();

    // 2. 验证 Preview FrameworkStateTab 真实渲染 Vue 3 组件树（必须出现组件名）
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
    expect(frameworkText).toContain("ApprovalFormWorkbench");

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

  test("SM-FW-002: captures nested Vue 3 micro-app tree + globalState with empty webStorage and redacts secrets", async ({
    context,
    openActionPopup,
    openPreviewPage,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    const origin = new URL(serverUrl).origin;
    const microAppUrl = `${origin}/micro-app-vue3-host.html`;

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(microAppUrl, { waitUntil: "domcontentloaded" });
    await expect(targetPage.locator('[data-testid="app-title"]')).toContainText(
      "Vue 3 Todo Application",
      { timeout: 10_000 }
    );
    await expect(
      targetPage.locator('[data-testid="todo-item"]').first()
    ).toBeVisible({ timeout: 10_000 });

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

    // 触发一次真实交互并等待落库，同时给主世界 executeScript 足够完成窗口
    await targetPage.locator('[data-testid="increment-btn"]').first().click();
    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { interactionCount: 1 },
      10_000
    );

    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload(20_000);
    expect(exportedDownload.state).toBe("complete");

    const previewPage = await openPreviewPage(session.id);
    await previewPage.waitForSelector(".zen-app-frame", { timeout: 10_000 });

    const { sessionData } = await exportZipFromPreview(previewPage);
    const states = sessionData.frameworkStates ?? [];
    expect(states.length).toBeGreaterThanOrEqual(1);

    // 确认并非依赖 localStorage/sessionStorage 入库，且优先采出微前端业务 Vue 3 嵌套树
    const vue3State = states.find(
      (s) =>
        s.snapshot?.rootComponent?.framework === "vue" &&
        s.snapshot.rootComponent.version === 3
    );
    expect(vue3State).toBeDefined();
    expect(vue3State?.webStorage).toBeUndefined();

    const names = collectComponentNames(vue3State?.snapshot?.rootComponent);
    expect(names).toContain("TodoList");
    expect(names).toContain("TodoItem");
    expect(names).not.toContain("HostVue2Shell");

    // 校验主世界 globalState 已采到并脱敏
    const initialState = vue3State?.globalState?.__INITIAL_STATE__ as
      Record<string, unknown> | undefined;
    expect(initialState?.tenant).toBe("e2e-micro");
    expect(initialState?.accessToken).toBe("[REDACTED:sensitive-store-key]");

    // 整份 frameworkStates JSON 不得泄漏任何敏感明文
    const serializedStates = JSON.stringify(states);
    for (const secret of [
      "vue3-system-secret-root-999",
      "vue3-admin-pass-root-888",
      "vue3-list-secret-token-555",
      "vue3-todo-token-aaa-111",
      "vue3-todo-pwd-bbb-222",
      "vue3-item-api-key-secret-999",
      "secret-e2e-jwt",
    ]) {
      expect(serializedStates).not.toContain(secret);
    }

    // Preview FrameworkStateTab 真实展示组件树节点名
    await previewPage.locator('.zen-tab-btn[data-tab="framework"]').click();
    const frameworkPane = previewPage.locator("#tab-pane-framework");
    await expect(frameworkPane).toBeVisible();
    const frameworkText = await frameworkPane.innerText();
    expect(frameworkText).toContain("TodoList");
    expect(frameworkText).toContain("TodoItem");
  });

  test("SM-FW-003: captures React 18 createRoot (__reactContainer$) tree via MAIN world probe", async ({
    context,
    openActionPopup,
    openPreviewPage,
    activeTabId,
    mediaProbe,
    getAppUrl,
  }) => {
    const reactUrl = getAppUrl("react", "dev");

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(reactUrl, { waitUntil: "domcontentloaded" });
    await expect(targetPage.locator('[data-testid="app-title"]')).toContainText(
      "React 18 Todo Application",
      { timeout: 10_000 }
    );
    await targetPage.evaluate(() => {
      try {
        window.localStorage.clear();
        window.sessionStorage.clear();
      } catch {}
    });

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

    await targetPage.locator('[data-testid="increment-btn"]').first().click();
    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { interactionCount: 1 },
      10_000
    );

    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload(20_000);
    expect(exportedDownload.state).toBe("complete");

    const previewPage = await openPreviewPage(session.id);
    await previewPage.waitForSelector(".zen-app-frame", { timeout: 10_000 });

    const { sessionData } = await exportZipFromPreview(previewPage);
    const states = sessionData.frameworkStates ?? [];
    const reactState = states.find(
      (s) => s.snapshot?.rootComponent?.framework === "react"
    );
    expect(reactState).toBeDefined();
    expect(reactState?.webStorage).toBeUndefined();

    const names = collectComponentNames(reactState?.snapshot?.rootComponent);
    expect(names).toContain("App");
    expect(names).toContain("TodoList");
    expect(names).toContain("TodoItem");

    const serializedStates = JSON.stringify(states);
    for (const secret of [
      "react18-todo-token-xxx-111",
      "react18-todo-pwd-yyy-222",
      "react18-todo-token-zzz-333",
      "react18-todo-pwd-www-444",
    ]) {
      expect(serializedStates).not.toContain(secret);
    }
  });

  test("SM-FW-004: resolves SourceMap for query-hashed bundle, preserves :line:col, and negative-caches 200 HTML fallback as INVALID_MAP", async ({
    context,
    openActionPopup,
    openPreviewPage,
    activeTabId,
    mediaProbe,
    serverUrl,
  }) => {
    const origin = new URL(serverUrl).origin;
    const fixtureUrl = `${origin}/sourcemap-query-fixture/index.html`;

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(fixtureUrl, { waitUntil: "domcontentloaded" });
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

    // 1. 触发带无值 query hash 的 bundle.js?ec3742fe0948065be171 错误
    await targetPage.click("#btn-submit-approval");
    await expect(targetPage.locator("#submit-error-banner")).toBeVisible({
      timeout: 5_000,
    });

    // 2. 连续触发 no-map-fallback.js?deadbeef0123456789ab 的两处不同行号未捕获异常
    await targetPage.click("#btn-fallback-err-1");
    await targetPage.click("#btn-fallback-err-2");

    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { consoleCount: 3 },
      10_000
    );

    await targetPage.locator("#__wbr_stop_btn__").click();
    const exportedDownload = await mediaProbe.waitForExportDownload(20_000);
    expect(exportedDownload.state).toBe("complete");

    // 清空预览前的 .map 观测记录，仅观测 Preview SourceMapWorker 发出的请求
    await fetch(`${origin}/api/e2e/sourcemap-requests`, { method: "POST" });

    const previewPage = await openPreviewPage(session.id);
    await previewPage.waitForSelector(".zen-app-frame", { timeout: 10_000 });

    const { sessionData } = await exportZipFromPreview(previewPage);
    const consoleEntries = sessionData.consoleEntries ?? [];

    // 断言 1：无值 query 不再被追加 "="，堆栈文本保留 :line:col 且不含 %3A 畸变，且成功还原 ApprovalFormWorkbench.vue
    const bundleError = consoleEntries.find(
      (entry) =>
        entry.level === "error" &&
        entry.url?.includes("/triage-workbench/bundle.js?ec3742fe0948065be171")
    );
    expect(bundleError).toBeDefined();
    expect(bundleError?.url).toBe(
      `${origin}/triage-workbench/bundle.js?ec3742fe0948065be171`
    );
    expect(bundleError?.text).toMatch(
      /bundle\.js\?ec3742fe0948065be171:\d+:\d+/
    );
    expect(bundleError?.text).not.toContain("%3A");
    expect(bundleError?.sourceMappedLocation?.resolved).toBe(true);
    expect(bundleError?.sourceMappedLocation?.originalFile).toContain(
      "ApprovalFormWorkbench.vue"
    );

    // 断言 2：200 HTML fallback 被准确归类为 INVALID_MAP（两条不同行号异常一致）
    const fallbackErrors = consoleEntries.filter(
      (entry) =>
        entry.level === "error" &&
        entry.url?.includes("no-map-fallback.js?deadbeef0123456789ab")
    );
    expect(fallbackErrors.length).toBeGreaterThanOrEqual(2);
    for (const err of fallbackErrors) {
      expect(err.url).toBe(
        `${origin}/sourcemap-query-fixture/no-map-fallback.js?deadbeef0123456789ab`
      );
      expect(err.text).toMatch(
        /no-map-fallback\.js\?deadbeef0123456789ab:\d+:\d+/
      );
      expect(err.text).not.toContain("%3A");
      expect(err.sourceMappedLocation?.resolved).toBe(false);
      expect(err.sourceMappedLocation?.failureReason).toBe("INVALID_MAP");
    }

    // 断言 3：服务端 .map 请求观测 —— 零错误拼接 (?hash=.map)，bundle.js.map 剥离 query，fallback .map 仅请求 1 次（负缓存）
    const mapLogRes = await fetch(`${origin}/api/e2e/sourcemap-requests`);
    const mapLog = (await mapLogRes.json()) as { requests: string[] };
    expect(mapLog.requests).toContain("/triage-workbench/bundle.js.map");
    expect(
      mapLog.requests.filter(
        (u) => u.includes("=.map") || u.includes("?ec3742fe0948065be171.map")
      )
    ).toHaveLength(0);
    expect(
      mapLog.requests.filter(
        (u) => u === "/sourcemap-query-fixture/no-map-fallback.js.map"
      )
    ).toHaveLength(1);
  });
});
