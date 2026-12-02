import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  ExpectedCaptureCard,
  getAutoSkipRemainingSeconds,
} from "../../src/entrypoints/content/collector/expected-capture-card.ts";

test("速记卡倒计时向上取整并在到期后归零", () => {
  const deadline = 15_000;

  assert.equal(getAutoSkipRemainingSeconds(deadline, 0), 15);
  assert.equal(getAutoSkipRemainingSeconds(deadline, 1), 15);
  assert.equal(getAutoSkipRemainingSeconds(deadline, 1_001), 14);
  assert.equal(getAutoSkipRemainingSeconds(deadline, 15_000), 0);
  assert.equal(getAutoSkipRemainingSeconds(deadline, 16_000), 0);
});

test("速记卡倒计时文案已覆盖中英文 locale", () => {
  for (const locale of ["zh_CN", "en"] as const) {
    const messages = JSON.parse(
      readFileSync(
        resolve(process.cwd(), `src/_locales/${locale}/messages.json`),
        "utf8"
      )
    );
    assert.ok(messages.expectedAutoSkipCountdown?.message);
  }
});

test("历史搜索在查询前经由 300ms 防抖状态", () => {
  const popupApp = readFileSync(
    resolve(process.cwd(), "src/popup/PopupApp.tsx"),
    "utf8"
  );

  assert.match(popupApp, /const HISTORY_SEARCH_DEBOUNCE_MS = 300/);
  assert.match(popupApp, /setDebouncedSearchQuery\(searchQuery\)/);
  assert.match(popupApp, /refreshHistory\(debouncedSearchQuery\)/);
});

// ─── 轻量 DOM mock（node 环境无 jsdom，沿用 recording-widget 测试的手写 mock 模式）───

type Handler = (event: any) => void;

function createElementMock(tag: string, created: any[]) {
  const el = {
    tagName: tag.toUpperCase(),
    style: {},
    attrs: {} as Record<string, string>,
    children: [] as any[],
    listeners: {} as Record<string, Handler[]>,
    value: "",
    placeholder: "",
    textContent: "",
    title: "",
    type: "",
    _id: "",
    get id() {
      return this._id;
    },
    set id(val: string) {
      this._id = val;
      this.attrs["id"] = val;
    },
    offsetWidth: undefined as number | undefined,
    offsetHeight: undefined as number | undefined,
    setAttribute(name: string, value: string) {
      this.attrs[name] = value;
    },
    addEventListener(type: string, fn: Handler) {
      (this.listeners[type] ||= []).push(fn);
    },
    removeEventListener(type: string, fn: Handler) {
      this.listeners[type] = (this.listeners[type] || []).filter(
        (f) => f !== fn
      );
    },
    append(...kids: any[]) {
      kids.forEach((k) => this.children.push(k));
    },
    appendChild(kid: any) {
      this.children.push(kid);
      return kid;
    },
    remove() {},
    focus() {},
    contains(child: any) {
      if (child === this) return true;
      return this.children.some(
        (c) => c === child || (c.contains && c.contains(child))
      );
    },
    click() {
      (this.listeners["click"] || []).forEach((fn) =>
        fn({ stopPropagation() {}, preventDefault() {} })
      );
    },
  };
  created.push(el);
  return el;
}

function createDomMock() {
  const created: any[] = [];
  const windowListeners: Record<string, Handler[]> = {};
  const document = {
    createElement: (tag: string) => createElementMock(tag, created),
    documentElement: { appendChild() {} },
    body: {},
  };
  const window = {
    innerWidth: undefined as number | undefined,
    innerHeight: undefined as number | undefined,
    windowListeners,
    addEventListener(type: string, fn: Handler) {
      (windowListeners[type] ||= []).push(fn);
    },
    removeEventListener(type: string, fn: Handler) {
      windowListeners[type] = (windowListeners[type] || []).filter(
        (f) => f !== fn
      );
    },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
  };
  return {
    created,
    document,
    window,
    windowListeners,
    dispatchKey(key: string) {
      (windowListeners["keydown"] || []).forEach((fn) =>
        fn({ key, preventDefault() {}, stopPropagation() {} })
      );
    },
    findByAttr(name: string, value: string) {
      return created.find((el) => el.attrs && el.attrs[name] === value);
    },
  };
}

