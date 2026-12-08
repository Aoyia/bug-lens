import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTicketBundle,
  buildTicketHtml,
  buildTicketTemplate,
} from "../../src/preview/evidence/ticket-formatter.ts";
import type { EvidencePackageSnapshot } from "../../src/preview/evidence/types.ts";
import { setUserLanguagePreference } from "../../src/shared/i18n.ts";
import type {
  ConsoleEntry,
  InteractionRecord,
  NetworkEntry,
  RecordingSession,
} from "../../src/shared/protocol.ts";

function createSnapshot(
  overrides: Partial<EvidencePackageSnapshot> = {}
): EvidencePackageSnapshot {
  const session = {
    id: "sess-formatter-01",
    schemaVersion: 2,
    extensionVersion: "0.7.49",
    status: "PREVIEW_READY",
    target: {
      tabId: 1,
      initialUrl: "https://example.test/orders?a=1&b=2",
      initialTitle: 'Order "Review" <Draft>',
    },
    options: { privacyMode: "safe" },
    timeline: {
      createdAtEpochMs: 1730000000000,
      startedAtEpochMs: 1730000000000,
      durationMs: 12000,
    },
    quality: { overall: "complete", issues: [] },
    nonce: "nonce-1",
  } as unknown as RecordingSession;

  return {
    session,
    interactions: [],
    consoleEntries: [],
    networkEntries: [],
    excluded: { interaction: 0, console: 0, network: 0 },
    hasMedia: true,
    ...overrides,
  };
}

test("buildTicketBundle matches buildTicketTemplate & buildTicketHtml and escapes quotes via escapeHtml", async () => {
  await setUserLanguagePreference("zh-CN");
  const interactions = [
    {
      id: "int-1",
      sessionId: "sess-formatter-01",
      kind: "click",
      status: "confirmed",
      createdAt: 1730000001000,
      page: { url: "https://example.test/orders", title: "Orders", frameId: 0 },
      input: { pointerType: "mouse", button: 0, isTrusted: true },
      coordinates: {} as any,
      element: {
        tagName: "BUTTON",
        text: "提交 '订单'",
        accessibleName: "提交 '订单'",
        classNames: [],
      } as any,
      screenshot: { status: "captured" },
    },
  ] as InteractionRecord[];

  const networkEntries = Array.from({ length: 7 }, (_, i) => ({
    id: `net-${i}`,
    sessionId: "sess-formatter-01",
    createdAt: 1730000002000 + i,
    url: `https://api.example.test/item/${i}?q="x"`,
    method: "POST",
    status: 502,
    statusText: "Bad Gateway",
    durationMs: 120 + i,
  })) as NetworkEntry[];

  const consoleEntries = Array.from({ length: 6 }, (_, i) => ({
    id: `con-${i}`,
    sessionId: "sess-formatter-01",
    createdAt: 1730000003000 + i,
    level: "error",
    text: `Error #${i}: "boom" & <script>`,
  })) as ConsoleEntry[];

  const snap = createSnapshot({
    interactions,
    networkEntries,
    consoleEntries,
  });

  const bundle = buildTicketBundle(snap, "report-test.zip");
  assert.equal(bundle.markdown, buildTicketTemplate(snap, "report-test.zip"));
  assert.equal(bundle.html, buildTicketHtml(snap, "report-test.zip"));

  // escapeHtml 统一转义 &, <, >, ", '
  assert.ok(
    bundle.html.includes("Order &quot;Review&quot; &lt;Draft&gt;"),
    "标题中的双引号与尖括号应由 escapeHtml 统一转义"
  );
  assert.ok(
    bundle.html.includes("&quot;boom&quot; &amp; &lt;script&gt;"),
    "报错正文中的特殊字符应由 escapeHtml 统一转义"
  );
  // 异常超 5 条输出截断汇总行
  assert.ok(bundle.markdown.includes("等共 7 个失败接口"));
  assert.ok(bundle.markdown.includes("等共 6 条报错"));
  assert.ok(bundle.html.includes("7 total failed requests"));
  assert.ok(bundle.html.includes("6 total errors"));
});

test("buildTicketBundle English mode renders consistent view model for markdown and html", async () => {
  await setUserLanguagePreference("en-US");
  try {
    const snap = createSnapshot({
      ticketCuration: {
        excludedScreenshotInteractionIds: new Set(),
        customStepDescriptions: {},
        customTicketNarrative: {
          actual: "Save button fails",
          expected: "Order saved",
        },
      },
    });
    const bundle = buildTicketBundle(snap, "en-report.zip");
    assert.ok(bundle.markdown.includes("## [Problem Description]"));
    assert.ok(bundle.markdown.includes("- Actual: Save button fails"));
    assert.ok(bundle.markdown.includes("- Expected: Order saved"));
    assert.ok(bundle.html.includes("【Problem Description】"));
    assert.ok(bundle.html.includes("Save button fails"));
    assert.ok(bundle.html.includes("Order saved"));
  } finally {
    await setUserLanguagePreference("auto");
  }
});
