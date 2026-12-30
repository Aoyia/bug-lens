import assert from "node:assert/strict";
import test from "node:test";
import {
  createTestRuntime,
  makeSession,
} from "../helpers/background-runtime-harness.ts";
import { installChromeMock } from "../helpers/chrome-mock.ts";
import { message } from "../../src/shared/protocol.ts";

installChromeMock();

function sender(tabId?: number, url?: string) {
  return {
    tab: tabId ? { id: tabId } : undefined,
    url,
    frameId: 0,
  } as chrome.runtime.MessageSender;
}

test("路由: 非 envelope 消息被忽略", async () => {
  const { runtime } = createTestRuntime();
  const result = await runtime.handleMessage(
    { type: "session/status" },
    sender(1)
  );
  assert.equal(result, undefined);
});

test("路由: target 非 background 的消息被忽略", async () => {
  const { runtime } = createTestRuntime();
  const result = await runtime.handleMessage(
    message("session/status", {}, undefined, "content"),
    sender(1)
  );
  assert.equal(result, undefined);
});

test("路由: 未知消息返回 UNSUPPORTED_MESSAGE", async () => {
  const { runtime } = createTestRuntime();
  const result = (await runtime.handleMessage(
    message("unknown/type" as never, {}),
    sender(1)
  )) as { ok: boolean; error: string };
  assert.equal(result.ok, false);
  assert.equal(result.error, "UNSUPPORTED_MESSAGE");
});

test("路由: session/status 返回当前活动会话", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-route", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = (await runtime.handleMessage(
    message("session/status", {}),
    sender(42)
  )) as { ok: boolean; session: { id: string } };
  assert.equal(result.ok, true);
  assert.equal(result.session.id, "sess-route");
});

test("路由: session/start 时截图 overlay 打开则拒绝", async () => {
  const { runtime } = createTestRuntime();
  // 先上报 overlay 打开
  await runtime.handleMessage(
    message("content/screenshot-overlay-state", { open: true }),
    sender(42)
  );
  const result = (await runtime.handleMessage(
    message("session/start", {
      tabId: 42,
      options: makeSession().options,
      commandId: "cmd-x",
    }),
    sender(42)
  )) as { ok: boolean; error: string };
  assert.equal(result.ok, false);
  assert.ok(result.error.includes("cannotStartWhileScreenshotActive"));
});

test("路由: content/hello 非录制会话返回 active:false", async () => {
  const { runtime } = createTestRuntime();
  const result = (await runtime.handleMessage(
    message("content/hello", {}),
    sender(42)
  )) as { ok: boolean; active: boolean };
  assert.equal(result.ok, true);
  assert.equal(result.active, false);
});

test("路由: content/hello 录制中且 tab 匹配返回 active:true", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-hello", status: "RECORDING" });
  session.options.idlePauseTimeoutMs = 0;
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = (await runtime.handleMessage(
    message("content/hello", {}),
    sender(42)
  )) as {
    ok: boolean;
    active: boolean;
    sessionId?: string;
    nonce?: string;
    idlePauseTimeoutMs?: number;
  };
  assert.equal(result.ok, true);
  assert.equal(result.active, true);
  assert.equal(result.sessionId, "sess-hello");
  assert.equal(result.nonce, "nonce-1");
  assert.equal(result.idlePauseTimeoutMs, 0);
});

test("路由: framework/state 会话不匹配时返回 stored:false", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-fw", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = (await runtime.handleMessage(
    message("framework/state", {
      state: { sessionId: "other-session", tree: {} },
    }),
    sender(42)
  )) as { ok: boolean; stored: boolean };
  assert.equal(result.ok, true);
  assert.equal(result.stored, false);
});

test("路由: framework/state 会话匹配时写入并返回 stored:true", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-fw2", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = (await runtime.handleMessage(
    message("framework/state", {
      state: { sessionId: "sess-fw2", tree: {} },
    }),
    sender(42)
  )) as { ok: boolean; stored: boolean };
  assert.equal(result.ok, true);
  assert.equal(result.stored, true);
});

