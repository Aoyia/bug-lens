import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";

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

  test("mergeAppSettings backfills missing theme fields, preserves explicit values, and falls back on invalid theme", () => {
    const legacyMerged = mergeAppSettings(DEFAULT_APP_SETTINGS, {
      workflow: {
        language: "zh-CN",
        stopAction: "silentExport",
        autoCopyPrompt: false,
        showWorkflowGuide: false,
      },
    });
    assert.equal(legacyMerged.workflow.theme, "classic");
    assert.equal(legacyMerged.workflow.syncReportTheme, true);
    assert.equal(legacyMerged.workflow.language, "zh-CN");
    assert.equal(legacyMerged.workflow.stopAction, "silentExport");

    const sunsetMerged = mergeAppSettings(DEFAULT_APP_SETTINGS, {
      workflow: {
        theme: "sunset",
        syncReportTheme: false,
      },
    });
    assert.equal(sunsetMerged.workflow.theme, "sunset");
    assert.equal(sunsetMerged.workflow.syncReportTheme, false);

    const nekoMerged = mergeAppSettings(DEFAULT_APP_SETTINGS, {
      workflow: {
        theme: "neko",
        syncReportTheme: true,
      },
    });
    assert.equal(nekoMerged.workflow.theme, "neko");
    assert.equal(nekoMerged.workflow.syncReportTheme, true);

    const invalidMerged = mergeAppSettings(DEFAULT_APP_SETTINGS, {
      workflow: {
        theme: "unknown-skin" as unknown as ThemeId,
        syncReportTheme: false,
      },
    });
    assert.equal(invalidMerged.workflow.theme, "classic");
    assert.equal(invalidMerged.workflow.syncReportTheme, false);
  });

  test("buildEvidencePackage injects data-theme and replaces html lang based on theme option", () => {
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

    const defaultHtml = readReportHtml(buildEvidencePackage(snapshot, assets));
    assert.equal(defaultHtml.includes('data-theme="'), false);
    assert.ok(defaultHtml.includes(`<html lang="${expectedLocale}">`));

    const classicHtml = readReportHtml(
      buildEvidencePackage(snapshot, assets, { theme: "classic" })
    );
    assert.equal(classicHtml.includes('data-theme="'), false);
    assert.ok(classicHtml.includes(`<html lang="${expectedLocale}">`));

    const sunsetHtml = readReportHtml(
      buildEvidencePackage(snapshot, assets, { theme: "sunset" })
    );
    assert.ok(sunsetHtml.includes('data-theme="sunset"'));
    assert.ok(
      sunsetHtml.includes(`<html lang="${expectedLocale}" data-theme="sunset">`)
    );

    const nekoHtml = readReportHtml(
      buildEvidencePackage(snapshot, assets, { theme: "neko" })
    );
    assert.ok(nekoHtml.includes('data-theme="neko"'));
    assert.ok(
      nekoHtml.includes(`<html lang="${expectedLocale}" data-theme="neko">`)
    );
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
});
