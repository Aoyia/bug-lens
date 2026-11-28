import { test, expect, safeUrlForLog } from "../fixtures/extension.ts";
import type { CdpPopup } from "../fixtures/cdp-popup.ts";
import fs from "node:fs";
import path from "node:path";
import type {
  BrowserContext,
  CDPSession,
  Page,
  Worker,
} from "@playwright/test";

test.skip(
  process.env.GENERATE_TRIAGE_GOLDEN !== "1",
  "Set GENERATE_TRIAGE_GOLDEN=1 (or run pnpm generate:triage-fixtures) to regenerate golden triage packs."
);

const OUT_DIR = path.resolve(
  process.cwd(),
  process.env.TRIAGE_GOLDEN_OUT_DIR || "tests/fixtures/triage-golden"
);

function logGolden(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Triage Golden][${new Date().toISOString()}] ${message}${suffix}`
  );
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureCheckboxChecked(
  popup: CdpPopup,
  selector: string,
  expected: boolean
): Promise<void> {
  const checked = await popup.evaluate<boolean>(
    `Boolean(document.querySelector(${JSON.stringify(selector)})?.checked)`
  );
  if (checked !== expected) {
    await popup.click(selector);
    await popup.evaluate<boolean>(
      `Boolean(document.querySelector(${JSON.stringify(selector)})?.checked)`
    );
  }
  const finalChecked = await popup.evaluate<boolean>(
    `Boolean(document.querySelector(${JSON.stringify(selector)})?.checked)`
  );
  expect(finalChecked).toBe(expected);
}

async function configurePopupRecordingOptions(popup: CdpPopup): Promise<void> {
  if (!(await popup.isVisible("#privacy"))) {
    await popup.click("#toggle-options");
    await popup.waitForSelector(".advanced-panel-wrapper.open");
    await delay(250);
  }

  for (const selector of [
    "#video",
    "#screenshots",
    "#console",
    "#network",
    "#framework-state",
  ]) {
    await popup.waitForSelector(selector);
    await ensureCheckboxChecked(popup, selector, true);
  }

  await popup.waitForSelector("#response-bodies");
  const bodyPolicy = await popup.evaluate<string>(
    "document.querySelector('#response-bodies')?.value || ''"
  );
  if (bodyPolicy !== "standard") {
    await popup.selectOptionByKeys("#response-bodies", "standard");
  }

  await popup.waitForSelector("#privacy");
  const privacyVal = await popup.evaluate<string>(
    "document.querySelector('#privacy')?.value || ''"
  );
  if (privacyVal !== "safe") {
    await popup.selectOptionByKeys("#privacy", "safe");
  }
}

async function captureViewportDataUrl(
  context: BrowserContext,
  page: Page
): Promise<string> {
  const cdp = await context.newCDPSession(page);
  try {
    const result = (await cdp.send("Page.captureScreenshot", {
      format: "png",
    })) as { data: string };
    return `data:image/png;base64,${result.data}`;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function triggerScreenshotOverlay(
  serviceWorker: Worker,
  tabId: number,
  viewportDataUrl: string
): Promise<void> {
  await serviceWorker.evaluate(
    async ({ tabId: id, viewportDataUrl: dataUrl }) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        files: ["content.js", "screenshot-overlay.js"],
      });
      await chrome.tabs.sendMessage(id, {
        type: "TRIGGER_SCREENSHOT_OVERLAY",
        viewportDataUrl: dataUrl,
      });
    },
    { tabId, viewportDataUrl }
  );
}

class ShadowProbe {
  constructor(
    private readonly cdp: CDPSession,
    private readonly page: Page
  ) {}

  async init(): Promise<void> {
    await this.cdp.send("DOM.enable");
    await this.cdp.send("Runtime.enable");
  }

  private parseSelector(selector: string): {
    tag: string | null;
    cls: string | null;
    attrName: string | null;
    attrValue: string | null;
  } {
    const m = selector.match(
      /^([a-z-]+)?(?:\.([a-z0-9_-]+))?(?:\[([a-z-]+)="([^"]+)"\])?$/
    );
    if (!m) throw new Error(`unsupported shadow selector: ${selector}`);
    const [, tag, cls, attrName, attrValue] = m;
    return {
      tag: tag ?? null,
      cls: cls ?? null,
      attrName: attrName ?? null,
      attrValue: attrValue ?? null,
    };
  }

  private nodeMatches(
    node: Record<string, unknown>,
    sel: {
      tag: string | null;
      cls: string | null;
      attrName: string | null;
      attrValue: string | null;
    }
  ): boolean {
    const name = String(node.nodeName ?? "").toLowerCase();
    if (sel.tag && name !== sel.tag) return false;
    const attrs = (node.attributes as string[] | undefined) ?? [];
    const attrMap = new Map<string, string>();
    for (let i = 0; i + 1 < attrs.length; i += 2) {
      attrMap.set(String(attrs[i]).toLowerCase(), String(attrs[i + 1]));
    }
    if (
      sel.cls &&
      !(attrMap.get("class") ?? "").split(/\s+/).includes(sel.cls)
    ) {
      return false;
    }
    if (
      sel.attrName &&
      attrMap.get(sel.attrName.toLowerCase()) !== sel.attrValue
    ) {
      return false;
    }
    return true;
  }

  private async findAllNodeIds(selector: string): Promise<number[]> {
    const sel = this.parseSelector(selector);
    const doc = (await this.cdp.send("DOM.getDocument", {
      depth: -1,
      pierce: true,
    })) as unknown as { root: Record<string, unknown> };
    const matches: number[] = [];
    const stack: Record<string, unknown>[] = [doc.root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.nodeType === 1 && this.nodeMatches(node, sel)) {
        matches.push(node.nodeId as number);
      }
      const children = node.children as Record<string, unknown>[] | undefined;
      if (children) {
        for (const child of children) stack.push(child);
      }
      const shadows = node.shadowRoots as Record<string, unknown>[] | undefined;
      if (shadows) {
        for (const shadow of shadows) {
          const shadowChildren = shadow.children as
            Record<string, unknown>[] | undefined;
          if (shadowChildren) {
            for (const child of shadowChildren) stack.push(child);
          }
        }
      }
    }
    return matches;
  }

  private async resolveObjectId(selector: string): Promise<string | null> {
    const ids = await this.findAllNodeIds(selector);
    if (!ids.length) return null;
    const node = (await this.cdp.send("DOM.resolveNode", {
      nodeId: ids[0],
    })) as { object: { objectId: string } };
    return node.object.objectId;
  }

  private async callOn<T>(selector: string, fn: string): Promise<T | null> {
    const objectId = await this.resolveObjectId(selector);
    if (!objectId) return null;
    const result = (await this.cdp.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: fn,
      returnByValue: true,
    })) as { result: { value?: T } };
    return result.result.value ?? null;
  }

  async elementCenter(
    selector: string
  ): Promise<{ x: number; y: number } | null> {
    const r = await this.callOn<{
      left: number;
      top: number;
      width: number;
      height: number;
    }>(
      selector,
      "function () { const r = this.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; }"
    );
    if (!r) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  async click(selector: string): Promise<void> {
    const c = await this.elementCenter(selector);
    if (!c) throw new Error(`closed-shadow element not found: ${selector}`);
    await this.page.mouse.click(c.x, c.y);
  }

  async toolActive(tool: string): Promise<boolean> {
    const v = await this.callOn<boolean>(
      `button[data-tool="${tool}"]`,
      "function () { return this.classList.contains('active'); }"
    );
    return v === true;
  }

  async count(selector: string): Promise<number> {
    const ids = await this.findAllNodeIds(selector);
    return ids.length;
  }

  async dispose(): Promise<void> {
    await this.cdp.detach().catch(() => undefined);
  }
}

async function dragMouse(
  page: Page,
  startX: number,
  startY: number,
  endX: number,
  endY: number
): Promise<void> {
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 8 });
  await page.mouse.up();
}

test.describe("Triage Golden Evidence Pack Generator", () => {
  test.describe.configure({ mode: "serial" });

  test("generates golden-session-form-bug.zip", async ({
    context,
    openActionPopup,
    openPreviewPage,
    mediaProbe,
    serverUrl,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const origin = new URL(serverUrl).origin;
    const formUrl = `${origin}/triage-workbench/?scene=form`;

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(formUrl, { waitUntil: "domcontentloaded" });
    await expect(
      targetPage.locator('[data-testid="form-meta-summary"]')
    ).toContainText("表单字段: 120");
    await expect(
      targetPage.locator('[data-testid="form-meta-summary"]')
    ).toContainText("分类字典: 25");

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await popup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await configurePopupRecordingOptions(popup);
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    logGolden("Pack 1 recording started", { sessionId: session.id });

    // 重新加载一次使初始 3 个 API 请求落盘进当前录制会话
    await targetPage.reload({ waitUntil: "domcontentloaded" });
    await expect(
      targetPage.locator('[data-testid="form-meta-summary"]')
    ).toContainText("表单字段: 120", { timeout: 10_000 });
    await expect(
      targetPage.locator('[data-testid="form-meta-summary"]')
    ).toContainText("分类字典: 25", { timeout: 10_000 });
    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { networkCount: 3 },
      10_000
    );

    const markIssueButton = targetPage.locator("#__wbr_issue_btn__");
    await expect(markIssueButton).toBeVisible({ timeout: 5_000 });

    // 填写审批单号与审批意见
    await targetPage.fill("#approval-order-no", "BPM-2026-0091");
    await targetPage.fill("#approval-comment", "请校验备用窗口配置后流转");

    // 触发 35 条重复 Vue warn 噪音日志
    await targetPage.click("#btn-emit-noise");

    // 触发 HTTP 200 业务异常预检
    await targetPage.click("#btn-precheck");
    await expect(targetPage.locator("#precheck-status")).toBeVisible({
      timeout: 5_000,
    });
    await expect(targetPage.locator("#precheck-status")).toContainText(
      "APPROVAL_PRECHECK_BLOCKED"
    );

    // 确认勾选 Form A Standby 并提交审批触发 HTTP 500 + TypeError + 350ms 延迟隐藏
    const checkbox = targetPage.locator("#checkbox-standby-a");
    if (!(await checkbox.isChecked())) {
      await checkbox.check();
    }
    await expect(checkbox).toBeChecked();
    await targetPage.click("#btn-submit-approval");

    await expect(targetPage.locator("#submit-error-banner")).toBeVisible({
      timeout: 5_000,
    });
    await expect(targetPage.locator("#submit-error-banner")).toContainText(
      "STANDBY_CONFIG_MISSING"
    );
    await expect(targetPage.locator("#ssd_a_options")).toBeHidden({
      timeout: 5_000,
    });

    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { networkCount: 5, consoleCount: 36 },
      10_000
    );
    await mediaProbe.waitForMediaChunkCountGreaterThan(session.id, 0, 10_000);

    // 标记问题现场并框选 #ssd_a_container
    await markIssueButton.click();
    const expectedCard = targetPage.locator("#__wbr_expected_card__");
    await expect(expectedCard).toBeVisible({ timeout: 5_000 });
    await expectedCard
      .locator("[data-expected-input]")
      .fill("仅提交并保留其余 standby 窗口显示");
    await expectedCard.locator("[data-expected-confirm]").click();
    await expect(expectedCard).toBeHidden();

    const selectionOverlay = targetPage.locator("#__wbr_issue_selection__");
    await expect(selectionOverlay).toBeVisible({ timeout: 5_000 });

    const containerBox = await targetPage
      .locator("#ssd_a_container")
      .boundingBox();
    expect(containerBox).toBeTruthy();
    await targetPage.mouse.click(
      containerBox!.x + containerBox!.width / 2,
      containerBox!.y + containerBox!.height / 2
    );

    await targetPage.waitForFunction(
      () => {
        const selection = document.querySelector("#__wbr_issue_selection__");
        if (!selection || !selection.shadowRoot) return false;
        return Array.from(selection.shadowRoot.querySelectorAll("button")).some(
          (btn) => btn.textContent?.includes("进入截图 (1)")
        );
      },
      undefined,
      { timeout: 5_000 }
    );

    const finishBtn = selectionOverlay.locator("button", {
      hasText: "进入截图",
    });
    await expect(finishBtn).toBeVisible();
    await finishBtn.click();

    const issueEditor = targetPage.locator("#__wbr_issue_editor__");
    await expect(issueEditor).toBeVisible({ timeout: 5_000 });
    const editorImage = issueEditor.locator("[data-issue-image]");
    await expect(editorImage).toBeVisible();
    await expect
      .poll(
        () =>
          editorImage.evaluate((img) => {
            const el = img as HTMLImageElement;
            return el.complete && el.naturalWidth > 0 && el.naturalHeight > 0;
          }),
        { timeout: 5_000 }
      )
      .toBe(true);

    await issueEditor.locator('[data-issue-tool="rect"]').click();
    const svgBox = await issueEditor.locator("[data-issue-svg]").boundingBox();
    expect(svgBox).toBeTruthy();
    await dragMouse(
      targetPage,
      svgBox!.x + svgBox!.width * 0.2,
      svgBox!.y + svgBox!.height * 0.2,
      svgBox!.x + svgBox!.width * 0.65,
      svgBox!.y + svgBox!.height * 0.65
    );

    await issueEditor
      .locator("[data-issue-actual]")
      .fill(
        "提交审批返回 500 STANDBY_CONFIG_MISSING 并抛出未捕获 TypeError，备用窗口列表 #ssd_a_options 被异常隐藏"
      );
    await issueEditor.locator("[data-issue-save]").click();

    await expect(issueEditor).toBeHidden({ timeout: 5_000 });
    await expect(selectionOverlay).toBeHidden({ timeout: 5_000 });
    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { issueSceneCount: 1 },
      10_000
    );

    // 停止录制并从 Preview 页导出真实 Session ZIP
    await targetPage.bringToFront();
    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();
    await mediaProbe.waitForExportDownload();

    const previewPage = await openPreviewPage(session.id);
    await previewPage.waitForSelector("#export", { timeout: 10_000 });
    const downloadPromise = previewPage.waitForEvent("download");
    await previewPage.locator("#export").click();
    const download = await downloadPromise;

    for (let i = 0; i < 50; i++) {
      const artifact = await mediaProbe.exportArtifact(session.id);
      if (artifact?.state === "complete") break;
      await delay(300);
    }

    const outPath = path.join(OUT_DIR, "golden-session-form-bug.zip");
    await download.saveAs(outPath);
    logGolden("Pack 1 saved", {
      outPath,
      bytes: fs.statSync(outPath).size,
      url: safeUrlForLog(targetPage.url()),
    });
  });

  test("generates golden-screenshot-layout-bug.zip", async ({
    context,
    serviceWorker,
    serverUrl,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const origin = new URL(serverUrl).origin;
    const layoutUrl = `${origin}/triage-workbench/?scene=layout`;

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(layoutUrl, { waitUntil: "domcontentloaded" });
    await targetPage.bringToFront();
    await targetPage
      .waitForFunction(() => document.hasFocus(), undefined, { timeout: 2_000 })
      .catch(() => undefined);

    await expect(targetPage.locator("#plan-cell-compact")).toBeVisible();
    await expect(targetPage.locator("#plan-action-bar")).toBeVisible();
    await expect(targetPage.locator("#plan-metrics-grid")).toBeVisible();
    await targetPage.click("#btn-toggle-portal");
    await expect(targetPage.locator("#portal-dropdown-menu")).toBeVisible();

    const viewport = await targetPage.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    const cellBox = await targetPage
      .locator("#plan-cell-compact")
      .boundingBox();
    const actionBarBox = await targetPage
      .locator("#plan-action-bar")
      .boundingBox();
    const metricsGridBox = await targetPage
      .locator("#plan-metrics-grid")
      .boundingBox();
    const portalBox = await targetPage
      .locator("#portal-dropdown-menu")
      .boundingBox();

    expect(cellBox).toBeTruthy();
    expect(actionBarBox).toBeTruthy();
    expect(metricsGridBox).toBeTruthy();
    expect(portalBox).toBeTruthy();

    const tabId = await serviceWorker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      return tab?.id;
    });
    expect(tabId).toBeTruthy();

    const viewportDataUrl = await captureViewportDataUrl(context, targetPage);
    await triggerScreenshotOverlay(serviceWorker, tabId!, viewportDataUrl);

    const host = targetPage.locator("#bug-lens-screenshot-host");
    await expect(host).toBeVisible({ timeout: 5_000 });

    const probe = new ShadowProbe(
      await context.newCDPSession(targetPage),
      targetPage
    );
    await probe.init();

    try {
      const cropX1 = 16;
      const cropY1 = 16;
      const cropX2 = viewport.width - 16;
      const cropY2 = Math.min(
        viewport.height - 24,
        Math.max(
          metricsGridBox!.y + metricsGridBox!.height,
          portalBox!.y + portalBox!.height
        ) + 48
      );

      // 1) 建立主选区覆盖 .plan-board 布局缺陷区与 #portal-dropdown-menu
      await dragMouse(targetPage, cropX1, cropY1, cropX2, cropY2);

      // 2) 矩形框选表格溢出区（覆盖 #plan-cell-compact / #plan-action-bar / #plan-metrics-grid）
      await probe.click('button[data-tool="rect"]');
      expect(await probe.toolActive("rect")).toBe(true);

      const boardRectX1 =
        Math.min(cellBox!.x, actionBarBox!.x, metricsGridBox!.x) - 6;
      const boardRectY1 =
        Math.min(cellBox!.y, actionBarBox!.y, metricsGridBox!.y) - 6;
      const boardRectX2 =
        Math.max(
          cellBox!.x + cellBox!.width,
          actionBarBox!.x + actionBarBox!.width,
          metricsGridBox!.x + metricsGridBox!.width
        ) + 6;
      const boardRectY2 =
        Math.max(
          cellBox!.y + cellBox!.height,
          actionBarBox!.y + actionBarBox!.height,
          metricsGridBox!.y + metricsGridBox!.height
        ) + 6;
      await dragMouse(
        targetPage,
        boardRectX1,
        boardRectY1,
        boardRectX2,
        boardRectY2
      );

      // 3) 矩形框选 #portal-dropdown-menu
      const portalRectX1 = Math.max(cropX1 + 4, portalBox!.x + 2);
      const portalRectY1 = portalBox!.y + 2;
      const portalRectX2 = Math.min(
        cropX2 - 4,
        portalBox!.x + portalBox!.width - 2
      );
      const portalRectY2 = portalBox!.y + portalBox!.height - 2;
      await dragMouse(
        targetPage,
        portalRectX1,
        portalRectY1,
        portalRectX2,
        portalRectY2
      );

      // 4) 添加第 1 条中文批注（命中 #plan-cell-compact）
      await probe.click('button[data-tool="text"]');
      expect(await probe.toolActive("text")).toBe(true);
      await targetPage.mouse.click(cellBox!.x + 12, cellBox!.y + 12);
      await delay(150);
      expect(await probe.count(".inline-text-input")).toBe(1);
      await targetPage.keyboard.type("表格单元格文字不折行被截断");
      await delay(100);
      await probe.click('button[data-tool="select"]');
      await delay(200);
      expect(await probe.count(".inline-text-input")).toBe(0);

      // 5) 添加第 2 条中文批注（命中 #portal-dropdown-menu）
      await probe.click('button[data-tool="text"]');
      expect(await probe.toolActive("text")).toBe(true);
      await targetPage.mouse.click(portalBox!.x + 60, portalBox!.y + 20);
      await delay(150);
      expect(await probe.count(".inline-text-input")).toBe(1);
      await targetPage.keyboard.type("Portal 下拉浮层过宽溢出视口");
      await delay(100);
      await probe.click('button[data-tool="select"]');
      await delay(200);
      expect(await probe.count(".inline-text-input")).toBe(0);

      // 6) 确认导出真实 Screenshot ZIP
      const downloadPromise = targetPage.waitForEvent("download");
      await probe.click('button[data-action="confirm"]');
      await expect(host).toBeHidden({ timeout: 5_000 });

      const download = await downloadPromise;
      const outPath = path.join(OUT_DIR, "golden-screenshot-layout-bug.zip");
      await download.saveAs(outPath);
      logGolden("Pack 2 saved", {
        outPath,
        bytes: fs.statSync(outPath).size,
      });
    } finally {
      await probe.dispose();
    }
  });

  test("generates golden-session-auth-no-scene.zip", async ({
    context,
    openActionPopup,
    openPreviewPage,
    mediaProbe,
    serverUrl,
  }) => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const origin = new URL(serverUrl).origin;
    const authUrl = `${origin}/triage-workbench/?scene=auth`;

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(authUrl, { waitUntil: "domcontentloaded" });
    await expect(targetPage.locator("#btn-load-attachment")).toBeVisible();

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await popup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await configurePopupRecordingOptions(popup);
    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);
    logGolden("Pack 3 recording started", { sessionId: session.id });

    await expect(targetPage.locator("#__wbr_stop_btn__")).toBeVisible({
      timeout: 5_000,
    });

    await targetPage.click("#btn-load-attachment");
    await expect(targetPage.locator("#auth-error-panel")).toBeVisible({
      timeout: 5_000,
    });
    await expect(targetPage.locator("#auth-error-panel")).toContainText(
      "TOKEN_EXPIRED"
    );

    await mediaProbe.waitForEvidenceCounts(
      session.id,
      { networkCount: 1, consoleCount: 1 },
      10_000
    );
    await mediaProbe.waitForMediaChunkCountGreaterThan(session.id, 0, 10_000);

    // 不标记问题现场，直接停止录制并导出
    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();
    await mediaProbe.waitForExportDownload();

    const fullEvidence = await mediaProbe.persistedFullEvidence(session.id);
    expect(fullEvidence.issueScenes).toEqual([]);

    const previewPage = await openPreviewPage(session.id);
    await previewPage.waitForSelector("#export", { timeout: 10_000 });
    const downloadPromise = previewPage.waitForEvent("download");
    await previewPage.locator("#export").click();
    const download = await downloadPromise;

    for (let i = 0; i < 50; i++) {
      const artifact = await mediaProbe.exportArtifact(session.id);
      if (artifact?.state === "complete") break;
      await delay(300);
    }

    const outPath = path.join(OUT_DIR, "golden-session-auth-no-scene.zip");
    await download.saveAs(outPath);
    logGolden("Pack 3 saved", {
      outPath,
      bytes: fs.statSync(outPath).size,
    });
  });
});
