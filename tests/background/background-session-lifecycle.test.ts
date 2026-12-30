import assert from "node:assert/strict";
import test from "node:test";
import {
  RECORDING_KEEPALIVE_PORT_NAME,
  registerBackgroundEvents,
} from "../../src/entrypoints/background/events.ts";
import {
  createTestRuntime,
  makeSession,
} from "../helpers/background-runtime-harness.ts";
import { installChromeMock } from "../helpers/chrome-mock.ts";

installChromeMock();

test("startSession: 同 commandId 二次启动返回同一会话（幂等）", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession();
  db.sessions.set(session.id, session);
  db.commands.set("command:cmd-dup", {
    key: "command:cmd-dup",
    commandId: "cmd-dup",
    kind: "start",
    sessionId: session.id,
    createdAtEpochMs: Date.now(),
  });
  db.activeSessionId = session.id;

  const result = await runtime.startSession({
    tabId: 42,
    options: session.options,
    commandId: "cmd-dup",
  });
  assert.equal(result.id, session.id);
});

test("startSession: commandId 已被 stop 指令占用时抛指令冲突", async () => {
  const { runtime, db } = createTestRuntime();
  db.commands.set("command:cmd-x", {
    key: "command:cmd-x",
    commandId: "cmd-x",
    kind: "stop",
    sessionId: "sess-x",
    createdAtEpochMs: Date.now(),
  });

  await assert.rejects(
    runtime.startSession({
      tabId: 42,
      options: makeSession().options,
      commandId: "cmd-x",
    }),
    /COMMAND_KIND_CONFLICT/
  );
});

test("startSession: 已有活动会话时抛 SESSION_ALREADY_ACTIVE", async () => {
  const { runtime, db } = createTestRuntime();
  const active = makeSession({ id: "sess-active", status: "RECORDING" });
  db.sessions.set(active.id, active);
  db.activeSessionId = active.id;

  await assert.rejects(
    runtime.startSession({
      tabId: 42,
      options: active.options,
      commandId: "cmd-new",
    }),
    /SESSION_ALREADY_ACTIVE/
  );
});

test("startSession: 启动失败时回滚资源并落 failed 事件", async () => {
  const { runtime, db, cdpCollector, contentScripts, streamHealthMonitor } =
    createTestRuntime();
  // 让 media 启动失败：chrome.runtime.sendMessage 返回 ok:false
  // 通过让 tabCapture 不返回 streamId 触发 MEDIA_STREAM_ID_FAILED（降级而非失败），
  // 因此改用 cdpCollector.attach 抛错触发整体失败。
  cdpCollector.attachIssue = {
    code: "DEBUGGER_ATTACH_FAILED",
    message: "attach failed",
    source: "debugger",
    recoverable: true,
    occurredAt: Date.now(),
  };
  // attach 返回 issue 不是 throw，所以让 media 也失败：拦截 sendMessage
  // 简化：直接让 contentScripts.activate 抛错模拟中途失败
  contentScripts.activate = async () => {
    throw new Error("inject failed");
  };

  const result = await runtime.startSession({
    tabId: 42,
    options: makeSession().options,
    commandId: "cmd-fail",
  });

  assert.equal(result.status, "FAILED");
  assert.ok(
    result.quality.issues.some((entry) => entry.code === "SESSION_START_FAILED")
  );
  assert.equal(db.activeSessionId, undefined);
  assert.ok(contentScripts.calls.some((call) => call.startsWith("remove:")));
  assert.ok(
    streamHealthMonitor.calls.some((call) => call.startsWith("reset:"))
  );
});

test("startSession: 成功启动后进入 RECORDING 且初始化健康监测", async () => {
  const { runtime, db, streamHealthMonitor, navigationCapture } =
    createTestRuntime();

  const result = await runtime.startSession({
    tabId: 42,
    options: makeSession().options,
    commandId: "cmd-ok",
  });

  assert.equal(result.status, "RECORDING");
  assert.equal(db.activeSessionId, result.id);
  assert.ok(
    streamHealthMonitor.calls.some((call) => call.startsWith("initialize:"))
  );
  assert.ok(navigationCapture.calls.includes("attach"));
});

test("stopSession: 无活动会话时返回 undefined", async () => {
  const { runtime } = createTestRuntime();
  const result = await runtime.stopSession();
  assert.equal(result, undefined);
});

