import http from "node:http";
import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/extension.ts";

const WIDGET_SELECTOR = "#__wbr_recording_widget__";
const RELOAD_HEAD_DELAY_MS = 450;

type WidgetDiagnostic = {
  index: number;
  className: string;
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  timerText: string | null;
  saving: boolean;
  visible: boolean;
  shellWidth: number | null;
};

type HeadDelayServer = {
  url: string;
  headRequestCount: () => number;
  close: () => Promise<void>;
};

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E][${new Date().toISOString()}] ${message}${suffix}`
  );
}

async function startHeadDelayServer(): Promise<HeadDelayServer> {
  let headScriptRequests = 0;
  let isClosed = false;

  const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>Recording widget refresh reproduction</title>
    <script src="/head-delay.js"></script>
  </head>
  <body>
    <main id="reload-content">
      <h1>Recording widget refresh reproduction</h1>
      <p>用于复现录制期间刷新页面后的重复挂件。</p>
    </main>
  </body>
</html>`;

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" });
      res.end();
      return;
    }

    if (pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (pathname === "/head-delay.js") {
      headScriptRequests += 1;
      const requestNumber = headScriptRequests;
      const respond = () => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end("window.__headReady = true;");
      };

      if (requestNumber === 1) {
        respond();
      } else {
        setTimeout(respond, RELOAD_HEAD_DELAY_MS);
      }
      return;
    }

    if (pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("本地复现服务器未分配 TCP 端口");
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    headRequestCount: () => headScriptRequests,
    close: async () => {
      if (isClosed) return;
      isClosed = true;
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

async function inspectWidgets(page: Page): Promise<WidgetDiagnostic[]> {
  return page.locator(WIDGET_SELECTOR).evaluateAll((hosts) =>
    hosts.map((host, index) => {
      const shadowRoot = host.shadowRoot;
      const timer = shadowRoot?.querySelector<HTMLElement>(
        "#__wbr_timer_display__"
      );
      const shell =
        shadowRoot?.querySelector<HTMLElement>(".wbr-shell") ?? null;
      const rect = host.getBoundingClientRect();
      const shellRect = shell?.getBoundingClientRect();
      const style = getComputedStyle(host);
      const hasVisibleBox = rect.width > 0 && rect.height > 0;

      return {
        index,
        className: host.getAttribute("class") ?? "",
        boundingBox: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        },
        timerText: timer?.textContent?.trim() ?? null,
        saving: host.classList.contains("__wbr_saving__"),
        visible:
          hasVisibleBox &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number.parseFloat(style.opacity) > 0,
        shellWidth: shellRect ? shellRect.width : null,
      };
    })
  );
}

test.describe("Bug Lens Recording Widget Refresh Race E2E", () => {
  test("REFRESH-DUP-001: 录制中刷新页面只保留一个挂件，进入保存态后不暴露旧挂件", async ({
    context,
    openActionPopup,
    mediaProbe,
  }) => {
    const server = await startHeadDelayServer();

    try {
      let targetPage = context.pages()[0];
      if (!targetPage) targetPage = await context.newPage();
      await targetPage.goto(`${server.url}/`, {
        waitUntil: "domcontentloaded",
      });
      await expect(targetPage.locator("#reload-content")).toBeVisible();

      const startPopup = await openActionPopup(targetPage);
      await startPopup.waitForSelector('[data-testid="record-panel"]');
      const targetTabId = await startPopup.evaluate<number | undefined>(
        "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
      );
      expect(targetTabId).toBeTruthy();

      await startPopup.click('[data-testid="start-recording-btn"]');
      await startPopup.dispose();

      const session = await mediaProbe.waitForSession(targetTabId!);
      await mediaProbe.waitForActive(session.id, targetTabId!);

      const initialWidget = targetPage.locator(WIDGET_SELECTOR);
      await expect(initialWidget).toBeVisible({ timeout: 5_000 });
      await expect(initialWidget).toHaveCount(1);

      await mediaProbe.evaluateWorker(async () => {
        const stored = await chrome.storage.local.get("app-settings");
        const previous =
          (stored?.["app-settings"] as Record<string, unknown> | undefined) ??
          {};
        const previousWorkflow =
          (previous.workflow as Record<string, unknown> | undefined) ?? {};
        await chrome.storage.local.set({
          "app-settings": {
            ...previous,
            workflow: {
              ...previousWorkflow,
              stopAction: "silentExport",
            },
          },
        });
      }, undefined);

      logE2e("Reloading target page during active recording", {
        sessionId: session.id,
        reloadHeadDelayMs: RELOAD_HEAD_DELAY_MS,
        headScriptRequestsBeforeReload: server.headRequestCount(),
      });
      await targetPage.reload({ waitUntil: "domcontentloaded" });
      await targetPage.waitForTimeout(1_500);

      const widgetsAfterReload = await inspectWidgets(targetPage);
      const widgetCountAfterReload = widgetsAfterReload.length;
      logE2e("Widget diagnostics after reload", {
        headScriptRequests: server.headRequestCount(),
        widgetCount: widgetCountAfterReload,
        widgets: widgetsAfterReload,
      });

      await targetPage.locator("#__wbr_stop_btn__").last().click();
      await targetPage.waitForTimeout(150);

      const widgetsAfterStop = await inspectWidgets(targetPage);
      const visibleSavingWidgets = widgetsAfterStop.filter(
        (widget) => widget.visible && widget.saving
      );
      const visibleNonSavingWidgets = widgetsAfterStop.filter(
        (widget) => widget.visible && !widget.saving
      );
      logE2e("Widget diagnostics after stop enters saving state", {
        widgetCount: widgetsAfterStop.length,
        visibleSavingWidgetCount: visibleSavingWidgets.length,
        visibleNonSavingWidgetCount: visibleNonSavingWidgets.length,
        widgets: widgetsAfterStop,
      });

      expect(widgetCountAfterReload).toBe(1);
      expect(
        visibleSavingWidgets.length,
        "点击结束并导出后应存在一个可见的 saving 挂件"
      ).toBeGreaterThan(0);
      expect(
        visibleNonSavingWidgets,
        "saving 挂件出现时不应仍有可见的非 saving 挂件残留"
      ).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
