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
import { formatTicketInteractions } from "../../src/preview/evidence/ticket-formatter.ts";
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

function circleInteraction(
  id: string,
  createdAt: number,
  overrides: Partial<InteractionRecord> = {}
): InteractionRecord {
  return {
    ...interaction(id, "click", createdAt),
    kind: "circle_highlight",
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
    },
    ...overrides,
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

test("Preview keeps unpromoted circles while excluding cancelled and issue-referenced records", async () => {
  const unpromoted = circleInteraction("unpromoted-circle", 1_200);
  const cancelled = circleInteraction("cancelled-circle", 1_250, {
    status: "cancelled",
  });
  const promoted = circleInteraction("promoted-circle", 1_280);
  const click = interaction("click-save", "click", 1_300);
  const runtime = new PreviewSessionRuntime({
    getSession: async () => session,
    saveSession: async () => undefined,
    getInteractions: async () => [cancelled, click, promoted, unpromoted],
    getExportSelection: async () => undefined,
    getConsole: async () => [],
    getNetwork: async () => [],
    getIssueScenes: async () => [
      { sessionId: session.id, sourceInteractionId: promoted.id },
    ],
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
    ["unpromoted-circle", "click-save"]
  );

  const context = buildIssueSequenceContext({
    anchorEpochMs: 2_000,
    windowMs: ISSUE_SEQUENCE_WINDOW_MS,
    interactions: [unpromoted, cancelled, promoted, click],
  });
  assert.deepEqual(
    context?.interactions.map((item) => item.kind),
    ["click"]
  );
});

test("Playwright generation skips circle_highlight records even when visible in preview", () => {
  const script = generatePlaywrightScript({
    session,
    interactions: [
      interaction("click-save", "click", 1_100),
      circleInteraction("unpromoted-circle", 1_200),
    ],
    consoleEntries: [],
    networkEntries: [],
  });

  assert.doesNotMatch(script, /circle_highlight|画圈聚焦/);
  assert.match(script, /Recorded evidence: 1 interactions/);
  assert.match(script, /page\.locator\("#save"\)\.click\(\)/);
});

test("AI prompts explain circle highlights only when unpromoted records exist", () => {
  const withoutCircle = snapshotWith([
    interaction("click-save", "click", 1_100),
  ]);
  const withoutPrompts = [
    buildAiPrompt(withoutCircle, "report.zip", { promptLanguage: "en-US" }),
    buildAiPrompt(withoutCircle, "report.zip", { promptLanguage: "zh-CN" }),
    buildCompactAiPrompt(withoutCircle, "report.zip", {
      promptLanguage: "en-US",
    }),
    buildCompactAiPrompt(withoutCircle, "report.zip", {
      promptLanguage: "zh-CN",
    }),
  ];

  for (const prompt of withoutPrompts) {
    assert.doesNotMatch(
      prompt,
      /circle_highlight|circle highlights|画圈聚焦|acted.*circled|主动圈出/i
    );
  }

  const withCircle = snapshotWith([
    interaction("click-save", "click", 1_100),
    circleInteraction("first-circle", 1_200),
    circleInteraction("second-circle", 1_300),
  ]);
  const fullEn = buildAiPrompt(withCircle, "report.zip", {
    promptLanguage: "en-US",
  });
  const fullZh = buildAiPrompt(withCircle, "report.zip", {
    promptLanguage: "zh-CN",
  });
  const compactEn = buildCompactAiPrompt(withCircle, "report.zip", {
    promptLanguage: "en-US",
  });
  const compactZh = buildCompactAiPrompt(withCircle, "report.zip", {
    promptLanguage: "zh-CN",
  });

  assert.match(fullEn, /2 circle highlights/);
  assert.match(fullEn, /with `kind: "circle_highlight"` mark areas/);
  assert.match(fullEn, /actively circled during recording/);
  assert.match(fullEn, /highlighted screenshots and target bounds/);
  assert.match(fullZh, /2 处画圈聚焦/);
  assert.match(
    fullZh,
    /`kind: "circle_highlight"` 的条目表示用户在录制时主动圈出的区域/
  );
  assert.match(
    compactEn,
    /2 unpromoted circle_highlight interaction\(s\) mark areas the user actively circled; inspect their screenshots and target bounds/
  );
  assert.match(
    compactZh,
    /存在 2 处未转现场的画圈聚焦（kind="circle_highlight"），请结合其红框截图与圈选区域一并排查/
  );
});

test("ticket steps format unpromoted circle highlights with semantic targets", () => {
  const regionStep = formatTicketInteractions(
    [circleInteraction("region-circle", 1_200)],
    false
  )[0];
  const namedElement: ElementDescriptor = {
    ...buttonElement,
    tagName: "button",
    text: "Save changes",
    accessibleName: "Save changes",
  };
  const namedStep = formatTicketInteractions(
    [
      circleInteraction("named-circle", 1_300, {
        element: namedElement,
      }),
    ],
    true
  )[0];

  assert.equal(regionStep?.actionDesc, "画圈聚焦 圈选区域");
  assert.equal(namedStep?.actionDesc, 'Circle highlight "Save changes"');
});

test("circle gesture i18n describes automatic collection and deduplicating promotion", () => {
  const zhDict = loadDict("zh_CN");
  const enDict = loadDict("en");
  const cjk = /[\u3400-\u9fff]/;

  for (const key of [
    "circleGesture",
    "circleGestureDesc",
    "circleGestureMarkIssue",
    "stepCircleHighlight",
    "circleHighlightBadge",
    "circleHighlightRegionLabel",
    "kindCircleHighlight",
  ]) {
    assert.ok(zhDict[key]?.message, `zh_CN missing ${key}`);
    assert.ok(enDict[key]?.message, `en missing ${key}`);
    assert.doesNotMatch(enDict[key].message, cjk, `en ${key} contains CJK`);
  }

  assert.equal(zhDict.circleGesture.message, "画圈标记现场");
  assert.equal(
    zhDict.circleGestureDesc.message,
    "录屏时识别鼠标画圈手势，自动记录圈选聚焦区域与红框截图；点击“标记现场”可补充描述且不重复记录"
  );
  assert.equal(zhDict.circleGestureMarkIssue.message, "标记现场");
  assert.equal(enDict.circleGesture.message, "Circle to Mark Scene");
  assert.equal(
    enDict.circleGestureDesc.message,
    'Detect mouse circling gestures during recording to log the circled area with a highlighted screenshot; clicking "Mark Scene" promotes it without duplicating'
  );
  assert.equal(enDict.circleGestureMarkIssue.message, "Mark Scene");

  assert.equal(zhDict.stepCircleHighlight.message, "画圈聚焦");
  assert.equal(zhDict.circleHighlightBadge.message, "画圈聚焦");
  assert.equal(zhDict.circleHighlightRegionLabel.message, "圈选区域");
  assert.equal(zhDict.kindCircleHighlight.message, "画圈聚焦");
  assert.equal(enDict.stepCircleHighlight.message, "Circle highlight");
  assert.equal(enDict.circleHighlightBadge.message, "Circle");
  assert.equal(enDict.circleHighlightRegionLabel.message, "circled region");
  assert.equal(enDict.kindCircleHighlight.message, "Circle");
});
