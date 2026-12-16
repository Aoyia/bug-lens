import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";

import type { TemporaryArchive } from "../../src/export/archive-destination.ts";
import {
  computePackingPercent,
  exportPack,
  releaseExport,
  shouldEmitPackingProgress,
} from "../../src/entrypoints/offscreen/pack-exporter.ts";
import { db } from "../../src/storage/db.ts";
import {
  isEnvelope,
  message,
  type ExportProgressPayload,
  type RuntimeMessage,
} from "../../src/shared/protocol.ts";
import { createTestRuntime } from "../helpers/background-runtime-harness.ts";
import { installChromeMock } from "../helpers/chrome-mock.ts";
import { makeSession } from "../helpers/background-test-utils.ts";

const sentMessages: unknown[] = [];
const chromeMock = installChromeMock({
  sendMessage: async (outgoing) => {
    sentMessages.push(outgoing);
    throw new Error("SIMULATED_PROGRESS_RECEIVER_GONE");
  },
});

function createMemoryArchive(filename: string): TemporaryArchive {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let closed = false;
  return {
    storage: "memory",
    sink: {
      async write(chunk) {
        chunks.push(chunk);
      },
      async close() {
        closed = true;
      },
      async abort() {
        chunks.length = 0;
        closed = true;
      },
    },
    async getFile() {
      if (!closed) throw new Error("ARCHIVE_SINK_NOT_CLOSED");
      return new File(chunks, filename, { type: "application/zip" });
    },
    async cleanup() {
      chunks.length = 0;
    },
  };
}

test("computePackingPercent maps byte progress to 58%-88% and clamps", () => {
  const base = {
    entriesWritten: 0,
    estimatedTotalBytes: 100,
    totalEntries: 10,
    prevPercent: 0,
  };

  assert.equal(computePackingPercent({ ...base, bytesWritten: 0 }), 58);
  assert.equal(computePackingPercent({ ...base, bytesWritten: 50 }), 73);
  assert.equal(computePackingPercent({ ...base, bytesWritten: 100 }), 88);
  assert.equal(computePackingPercent({ ...base, bytesWritten: 500 }), 88);
});

test("computePackingPercent falls back to entries and never regresses", () => {
  assert.equal(
    computePackingPercent({
      bytesWritten: 0,
      entriesWritten: 5,
      estimatedTotalBytes: 0,
      totalEntries: 10,
      prevPercent: 58,
    }),
    73
  );
  assert.equal(
    computePackingPercent({
      bytesWritten: 0,
      entriesWritten: 0,
      estimatedTotalBytes: 0,
      totalEntries: 0,
      prevPercent: 70,
    }),
    70
  );
  assert.equal(
    computePackingPercent({
      bytesWritten: 1,
      entriesWritten: 1,
      estimatedTotalBytes: 100,
      totalEntries: 10,
      prevPercent: 82,
    }),
    82
  );
});

test("packing progress throttles intermediate updates and always releases 88%", () => {
  const base = {
    lastEmittedPercent: 58,
    lastEmitAtMs: 1_000,
    throttleMs: 120,
  };
  assert.equal(
    shouldEmitPackingProgress({
      ...base,
      nextPercent: 70,
      nowMs: 1_119,
    }),
    false
  );
  assert.equal(
    shouldEmitPackingProgress({
      ...base,
      nextPercent: 70,
      nowMs: 1_120,
    }),
    true
  );
  assert.equal(
    shouldEmitPackingProgress({
      ...base,
      nextPercent: 88,
      nowMs: 1_001,
    }),
    true
  );
  assert.equal(
    shouldEmitPackingProgress({
      ...base,
      nextPercent: 58,
      nowMs: 1_200,
    }),
    false
  );
});

test("progress protocol emits the correct targets and payloads", () => {
  const payload: ExportProgressPayload = {
    sessionId: "session-progress",
    phase: "packing",
    percent: 73,
    exportMode: "ticket",
  };
  const offscreen = message(
    "offscreen/export-progress",
    { ...payload, originTabId: 42 },
    payload.sessionId,
    "background"
  );
  const content = message(
    "content/export-progress",
    payload,
    payload.sessionId,
    "content"
  );

  assert.equal(offscreen.target, "background");
  assert.deepEqual(offscreen.payload, { ...payload, originTabId: 42 });
  assert.equal(content.target, "content");
  assert.deepEqual(content.payload, payload);
});

