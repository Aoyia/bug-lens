import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  buildIssueSequenceContext,
  ISSUE_SEQUENCE_WINDOW_MS,
} from "../../src/domain/issue-scene.ts";
import { generatePlaywrightScript } from "../../src/preview/playwright-generator.ts";
import {
  buildAiPrompt,
  buildCompactAiPrompt,
} from "../../src/preview/evidence/ai-prompt-builder.ts";
import type { EvidencePackageSnapshot } from "../../src/preview/evidence/types.ts";
import { PreviewSessionRuntime } from "../../src/preview/preview-session-runtime.ts";
import type {
  ElementDescriptor,
  InteractionRecord,
  RecordingSession,
} from "../../src/shared/protocol.ts";

function loadDict(locale: "en" | "zh_CN") {
  return JSON.parse(
    readFileSync(
      resolve(process.cwd(), `src/_locales/${locale}/messages.json`),
      "utf8"
    )
  ) as Record<string, { message: string }>;
}

const buttonElement: ElementDescriptor = {
  tagName: "button",
  id: "save",
  classNames: ["primary"],
  attributes: {},
  text: "Save changes",
  accessibleName: "Save changes",
  boundingBox: { x: 100, y: 120, width: 120, height: 36 },
  locators: [
    {
      kind: "id",
      expression: "#save",
      matchCount: 1,
      stabilityScore: 0.95,
      reasons: ["id"],
    },
  ],
};

function interaction(
  id: string,
  kind: InteractionRecord["kind"],
  createdAt: number,
  overrides: Partial<InteractionRecord> = {}
): InteractionRecord {
  return {
    id,
    sessionId: "circle-ui-session",
    kind,
    status: "confirmed",
    createdAt,
    page: {
      url: "https://example.com/checkout",
      title: "Checkout",
      frameId: 0,
    },
    input: { pointerType: "mouse", button: 0, isTrusted: true },
    coordinates: {
      clientX: 160,
      clientY: 138,
      pageX: 160,
      pageY: 138,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1280, height: 720 },
    },
    element: buttonElement,
    screenshot: { status: "disabled" },
    ...overrides,
  };
}

function legacyCircleInteraction(
  id: string,
  createdAt: number
): InteractionRecord {
  return {
    ...interaction(id, "click", createdAt),
    kind: "circle_highlight" as InteractionRecord["kind"],
    element: {
      tagName: "region",
      classNames: [],
      attributes: {},
      boundingBox: { x: 20, y: 30, width: 220, height: 140 },
      locators: [],
    },
    metadata: {
      circleGesture: {
        bounds: { left: 20, top: 30, width: 220, height: 140 },
        ellipse: { cx: 130, cy: 100, rx: 110, ry: 70 },
        turns: 1.25,
        direction: "cw",
        durationMs: 640,
      },
    } as InteractionRecord["metadata"],
  };
}

