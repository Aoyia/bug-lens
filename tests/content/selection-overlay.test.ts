import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { t, type I18nBundle } from "../../src/shared/i18n.ts";

const SOURCE = resolve(
  process.cwd(),
  "src/entrypoints/content/collector/selection-overlay.ts"
);

function loadDict(locale: "zh_CN" | "en") {
  return JSON.parse(
    readFileSync(
      resolve(process.cwd(), `src/_locales/${locale}/messages.json`),
      "utf8"
    )
  ) as Record<string, { message: string }>;
}

test("selection-overlay 的本地化键在 en 与 zh_CN 字典中均存在且非空", () => {
  for (const locale of ["zh_CN", "en"] as const) {
    const dict = loadDict(locale);
    for (const key of [
      "removeSelectionMark",
      "issueSceneCaptureFailed",
      "selectionModePick",
      "selectionModeScroll",
      "selectionMoveTop",
      "selectionMoveBottom",
      "selectionDragHintDesktop",
      "selectionDragHintMobile",
      "selectionDragHintDismiss",
    ]) {
      assert.ok(dict[key], `${locale} 缺少 ${key}`);
      assert.ok(
        dict[key].message.trim().length > 0,
        `${locale} 的 ${key} 文案为空`
      );
    }
  }
});

test("selection-overlay 不再包含硬编码中文用户可见文案", () => {
  const source = readFileSync(SOURCE, "utf8");
  assert.ok(!source.includes("移除该标记"), "移除按钮 tooltip 应走 i18n");
  assert.ok(!source.includes("问题现场采集失败"), "采集失败弹窗应走 i18n");
  assert.ok(!source.includes('"未知错误"'), "未知错误应复用 unknownError 键");
});

test("i18n: 注入 zh_CN 字典时移除标记 tooltip 渲染为中文", () => {
  const bundle: I18nBundle = {
    locale: "zh-CN",
    dict: {
      removeSelectionMark: { message: "移除该标记" },
      issueSceneCaptureFailed: { message: "问题现场采集失败：$ERROR$" },
    },
  };
  const prev = globalThis.window;
  (globalThis as any).window = { __WEB_BUG_REPORT_I18N__: bundle };
  try {
    assert.equal(t("removeSelectionMark"), "移除该标记");
    assert.equal(
      t("issueSceneCaptureFailed", ["timeout"]),
      "问题现场采集失败：timeout"
    );
  } finally {
    (globalThis as any).window = prev;
  }
});

test("i18n: 注入 en 字典时移除标记 tooltip 渲染为英文", () => {
  const bundle: I18nBundle = {
    locale: "en-US",
    dict: {
      removeSelectionMark: { message: "Remove this mark" },
      issueSceneCaptureFailed: {
        message: "Issue scene capture failed: $ERROR$",
      },
    },
  };
  const prev = globalThis.window;
  (globalThis as any).window = { __WEB_BUG_REPORT_I18N__: bundle };
  try {
    assert.equal(t("removeSelectionMark"), "Remove this mark");
    assert.equal(
      t("issueSceneCaptureFailed", ["boom"]),
      "Issue scene capture failed: boom"
    );
  } finally {
    (globalThis as any).window = prev;
  }
});

test("selection-overlay 采集失败路径不再使用阻塞式原生 alert()", () => {
  const source = readFileSync(SOURCE, "utf8");
  assert.ok(
    !source.includes("alert("),
    "采集失败反馈应走扩展自身非阻塞 Toast，而非阻塞页面的原生 alert()"
  );
});

