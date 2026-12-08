import assert from "node:assert/strict";
import test, { describe, beforeEach, afterEach } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { runMainWorldFrameworkStateProbe } from "../../src/entrypoints/background/main-world-framework-state-probe.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const probeSourcePath = path.resolve(
  __dirname,
  "../../src/entrypoints/background/main-world-framework-state-probe.ts"
);

// 用与 scripts/build.mjs 一致的 esbuild 配置编译出真实打包后的函数体再 toString()，
// 避免 tsx 默认开启 keepNames 注入外部 __name helper，同时真实校验生产包 100% 自包含性。
const compiledBundle = buildSync({
  entryPoints: [probeSourcePath],
  bundle: true,
  minify: true,
  write: false,
  format: "iife",
  globalName: "__probeBundle",
});
const compiledFn = new Function(
  `${compiledBundle.outputFiles[0].text}; return __probeBundle.runMainWorldFrameworkStateProbe;`
)();
const serializedProbeSource = compiledFn.toString();

describe("runMainWorldFrameworkStateProbe (MAIN world self-contained probe)", () => {
  let origWindow: any;
  let origDocument: any;
  let origNode: any;
  let origHTMLElement: any;

  beforeEach(() => {
    origWindow = (globalThis as any).window;
    origDocument = (globalThis as any).document;
    origNode = (globalThis as any).Node;
    origHTMLElement = (globalThis as any).HTMLElement;

    class MockNode {}
    class MockHTMLElement extends MockNode {}
    (globalThis as any).Node = MockNode;
    (globalThis as any).HTMLElement = MockHTMLElement;
    (globalThis as any).window = {};
    (globalThis as any).document = {
      body: { children: [] },
      getElementById: () => null,
      querySelectorAll: () => [],
    };
  });

  afterEach(() => {
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDocument;
    (globalThis as any).Node = origNode;
    (globalThis as any).HTMLElement = origHTMLElement;
  });

  function invokeViaSerializedFunction() {
    // 验证直接导入可运行且无 TS 语法问题，同时主要测试真实 esbuild 打包后通过 toString() 序列化到孤立作用域执行
    assert.equal(typeof runMainWorldFrameworkStateProbe, "function");
    assert.equal(serializedProbeSource.includes("__name("), false);
    const fn = new Function(`return (${serializedProbeSource})();`);
    return fn();
  }

  test("通过 toString() 序列化脱离模块作用域仍能采集 Vue 3 嵌套树与 globalState 并脱敏", () => {
    const circular: any = { ok: true };
    circular.self = circular;

    const modalComp = {
      type: { __name: "PermissionDialog" },
      props: { modelValue: true, authToken: "secret-123" },
      setupState: { saving: false, circular },
    };
    const pageComp = {
      type: { __name: "page" },
      props: {},
      setupState: { folderId: "f-1" },
      subTree: {
        type: "div",
        children: [
          {
            type: Symbol("v-fgt"),
            children: [{ component: modalComp }],
          },
        ],
      },
    };
    const rootInst = {
      type: { name: "AsyncComponentWrapper" },
      subTree: { component: pageComp },
    };

    const appMount = {
      id: "app",
      __vue_app__: { version: "3.5.45", _instance: rootInst },
    };

    (globalThis as any).document = {
      body: {
        children: [
          {
            __vue__: { $options: { name: "HostVue2Shell" }, $children: [] },
          },
        ],
      },
      getElementById: (id: string) => (id === "app" ? appMount : null),
      querySelectorAll: (sel: string) =>
        sel === "[data-v-app]" ? [appMount] : [],
    };
    (globalThis as any).window = {
      __VUE_DEVTOOLS_GLOBAL_HOOK__: {
        apps: [{ app: appMount.__vue_app__, version: "3.5.45", types: {} }],
      },
      __INITIAL_STATE__: {
        tenantId: "t-9",
        accessToken: "jwt-abc",
      },
    };

    const res = invokeViaSerializedFunction();
    assert.ok(res.snapshot?.rootComponent);
    assert.equal(res.snapshot.rootComponent.framework, "vue");
    assert.equal(res.snapshot.rootComponent.version, 3);
    assert.equal(
      res.snapshot.rootComponent.componentName,
      "AsyncComponentWrapper"
    );
    const pageNode = res.snapshot.rootComponent.children?.[0];
    assert.equal(pageNode?.componentName, "page");
    assert.deepEqual(pageNode?.state, { folderId: "f-1" });
    const modalNode = pageNode?.children?.[0];
    assert.equal(modalNode?.componentName, "PermissionDialog");
    assert.equal(modalNode?.props?.authToken, "[REDACTED:sensitive-store-key]");
    assert.equal(modalNode?.state?.circular?.self, "[CIRCULAR]");

    assert.ok(res.globalState?.__INITIAL_STATE__);
    assert.equal(
      res.globalState.__INITIAL_STATE__.accessToken,
      "[REDACTED:sensitive-store-key]"
    );
  });

  test("支持 React 18 __reactContainer$ 穿透 HostComponent 并遵守节点数量上限", () => {
    const leafChildren: any[] = [];
    let prevSibling: any = null;
    for (let i = 9; i >= 0; i--) {
      const node: any = {
        tag: 0,
        type: { displayName: `Item_${i}` },
        memoizedProps: { idx: i, children: [] },
        child: null,
        sibling: prevSibling,
      };
      leafChildren.unshift(node);
      prevSibling = node;
    }
    const hostDiv = {
      tag: 5,
      type: "div",
      child: leafChildren[0],
      sibling: null,
    };
    const appFiber: any = {
      tag: 0,
      type: { displayName: "AppRoot" },
      memoizedProps: { theme: "light", apiKey: "k123" },
      child: hostDiv,
      sibling: null,
    };
    const rootFiber: any = {
      tag: 3,
      child: appFiber,
      return: null,
    };
    appFiber.return = rootFiber;

    const rootEl: any = { __reactContainer$abc: rootFiber };
    (globalThis as any).document = {
      body: { children: [] },
      getElementById: (id: string) => (id === "root" ? rootEl : null),
      querySelectorAll: () => [],
    };

    const res = invokeViaSerializedFunction();
    assert.ok(res.snapshot?.rootComponent);
    assert.equal(res.snapshot.rootComponent.framework, "react");
    assert.equal(res.snapshot.rootComponent.componentName, "AppRoot");
    assert.equal(
      res.snapshot.rootComponent.props?.apiKey,
      "[REDACTED:sensitive-store-key]"
    );
    assert.equal(res.snapshot.rootComponent.children?.length, 10);
    assert.equal(
      res.snapshot.rootComponent.children?.[0]?.componentName,
      "Item_0"
    );
  });

  test("无框架且无全局状态时返回空对象", () => {
    const res = invokeViaSerializedFunction();
    assert.deepEqual(res, {});
  });

  test("采集 Vue 3 Pinia ($pinia) 与 Vuex ($store) 状态摘要并对敏感字段脱敏", () => {
    const piniaInstance = {
      state: {
        value: {
          user: {
            displayName: "Alice",
            accessToken: "secret-pinia-token",
            role: "admin",
          },
          cart: {
            itemCount: 3,
          },
        },
      },
    };
    const vuexStore = {
      state: {
        theme: "dark",
        authPassword: "vuex-password-123",
      },
    };

    const appMount = {
      id: "app",
      __vue_app__: {
        version: "3.5.45",
        config: {
          globalProperties: {
            $pinia: piniaInstance,
            $store: vuexStore,
          },
        },
        _instance: {
          type: { __name: "App" },
        },
      },
    };

    (globalThis as any).document = {
      body: { children: [] },
      getElementById: (id: string) => (id === "app" ? appMount : null),
      querySelectorAll: (sel: string) =>
        sel === "[data-v-app]" ? [appMount] : [],
    };

    const res = invokeViaSerializedFunction();
    assert.ok(res.globalState?.$pinia, "应检测到 $pinia 状态摘要");
    assert.equal(res.globalState.$pinia.user.displayName, "Alice");
    assert.equal(
      res.globalState.$pinia.user.accessToken,
      "[REDACTED:sensitive-store-key]"
    );
    assert.equal(res.globalState.$pinia.cart.itemCount, 3);

    assert.ok(res.globalState?.$store, "应检测到 $store (Vuex) 状态摘要");
    assert.equal(res.globalState.$store.theme, "dark");
    assert.equal(
      res.globalState.$store.authPassword,
      "[REDACTED:sensitive-store-key]"
    );
  });

  test("Pinia 仅暴露 _s Map 且 Vue 2 根挂 $store 时均可安全采集脱敏", () => {
    const piniaMap = new Map<string, any>([
      [
        "session",
        {
          $state: {
            locale: "zh-CN",
            apiKey: "k-secret",
          },
        },
      ],
    ]);
    const vue2Root = {
      $options: { name: "LegacyApp" },
      $children: [],
      $pinia: { _s: piniaMap },
      $store: { state: { env: "staging", cookie: "sid=abc" } },
    };

    (globalThis as any).document = {
      body: { children: [{ __vue__: vue2Root }] },
      getElementById: () => null,
      querySelectorAll: () => [],
    };

    const res = invokeViaSerializedFunction();
    assert.equal(res.snapshot?.rootComponent?.componentName, "LegacyApp");
    assert.equal(res.globalState?.$pinia?.session?.locale, "zh-CN");
    assert.equal(
      res.globalState?.$pinia?.session?.apiKey,
      "[REDACTED:sensitive-store-key]"
    );
    assert.equal(res.globalState?.$store?.env, "staging");
    assert.equal(
      res.globalState?.$store?.cookie,
      "[REDACTED:sensitive-store-key]"
    );
  });
});