const session = {
  id: "circle-ui-session",
  schemaVersion: 2,
  extensionVersion: "0.7.50",
  status: "PREVIEW_READY",
  target: {
    tabId: 1,
    initialUrl: "https://example.com/checkout",
    initialTitle: "Checkout",
  },
  options: {
    captureAudio: false,
    captureVideo: false,
    captureScreenshots: true,
    captureConsole: true,
    captureNetwork: true,
    captureNetworkBodies: true,
    captureFrameworkState: false,
    captureCircleGesture: true,
    privacyMode: "safe",
    mediaTimesliceMs: 1000,
    maxResponseBodyBytes: 1_000_000,
    maxSessionBytes: 10_000_000,
  },
  timeline: {
    createdAtEpochMs: 1_000,
    startedAtEpochMs: 1_000,
    durationMs: 4_000,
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
  nonce: "circle-ui-nonce",
} as RecordingSession;

function snapshotWith(
  interactions: InteractionRecord[]
): EvidencePackageSnapshot {
  return {
    session,
    interactions,
    consoleEntries: [],
    networkEntries: [],
    excluded: { interaction: 0, console: 0, network: 0 },
    hasMedia: false,
  };
}

test("legacy circle_highlight records are excluded from preview and issue sequence context", async () => {
  const legacy = legacyCircleInteraction("legacy-circle", 1_200);
  const click = interaction("click-save", "click", 1_300);
  const runtime = new PreviewSessionRuntime({
    getSession: async () => session,
    saveSession: async () => undefined,
    getInteractions: async () => [legacy, click],
    getExportSelection: async () => undefined,
    getConsole: async () => [],
    getNetwork: async () => [],
    getIssueScenes: async () => [],
    getEvidenceAssetsForSession: async () => [],
    getMediaSummary: async () => ({ count: 0, mimeType: "video/webm" }),
    getFrameworkStates: async () => [],
    getEvidenceAssets: async () => [],
    getMediaChunks: async () => [],
    saveNetwork: async () => undefined,
  } as any);

  await runtime.load(session.id);
  assert.deepEqual(
    runtime.getReportSnapshot()?.interactions.all.map((item) => item.id),
    ["click-save"]
  );

  const context = buildIssueSequenceContext({
    anchorEpochMs: 2_000,
    windowMs: ISSUE_SEQUENCE_WINDOW_MS,
    interactions: [legacy, click],
  });
  assert.deepEqual(
    context?.interactions.map((item) => item.kind),
    ["click"]
  );
});

test("Playwright generation skips legacy circle_highlight records", () => {
  const script = generatePlaywrightScript({
    session,
    interactions: [
      interaction("click-save", "click", 1_100),
      legacyCircleInteraction("legacy-circle", 1_200),
    ],
    consoleEntries: [],
    networkEntries: [],
  });

  assert.doesNotMatch(script, /circle_highlight|画圈聚焦/);
  assert.match(script, /Recorded evidence: 1 interactions/);
  assert.match(script, /page\.locator\("#save"\)\.click\(\)/);
});

test("AI prompts omit legacy circle-highlight counts, rules, and labels", () => {
  const snapshot = snapshotWith([
    interaction("click-save", "click", 1_100),
    legacyCircleInteraction("legacy-circle", 1_200),
  ]);
  const prompts = [
    buildAiPrompt(snapshot, "report.zip", { promptLanguage: "en-US" }),
    buildAiPrompt(snapshot, "report.zip", { promptLanguage: "zh-CN" }),
    buildCompactAiPrompt(snapshot, "report.zip", {
      promptLanguage: "en-US",
    }),
    buildCompactAiPrompt(snapshot, "report.zip", {
      promptLanguage: "zh-CN",
    }),
  ];

  for (const prompt of prompts) {
    assert.doesNotMatch(prompt, /circle_highlight|circle highlights|画圈聚焦/);
  }
});

test("circle gesture i18n describes a transient Mark Scene shortcut", () => {
  const zhDict = loadDict("zh_CN");
  const enDict = loadDict("en");
  const cjk = /[\u3400-\u9fff]/;

  for (const key of [
    "circleGesture",
    "circleGestureDesc",
    "circleGestureMarkIssue",
  ]) {
    assert.ok(zhDict[key]?.message, `zh_CN missing ${key}`);
    assert.ok(enDict[key]?.message, `en missing ${key}`);
    assert.doesNotMatch(enDict[key].message, cjk, `en ${key} contains CJK`);
  }

  assert.equal(zhDict.circleGesture.message, "画圈标记现场");
  assert.equal(
    zhDict.circleGestureDesc.message,
    "录屏时识别鼠标画圈手势，仅悬浮提示“标记现场”快捷入口（不主动采集数据）"
  );
  assert.equal(zhDict.circleGestureMarkIssue.message, "标记现场");
  assert.equal(enDict.circleGesture.message, "Circle to Mark Scene");
  assert.equal(
    enDict.circleGestureDesc.message,
    'Detect mouse circling gestures during recording to show a quick "Mark Scene" button without logging timeline data'
  );
  assert.equal(enDict.circleGestureMarkIssue.message, "Mark Scene");

  for (const obsolete of [
    "stepCircleHighlight",
    "circleHighlightBadge",
    "circleHighlightRegionLabel",
    "kindCircleHighlight",
  ]) {
    assert.equal(obsolete in zhDict, false, `zh_CN still contains ${obsolete}`);
    assert.equal(obsolete in enDict, false, `en still contains ${obsolete}`);
  }
});
