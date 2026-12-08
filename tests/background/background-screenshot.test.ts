import assert from "node:assert/strict";
import test from "node:test";
import {
  createTestRuntime,
  makeSession,
} from "../helpers/background-runtime-harness.ts";
import { installChromeMock } from "../helpers/chrome-mock.ts";

installChromeMock();

test("triggerScreenshotInTab: 录制进行中拒绝触发", async () => {
  const { runtime, db, contentScripts } = createTestRuntime();
  const session = makeSession({ id: "sess-rec", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  await runtime.triggerScreenshotInTab(42, 1);

  // 录制中直接 return：不执行 activate（bootstrap 的 restore 属正常恢复流程）
  assert.ok(!contentScripts.calls.some((call) => call.startsWith("activate:")));
});

test("triggerScreenshotInTab: 非 http(s) 页面拒绝触发", async () => {
  const { runtime } = createTestRuntime();
  const { handlers } = installChromeMock();
  handlers.tabsGet = async () => ({
    id: 42,
    windowId: 1,
    url: "chrome://extensions/",
    title: "Extensions",
  });

  await runtime.triggerScreenshotInTab(42, 1);
  // 不抛错即为通过（静默跳过）
});

test("triggerScreenshotInTab: 成功链路注入脚本并唤起 overlay", async () => {
  const { runtime, contentScripts } = createTestRuntime();
  let captured: unknown;
  const { handlers } = installChromeMock();
  handlers.tabsSendMessage = async (tabId: number, msg: unknown) => {
    captured = { tabId, msg };
    return {};
  };

  await runtime.triggerScreenshotInTab(42, 1);

  assert.ok(contentScripts.calls.some((call) => call.startsWith("activate:")));
  assert.ok(captured);
  assert.equal((captured as { tabId: number }).tabId, 42);
  assert.equal(
    (captured as { msg: { type: string } }).msg.type,
    "TRIGGER_SCREENSHOT_OVERLAY"
  );
});

test("路由: screenshot/trigger 无 tabId 时用 sender.tab.id", async () => {
  const { runtime, contentScripts } = createTestRuntime();
  const { handlers } = installChromeMock();
  let captured: unknown;
  handlers.tabsSendMessage = async (tabId: number, msg: unknown) => {
    captured = { tabId, msg };
    return {};
  };

  const result = await runtime.handleMessage(
    {
      protocolVersion: 3,
      messageId: "m1",
      type: "screenshot/trigger",
      sentAt: Date.now(),
      payload: {},
    },
    { tab: { id: 77 }, frameId: 0 } as chrome.runtime.MessageSender
  );

  assert.equal((result as { ok: boolean }).ok, true);
  assert.equal((captured as { tabId: number }).tabId, 77);
  assert.ok(
    contentScripts.calls.some((call) => call.startsWith("activate:77"))
  );
});

test("路由: screenshot/download 触发下载并解析绝对路径", async () => {
  const { runtime } = createTestRuntime();
  const { handlers } = installChromeMock();
  handlers.downloadsDownload = async () => 9;
  handlers.downloadsSearch = (_query, callback) =>
    callback([{ id: 9, filename: "/tmp/shot.png", state: "complete" }]);

  const result = (await runtime.handleMessage(
    {
      protocolVersion: 3,
      messageId: "m2",
      type: "screenshot/download",
      sentAt: Date.now(),
      payload: { dataUrl: "data:image/png;base64,AAA", filename: "shot.png" },
    },
    { frameId: 0 } as chrome.runtime.MessageSender
  )) as { ok: boolean; downloadId: number; absolutePath: string };

  assert.equal(result.ok, true);
  assert.equal(result.downloadId, 9);
  assert.equal(result.absolutePath, "/tmp/shot.png");
});

test("路由: screenshot/download 未传 dataUrl 且未找到页面下载时返回 needsFallback", async () => {
  const { runtime } = createTestRuntime();
  const { handlers } = installChromeMock();
  handlers.downloadsSearch = (_query, callback) => callback([]);
  let downloadCalls = 0;
  handlers.downloadsDownload = async () => {
    downloadCalls += 1;
    return 10;
  };

  const result = (await runtime.handleMessage(
    {
      protocolVersion: 3,
      messageId: "m2-nofb",
      type: "screenshot/download",
      sentAt: Date.now(),
      payload: { filename: "missing-shot.zip" },
    },
    { frameId: 0 } as chrome.runtime.MessageSender
  )) as { ok: boolean; needsFallback?: boolean };

  assert.equal(result.ok, false);
  assert.equal(result.needsFallback, true);
  assert.equal(downloadCalls, 0);
});

test("路由: screenshot/framework-probe 无 tabId 时返回空结果", async () => {
  const { runtime } = createTestRuntime();
  const result = (await runtime.handleMessage(
    {
      protocolVersion: 3,
      messageId: "m3",
      type: "screenshot/framework-probe",
      sentAt: Date.now(),
      payload: { probeIds: ["p1"] },
    },
    { frameId: 0 } as chrome.runtime.MessageSender
  )) as { ok: boolean; results: Record<string, unknown> };

  assert.equal(result.ok, true);
  assert.deepEqual(result.results, {});
});

test("路由: screenshot/style-source 无 tabId 时返回空 sources", async () => {
  const { runtime } = createTestRuntime();
  const result = (await runtime.handleMessage(
    {
      protocolVersion: 3,
      messageId: "m4",
      type: "screenshot/style-source",
      sentAt: Date.now(),
      payload: { selectors: [".btn"] },
    },
    { frameId: 0 } as chrome.runtime.MessageSender
  )) as { ok: boolean; sources: unknown[] };

  assert.equal(result.ok, true);
  assert.deepEqual(result.sources, []);
});

test("快捷键: startRecordingViaShortcut 截图打开时拒绝", async () => {
  const { runtime, db } = createTestRuntime();
  const { handlers } = installChromeMock();
  // 上报截图 overlay 打开
  await runtime.handleMessage(
    {
      protocolVersion: 3,
      messageId: "m5",
      type: "content/screenshot-overlay-state",
      sentAt: Date.now(),
      payload: { open: true },
    },
    { tab: { id: 42 }, frameId: 0 } as chrome.runtime.MessageSender
  );

  await runtime.startRecordingViaShortcut();
  assert.equal(db.activeSessionId, undefined);
  void handlers;
});

test("快捷键: startRecordingViaShortcut 正常启动录制", async () => {
  const { runtime, db } = createTestRuntime();
  const { handlers } = installChromeMock();
  handlers.storageLocalGet = async () => ({});
  handlers.tabsQuery = async () => [
    { id: 42, windowId: 1, url: "https://example.com/", title: "Example" },
  ];

  await runtime.startRecordingViaShortcut();
  assert.ok(db.activeSessionId);
  const session = db.sessions.get(db.activeSessionId)!;
  assert.equal(session.status, "RECORDING");
});

test("快捷键: startScreenshotViaShortcut 触发截图", async () => {
  const { runtime, contentScripts } = createTestRuntime();
  const { handlers } = installChromeMock();
  let captured: unknown;
  handlers.tabsSendMessage = async (tabId: number, msg: unknown) => {
    captured = { tabId, msg };
    return {};
  };
  handlers.tabsQuery = async () => [
    { id: 42, windowId: 1, url: "https://example.com/", title: "Example" },
  ];

  await runtime.startScreenshotViaShortcut();
  assert.equal((captured as { tabId: number }).tabId, 42);
  assert.ok(contentScripts.calls.some((call) => call.startsWith("activate:")));
});

test("路由: screenshot/download 优先通过 chrome.downloads.onCreated 事件即时命中并清理监听器", async () => {
  const { runtime } = createTestRuntime();
  const { chrome, handlers } = installChromeMock();

  const createdListeners = new Set<(item: any) => void>();
  const changedListeners = new Set<(delta: any) => void>();
  (chrome.downloads as any).onCreated = {
    addListener: (fn: (item: any) => void) => createdListeners.add(fn),
    removeListener: (fn: (item: any) => void) => createdListeners.delete(fn),
  };
  (chrome.downloads as any).onChanged = {
    addListener: (fn: (delta: any) => void) => changedListeners.add(fn),
    removeListener: (fn: (delta: any) => void) => changedListeners.delete(fn),
  };

  let searchCalls = 0;
  handlers.downloadsSearch = (query: any, callback) => {
    searchCalls += 1;
    if (query?.id === 88) {
      callback([
        { id: 88, filename: "/tmp/event-shot.zip", state: "complete" },
      ]);
      return;
    }
    callback([]);
  };

  const t0 = performance.now();
  const promise = runtime.handleMessage(
    {
      protocolVersion: 3,
      messageId: "m-evt-1",
      type: "screenshot/download",
      sentAt: Date.now(),
      payload: { filename: "event-shot.zip" },
    },
    { frameId: 0 } as chrome.runtime.MessageSender
  ) as Promise<{ ok: boolean; downloadId?: number; absolutePath?: string }>;

  // 稍后触发 onCreated 事件，应零等待即时命中（不依赖 100ms 轮询）
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(createdListeners.size, 1);
  for (const fn of createdListeners) {
    fn({
      id: 88,
      filename: "/tmp/event-shot.zip",
      state: "in_progress",
      startTime: new Date().toISOString(),
    });
  }

  const result = await promise;
  const elapsedMs = performance.now() - t0;
  assert.equal(result.ok, true);
  assert.equal(result.downloadId, 88);
  assert.equal(result.absolutePath, "/tmp/event-shot.zip");
  assert.equal(createdListeners.size, 0, "结算后必须移除 onCreated 监听器");
  assert.equal(changedListeners.size, 0, "结算后必须移除 onChanged 监听器");
  assert.ok(elapsedMs < 300, `事件驱动命中应远快于轮询，实际 ${elapsedMs}ms`);
  assert.ok(searchCalls <= 4);
});
