import fs from "node:fs";
import { unzipSync } from "fflate";
import type { CDPSession, Page } from "@playwright/test";
import { test, expect } from "../fixtures/extension.ts";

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

  async click(selector: string): Promise<void> {
    const ids = await this.findAllNodeIds(selector);
    if (!ids.length) {
      throw new Error(`closed-shadow element not found: ${selector}`);
    }
    const node = (await this.cdp.send("DOM.resolveNode", {
      nodeId: ids[0],
    })) as { object: { objectId: string } };
    const res = (await this.cdp.send("Runtime.callFunctionOn", {
      objectId: node.object.objectId,
      functionDeclaration:
        "function () { const r = this.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }",
      returnByValue: true,
    })) as { result: { value?: { x: number; y: number } } };
    const c = res.result.value;
    if (!c) throw new Error(`closed-shadow bounds missing: ${selector}`);
    await this.page.mouse.click(c.x, c.y);
  }

  async dispose(): Promise<void> {
    await this.cdp.detach().catch(() => undefined);
  }
}

test.describe("Bug Lens Screenshot CSS Cascade & Layout Diagnostics E2E", () => {
  test("SHOT-CASCADE-001: captures CSS cascade source (table-override.css), layout anomalies, and Vue 3 component in screenshot ZIP", async ({
    context,
    openActionPopup,
    waitForPopupClosed,
    serverUrl,
  }) => {
    const origin = new URL(serverUrl).origin;
    const layoutUrl = `${origin}/triage-workbench/?scene=layout`;

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(layoutUrl, { waitUntil: "domcontentloaded" });
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    await expect(targetPage.locator("#plan-cell-compact")).toBeVisible();
    await expect(targetPage.locator("#plan-action-bar")).toBeVisible();
    await expect(targetPage.locator("#plan-metrics-grid")).toBeVisible();
    await targetPage.click("#btn-toggle-portal");
    await expect(targetPage.locator("#portal-dropdown-menu")).toBeVisible();

    const cellBox = await targetPage
      .locator("#plan-cell-compact")
      .boundingBox();
    const metricsGridBox = await targetPage
      .locator("#plan-metrics-grid")
      .boundingBox();
    const portalBox = await targetPage
      .locator("#portal-dropdown-menu")
      .boundingBox();
    expect(cellBox).toBeTruthy();
    expect(metricsGridBox).toBeTruthy();
    expect(portalBox).toBeTruthy();

    const viewport = await targetPage.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));

    // 通过真实 Action Popup 截图按钮启动独立截图链路（包含真实 CDP screenshot/style-source）
    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="take-screenshot-btn"]');
    await popup.click('[data-testid="take-screenshot-btn"]');
    await popup.dispose();
    await waitForPopupClosed();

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

      await targetPage.mouse.move(cropX1, cropY1);
      await targetPage.mouse.down();
      await targetPage.mouse.move(cropX2, cropY2, { steps: 8 });
      await targetPage.mouse.up();

      // 在 #plan-cell-compact 上绘制矩形批注，确保命中该元素触发精准样式溯源
      await probe.click('button[data-tool="rect"]');
      await targetPage.mouse.move(cellBox!.x - 4, cellBox!.y - 4);
      await targetPage.mouse.down();
      await targetPage.mouse.move(
        cellBox!.x + cellBox!.width + 4,
        cellBox!.y + cellBox!.height + 4,
        { steps: 6 }
      );
      await targetPage.mouse.up();

      const downloadPromise = targetPage.waitForEvent("download");
      await probe.click('button[data-action="confirm"]');
      await expect(host).toBeHidden({ timeout: 5_000 });

      const download = await downloadPromise;
      const downloadPath = await download.path();
      expect(downloadPath).toBeTruthy();

      const unzipped = unzipSync(
        new Uint8Array(fs.readFileSync(downloadPath!))
      );
      const decoder = new TextDecoder();

      expect(unzipped["dom-context.json"]).toBeDefined();
      expect(unzipped["environment.json"]).toBeDefined();
      expect(unzipped["ai-prompt.md"]).toBeDefined();
      expect(unzipped["cascade.json"]).toBeDefined();

      const domJsonText = decoder.decode(unzipped["dom-context.json"]!);
      const cascadeJsonText = decoder.decode(unzipped["cascade.json"]!);
      const envJsonText = decoder.decode(unzipped["environment.json"]!);
      const aiPromptText = decoder.decode(unzipped["ai-prompt.md"]!);

      // 校验 CDP CSS 级联样式来源溯源、布局异常与 Vue 3 组件归属
      expect(cascadeJsonText).toContain("table-override.css");
      expect(domJsonText).toMatch(
        /flexSqueezeRisk|textOverflow|gridItemContext/
      );
      expect(envJsonText).toContain("PlanTableBoard");
      expect(aiPromptText).toMatch(/table-override\.css|PlanTableBoard/);
    } finally {
      await probe.dispose();
    }
  });
});