function openCard(
  deps: {
    onSubmit?: (expected: any) => void;
    onSkip?: () => void;
    onCancel?: () => void;
  } = {}
) {
  const dom = createDomMock();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  const calls = { onSubmit: 0, onSkip: 0, onCancel: 0 };
  const card = new ExpectedCaptureCard({
    onSubmit: (expected) => {
      calls.onSubmit += 1;
      deps.onSubmit?.(expected);
    },
    onSkip: () => {
      calls.onSkip += 1;
      deps.onSkip?.();
    },
    onCancel: () => {
      calls.onCancel += 1;
      deps.onCancel?.();
    },
  });
  card.open();
  return {
    dom,
    card,
    calls,
    restore() {
      card.close();
      (globalThis as any).document = prevDocument;
      (globalThis as any).window = prevWindow;
    },
  };
}

test("速记卡：Escape 取消整条标记流程（onCancel），而非跳过进入选择（onSkip）", () => {
  const ctx = openCard();
  try {
    ctx.dom.dispatchKey("Escape");
    assert.equal(ctx.calls.onCancel, 1, "Escape 应触发 onCancel");
    assert.equal(ctx.calls.onSkip, 0, "Escape 不应触发 onSkip");
    assert.equal(ctx.calls.onSubmit, 0, "Escape 不应触发 onSubmit");
    assert.equal(ctx.card.isOpen, false, "取消后卡片应关闭");
  } finally {
    ctx.restore();
  }
});

test("速记卡：取消后再次按 Escape 不会重复触发", () => {
  const ctx = openCard();
  try {
    ctx.dom.dispatchKey("Escape");
    ctx.dom.dispatchKey("Escape");
    assert.equal(ctx.calls.onCancel, 1, "submitted 守卫应阻止重复取消");
  } finally {
    ctx.restore();
  }
});

test("速记卡：Enter 提交路径不回归（有输入时 onSubmit）", () => {
  const ctx = openCard();
  try {
    const input = ctx.dom.findByAttr("data-expected-input", "true");
    assert.ok(input, "应存在期望输入框");
    input.value = "用户输入的期望";
    ctx.dom.dispatchKey("Enter");
    assert.equal(ctx.calls.onSubmit, 1);
    assert.equal(ctx.calls.onSkip, 0);
    assert.equal(ctx.calls.onCancel, 0);
  } finally {
    ctx.restore();
  }
});

test("速记卡：跳过按钮路径不回归（onSkip）", () => {
  const ctx = openCard();
  try {
    const skipBtn = ctx.dom.findByAttr("data-expected-skip", "true");
    assert.ok(skipBtn, "应存在跳过按钮");
    skipBtn.click();
    assert.equal(ctx.calls.onSkip, 1);
    assert.equal(ctx.calls.onCancel, 0);
    assert.equal(ctx.calls.onSubmit, 0);
  } finally {
    ctx.restore();
  }
});

test("速记卡：确认按钮路径不回归（有输入时 onSubmit）", () => {
  const ctx = openCard();
  try {
    const input = ctx.dom.findByAttr("data-expected-input", "true");
    input.value = "确认的期望";
    const confirmBtn = ctx.dom.findByAttr("data-expected-confirm", "true");
    assert.ok(confirmBtn, "应存在确认按钮");
    confirmBtn.click();
    assert.equal(ctx.calls.onSubmit, 1);
    assert.equal(ctx.calls.onSkip, 0);
    assert.equal(ctx.calls.onCancel, 0);
  } finally {
    ctx.restore();
  }
});