test("路由: session/delete 删除录制中会话被拒绝", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-del", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const result = (await runtime.handleMessage(
    message("session/delete", { sessionId: "sess-del" }),
    sender(1)
  )) as { ok: boolean; error: string };
  assert.equal(result.ok, false);
  // 错误文案走 i18n：测试环境 t() 返回 key 本身，不再硬编码中文
  assert.ok(result.error.includes("cannotDeleteActiveRecording"));
});

test("路由: session/delete 删除历史会话成功", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({
    id: "sess-old",
    status: "PREVIEW_READY",
    previewPending: false,
  });
  db.sessions.set(session.id, session);

  const result = (await runtime.handleMessage(
    message("session/delete", { sessionId: "sess-old" }),
    sender(1)
  )) as { ok: boolean; deleted: boolean };
  assert.equal(result.ok, true);
  assert.equal(result.deleted, true);
  assert.ok(db.deleted.includes("sess-old"));
});

test("路由: interaction/candidate 转交 interactionCapture", async () => {
  const { runtime, interactionCapture } = createTestRuntime();
  const result = await runtime.handleMessage(
    message("interaction/candidate", {
      interaction: {
        id: "i1",
        sessionId: "sess-1",
        kind: "click",
        status: "candidate",
        target: { selector: ".a", label: "A" },
        screenshot: { status: "unavailable" },
      },
    }),
    sender(42)
  );
  assert.equal((result as { ok: boolean }).ok, true);
  assert.ok(interactionCapture.calls.includes("handle"));
});

test("路由: interaction/update-circle-bounds 转交 interactionCapture", async () => {
  const { runtime, interactionCapture } = createTestRuntime();
  const result = await runtime.handleMessage(
    message(
      "interaction/update-circle-bounds",
      {
        interactionId: "circle-1",
        bounds: { left: 10, top: 20, width: 30, height: 40 },
        ellipse: { cx: 25, cy: 40, rx: 15, ry: 20 },
        coordinates: {},
        element: {},
      },
      "nonce-1"
    ),
    sender(42)
  );

  assert.equal((result as { ok: boolean }).ok, true);
  assert.ok(
    interactionCapture.calls.includes("updateCircleBounds:circle-1:nonce-1")
  );
});

test("路由: issue-scene/commit 晋升后 supersede 来源画圈交互", async () => {
  const { runtime, interactionCapture, issueSceneCapture } =
    createTestRuntime();
  issueSceneCapture.commit = async () =>
    ({
      id: "scene-1",
      sessionId: "sess-1",
      sourceInteractionId: "circle-1",
    }) as any;

  const result = await runtime.handleMessage(
    message(
      "issue-scene/commit",
      {
        issueSceneId: "scene-1",
        nonce: "nonce-1",
        narrative: { actual: "按钮没有响应" },
        annotation: {} as any,
        stopAfterCommit: false,
      },
      "nonce-1"
    ),
    sender(42)
  );

  assert.equal((result as { ok: boolean }).ok, true);
  assert.ok(interactionCapture.calls.includes("supersede:sess-1:circle-1"));
});

test("路由: issue-scene/cancel 转交 issueSceneCapture", async () => {
  const { runtime, issueSceneCapture } = createTestRuntime();
  const result = await runtime.handleMessage(
    message("issue-scene/cancel", {
      issueSceneId: "scene-1",
      nonce: "nonce-1",
    }),
    sender(42)
  );
  assert.equal((result as { ok: boolean }).ok, true);
  assert.ok(issueSceneCapture.calls.includes("cancel"));
});

test("路由: storage/update 更新存储策略", async () => {
  const { runtime, db } = createTestRuntime();
  const result = (await runtime.handleMessage(
    message("storage/update", {
      policy: { retentionDays: 30 },
    }),
    sender(1)
  )) as { ok: boolean; policy: { retentionDays: number } };
  assert.equal(result.ok, true);
  assert.equal(result.policy.retentionDays, 30);
});