test("stopSession: 正常停止后进入 PREVIEW_READY 并清活动标记", async () => {
  const { runtime, db, recordingCoordinator } = createTestRuntime();
  const session = makeSession({ id: "sess-stop", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = await runtime.stopSession("cmd-stop-1");
  assert.ok(result);
  assert.equal(result.status, "PREVIEW_READY");
  assert.equal(db.activeSessionId, undefined);
  assert.ok(recordingCoordinator.calls.includes("beginStopping:sess-stop"));
  assert.ok(recordingCoordinator.calls.includes("finishStopping:sess-stop"));
});

test("stopSession: discard 模式下删除会话并清活动标记，且跳过重度收尾", async () => {
  const { runtime, db, cdpCollector } = createTestRuntime();
  const session = makeSession({ id: "sess-discard", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  let finalizedNetwork = false;
  cdpCollector.finalizeNetworkBodies = async () => {
    finalizedNetwork = true;
    return undefined as any;
  };

  const result = await runtime.stopSession("cmd-discard", false, true);
  assert.equal(result, undefined);
  assert.equal(finalizedNetwork, false);
  assert.ok(db.deleted.includes("sess-discard"));
  assert.equal(db.activeSessionId, undefined);
  assert.equal(db.sessions.has("sess-discard"), false);
});

test("stopSession: PREVIEW_READY 状态下触发 discard 仍能删除会话并清活动标记", async () => {
  const { runtime, db, contentScripts } = createTestRuntime();
  const session = makeSession({
    id: "sess-preview-discard",
    status: "PREVIEW_READY",
  });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = await runtime.stopSession("cmd-preview-discard", false, true);
  assert.equal(result, undefined);
  assert.ok(db.deleted.includes("sess-preview-discard"));
  assert.equal(db.activeSessionId, undefined);
  assert.equal(db.sessions.has("sess-preview-discard"), false);
  assert.ok(contentScripts.calls.some((call) => call.startsWith("remove:")));
});

test("stopSession: silentExport 成功时清 active 且返回结果", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-silent", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  // 拦截 offscreen/export-pack 响应，返回成功打包结果
  const { handlers } = installChromeMock();
  handlers.sendMessage = async (message: unknown) => {
    const type = (message as { type?: string })?.type;
    if (type === "offscreen/export-pack") {
      return {
        ok: true,
        blobUrl: "blob:export",
        filename: "evidence.zip",
        prompt: "导出完成",
      };
    }
    return { ok: true };
  };

  const result = await runtime.stopSession("cmd-silent", false, false, true);
  assert.ok(result);
  assert.equal(result.silentExportResult?.ok, true);
  // silentExport 成功时也应清 active（见 performStopSession 逻辑）
  assert.equal(db.activeSessionId, undefined);
  // 应同步落盘 ExportArtifact 供预览页直接回显已导出状态
  const artifact = db.exportArtifacts.get("sess-silent");
  assert.ok(artifact);
  assert.equal(artifact.state, "complete");
  assert.equal(artifact.filename, "/tmp/evidence.zip");
});

test("stopSession: silentExport 首次失败后再次重试可顺利导出并清理 active", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-retry", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const { handlers } = installChromeMock();
  let packAttempts = 0;
  handlers.sendMessage = async (message: unknown) => {
    const type = (message as { type?: string })?.type;
    if (type === "offscreen/export-pack") {
      packAttempts++;
      if (packAttempts === 1) {
        return { ok: false, error: "Disk full" };
      }
      return {
        ok: true,
        blobUrl: "blob:retry",
        filename: "retry.zip",
        prompt: "导出重试成功",
      };
    }
    return { ok: true };
  };

  // 首次导出：打包失败，会话进入 PREVIEW_READY 但仍保留 active 供悬浮条重试
  const firstResult = await runtime.stopSession(
    "cmd-fail-1",
    false,
    false,
    true
  );
  assert.ok(firstResult);
  assert.equal(firstResult.silentExportResult?.ok, false);
  assert.equal(db.activeSessionId, "sess-retry");
  assert.equal(db.sessions.get("sess-retry")?.status, "PREVIEW_READY");

  // 二次导出（重试）：应当穿透 PREVIEW_READY 并顺利完成封包下载
  const retryResult = await runtime.stopSession(
    "cmd-retry-2",
    false,
    false,
    true
  );
  assert.ok(retryResult);
  assert.equal(retryResult.silentExportResult?.ok, true);
  assert.equal(db.activeSessionId, undefined);
});

test("continueInterruptedSession: 无可恢复问题时拒绝续录", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({
    id: "sess-plain",
    status: "PREVIEW_READY",
    quality: { ...makeSession().quality, issues: [] },
  });
  db.sessions.set(session.id, session);

  await assert.rejects(
    runtime.continueInterruptedSession("sess-plain", "cmd-resume"),
    // 错误文案走 i18n：测试环境 t() 返回 key 本身，不再硬编码中文
    /sessionNotContinuable/
  );
});

test("continueInterruptedSession: 带 SESSION_ 问题时允许续录", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({
    id: "sess-interrupted",
    status: "PREVIEW_READY",
    quality: {
      ...makeSession().quality,
      issues: [
        {
          code: "SESSION_INTERRUPTED_BY_BROWSER_RESTART",
          message: "interrupted",
          source: "storage" as const,
          recoverable: true,
          occurredAt: Date.now(),
        },
      ],
    },
  });
  db.sessions.set(session.id, session);

  const result = await runtime.continueInterruptedSession(
    "sess-interrupted",
    "cmd-resume"
  );
  assert.ok(result);
  assert.equal(result.resumedFromSessionId, "sess-interrupted");
});

