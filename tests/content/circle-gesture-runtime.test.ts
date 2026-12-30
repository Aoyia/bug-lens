import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  CircleGestureOverlay,
  computeCircleButtonPosition,
} from "../../src/entrypoints/content/collector/circle-gesture-overlay.ts";
import {
  createIssueFlowCoordinator,
  type IssueFlowCoordinator,
} from "../../src/entrypoints/content/collector/issue-flow-coordinator.ts";
import { DomObserver } from "../../src/entrypoints/content/collector/dom-observer.ts";
import { SelectionOverlay } from "../../src/entrypoints/content/collector/selection-overlay.ts";
import { resolveCircleTargetSnapshot } from "../../src/entrypoints/content/collector/region-target-resolver.ts";
import { isIgnoredOverlayElement } from "../../src/shared/dom/element-picker.ts";

type FakeRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

function makeResolverElement(
  rect: FakeRect,
  parentElement: any = null,
  tagName = "div"
) {
  const attributes: Array<{ name: string; value: string }> = [];
  const element: any = {
    tagName: tagName.toUpperCase(),
    id: "",
    parentElement,
    ownerDocument: null,
    attributes,
    classList: [],
    textContent: "",
    getBoundingClientRect: () => ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    }),
    getAttribute: () => null,
    getRootNode: () => ({
      querySelectorAll: () => [],
    }),
    closest: () => null,
  };
  return element;
}

function pointInRect(x: number, y: number, rect: FakeRect): boolean {
  return (
    x >= rect.left &&
    x <= rect.left + rect.width &&
    y >= rect.top &&
    y <= rect.top + rect.height
  );
}

test("resolveCircleTargetSnapshot 将 highlightRect 与区域快照锁定到圆圈", () => {
  const rect = { left: 100, top: 100, width: 120, height: 80 };
  const component = makeResolverElement(rect);
  const leftChild = makeResolverElement(
    { left: 105, top: 110, width: 40, height: 30 },
    component,
    "span"
  );
  const rightChild = makeResolverElement(
    { left: 165, top: 120, width: 40, height: 30 },
    component,
    "span"
  );

  const resolved = resolveCircleTargetSnapshot(
    { left: 90, top: 85, width: 140, height: 110 },
    { width: 1000, height: 800 },
    (x) => (x < 160 ? leftChild : rightChild),
    "safe"
  );

  assert.equal(resolved.targetKind, "region");
  assert.equal(resolved.anchorElement, component);
  assert.deepEqual(resolved.highlightRect, {
    left: 90,
    top: 85,
    width: 140,
    height: 110,
  });
  assert.equal(resolved.snapshot.selectionKind, "region");
  assert.equal(resolved.snapshot.element.tagName, "div");
  assert.deepEqual(resolved.snapshot.element.boundingBox, {
    x: 90,
    y: 85,
    width: 140,
    height: 110,
  });
});

test("resolveCircleTargetSnapshot 拒绝膨胀 LCA 并优先回退到紧凑圆心元素", () => {
  const circleRect = { left: 100, top: 100, width: 100, height: 80 };
  const giantWrapper = makeResolverElement({
    left: 0,
    top: 0,
    width: 900,
    height: 700,
  });
  const compactCenter = makeResolverElement(
    { left: 120, top: 105, width: 60, height: 40 },
    giantWrapper,
    "button"
  );
  let calls = 0;

  const resolved = resolveCircleTargetSnapshot(
    circleRect,
    { width: 1000, height: 800 },
    () => {
      calls += 1;
      return calls === 1 ? compactCenter : giantWrapper;
    },
    "safe"
  );

  assert.equal(resolved.targetKind, "region");
  assert.equal(resolved.anchorElement, compactCenter);
  assert.deepEqual(resolved.highlightRect, circleRect);
  assert.deepEqual(resolved.snapshot.element.boundingBox, {
    x: 100,
    y: 100,
    width: 100,
    height: 80,
  });
});

test("resolveCircleTargetSnapshot 在 LCA 膨胀时保留圆心元素作为语义参考", () => {
  const circleRect = { left: 100, top: 100, width: 100, height: 80 };
  const giantWrapper = makeResolverElement({
    left: 0,
    top: 0,
    width: 950,
    height: 750,
  });
  let calls = 0;

  const resolved = resolveCircleTargetSnapshot(
    circleRect,
    { width: 1000, height: 800 },
    () => {
      calls += 1;
      return giantWrapper;
    },
    "safe"
  );

  assert.ok(calls >= 6);
  assert.equal(resolved.targetKind, "region");
  assert.equal(resolved.anchorElement, giantWrapper);
  assert.deepEqual(resolved.highlightRect, circleRect);
  assert.equal(resolved.snapshot.selectionKind, "region");
  assert.equal(resolved.snapshot.element.tagName, "div");
  assert.deepEqual(resolved.snapshot.element.boundingBox, {
    x: 100,
    y: 100,
    width: 100,
    height: 80,
  });
});

test("宽 700px feed 卡片中的局部圈选不会被整行容器拉伸", () => {
  const rowRect = { left: 240, top: 130, width: 700, height: 190 };
  const circleRect = { left: 265, top: 145, width: 220, height: 140 };
  const titleRect = { left: 280, top: 150, width: 180, height: 30 };
  const excerptRect = { left: 280, top: 195, width: 205, height: 70 };
  const row = makeResolverElement(rowRect);
  const title = makeResolverElement(titleRect, row, "h2");
  const excerpt = makeResolverElement(excerptRect, row, "p");
  title.textContent = "Quarterly product update";
  excerpt.textContent = "A focused excerpt inside the feed card.";

  const resolved = resolveCircleTargetSnapshot(
    circleRect,
    { width: 1440, height: 900 },
    (x, y) => {
      if (pointInRect(x, y, titleRect)) return title;
      if (pointInRect(x, y, excerptRect)) return excerpt;
      return row;
    },
    "safe"
  );

  assert.deepEqual(resolved.highlightRect, circleRect);
  assert.deepEqual(resolved.snapshot.element.boundingBox, {
    x: 265,
    y: 145,
    width: 220,
    height: 140,
  });
  assert.equal(resolved.snapshot.selectionKind, "region");
  assert.equal(resolved.targetKind, "region");
  assert.equal(resolved.anchorElement, excerpt);
  assert.notEqual(resolved.snapshot.element.tagName, "div");
  assert.equal(
    resolved.snapshot.element.text,
    "A focused excerpt inside the feed card."
  );
});

test("180x650 高侧栏中的局部圈选不会被整栏容器拉伸", () => {
  const sidebarRect = { left: 1180, top: 70, width: 180, height: 650 };
  const circleRect = { left: 1180, top: 250, width: 180, height: 220 };
  const topItemRect = { left: 1190, top: 280, width: 160, height: 45 };
  const sectionRect = { left: 1195, top: 340, width: 150, height: 40 };
  const bottomItemRect = { left: 1190, top: 405, width: 160, height: 45 };
  const sidebar = makeResolverElement(sidebarRect);
  const topItem = makeResolverElement(topItemRect, sidebar, "a");
  const section = makeResolverElement(sectionRect, sidebar, "section");
  const bottomItem = makeResolverElement(bottomItemRect, sidebar, "a");
  section.textContent = "Navigation section";

  const resolved = resolveCircleTargetSnapshot(
    circleRect,
    { width: 1440, height: 900 },
    (x, y) => {
      if (pointInRect(x, y, sectionRect)) return section;
      if (pointInRect(x, y, topItemRect)) return topItem;
      if (pointInRect(x, y, bottomItemRect)) return bottomItem;
      return sidebar;
    },
    "safe"
  );

  assert.deepEqual(resolved.highlightRect, circleRect);
  assert.deepEqual(resolved.snapshot.element.boundingBox, {
    x: 1180,
    y: 250,
    width: 180,
    height: 220,
  });
  assert.equal(resolved.snapshot.selectionKind, "region");
  assert.equal(resolved.anchorElement, section);
  assert.equal(resolved.snapshot.element.text, "Navigation section");
  assert.notEqual(resolved.snapshot.element.boundingBox.height, 650);
});

