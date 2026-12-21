import assert from "node:assert/strict";
import test from "node:test";
import { performSilentExport } from "../../src/entrypoints/background/lifecycle/silent-export.ts";
import { createBackgroundContext } from "../../src/entrypoints/background/context.ts";
import type { BackgroundDeps } from "../../src/entrypoints/background/runtime.ts";
import {
  FakeCdpCollector,
  FakeContentScripts,
  FakeInteractionCapture,
  FakeIssueSceneCapture,
  FakeNavigationCapture,
  FakeRecordingCoordinator,
  FakeStreamHealthMonitor,
  makeSession,
} from "../helpers/background-runtime-harness.ts";
import { MemoryDb } from "../helpers/background-test-utils.ts";
import { installChromeMock } from "../helpers/chrome-mock.ts";

function setupSilentExportTest(modePackResult: {
  prompt: string;
  ticketTemplate: string;
  ticketHtml: string;
}) {
  const db = new MemoryDb();
  const session = makeSession({
    id: "sess-export-mode",
    status: "PREVIEW_READY",
  });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const { handlers } = installChromeMock();
  handlers.getContexts = async () => [{ contextType: "OFFSCREEN_DOCUMENT" }];
  handlers.sendMessage = async (msg: unknown) => {
    const typed = msg as { type?: string };
    if (typed?.type === "offscreen/export-pack") {
      return {
        ok: true,
        exportId: "exp-1",
        blobUrl: "blob:test-zip",
        filename: "web-bug-report-test.zip",
        prompt: modePackResult.prompt,
        ticketTemplate: modePackResult.ticketTemplate,
        ticketHtml: modePackResult.ticketHtml,
      };
    }
    return { ok: true };
  };
  handlers.downloadsDownload = async () => 101;
  handlers.downloadsSearch = (_query, callback) => {
    callback([
      {
        id: 101,
        state: "complete",
        filename: "/Users/test/Downloads/web-bug-report-test.zip",
      },
    ]);
  };

  const ctx = createBackgroundContext({
    db: db as unknown as BackgroundDeps["db"],
    extensionVersion: "0.7.51",
    browserEpochPromise: Promise.resolve("epoch-test"),
    streamHealthMonitor:
      new FakeStreamHealthMonitor() as unknown as BackgroundDeps["streamHealthMonitor"],
    recordingCoordinator:
      new FakeRecordingCoordinator() as unknown as BackgroundDeps["recordingCoordinator"],
    contentScripts:
      new FakeContentScripts() as unknown as BackgroundDeps["contentScripts"],
    cdpCollector:
      new FakeCdpCollector() as unknown as BackgroundDeps["cdpCollector"],
    interactionCapture:
      new FakeInteractionCapture() as unknown as BackgroundDeps["interactionCapture"],
    issueSceneCapture:
      new FakeIssueSceneCapture() as unknown as BackgroundDeps["issueSceneCapture"],
    navigationCapture:
      new FakeNavigationCapture() as unknown as BackgroundDeps["navigationCapture"],
  });

  return { ctx, session };
}

const SAMPLE_PACK = {
  prompt:
    "请按 bug-lens-triage Skill 分析以下 Bug Lens 证据包\n\n文件路径：\nweb-bug-report-test.zip\n\n选择/补充：A",
  ticketTemplate: "## 【问题说明】\n- 实际表现：[请在此补充]",
  ticketHtml: "<h3>【问题说明】</h3><p>工单富文本</p>",
};

test("performSilentExport: ai 模式下不返回 silentTicketHtml，silentPrompt 为 A/B/C 提示词", async () => {
  const { ctx, session } = setupSilentExportTest(SAMPLE_PACK);
  const result = await performSilentExport(
    ctx,
    { collectSessionTabIds: () => [42] },
    session,
    performance.now(),
    [],
    undefined,
    "ai"
  );

  assert.equal(result.silentExportResult?.ok, true);
  assert.equal(result.silentExportMode, "ai");
  assert.equal(result.silentTicketHtml, undefined);
  assert.ok(result.silentPrompt?.includes("bug-lens-triage Skill"));
  assert.ok(
    result.silentPrompt?.includes(
      "/Users/test/Downloads/web-bug-report-test.zip"
    )
  );
  assert.equal(result.silentPrompt?.includes("【问题说明】"), false);
});

test("performSilentExport: ticket 模式下返回 silentTicketHtml 且 silentPrompt 为工单模板", async () => {
  const { ctx, session } = setupSilentExportTest(SAMPLE_PACK);
  const result = await performSilentExport(
    ctx,
    { collectSessionTabIds: () => [42] },
    session,
    performance.now(),
    [],
    undefined,
    "ticket"
  );

  assert.equal(result.silentExportResult?.ok, true);
  assert.equal(result.silentExportMode, "ticket");
  assert.equal(result.silentTicketHtml, SAMPLE_PACK.ticketHtml);
  assert.equal(result.silentPrompt, SAMPLE_PACK.ticketTemplate);
});
