import {
  test as base,
  chromium,
  type BrowserContext,
  type CDPSession,
  type Page,
  type Worker,
} from "@playwright/test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import http from "node:http";
import { execFileSync } from "node:child_process";
import {
  browserAppNameFromExecutable,
  createNativeShortcutDriver,
  parseChromeShortcut,
  type ActionShortcut,
  type NativeShortcutDriver,
} from "./native-shortcut.ts";
import { MediaProbe } from "./media-probe.ts";
import { attachToPopupTarget, type CdpPopup } from "./cdp-popup.ts";
import {
  createNativeSaveDialogDriver,
  type NativeSaveDialogDriver,
} from "./native-save-dialog.ts";
import { withOsInteractionLock } from "./os-mutex.ts";

const pathToExtension = fs.realpathSync(path.resolve(process.cwd(), "dist"));

function envMilliseconds(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const slowMoMs = envMilliseconds("E2E_SLOW_MO_MS", 0);
let hasCompletedShortcutPreflight = false;

export function safeUrlForLog(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
    return url.split("?")[0];
  } catch {
    return url.split("?")[0];
  }
}

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E][${new Date().toISOString()}] ${message}${suffix}`
  );
}

type ActiveTab = { id?: number; url?: string; title?: string };

export type ExtensionFixtures = {
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
  actionShortcut: ActionShortcut;
  nativeShortcutDriver: NativeShortcutDriver;
  nativeSaveDialogDriver: NativeSaveDialogDriver;
  isolatedDownloadDir: string;
  openActionPopup: (targetPage: Page) => Promise<CdpPopup>;
  waitForPopupClosed: (timeoutMs?: number) => Promise<void>;
  openPreviewPage: (
    sessionId: string,
    options?: { waitForAutoOpenMs?: number }
  ) => Promise<Page>;
  activeTabId: () => Promise<number | undefined>;
  mediaProbe: MediaProbe;
  serverUrl: string;
  getAppUrl: (
    framework: "vue2" | "vue3" | "react",
    mode: "dev" | "prod"
  ) => string;
};

async function activeTab(
  serviceWorker: Worker
): Promise<ActiveTab | undefined> {
  return serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    return tab ? { id: tab.id, url: tab.url, title: tab.title } : undefined;
  });
}

const LARGE_JSON_PAYLOAD = JSON.stringify({
  token: "secret-token-e2e-opt004",
  largeText: "x".repeat(Math.round(3.35 * 1024 * 1024)),
  status: "ok",
});

const TRIAGE_FORM_ELEMENTS = [
  {
    id: "ssd_a",
    label: "Form A Standby",
    type: "standby-selector",
    required: true,
    description:
      "Primary standby configuration selector for BPM approval routing and sibling preservation.",
    opt_ass: {
      target: "standby_window",
      mode: "preserve-siblings",
    },
    rules: [
      {
        type: "standby_options_required",
        message: "Missing standbyOptions for field ssd_a",
        trigger: "submit",
      },
    ],
  },
  ...Array.from({ length: 119 }, (_, idx) => {
    const num = idx + 1;
    return {
      id: `bpm_field_${String(num).padStart(3, "0")}`,
      label: `Approval Field ${num}`,
      type: num % 3 === 0 ? "select" : num % 3 === 1 ? "input" : "textarea",
      required: num % 4 === 0,
      description: `BPM approval workbench field #${num} configuration for department routing and validation.`,
      rules: [
        {
          type: "length",
          max: 256,
          message: `Field ${num} must not exceed 256 characters`,
        },
      ],
    };
  }),
];

const TRIAGE_FORM_DEFINITION_PAYLOAD = JSON.stringify({
  code: 0,
  data: {
    definition: {
      form: {
        name: "bpm_approval_workbench_v2",
        elements: TRIAGE_FORM_ELEMENTS,
      },
    },
  },
});

const TRIAGE_DICT_CATEGORIES_PAYLOAD = JSON.stringify(
  Array.from({ length: 25 }, (_, idx) => {
    const num = idx + 1;
    return {
      id: `cat_${String(num).padStart(3, "0")}`,
      code: `BPM_CATEGORY_${String(num).padStart(3, "0")}`,
      name: `Approval Category ${num}`,
      group: num % 2 === 0 ? "finance" : "operations",
      enabled: true,
      description: `Standard workflow dictionary category #${num} for BPM approval classification and SLA routing.`,
    };
  })
);