test("路由: offscreen/storage-state 拒写时更新 storage 健康流为 failed", async () => {
  const { runtime, db, streamHealthMonitor } = createTestRuntime();
  const session = makeSession({ id: "sess-st", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;
  const { handlers } = installChromeMock();
  handlers.getURL = () => "chrome-extension://test/offscreen.html";

  const result = await runtime.handleMessage(
    message(
      "offscreen/storage-state",
      { sessionId: "sess-st", stored: false, limitReached: false },
      "sess-st"
    ),
    sender(undefined, "chrome-extension://test/offscreen.html")
  );
  assert.equal((result as { ok: boolean }).ok, true);
  assert.ok(streamHealthMonitor.calls.includes("updateStream:storage:failed"));
});

test("路由: offscreen/media-state 错误时落 MEDIA_RECORDER_FAILED", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-media", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;
  const { handlers } = installChromeMock();
  handlers.getURL = () => "chrome-extension://test/offscreen.html";

  const result = await runtime.handleMessage(
    message(
      "offscreen/media-state",
      { sessionId: "sess-media", state: "error", error: "recorder failed" },
      "sess-media"
    ),
    sender(undefined, "chrome-extension://test/offscreen.html")
  );
  assert.equal((result as { ok: boolean }).ok, true);
  const updated = db.sessions.get("sess-media")!;
  assert.ok(
    updated.quality.issues.some(
      (entry) => entry.code === "MEDIA_RECORDER_FAILED"
    )
  );
});

test("路由: recording/pause-state 遇到已停止会话时返回 active:false 触发前台自愈卸载", async () => {
  const { runtime, db } = createTestRuntime();
  const stoppedSession = makeSession({
    id: "sess-stopped",
    status: "EXPORTED",
  });
  db.sessions.set(stoppedSession.id, stoppedSession);
  db.activeSessionId = undefined;

  const result = (await runtime.handleMessage(
    message("recording/pause-state", {
      sessionId: "sess-stopped",
      isPaused: true,
      pausedDurationMs: 30000,
      atEpochMs: Date.now(),
    }),
    sender(202)
  )) as { ok: boolean; active?: boolean };

  assert.equal(result.ok, true);
  assert.equal(result.active, false);
});

test("路由: recording/pause-state 拦截后台非活动标签页上报的闲置暂停并返回 ignored:true", async () => {
  const { runtime, db } = createTestRuntime();
  const activeSession = makeSession({
    id: "sess-bg-pause-guard",
    status: "RECORDING",
  });
  db.sessions.set(activeSession.id, activeSession);
  db.activeSessionId = activeSession.id;

  const result = (await runtime.handleMessage(
    message("recording/pause-state", {
      sessionId: activeSession.id,
      isPaused: true,
      pausedDurationMs: 0,
      atEpochMs: Date.now(),
    }),
    { tab: { id: 101, active: false } } as chrome.runtime.MessageSender
  )) as { ok: boolean; active?: boolean; ignored?: boolean };

  assert.equal(result.ok, true);
  assert.equal(result.active, true);
  assert.equal(result.ignored, true);
  assert.equal(db.sessions.get(activeSession.id)?.timeline.isPaused, undefined);
});

test("路由: session/open-preview 透传 fromStopExport 与 exportMode，且复用已打开预览标签页", async () => {
  const { runtime } = createTestRuntime();
  const createdUrls: string[] = [];
  const updatedTabs: Array<{ tabId: number; props: unknown }> = [];
  let queriedTabs: Array<{ id: number; windowId: number; url: string }> = [];

  const { handlers } = installChromeMock();
  handlers.tabsQuery = async () => queriedTabs;
  handlers.tabsCreate = async (props: unknown) => {
    const url = (props as { url: string }).url;
    createdUrls.push(url);
    return { id: 101, url };
  };
  handlers.tabsUpdate = async (tabId: number, props: unknown) => {
    updatedTabs.push({ tabId, props });
    return { id: tabId };
  };

  // 首次打开：无现有标签页 -> 创建新 tab 并附带 fromStopExport & exportMode
  const firstRes = (await runtime.handleMessage(
    message("session/open-preview", {
      sessionId: "sess-preview-1",
      fromStopExport: true,
      exportMode: "ticket",
    }),
    sender(42)
  )) as { ok: boolean };
  assert.equal(firstRes.ok, true);
  assert.equal(createdUrls.length, 1);
  assert.ok(createdUrls[0].includes("sessionId=sess-preview-1"));
  assert.ok(createdUrls[0].includes("fromStopExport=1"));
  assert.ok(createdUrls[0].includes("exportMode=ticket"));

  // 再次打开同会话：已有打开的预览页 -> 复用激活而不重复新建 tab
  queriedTabs = [
    {
      id: 101,
      windowId: 7,
      url: "chrome-extension://test/preview.html?sessionId=sess-preview-1",
    },
  ];
  const secondRes = (await runtime.handleMessage(
    message("session/open-preview", {
      sessionId: "sess-preview-1",
    }),
    sender(42)
  )) as { ok: boolean };
  assert.equal(secondRes.ok, true);
  assert.equal(createdUrls.length, 1);
  assert.equal(updatedTabs.length, 1);
  assert.equal(updatedTabs[0].tabId, 101);

  // 精确匹配：已打开 sess-preview-10 时请求打开 sess-preview-1 不会误匹配，而是新建 tab
  queriedTabs = [
    {
      id: 202,
      windowId: 7,
      url: "chrome-extension://test/preview.html?sessionId=sess-preview-10",
    },
  ];
  const prefixRes = (await runtime.handleMessage(
    message("session/open-preview", {
      sessionId: "sess-preview-1",
    }),
    sender(42)
  )) as { ok: boolean };
  assert.equal(prefixRes.ok, true);
  assert.equal(createdUrls.length, 2);

  // 复用 tabs.update 失败（tab 已刚关闭）时回退创建新 tab
  queriedTabs = [
    {
      id: 303,
      windowId: 7,
      url: "chrome-extension://test/preview.html?sessionId=sess-preview-1",
    },
  ];
  handlers.tabsUpdate = async () => {
    throw new Error("No tab with id: 303");
  };
  const fallbackRes = (await runtime.handleMessage(
    message("session/open-preview", {
      sessionId: "sess-preview-1",
    }),
    sender(42)
  )) as { ok: boolean };
  assert.equal(fallbackRes.ok, true);
  assert.equal(createdUrls.length, 3);

  // 空 sessionId 返回明确错误
  const emptyRes = (await runtime.handleMessage(
    message("session/open-preview", {
      sessionId: "   ",
    }),
    sender(42)
  )) as { ok: boolean; error?: string };
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.error, "MISSING_SESSION_ID");
});