test("continueInterruptedSession: currentWindow 查询为空时回退 lastFocusedWindow", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({
    id: "sess-interrupted-fallback",
    status: "PREVIEW_READY",
    quality: {
      ...makeSession().quality,
      issues: [
        {
          code: "SESSION_INTERRUPTED_BY_BROWSER_RESTART",
          message: "interrupted",
          source: "storage" as const,
          recoverable: true,
          occurredAt: Date.now(),
        },
      ],
    },
  });
  db.sessions.set(session.id, session);

  const chromeObj = (globalThis as { chrome: any }).chrome;
  const originalTabsQuery = chromeObj.tabs.query;
  const queries: Array<Record<string, unknown>> = [];
  chromeObj.tabs.query = async (queryInfo: Record<string, unknown>) => {
    queries.push(queryInfo);
    if (queryInfo?.lastFocusedWindow) {
      return [{ id: 88, windowId: 2, url: "https://example.test/checkout" }];
    }
    return [];
  };
  try {
    const result = await runtime.continueInterruptedSession(
      "sess-interrupted-fallback",
      "cmd-resume-fallback"
    );
    assert.ok(result);
    assert.equal(result.resumedFromSessionId, "sess-interrupted-fallback");
    assert.equal(result.target.tabId, 88);
    assert.ok(queries.some((q) => q.currentWindow === true));
    assert.ok(queries.some((q) => q.lastFocusedWindow === true));
  } finally {
    chromeObj.tabs.query = originalTabsQuery;
  }
});

test("openPendingPreview: 已有同 sessionId 预览标签时不重复开页", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({
    id: "sess-preview",
    status: "PREVIEW_READY",
    previewPending: true,
  });
  db.sessions.set(session.id, session);
  // 模拟已存在预览标签
  const originalTabsQuery = (globalThis as { chrome: any }).chrome.tabs.query;
  (globalThis as { chrome: any }).chrome.tabs.query = async () => [
    { url: "chrome-extension://test/preview.html?sessionId=sess-preview" },
  ];
  try {
    const result = await runtime.openPendingPreview(session);
    assert.ok(result);
    assert.equal(result.previewPending, false);
  } finally {
    (globalThis as { chrome: any }).chrome.tabs.query = originalTabsQuery;
  }
});

test("reconcileSessionQuality: 重算质量快照写入会话", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({
    id: "sess-quality",
    status: "RECORDING",
  });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;
  db.interactions = [
    {
      id: "i1",
      sessionId: "sess-quality",
      status: "confirmed",
      kind: "click",
      target: { selector: ".btn", label: "Button" },
      screenshot: { status: "captured", source: "primary" },
    },
    {
      id: "i2",
      sessionId: "sess-quality",
      status: "cancelled",
      kind: "input",
      target: { selector: ".inp", label: "Input" },
      screenshot: { status: "unavailable" },
    },
    {
      id: "i3-circle-unpromoted",
      sessionId: "sess-quality",
      status: "confirmed",
      kind: "circle_highlight",
      screenshot: { status: "captured", source: "primary" },
    },
    {
      id: "i4-circle-cancelled",
      sessionId: "sess-quality",
      status: "cancelled",
      kind: "circle_highlight",
      screenshot: { status: "unavailable" },
    },
    {
      id: "i5-circle-promoted",
      sessionId: "sess-quality",
      status: "confirmed",
      kind: "circle_highlight",
      screenshot: { status: "captured", source: "fallback" },
    },
  ];
  db.consoleEntries = [{ sessionId: "sess-quality", level: "error" }];
  db.issueScenes = [
    {
      id: "scene-from-circle",
      sessionId: "sess-quality",
      status: "complete",
      sourceInteractionId: "i5-circle-promoted",
    },
  ];

  await runtime.reconcileSessionQuality("sess-quality");
  const updated = db.sessions.get("sess-quality")!;
  assert.equal(updated.quality.interactionCount, 2);
  assert.equal(updated.quality.confirmedInteractionCount, 2);
  assert.equal(updated.quality.primaryScreenshotCount, 2);
  assert.equal(updated.quality.fallbackScreenshotCount, 0);
  assert.equal(updated.quality.unavailableScreenshotCount, 0);
  assert.equal(updated.quality.consoleEntryCount, 1);
});