test("selection-overlay 采集失败路径通过 onError 依赖上报错误", () => {
  const source = readFileSync(SOURCE, "utf8");
  assert.match(
    source,
    /this\.deps\.onError\(\s*t\(\s*"issueSceneCaptureFailed"/,
    "失败分支应调用注入的 onError 回调并携带本地化错误文案"
  );
});

test("interaction-collector 为选区采集失败接线了非阻塞 error 音色 Toast", () => {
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
    /onError:\s*\(message\)\s*=>\s*\{?[\s\S]*?widget\.showToast\(\s*message,\s*5_?500,\s*"error"\s*\)/,
    "选区失败应复用导出失败的 error 音色 Toast 模式，而非原生对话框"
  );
});

function createMockHarness(viewportWidth = 1024, viewportHeight = 768) {
  const created: any[] = [];
  const windowListeners: Record<string, Function[]> = {};
  const sentMessages: any[] = [];
  const storageData: Record<string, any> = {};

  class MockElement {}
  class MockHTMLElement extends MockElement {}

  function makeMockEl(tag: string) {
    const attrMap: Record<string, string> = {};
    let clientRect = {
      x: 20,
      y: 120,
      left: 20,
      top: 120,
      width: 120,
      height: 40,
      right: 140,
      bottom: 160,
    };

    const el: any = Object.assign(new MockElement(), {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      style: {} as Record<string, string>,
      children: [] as any[],
      listeners: {} as Record<string, Function[]>,
      textContent: "",
      title: "",
      classList: {
        [Symbol.iterator]: function* () {},
        contains: (c: string) => el.className.includes(c),
      },
      attributes: [] as Array<{ name: string; value: string }>,
      parentElement: null as any,
      ownerDocument: null as any,
      append(...kids: any[]) {
        kids.forEach((k) => {
          k.parentElement = this;
          this.children.push(k);
        });
      },
      appendChild(kid: any) {
        kid.parentElement = this;
        this.children.push(kid);
        return kid;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter(
            (c: any) => c !== this
          );
        }
      },
      closest() {
        return null;
      },
      matches() {
        return false;
      },
      getRootNode() {
        return mockDocument;
      },
      getAttribute(name: string) {
        return attrMap[name] ?? null;
      },
      setAttribute(name: string, value: string) {
        attrMap[name] = String(value);
      },
      removeAttribute(name: string) {
        delete attrMap[name];
      },
      hasAttribute(name: string) {
        return name in attrMap;
      },
      setBoundingClientRect(r: any) {
        clientRect = { ...r };
      },
      getBoundingClientRect() {
        return clientRect;
      },
      attachShadow() {
        const shadow: any = {
          children: [] as any[],
          append(...kids: any[]) {
            kids.forEach((k) => this.children.push(k));
          },
          appendChild(kid: any) {
            this.children.push(kid);
            return kid;
          },
          querySelectorAll(selector: string) {
            const found: any[] = [];
            const walk = (nodes: any[]) => {
              for (const n of nodes) {
                if (selector === "div" && n.tagName === "DIV") found.push(n);
                if (n.children?.length) walk(n.children);
              }
            };
            walk(this.children);
            return found;
          },
        };
        el.shadowRoot = shadow;
        return shadow;
      },
      addEventListener(type: string, fn: Function) {
        (this.listeners[type] ||= []).push(fn);
      },
      removeEventListener(type: string, fn: Function) {
        this.listeners[type] = (this.listeners[type] || []).filter(
          (f) => f !== fn
        );
      },
    });
    created.push(el);
    return el;
  }

  const targetA = makeMockEl("button");
  targetA.textContent = "提交";
  const targetB = makeMockEl("a");
  targetB.textContent = "详情";
  let currentPointTarget: any = targetA;

  const docEl = makeMockEl("html");
  const bodyEl = makeMockEl("body");
  const mockDocument: any = {
    documentElement: docEl,
    body: bodyEl,
    createElement: (tag: string) => makeMockEl(tag),
    elementsFromPoint: () => [currentPointTarget],
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };

  const mockWindow: any = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 2,
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
    __WEB_BUG_REPORT_I18N__: {
      locale: "zh-CN",
      dict: {
        enterScreenshot: { message: "进入截图 ($1$)" },
        selectedCountHint: { message: "已选 $1$ 个元素" },
        markModeHint: { message: "点击选择元素 ($1$)" },
        selectionModePick: { message: "标记" },
        selectionModeScroll: { message: "滚页面" },
        selectionMoveTop: { message: "移至顶部" },
        selectionMoveBottom: { message: "移至底部" },
        selectionDragHintDesktop: {
          message:
            "提示：除点击元素外，可按住拖拽自由框选，选完按回车或点「进入截图」",
        },
        selectionDragHintMobile: {
          message: "提示：轻点选元素，或按住滑动框选区域，完成后点「进入截图」",
        },
        selectionDragHintDismiss: { message: "不再提示" },
        clearShort: { message: "清空" },
        cancelShort: { message: "取消" },
        removeSelectionMark: { message: "移除该标记" },
      },
    },
    addEventListener(type: string, fn: Function) {
      (windowListeners[type] ||= []).push(fn);
    },
    removeEventListener(type: string, fn: Function) {
      windowListeners[type] = (windowListeners[type] || []).filter(
        (f) => f !== fn
      );
    },
  };

  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevElement = (globalThis as any).Element;
  const prevHTMLElement = (globalThis as any).HTMLElement;
  const prevChrome = (globalThis as any).chrome;
  const prevRaf = (globalThis as any).requestAnimationFrame;
  const prevLoc = (globalThis as any).location;

  (globalThis as any).document = mockDocument;
  (globalThis as any).window = mockWindow;
  (globalThis as any).Element = MockElement;
  (globalThis as any).HTMLElement = MockHTMLElement;
  (globalThis as any).requestAnimationFrame = (fn: Function) => {
    fn();
    return 1;
  };
  (globalThis as any).location = { href: "https://example.com/" };
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async (keys: string[]) => {
          const out: Record<string, any> = {};
          for (const k of keys) {
            if (k in storageData) out[k] = storageData[k];
          }
          return out;
        },
        set: async (items: Record<string, any>) => {
          Object.assign(storageData, items);
        },
      },
    },
    runtime: {
      sendMessage: async (msg: any) => {
        sentMessages.push(msg);
        return {
          ok: true,
          scene: {
            id: "scene-1",
            page: {
              viewport: { width: viewportWidth, height: viewportHeight },
            },
            annotation: msg.payload.annotation,
          },
        };
      },
    },
  };

  const cleanup = () => {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
    (globalThis as any).Element = prevElement;
    (globalThis as any).HTMLElement = prevHTMLElement;
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).requestAnimationFrame = prevRaf;
    (globalThis as any).location = prevLoc;
  };

  return {
    mockDocument,
    mockWindow,
    windowListeners,
    sentMessages,
    storageData,
    targetA,
    targetB,
    setPointTarget: (t: any) => {
      currentPointTarget = t;
    },
    cleanup,
  };
}

test("selection-overlay: PC 桌面端 (1024×768) 100% 还原为 999px 单行胶囊，无移动端切换按钮与属性污染", async () => {
  const harness = createMockHarness(1024, 768);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");

  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-1",
        nonce: "nonce-1",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      getEditorElement: () => undefined,
      shortcutKeyText: "Option+S",
    });

    overlay.open();
    const layer = overlay.element as any;
    assert.ok(layer, "选区遮罩层应已创建");

    // PC 桌面态：不挂载移动端标记
    assert.equal(layer.getAttribute("data-wbr-mobile-mode"), null);
    assert.equal(overlay.isMobile, false);

    const shadow = layer.shadowRoot;
    const hint = shadow.children[2];

    // 验证 PC 视觉 100% 还原 35067f2 之前的单行胶囊形态
    assert.equal(hint.style.top, "18px");
    assert.equal(hint.style.bottom, "auto");
    assert.equal(hint.style.borderRadius, "999px");
    assert.equal(hint.style.gap, "12px");
    assert.equal(hint.style.whiteSpace, "nowrap");
    assert.equal(hint.style.flexWrap, "nowrap");

    const modeToggleGroup = hint.children[0];
    const statusText = hint.children[1];
    const btnGroup = hint.children[2];
    const flipBtn = btnGroup.children[3];

    // PC 端隐藏模式分段切换按钮与换位按钮
    assert.equal(modeToggleGroup.style.display, "none");
    assert.equal(statusText.style.display, "inline");
    assert.equal(flipBtn.style.display, "none");

    overlay.close();
  } finally {
    harness.cleanup();
  }
});