test("紧密圈选按钮时保留按钮语义并保持圈选边界", () => {
  const buttonRect = { left: 400, top: 300, width: 120, height: 40 };
  const circleRect = { left: 390, top: 290, width: 140, height: 60 };
  const button = makeResolverElement(buttonRect, null, "button");
  button.id = "save-changes";
  button.textContent = "Save changes";
  button.attributes.push({ name: "role", value: "button" });

  const resolved = resolveCircleTargetSnapshot(
    circleRect,
    { width: 1000, height: 800 },
    () => button,
    "safe"
  );

  assert.equal(resolved.anchorElement, button);
  assert.deepEqual(resolved.highlightRect, circleRect);
  assert.equal(resolved.snapshot.selectionKind, "region");
  assert.equal(resolved.snapshot.element.tagName, "button");
  assert.equal(resolved.snapshot.element.id, "save-changes");
  assert.equal(resolved.snapshot.element.text, "Save changes");
  assert.deepEqual(resolved.snapshot.element.boundingBox, {
    x: 390,
    y: 290,
    width: 140,
    height: 60,
  });
});

test("resolveCircleTargetSnapshot 将越界圆圈裁剪到视口", () => {
  const resolved = resolveCircleTargetSnapshot(
    { left: -30, top: 40, width: 120, height: 80 },
    { width: 500, height: 400 },
    () => undefined,
    "safe"
  );

  assert.deepEqual(resolved.highlightRect, {
    left: 0,
    top: 40,
    width: 90,
    height: 80,
  });
  assert.deepEqual(resolved.snapshot.element.boundingBox, {
    x: 0,
    y: 40,
    width: 90,
    height: 80,
  });
});

type Listener = (event: any) => void;

function makeOverlayDom(options: { recordingWidgetRect?: FakeRect } = {}) {
  const windowListeners: Record<string, Set<Listener>> = {};

  const makeStyle = () =>
    ({
      setProperty(name: string, value: string) {
        (this as any)[name] = value;
      },
    }) as Record<string, any>;

  const makeElement = (tagName: string) => {
    const attributes: Record<string, string> = {};
    const listeners: Record<string, Listener[]> = {};
    const classes = new Set<string>();
    const element: any = {
      tagName: tagName.toUpperCase(),
      id: "",
      type: "",
      className: "",
      textContent: "",
      children: [] as any[],
      parentElement: null as any,
      style: makeStyle(),
      offsetWidth: 146,
      offsetHeight: 34,
      classList: {
        add(name: string) {
          classes.add(name);
        },
        remove(name: string) {
          classes.delete(name);
        },
        contains(name: string) {
          return classes.has(name);
        },
      },
      append(...children: any[]) {
        for (const child of children) {
          child.parentElement = this;
          this.children.push(child);
        }
      },
      appendChild(child: any) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      setAttribute(name: string, value: string) {
        attributes[name] = value;
      },
      getAttribute(name: string) {
        return attributes[name] ?? null;
      },
      addEventListener(type: string, listener: Listener) {
        (listeners[type] ||= []).push(listener);
      },
      removeEventListener(type: string, listener: Listener) {
        listeners[type] = (listeners[type] || []).filter(
          (item) => item !== listener
        );
      },
      dispatch(type: string, event: any = {}) {
        for (const listener of listeners[type] || []) listener(event);
      },
      remove() {
        if (!this.parentElement) return;
        this.parentElement.children = this.parentElement.children.filter(
          (child: any) => child !== this
        );
        this.parentElement = null;
      },
      attachShadow() {
        const shadow = makeElement("shadow-root");
        this.shadowRoot = shadow;
        return shadow;
      },
    };
    return element;
  };

  const recordingWidget = options.recordingWidgetRect
    ? makeElement("div")
    : undefined;
  if (recordingWidget && options.recordingWidgetRect) {
    recordingWidget.id = "__wbr_recording_widget__";
    recordingWidget.getBoundingClientRect = () => ({
      x: options.recordingWidgetRect!.left,
      y: options.recordingWidgetRect!.top,
      left: options.recordingWidgetRect!.left,
      top: options.recordingWidgetRect!.top,
      width: options.recordingWidgetRect!.width,
      height: options.recordingWidgetRect!.height,
      right:
        options.recordingWidgetRect!.left + options.recordingWidgetRect!.width,
      bottom:
        options.recordingWidgetRect!.top + options.recordingWidgetRect!.height,
    });
  }

  const documentElement = makeElement("html");
  documentElement.appendChild = (child: any) => {
    child.parentElement = documentElement;
    documentElement.children.push(child);
  };
  const document = {
    title: "Circle Runtime Test",
    documentElement,
    visibilityState: "visible",
    createElement: (tagName: string) => makeElement(tagName),
    createElementNS: (_namespace: string, tagName: string) =>
      makeElement(tagName),
    getElementById: (id: string) =>
      id === "__wbr_recording_widget__" ? (recordingWidget ?? null) : null,
  };
  const window = {
    innerWidth: 900,
    innerHeight: 700,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: Listener) {
      (windowListeners[type] ||= new Set()).add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      windowListeners[type]?.delete(listener);
    },
  };

  return {
    document,
    window,
    documentChildren: documentElement.children,
    windowListeners,
    findByClass(root: any, name: string): any {
      if (
        root.classList?.contains?.(name) ||
        root.className?.split?.(" ").includes(name)
      ) {
        return root;
      }
      for (const child of root.children || []) {
        const found = this.findByClass(child, name);
        if (found) return found;
      }
      return undefined;
    },
    findByTag(root: any, tagName: string): any {
      if (root.tagName === tagName.toUpperCase()) return root;
      for (const child of root.children || []) {
        const found = this.findByTag(child, tagName);
        if (found) return found;
      }
      return undefined;
    },
    findByAttribute(root: any, name: string): any {
      if (root.getAttribute?.(name) != null) return root;
      for (const child of root.children || []) {
        const found = this.findByAttribute(child, name);
        if (found) return found;
      }
      return undefined;
    },
    findAllByAttribute(root: any, name: string): any[] {
      const matches = root.getAttribute?.(name) != null ? [root] : [];
      for (const child of root.children || []) {
        matches.push(...this.findAllByAttribute(child, name));
      }
      return matches;
    },
  };
}

function pointerEvent(x: number, y: number) {
  return {
    clientX: x,
    clientY: y,
    preventDefault() {},
    stopPropagation() {},
  };
}

function emitWindowPointer(
  dom: ReturnType<typeof makeOverlayDom>,
  type: string,
  x: number,
  y: number
) {
  for (const listener of dom.windowListeners[type] || []) {
    listener(pointerEvent(x, y));
  }
}

test("computeCircleButtonPosition 将窄选区下的按钮居中并限制在视口内", () => {
  const buttonSize = { width: 146, height: 34 };
  const viewport = { width: 900, height: 700 };

  assert.deepEqual(
    computeCircleButtonPosition(
      { left: 100, top: 100, width: 80, height: 60 },
      buttonSize,
      viewport
    ),
    { x: 67, y: 172, placement: "bottom" }
  );
  assert.deepEqual(
    computeCircleButtonPosition(
      { left: 800, top: 100, width: 40, height: 60 },
      buttonSize,
      viewport
    ),
    { x: 742, y: 172, placement: "bottom" }
  );
});

test("computeCircleButtonPosition 在底部越界时翻转到选区上方", () => {
  assert.deepEqual(
    computeCircleButtonPosition(
      { left: 100, top: 520, width: 200, height: 150 },
      { width: 146, height: 34 },
      { width: 900, height: 700 }
    ),
    { x: 154, y: 474, placement: "top" }
  );
});

test("computeCircleButtonPosition 在接近全屏时回退到框内底部", () => {
  assert.deepEqual(
    computeCircleButtonPosition(
      { left: 100, top: 20, width: 700, height: 660 },
      { width: 146, height: 34 },
      { width: 900, height: 700 }
    ),
    { x: 642, y: 634, placement: "inside-bottom" }
  );
});