test("stopSession: 多标签页录制停止时，全量清理所有副标签页的 content script、CDP 与健康监测状态", async () => {
  const { runtime, db, contentScripts, cdpCollector, streamHealthMonitor } =
    createTestRuntime();
  const session = makeSession({
    id: "sess-multi-stop",
    status: "RECORDING",
    target: {
      tabId: 101,
      windowId: 1,
      initialUrl: "https://example.com/a",
      initialTitle: "Tab A",
    },
    targets: [
      {
        tabId: 101,
        windowId: 1,
        url: "https://example.com/a",
        title: "Tab A",
        isPrimary: true,
        addedAtEpochMs: 1000,
      },
      {
        tabId: 202,
        windowId: 1,
        url: "https://example.com/b",
        title: "Tab B",
        isPrimary: false,
        addedAtEpochMs: 2000,
      },
      {
        tabId: 303,
        windowId: 1,
        url: "https://example.com/c",
        title: "Tab C",
        isPrimary: false,
        addedAtEpochMs: 3000,
      },
    ],
  });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = await runtime.stopSession("cmd-multi-stop");
  assert.ok(result);
  assert.equal(result.status, "PREVIEW_READY");

  for (const tid of [101, 202, 303]) {
    assert.ok(
      contentScripts.calls.includes(`remove:${tid}`),
      `Expected contentScripts.remove(${tid}) to be called`
    );
    assert.ok(
      cdpCollector.calls.includes(`detach:${tid}`),
      `Expected cdpCollector.detach(${tid}) to be called`
    );
    assert.ok(
      streamHealthMonitor.calls.includes(`reset:${tid}`),
      `Expected streamHealthMonitor.reset(${tid}) to be called`
    );
  }
});

test("startSession: 新会话自动初始化 evidenceCounts 摘要", async () => {
  const { runtime } = createTestRuntime();
  const started = await runtime.startSession({
    tabId: 42,
    options: makeSession().options,
    commandId: "cmd-ev-counts-init",
  });
  assert.deepEqual(started.evidenceCounts, {
    networkCount: 0,
    failedNetworkCount: 0,
    bodyBytes: 0,
    redactedBodyCount: 0,
    truncatedBodyCount: 0,
    issueSceneCount: 0,
    frameworkStateCount: 0,
  });
});

test("registerBackgroundEvents: 接收 recording-keepalive 保活心跳并回发 pong", () => {
  const connectListeners: Array<(port: any) => void> = [];
  const { chrome } = installChromeMock();
  (chrome.runtime as any).onConnect = {
    addListener: (fn: (port: any) => void) => connectListeners.push(fn),
  };
  (chrome.runtime as any).onStartup = { addListener: () => {} };
  (chrome.runtime as any).onInstalled = { addListener: () => {} };
  (chrome.tabs as any).onRemoved = { addListener: () => {} };
  (chrome.tabs as any).onUpdated = { addListener: () => {} };

  const { runtime } = createTestRuntime();
  registerBackgroundEvents(runtime as any);

  assert.equal(connectListeners.length, 1);
  const onConnect = connectListeners[0];

  const postedMessages: any[] = [];
  const msgListeners: Array<(msg: any) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const keepalivePort = {
    name: RECORDING_KEEPALIVE_PORT_NAME,
    postMessage: (m: any) => postedMessages.push(m),
    onMessage: {
      addListener: (fn: (msg: any) => void) => msgListeners.push(fn),
    },
    onDisconnect: {
      addListener: (fn: () => void) => disconnectListeners.push(fn),
    },
  };
  onConnect(keepalivePort);

  assert.equal(msgListeners.length, 1);
  msgListeners[0]({ type: "keepalive-ping", sessionId: "sess-ka", ts: 1234 });
  assert.equal(postedMessages.length, 1);
  assert.equal(postedMessages[0].type, "keepalive-pong");
  assert.equal(postedMessages[0].sessionId, "sess-ka");

  // 忽略其他名称端口
  const otherMsgListeners: Array<(msg: any) => void> = [];
  onConnect({
    name: "other-port",
    postMessage: () => {},
    onMessage: { addListener: (fn: any) => otherMsgListeners.push(fn) },
    onDisconnect: { addListener: () => {} },
  });
  assert.equal(otherMsgListeners.length, 0);

  // 端口断开不抛错
  disconnectListeners[0]?.();
});