function serveStaticFixtureFile(
  res: http.ServerResponse,
  targetDir: string,
  rawFile: string | undefined,
  notFoundMessage: string
): void {
  let decodedFile = "";
  try {
    decodedFile = rawFile ? decodeURIComponent(rawFile) : "";
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }

  const fileToServe =
    decodedFile && decodedFile.length > 0 ? decodedFile : "index.html";
  const resolvedPath = path.resolve(targetDir, fileToServe);
  const safeTargetPrefix = targetDir.endsWith(path.sep)
    ? targetDir
    : targetDir + path.sep;

  if (
    !resolvedPath.startsWith(safeTargetPrefix) &&
    resolvedPath !== targetDir
  ) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile()) {
    const ext = path.extname(resolvedPath);
    let contentType = "application/octet-stream";
    if (ext === ".html") contentType = "text/html; charset=utf-8";
    else if (ext === ".js")
      contentType = "application/javascript; charset=utf-8";
    else if (ext === ".css") contentType = "text/css; charset=utf-8";
    else if (ext === ".json" || ext === ".map")
      contentType = "application/json; charset=utf-8";

    res.writeHead(200, {
      "Content-Type": contentType,
      "Access-Control-Allow-Origin": "*",
    });
    res.end(fs.readFileSync(resolvedPath));
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(notFoundMessage);
}

function handleTriagePostMock(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown
): void {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    });
    res.end();
    return;
  }
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    void body;
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify(payload));
  });
}