test("速记卡：interaction-collector 为速记卡接线了 onCancel", () => {
  const source = [
    readFileSync(
      resolve(
        process.cwd(),
        "src/entrypoints/content/interaction-collector.ts"
      ),
      "utf8"
    ),
    readFileSync(
      resolve(
        process.cwd(),
        "src/entrypoints/content/collector/issue-flow-coordinator.ts"
      ),
      "utf8"
    ),
  ].join("\n");
  assert.match(
    source,
    /onCancel\(\)\s*\{[\s\S]*?widget\.setIssueSelecting\(false\)/,
    "collector 应通过 onCancel 复位标记按钮且不进入选择"
  );
});

test("速记卡：在视窗黄金分割处居中弹出，避免与录制挂件重叠遮挡", () => {
  const cardSource = readFileSync(
    resolve(
      process.cwd(),
      "src/entrypoints/content/collector/expected-capture-card.ts"
    ),
    "utf8"
  );
  assert.match(
    cardSource,
    /top:\s*["']clamp\(72px,\s*22vh,\s*180px\)["']/,
    "速记卡应在黄金分割视线处定位"
  );
  assert.match(cardSource, /left:\s*["']50%["']/, "速记卡应水平居中");
  assert.match(
    cardSource,
    /transform:\s*["']translateX\(-50%\)["']/,
    "速记卡应通过 transform 水平居中"
  );
});

test("速记卡：焦点隔离与防劫持屏障（阻止外部模态夺焦并阻断事件外溢）", () => {
  const ctx = openCard();
  try {
    const input = ctx.dom.findByAttr("data-expected-input", "true");
    assert.ok(input, "应存在期望输入框");

    // 1. 卡片内部聚焦时，阻止向 document/宿主外溢
    let stoppedImmediate = false;
    let preventedDefault = false;
    const innerFocusEvent = {
      target: input,
      stopImmediatePropagation: () => {
        stoppedImmediate = true;
      },
      preventDefault: () => {
        preventedDefault = true;
      },
    };
    const focusinListeners =
      (ctx.dom.window as any).windowListeners?.["focusin"] || [];
    // 验证捕获监听器已注册
    assert.ok(focusinListeners.length > 0, "应注册 window focusin 捕获监听器");
    focusinListeners[0](innerFocusEvent);
    assert.equal(
      stoppedImmediate,
      true,
      "卡片内部聚焦应阻断事件传播以屏蔽宿主 focus trap"
    );

    // 2. 外部元素（宿主页面弹窗等）企图抢夺焦点时，拦截并拉回卡片输入框
    let hostInputFocused = false;
    input.focus = () => {
      hostInputFocused = true;
    };
    stoppedImmediate = false;
    preventedDefault = false;
    const externalTarget = {
      tagName: "BUTTON",
      nodeType: 1,
    };
    Object.setPrototypeOf(
      externalTarget,
      (globalThis as any).HTMLElement?.prototype || {}
    );
    const externalFocusEvent = {
      target: externalTarget,
      stopImmediatePropagation: () => {
        stoppedImmediate = true;
      },
      preventDefault: () => {
        preventedDefault = true;
      },
    };
    focusinListeners[0](externalFocusEvent);
    assert.equal(stoppedImmediate, true, "外部抢焦时应阻断事件传播");
    assert.equal(preventedDefault, true, "外部抢焦时应阻止默认行为");
    assert.equal(hostInputFocused, true, "外部抢焦时应将焦点拉回速记卡输入框");

    // 3. 输入框键盘与指针事件阻断宿主冒泡
    let inputKeydownStopped = false;
    input.listeners["keydown"]?.[0]?.({
      key: "a",
      stopPropagation: () => {
        inputKeydownStopped = true;
      },
    });
    assert.equal(inputKeydownStopped, true, "按键事件应阻止向宿主冒泡");

    let inputMousedownStopped = false;
    input.listeners["mousedown"]?.[0]?.({
      stopPropagation: () => {
        inputMousedownStopped = true;
      },
    });
    assert.equal(inputMousedownStopped, true, "鼠标事件应阻止向宿主冒泡");
  } finally {
    ctx.restore();
  }
});

test("速记卡：矮屏兜底（maxHeight 与 overflowY）与极矮视口收紧 top 防底部溢出", () => {
  const dom = createDomMock();
  dom.window.innerHeight = 375; // 仿真横屏或极矮视口
  dom.window.innerWidth = 667;
  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;

  try {
    const card = new ExpectedCaptureCard({
      onSubmit: () => {},
      onSkip: () => {},
      onCancel: () => {},
    });
    card.open();

    const root = dom.findByAttr("id", "__wbr_expected_card__");
    assert.ok(root, "应成功创建速记卡根元素");
    assert.equal(
      root.style.maxHeight,
      "calc(100vh - 32px)",
      "速记卡应具备 maxHeight 兜底"
    );
    assert.equal(
      root.style.overflowY,
      "auto",
      "速记卡应具备 overflowY: auto 滚动保护"
    );
    assert.equal(
      root.style.top,
      "16px",
      "极矮视口 (vh <= 420) 下 top 应收紧为 16px 避免底部溢出"
    );

    // 模拟 resize 到常规桌面大屏 (vh = 800)
    dom.window.innerHeight = 800;
    dom.windowListeners["resize"]?.[0]?.({});
    assert.equal(
      root.style.top,
      "clamp(72px, 22vh, 180px)",
      "恢复常规大屏后 top 应还原为黄金视线 clamp"
    );

    card.close();
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
  }
});