test("selection-overlay: 移动仿真态 (375×667) 贴底紧凑条、一键置顶换位、滚页面切换与放行滚轮", async () => {
  const harness = createMockHarness(375, 667);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");

  try {
    let completed = 0;
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-1",
        nonce: "nonce-1",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {
        completed += 1;
      },
      onCancel: () => {},
      onError: () => {},
      getEditorElement: () => undefined,
      shortcutKeyText: "Option+S",
    });

    overlay.open();
    const layer = overlay.element as any;
    assert.ok(layer, "选区遮罩层应已创建");

    // 1. 移动仿真属性标记
    assert.equal(layer.getAttribute("data-wbr-mobile-mode"), "true");
    assert.equal(overlay.isMobile, true);

    const shadow = layer.shadowRoot;
    const hint = shadow.children[2];

    // 2. 默认停靠视口底部居中，单行紧凑布局
    assert.equal(hint.style.bottom, "12px");
    assert.equal(hint.style.top, "auto");
    assert.equal(hint.style.borderRadius, "20px");
    assert.equal(hint.style.maxWidth, "calc(100vw - 16px)");
    assert.equal(hint.style.whiteSpace, "nowrap");
    assert.equal(hint.style.flexWrap, "nowrap");

    const modeToggleGroup = hint.children[0];
    const statusText = hint.children[1];
    const btnGroup = hint.children[2];

    const pickBtn = modeToggleGroup.children[0];
    const scrollBtn = modeToggleGroup.children[1];
    const finishBtn = btnGroup.children[0];
    const flipBtn = btnGroup.children[3];

    assert.equal(modeToggleGroup.style.display, "flex");
    assert.equal(statusText.style.display, "none");
    assert.equal(flipBtn.style.display, "inline-flex");
    assert.equal(flipBtn.title, "移至顶部");

    // 3. 一键上下换位测试
    flipBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(hint.style.top, "12px");
    assert.equal(hint.style.bottom, "auto");
    assert.equal(flipBtn.title, "移至底部");

    flipBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(hint.style.bottom, "12px");
    assert.equal(hint.style.top, "auto");
    assert.equal(flipBtn.title, "移至顶部");

    // 4. 模式切换：选元素 vs 滚页面
    assert.equal(overlay.selectionMode, "pick");
    assert.equal(layer.style.pointerEvents, "auto");

    // 点击「滚页面」：遮罩 pointerEvents 设为 none，控制条保留 auto
    scrollBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(overlay.selectionMode, "scroll");
    assert.equal(layer.style.pointerEvents, "none");
    assert.equal(hint.style.pointerEvents, "auto");

    // 点击「选元素」：遮罩恢复 auto
    pickBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(overlay.selectionMode, "pick");
    assert.equal(layer.style.pointerEvents, "auto");

    // 5. 模拟触控点击落点与删除热区
    layer.listeners["pointerdown"]?.[0]?.({ stopPropagation() {} });
    layer.listeners["click"]?.[0]?.({
      button: 0,
      clientX: 50,
      clientY: 140,
      preventDefault() {},
      stopPropagation() {},
    });

    const boxesContainer = shadow.children[1];
    assert.equal(boxesContainer.children.length, 1);
    const boxEl = boxesContainer.children[0];
    const removeBtn = boxEl.children[0];
    assert.equal(removeBtn.className, "wbr-selection-remove-btn");

    // 验证框体本身始终 pointerEvents="none" 不遮挡下层选区，删除按钮在滚页面模式下关闭交互、切回 pick 恢复
    assert.equal(boxEl.style.pointerEvents, "none");
    assert.equal(removeBtn.style.pointerEvents, "auto");
    scrollBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(boxEl.style.pointerEvents, "none");
    assert.equal(removeBtn.style.pointerEvents, "none");
    pickBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(boxEl.style.pointerEvents, "none");
    assert.equal(removeBtn.style.pointerEvents, "auto");

    // 6. 验证 window scroll 实时重绘已选框（且不被 Math.max(0) 钉死在顶部）
    harness.targetA.setBoundingClientRect({
      x: 20,
      y: 50,
      left: 20,
      top: 50,
      width: 120,
      height: 40,
      right: 140,
      bottom: 90,
    });
    harness.windowListeners["scroll"]?.[0]?.();
    assert.equal(boxEl.style.top, "47px"); // 50 - padY(3)
    assert.equal(boxEl.style.display, "block");

    // 向上滚出部分视口：top 为负值，不应被强制 clamp 到 0
    harness.targetA.setBoundingClientRect({
      x: 20,
      y: -10,
      left: 20,
      top: -10,
      width: 120,
      height: 40,
      right: 140,
      bottom: 30,
    });
    harness.windowListeners["scroll"]?.[0]?.();
    assert.equal(boxEl.style.top, "-13px"); // -10 - 3, 允许自然滚出顶部
    assert.equal(boxEl.style.display, "block");

    // 完全滚出视口：display 应变为 none，彻底不挡视口顶栏 Header
    harness.targetA.setBoundingClientRect({
      x: 20,
      y: -200,
      left: 20,
      top: -200,
      width: 120,
      height: 40,
      right: 140,
      bottom: -160,
    });
    harness.windowListeners["scroll"]?.[0]?.();
    assert.equal(boxEl.style.display, "none");

    // 重新滚回视口：恢复 display: block
    harness.targetA.setBoundingClientRect({
      x: 20,
      y: 100,
      left: 20,
      top: 100,
      width: 120,
      height: 40,
      right: 140,
      bottom: 140,
    });
    harness.windowListeners["scroll"]?.[0]?.();
    assert.equal(boxEl.style.display, "block");
    assert.equal(boxEl.style.top, "97px");

    // 7. 触控选中第二个目标并完成截图
    harness.setPointTarget(harness.targetB);
    layer.listeners["pointerdown"]?.[0]?.({ stopPropagation() {} });
    layer.listeners["click"]?.[0]?.({
      button: 0,
      clientX: 80,
      clientY: 140,
      preventDefault() {},
      stopPropagation() {},
    });

    assert.ok(finishBtn.textContent.includes("2"));
    finishBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(harness.sentMessages.length, 1);
    assert.equal(harness.sentMessages[0].payload.targets.length, 2);
    assert.equal(completed, 1);
  } finally {
    harness.cleanup();
  }
});

