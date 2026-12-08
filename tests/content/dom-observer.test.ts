import assert from "node:assert/strict";
import test from "node:test";
import { DomObserver } from "../../src/entrypoints/content/collector/dom-observer.ts";
import {
  buildLocators,
  describe as describeElement,
} from "../../src/entrypoints/content/collector/dom-snapshot.ts";

test("DomObserver buffers and flushes messages in microtasks and explicit detachment", async () => {
  const sentMessages: unknown[] = [];

  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      sendMessage: (msg: unknown) => {
        sentMessages.push(msg);
        return Promise.resolve();
      },
    },
  };

  const observer = new DomObserver({
    getSession: () => ({
      nonce: "test-nonce",
      sessionId: "test-session",
      privacyMode: "safe",
    }),
    isIssueActive: () => false,
    beginIssueSelection: () => {},
    removeIssueUi: () => {},
  });

  observer.clearPending();
  assert.equal(sentMessages.length, 0);

  observer.flushMessageQueue();
  assert.equal(sentMessages.length, 0);
});

test("DomObserver: attach 将非阻塞监听器（含 pointerdown）设为 passive: true", () => {
  const prevDoc = (globalThis as any).document;
  const calls: Array<{ type: string; options: any }> = [];
  (globalThis as any).document = {
    addEventListener(type: string, _fn: any, options: any) {
      calls.push({ type, options });
    },
    removeEventListener() {},
  };

  try {
    const observer = new DomObserver({
      getSession: () => undefined,
      isIssueActive: () => false,
      beginIssueSelection: () => {},
      removeIssueUi: () => {},
    });
    observer.attach();
    const pointerdown = calls.find((c) => c.type === "pointerdown");
    assert.ok(pointerdown, "应注册 pointerdown 监听器");
    assert.equal(pointerdown.options?.passive, true);
    observer.detach();
  } finally {
    (globalThis as any).document = prevDoc;
  }
});

test("DomObserver: onInput 与 onScroll 仅在防抖结算时构建记录，且 onScroll 跳过全页 textContent 与全量 buildLocators", () => {
  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevElement = (globalThis as any).Element;
  const prevChrome = (globalThis as any).chrome;

  class MockElement {}

  const sentMessages: any[] = [];
  const docListeners: Record<string, Array<(e: any) => void>> = {};
  const timeouts = new Map<number, () => void>();
  let nextTimerId = 1;

  let inputRectCalls = 0;
  let docTextReadCalls = 0;
  let docQueryAllCalls = 0;

  const mockDocEl: any = Object.assign(new MockElement(), {
    tagName: "HTML",
    id: "",
    classList: [],
    attributes: [],
    getAttribute: () => null,
    closest: () => null,
    getRootNode: () => mockDoc,
    ownerDocument: null as any,
    getBoundingClientRect: () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 1200,
      height: 800,
    }),
  });
  Object.defineProperty(mockDocEl, "textContent", {
    get() {
      docTextReadCalls += 1;
      return "HUGE PAGE CONTENT";
    },
  });

  const mockInput: any = Object.assign(new MockElement(), {
    tagName: "INPUT",
    id: "search-input",
    value: "hello",
    classList: [],
    attributes: [{ name: "id", value: "search-input" }],
    textContent: "",
    getAttribute: (name: string) => (name === "id" ? "search-input" : null),
    closest: () => null,
    getRootNode: () => mockDoc,
    ownerDocument: null as any,
    addEventListener: () => {},
    getBoundingClientRect: () => {
      inputRectCalls += 1;
      return { x: 10, y: 20, left: 10, top: 20, width: 200, height: 32 };
    },
  });

  const mockDoc: any = {
    title: "Test Page",
    documentElement: mockDocEl,
    addEventListener(type: string, fn: (e: any) => void) {
      (docListeners[type] ||= []).push(fn);
    },
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      docQueryAllCalls += 1;
      return sel === "#search-input" ? [mockInput] : [];
    },
  };
  mockDocEl.ownerDocument = mockDoc;
  mockInput.ownerDocument = mockDoc;

  const mockWin: any = {
    innerWidth: 1200,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
    location: { href: "https://example.com/" },
    setTimeout(fn: () => void) {
      const id = nextTimerId++;
      timeouts.set(id, fn);
      return id;
    },
    clearTimeout(id: number) {
      timeouts.delete(id);
    },
  };
  mockWin.top = mockWin;
  mockDoc.defaultView = mockWin;

  (globalThis as any).Element = MockElement;
  (globalThis as any).document = mockDoc;
  (globalThis as any).window = mockWin;
  (globalThis as any).chrome = {
    runtime: {
      sendMessage: (msg: any) => {
        sentMessages.push(msg);
        return Promise.resolve();
      },
    },
  };

  try {
    const observer = new DomObserver({
      getSession: () => ({
        nonce: "n1",
        sessionId: "s1",
        privacyMode: "safe",
      }),
      isIssueActive: () => false,
      beginIssueSelection: () => {},
      removeIssueUi: () => {},
    });
    observer.attach();

    // 连续触发 5 次 input 事件：防抖期间 0 次 getBoundingClientRect()
    for (let i = 0; i < 5; i++) {
      docListeners["input"]?.[0]?.({
        isTrusted: true,
        target: mockInput,
        composedPath: () => [mockInput],
      });
    }
    assert.equal(
      inputRectCalls,
      0,
      "连续按键期间不应同步执行 createRecord/Reflow"
    );

    // 结算防抖后仅执行 1 次 getBoundingClientRect() 并上报合并后的 inputEventCount=5
    const pendingFns = [...timeouts.values()];
    timeouts.clear();
    pendingFns[0]?.();
    observer.flushMessageQueue();
    assert.equal(inputRectCalls, 1, "describe 复用 rect，总 Reflow 应为 1 次");
    assert.equal(sentMessages.length, 1);
    assert.equal(
      sentMessages[0].payload.interaction.metadata.inputEventCount,
      5
    );

    // 连续触发 4 次 >=50px scroll：防抖期间 0 次上报，结算后跳过全页 textContent 与 querySelectorAll
    docQueryAllCalls = 0;
    for (let y = 100; y <= 400; y += 100) {
      mockWin.scrollY = y;
      docListeners["scroll"]?.[0]?.({
        isTrusted: true,
        target: mockDocEl,
      });
    }
    assert.equal(sentMessages.length, 1, "滚动防抖期间不应提前发送");

    const scrollFns = [...timeouts.values()];
    timeouts.clear();
    scrollFns.forEach((fn) => fn());
    observer.flushMessageQueue();

    assert.equal(sentMessages.length, 2, "防抖结算后发送 1 条滚动记录");
    assert.equal(
      docTextReadCalls,
      0,
      "documentElement 滚动不得扫描全页 textContent"
    );
    assert.equal(
      docQueryAllCalls,
      0,
      "documentElement 滚动不得执行全量 buildLocators"
    );
    assert.equal(sentMessages[1].payload.interaction.element.text, undefined);
    observer.detach();
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
    (globalThis as any).Element = prevElement;
    (globalThis as any).chrome = prevChrome;
  }
});

