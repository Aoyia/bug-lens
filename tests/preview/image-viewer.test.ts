import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ImageViewer } from "../../src/preview/image-viewer.ts";
import type {
  InteractionRecord,
  IssueScene,
} from "../../src/shared/protocol.ts";
import type { IssueScenePreview } from "../../src/preview/issue-scene-view.ts";

type FakeElement = {
  hidden: boolean;
  disabled: boolean;
  src: string;
  textContent: string;
  style: Record<string, string>;
  listeners: Map<string, Array<(event: never) => void>>;
  classList: {
    add(...names: string[]): void;
    remove(...names: string[]): void;
  };
  addEventListener(
    type: string,
    listener: (event: never) => void,
    options?: unknown
  ): void;
  closest(selector: string): null;
  appendChild(child: unknown): void;
  remove(): void;
  click(): void;
};

function fakeElement(): FakeElement {
  const listeners = new Map<string, Array<(event: never) => void>>();
  return {
    hidden: false,
    disabled: false,
    src: "",
    textContent: "",
    style: {},
    listeners,
    classList: { add() {}, remove() {} },
    addEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    closest: () => null,
    appendChild() {},
    remove() {},
    click() {
      for (const listener of listeners.get("click") ?? []) {
        listener({ stopPropagation() {}, preventDefault() {} } as never);
      }
    },
  };
}

function templateDocument(relativePath: string): Document {
  const html = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const nodes = new Map(
    [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => [
      `#${match[1]}`,
      fakeElement(),
    ])
  );
  return {
    querySelector: (selector: string) => nodes.get(selector) ?? null,
    createElement: () => fakeElement(),
    body: fakeElement(),
  } as unknown as Document;
}

function previewDocument(): Document {
  return templateDocument("../../src/entrypoints/preview/index.html");
}

function reportDocument(): Document {
  return templateDocument("../../src/entrypoints/report/index.html");
}

const screenshotInteraction: InteractionRecord = {
  id: "interaction",
  sessionId: "session",
  kind: "click",
  status: "confirmed",
  createdAt: 1,
  page: { url: "https://example.test", title: "Example", frameId: 0 },
  input: { pointerType: "mouse", button: 0, isTrusted: true },
  coordinates: {
    clientX: 1,
    clientY: 2,
    pageX: 1,
    pageY: 2,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
    viewport: { width: 800, height: 600 },
  },
  element: {
    tagName: "BUTTON",
    classNames: [],
    attributes: {},
    text: "Preview",
    boundingBox: { x: 0, y: 0, width: 10, height: 10 },
    locators: [],
  },
  screenshot: {
    status: "captured",
    source: "primary",
    dataUrl: "data:image/png;base64,AA==",
  },
};

test("image viewer opens against the real preview template contract", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener() {}, setTimeout },
  });
  try {
    const viewer = new ImageViewer(previewDocument(), () => undefined);
    assert.doesNotThrow(() =>
      viewer.open([screenshotInteraction], screenshotInteraction.id)
    );
  } finally {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: previousWindow,
    });
  }
});

function buildScene(id: string): IssueScene {
  return {
    id,
    sessionId: "session",
    status: "complete",
    observedAtEpochMs: 1_700_000_000_000,
    page: {
      url: "https://example.test",
      title: "Example",
      frameId: 0,
    } as IssueScene["page"],
    target: {
      capturedAtEpochMs: 1_700_000_000_000,
      element: {
        tagName: "BUTTON",
        classNames: [],
        attributes: {},
        text: "Preview",
        boundingBox: { x: 0, y: 0, width: 10, height: 10 },
        locators: [],
      },
      ancestors: [],
      state: {},
      computedStyle: {},
    },
    annotation: {
      type: "arrow-box",
      color: "#ef233c",
      point: { xRatio: 0.5, yRatio: 0.5 },
    },
    screenshot: { status: "captured" },
    issues: [],
  };
}

function withStubWindow(fn: () => void): void {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener() {}, setTimeout },
  });
  try {
    fn();
  } finally {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: previousWindow,
    });
  }
}

