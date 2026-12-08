import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  collectSpatialDomTree,
  calculateNodeSemanticScore,
  cleanText,
  detectErrorSignal,
  checkElementExposure,
  extractSelectState,
  detectFlexSqueezeRisk,
  detectTextOverflow,
  detectGridOverflow,
  findSmallestCommonAncestor,
} from "../../src/screenshot/probes/dom-spatial-collector";

function createMockElement(
  tagName: string,
  text: string,
  bounds: { left: number; top: number; width: number; height: number },
  parent: any = null
) {
  const el: any = {
    tagName,
    nodeType: 1,
    id: "",
    className: "",
    innerText: text,
    textContent: text,
    childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
    children: [],
    parentElement: parent,
    shadowRoot: null,
    attributes: [],
    getAttribute: () => null,
    hasAttribute: () => false,
    contains: (other: any) => other === el,
    getBoundingClientRect: () => ({
      left: bounds.left,
      top: bounds.top,
      right: bounds.left + bounds.width,
      bottom: bounds.top + bounds.height,
      width: bounds.width,
      height: bounds.height,
      x: bounds.left,
      y: bounds.top,
    }),
  };
  return el;
}

describe("dom-spatial-collector 物理遮挡与曝光判定", () => {
  test("框外物理剪枝恒生效，高保真模式下框内长文本全量保留", async () => {
    const mockRoot = createMockElement("DIV", "", {
      left: 0,
      top: 0,
      width: 1000,
      height: 1000,
    });

    const longText =
      "这是一段极其漫长且非常非常长的框内测试文本，用来严格验证在标准模式下文本是否会被 60 字符硬截断策略所裁剪，而在高保真模式下该长文本能够被 100% 完整无损保留。";
    const insideEl = createMockElement(
      "BUTTON",
      longText,
      { left: 10, top: 10, width: 40, height: 40 },
      mockRoot
    );

    const outsideEl = createMockElement(
      "BUTTON",
      "选区外无关元素",
      { left: 500, top: 500, width: 100, height: 100 },
      mockRoot
    );

    mockRoot.children = [insideEl, outsideEl];
    mockRoot.querySelectorAll = () => [insideEl, outsideEl];

    const cropBounds = { x: 0, y: 0, width: 100, height: 100 };

    const treeStandard = await collectSpatialDomTree({
      cropBounds,
      rootElement: mockRoot,
      disablePruning: false,
    });

    const treeFull = await collectSpatialDomTree({
      cropBounds,
      rootElement: mockRoot,
      disablePruning: true,
    });

    // 1. 验证框外元素在两种模式下均被严格剪枝排除
    assert.equal(
      treeStandard.leaves.some((l) => l.innerText?.includes("选区外")),
      false,
      "标准模式剔除框外节点"
    );
    assert.equal(
      treeFull.leaves.some((l) => l.innerText?.includes("选区外")),
      false,
      "高保真模式依然严格剔除框外节点"
    );

    // 2. 验证框内长文本在标准模式下被截断，在高保真模式下无损保留
    const standardLeaf = treeStandard.leaves[0];
    const fullLeaf = treeFull.leaves[0];

    assert.ok(standardLeaf.innerText?.endsWith("..."), "标准模式截断为 ...");
    assert.equal(fullLeaf.innerText, longText, "高保真模式无损保留完整字串");
  });

  test("标准模式与高保真模式下，智能收集 input、img 属性文本与可见性字段", async () => {
    const mockRoot = createMockElement("DIV", "", {
      left: 0,
      top: 0,
      width: 1000,
      height: 1000,
    });

    const inputEl = createMockElement(
      "INPUT",
      "",
      { left: 10, top: 10, width: 40, height: 20 },
      mockRoot
    );
    inputEl.value = "用户输入的测试值";

    const imgEl = createMockElement(
      "IMG",
      "",
      { left: 60, top: 10, width: 30, height: 30 },
      mockRoot
    );
    imgEl.getAttribute = (attr: string) => (attr === "alt" ? "用户头像" : null);

    mockRoot.children = [inputEl, imgEl];
    mockRoot.querySelectorAll = () => [inputEl, imgEl];

    const cropBounds = { x: 0, y: 0, width: 100, height: 100 };

    const treeStandard = await collectSpatialDomTree({
      cropBounds,
      rootElement: mockRoot,
      disablePruning: false,
    });

    const treeFull = await collectSpatialDomTree({
      cropBounds,
      rootElement: mockRoot,
      disablePruning: true,
    });

    assert.ok(
      treeStandard.leaves.some((l) => l.innerText === "用户输入的测试值"),
      "标准模式由于智能打分与属性感知，成功保留 INPUT 节点"
    );
    assert.equal(
      treeFull.leaves.length,
      2,
      "高保真模式下跳过 hasOwnText，直接收集框内所有 candidate 节点"
    );
    assert.equal(treeFull.leaves[0].visibility, "visible");
    assert.equal(treeFull.leaves[0].exposure, "exposed");
  });

  test("detectErrorSignal 与 calculateNodeSemanticScore 计算准确度", () => {
    const errEl = createMockElement("DIV", "密码错误", {
      left: 0,
      top: 0,
      width: 100,
      height: 20,
    });
    errEl.className = "input-error-msg";

    assert.equal(detectErrorSignal(errEl), true, "识别 error-msg 为错误信号");
    const score = calculateNodeSemanticScore(errEl);
    assert.ok(score >= 15, "包含错误特征的节点获得高强加分");
  });

  test("checkElementExposure 视口露出与上层遮挡检测", () => {
    const baseEl = createMockElement("BUTTON", "底层按钮", {
      left: 10,
      top: 10,
      width: 100,
      height: 30,
    });

    const overlayEl = createMockElement("DIV", "遮罩层", {
      left: 0,
      top: 0,
      width: 500,
      height: 500,
    });
    overlayEl.className = "modal-mask";

    // 模拟 document.elementFromPoint
    const origDoc = (globalThis as any).document;
    (globalThis as any).document = {
      ...(origDoc || {}),
      elementFromPoint: (x: number, y: number) => {
        if (x >= 0 && x <= 500 && y >= 0 && y <= 500) {
          return overlayEl;
        }
        return null;
      },
    };

    try {
      const expResult = checkElementExposure(baseEl);
      assert.equal(expResult.exposure, "obscured");
      assert.ok(expResult.obscuredBy?.includes("modal-mask"));
      assert.equal(expResult.exposureRatio, 0);
    } finally {
      (globalThis as any).document = origDoc;
    }
  });

  test("checkElementExposure 支持 elementsFromPoint 物理栈与 pointer-events 穿透过滤", () => {
    const baseEl = createMockElement("BUTTON", "目标按钮", {
      left: 20,
      top: 20,
      width: 100,
      height: 40,
    });

    const pointerNoneOverlay = createMockElement("DIV", "无视觉透明浮层", {
      left: 0,
      top: 0,
      width: 500,
      height: 500,
    });

    const origDoc = (globalThis as any).document;
    const origWin = (globalThis as any).window;

    (globalThis as any).document = {
      ...(origDoc || {}),
      elementsFromPoint: (x: number, y: number) => {
        return [pointerNoneOverlay, baseEl];
      },
    };

    (globalThis as any).window = {
      ...(origWin || {}),
      getComputedStyle: (el: any) => {
        if (el === pointerNoneOverlay) {
          return {
            pointerEvents: "none",
            backgroundColor: "transparent",
            backgroundImage: "none",
          };
        }
        return {
          pointerEvents: "auto",
          backgroundColor: "transparent",
          backgroundImage: "none",
        };
      },
    };

    try {
      const expResult = checkElementExposure(baseEl);
      assert.equal(expResult.exposure, "exposed");
      assert.equal(expResult.exposureRatio, 1);
    } finally {
      (globalThis as any).document = origDoc;
      (globalThis as any).window = origWin;
    }
  });

  test("extractSelectState 提取 <select> 的 options 选中/未选中列表", () => {
    const selectEl = createMockElement("SELECT", "", {
      left: 10,
      top: 10,
      width: 100,
      height: 30,
    });
    selectEl.selectedIndex = 1;

    const opt1 = { value: "bj", text: "北京", selected: false };
    const opt2 = { value: "sh", text: "上海", selected: true };
    const opt3 = { value: "gz", text: "广州", selected: false, disabled: true };

    selectEl.options = [opt1, opt2, opt3];

    const state = extractSelectState(selectEl);
    assert.ok(state);
    assert.equal(state.selectedIndex, 1);
    assert.equal(state.options.length, 3);
    assert.equal(state.options[0].selected, false);
    assert.equal(state.options[1].selected, true);
    assert.equal(state.options[2].disabled, true);
  });

  test("布局偏差 reason 随语言偏好输出中英文本地化内容", async () => {
    const { setUserLanguagePreference } =
      await import("../../src/shared/i18n.ts");

    const squeezeEl: any = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 100,
        height: 20,
      }),
      scrollWidth: 160,
      offsetWidth: 100,
    };
    const flexStyle: any = { flexShrink: "1" };

    const textEl: any = {
      scrollWidth: 160,
      clientWidth: 100,
      scrollHeight: 20,
      clientHeight: 20,
    };
    const textStyle: any = {
      overflowX: "hidden",
      overflowY: "hidden",
      overflow: "hidden",
      textOverflow: "ellipsis",
      webkitLineClamp: "none",
    };

    const gridEl: any = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 20 }),
      scrollWidth: 200,
    };
    const gridStyle: any = { minWidth: "auto" };
    const gridParentStyle: any = {
      display: "grid",
      gridTemplateColumns: "100px",
      gridTemplateRows: "auto",
      gap: "0px",
    };

    await setUserLanguagePreference("zh-CN");
    assert.match(
      detectFlexSqueezeRisk(squeezeEl, flexStyle, true)!.reason!,
      /固有内容宽/
    );
    assert.match(detectTextOverflow(textEl, textStyle)!.reason!, /元素发生/);
    assert.match(
      detectGridOverflow(gridEl, gridStyle, gridParentStyle)!.reason!,
      /Grid 项因默认/
    );

    await setUserLanguagePreference("en-US");
    assert.match(
      detectFlexSqueezeRisk(squeezeEl, flexStyle, true)!.reason!,
      /Intrinsic width/
    );
    assert.match(detectTextOverflow(textEl, textStyle)!.reason!, /Element has/);
    assert.match(
      detectGridOverflow(gridEl, gridStyle, gridParentStyle)!.reason!,
      /Grid item inflated/
    );

    await setUserLanguagePreference("auto");
  });

  test("collectSpatialDomTree 数据贯通：为 DomTreeNode 补全 props/data/componentFile/componentLine 并在 leaves 与 anchors 挂载", async () => {
    const mockRoot = createMockElement("DIV", "", {
      left: 0,
      top: 0,
      width: 1000,
      height: 1000,
    });

    const itemEl = createMockElement(
      "BUTTON",
      "待办项文本",
      { left: 10, top: 10, width: 60, height: 30 },
      mockRoot
    );

    const leafEl = createMockElement(
      "SPAN",
      "状态徽标",
      { left: 80, top: 10, width: 40, height: 20 },
      mockRoot
    );

    mockRoot.children = [itemEl, leafEl];
    mockRoot.contains = (other: any) =>
      other === mockRoot || other === itemEl || other === leafEl;
    mockRoot.querySelectorAll = () => [itemEl, leafEl];

    const probeMap = new Map();
    probeMap.set(itemEl, {
      framework: "react",
      version: 18,
      componentName: "TodoItem",
      componentPath: ["App", "TodoList", "TodoItem"],
      componentFile: "src/components/TodoItem.tsx",
      componentLine: 35,
      props: { title: "Buy Milk", completed: false },
      data: { useState_0: true },
    });

    probeMap.set(leafEl, {
      framework: "react",
      version: 18,
      componentName: "TodoBadge",
      componentPath: ["App", "TodoList", "TodoBadge"],
      componentFile: "src/components/TodoBadge.tsx",
      componentLine: 12,
    });

    const cropBounds = { x: 0, y: 0, width: 200, height: 200 };
    const annotations: any[] = [
      {
        id: "ann-focus",
        type: "rect",
        bounds: { x: 10, y: 10, width: 60, height: 30 },
      },
    ];

    const result = await collectSpatialDomTree({
      cropBounds,
      rootElement: mockRoot,
      annotations,
      probeFramework: async () => probeMap,
    });

    // 1. 验证 leaves 中的组件与物理源码信息
    assert.ok(result.leaves.length > 0);
    const leaf = result.leaves[0];
    assert.equal(leaf.componentName, "TodoBadge");
    assert.equal(leaf.componentFile, "src/components/TodoBadge.tsx");
    assert.equal(leaf.componentLine, 12);

    // 2. 验证 anchors 中的组件与物理源码信息
    assert.ok(result.anchors.length > 0);
    const anchor = result.anchors[0];
    assert.equal(anchor.componentName, "TodoItem");
    assert.equal(anchor.componentFile, "src/components/TodoItem.tsx");
    assert.equal(anchor.componentLine, 35);

    // 3. 验证 DomTreeNode 深度贯通：props, data, componentFile, componentLine
    const findNode = (node: any): any => {
      if (node.componentName === "TodoItem") return node;
      if (node.children) {
        for (const c of node.children) {
          const found = findNode(c);
          if (found) return found;
        }
      }
      return null;
    };

    const treeNode = findNode(result.tree);
    assert.ok(treeNode, "DOM 树中必须存在包含 TodoItem 的节点");
    assert.equal(treeNode.componentFile, "src/components/TodoItem.tsx");
    assert.equal(treeNode.componentLine, 35);
    assert.deepEqual(treeNode.props, { title: "Buy Milk", completed: false });
    assert.deepEqual(treeNode.data, { useState_0: true });
  });

  test("cleanText 对 password 及敏感表单字段强制脱敏，不误伤普通输入框", () => {
    const pwdInput = createMockElement("INPUT", "", {
      left: 0,
      top: 0,
      width: 100,
      height: 30,
    });
    pwdInput.type = "password";
    pwdInput.value = "MySecretP@ss123";
    assert.equal(cleanText(pwdInput), "[REDACTED]");

    const emptyPwdInput = createMockElement("INPUT", "", {
      left: 0,
      top: 0,
      width: 100,
      height: 30,
    });
    emptyPwdInput.type = "password";
    emptyPwdInput.value = "";
    emptyPwdInput.placeholder = "请输入密码";
    assert.equal(cleanText(emptyPwdInput), "请输入密码");

    const tokenInput = createMockElement("INPUT", "", {
      left: 0,
      top: 0,
      width: 100,
      height: 30,
    });
    tokenInput.type = "text";
    tokenInput.name = "api_token";
    tokenInput.value = "tok_live_987654";
    assert.equal(cleanText(tokenInput), "[REDACTED]");

    const ccInput = createMockElement("INPUT", "", {
      left: 0,
      top: 0,
      width: 100,
      height: 30,
    });
    ccInput.type = "text";
    ccInput.value = "4111-1111-1111-1111";
    ccInput.getAttribute = (attr: string) =>
      attr === "autocomplete" ? "cc-number" : null;
    assert.equal(cleanText(ccInput), "[REDACTED]");

    const normalInput = createMockElement("INPUT", "", {
      left: 0,
      top: 0,
      width: 100,
      height: 30,
    });
    normalInput.type = "text";
    normalInput.name = "username";
    normalInput.value = "alice";
    assert.equal(cleanText(normalInput), "alice");
  });

  test("单次采集 WeakMap 缓存 + 消除强制同步回流：每节点 <= 1 次 rect/style，且 probeFramework 之后 0 次布局读取", async () => {
    const rectCalls = new Map<any, number>();
    const styleCalls = new Map<any, number>();
    let probeStarted = false;
    let readsAfterProbe = 0;

    const wrapCountedEl = (
      tagName: string,
      text: string,
      bounds: { left: number; top: number; width: number; height: number },
      parent: any = null,
      id = ""
    ) => {
      const el = createMockElement(tagName, text, bounds, parent);
      el.id = id;
      const origRect = el.getBoundingClientRect;
      el.getBoundingClientRect = () => {
        rectCalls.set(el, (rectCalls.get(el) || 0) + 1);
        if (probeStarted) readsAfterProbe += 1;
        return origRect();
      };
      return el;
    };

    const root = wrapCountedEl(
      "DIV",
      "",
      { left: 0, top: 0, width: 1000, height: 1000 },
      null,
      "root"
    );
    const panel = wrapCountedEl(
      "SECTION",
      "",
      { left: 10, top: 10, width: 400, height: 300 },
      root,
      "panel"
    );
    const anchorBtn = wrapCountedEl(
      "BUTTON",
      "提交订单",
      { left: 20, top: 20, width: 100, height: 40 },
      panel,
      "submit-btn"
    );
    const leafSpan = wrapCountedEl(
      "SPAN",
      "价格 99 元",
      { left: 150, top: 20, width: 80, height: 24 },
      panel,
      "price-span"
    );
    root.children = [panel];
    panel.children = [anchorBtn, leafSpan];
    root.querySelectorAll = () => [panel, anchorBtn, leafSpan];

    const origWin = (globalThis as any).window;
    const origDoc = (globalThis as any).document;
    let elementsFromPointCalls = 0;

    (globalThis as any).window = {
      ...(origWin || {}),
      innerWidth: 1440,
      innerHeight: 900,
      getComputedStyle: (el: any) => {
        styleCalls.set(el, (styleCalls.get(el) || 0) + 1);
        if (probeStarted) readsAfterProbe += 1;
        return {
          display: "flex",
          position: "relative",
          flexDirection: "row",
          justifyContent: "flex-start",
          alignItems: "center",
          gap: "8px",
          flexGrow: "0",
          flexShrink: "1",
          flexBasis: "auto",
          alignSelf: "auto",
          overflow: "visible",
          overflowX: "visible",
          overflowY: "visible",
          visibility: "visible",
          opacity: "1",
          pointerEvents: "auto",
          backgroundColor: "transparent",
          backgroundImage: "none",
          marginTop: "0px",
          marginRight: "0px",
          marginBottom: "0px",
          marginLeft: "0px",
          paddingTop: "4px",
          paddingRight: "8px",
          paddingBottom: "4px",
          paddingLeft: "8px",
          borderTopWidth: "0px",
          borderRightWidth: "0px",
          borderBottomWidth: "0px",
          borderLeftWidth: "0px",
          boxSizing: "border-box",
          getPropertyValue: (prop: string) =>
            prop === "display" ? "flex" : prop === "color" ? "rgb(0,0,0)" : "",
        };
      },
    };
    (globalThis as any).document = {
      ...(origDoc || {}),
      body: root,
      documentElement: null,
      elementsFromPoint: () => {
        elementsFromPointCalls += 1;
        if (probeStarted) readsAfterProbe += 1;
        return [anchorBtn, leafSpan, panel];
      },
    };

    try {
      const result = await collectSpatialDomTree({
        cropBounds: { x: 0, y: 0, width: 500, height: 500 },
        rootElement: root,
        annotations: [
          {
            id: "a1",
            type: "rect",
            bounds: { x: 20, y: 20, width: 100, height: 40 },
          },
        ],
        probeFramework: async (els) => {
          probeStarted = true;
          const m = new Map();
          for (const el of els) {
            if (el === anchorBtn) {
              m.set(el, {
                framework: "react",
                version: 18,
                componentName: "SubmitButton",
                componentPath: ["App", "SubmitButton"],
                componentFile: "src/SubmitButton.tsx",
                componentLine: 18,
              });
            }
          }
          return m;
        },
      });

      assert.equal(
        readsAfterProbe,
        0,
        "probeFramework 执行后不得再触发任何布局/样式/命中测试读取"
      );
      for (const [el, count] of rectCalls.entries()) {
        assert.ok(
          count <= 1,
          `元素 ${el.id} 的 getBoundingClientRect 调用次数应 <= 1，实际: ${count}`
        );
      }
      for (const [el, count] of styleCalls.entries()) {
        assert.ok(
          count <= 1,
          `元素 ${el.id} 的 getComputedStyle 调用次数应 <= 1，实际: ${count}`
        );
      }
      assert.ok(elementsFromPointCalls > 0);
      assert.equal(result.anchors[0]?.componentName, "SubmitButton");
      assert.equal(result.anchors[0]?.componentFile, "src/SubmitButton.tsx");
    } finally {
      (globalThis as any).window = origWin;
      (globalThis as any).document = origDoc;
    }
  });

  test("两阶段打分 + 8,000 节点合成 DOM 微基准：elementsFromPoint <= 450 且耗时达标", async () => {
    const NODE_COUNT = 8000;
    const INSIDE_COUNT = 2000;

    const root = createMockElement("DIV", "", {
      left: 0,
      top: 0,
      width: 2000,
      height: 20000,
    });
    root.id = "bench-root";

    const allNodes: any[] = [];
    const containers: any[] = [];
    for (let g = 0; g < 80; g++) {
      const inCrop = g < 20;
      const top = inCrop ? g * 20 : 2000 + g * 20;
      const section = createMockElement(
        "DIV",
        "",
        { left: 0, top, width: 600, height: 18 },
        root
      );
      section.className = `row-group-${g % 5}`;
      root.children.push(section);
      containers.push(section);
      allNodes.push(section);

      for (let j = 0; j < 99; j++) {
        const isBtn = j % 10 === 0;
        const item = createMockElement(
          isBtn ? "BUTTON" : "SPAN",
          `Item ${g}-${j}`,
          { left: (j % 10) * 50, top, width: 45, height: 16 },
          section
        );
        item.className = isBtn ? "action-btn" : "cell-text";
        section.children.push(item);
        allNodes.push(item);
      }
    }
    assert.equal(allNodes.length, NODE_COUNT);
    root.querySelectorAll = () => allNodes;

    // 顺便验证 O(M·D) findSmallestCommonAncestor 在大批量节点下的速度
    const lcaStart = performance.now();
    const lca = findSmallestCommonAncestor(allNodes.slice(0, INSIDE_COUNT));
    const lcaMs = performance.now() - lcaStart;
    assert.equal(lca, root);
    assert.ok(
      lcaMs < 50,
      `findSmallestCommonAncestor(2000) 应 < 50ms，实际 ${lcaMs.toFixed(2)}ms`
    );

    const origWin = (globalThis as any).window;
    const origDoc = (globalThis as any).document;
    let hitTestCalls = 0;
    let styleCalls = 0;

    (globalThis as any).window = {
      ...(origWin || {}),
      innerWidth: 1440,
      innerHeight: 900,
      getComputedStyle: () => {
        styleCalls += 1;
        return {
          display: "block",
          position: "static",
          overflow: "visible",
          overflowX: "visible",
          overflowY: "visible",
          visibility: "visible",
          opacity: "1",
          pointerEvents: "auto",
          backgroundColor: "transparent",
          backgroundImage: "none",
          marginTop: "0px",
          marginRight: "0px",
          marginBottom: "0px",
          marginLeft: "0px",
          paddingTop: "0px",
          paddingRight: "0px",
          paddingBottom: "0px",
          paddingLeft: "0px",
          borderTopWidth: "0px",
          borderRightWidth: "0px",
          borderBottomWidth: "0px",
          borderLeftWidth: "0px",
          boxSizing: "border-box",
          getPropertyValue: () => "",
        };
      },
    };
    (globalThis as any).document = {
      ...(origDoc || {}),
      body: root,
      documentElement: null,
      elementsFromPoint: () => {
        hitTestCalls += 1;
        return [allNodes[1]];
      },
    };

    try {
      const t0 = performance.now();
      const result = await collectSpatialDomTree({
        cropBounds: { x: 0, y: 0, width: 800, height: 600 },
        rootElement: root,
        disablePruning: false,
      });
      const elapsedMs = performance.now() - t0;

      assert.ok(
        hitTestCalls <= 450,
        `两阶段打分下 elementsFromPoint 必须 <= 450 次，实际: ${hitTestCalls}`
      );
      assert.ok(
        styleCalls < 200,
        `8000 节点标准采集下 getComputedStyle 应远低于 200 次，实际: ${styleCalls}`
      );
      assert.ok(
        elapsedMs < 200,
        `8000 节点合成微基准耗时必须 < 200ms，实际: ${elapsedMs.toFixed(2)}ms`
      );
      assert.equal(result.meta.truncated, true);
      assert.ok(result.leaves.length > 0 && result.leaves.length <= 20);
    } finally {
      (globalThis as any).window = origWin;
      (globalThis as any).document = origDoc;
    }
  });
});