export const test = base.extend<ExtensionFixtures>({
  serverUrl: async ({}, use) => {
    const mockHtmlPath = path.resolve(
      process.cwd(),
      "e2e/fixtures/mock-page.html"
    );
    const privacyHtmlPath = path.resolve(
      process.cwd(),
      "e2e/fixtures/privacy-page.html"
    );
    const appsDistDir = path.resolve(process.cwd(), "e2e/fixtures/apps/dist");
    const requiredTargets = [
      "vue2-dev/bundle.js",
      "vue2-prod/bundle.js",
      "vue3-dev/bundle.js",
      "vue3-prod/bundle.js",
      "react-dev/bundle.js",
      "react-prod/bundle.js",
    ];
    const isMissingAny = requiredTargets.some(
      (target) => !fs.existsSync(path.resolve(appsDistDir, target))
    );
    if (isMissingAny) {
      try {
        execFileSync(
          process.execPath,
          [path.resolve(process.cwd(), "scripts/build-fixture-apps.mjs")],
          { stdio: "pipe" }
        );
      } catch (e) {
        console.error("Auto-building fixture apps failed:", e);
      }
    }
    const sourceMapRequests: string[] = [];
    const server = http.createServer((req, res) => {
      const parsedUrl = new URL(
        req.url || "/",
        `http://${req.headers.host || "127.0.0.1"}`
      );
      const pathname = parsedUrl.pathname;

      if ((req.url || "").includes(".map")) {
        sourceMapRequests.push(req.url || pathname);
      }

      if (pathname === "/api/e2e/sourcemap-requests") {
        if (req.method === "POST") {
          sourceMapRequests.length = 0;
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        });
        res.end(JSON.stringify({ requests: [...sourceMapRequests] }));
        return;
      }

      if (pathname === "/api/large-json") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
        });
        res.end(LARGE_JSON_PAYLOAD);
        return;
      }
      if (pathname === "/api/todo") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(JSON.stringify({ id: 1, title: "E2E Task", completed: false }));
        return;
      }
      if (pathname === "/api/preview/success") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(
          JSON.stringify({
            status: "ok",
            marker: "[PREV-001 SUCCESS RESPONSE MARKER]",
          })
        );
        return;
      }
      if (pathname === "/api/preview/failure") {
        res.writeHead(500, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(
          JSON.stringify({
            error: "Internal Server Error",
            marker: "[PREV-001 FAILURE RESPONSE MARKER]",
          })
        );
        return;
      }
      if (pathname.startsWith("/api/privacy-test")) {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          try {
            const parsed = JSON.parse(body || "{}");
            res.writeHead(200, {
              "Content-Type": "application/json; charset=utf-8",
            });
            res.end(
              JSON.stringify({
                status: "ok",
                requestId: "req-privacy-12345",
                echoEmail: parsed.email ?? "",
                echoPassword: parsed.password ?? "",
                echoToken: parsed.token ?? "",
                echoApiKey: parsed.apiKey ?? "",
                echoSecret: parsed.nested?.secret ?? "",
              })
            );
          } catch {
            res.writeHead(400, {
              "Content-Type": "application/json; charset=utf-8",
            });
            res.end(JSON.stringify({ error: "Invalid JSON" }));
          }
        });
        return;
      }
      if (pathname === "/api/iframe-child-data") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(
          JSON.stringify({
            status: "ok",
            message: "child data loaded",
            timestamp: Date.now(),
          })
        );
        return;
      }
      if (pathname === "/api/triage/form/definition") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        });
        res.end(TRIAGE_FORM_DEFINITION_PAYLOAD);
        return;
      }
      if (pathname === "/api/triage/dict/categories") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        });
        res.end(TRIAGE_DICT_CATEGORIES_PAYLOAD);
        return;
      }
      if (pathname === "/api/triage/approval/precheck") {
        handleTriagePostMock(req, res, 200, {
          code: 50001,
          result: 1,
          msg: "APPROVAL_PRECHECK_BLOCKED",
          detail: "Standby configuration validation failed before submit",
        });
        return;
      }
      if (pathname === "/api/triage/approval/submit") {
        handleTriagePostMock(req, res, 500, {
          code: 50000,
          error: "STANDBY_CONFIG_MISSING",
          message: "Missing standbyOptions for field ssd_a",
        });
        return;
      }
      if (pathname === "/api/triage/auth/profile") {
        res.writeHead(401, {
          "Content-Type": "application/json; charset=utf-8",
          "WWW-Authenticate":
            'Bearer realm="bug-lens-triage", error="invalid_token", error_description="TOKEN_EXPIRED"',
          "Access-Control-Allow-Origin": "*",
        });
        res.end(
          JSON.stringify({
            status: 401,
            code: "AUTH_401",
            msg: "TOKEN_EXPIRED",
            detail: "Access token expired at gateway",
          })
        );
        return;
      }
      if (pathname.startsWith("/iframe-host.html")) {
        const iframeHostPath = path.resolve(
          process.cwd(),
          "e2e/fixtures/iframe-host.html"
        );
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(fs.readFileSync(iframeHostPath));
        return;
      }
      if (pathname.startsWith("/iframe-child.html")) {
        const iframeChildPath = path.resolve(
          process.cwd(),
          "e2e/fixtures/iframe-child.html"
        );
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(fs.readFileSync(iframeChildPath));
        return;
      }
      if (pathname.startsWith("/privacy-page.html")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(fs.readFileSync(privacyHtmlPath));
        return;
      }
      if (pathname.startsWith("/issue-page.html")) {
        const issueHtmlPath = path.resolve(
          process.cwd(),
          "e2e/fixtures/issue-page.html"
        );
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(fs.readFileSync(issueHtmlPath));
        return;
      }
      if (pathname.startsWith("/preview-page.html")) {
        const previewHtmlPath = path.resolve(
          process.cwd(),
          "e2e/fixtures/preview-page.html"
        );
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(fs.readFileSync(previewHtmlPath));
        return;
      }
      if (pathname === "/micro-app-vue3-host.html") {
        const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Micro-App Vue 2 Host + Vue 3 Sub-App Fixture</title>
  </head>
  <body>
    <div id="host-shell" class="host-shell">Host Vue 2 Shell</div>
    <micro-app name="finder-sub" url="/apps/vue3/dev/index.html">
      <micro-app-body>
        <div id="app"></div>
      </micro-app-body>
    </micro-app>
    <script>
      try {
        window.localStorage.clear();
        window.sessionStorage.clear();
      } catch {}
      // 模拟微前端宿主壳的 Vue 2 根实例
      const hostEl = document.getElementById("host-shell");
      if (hostEl) {
        hostEl.__vue__ = {
          $options: { name: "HostVue2Shell" },
          $props: { hostRegion: "cn-east" },
          _data: { hostReady: true },
          $children: [
            {
              $options: { name: "HostSidebar" },
              $children: [],
            },
          ],
        };
      }
      // 主世界全局状态（含敏感字段，验证脱敏）
      window.__INITIAL_STATE__ = {
        tenant: "e2e-micro",
        accessToken: "secret-e2e-jwt",
      };
    </script>
    <script src="/apps/vue3/dev/bundle.js"></script>
    <script>
      // 模拟 Vue DevTools v6 包装格式 { app, version, types }，验证主世界探针解包
      (function wrapDevtoolsApps() {
        const appEl = document.getElementById("app");
        const vueApp = appEl && appEl.__vue_app__;
        const hook = window.__VUE_DEVTOOLS_GLOBAL_HOOK__;
        if (vueApp && hook && Array.isArray(hook.apps)) {
          hook.apps.splice(0, hook.apps.length, {
            app: vueApp,
            version: vueApp.version || "3.5.42",
            types: {},
          });
        }
      })();
    </script>
  </body>
</html>`;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (
        pathname === "/sourcemap-query-fixture" ||
        pathname === "/sourcemap-query-fixture/" ||
        pathname === "/sourcemap-query-fixture/index.html"
      ) {
        const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SourceMap Query Hash & Fallback Fixture</title>
    <link rel="stylesheet" href="/triage-workbench/base.css" />
    <link rel="stylesheet" href="/triage-workbench/table-override.css" />
  </head>
  <body>
    <div id="app"></div>
    <section style="padding: 12px 24px;">
      <button id="btn-fallback-err-1" type="button">Trigger Fallback Error 1</button>
      <button id="btn-fallback-err-2" type="button">Trigger Fallback Error 2</button>
    </section>
    <script src="/triage-workbench/bundle.js?ec3742fe0948065be171"></script>
    <script src="/sourcemap-query-fixture/no-map-fallback.js?deadbeef0123456789ab"></script>
  </body>
</html>`;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (pathname === "/sourcemap-query-fixture/no-map-fallback.js") {
        const js = [
          "(function () {",
          "  function triggerFirstFallbackError() {",
          '    throw new Error("FALLBACK_MAP_ERR_1");',
          "  }",
          "  function triggerSecondFallbackError() {",
          '    throw new Error("FALLBACK_MAP_ERR_2");',
          "  }",
          '  var b1 = document.getElementById("btn-fallback-err-1");',
          '  if (b1) b1.addEventListener("click", function () {',
          "    setTimeout(triggerFirstFallbackError, 0);",
          "  });",
          '  var b2 = document.getElementById("btn-fallback-err-2");',
          '  if (b2) b2.addEventListener("click", function () {',
          "    setTimeout(triggerSecondFallbackError, 0);",
          "  });",
          "})();",
        ].join("\n");
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        });
        res.end(js);
        return;
      }
      if (pathname === "/sourcemap-query-fixture/no-map-fallback.js.map") {
        // 模拟 nginx SPA fallback：对缺失的 .map 返回 HTTP 200 text/html
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        });
        res.end("<!doctype html><html><body>SPA Fallback</body></html>");
        return;
      }
      if (
        pathname === "/triage-workbench" ||
        pathname.startsWith("/triage-workbench/")
      ) {
        const workbenchDir = path.resolve(
          process.cwd(),
          "e2e/fixtures/triage-workbench"
        );
        const workbenchDistDir = path.resolve(workbenchDir, "dist");
        const workbenchBundlePath = path.resolve(workbenchDistDir, "bundle.js");
        if (!fs.existsSync(workbenchBundlePath)) {
          try {
            execFileSync(
              process.execPath,
              [path.resolve(workbenchDir, "build.mjs")],
              { stdio: "pipe" }
            );
          } catch (e) {
            console.error("Auto-building triage-workbench failed:", e);
          }
        }
        const rawFile =
          pathname === "/triage-workbench"
            ? ""
            : pathname.slice("/triage-workbench/".length);
        serveStaticFixtureFile(
          res,
          workbenchDistDir,
          rawFile,
          `Triage workbench file not found: ${pathname}`
        );
        return;
      }
      if (pathname.startsWith("/apps/")) {
        const match = pathname.match(/^\/apps\/([^/]+)\/([^/]+)(?:\/(.*))?$/);
        if (!match) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`Invalid fixture app path: ${pathname}`);
          return;
        }

        const [, framework, mode, rawFile] = match;
        const targetDir = path.resolve(
          process.cwd(),
          "e2e/fixtures/apps/dist",
          `${framework}-${mode}`
        );
        serveStaticFixtureFile(
          res,
          targetDir,
          rawFile,
          `Fixture app file not found: ${pathname}`
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(mockHtmlPath));
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    const address = server.address() as { port: number };
    logE2e("Mock server started", { port: address.port });
    try {
      await use(`http://127.0.0.1:${address.port}/mock-page.html`);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },

  getAppUrl: async ({ serverUrl }, use) => {
    const origin = new URL(serverUrl).origin;
    await use((framework: "vue2" | "vue3" | "react", mode: "dev" | "prod") => {
      return `${origin}/apps/${framework}/${mode}/index.html`;
    });
  },

  context: async ({}, use) => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "playwright-chrome-user-data-")
    );
    logE2e("Launching Chrome for Testing", { slowMoMs, profile: tmpDir });
    const windowPosition = process.env.E2E_WINDOW_POSITION ?? "0,0";
    const windowSize = process.env.E2E_WINDOW_SIZE ?? "1280,900";
    const context = await chromium.launchPersistentContext(tmpDir, {
      headless: false,
      slowMo: slowMoMs,
      viewport: null,
      args: [
        `--disable-extensions-except=${pathToExtension}`,
        `--load-extension=${pathToExtension}`,
        "--allow-file-access-from-files",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=Translate",
        `--window-position=${windowPosition}`,
        `--window-size=${windowSize}`,
      ],
    });

    context.on("page", (page) => {
      if (page.url().includes("aoyia.github.io/bug-lens")) {
        page.close().catch(() => {});
      }
    });
    for (const page of context.pages()) {
      if (page.url().includes("aoyia.github.io/bug-lens")) {
        await page.close().catch(() => {});
      }
    }

    await context.addInitScript(() => {
      let memoryClipboard = "";
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        try {
          const cb = navigator.clipboard as any;
          if (!cb.__bugLensPlaywrightHookInstalled) {
            const origRead = cb.readText?.bind(cb);
            cb.readText = async () => {
              if (
                typeof window !== "undefined" &&
                (window as any).__BUG_LENS_VIRTUAL_CLIPBOARD__ !== undefined
              ) {
                return (window as any).__BUG_LENS_VIRTUAL_CLIPBOARD__;
              }
              if (memoryClipboard) return memoryClipboard;
              return origRead ? await origRead() : "";
            };
            cb.writeText = async (text: string) => {
              memoryClipboard = String(text);
              if (typeof window !== "undefined") {
                (window as any).__BUG_LENS_VIRTUAL_CLIPBOARD__ =
                  memoryClipboard;
              }
            };
            cb.write = async (items: ClipboardItem[]) => {
              for (const item of items) {
                if (item.types?.includes("text/plain")) {
                  const blob = await item.getType("text/plain");
                  memoryClipboard = await blob.text();
                  if (typeof window !== "undefined") {
                    (window as any).__BUG_LENS_VIRTUAL_CLIPBOARD__ =
                      memoryClipboard;
                  }
                  break;
                }
              }
            };
            cb.__bugLensPlaywrightHookInstalled = true;
          }
        } catch {}
      }
    });

    await use(context);
    logE2e("Closing Chrome test context");
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  },

  serviceWorker: async ({ context }, use) => {
    const existing = context
      .serviceWorkers()
      .find((worker) => worker.url().startsWith("chrome-extension://"));
    const serviceWorker =
      existing ??
      (await context.waitForEvent("serviceworker", {
        predicate: (worker) => worker.url().startsWith("chrome-extension://"),
        timeout: 10_000,
      }));
    logE2e("Extension Service Worker ready", { url: serviceWorker.url() });
    await serviceWorker.evaluate(async () => {
      await chrome.storage.local.set({
        skipOnboardingGuide: true,
        selectionDragHintState: { usedDrag: true },
      });
    });
    logE2e("Pre-configured E2E storage: install onboarding page bypassed");
    await use(serviceWorker);
  },

  extensionId: async ({ serviceWorker }, use) => {
    const extensionId = new URL(serviceWorker.url()).host;
    if (!extensionId)
      throw new Error(
        "EXTENSION_ID_MISSING: 无法从 Service Worker URL 提取扩展 ID"
      );
    await use(extensionId);
  },

  actionShortcut: async ({ serviceWorker }, use) => {
    const commands = await serviceWorker.evaluate(async () =>
      chrome.commands.getAll()
    );
    const command = commands.find((entry) => entry.name === "_execute_action");
    if (!command)
      throw new Error("ACTION_COMMAND_MISSING: 构建产物未声明 _execute_action");
    if (!command.shortcut)
      throw new Error(
        "ACTION_SHORTCUT_UNBOUND: Chrome 未绑定 _execute_action 快捷键"
      );
    logE2e("Resolved extension action shortcut", {
      shortcut: command.shortcut,
    });
    await use(parseChromeShortcut(command.shortcut));
  },

  nativeShortcutDriver: async ({ context, actionShortcut }, use) => {
    void actionShortcut;
    const browserAppName = browserAppNameFromExecutable(
      chromium.executablePath()
    );
    let browserPid: number | undefined;
    try {
      const browser = context.browser();
      if (browser) {
        const cdp = await browser.newBrowserCDPSession();
        const info = (await cdp.send("SystemInfo.getProcessInfo")) as {
          processInfo: Array<{ type: string; id: number }>;
        };
        const proc = info.processInfo.find((p) => p.type === "browser");
        browserPid = proc?.id;
        await cdp.detach();
      }
    } catch {
      // 忽略 CDP 获取 PID 失败，安全回退到进程名查找
    }
    const driver = createNativeShortcutDriver(browserAppName, browserPid);
    if (!hasCompletedShortcutPreflight) {
      await driver.preflight();
      hasCompletedShortcutPreflight = true;
    }
    logE2e("Native shortcut driver ready", { browserAppName, browserPid });
    await use(driver);
  },

  nativeSaveDialogDriver: async ({ context }, use) => {
    const browserAppName = browserAppNameFromExecutable(
      chromium.executablePath()
    );
    let browserPid: number | undefined;
    try {
      const browser = context.browser();
      if (browser) {
        const cdp = await browser.newBrowserCDPSession();
        const info = (await cdp.send("SystemInfo.getProcessInfo")) as {
          processInfo: Array<{ type: string; id: number }>;
        };
        const proc = info.processInfo.find((p) => p.type === "browser");
        browserPid = proc?.id;
        await cdp.detach();
      }
    } catch {
      // 回退
    }
    const driver = createNativeSaveDialogDriver(browserAppName, browserPid);
    logE2e("Native save dialog driver ready", { browserAppName, browserPid });
    await use(driver);
  },

  isolatedDownloadDir: async ({}, use) => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "playwright-chrome-download-")
    );
    logE2e("Isolated download directory created", { tmpDir });
    await use(tmpDir);
    logE2e("Cleaning up isolated download directory", { tmpDir });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  },

  openActionPopup: async (
    {
      context,
      serviceWorker,
      extensionId,
      actionShortcut,
      nativeShortcutDriver,
    },
    use
  ) => {
    const popupUrl = `chrome-extension://${extensionId}/popup.html`;
    const browser = context.browser();
    if (!browser)
      throw new Error("BROWSER_CDP_UNAVAILABLE: 未找到 Playwright Browser");
    const browserCdp = await browser.newBrowserCDPSession();
    const popupTargetExists = async (): Promise<boolean> => {
      const result = (await browserCdp.send("Target.getTargets")) as {
        targetInfos: Array<{ url: string }>;
      };
      return result.targetInfos.some((entry) => entry.url === popupUrl);
    };
    const open = async (targetPage: Page): Promise<CdpPopup> => {
      if (targetPage.isClosed())
        throw new Error("TARGET_TAB_MISSING: 目标页面已经关闭");

      return withOsInteractionLock(
        async () => {
          await targetPage.bringToFront();
          await targetPage.waitForFunction(
            () => document.hasFocus(),
            undefined,
            {
              timeout: 2_000,
            }
          );

          const target = await activeTab(serviceWorker);
          const targetUrl = new URL(targetPage.url());
          if (!target?.id || !target.url)
            throw new Error("TARGET_TAB_MISSING: Chrome 没有活动标签页");
          const chromeUrl = new URL(target.url);
          if (
            chromeUrl.origin !== targetUrl.origin ||
            chromeUrl.pathname !== targetUrl.pathname
          ) {
            throw new Error(
              `TARGET_TAB_MISMATCH: Playwright=${safeUrlForLog(targetPage.url())} Chrome=${safeUrlForLog(target.url)}`
            );
          }

          if (await popupTargetExists())
            throw new Error(
              "ACTION_POPUP_TARGET_INVALID: 快捷键发送前已有未关闭的 Popup"
            );

          logE2e("Sending native extension shortcut", {
            shortcut: actionShortcut.raw,
            targetTabId: target.id,
            targetUrl: safeUrlForLog(target.url),
          });
          const diag = await nativeShortcutDriver.press(actionShortcut);
          logE2e("Native extension shortcut sent", {
            focusedWindow: diag.focusedWindow?.trim(),
          });

          // 业务核心契约：必须 100% 通过系统原生全局快捷键触发真实的浏览器原生 Action Popup 浮层。
          // 严禁通过新建 Tab 打开 popup.html 伪造或绕过快捷键测试；若快捷键未成功唤起真实浮层，必须立即报错中断。
          let popup: CdpPopup;
          try {
            popup = await attachToPopupTarget(browserCdp, popupUrl, 2_000);
          } catch {
            // 若 2s 内未捕获到 Action Popup（例如冷启窗口 Cocoa 焦点首次绑定偶发抖动），显式重新置顶并物理重试一次系统级原生快捷键
            logE2e("Retrying native shortcut once for action popup attach");
            await targetPage.bringToFront();
            await new Promise((resolve) => setTimeout(resolve, 300));
            await nativeShortcutDriver.press(actionShortcut);
            popup = await attachToPopupTarget(browserCdp, popupUrl, 5_000);
          }
          logE2e("Attached to real Action Popup", { url: popup.url });
          return popup;
        },
        { label: "openActionPopup" }
      );
    };
    try {
      await use(open);
    } finally {
      await browserCdp.detach().catch(() => undefined);
    }
  },

  waitForPopupClosed: async ({ context, extensionId }, use) => {
    const popupUrl = `chrome-extension://${extensionId}/popup.html`;
    const browser = context.browser();
    if (!browser)
      throw new Error("BROWSER_CDP_UNAVAILABLE: 未找到 Playwright Browser");
    const browserCdp = await browser.newBrowserCDPSession();
    const waitForClosed = async (timeoutMs = 5_000): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const result = (await browserCdp.send("Target.getTargets")) as {
          targetInfos: Array<{ url: string }>;
        };
        const exists = result.targetInfos.some(
          (entry) => entry.url === popupUrl
        );
        if (!exists) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(
        "ACTION_POPUP_CLOSE_TIMEOUT: Popup target 未能在预期时间内关闭"
      );
    };
    try {
      await use(waitForClosed);
    } finally {
      await browserCdp.detach().catch(() => undefined);
    }
  },

  activeTabId: async ({ serviceWorker }, use) => {
    await use(async () => (await activeTab(serviceWorker))?.id);
  },

  openPreviewPage: async ({ context, extensionId }, use) => {
    const open = async (
      sessionId: string,
      options?: { waitForAutoOpenMs?: number }
    ): Promise<Page> => {
      const waitForAutoOpenMs = options?.waitForAutoOpenMs ?? 3_000;
      const targetPath = `/preview.html?sessionId=${sessionId}`;
      const fullUrl = `chrome-extension://${extensionId}${targetPath}`;
      const findExisting = () =>
        context
          .pages()
          .find((p) => !p.isClosed() && p.url().includes(targetPath));

      let previewPage = findExisting();
      if (!previewPage && waitForAutoOpenMs > 0) {
        const deadline = Date.now() + waitForAutoOpenMs;
        while (Date.now() < deadline) {
          previewPage = findExisting();
          if (previewPage) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }

      if (!previewPage) {
        previewPage = await context.newPage();
        await previewPage.goto(fullUrl);
      }

      await previewPage.waitForLoadState("domcontentloaded");
      await previewPage.bringToFront();
      return previewPage;
    };
    await use(open);
  },

  mediaProbe: async ({ context, serviceWorker }, use) => {
    await use(new MediaProbe(context, serviceWorker));
  },
});

export { expect } from "@playwright/test";