test("路由: framework/state 通过 MAIN world 探针补齐 snapshot 与 globalState，并在 requireMeaningful 时过滤全空静态快照", async () => {
  const { runtime, db } = createTestRuntime();
  const session = makeSession({ id: "sess-mw-probe", status: "RECORDING" });
  db.sessions.set(session.id, session);
  db.activeSessionId = session.id;

  const savedStates: any[] = [];
  db.saveFrameworkStateWithinBudget = async (st: any) => {
    savedStates.push(st);
    return { stored: true };
  };

  const { handlers } = installChromeMock();
  let capturedExecuteDetails: any = null;
  handlers.executeScript = async (details: any) => {
    capturedExecuteDetails = details;
    return [
      {
        result: {
          snapshot: {
            rootComponent: {
              framework: "vue",
              version: 3,
              componentName: "FinderApp",
              isTarget: false,
            },
            parentChain: [],
          },
          globalState: { __INITIAL_STATE__: { ok: true } },
        },
      },
    ];
  };

  const filledRes = (await runtime.handleMessage(
    message("framework/state", {
      requireMeaningful: true,
      state: {
        id: "fs-1",
        sessionId: "sess-mw-probe",
        capturedAtEpochMs: 1_700_000_000_000,
        trigger: "start",
        page: { url: "https://example.com/", title: "Finder" },
      },
    }),
    sender(42)
  )) as { ok: boolean; stored: boolean };

  assert.equal(filledRes.ok, true);
  assert.equal(filledRes.stored, true);
  assert.equal(capturedExecuteDetails?.world, "MAIN");
  assert.equal(capturedExecuteDetails?.target?.tabId, 42);
  assert.equal(savedStates.length, 1);
  assert.equal(
    savedStates[0].snapshot?.rootComponent?.componentName,
    "FinderApp"
  );
  assert.deepEqual(savedStates[0].globalState, {
    __INITIAL_STATE__: { ok: true },
  });

  // executeScript 失败时：无 webStorage / snapshot / globalState 且 requireMeaningful=true 应被过滤
  handlers.executeScript = async () => {
    throw new Error("Cannot access contents of url");
  };
  const emptyRes = (await runtime.handleMessage(
    message("framework/state", {
      requireMeaningful: true,
      state: {
        id: "fs-empty",
        sessionId: "sess-mw-probe",
        capturedAtEpochMs: 1_700_000_001_000,
        trigger: "interaction",
        page: { url: "https://example.com/", title: "Static" },
      },
    }),
    sender(42)
  )) as { ok: boolean; stored: boolean };
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.stored, false);
  assert.equal(savedStates.length, 1);
});