test("CircleGestureOverlay 挂载 Shadow DOM、点击按钮后立即清理并回调", () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    let marked = 0;
    overlay.show({
      trail: [
        { x: 100, y: 100 },
        { x: 140, y: 90 },
      ],
      ellipse: { cx: 140, cy: 130, rx: 50, ry: 40 },
      highlightRect: { left: 90, top: 90, width: 100, height: 80 },
      fadeInDelayMs: 0,
      onMarkIssue: () => {
        marked += 1;
      },
    });

    assert.equal(overlay.isVisible(), true);
    assert.equal(dom.documentChildren.length, 1);
    const host = dom.documentChildren[0];
    assert.equal(host.id, "__wbr_circle_gesture_overlay__");
    assert.equal(host.getAttribute("data-wbr-ignore"), "true");
    assert.equal(host.style.pointerEvents, "none");

    const trailGlow = dom.findByClass(host.shadowRoot, "wbr-circle-trail-glow");
    const trail = dom.findByClass(host.shadowRoot, "wbr-circle-trail");
    const highlight = dom.findByClass(host.shadowRoot, "wbr-circle-highlight");
    const layer = dom.findByClass(host.shadowRoot, "wbr-circle-layer");
    const frame = dom.findByClass(host.shadowRoot, "wbr-circle-frame");
    const button = dom.findByAttribute(
      host.shadowRoot,
      "data-circle-mark-issue"
    );
    assert.ok(trailGlow);
    assert.ok(trail);
    assert.ok(highlight);
    assert.equal(
      dom.findByClass(host.shadowRoot, "wbr-circle-guide"),
      undefined
    );
    assert.ok(button);
    assert.equal(layer.getAttribute("data-wbr-ignore"), "true");
    assert.equal(frame.getAttribute("data-wbr-ignore"), "true");
    assert.equal(button.getAttribute("data-wbr-ignore"), "true");
    assert.equal(button.children[1]?.textContent, "标记现场");
    assert.equal(button.getAttribute("aria-label"), "标记现场");
    assert.equal(trailGlow.getAttribute("points"), "100,100 140,90");
    assert.equal(trail.getAttribute("points"), "100,100 140,90");
    assert.equal(highlight.getAttribute("x"), "90");
    assert.equal(highlight.getAttribute("y"), "90");
    assert.equal(highlight.getAttribute("width"), "100");
    assert.equal(highlight.getAttribute("height"), "80");
    let prevented = false;
    let stopped = false;
    button.dispatch("click", {
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    });

    assert.equal(prevented, true);
    assert.equal(stopped, true);
    assert.equal(marked, 1);
    assert.equal(overlay.isVisible(), false);
    assert.equal(host.parentElement, null);
    assert.equal(dom.windowListeners.resize?.size ?? 0, 0);
    assert.equal(dom.windowListeners.keydown?.size ?? 0, 0);
    assert.equal(dom.windowListeners.pointerdown?.size ?? 0, 0);
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("CircleGestureOverlay 渲染内部拖动层、四边拖动条与八个缩放手柄，框外保持穿透", () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    overlay.show({
      trail: [{ x: 175, y: 140 }],
      ellipse: { cx: 150, cy: 140, rx: 50, ry: 40 },
      highlightRect: { left: 100, top: 100, width: 100, height: 80 },
      fadeInDelayMs: 0,
      onMarkIssue: () => {},
    });

    const host = dom.documentChildren[0];
    const layer = host.shadowRoot.children.find(
      (child: any) => child.className === "wbr-circle-layer"
    );
    const frame = dom.findByClass(host.shadowRoot, "wbr-circle-frame");
    const body = dom.findByAttribute(host.shadowRoot, "data-circle-body");
    const style = dom.findByTag(host.shadowRoot, "style");
    const edges = dom.findAllByAttribute(host.shadowRoot, "data-circle-edge");
    const handles = dom.findAllByAttribute(
      host.shadowRoot,
      "data-circle-handle"
    );
    assert.ok(layer);
    assert.ok(frame);
    assert.ok(body);
    assert.equal(body.parentElement, frame);
    assert.equal(frame.children[0], body);
    assert.equal(body.getAttribute("data-circle-body"), "true");
    assert.equal(frame.style.pointerEvents, "none");
    assert.equal(host.style.pointerEvents, "none");
    assert.match(
      style.textContent,
      /\.wbr-circle-layer\{[^}]*pointer-events:none/
    );
    assert.match(
      style.textContent,
      /\.wbr-circle-layer\{[^}]*contain:layout style/
    );
    assert.doesNotMatch(style.textContent, /drop-shadow|filter:/);
    assert.match(
      style.textContent,
      /\.wbr-circle-trail-glow\{[^}]*stroke-width:8/
    );
    assert.match(style.textContent, /\.wbr-circle-trail\{[^}]*stroke-width:3/);
    assert.match(
      style.textContent,
      /\.wbr-circle-body\{[^}]*pointer-events:auto[^}]*cursor:move/
    );
    assert.match(
      style.textContent,
      /\.wbr-circle-highlight\{[^}]*pointer-events:none/
    );
    assert.match(style.textContent, /\.wbr-circle-edge\{[^}]*z-index:1/);
    assert.match(style.textContent, /\.wbr-circle-handle\{[^}]*z-index:2/);
    assert.deepEqual(
      edges.map((edge) => edge.getAttribute("data-circle-edge")).sort(),
      ["bottom", "left", "right", "top"]
    );
    assert.deepEqual(
      handles.map((handle) => handle.getAttribute("data-circle-handle")).sort(),
      ["e", "n", "ne", "nw", "s", "se", "sw", "w"]
    );
    assert.ok(handles.every((handle) => handle.style.pointerEvents === "auto"));
    assert.equal(frame.style.transform, "translate3d(100px, 100px, 0)");
    assert.equal(frame.style.width, "100px");
    assert.equal(frame.style.height, "80px");
    overlay.dismissImmediately();
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("拖动顶部边条移动整框，并把最终矩形传给调整与标记回调", () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    const adjusted: FakeRect[] = [];
    const marked: FakeRect[] = [];
    overlay.show({
      trail: [{ x: 175, y: 140 }],
      ellipse: { cx: 150, cy: 140, rx: 50, ry: 40 },
      highlightRect: { left: 100, top: 100, width: 100, height: 80 },
      fadeInDelayMs: 0,
      autoDismissMs: 10_000,
      onRectAdjusted: (rect) => adjusted.push(rect),
      onMarkIssue: (rect) => marked.push(rect),
    });

    const host = dom.documentChildren[0];
    const edge = dom
      .findAllByAttribute(host.shadowRoot, "data-circle-edge")
      .find((item) => item.getAttribute("data-circle-edge") === "top");
    assert.ok(edge);
    edge.dispatch("pointerdown", pointerEvent(120, 100));
    emitWindowPointer(dom, "pointermove", 150, 120);
    emitWindowPointer(dom, "pointerup", 150, 120);

    assert.deepEqual(adjusted, [
      { left: 130, top: 120, width: 100, height: 80 },
    ]);
    const highlight = dom.findByClass(host.shadowRoot, "wbr-circle-highlight");
    assert.equal(highlight.getAttribute("x"), "130");
    assert.equal(highlight.getAttribute("y"), "120");

    const button = dom.findByAttribute(
      host.shadowRoot,
      "data-circle-mark-issue"
    );
    button.dispatch("click", {
      preventDefault() {},
      stopPropagation() {},
    });
    assert.deepEqual(marked, [{ left: 130, top: 120, width: 100, height: 80 }]);
    assert.equal(overlay.isVisible(), false);
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("拖动框内部移动整框，并把最终矩形传给调整与标记回调", () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    const adjusted: FakeRect[] = [];
    const marked: FakeRect[] = [];
    overlay.show({
      trail: [{ x: 175, y: 140 }],
      ellipse: { cx: 150, cy: 140, rx: 50, ry: 40 },
      highlightRect: { left: 100, top: 100, width: 100, height: 80 },
      fadeInDelayMs: 0,
      autoDismissMs: 10_000,
      onRectAdjusted: (rect) => adjusted.push(rect),
      onMarkIssue: (rect) => marked.push(rect),
    });

    const host = dom.documentChildren[0];
    const body = dom.findByAttribute(host.shadowRoot, "data-circle-body");
    assert.ok(body);
    body.dispatch("pointerdown", pointerEvent(150, 140));
    emitWindowPointer(dom, "pointermove", 190, 165);
    emitWindowPointer(dom, "pointerup", 190, 165);

    assert.deepEqual(adjusted, [
      { left: 140, top: 125, width: 100, height: 80 },
    ]);
    const highlight = dom.findByClass(host.shadowRoot, "wbr-circle-highlight");
    assert.equal(highlight.getAttribute("x"), "140");
    assert.equal(highlight.getAttribute("y"), "125");

    const button = dom.findByAttribute(
      host.shadowRoot,
      "data-circle-mark-issue"
    );
    button.dispatch("click", {
      preventDefault() {},
      stopPropagation() {},
    });
    assert.deepEqual(marked, [{ left: 140, top: 125, width: 100, height: 80 }]);
    assert.equal(overlay.isVisible(), false);
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("缩放手柄遵守最小尺寸并裁到视口，角手柄同时更新宽高", () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    const adjusted: FakeRect[] = [];
    overlay.show({
      trail: [{ x: 720, y: 120 }],
      ellipse: { cx: 700, cy: 120, rx: 50, ry: 40 },
      highlightRect: { left: 650, top: 80, width: 100, height: 80 },
      fadeInDelayMs: 0,
      autoDismissMs: 10_000,
      onRectAdjusted: (rect) => adjusted.push(rect),
      onMarkIssue: () => {},
    });

    const host = dom.documentChildren[0];
    const findHandle = (name: string) =>
      dom
        .findAllByAttribute(host.shadowRoot, "data-circle-handle")
        .find((item) => item.getAttribute("data-circle-handle") === name);

    const east = findHandle("e");
    assert.ok(east);
    east.dispatch("pointerdown", pointerEvent(750, 120));
    emitWindowPointer(dom, "pointermove", 900, 120);
    emitWindowPointer(dom, "pointerup", 900, 120);
    assert.deepEqual(adjusted[0], {
      left: 650,
      top: 80,
      width: 250,
      height: 80,
    });

    const west = findHandle("w");
    assert.ok(west);
    west.dispatch("pointerdown", pointerEvent(650, 120));
    emitWindowPointer(dom, "pointermove", 0, 120);
    emitWindowPointer(dom, "pointerup", 0, 120);
    assert.deepEqual(adjusted[1], {
      left: 0,
      top: 80,
      width: 900,
      height: 80,
    });

    const southEast = findHandle("se");
    assert.ok(southEast);
    southEast.dispatch("pointerdown", pointerEvent(900, 160));
    emitWindowPointer(dom, "pointermove", 0, 0);
    emitWindowPointer(dom, "pointerup", 0, 0);
    assert.deepEqual(adjusted[2], {
      left: 0,
      top: 80,
      width: 24,
      height: 24,
    });
    overlay.dismissImmediately();
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("拖动期间暂停自动消失，指针释放前不会中途移除浮层", async () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    overlay.show({
      trail: [{ x: 175, y: 140 }],
      ellipse: { cx: 150, cy: 140, rx: 50, ry: 40 },
      highlightRect: { left: 100, top: 100, width: 100, height: 80 },
      fadeInDelayMs: 0,
      autoDismissMs: 10,
      onMarkIssue: () => {},
    });

    const host = dom.documentChildren[0];
    const body = dom.findByAttribute(host.shadowRoot, "data-circle-body");
    assert.ok(body);
    body.dispatch("pointerdown", pointerEvent(150, 140));
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(overlay.isVisible(), true);
    assert.equal(host.parentElement, dom.document.documentElement);

    emitWindowPointer(dom, "pointerup", 200, 140);
    overlay.dismissImmediately();
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("CircleGestureOverlay 将按钮固定在选区右下外缘且不受轨迹末点影响", () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    const highlightRect = { left: 280, top: 180, width: 200, height: 120 };
    const trails = [
      [
        { x: 300, y: 260 },
        { x: 470, y: 220 },
      ],
      [
        { x: 470, y: 220 },
        { x: 315, y: 255 },
      ],
    ];

    for (const trail of trails) {
      overlay.show({
        trail,
        ellipse: { cx: 380, cy: 240, rx: 100, ry: 60 },
        highlightRect,
        fadeInDelayMs: 0,
        onMarkIssue: () => {},
      });

      const host = dom.documentChildren[0];
      const style = dom.findByTag(host.shadowRoot, "style");
      const button = dom.findByAttribute(
        host.shadowRoot,
        "data-circle-mark-issue"
      );
      assert.doesNotMatch(
        style.textContent,
        /\.wbr-circle-guide|wbr-circle-guide/
      );
      assert.ok(dom.findByClass(host.shadowRoot, "wbr-circle-trail-glow"));
      assert.ok(dom.findByClass(host.shadowRoot, "wbr-circle-trail"));
      assert.ok(dom.findByClass(host.shadowRoot, "wbr-circle-highlight"));
      assert.equal(button.style["--wbr-btn-x"], "334px");
      assert.equal(button.style["--wbr-btn-y"], "312px");
      assert.equal(
        button.getAttribute("data-circle-button-placement"),
        "bottom"
      );
      overlay.dismissImmediately();
    }
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("CircleGestureOverlay 在录制组件遮挡底部外侧时翻转到选区上方", () => {
  const dom = makeOverlayDom({
    recordingWidgetRect: { left: 350, top: 320, width: 200, height: 70 },
  });
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    overlay.show({
      trail: [{ x: 300, y: 260 }],
      ellipse: { cx: 300, cy: 260, rx: 100, ry: 60 },
      highlightRect: { left: 200, top: 200, width: 200, height: 120 },
      fadeInDelayMs: 0,
      onMarkIssue: () => {},
    });

    const host = dom.documentChildren[0];
    const button = dom.findByAttribute(
      host.shadowRoot,
      "data-circle-mark-issue"
    );
    assert.equal(button.style["--wbr-btn-x"], "254px");
    assert.equal(button.style["--wbr-btn-y"], "154px");
    assert.equal(button.getAttribute("data-circle-button-placement"), "top");
    overlay.dismissImmediately();
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("CircleGestureOverlay 在接近全屏且框内底部被录制组件遮挡时回退到框内顶部", () => {
  const dom = makeOverlayDom({
    recordingWidgetRect: { left: 500, top: 600, width: 200, height: 80 },
  });
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    overlay.show({
      trail: [{ x: 300, y: 260 }],
      ellipse: { cx: 450, cy: 350, rx: 350, ry: 330 },
      highlightRect: { left: 100, top: 20, width: 700, height: 660 },
      fadeInDelayMs: 0,
      onMarkIssue: () => {},
    });

    const host = dom.documentChildren[0];
    const button = dom.findByAttribute(
      host.shadowRoot,
      "data-circle-mark-issue"
    );
    assert.equal(button.style["--wbr-btn-x"], "642px");
    assert.equal(button.style["--wbr-btn-y"], "32px");
    assert.equal(
      button.getAttribute("data-circle-button-placement"),
      "inside-top"
    );
    overlay.dismissImmediately();
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("CircleGestureOverlay 拖动期间立即变暗并让按钮无延迟跟随选区", () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    overlay.show({
      trail: [{ x: 310, y: 140 }],
      ellipse: { cx: 350, cy: 140, rx: 50, ry: 40 },
      highlightRect: { left: 300, top: 100, width: 100, height: 80 },
      fadeInDelayMs: 0,
      autoDismissMs: 10_000,
      onMarkIssue: () => {},
    });

    const host = dom.documentChildren[0];
    const layer = dom.findByClass(host.shadowRoot, "wbr-circle-layer");
    const body = dom.findByAttribute(host.shadowRoot, "data-circle-body");
    const button = dom.findByAttribute(
      host.shadowRoot,
      "data-circle-mark-issue"
    );
    const style = dom.findByTag(host.shadowRoot, "style");
    const baseMarkRule =
      style.textContent.match(/\.wbr-circle-mark\{([^}]*)\}/)?.[1] ?? "";
    assert.match(
      baseMarkRule,
      /transition:opacity 160ms ease,background-color 120ms ease;/
    );
    assert.doesNotMatch(baseMarkRule, /transition:[^;]*transform/);
    assert.match(
      style.textContent,
      /\.wbr-circle-layer\.is-dragging \.wbr-circle-mark\{[^}]*opacity:\.22[^}]*pointer-events:none/
    );
    const fadingMarkRule =
      style.textContent.match(
        /\.wbr-circle-layer\.is-fading \.wbr-circle-mark\{([^}]*)\}/
      )?.[1] ?? "";
    assert.match(fadingMarkRule, /opacity:0/);
    assert.match(
      fadingMarkRule,
      /transform:translate3d\(var\(--wbr-btn-x,0px\),calc\(var\(--wbr-btn-y,0px\) \+ 2px\),0\)/
    );
    assert.match(
      fadingMarkRule,
      /transition:opacity 160ms ease,transform 160ms ease/
    );
    assert.match(
      style.textContent,
      /prefers-reduced-motion:reduce\)\{[\s\S]*\.wbr-circle-mark,\.wbr-circle-layer\.is-fading \.wbr-circle-mark\{transition:none;/
    );

    body.dispatch("pointerdown", pointerEvent(350, 140));
    assert.equal(layer.classList.contains("is-dragging"), true);
    emitWindowPointer(dom, "pointermove", 430, 180);
    assert.equal(button.style["--wbr-btn-x"], "357px");
    assert.equal(button.style["--wbr-btn-y"], "232px");
    assert.equal(button.getAttribute("data-circle-button-placement"), "bottom");
    emitWindowPointer(dom, "pointerup", 430, 180);
    assert.equal(layer.classList.contains("is-dragging"), false);

    const east = dom
      .findAllByAttribute(host.shadowRoot, "data-circle-handle")
      .find((item) => item.getAttribute("data-circle-handle") === "e");
    assert.ok(east);
    east.dispatch("pointerdown", pointerEvent(480, 180));
    assert.equal(layer.classList.contains("is-dragging"), true);
    emitWindowPointer(dom, "pointermove", 560, 180);
    assert.equal(button.style["--wbr-btn-x"], "414px");
    assert.equal(button.style["--wbr-btn-y"], "232px");
    assert.equal(button.getAttribute("data-circle-button-placement"), "bottom");
    emitWindowPointer(dom, "pointerup", 560, 180);
    assert.equal(layer.classList.contains("is-dragging"), false);

    overlay.dismissImmediately();
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("挂载后立即进入框内部不会冻结自动消失", async () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    overlay.show({
      trail: [{ x: 175, y: 140 }],
      ellipse: { cx: 150, cy: 140, rx: 50, ry: 40 },
      highlightRect: { left: 100, top: 100, width: 100, height: 80 },
      fadeInDelayMs: 0,
      autoDismissMs: 20,
      onMarkIssue: () => {},
    });

    const host = dom.documentChildren[0];
    const body = dom.findByAttribute(host.shadowRoot, "data-circle-body");
    assert.ok(body);
    body.dispatch("pointerenter");

    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(overlay.isVisible(), false);
    assert.equal(host.parentElement, null);
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("CircleGestureOverlay 自动淡出并清理 DOM", async () => {
  const dom = makeOverlayDom();
  const prevDocument = (globalThis as any).document;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).document = dom.document;
  (globalThis as any).window = dom.window;
  try {
    const overlay = new CircleGestureOverlay();
    overlay.show({
      trail: [{ x: 10, y: 10 }],
      ellipse: { cx: 20, cy: 20, rx: 10, ry: 10 },
      highlightRect: { left: 10, top: 10, width: 20, height: 20 },
      fadeInDelayMs: 0,
      autoDismissMs: 10,
      onMarkIssue: () => {},
    });
    assert.equal(overlay.isVisible(), true);
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(overlay.isVisible(), false);
    assert.equal(dom.documentChildren[0]?.parentElement, null);
  } finally {
    (globalThis as any).document = prevDocument;
    (globalThis as any).window = prevWindow;
  }
});

test("Shadow DOM circle overlay controls are ignored by element picking and DomObserver", () => {
  const prevElement = (globalThis as any).Element;
  const prevShadowRoot = (globalThis as any).ShadowRoot;

  class MockElement {
    tagName = "DIV";
    id = "";
    classList = {
      contains: () => false,
    };
    getAttribute = () => null;
    closest = () => null;
    getRootNode = (): any => ({ host: undefined });
  }

  class MockShadowRoot {
    constructor(public host: MockElement) {}
  }

  (globalThis as any).Element = MockElement;
  (globalThis as any).ShadowRoot = MockShadowRoot;

  try {
    const host = new MockElement();
    host.id = "__wbr_circle_gesture_overlay__";
    host.getRootNode = () => ({ host: undefined });
    const shadow = new MockShadowRoot(host);
    const button = new MockElement();
    button.tagName = "BUTTON";
    button.getRootNode = () => shadow;

    assert.equal(isIgnoredOverlayElement(button as any), true);

    const observer = new DomObserver({
      getSession: () => undefined,
      isIssueActive: () => false,
      beginIssueSelection: () => {},
      removeIssueUi: () => {},
    });
    assert.equal(
      (observer as any).findInteractiveTarget([button, host], button),
      undefined
    );
  } finally {
    (globalThis as any).Element = prevElement;
    (globalThis as any).ShadowRoot = prevShadowRoot;
  }
});

test("circle detection handler 在悬浮按钮出现前提交可截图的 circle_highlight", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/entrypoints/content/interaction-collector.ts"),
    "utf8"
  );
  const handlerStart = source.indexOf("const handleCircleGestureDetection = (");
  const handlerEnd = source.indexOf(
    "const handleCirclePointerMove = (",
    handlerStart
  );
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const handler = source.slice(handlerStart, handlerEnd);

  assert.match(handler, /const initialTarget = resolveCircleTargetSnapshot\(/);
  assert.match(handler, /const circleInteractionId = crypto\.randomUUID\(\)/);
  assert.match(handler, /sessionId:\s*activeSession\.nonce/);
  assert.match(handler, /kind:\s*"circle_highlight"/);
  assert.match(handler, /status:\s*"confirmed"/);
  assert.match(handler, /screenshot:\s*\{ status:\s*"pending" \}/);
  assert.match(handler, /metadata:\s*\{\s*circleGesture:/);
  assert.match(
    handler,
    /message\(\s*"interaction\/confirmed",\s*\{ interaction: record \},\s*activeSession\.nonce\s*\)/
  );
  assert.match(handler, /onMarkIssue:\s*\(finalRect\)\s*=>/);
  assert.match(handler, /onRectAdjusted:\s*\(nextRect\)\s*=>/);
  assert.match(handler, /issueFlow\?\.beginIssueFromCircleGesture\(/);
  assert.match(handler, /interaction\/update-circle-bounds/);
  assert.match(
    handler,
    /interaction\/update-circle-bounds[\s\S]*?activeSession\.nonce/
  );
  assert.match(handler, /sourceInteractionId:\s*circleInteractionId/);
  assert.doesNotMatch(handler, /scheduleIdleTask/);

  const confirmedIndex = handler.indexOf('"interaction/confirmed"');
  const tickIndex = handler.indexOf('captureFrameworkTick("interaction")');
  const showIndex = handler.indexOf("circleOverlay.show(");
  assert.ok(
    confirmedIndex >= 0 && confirmedIndex < tickIndex && tickIndex < showIndex,
    "必须先提交 interaction/confirmed 并请求框架采样，再显示会遮挡页面的悬浮控件"
  );
});

function makeCircleTargetSnapshot() {
  return {
    capturedAtEpochMs: 1,
    selectionKind: "element" as const,
    element: {
      tagName: "button",
      classNames: [],
      attributes: {},
      boundingBox: { x: 120, y: 100, width: 80, height: 40 },
      locators: [],
    },
    ancestors: [],
    state: {},
    computedStyle: {},
  };
}

test("SelectionOverlay 仅在存在待处理来源时附带 sourceInteractionId", async () => {
  const prevChrome = (globalThis as any).chrome;
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevLocation = (globalThis as any).location;
  const prevRaf = (globalThis as any).requestAnimationFrame;
  const sent: any[] = [];

  (globalThis as any).window = {
    innerWidth: 1000,
    innerHeight: 800,
    scrollX: 4,
    scrollY: 8,
    devicePixelRatio: 2,
  };
  (globalThis as any).document = { title: "Selection source" };
  (globalThis as any).location = { href: "https://example.test/selection" };
  (globalThis as any).requestAnimationFrame = (callback: () => void) => {
    callback();
    return 1;
  };
  (globalThis as any).chrome = {
    runtime: {
      sendMessage: async (message: any) => {
        sent.push(message);
        return { ok: true, scene: { id: `scene-${sent.length}` } };
      },
    },
  };

  const capture = async (sourceInteractionId?: string) => {
    const overlay = new SelectionOverlay({
      getSession: () => ({
        sessionId: "session-selection",
        nonce: "nonce-selection",
        privacyMode: "safe",
      }),
      getPendingSourceInteractionId: () => sourceInteractionId,
      onCaptureComplete: () => {},
      onCancel: () => {},
      onError: () => {},
      getEditorElement: () => undefined,
      shortcutKeyText: "Alt+S",
    });
    (overlay as any)._isActive = true;
    (overlay as any).teardownUi = () => {};
    (overlay as any).captureMulti(
      [
        {
          kind: "element",
          target: makeCircleTargetSnapshot(),
          box: {
            xRatio: 0.12,
            yRatio: 0.125,
            widthRatio: 0.08,
            heightRatio: 0.05,
          },
        },
      ],
      undefined
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  try {
    await capture("circle-reselect-1");
    assert.equal(sent[0].type, "issue-scene/capture");
    assert.equal(sent[0].payload.sourceInteractionId, "circle-reselect-1");

    await capture();
    assert.equal(sent[1].type, "issue-scene/capture");
    assert.equal("sourceInteractionId" in sent[1].payload, false);
  } finally {
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).location = prevLocation;
    if (prevRaf === undefined) {
      delete (globalThis as any).requestAnimationFrame;
    } else {
      (globalThis as any).requestAnimationFrame = prevRaf;
    }
  }
});

async function runWithIssueFlowHarness(
  run: (harness: {
    coordinator: IssueFlowCoordinator;
    sent: any[];
    getPendingSourceInteractionId(): string | undefined;
    sourceAtOverlayOpen: Array<string | undefined>;
    simulateEditorReselect(): void;
    closeEditor(restoreWidget?: boolean): void;
    skipExpected(): void;
    cancelExpected(): void;
    cancelOverlay(): void;
    errorOverlay(): void;
    stopAfterCommit(): void;
    completeOverlayCapture(): void;
    resetUi(): void;
    flush(): Promise<void>;
  }) => Promise<void> | void,
  sendMessage: (message: any) => Promise<any> = async () => ({
    ok: true,
    scene: { id: "scene-circle" },
  })
) {
  const prevChrome = (globalThis as any).chrome;
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevLocation = (globalThis as any).location;
  const prevRaf = (globalThis as any).requestAnimationFrame;
  const sent: any[] = [];
  const sourceAtOverlayOpen: Array<string | undefined> = [];
  let hooks: any;
  let editorOpen = false;
  let overlayActive = false;
  let expectedOpen = false;

  const widget = {
    isSaving: false,
    isClosing: false,
    shortcutKeyText: "Alt+S",
    setSuppressedForSubflow: () => {},
    setIssueSelecting: () => {},
    setHiddenForCapture: () => {},
    unmount: () => {},
    mount: () => {},
    showToast: () => {},
  };

  (globalThis as any).window = {
    innerWidth: 1000,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
  };
  (globalThis as any).document = { title: "Circle Reselect" };
  (globalThis as any).location = { href: "https://example.test/reselect" };
  (globalThis as any).requestAnimationFrame = (callback: () => void) => {
    callback();
    return 1;
  };
  (globalThis as any).chrome = {
    runtime: {
      sendMessage: async (message: any) => {
        sent.push(message);
        return sendMessage(message);
      },
    },
  };

  const coordinator = createIssueFlowCoordinator({
    widget: widget as any,
    getSession: () => ({
      sessionId: "session-reselect",
      nonce: "nonce-reselect",
      privacyMode: "safe",
    }),
    getIsMac: () => false,
    isTopFrame: true,
    captureFrameworkTick: () => {},
    createUi: (capturedHooks) => {
      hooks = capturedHooks;
      return {
        editor: {
          get isOpen() {
            return editorOpen;
          },
          get element() {
            return undefined;
          },
          open() {
            editorOpen = true;
          },
          close() {
            editorOpen = false;
          },
        },
        overlay: {
          get isActive() {
            return overlayActive;
          },
          open() {
            overlayActive = true;
            sourceAtOverlayOpen.push(
              capturedHooks.getPendingSourceInteractionId()
            );
          },
          close() {
            overlayActive = false;
          },
        },
        expectedCard: {
          get isOpen() {
            return expectedOpen;
          },
          open() {
            expectedOpen = true;
          },
          close() {
            expectedOpen = false;
          },
        },
      };
    },
  });

  try {
    await run({
      coordinator,
      sent,
      getPendingSourceInteractionId: () =>
        hooks.getPendingSourceInteractionId(),
      sourceAtOverlayOpen,
      simulateEditorReselect() {
        editorOpen = false;
        hooks.onEditorClose(true);
        hooks.onReselect();
      },
      closeEditor(restoreWidget = true) {
        editorOpen = false;
        hooks.onEditorClose(restoreWidget);
      },
      skipExpected() {
        expectedOpen = false;
        hooks.onExpectedSkip();
      },
      cancelExpected() {
        expectedOpen = false;
        hooks.onExpectedCancel();
      },
      cancelOverlay() {
        overlayActive = false;
        hooks.onOverlayCancel();
      },
      errorOverlay() {
        overlayActive = false;
        hooks.onOverlayError("capture failed");
      },
      stopAfterCommit() {
        editorOpen = false;
        hooks.onStopAfterCommit();
      },
      completeOverlayCapture() {
        overlayActive = false;
        hooks.onOverlayCaptureComplete({ id: "scene-selection" } as any);
      },
      resetUi() {
        editorOpen = false;
        overlayActive = false;
        expectedOpen = false;
      },
      flush: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
  } finally {
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).location = prevLocation;
    if (prevRaf === undefined) {
      delete (globalThis as any).requestAnimationFrame;
    } else {
      (globalThis as any).requestAnimationFrame = prevRaf;
    }
  }
}

test("IssueFlowCoordinator 多次重选持续携带 Circle 来源，新开普通选区时清除", async () => {
  await runWithIssueFlowHarness(async (harness) => {
    harness.coordinator.beginIssueFromCircleGesture({
      sourceInteractionId: "circle-source",
      observedAtEpochMs: 1,
      target: makeCircleTargetSnapshot(),
      highlightRect: { left: 100, top: 90, width: 120, height: 60 },
    });
    await harness.flush();
    assert.equal(harness.sent[0].payload.sourceInteractionId, "circle-source");
    assert.equal(harness.getPendingSourceInteractionId(), "circle-source");

    harness.simulateEditorReselect();
    assert.equal(
      harness.getPendingSourceInteractionId(),
      "circle-source",
      "IssueEditor 的 close 回调与 onReselect 在同一调用栈内执行时应保留来源"
    );
    harness.skipExpected();
    assert.deepEqual(harness.sourceAtOverlayOpen, ["circle-source"]);

    harness.completeOverlayCapture();
    assert.equal(harness.getPendingSourceInteractionId(), "circle-source");
    harness.simulateEditorReselect();
    harness.skipExpected();
    assert.deepEqual(harness.sourceAtOverlayOpen, [
      "circle-source",
      "circle-source",
    ]);

    harness.coordinator.beginIssueSelection();
    assert.equal(harness.getPendingSourceInteractionId(), undefined);
    assert.equal(
      harness.sourceAtOverlayOpen.length,
      2,
      "普通选区请求在已有选区激活时也应先清掉 Circle 来源"
    );
  });
});

test("IssueFlowCoordinator 在各结束与错误路径清除未消费的 Circle 来源", async () => {
  await runWithIssueFlowHarness(async (harness) => {
    const enterCircleEditor = async (sourceInteractionId: string) => {
      harness.resetUi();
      harness.coordinator.beginIssueFromCircleGesture({
        sourceInteractionId,
        observedAtEpochMs: 1,
        target: makeCircleTargetSnapshot(),
        highlightRect: { left: 100, top: 90, width: 120, height: 60 },
      });
      await harness.flush();
      assert.equal(
        harness.getPendingSourceInteractionId(),
        sourceInteractionId
      );
    };

    await enterCircleEditor("editor-close");
    harness.closeEditor();
    assert.equal(harness.getPendingSourceInteractionId(), undefined);
    await Promise.resolve();
    harness.skipExpected();
    assert.equal(
      harness.sourceAtOverlayOpen.at(-1),
      undefined,
      "非同步的下一次 onReselect 不得消费已过期的来源"
    );

    await enterCircleEditor("expected-cancel");
    harness.simulateEditorReselect();
    harness.cancelExpected();
    assert.equal(harness.getPendingSourceInteractionId(), undefined);

    await enterCircleEditor("overlay-cancel");
    harness.simulateEditorReselect();
    harness.skipExpected();
    harness.cancelOverlay();
    assert.equal(harness.getPendingSourceInteractionId(), undefined);

    await enterCircleEditor("overlay-error");
    harness.simulateEditorReselect();
    harness.skipExpected();
    harness.errorOverlay();
    assert.equal(harness.getPendingSourceInteractionId(), undefined);

    await enterCircleEditor("commit-stop");
    harness.stopAfterCommit();
    assert.equal(harness.getPendingSourceInteractionId(), undefined);

    await enterCircleEditor("remove-ui");
    harness.coordinator.removeIssueUi();
    assert.equal(harness.getPendingSourceInteractionId(), undefined);
  });
});

test("IssueFlowCoordinator.beginIssueFromCircleGesture 跳过前置卡片和选区并直开编辑器", async () => {
  const prevChrome = (globalThis as any).chrome;
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevLocation = (globalThis as any).location;
  const prevRaf = (globalThis as any).requestAnimationFrame;
  const sent: any[] = [];
  const editorEvents: any[] = [];
  let overlayOpened = 0;
  let expectedOpened = 0;
  let editorOpen = false;
  let rafCalls = 0;
  let unmounted = 0;
  const widgetEvents: string[] = [];

  const widget = {
    isSaving: false,
    isClosing: false,
    shortcutKeyText: "⌘⇧X",
    setSuppressedForSubflow(value: boolean) {
      widgetEvents.push(`suppressed:${value}`);
    },
    setIssueSelecting(value: boolean) {
      widgetEvents.push(`selecting:${value}`);
    },
    setHiddenForCapture(value: boolean) {
      widgetEvents.push(`hidden:${value}`);
    },
    unmount() {
      unmounted += 1;
    },
    mount() {},
    showToast(message: string) {
      widgetEvents.push(`toast:${message}`);
    },
  };

  (globalThis as any).window = {
    innerWidth: 1000,
    innerHeight: 800,
    scrollX: 12,
    scrollY: 34,
    devicePixelRatio: 2,
  };
  (globalThis as any).document = { title: "Circle Issue" };
  (globalThis as any).location = { href: "https://example.test/circle" };
  (globalThis as any).requestAnimationFrame = (callback: () => void) => {
    rafCalls += 1;
    widgetEvents.push("raf");
    callback();
    return rafCalls;
  };
  (globalThis as any).chrome = {
    runtime: {
      sendMessage: async (msg: any) => {
        sent.push(msg);
        widgetEvents.push("capture:issue-scene");
        return {
          ok: true,
          scene: { id: "scene-circle" },
          dataUrl: "data:image/jpeg;base64,SCENE",
        };
      },
    },
  };

  try {
    const coordinator: IssueFlowCoordinator = createIssueFlowCoordinator({
      widget: widget as any,
      getSession: () => ({
        sessionId: "session-1",
        nonce: "nonce-1",
        privacyMode: "safe",
      }),
      getIsMac: () => true,
      isTopFrame: true,
      captureFrameworkTick: () => widgetEvents.push("framework:issue-scene"),
      createUi: () => ({
        editor: {
          get isOpen() {
            return editorOpen;
          },
          get element() {
            return undefined;
          },
          open(scene: any, dataUrl?: string) {
            editorOpen = true;
            editorEvents.push({ scene, dataUrl });
          },
          close() {
            editorOpen = false;
          },
        },
        overlay: {
          get isActive() {
            return false;
          },
          open() {
            overlayOpened += 1;
          },
          close() {},
        },
        expectedCard: {
          get isOpen() {
            return false;
          },
          open() {
            expectedOpened += 1;
          },
          close() {},
        },
      }),
    });

    const target = makeCircleTargetSnapshot();
    coordinator.beginIssueFromCircleGesture({
      sourceInteractionId: "circle-interaction-1",
      observedAtEpochMs: 1234,
      target,
      highlightRect: { left: 100, top: 90, width: 120, height: 60 },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(rafCalls, 2);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, "issue-scene/capture");
    assert.equal(sent[0].payload.sourceInteractionId, "circle-interaction-1");
    assert.equal(sent[0].payload.target, target);
    assert.deepEqual(sent[0].payload.annotation.targetBox, {
      xRatio: 0.1,
      yRatio: 0.1125,
      widthRatio: 0.12,
      heightRatio: 0.075,
    });
    assert.equal(unmounted, 1);
    assert.equal(editorOpen, true);
    assert.equal(editorEvents[0].scene.id, "scene-circle");
    assert.equal(editorEvents[0].dataUrl, "data:image/jpeg;base64,SCENE");
    assert.equal(overlayOpened, 0);
    assert.equal(expectedOpened, 0);
    assert.ok(widgetEvents.includes("framework:issue-scene"));
    assert.ok(widgetEvents.includes("suppressed:true"));
    assert.ok(widgetEvents.includes("selecting:true"));
    const hiddenIndex = widgetEvents.indexOf("hidden:true");
    const firstRafIndex = widgetEvents.indexOf("raf");
    const captureIndex = widgetEvents.indexOf("capture:issue-scene");
    assert.ok(
      hiddenIndex >= 0 &&
        hiddenIndex < firstRafIndex &&
        firstRafIndex < captureIndex,
      "必须先在 clean-frame 等待与截图消息之前隐藏录屏挂件"
    );
  } finally {
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).location = prevLocation;
    if (prevRaf === undefined) {
      delete (globalThis as any).requestAnimationFrame;
    } else {
      (globalThis as any).requestAnimationFrame = prevRaf;
    }
  }
});

test("IssueFlowCoordinator.beginIssueFromCircleGesture 截图失败时恢复截图隐藏状态", async () => {
  const prevChrome = (globalThis as any).chrome;
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevLocation = (globalThis as any).location;
  const prevRaf = (globalThis as any).requestAnimationFrame;
  const events: string[] = [];
  let hooks: any;

  const widget = {
    isSaving: false,
    isClosing: false,
    shortcutKeyText: "Alt+S",
    setSuppressedForSubflow: () => {},
    setIssueSelecting: () => {},
    setHiddenForCapture(value: boolean) {
      events.push(`hidden:${value}`);
    },
    unmount: () => {},
    mount: () => {},
    showToast(message: string) {
      events.push(`toast:${message}`);
    },
  };

  (globalThis as any).window = {
    innerWidth: 1000,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
  };
  (globalThis as any).document = { title: "Circle failure" };
  (globalThis as any).location = { href: "https://example.test/failure" };
  (globalThis as any).requestAnimationFrame = (callback: () => void) => {
    events.push("raf");
    callback();
    return events.length;
  };
  (globalThis as any).chrome = {
    runtime: {
      sendMessage: async () => {
        events.push("capture");
        throw new Error("capture unavailable");
      },
    },
  };

  try {
    const coordinator = createIssueFlowCoordinator({
      widget: widget as any,
      getSession: () => ({
        sessionId: "session-failure",
        nonce: "nonce-failure",
        privacyMode: "safe",
      }),
      getIsMac: () => false,
      isTopFrame: true,
      captureFrameworkTick: () => {},
      createUi: (capturedHooks) => {
        hooks = capturedHooks;
        return {
          editor: {
            isOpen: false,
            element: undefined,
            open() {},
            close() {},
          },
          overlay: {
            isActive: false,
            open() {},
            close() {},
          },
          expectedCard: {
            isOpen: false,
            open() {},
            close() {},
          },
        };
      },
    });

    coordinator.beginIssueFromCircleGesture({
      sourceInteractionId: "circle-capture-failure",
      observedAtEpochMs: 1,
      target: makeCircleTargetSnapshot(),
      highlightRect: { left: 100, top: 100, width: 80, height: 40 },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(events.slice(0, 4), [
      "hidden:true",
      "raf",
      "raf",
      "capture",
    ]);
    assert.equal(events.at(-2), "hidden:false");
    assert.ok(events.some((event) => event.startsWith("toast:")));
    assert.equal(hooks.getPendingSourceInteractionId(), undefined);
  } finally {
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).location = prevLocation;
    if (prevRaf === undefined) {
      delete (globalThis as any).requestAnimationFrame;
    } else {
      (globalThis as any).requestAnimationFrame = prevRaf;
    }
  }
});

test("IssueFlowCoordinator 默认选区流程在选择阶段保持挂件可见，并在退出路径清除截图隐藏", () => {
  const events: string[] = [];
  let hooks: any;
  const widget = {
    isSaving: false,
    isClosing: false,
    shortcutKeyText: "Alt+S",
    setSuppressedForSubflow(value: boolean) {
      events.push(`suppressed:${value}`);
    },
    setIssueSelecting(value: boolean) {
      events.push(`selecting:${value}`);
    },
    setHiddenForCapture(value: boolean) {
      events.push(`hidden:${value}`);
    },
    unmount() {
      events.push("unmount");
    },
    mount() {
      events.push("mount");
    },
    showToast() {},
  };

  const coordinator = createIssueFlowCoordinator({
    widget: widget as any,
    getSession: () => ({
      sessionId: "session-default",
      nonce: "nonce-default",
      privacyMode: "safe",
    }),
    getIsMac: () => false,
    isTopFrame: true,
    captureFrameworkTick: () => events.push("framework"),
    createUi: (capturedHooks) => {
      hooks = capturedHooks;
      return {
        editor: {
          isOpen: false,
          element: undefined,
          open() {},
          close() {},
        },
        overlay: {
          isActive: false,
          open() {},
          close() {},
        },
        expectedCard: {
          isOpen: false,
          open() {},
          close() {},
        },
      };
    },
  });

  coordinator.proceedToIssueSelection();
  assert.equal(
    events.some((event) => event.startsWith("hidden:")),
    false,
    "进入元素选择时不得提前隐藏桌面上可见的录制挂件"
  );

  events.length = 0;
  hooks.onOverlayCancel();
  assert.deepEqual(events, [
    "selecting:false",
    "suppressed:false",
    "hidden:false",
  ]);

  events.length = 0;
  hooks.onOverlayError("capture failed");
  assert.deepEqual(events, ["suppressed:false", "hidden:false"]);

  events.length = 0;
  hooks.onEditorClose(false);
  assert.deepEqual(events, [
    "selecting:false",
    "suppressed:false",
    "hidden:false",
  ]);

  events.length = 0;
  hooks.onStopAfterCommit();
  assert.deepEqual(events, [
    "selecting:false",
    "suppressed:false",
    "hidden:false",
    "unmount",
  ]);

  events.length = 0;
  coordinator.removeIssueUi();
  assert.deepEqual(events, [
    "selecting:false",
    "suppressed:false",
    "hidden:false",
  ]);
});

test("IssueFlowCoordinator 保存并结束会清理状态并复用配置化停止处理器", async () => {
  const prevChrome = (globalThis as any).chrome;
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevLocation = (globalThis as any).location;
  const prevRaf = (globalThis as any).requestAnimationFrame;
  const events: string[] = [];
  let hooks: any;
  let expectedOpen = false;
  let editorOpen = false;

  (globalThis as any).window = {
    innerWidth: 1000,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
  };
  (globalThis as any).document = { title: "Save and stop" };
  (globalThis as any).location = { href: "https://example.test/issue" };
  (globalThis as any).requestAnimationFrame = (callback: () => void) => {
    callback();
    return 1;
  };
  (globalThis as any).chrome = {
    runtime: {
      sendMessage: async () => ({
        ok: true,
        scene: { id: "scene-stop-after-commit" },
      }),
    },
  };

  try {
    const widget = {
      isSaving: false,
      isClosing: false,
      shortcutKeyText: "Alt+S",
      setSuppressedForSubflow(value: boolean) {
        events.push(`suppressed:${value}`);
      },
      setIssueSelecting(value: boolean) {
        events.push(`selecting:${value}`);
      },
      setHiddenForCapture(value: boolean) {
        events.push(`hidden:${value}`);
      },
      unmount() {
        events.push("unmount");
      },
      mount() {
        events.push("mount");
      },
      showToast() {},
    };
    const coordinator = createIssueFlowCoordinator({
      widget: widget as any,
      getSession: () => ({
        sessionId: "session-stop-after-commit",
        nonce: "nonce-stop-after-commit",
        privacyMode: "safe",
      }),
      getIsMac: () => false,
      isTopFrame: true,
      captureFrameworkTick: () => events.push("framework"),
      onStopAfterCommit: () => events.push("stop-export"),
      createUi: (capturedHooks) => {
        hooks = capturedHooks;
        return {
          editor: {
            get isOpen() {
              return editorOpen;
            },
            element: undefined,
            open() {
              editorOpen = true;
            },
            close() {
              editorOpen = false;
            },
          },
          overlay: {
            isActive: false,
            open() {},
            close() {},
          },
          expectedCard: {
            get isOpen() {
              return expectedOpen;
            },
            open() {
              expectedOpen = true;
            },
            close() {
              expectedOpen = false;
            },
          },
        };
      },
    });

    coordinator.beginIssueFromCircleGesture({
      sourceInteractionId: "circle-active",
      observedAtEpochMs: Date.now(),
      target: {} as any,
      highlightRect: { left: 10, top: 10, width: 100, height: 80 },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(editorOpen, true);
    assert.equal(hooks.getPendingSourceInteractionId(), "circle-active");

    events.length = 0;
    hooks.onStopAfterCommit();

    assert.equal(hooks.getPendingSourceInteractionId(), undefined);
    assert.deepEqual(events, [
      "selecting:false",
      "suppressed:false",
      "hidden:false",
      "mount",
      "stop-export",
    ]);
    assert.equal(
      events.includes("unmount"),
      false,
      "接入真实停止处理器后不得先卸载挂件再导出"
    );
  } finally {
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).location = prevLocation;
    if (prevRaf === undefined) delete (globalThis as any).requestAnimationFrame;
    else (globalThis as any).requestAnimationFrame = prevRaf;
  }
});