test("scroll-lock: 支持 allowWheel、allowTouchMove 以及 pause/resume/update 动态控制", async () => {
  const { lockViewportScroll } =
    await import("../../src/shared/dom/scroll-lock.ts");

  const listeners: Record<string, Function[]> = {};
  const mockWin: any = {
    addEventListener(type: string, fn: Function) {
      (listeners[type] ||= []).push(fn);
    },
    removeEventListener(type: string, fn: Function) {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
  };

  const prevWin = (globalThis as any).window;
  (globalThis as any).window = mockWin;

  try {
    // 1. 默认锁定：wheel 与 touchmove 均应 preventDefault
    const ctrl = lockViewportScroll({ lockOverflow: false });

    let wheelPrevented = false;
    listeners["wheel"]?.[0]?.({
      type: "wheel",
      preventDefault: () => {
        wheelPrevented = true;
      },
      stopPropagation: () => {},
    });
    assert.equal(wheelPrevented, true);

    let touchPrevented = false;
    listeners["touchmove"]?.[0]?.({
      type: "touchmove",
      preventDefault: () => {
        touchPrevented = true;
      },
      stopPropagation: () => {},
    });
    assert.equal(touchPrevented, true);

    // 2. update 允许 wheel 放行
    ctrl.update({ allowWheel: true });
    wheelPrevented = false;
    listeners["wheel"]?.[0]?.({
      type: "wheel",
      preventDefault: () => {
        wheelPrevented = true;
      },
      stopPropagation: () => {},
    });
    assert.equal(wheelPrevented, false, "allowWheel: true 时应放行 wheel");

    // 3. pause 暂停锁定：touchmove 也放行
    ctrl.pause();
    touchPrevented = false;
    listeners["touchmove"]?.[0]?.({
      type: "touchmove",
      preventDefault: () => {
        touchPrevented = true;
      },
      stopPropagation: () => {},
    });
    assert.equal(touchPrevented, false, "pause 状态下应放行所有滚动事件");

    // 4. resume 恢复锁定
    ctrl.resume();
    touchPrevented = false;
    listeners["touchmove"]?.[0]?.({
      type: "touchmove",
      preventDefault: () => {
        touchPrevented = true;
      },
      stopPropagation: () => {},
    });
    assert.equal(touchPrevented, true, "resume 状态下恢复拦截 touchmove");

    // 5. release 完全解绑
    ctrl.release();
    assert.equal(listeners["wheel"]?.length, 0);
    assert.equal(listeners["touchmove"]?.length, 0);
  } finally {
    (globalThis as any).window = prevWin;
  }
});

test("selection-overlay: 删除按钮样式包含 34×34px 扩展触控热区并支持点击移除", async () => {
  const harness = createMockHarness(375, 667);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");

  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-1",
        nonce: "nonce-1",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      getEditorElement: () => undefined,
      shortcutKeyText: "Option+S",
    });

    overlay.open();
    const layer = overlay.element as any;
    const shadow = layer.shadowRoot;

    // 验证注入的 style 标签
    const styleEl = shadow.children[3];
    assert.ok(styleEl, "shadow 中应注入样式表");
    assert.ok(
      styleEl.textContent.includes(".wbr-selection-remove-btn::after"),
      "应包含删除按钮 ::after 伪元素样式"
    );
    assert.ok(
      styleEl.textContent.includes("inset: -8px"),
      "删除按钮 ::after 应设 inset: -8px 以扩展 34×34px 触控热区"
    );

    // 选中一个元素
    layer.listeners["pointerdown"]?.[0]?.({ stopPropagation() {} });
    layer.listeners["click"]?.[0]?.({
      button: 0,
      clientX: 50,
      clientY: 140,
      preventDefault() {},
      stopPropagation() {},
    });

    const boxesContainer = shadow.children[1];
    assert.equal(boxesContainer.children.length, 1);
    const boxEl = boxesContainer.children[0];
    const removeBtn = boxEl.children[0];

    // 点击删除按钮移除该元素
    removeBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(boxesContainer.children.length, 0);

    overlay.close();
  } finally {
    harness.cleanup();
  }
});

test("selection-overlay: 动态视口变更时 (PC <-> Mobile) 自适应切换形态与滚动锁定策略", async () => {
  const harness = createMockHarness(1024, 768);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");

  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-1",
        nonce: "nonce-1",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      getEditorElement: () => undefined,
      shortcutKeyText: "Option+S",
    });

    overlay.open();
    const layer = overlay.element as any;
    assert.equal(overlay.isMobile, false);

    const shadow = layer.shadowRoot;
    const hint = shadow.children[2];
    assert.equal(hint.style.borderRadius, "999px");
    assert.equal(hint.style.top, "18px");

    // 模拟视口缩小到 375 移动仿真模式
    harness.mockWindow.innerWidth = 375;
    harness.mockWindow.innerHeight = 667;
    harness.windowListeners["resize"]?.[0]?.();

    assert.equal(overlay.isMobile, true);
    assert.equal(layer.getAttribute("data-wbr-mobile-mode"), "true");
    assert.equal(hint.style.borderRadius, "20px");
    assert.equal(hint.style.bottom, "12px");
    assert.equal(hint.style.top, "auto");
    assert.equal(hint.style.overflowX, "auto");
    assert.equal(hint.style.scrollbarWidth, "none");

    // 移动态切入滚页面模式
    const modeToggleGroup = hint.children[0];
    const scrollBtn = modeToggleGroup.children[1];
    scrollBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(overlay.selectionMode, "scroll");
    assert.equal(layer.style.pointerEvents, "none");

    // 模拟视口恢复到 1024 桌面模式：必须强制重置为 pick 模式并恢复指针事件与 overflow
    harness.mockWindow.innerWidth = 1024;
    harness.mockWindow.innerHeight = 768;
    harness.windowListeners["resize"]?.[0]?.();

    assert.equal(overlay.isMobile, false);
    assert.equal(
      overlay.selectionMode,
      "pick",
      "切回 PC 端必须重置为 pick 模式"
    );
    assert.equal(
      layer.style.pointerEvents,
      "auto",
      "切回 PC 端必须恢复指针事件"
    );
    assert.equal(layer.getAttribute("data-wbr-mobile-mode"), null);
    assert.equal(hint.style.borderRadius, "999px");
    assert.equal(hint.style.top, "18px");
    assert.equal(hint.style.bottom, "auto");
    assert.equal(hint.style.overflowX, "visible");

    overlay.close();
  } finally {
    harness.cleanup();
  }
});

