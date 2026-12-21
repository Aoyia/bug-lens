import assert from "node:assert/strict";
import test from "node:test";
import { createStopExportHandler } from "../../src/entrypoints/content/collector/stop-export-handler.ts";
import type { RecordingWidget } from "../../src/entrypoints/content/collector/recording-widget.ts";
import { installChromeMock } from "../helpers/chrome-mock.ts";

type ClipboardCall =
  | { kind: "writeText"; text: string }
  | { kind: "write"; types: string[]; html?: string; text?: string };

class FakeClipboardItem {
  readonly items: Record<string, Blob>;
  constructor(items: Record<string, Blob>) {
    this.items = items;
  }
}

function createFakeWidget(): RecordingWidget {
  return {
    setSavingState: () => undefined,
    showToast: () => undefined,
    completeSavingVisual: async () => undefined,
    closeSmoothly: async () => undefined,
    unmount: () => undefined,
  } as unknown as RecordingWidget;
}

async function runWithClipboardSpy(
  responseSession: Record<string, unknown>,
  exportMode: "ai" | "ticket"
): Promise<ClipboardCall[]> {
  const calls: ClipboardCall[] = [];
  const { handlers } = installChromeMock();
  handlers.storageLocalGet = async () => ({
    "app-settings": {
      workflow: {
        stopAction: "silentExport",
        autoCopyPrompt: true,
      },
    },
  });
  handlers.sendMessage = async (msg: unknown) => {
    const typed = msg as { type?: string };
    if (typed?.type === "session/stop") {
      return {
        ok: true,
        session: {
          id: "sess-1",
          silentExportResult: { ok: true, filename: "test.zip" },
          ...responseSession,
        },
      };
    }
    return { ok: true };
  };

  const prevNavigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator"
  );
  const prevClipboardItem = (globalThis as Record<string, unknown>)
    .ClipboardItem;
  const prevDocument = (globalThis as Record<string, unknown>).document;

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text: string) => {
          calls.push({ kind: "writeText", text });
        },
        write: async (items: FakeClipboardItem[]) => {
          const item = items[0];
          const types = Object.keys(item.items);
          const html = item.items["text/html"]
            ? await item.items["text/html"].text()
            : undefined;
          const text = item.items["text/plain"]
            ? await item.items["text/plain"].text()
            : undefined;
          calls.push({ kind: "write", types, html, text });
        },
      },
    },
  });
  (globalThis as Record<string, unknown>).ClipboardItem = FakeClipboardItem;
  // copyTextToClipboard/copyRichTextToClipboard 的默认参数引用全局 document
  (globalThis as Record<string, unknown>).document = {};

  try {
    const handler = createStopExportHandler({
      getWidget: () => createFakeWidget(),
      getMonitor: () => undefined,
      getSessionId: () => "sess-1",
      clearSession: () => undefined,
    });
    await handler({ exportMode });
  } finally {
    if (prevNavigatorDescriptor) {
      Object.defineProperty(globalThis, "navigator", prevNavigatorDescriptor);
    }
    if (prevClipboardItem === undefined) {
      delete (globalThis as Record<string, unknown>).ClipboardItem;
    } else {
      (globalThis as Record<string, unknown>).ClipboardItem = prevClipboardItem;
    }
    if (prevDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  }

  return calls;
}

test("stop-export-handler: ai 模式仅写入纯文本，即使响应意外携带 silentTicketHtml 也不写入 text/html", async () => {
  const aiPrompt = "请按 bug-lens-triage Skill 分析证据包\n\n选择/补充：A";
  const calls = await runWithClipboardSpy(
    {
      silentExportMode: "ai",
      silentPrompt: aiPrompt,
      silentTicketHtml: "<h3>【问题说明】</h3><p>不应被写入</p>",
    },
    "ai"
  );

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { kind: "writeText", text: aiPrompt });
});

test("stop-export-handler: ticket 模式同时写入 text/html 与 text/plain 富文本", async () => {
  const ticketText = "## 【问题说明】\n- 实际表现：[请在此补充]";
  const ticketHtml = "<h3>【问题说明】</h3><p>工单内容</p>";
  const calls = await runWithClipboardSpy(
    {
      silentExportMode: "ticket",
      silentPrompt: ticketText,
      silentTicketHtml: ticketHtml,
    },
    "ticket"
  );

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    kind: "write",
    types: ["text/html", "text/plain"],
    html: ticketHtml,
    text: ticketText,
  });
});