test("路由: 子帧 interaction/candidate 不重复发 activity-ping，且直接 ping 后 1500ms 内 confirmed 不重复转发", async () => {
  const { runtime } = createTestRuntime();
  const { handlers } = installChromeMock();
  const forwardedPings: Array<{ tabId: number; msg: any }> = [];
  handlers.tabsSendMessage = async (tabId: number, msg: any) => {
    if (msg?.type === "content/activity-ping") {
      forwardedPings.push({ tabId, msg });
    }
    return {};
  };

  const childSender = {
    tab: { id: 42 },
    frameId: 3,
  } as chrome.runtime.MessageSender;

  // 1. 子帧 interaction/candidate 不应发送冗余 activity-ping
  await runtime.handleMessage(
    message("interaction/candidate", {
      interaction: {
        id: "i-sub-1",
        sessionId: "sess-1",
        kind: "click",
        status: "candidate",
        target: { selector: ".btn", label: "Btn" },
        screenshot: { status: "unavailable" },
      },
    }),
    childSender
  );
  assert.equal(forwardedPings.length, 0);

  // 2. 子帧无前置直接 ping 时，interaction/confirmed 仍向主帧补发 1 次
  await runtime.handleMessage(
    message("interaction/confirmed", {
      interaction: {
        id: "i-sub-1",
        sessionId: "sess-1",
        kind: "click",
        status: "confirmed",
        target: { selector: ".btn", label: "Btn" },
        screenshot: { status: "unavailable" },
      },
    }),
    childSender
  );
  assert.equal(forwardedPings.length, 1);

  // 3. 子帧已通过 IframeActivityReporter 发送 content/activity-ping 后，紧随其后的 confirmed 不再重复转发
  await runtime.handleMessage(
    message("content/activity-ping", { timestamp: Date.now() }),
    childSender
  );
  assert.equal(forwardedPings.length, 2);

  await runtime.handleMessage(
    message("interaction/confirmed", {
      interaction: {
        id: "i-sub-2",
        sessionId: "sess-1",
        kind: "click",
        status: "confirmed",
        target: { selector: ".btn", label: "Btn" },
        screenshot: { status: "unavailable" },
      },
    }),
    childSender
  );
  assert.equal(forwardedPings.length, 2);
});