test("region-target-resolver: 正/反向归一化、边界钳制、5px/10px 阈值与 LCA 锚点解析", async () => {
  const {
    DRAG_THRESHOLD_PX,
    MIN_REGION_SIZE_PX,
    buildRegionTargetSnapshot,
    isDragExceededThreshold,
    isValidRegionRect,
    normalizeDragRect,
    resolveRegionAnchorElement,
  } =
    await import("../../src/entrypoints/content/collector/region-target-resolver.ts");

  assert.equal(DRAG_THRESHOLD_PX, 5);
  assert.equal(MIN_REGION_SIZE_PX, 10);
  assert.equal(
    isDragExceededThreshold({ x: 100, y: 100 }, { x: 104, y: 104 }),
    false
  );
  assert.equal(
    isDragExceededThreshold({ x: 100, y: 100 }, { x: 105, y: 100 }),
    true
  );

  // 反向拖拽且超出视口边界时自动归一化并钳制
  const rect = normalizeDragRect(
    { x: 420, y: 310 },
    { x: -20, y: 120 },
    { width: 400, height: 300 }
  );
  assert.deepEqual(rect, { left: 0, top: 120, width: 400, height: 180 });
  assert.equal(isValidRegionRect(rect), true);
  assert.equal(
    isValidRegionRect({ left: 10, top: 10, width: 9, height: 24 }),
    false
  );

  // 五点采样 LCA 与空区域兜底
  const container: any = {
    tagName: "DIV",
    id: "card",
    classList: [],
    parentElement: null,
    getAttribute: () => null,
    getBoundingClientRect: () => ({
      left: 50,
      top: 50,
      width: 300,
      height: 200,
    }),
    contains: (node: any) => node === childA || node === childB,
  };
  const childA: any = {
    tagName: "SPAN",
    id: "",
    classList: [],
    parentElement: container,
    getAttribute: () => null,
    getBoundingClientRect: () => ({
      left: 80,
      top: 80,
      width: 60,
      height: 30,
    }),
    contains: () => false,
  };
  const childB: any = {
    tagName: "BUTTON",
    id: "",
    classList: [],
    parentElement: container,
    getAttribute: () => null,
    getBoundingClientRect: () => ({
      left: 180,
      top: 140,
      width: 80,
      height: 40,
    }),
    contains: () => false,
  };
  const fallbackBody: any = {
    tagName: "BODY",
    id: "",
    classList: [],
    parentElement: null,
    getAttribute: () => null,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
    }),
  };

  const multiAnchor = resolveRegionAnchorElement(
    { left: 60, top: 60, width: 220, height: 140 },
    (x, y) => (x < 170 && y < 130 ? childA : childB),
    fallbackBody
  );
  assert.equal(multiAnchor, container, "多元素命中应解析为最小公共祖先");

  const emptyAnchor = resolveRegionAnchorElement(
    { left: 60, top: 60, width: 120, height: 80 },
    () => fallbackBody,
    fallbackBody
  );
  assert.equal(emptyAnchor, fallbackBody, "仅命中退化根元素时应回退至 body");

  // 快照组装：保留锚点特征同时将 boundingBox 覆写为手拉矩形并标 selectionKind: "region"
  const harness = createMockHarness(1024, 768);
  try {
    const snap = buildRegionTargetSnapshot(
      { left: 100, top: 150, width: 240, height: 90 },
      harness.targetA,
      "safe"
    );
    assert.equal(snap.selectionKind, "region");
    assert.equal(snap.element.tagName, "button");
    assert.deepEqual(snap.element.boundingBox, {
      x: 100,
      y: 150,
      width: 240,
      height: 90,
    });

    const noAnchorSnap = buildRegionTargetSnapshot(
      { left: 12, top: 34, width: 56, height: 78 },
      undefined,
      "safe"
    );
    assert.equal(noAnchorSnap.selectionKind, "region");
    assert.equal(noAnchorSnap.element.tagName, "region");
    assert.deepEqual(noAnchorSnap.element.boundingBox, {
      x: 12,
      y: 34,
      width: 56,
      height: 78,
    });
  } finally {
    harness.cleanup();
  }
});