test("image viewer opens issue scene screenshots and selects the requested mode", () => {
  withStubWindow(() => {
    const root = previewDocument();
    const viewer = new ImageViewer(root, () => undefined);
    const modal = root.querySelector("#image-modal") as unknown as FakeElement;
    const modalImage = root.querySelector(
      "#modal-image"
    ) as unknown as FakeElement;
    const modalTitle = root.querySelector(
      "#modal-step-title"
    ) as unknown as FakeElement;
    const counter = root.querySelector(
      "#modal-step-counter"
    ) as unknown as FakeElement;
    modal.hidden = true;

    const scenes: IssueScenePreview[] = [
      {
        scene: buildScene("scene-1"),
        annotatedSource: "data:image/png;base64,AA==",
        originalSource: "data:image/png;base64,BB==",
      },
      {
        scene: buildScene("scene-2"),
        originalSource: "data:image/png;base64,CC==",
      },
    ];

    // 默认 annotated 模式定位
    viewer.openScenes(scenes, "scene-1", "annotated");
    assert.equal(modal.hidden, false);
    assert.equal(modalImage.src, "data:image/png;base64,AA==");
    assert.match(modalTitle.textContent, /issueSceneTitle/);
    assert.equal(counter.textContent, "1 / 3");

    // original 模式定位
    viewer.openScenes(scenes, "scene-1", "original");
    assert.equal(modalImage.src, "data:image/png;base64,BB==");
    assert.match(modalTitle.textContent, /issueSceneTitle/);
    assert.equal(counter.textContent, "2 / 3");

    // 场景缺少 annotated 时回退到其第一张可用图
    viewer.openScenes(scenes, "scene-2", "annotated");
    assert.equal(modalImage.src, "data:image/png;base64,CC==");
    assert.match(modalTitle.textContent, /issueSceneTitle/);

    // 无截图场景不打开 modal
    modal.hidden = true;
    viewer.openScenes([{ scene: buildScene("scene-empty") }], "scene-empty");
    assert.equal(modal.hidden, true);
  });
});

test("image viewer opens with fallback when interactionId is not in interactions list", () => {
  withStubWindow(() => {
    const root = previewDocument();
    const viewer = new ImageViewer(root, () => undefined);
    const modal = root.querySelector("#image-modal") as unknown as FakeElement;
    const modalImage = root.querySelector(
      "#modal-image"
    ) as unknown as FakeElement;
    const modalTitle = root.querySelector(
      "#modal-step-title"
    ) as unknown as FakeElement;
    modal.hidden = true;

    viewer.open([], "fallback-id", {
      title: "Fallback Title",
      dataUrl: "data:image/png;base64,FALLBACK==",
    });

    assert.equal(modal.hidden, false);
    assert.equal(modalImage.src, "data:image/png;base64,FALLBACK==");
    assert.equal(modalTitle.textContent, "Fallback Title");
  });
});

test("image viewer locates the active interaction step via button and L shortcut", () => {
  const keydownListeners: Array<(event: Partial<KeyboardEvent>) => void> = [];
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener(
        type: string,
        listener: (event: Partial<KeyboardEvent>) => void
      ) {
        if (type === "keydown") keydownListeners.push(listener);
      },
      setTimeout,
    },
  });

  try {
    const located: string[] = [];
    const root = reportDocument();
    const viewer = new ImageViewer(root, () => undefined, {
      onLocateStep: (id) => located.push(id),
    });
    const modal = root.querySelector("#image-modal") as unknown as FakeElement;
    const locateBtn = root.querySelector(
      "#modal-locate-btn"
    ) as unknown as FakeElement;
    assert.ok(locateBtn, "report 模板应包含 #modal-locate-btn");

    const second: InteractionRecord = {
      ...screenshotInteraction,
      id: "interaction-2",
      createdAt: 5000,
    };
    viewer.open([screenshotInteraction, second], second.id);
    assert.equal(modal.hidden, false);
    assert.equal(locateBtn.hidden, false);
    assert.equal(locateBtn.disabled, false);

    // 点击按钮：关闭查看器并回调当前交互步骤 ID
    locateBtn.click();
    assert.equal(modal.hidden, true);
    assert.deepEqual(located, ["interaction-2"]);

    // 快捷键 L（忽略带修饰键的 Cmd/Ctrl/Alt+L）
    viewer.open([screenshotInteraction, second], screenshotInteraction.id);
    for (const listener of keydownListeners) {
      listener({ key: "l", metaKey: true });
      listener({ key: "L", ctrlKey: true });
      listener({ key: "l", altKey: true });
    }
    assert.equal(modal.hidden, false);
    assert.deepEqual(located, ["interaction-2"]);

    for (const listener of keydownListeners) {
      listener({ key: "L" });
    }
    assert.equal(modal.hidden, true);
    assert.deepEqual(located, ["interaction-2", "interaction"]);

    // 问题现场图与 fallback 图不显示定位按钮
    viewer.openScenes(
      [
        {
          scene: buildScene("scene-locate"),
          originalSource: "data:image/png;base64,AA==",
        },
      ],
      "scene-locate",
      "original"
    );
    assert.equal(locateBtn.hidden, true);
    assert.equal(locateBtn.disabled, true);

    viewer.open([], "missing-id", {
      title: "Fallback",
      dataUrl: "data:image/png;base64,BB==",
    });
    assert.equal(locateBtn.hidden, true);
    assert.equal(locateBtn.disabled, true);
  } finally {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: previousWindow,
    });
  }
});