test("dom-snapshot: buildLocators 使用合法 CSS role 选择器并在命中唯一强定位器后早退，describe 复用外部 rect", () => {
  const queries: string[] = [];
  const root = {
    querySelectorAll(sel: string) {
      queries.push(sel);
      if (sel.startsWith("role=")) {
        throw new SyntaxError("invalid selector");
      }
      if (sel === '[data-testid="save-btn"]') return [btnWithTestId];
      if (sel === '[role="button"]') return [plainBtn];
      return [];
    },
  };

  let rectCalls = 0;
  const btnWithTestId: any = {
    tagName: "BUTTON",
    id: "save-id",
    classList: [],
    attributes: [{ name: "data-testid", value: "save-btn" }],
    textContent: "Save",
    ownerDocument: { defaultView: null },
    getRootNode: () => root,
    getAttribute: (k: string) => (k === "data-testid" ? "save-btn" : null),
    getBoundingClientRect: () => {
      rectCalls += 1;
      return { x: 1, y: 2, width: 3, height: 4 };
    },
  };

  const strongLocs = buildLocators(btnWithTestId, "safe");
  assert.equal(strongLocs.length, 1, "命中唯一 data-testid 后应早退");
  assert.equal(strongLocs[0].kind, "testId");
  assert.deepEqual(queries, ['[data-testid="save-btn"]']);

  // 验证 describe 复用传入的 rect 不触发第二次 getBoundingClientRect
  const desc = describeElement(btnWithTestId, "safe", {
    rect: { x: 10, y: 20, width: 80, height: 30 },
  });
  assert.equal(rectCalls, 0);
  assert.deepEqual(desc.boundingBox, { x: 10, y: 20, width: 80, height: 30 });

  // 验证 role 使用合法 CSS 选择器 [role="button"]
  queries.length = 0;
  const plainBtn: any = {
    tagName: "BUTTON",
    id: "",
    classList: [],
    attributes: [],
    textContent: "Click",
    ownerDocument: { defaultView: null },
    getRootNode: () => root,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 50, height: 20 }),
  };
  const roleLocs = buildLocators(plainBtn, "safe");
  const roleLoc = roleLocs.find((l) => l.kind === "role");
  assert.ok(roleLoc);
  assert.equal(roleLoc.expression, '[role="button"]');
  assert.equal(roleLoc.matchCount, 1);
  assert.ok(queries.includes('[role="button"]'));
});