test("message router only forwards verified offscreen progress", async () => {
  const { runtime } = createTestRuntime();
  const forwarded: Array<{ tabId: number; message: unknown }> = [];
  const originalTabsSendMessage = chromeMock.handlers.tabsSendMessage;
  chromeMock.handlers.tabsSendMessage = async (tabId, outgoing) => {
    forwarded.push({ tabId, message: outgoing });
    return { ok: true };
  };

  try {
    const progressMessage = message("offscreen/export-progress", {
      sessionId: "session-router",
      phase: "packing",
      percent: 73,
      originTabId: 77,
    });
    const ignored = await runtime.handleMessage(progressMessage, {
      url: "https://example.com/untrusted",
      frameId: 0,
    } as chrome.runtime.MessageSender);
    assert.deepEqual(ignored, { ok: true });
    assert.equal(forwarded.length, 0);

    const accepted = await runtime.handleMessage(progressMessage, {
      url: chrome.runtime.getURL("offscreen.html"),
      frameId: 0,
    } as chrome.runtime.MessageSender);
    assert.deepEqual(accepted, { ok: true });
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].tabId, 77);
    assert.ok(isEnvelope(forwarded[0].message));
    assert.equal(forwarded[0].message.type, "content/export-progress");
    assert.equal(forwarded[0].message.target, "content");
    assert.deepEqual(forwarded[0].message.payload, {
      sessionId: "session-router",
      phase: "packing",
      percent: 73,
    });
  } finally {
    chromeMock.handlers.tabsSendMessage = originalTabsSendMessage;
  }
});

test("exportPack emits real packing progress and swallows receiver failures", async () => {
  const sessionId = `session-progress-${crypto.randomUUID()}`;
  const session = makeSession({
    id: sessionId,
    status: "PREVIEW_READY",
    timeline: {
      createdAtEpochMs: 1,
      startedAtEpochMs: 2,
      stoppedAtEpochMs: 3,
      durationMs: 1,
    },
  });
  await db.saveSession(session);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/report-template.html")) {
      return new Response(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Progress</title></head><body><div id="app"></div><script id="__BUG_LENS_DATA__" type="application/json"></script></body></html>',
        { status: 200 }
      );
    }
    if (url.endsWith("/report-template.js")) {
      return new Response("window.__BUG_LENS_PROGRESS_REPORT__ = true;", {
        status: 200,
      });
    }
    if (url.endsWith("/icons/icon_idle_32.png")) {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }
    if (url.endsWith("/_locales/zh_CN/messages.json")) {
      return new Response(JSON.stringify({ appTitle: { message: "测试" } }), {
        status: 200,
      });
    }
    if (url.endsWith("/report-static.css")) {
      return new Response("body { margin: 0; }", { status: 200 });
    }
    return new Response("", { status: 404 });
  };

  const progressEvents: ExportProgressPayload[] = [];
  sentMessages.length = 0;

  try {
    const result = await exportPack(
      {
        sessionId,
        exportMode: "ai",
        originTabId: 321,
      },
      undefined,
      {
        createArchive: async (filename) => createMemoryArchive(filename),
        autoReleaseMs: 60_000,
        onProgressEmit: (progress) => {
          progressEvents.push(progress);
          throw new Error("SIMULATED_OBSERVER_FAILURE");
        },
      }
    );

    assert.ok(progressEvents.length >= 2);
    assert.deepEqual(progressEvents[0], {
      sessionId,
      phase: "packing",
      percent: 58,
      exportMode: "ai",
    });
    assert.equal(progressEvents.at(-1)?.percent, 88);
    for (let index = 1; index < progressEvents.length; index += 1) {
      assert.ok(
        progressEvents[index].percent >= progressEvents[index - 1].percent,
        "导出进度必须单调不回退"
      );
      assert.ok(
        progressEvents[index].percent >= 58 &&
          progressEvents[index].percent <= 88
      );
    }

    const runtimeProgress = sentMessages
      .filter(isEnvelope)
      .filter(
        (
          entry
        ): entry is Extract<
          RuntimeMessage,
          { type: "offscreen/export-progress" }
        > => entry.type === "offscreen/export-progress"
      );
    assert.equal(runtimeProgress.length, progressEvents.length);
    for (const entry of runtimeProgress) {
      assert.equal(entry.target, "background");
      assert.equal(entry.payload.originTabId, 321);
      assert.equal(entry.payload.sessionId, sessionId);
    }

    await releaseExport(result.exportId);
  } finally {
    globalThis.fetch = originalFetch;
    await db.deleteSession(sessionId).catch(() => undefined);
  }
});