test("selection-overlay: 拖拽自由框选、后置 click 抑制、误拖忽略与实时尺寸角标", async () => {
  const harness = createMockHarness(1000, 800);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");

  const dispatchWindow = (type: string, event: any) => {
    for (const fn of [...(harness.windowListeners[type] || [])]) {
      fn(event);
    }
  };

  try {
    let completed = 0;
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-drag",
        nonce: "nonce-drag",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {
        completed += 1;
      },
      onCancel: () => {},
      onError: () => {},
      getEditorElement: () => undefined,
      shortcutKeyText: "Option+S",
    });

    overlay.open();
    const layer = overlay.element as any;
    const shadow = layer.shadowRoot;
    const boxesContainer = shadow.children[1];
    const hint = shadow.children[2];
    const dragPreviewBox = shadow.children[4];
    const dragSizeBadge = dragPreviewBox.children[0];

    // 1. 误拖：位移达到 5px 但最终宽高 < 10px（回拉缩到 8x8）→ 静默忽略且抑制紧随 click
    layer.listeners["pointerdown"]?.[0]?.({
      button: 0,
      pointerId: 1,
      clientX: 200,
      clientY: 200,
      stopPropagation() {},
    });
    dispatchWindow("pointermove", { clientX: 240, clientY: 240 });
    assert.equal(dragPreviewBox.style.display, "block");
    assert.equal(dragSizeBadge.textContent, "40 × 40");
    dispatchWindow("pointerup", { clientX: 208, clientY: 208 });
    assert.equal(dragPreviewBox.style.display, "none");
    assert.equal(boxesContainer.children.length, 0);

    // 紧随的原生 click 必须被抑制，不能误添加 DOM 元素
    layer.listeners["click"]?.[0]?.({
      button: 0,
      clientX: 208,
      clientY: 208,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(boxesContainer.children.length, 0);

    // 2. 有效反向拖拽：(400, 300) -> (100, 120) 生成 300×180 区域框
    layer.listeners["pointerdown"]?.[0]?.({
      button: 0,
      pointerId: 2,
      clientX: 400,
      clientY: 300,
      stopPropagation() {},
    });
    dispatchWindow("pointermove", { clientX: 100, clientY: 120 });
    assert.equal(dragPreviewBox.style.left, "100px");
    assert.equal(dragPreviewBox.style.top, "120px");
    assert.equal(dragSizeBadge.textContent, "300 × 180");
    dispatchWindow("pointerup", { clientX: 100, clientY: 120 });
    layer.listeners["click"]?.[0]?.({
      button: 0,
      clientX: 100,
      clientY: 120,
      preventDefault() {},
      stopPropagation() {},
    });

    assert.equal(boxesContainer.children.length, 1);
    const regionBoxEl = boxesContainer.children[0];
    assert.equal(regionBoxEl.style.left, "100px");
    assert.equal(regionBoxEl.style.top, "120px");
    assert.equal(regionBoxEl.style.width, "300px");
    assert.equal(regionBoxEl.style.height, "180px");

    // 3. 回车或点击完成提交，校验发出的 target 与 targetBox
    const finishBtn = hint.children[2].children[0];
    finishBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(completed, 1);
    assert.equal(harness.sentMessages.length, 1);
    const payload = harness.sentMessages[0].payload;
    assert.equal(payload.target.selectionKind, "region");
    assert.deepEqual(payload.target.element.boundingBox, {
      x: 100,
      y: 120,
      width: 300,
      height: 180,
    });
    assert.deepEqual(payload.annotation.targetBox, {
      xRatio: 0.1,
      yRatio: 0.15,
      widthRatio: 0.3,
      heightRatio: 0.225,
    });
  } finally {
    harness.cleanup();
  }
});

