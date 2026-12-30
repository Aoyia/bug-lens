import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";
import { db } from "../../src/storage/db.ts";
import { IssueSceneCapture } from "../../src/recording/issue-scene-capture.ts";
import type { RecordingSession } from "../../src/shared/protocol.ts";

function makeMinimalPng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR chunk header
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

test("cropViewportIfAspectMismatch: 桌面端尺寸匹配时零 fetch、零 createImageBitmap 解码直接跳过", async () => {
  const capture = new IssueSceneCapture(() => false);
  const origFetch = globalThis.fetch;
  const origCreateImageBitmap = (globalThis as any).createImageBitmap;
  const origOffscreenCanvas = (globalThis as any).OffscreenCanvas;

  let fetchCalls = 0;
  let bitmapCalls = 0;

  try {
    (globalThis as any).fetch = async () => {
      fetchCalls += 1;
      return { blob: async () => ({}) };
    };
    (globalThis as any).createImageBitmap = async () => {
      bitmapCalls += 1;
      return { width: 1280, height: 800, close: () => {} };
    };
    (globalThis as any).OffscreenCanvas = class {};

    // 1. 已知桌面端 tabDimensions 与 viewport 一致
    const desktopWithTab = await capture.cropViewportIfAspectMismatch(
      "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
      { width: 1280, height: 800 },
      { width: 1280, height: 800 }
    );
    assert.equal(desktopWithTab, null);
    assert.equal(fetchCalls, 0, "桌面端无需裁剪时不应调用 fetch");
    assert.equal(bitmapCalls, 0, "桌面端无需裁剪时不应调用 createImageBitmap");

    // 2. 未知 tabDimensions，但 PNG 字节头宽高比与视口一致，同样零整图解码跳过
    const pngBase64 = Buffer.from(makeMinimalPng(1920, 1080)).toString(
      "base64"
    );
    const desktopByHeader = await capture.cropViewportIfAspectMismatch(
      `data:image/png;base64,${pngBase64}`,
      { width: 1920, height: 1080 }
    );
    assert.equal(desktopByHeader, null);
    assert.equal(fetchCalls, 0, "字节头已确认比例一致时不应调用 fetch");
    assert.equal(
      bitmapCalls,
      0,
      "字节头已确认比例一致时不应调用 createImageBitmap"
    );
  } finally {
    globalThis.fetch = origFetch;
    if (origCreateImageBitmap === undefined) {
      delete (globalThis as any).createImageBitmap;
    } else {
      (globalThis as any).createImageBitmap = origCreateImageBitmap;
    }
    if (origOffscreenCanvas === undefined) {
      delete (globalThis as any).OffscreenCanvas;
    } else {
      (globalThis as any).OffscreenCanvas = origOffscreenCanvas;
    }
  }
});

test("IssueSceneCapture: 保留来源交互直到提交，取消只删除问题现场", async () => {
  const session: RecordingSession = {
    schemaVersion: 2,
    extensionVersion: "0.7.0",
    id: "sess-issue-mime-png",
    status: "RECORDING",
    target: {
      tabId: 88,
      windowId: 8,
      initialUrl: "https://example.com/png",
      initialTitle: "PNG Test",
    },
    targets: [
      {
        tabId: 88,
        windowId: 8,
        url: "https://example.com/png",
        title: "PNG Test",
        isPrimary: true,
      },
    ],
    options: {
      privacyMode: "safe",
      captureConsole: false,
      captureNetwork: false,
      captureFrameworkState: false,
      autoTrackDerivedTabs: true,
    } as any,
    timeline: { createdAtEpochMs: 1000, startedAtEpochMs: 1000 },
    quality: {
      interactionCount: 0,
      confirmedInteractionCount: 0,
      primaryScreenshotCount: 0,
      fallbackScreenshotCount: 0,
      unavailableScreenshotCount: 0,
      consoleEntryCount: 0,
      networkEntryCount: 0,
    } as any,
    nonce: "nonce-issue-mime-png",
  };

  const existing = await db.getActiveSession();
  if (existing) await db.clearActive(existing.id);
  await db.claimSession(session);

  const pngDataUrl = `data:image/png;base64,${Buffer.from(
    makeMinimalPng(640, 480)
  ).toString("base64")}`;

  const origChrome = (globalThis as any).chrome;
  (globalThis as any).chrome = {
    tabs: {
      query: async () => [{ id: 88, active: true, windowId: 8 }],
      captureVisibleTab: async () => pngDataUrl,
    },
    windows: { WINDOW_ID_CURRENT: -2 },
  };

  try {
    const capture = new IssueSceneCapture(() => false);
    const sourceInteractionId = "circle-interaction-1";
    const issueSender = {
      tab: { id: 88, windowId: 8, width: 640, height: 480 } as any,
      frameId: 0,
    };
    const { scene } = await capture.capture(
      {
        nonce: "nonce-issue-mime-png",
        sourceInteractionId,
        observedAtEpochMs: Date.now(),
        page: {
          url: "https://example.com/png",
          title: "PNG Test",
          frameId: 0,
          viewport: { width: 640, height: 480 },
          devicePixelRatio: 1,
        } as any,
        target: {
          capturedAtEpochMs: Date.now(),
          element: {
            tagName: "div",
            classNames: [],
            attributes: {},
            locators: [],
          } as any,
          ancestors: [],
          computedStyle: {},
        } as any,
      } as any,
      issueSender
    );

    assert.equal(scene.screenshot.status, "captured");
    assert.equal(scene.sourceInteractionId, sourceInteractionId);
    const asset = await db.getEvidenceAsset(scene.screenshot.originalAssetId!);
    assert.ok(asset);
    assert.equal(asset.mimeType, "image/png");
    assert.equal(asset.width, 640);
    assert.equal(asset.height, 480);

    await db.saveInteraction({
      id: sourceInteractionId,
      sessionId: session.id,
      kind: "circle_highlight",
      status: "confirmed",
      createdAt: Date.now(),
      page: { url: "https://example.com/png", title: "PNG Test", frameId: 0 },
      input: { pointerType: "mouse", button: 0, isTrusted: true },
      coordinates: {
        clientX: 100,
        clientY: 100,
        pageX: 100,
        pageY: 100,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        viewport: { width: 640, height: 480 },
      },
      element: {
        tagName: "div",
        classNames: [],
        attributes: {},
        boundingBox: { x: 0, y: 0, width: 100, height: 100 },
        locators: [],
      },
      screenshot: { status: "captured", source: "primary", assetId: "asset" },
    });
    const committed = await capture.commit(
      {
        issueSceneId: scene.id,
        nonce: "nonce-issue-mime-png",
        narrative: { actual: "按钮没有响应" },
        annotation: scene.annotation,
        stopAfterCommit: false,
      },
      issueSender
    );
    assert.equal(committed.sourceInteractionId, sourceInteractionId);

    await capture.cancel(scene.id, "nonce-issue-mime-png", issueSender);
    assert.equal(await db.getIssueScene(scene.id), undefined);
    assert.ok(await db.getInteraction(sourceInteractionId));
  } finally {
    await db.clearActive(session.id);
    if (origChrome === undefined) delete (globalThis as any).chrome;
    else (globalThis as any).chrome = origChrome;
  }
});
