import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

// @ts-expect-error scripts/build.mjs 是未生成类型声明的构建脚本
import { compileReportStaticCss } from "../scripts/build.mjs";
import {
  buildEvidencePackage,
  type EvidencePackageSnapshot,
  type StaticReportAssets,
} from "../src/preview/evidence-package.ts";
import { getLocale } from "../src/shared/i18n.ts";
import type { RecordingSession } from "../src/shared/protocol.ts";
import {
  DEFAULT_APP_SETTINGS,
  mergeAppSettings,
} from "../src/shared/settings.ts";
import {
  applyTheme,
  normalizeTheme,
  THEME_CACHE_KEY,
  type ThemeId,
} from "../src/shared/theme.ts";

describe("theme helpers", () => {
  test("normalizeTheme normalizes valid and fallback values", () => {
    assert.equal(normalizeTheme("sunset"), "sunset");
    assert.equal(normalizeTheme("neko"), "neko");
    assert.equal(normalizeTheme("classic"), "classic");
    assert.equal(normalizeTheme(undefined), "classic");
    assert.equal(normalizeTheme(null), "classic");
    assert.equal(normalizeTheme("unknown"), "classic");
  });

  test("applyTheme updates root data-theme attribute, localStorage cache, and tolerates missing globals", () => {
    const calls: Array<
      | { op: "set"; name: string; value: string }
      | { op: "remove"; name: string }
    > = [];
    const mockRoot = {
      setAttribute(name: string, value: string) {
        calls.push({ op: "set", name, value });
      },
      removeAttribute(name: string) {
        calls.push({ op: "remove", name });
      },
    } as unknown as HTMLElement;

    assert.equal(applyTheme("sunset", mockRoot), "sunset");
    assert.equal(applyTheme("neko", mockRoot), "neko");
    assert.equal(applyTheme("classic", mockRoot), "classic");
    assert.deepEqual(calls, [
      { op: "set", name: "data-theme", value: "sunset" },
      { op: "set", name: "data-theme", value: "neko" },
      { op: "remove", name: "data-theme" },
    ]);

    assert.equal(typeof document, "undefined");
    assert.equal(typeof localStorage, "undefined");
    assert.doesNotThrow(() => {
      assert.equal(applyTheme("sunset"), "sunset");
      assert.equal(applyTheme("neko"), "neko");
      assert.equal(applyTheme("classic", null), "classic");
    });

    const storageMap = new Map<string, string>();
    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage"
    );
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: {
        getItem(key: string) {
          return storageMap.get(key) ?? null;
        },
        setItem(key: string, value: string) {
          storageMap.set(key, value);
        },
      },
    });
    try {
      assert.equal(applyTheme("neko", mockRoot), "neko");
      assert.equal(storageMap.get(THEME_CACHE_KEY), "neko");
      assert.equal(applyTheme("classic", mockRoot), "classic");
      assert.equal(storageMap.get(THEME_CACHE_KEY), "classic");
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(
          globalThis,
          "localStorage",
          originalStorageDescriptor
        );
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });

  test("mergeAppSettings backfills theme, ignores legacy syncReportTheme, and falls back on invalid theme", () => {
    const legacyMerged = mergeAppSettings(DEFAULT_APP_SETTINGS, {
      workflow: {
        language: "zh-CN",
        stopAction: "silentExport",
        autoCopyPrompt: false,
        showWorkflowGuide: false,
      },
    });
    assert.equal(legacyMerged.workflow.theme, "classic");
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        legacyMerged.workflow,
        "syncReportTheme"
      ),
      false
    );
    assert.equal(legacyMerged.workflow.language, "zh-CN");
    assert.equal(legacyMerged.workflow.stopAction, "silentExport");

    const sunsetMerged = mergeAppSettings(DEFAULT_APP_SETTINGS, {
      workflow: {
        theme: "sunset",
        syncReportTheme: false,
      },
    });
    assert.equal(sunsetMerged.workflow.theme, "sunset");
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        sunsetMerged.workflow,
        "syncReportTheme"
      ),
      false
    );

    const invalidMerged = mergeAppSettings(DEFAULT_APP_SETTINGS, {
      workflow: {
        theme: "unknown-skin" as unknown as ThemeId,
        syncReportTheme: false,
      },
    });
    assert.equal(invalidMerged.workflow.theme, "classic");
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        invalidMerged.workflow,
        "syncReportTheme"
      ),
      false
    );
  });

  test("buildEvidencePackage always strips data-theme and replaces html lang", () => {
    const session: RecordingSession = {
      id: "theme-test-session",
      schemaVersion: 2,
      extensionVersion: "0.7.45",
      status: "PREVIEW_READY",
      target: {
        tabId: 1,
        initialUrl: "https://example.com/",
        initialTitle: "Theme Test",
      },
      options: {
        captureAudio: false,
        captureVideo: false,
        captureScreenshots: true,
        captureConsole: true,
        captureNetwork: true,
        captureNetworkBodies: true,
        privacyMode: "safe",
        mediaTimesliceMs: 1000,
        maxResponseBodyBytes: 1_000_000,
        maxSessionBytes: 10_000_000,
      },
      timeline: {
        createdAtEpochMs: 1,
        startedAtEpochMs: 2,
        stoppedAtEpochMs: 3,
        durationMs: 1,
      },
      quality: {
        overall: "complete",
        interactionCount: 0,
        confirmedInteractionCount: 0,
        primaryScreenshotCount: 0,
        fallbackScreenshotCount: 0,
        unavailableScreenshotCount: 0,
        consoleEntryCount: 0,
        networkEntryCount: 0,
        issues: [],
      },
      nonce: "nonce",
    };

    const snapshot: EvidencePackageSnapshot = {
      session,
      interactions: [],
      consoleEntries: [],
      networkEntries: [],
      excluded: { interaction: 0, console: 0, network: 0 },
      hasMedia: false,
    };

    const assets: StaticReportAssets = {
      html: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bug Lens</title></head><body><script id="__BUG_LENS_DATA__" type="application/json"></script></body></html>',
      script: "void 0;",
      styles: "body {}",
      icon: new Uint8Array([1, 2, 3]),
    };

    const expectedLocale = getLocale();
    const readReportHtml = (files: ReturnType<typeof buildEvidencePackage>) => {
      const reportFile = files.find((f) => f.name === "report.html");
      assert.ok(reportFile, "report.html must be emitted");
      return new TextDecoder().decode(reportFile.data);
    };

    for (const html of [
      assets.html,
      assets.html.replace(
        '<html lang="en">',
        '<html lang="en" data-theme="neko">'
      ),
    ]) {
      const reportHtml = readReportHtml(
        buildEvidencePackage(snapshot, { ...assets, html })
      );
      assert.ok(reportHtml.includes(`<html lang="${expectedLocale}">`));
      assert.equal(reportHtml.match(/data-theme=/g)?.length ?? 0, 0);
    }
  });

  test("neko preview theme keeps overflow-visible stickers while bounding grid row and panel heights for scrolling", () => {
    const nekoCss = readFileSync(
      resolve(
        import.meta.dirname,
        "../src/entrypoints/preview/styles/theme-neko.css"
      ),
      "utf-8"
    );

    const workspaceMatch = nekoCss.match(
      /html\[data-theme="neko"\]\s+\.zen-workspace\s*\{([^}]*)\}/
    );
    assert.ok(workspaceMatch, ".zen-workspace neko rule must exist");
    assert.match(workspaceMatch[1], /grid-template-rows:\s*minmax\(0,\s*1fr\)/);
    assert.match(workspaceMatch[1], /min-height:\s*0/);

    const mobileMediaMatch = nekoCss.match(
      /@media\s*\(max-width:\s*1100px\)\s*\{[\s\S]*?html\[data-theme="neko"\]\s+\.zen-workspace[\s\S]*?\{([^}]*)\}/
    );
    assert.ok(mobileMediaMatch, "narrow-viewport neko media query must exist");
    assert.match(mobileMediaMatch[1], /grid-template-rows:\s*auto/);

    for (const selector of [
      ".zen-left-panel",
      ".zen-right-panel",
      ".zen-tab-box",
    ]) {
      const escaped = selector.replace(".", "\\.");
      const blockMatch = nekoCss.match(
        new RegExp(`html\\[data-theme="neko"\\]\\s+${escaped}\\s*\\{([^}]*)\\}`)
      );
      assert.ok(blockMatch, `${selector} neko rule must exist`);
      assert.match(
        blockMatch[1],
        /min-height:\s*0/,
        `${selector} must declare min-height: 0 so inner lists can scroll`
      );
    }
  });

  test("sunset stylesheets have zero undefined --bl-* custom property references", () => {
    const readCss = (relPath: string) =>
      readFileSync(resolve(import.meta.dirname, "..", relPath), "utf-8");

    const definedTokens = new Set<string>();
    for (const relPath of [
      "src/shared/styles/tokens.css",
      "src/shared/styles/themes/sunset-tokens.css",
      "src/shared/styles/themes/neko-tokens.css",
    ]) {
      const css = readCss(relPath);
      for (const match of css.matchAll(/(--bl-[a-zA-Z0-9-]+)\s*:/g)) {
        definedTokens.add(match[1]);
      }
    }

    const sunsetFiles = [
      "src/shared/styles/themes/sunset-tokens.css",
      "src/entrypoints/popup/styles/theme-sunset.css",
      "src/entrypoints/options/styles/theme-sunset.css",
      "src/entrypoints/preview/styles/theme-sunset.css",
    ];
    for (const relPath of sunsetFiles) {
      const css = readCss(relPath);
      const missing = new Set<string>();
      for (const match of css.matchAll(
        /var\(\s*(--bl-[a-zA-Z0-9-]+)\s*(?:,|\))/g
      )) {
        if (!definedTokens.has(match[1])) {
          missing.add(match[1]);
        }
      }
      assert.deepEqual(
        [...missing],
        [],
        `${relPath} references undefined tokens: ${[...missing].join(", ")}`
      );
    }
  });

  test("offline report source excludes runtime theme switching and preserves stacked layout", () => {
    const reportHtml = readFileSync(
      resolve(import.meta.dirname, "../src/entrypoints/report/index.html"),
      "utf-8"
    );
    const reportScript = readFileSync(
      resolve(import.meta.dirname, "../src/entrypoints/report/index.ts"),
      "utf-8"
    );
    const reportStaticCss = readFileSync(
      resolve(import.meta.dirname, "../src/entrypoints/report/static.css"),
      "utf-8"
    );

    assert.equal(reportHtml.includes("report-theme-toggle"), false);
    assert.equal(
      reportScript.includes("shared/theme"),
      false,
      "offline report entry must not import extension theme runtime"
    );
    assert.equal(reportScript.includes("report-theme-toggle"), false);
    assert.equal(reportScript.includes("data-theme"), false);
    assert.equal(reportStaticCss.includes("report-theme-toggle"), false);
    assert.equal(reportStaticCss.includes("data-theme"), false);

    const stackedMediaMatch = reportStaticCss.match(
      /@media\s*\(max-width:\s*900px\)\s*\{([\s\S]*?)\n\}/
    );
    assert.ok(stackedMediaMatch, "@media (max-width: 900px) block must exist");
    const stackedBlock = stackedMediaMatch[1];
    assert.match(stackedBlock, /\.zen-titlebar\s*\{/);
    assert.match(stackedBlock, /\.zen-workspace\s*\{/);
    assert.match(
      stackedBlock,
      /\.zen-left-panel,[\s\S]*?\.zen-right-panel\s*\{/
    );
  });

  test("compiled offline report CSS contains only shared report styles", async () => {
    const css = await compileReportStaticCss({ minify: true });

    assert.ok(css.length > 0, "compiled report CSS must be non-empty");
    assert.match(css, /\.zen-workspace/);
    assert.match(css, /\.report-status/);
    assert.equal(css.includes("data-theme"), false);
    assert.equal(css.includes("data:image/webp"), false);
    assert.equal(css.includes(".ticket-modal-header"), false);
    assert.equal(css.includes(".ticket-modal-tabs"), false);
    assert.equal(css.includes(".playwright-script-output"), false);
    assert.match(css, /\.confirm-dialog/);
    assert.ok(
      Buffer.byteLength(css, "utf8") < 80_000,
      "offline report CSS must stay below 80 KB"
    );
  });

  test("neko responsive sticker guards and preview issue-pane scroll rules are present", () => {
    const optionsNekoCss = readFileSync(
      resolve(
        import.meta.dirname,
        "../src/entrypoints/options/styles/theme-neko.css"
      ),
      "utf-8"
    );
    const previewNekoCss = readFileSync(
      resolve(
        import.meta.dirname,
        "../src/entrypoints/preview/styles/theme-neko.css"
      ),
      "utf-8"
    );

    assert.equal(
      /right:\s*268px/.test(optionsNekoCss),
      false,
      "Options card #2 peeking cat must not use rigid right: 268px"
    );
    assert.match(
      optionsNekoCss,
      /\.settings-card:has\(\.theme-selector-block\)\s*\+\s*\.settings-card::before[\s\S]*?right:\s*clamp\(/
    );
    assert.match(
      optionsNekoCss,
      /@media\s*\(max-width:\s*900px\)[\s\S]*?\.settings-card:has\(\.theme-selector-block\)\s*\+\s*\.settings-card::before/
    );
    assert.match(
      optionsNekoCss,
      /@media\s*\(max-width:\s*780px\)[\s\S]*?\.settings-card:has\(\.theme-selector-block\)\s*\+\s*\.settings-card::before/
    );
    assert.match(
      optionsNekoCss,
      /@media\s*\(max-height:\s*640px\)[\s\S]*?\.sidebar-footer::before/
    );

    const issuesPanelMatch = previewNekoCss.match(
      /html\[data-theme="neko"\]\s+#tab-pane-issues\s+\.integrated-card-panel\s*\{([^}]*)\}/
    );
    assert.ok(
      issuesPanelMatch,
      "Neko preview #tab-pane-issues .integrated-card-panel rule must exist"
    );
    assert.match(issuesPanelMatch[1], /height:\s*auto/);
    assert.match(issuesPanelMatch[1], /overflow:\s*visible/);
  });

  test("sunset and neko themes guard active tab/button hover states against white-on-white overrides", () => {
    for (const [theme, relPath] of [
      ["sunset", "../src/entrypoints/preview/styles/theme-sunset.css"],
      ["neko", "../src/entrypoints/preview/styles/theme-neko.css"],
    ] as const) {
      const css = readFileSync(resolve(import.meta.dirname, relPath), "utf-8");
      assert.match(
        css,
        new RegExp(
          `html\\[data-theme="${theme}"\\]\\s+\\.zen-tab-btn:not\\(\\.active\\):hover`
        ),
        `${theme} .zen-tab-btn hover rule must exclude .active`
      );
      assert.match(
        css,
        new RegExp(
          `html\\[data-theme="${theme}"\\]\\s+\\.zen-tab-btn\\.active:hover`
        ),
        `${theme} must explicitly lock .zen-tab-btn.active:hover`
      );
    }
  });
});