test("selection-overlay: 混选 DOM + 自由框、滚动同步、移动端 scroll 隔离与 Esc 清理", async () => {
  const harness = createMockHarness(375, 667);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");
  const { sanitizeIssueScene } =
    await import("../../src/domain/privacy-policy.ts");

  const dispatchWindow = (type: string, event: any) => {
    for (const fn of [...(harness.windowListeners[type] || [])]) {
      fn(event);
    }
  };

  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-mix",
        nonce: "nonce-mix",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      getEditorElement: () => undefined,
      shortcutKeyText: "Option+S",
    });

    overlay.open();
    const layer = overlay.element as any;
    const shadow = layer.shadowRoot;
    const boxesContainer = shadow.children[1];
    const hint = shadow.children[2];
    const modeToggleGroup = hint.children[0];
    const pickBtn = modeToggleGroup.children[0];
    const scrollBtn = modeToggleGroup.children[1];

    // 1. 先点选一个 DOM 元素
    layer.listeners["click"]?.[0]?.({
      button: 0,
      clientX: 40,
      clientY: 130,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(boxesContainer.children.length, 1);

    // 2. 再拖拽添加一个自由框选区域 (40, 200) -> (180, 300)
    layer.listeners["pointerdown"]?.[0]?.({
      button: 0,
      pointerId: 3,
      clientX: 40,
      clientY: 200,
      stopPropagation() {},
    });
    dispatchWindow("pointermove", { clientX: 180, clientY: 300 });
    dispatchWindow("pointerup", { clientX: 180, clientY: 300 });
    assert.equal(boxesContainer.children.length, 2);

    const domBoxEl = boxesContainer.children[0];
    const regionBoxEl = boxesContainer.children[1];

    // 3. 切到 scroll 模式禁止拉框并向下滚动 80px，验证自由框按文档坐标同步上移
    scrollBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    layer.listeners["pointerdown"]?.[0]?.({
      button: 0,
      pointerId: 4,
      clientX: 10,
      clientY: 10,
      stopPropagation() {},
    });
    assert.equal(
      (harness.windowListeners["pointermove"] || []).length,
      0,
      "scroll 模式下不应挂载 window 拖拽监听"
    );

    harness.mockWindow.scrollY = 80;
    dispatchWindow("scroll", {});
    assert.equal(regionBoxEl.style.top, "120px");
    assert.equal(regionBoxEl.style.display, "block");

    // 滚出顶部视口时自动隐藏
    harness.mockWindow.scrollY = 400;
    dispatchWindow("scroll", {});
    assert.equal(regionBoxEl.style.display, "none");

    // 滚回并切回 pick，点击自由框删除按钮仅移除第二个，保留第一个 DOM 标记
    harness.mockWindow.scrollY = 0;
    dispatchWindow("scroll", {});
    pickBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    const regionRemoveBtn = regionBoxEl.children[0];
    regionRemoveBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(boxesContainer.children.length, 1);
    assert.equal(boxesContainer.children[0], domBoxEl);

    // 4. 拖拽中途按 Escape 关闭：必须清理 window 拖拽监听器
    layer.listeners["pointerdown"]?.[0]?.({
      button: 0,
      pointerId: 5,
      clientX: 60,
      clientY: 220,
      stopPropagation() {},
    });
    dispatchWindow("pointermove", { clientX: 140, clientY: 290 });
    assert.equal((harness.windowListeners["pointermove"] || []).length, 1);
    dispatchWindow("keydown", {
      key: "Escape",
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(overlay.isActive, false);
    assert.equal((harness.windowListeners["pointermove"] || []).length, 0);
    assert.equal((harness.windowListeners["pointerup"] || []).length, 0);

    // 5. 隐私脱敏透传 selectionKind: "region"
    const sanitized = sanitizeIssueScene(
      {
        id: "scene-region",
        sessionId: "sess-mix",
        status: "draft",
        observedAtEpochMs: 1,
        page: {
          url: "https://example.com/",
          title: "Test",
          frameId: 0,
          viewport: { width: 375, height: 667 },
          scrollX: 0,
          scrollY: 0,
          devicePixelRatio: 2,
        },
        target: {
          capturedAtEpochMs: 1,
          selectionKind: "region",
          element: {
            tagName: "canvas",
            classNames: [],
            attributes: {},
            boundingBox: { x: 40, y: 200, width: 140, height: 100 },
            locators: [],
          },
          ancestors: [],
          state: {},
          computedStyle: {},
        },
        annotation: {
          type: "arrow-box",
          color: "#ef233c",
          point: { xRatio: 0.3, yRatio: 0.4 },
        },
        screenshot: { status: "pending" },
        issues: [],
      },
      "safe"
    );
    assert.equal(sanitized.target.selectionKind, "region");
  } finally {
    harness.cleanup();
  }
});

test("selection-drag-hint: 纯状态机满足“用过一次/点关闭/满3次即永久静默”", async () => {
  const {
    SELECTION_DRAG_HINT_MAX_VIEWS,
    nextSelectionDragHintStateOnDismiss,
    nextSelectionDragHintStateOnShow,
    nextSelectionDragHintStateOnUsedDrag,
    shouldShowSelectionDragHint,
  } =
    await import("../../src/entrypoints/content/collector/selection-drag-hint.ts");

  assert.equal(shouldShowSelectionDragHint(undefined), true);
  assert.equal(shouldShowSelectionDragHint({}), true);

  let state = nextSelectionDragHintStateOnShow(undefined);
  assert.equal(state.seenCount, 1);
  assert.equal(shouldShowSelectionDragHint(state), true);

  state = nextSelectionDragHintStateOnShow(state);
  assert.equal(state.seenCount, 2);
  assert.equal(shouldShowSelectionDragHint(state), true);

  state = nextSelectionDragHintStateOnShow(state);
  assert.equal(state.seenCount, SELECTION_DRAG_HINT_MAX_VIEWS);
  assert.equal(shouldShowSelectionDragHint(state), false);

  const usedState = nextSelectionDragHintStateOnUsedDrag({ seenCount: 1 });
  assert.equal(usedState.usedDrag, true);
  assert.equal(shouldShowSelectionDragHint(usedState), false);

  const dismissedState = nextSelectionDragHintStateOnDismiss({ seenCount: 1 });
  assert.equal(dismissedState.dismissed, true);
  assert.equal(shouldShowSelectionDragHint(dismissedState), false);
});

test("selection-overlay: 首次引导气泡在拖拽框选或点击关闭后立即隐藏且永久静默，并在截图前强制隐藏", async () => {
  const flushMicrotasks = () =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));

  // 场景 A：首次展示 -> 完成一次拖拽框选 -> 立即隐藏且写入 usedDrag=true -> 再次打开永久静默
  const harnessA = createMockHarness(1024, 768);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");
  const { SELECTION_DRAG_HINT_STORAGE_KEY } =
    await import("../../src/entrypoints/content/collector/selection-drag-hint.ts");

  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-hint-a",
        nonce: "nonce-a",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      shortcutKeyText: "Alt+Shift+R",
      getEditorElement: () => undefined,
    });

    overlay.open();
    await flushMicrotasks();

    const layer = overlay.element as any;
    const shadow = layer.shadowRoot;
    assert.equal(shadow.children.length, 6);
    const dragHintToast = shadow.children[5];
    assert.equal(
      dragHintToast.getAttribute("data-selection-drag-hint"),
      "true"
    );
    assert.equal(dragHintToast.style.display, "flex");
    assert.equal(
      harnessA.storageData[SELECTION_DRAG_HINT_STORAGE_KEY]?.seenCount,
      1
    );

    // 拖拽框选
    layer.listeners["pointerdown"]?.[0]?.({
      button: 0,
      pointerId: 10,
      clientX: 30,
      clientY: 140,
      stopPropagation() {},
    });
    const dispatchWin = (type: string, ev: any) => {
      for (const fn of [...(harnessA.windowListeners[type] || [])]) fn(ev);
    };
    dispatchWin("pointermove", { clientX: 160, clientY: 220 });
    assert.equal(dragHintToast.style.display, "none");
    dispatchWin("pointerup", { clientX: 160, clientY: 220 });
    await flushMicrotasks();

    assert.equal(
      harnessA.storageData[SELECTION_DRAG_HINT_STORAGE_KEY]?.usedDrag,
      true
    );

    // 点击「进入截图」触发 captureMulti，验证截图前 dragHintToast 隐藏
    const finishBtn = shadow.children[2].children[2].children[0];
    finishBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(dragHintToast.style.display, "none");

    // 再次打开：因已 usedDrag=true，永久不再展示
    overlay.open();
    await flushMicrotasks();
    const layer2 = overlay.element as any;
    const dragHintToast2 = layer2.shadowRoot.children[5];
    assert.equal(dragHintToast2.style.display, "none");
    overlay.close();
  } finally {
    harnessA.cleanup();
  }

  // 场景 B：首次展示 -> 点击 ✕ 关闭按钮 -> 立即隐藏、写入 dismissed=true、再次打开永久静默
  const harnessB = createMockHarness(375, 667);
  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-hint-b",
        nonce: "nonce-b",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      shortcutKeyText: "Alt+Shift+R",
      getEditorElement: () => undefined,
    });

    overlay.open();
    await flushMicrotasks();

    const layer = overlay.element as any;
    const dragHintToast = layer.shadowRoot.children[5];
    assert.equal(dragHintToast.style.display, "flex");
    assert.equal(dragHintToast.style.bottom, "58px");

    const closeBtn = dragHintToast.children[1];
    closeBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    await flushMicrotasks();

    assert.equal(dragHintToast.style.display, "none");
    assert.equal(
      harnessB.storageData[SELECTION_DRAG_HINT_STORAGE_KEY]?.dismissed,
      true
    );
    overlay.close();

    overlay.open();
    await flushMicrotasks();
    assert.equal(
      (overlay.element!.shadowRoot!.children[5] as HTMLElement).style.display,
      "none"
    );
    overlay.close();
  } finally {
    harnessB.cleanup();
  }
});

test("selection-overlay: 嵌套选区（先小后大 3 个框）框体均为 pointer-events:none 且内层 ✕ 可乱序删除", async () => {
  const harness = createMockHarness(1280, 800);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");

  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-nested",
        nonce: "nonce-nested",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      shortcutKeyText: "Alt+Shift+R",
      getEditorElement: () => undefined,
    });

    overlay.open();
    const layer = overlay.element as any;
    const shadow = layer.shadowRoot;
    const boxesContainer = shadow.children[1];
    const dispatchWin = (type: string, ev: any) => {
      for (const fn of [...(harness.windowListeners[type] || [])]) fn(ev);
    };
    const dragRect = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      id: number
    ) => {
      layer.listeners["pointerdown"]?.[0]?.({
        button: 0,
        pointerId: id,
        clientX: x1,
        clientY: y1,
        stopPropagation() {},
      });
      dispatchWin("pointermove", { clientX: x2, clientY: y2 });
      dispatchWin("pointerup", { clientX: x2, clientY: y2 });
    };

    // 先创建内层小框 1，再创建包裹它的中框 2 与大框 3
    dragRect(320, 220, 420, 320, 1);
    dragRect(260, 170, 520, 410, 2);
    dragRect(180, 110, 680, 520, 3);
    assert.equal(boxesContainer.children.length, 3);

    const box1 = boxesContainer.children[0];
    const box2 = boxesContainer.children[1];
    const box3 = boxesContainer.children[2];
    for (const box of [box1, box2, box3]) {
      assert.equal(box.style.pointerEvents, "none");
      assert.equal(box.children[0].style.pointerEvents, "auto");
    }

    // 直接删除最先创建、被框 2 和框 3 覆盖在底下的框 1
    box1.children[0].listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(boxesContainer.children.length, 2);
    assert.equal(boxesContainer.children[0], box2);
    assert.equal(boxesContainer.children[1], box3);

    overlay.close();
  } finally {
    harness.cleanup();
  }
});

test("selection-overlay: 仅在真实截图路径、clean-frame 等待前调用 onBeforeCapture，取消时不调用", async () => {
  const harness = createMockHarness(1280, 800);
  const { SelectionOverlay } =
    await import("../../src/entrypoints/content/collector/selection-overlay.ts");
  const events: string[] = [];
  let beforeCaptureCalls = 0;
  let cancelCalls = 0;

  (globalThis as any).requestAnimationFrame = (fn: Function) => {
    events.push("raf");
    fn();
    return events.length;
  };
  (globalThis as any).chrome.runtime.sendMessage = async () => {
    events.push("capture");
    return {
      ok: true,
      scene: {
        id: "scene-pre-capture",
        page: { viewport: { width: 1280, height: 800 } },
        annotation: { point: { xRatio: 0.5, yRatio: 0.5 } },
      },
    };
  };

  try {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-pre-capture",
        nonce: "nonce-pre-capture",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {
        cancelCalls += 1;
      },
      onError: () => {},
      onBeforeCapture: () => {
        beforeCaptureCalls += 1;
        events.push("before-capture");
      },
      getEditorElement: () => undefined,
      shortcutKeyText: "Alt+Shift+R",
    });

    overlay.open();
    const layer = overlay.element as any;
    const shadow = layer.shadowRoot;
    const dispatchWindow = (type: string, event: any) => {
      for (const fn of [...(harness.windowListeners[type] || [])]) fn(event);
    };

    layer.listeners["pointerdown"]?.[0]?.({
      button: 0,
      pointerId: 11,
      clientX: 40,
      clientY: 140,
      stopPropagation() {},
    });
    dispatchWindow("pointermove", { clientX: 180, clientY: 240 });
    dispatchWindow("pointerup", { clientX: 180, clientY: 240 });

    const finishBtn = shadow.children[2].children[2].children[0];
    finishBtn.listeners["click"]?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    assert.equal(beforeCaptureCalls, 1);
    assert.deepEqual(events.slice(0, 4), [
      "before-capture",
      "raf",
      "raf",
      "capture",
    ]);

    events.length = 0;
    beforeCaptureCalls = 0;
    cancelCalls = 0;
    const cancellingOverlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "sess-cancel",
        nonce: "nonce-cancel",
        privacyMode: "safe",
      }),
      onCaptureComplete: () => {},
      onCancel: () => {
        cancelCalls += 1;
      },
      onError: () => {},
      onBeforeCapture: () => {
        beforeCaptureCalls += 1;
        events.push("before-capture");
      },
      getEditorElement: () => undefined,
      shortcutKeyText: "Alt+Shift+R",
    });

    cancellingOverlay.open();
    harness.windowListeners.keydown?.forEach((fn) =>
      fn({
        key: "Escape",
        preventDefault() {},
        stopPropagation() {},
      })
    );

    assert.equal(cancelCalls, 1);
    assert.equal(beforeCaptureCalls, 0);
    assert.deepEqual(events, []);
    cancellingOverlay.close();
  } finally {
    harness.cleanup();
  }
});
