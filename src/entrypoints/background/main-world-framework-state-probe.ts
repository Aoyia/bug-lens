import type {
  FrameworkComponentNode,
  FrameworkSnapshot,
} from "../../shared/protocol";

export type MainWorldFrameworkStateResult = {
  snapshot?: FrameworkSnapshot;
  globalState?: Record<string, unknown>;
};

/**
 * 在页面主世界运行的全量框架组件树与全局状态探针（供录屏 `framework/state` 链路使用）。
 *
 * 为什么必须运行在 MAIN world：
 * content script 运行在 Chrome 隔离世界，读不到页面框架挂载在 window / DOM 上的
 * __VUE_DEVTOOLS_GLOBAL_HOOK__、__vue_app__、__vueParentComponent、__vue__、
 * __reactContainer$ / __reactFiber$ 以及 __NEXT_DATA__ / __INITIAL_STATE__ 等主世界属性。
 *
 * 关键约束：
 * 本函数会被 chrome.scripting.executeScript({ world: "MAIN", func }) 通过 toString()
 * 序列化注入目标页面执行，必须保持 100% 自包含（函数体内不得引用任何模块级运行时符号）。
 * 所有内部子函数使用 `function` 声明而非 `const fn = () =>`，避免 esbuild/tsx 开启 keepNames 时注入外部 `__name` helper。
 */
export function runMainWorldFrameworkStateProbe(): MainWorldFrameworkStateResult {
  const MAX_DEPTH = 6;
  const MAX_CHILDREN = 20;
  const MAX_TOTAL_NODES = 120;
  const MAX_VNODE_DEPTH = 24;
  const MAX_KEYS = 20;
  const MAX_ARRAY = 10;
  const MAX_STR_LEN = 512;

  const SENSITIVE_KEY_RE =
    /(password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|authorization|credential|session_id|cookie|creditcard|card_number|cvv|ssn|idcard|id_card|phone|mobile|jwt|bearer|private)/i;
  const INTERNAL_KEY_RE = /^(__v_|_owner$|_store$|_self$|_source$|\$\$typeof$)/;

  function sanitizeState(
    obj: any,
    currentDepth = 0,
    maxDepth = 3,
    visited = new WeakSet<object>()
  ): any {
    if (obj === null || obj === undefined) return undefined;
    const t = typeof obj;
    if (t === "boolean" || t === "number") return obj;
    if (t === "string") {
      return obj.length > MAX_STR_LEN
        ? `${obj.slice(0, MAX_STR_LEN)}…[TRUNCATED]`
        : obj;
    }
    if (t !== "object") return undefined;

    if (
      (typeof Node !== "undefined" && obj instanceof Node) ||
      (typeof HTMLElement !== "undefined" && obj instanceof HTMLElement) ||
      typeof obj.nodeType === "number" ||
      (typeof window !== "undefined" && obj === window) ||
      (typeof document !== "undefined" && obj === document)
    ) {
      return undefined;
    }

    if (visited.has(obj)) return "[CIRCULAR]";
    if (currentDepth >= maxDepth) return "[MAX_DEPTH]";
    visited.add(obj);

    if (Array.isArray(obj)) {
      const arr: any[] = [];
      for (let i = 0; i < Math.min(obj.length, MAX_ARRAY); i++) {
        const sanitizedItem = sanitizeState(
          obj[i],
          currentDepth + 1,
          maxDepth,
          visited
        );
        if (sanitizedItem !== undefined) {
          arr.push(sanitizedItem);
        }
      }
      return arr;
    }

    const out: Record<string, unknown> = {};
    let keys: string[];
    try {
      keys = Object.keys(obj);
    } catch {
      return "[UNSERIALIZABLE]";
    }
    let taken = 0;
    for (let i = 0; i < keys.length && taken < MAX_KEYS; i++) {
      const k = keys[i];
      if (INTERNAL_KEY_RE.test(k)) continue;
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED:sensitive-store-key]";
        taken += 1;
        continue;
      }
      let rawVal: unknown;
      try {
        rawVal = obj[k];
      } catch {
        out[k] = "[UNSERIALIZABLE]";
        taken += 1;
        continue;
      }
      const cleanVal = sanitizeState(
        rawVal,
        currentDepth + 1,
        maxDepth,
        visited
      );
      if (cleanVal !== undefined) {
        out[k] = cleanVal;
        taken += 1;
      }
    }
    return out;
  }

  function pickNonEmptySanitized(
    candidates: any[],
    maxDepth = 3
  ): Record<string, unknown> | undefined {
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object") continue;
      const sanitized = sanitizeState(candidate, 0, maxDepth, new WeakSet());
      if (
        sanitized &&
        typeof sanitized === "object" &&
        !Array.isArray(sanitized) &&
        Object.keys(sanitized).length > 0
      ) {
        return sanitized as Record<string, unknown>;
      }
    }
    return undefined;
  }

  function countNodes(node: FrameworkComponentNode | undefined): number {
    if (!node) return 0;
    let total = 1;
    if (node.children) {
      for (const child of node.children) {
        total += countNodes(child);
      }
    }
    return total;
  }

  function pickBestTree(
    roots: any[],
    builder: (root: any) => FrameworkComponentNode | undefined
  ): FrameworkComponentNode | undefined {
    let bestTree: FrameworkComponentNode | undefined;
    let bestScore = -1;
    for (const root of roots) {
      const tree = builder(root);
      if (!tree) continue;
      const count = countNodes(tree);
      const namedBonus =
        tree.componentName !== "AnonymousComponent" &&
        tree.componentName !== "Anonymous"
          ? 1
          : 0;
      const score = count * 10 + namedBonus;
      if (score > bestScore) {
        bestScore = score;
        bestTree = tree;
      }
    }
    return bestTree;
  }

  function collectDomCandidates(): Element[] {
    const candidates: Element[] = [];
    const seen = new Set<Element>();
    function pushEl(el: Element | null | undefined) {
      if (el && typeof el === "object" && !seen.has(el)) {
        seen.add(el);
        candidates.push(el);
      }
    }

    try {
      const vApps = document.querySelectorAll?.("[data-v-app]");
      if (vApps) {
        for (let i = 0; i < Math.min(vApps.length, 10); i++) {
          pushEl(vApps[i]);
        }
      }
    } catch {}

    try {
      pushEl(document.getElementById?.("root"));
      pushEl(document.getElementById?.("app"));
      pushEl(document.getElementById?.("__nuxt"));
      const reactRoots = document.querySelectorAll?.("[data-reactroot]");
      if (reactRoots) {
        for (let i = 0; i < Math.min(reactRoots.length, 5); i++) {
          pushEl(reactRoots[i]);
        }
      }
      const microChildren = document.querySelectorAll?.("micro-app-body > *");
      if (microChildren) {
        for (let i = 0; i < Math.min(microChildren.length, 10); i++) {
          pushEl(microChildren[i]);
        }
      }
    } catch {}

    try {
      pushEl(document.body);
      const bodyChildren = document.body?.children;
      if (bodyChildren) {
        for (let i = 0; i < Math.min(bodyChildren.length, MAX_CHILDREN); i++) {
          pushEl(bodyChildren[i]);
        }
      }
    } catch {}

    return candidates;
  }

  // ─── 1. Vue 3 采集 ───
  function unwrapVue3Root(entry: any): any {
    if (!entry || typeof entry !== "object") return undefined;
    const candidate =
      entry.app && typeof entry.app === "object" ? entry.app : entry;
    if (candidate._instance) return candidate._instance;
    if (candidate._container?._vnode?.component) {
      return candidate._container._vnode.component;
    }
    if (candidate.type || candidate.subTree || candidate.vnode) {
      return candidate;
    }
    return undefined;
  }

  function collectVue3ChildComponents(
    vnode: any,
    ownerComp: any,
    out: any[],
    vnodeDepth = 0,
    visitedVnodes = new WeakSet<object>(),
    seenComps = new Set<any>()
  ): void {
    if (!vnode || out.length >= MAX_CHILDREN || vnodeDepth > MAX_VNODE_DEPTH) {
      return;
    }
    if (Array.isArray(vnode)) {
      for (const item of vnode) {
        if (out.length >= MAX_CHILDREN) break;
        collectVue3ChildComponents(
          item,
          ownerComp,
          out,
          vnodeDepth + 1,
          visitedVnodes,
          seenComps
        );
      }
      return;
    }
    if (typeof vnode !== "object") return;
    if (visitedVnodes.has(vnode)) return;
    visitedVnodes.add(vnode);

    if (vnode.component && vnode.component !== ownerComp) {
      if (!seenComps.has(vnode.component)) {
        seenComps.add(vnode.component);
        out.push(vnode.component);
      }
      return;
    }

    if (vnode.suspense?.activeBranch) {
      collectVue3ChildComponents(
        vnode.suspense.activeBranch,
        ownerComp,
        out,
        vnodeDepth + 1,
        visitedVnodes,
        seenComps
      );
    }

    if (Array.isArray(vnode.children)) {
      for (const child of vnode.children) {
        if (out.length >= MAX_CHILDREN) break;
        collectVue3ChildComponents(
          child,
          ownerComp,
          out,
          vnodeDepth + 1,
          visitedVnodes,
          seenComps
        );
      }
    } else if (
      vnode.children &&
      typeof vnode.children === "object" &&
      (vnode.children.component ||
        vnode.children.children ||
        vnode.children.suspense)
    ) {
      collectVue3ChildComponents(
        vnode.children,
        ownerComp,
        out,
        vnodeDepth + 1,
        visitedVnodes,
        seenComps
      );
    }

    if (Array.isArray(vnode.dynamicChildren)) {
      for (const child of vnode.dynamicChildren) {
        if (out.length >= MAX_CHILDREN) break;
        collectVue3ChildComponents(
          child,
          ownerComp,
          out,
          vnodeDepth + 1,
          visitedVnodes,
          seenComps
        );
      }
    }
  }

  function buildVue3Tree(
    comp: any,
    depth = 0,
    budget = { count: 0 }
  ): FrameworkComponentNode | undefined {
    if (!comp || depth > MAX_DEPTH || budget.count >= MAX_TOTAL_NODES) {
      return undefined;
    }
    const rawName =
      comp.type?.__name || comp.type?.name || comp.type?.options?.name;
    const componentName =
      rawName && rawName !== "" ? String(rawName) : "AnonymousComponent";
    const props = comp.props ? pickNonEmptySanitized([comp.props]) : undefined;
    const state = pickNonEmptySanitized([
      comp.setupState,
      comp.devtoolsRawSetupState,
      comp.data,
    ]);
    const node: FrameworkComponentNode = {
      framework: "vue",
      version: 3,
      componentName,
      props,
      state,
      isTarget: false,
    };
    budget.count += 1;

    const childComps: any[] = [];
    try {
      collectVue3ChildComponents(comp.subTree, comp, childComps);
    } catch {}
    if (childComps.length > 0) {
      const children: FrameworkComponentNode[] = [];
      for (const childComp of childComps) {
        if (budget.count >= MAX_TOTAL_NODES) break;
        const childNode = buildVue3Tree(childComp, depth + 1, budget);
        if (childNode) children.push(childNode);
      }
      if (children.length > 0) node.children = children;
    }
    return node;
  }

  // ─── 2. React 16-19 采集 ───
  function isReactComponentFiber(fiber: any): boolean {
    if (!fiber || typeof fiber !== "object") return false;
    const tag = fiber.tag;
    return (
      tag === 0 ||
      tag === 1 ||
      tag === 2 ||
      tag === 10 ||
      tag === 11 ||
      tag === 14 ||
      tag === 15 ||
      tag === 16 ||
      tag === 26 ||
      tag === 27
    );
  }

  function getReactComponentName(fiber: any): string | undefined {
    if (!fiber || !fiber.type) return undefined;
    const type = fiber.type;
    if (typeof type === "string") return undefined;
    const name = type.displayName || type.name;
    if (name && name !== "" && name !== "_default") return String(name);
    if (
      type.$$typeof &&
      String(type.$$typeof) === "Symbol(react.forward_ref)"
    ) {
      return "ForwardRef";
    }
    return "Anonymous";
  }

  function sanitizeReactProps(
    memoizedProps: any
  ): Record<string, unknown> | undefined {
    if (!memoizedProps || typeof memoizedProps !== "object") return undefined;
    const filtered: Record<string, unknown> = {};
    let hasKey = false;
    for (const k of Object.keys(memoizedProps)) {
      if (k === "children" || k === "key" || k === "ref") continue;
      filtered[k] = memoizedProps[k];
      hasKey = true;
    }
    if (!hasKey) return undefined;
    return pickNonEmptySanitized([filtered]);
  }

  function collectReactChildComponents(
    fiber: any,
    out: any[],
    fiberDepth = 0
  ): void {
    let curr = fiber;
    let steps = 0;
    while (curr && out.length < MAX_CHILDREN && steps < MAX_CHILDREN * 4) {
      steps += 1;
      if (isReactComponentFiber(curr)) {
        out.push(curr);
      } else if (curr.child && fiberDepth < MAX_VNODE_DEPTH) {
        collectReactChildComponents(curr.child, out, fiberDepth + 1);
      }
      curr = curr.sibling;
    }
  }

  function buildReactTree(
    fiber: any,
    depth = 0,
    budget = { count: 0 }
  ): FrameworkComponentNode | undefined {
    if (!fiber || depth > MAX_DEPTH || budget.count >= MAX_TOTAL_NODES) {
      return undefined;
    }
    if (!isReactComponentFiber(fiber)) {
      const nextComps: any[] = [];
      collectReactChildComponents(fiber, nextComps);
      return nextComps.length > 0
        ? buildReactTree(nextComps[0], depth, budget)
        : undefined;
    }
    const componentName = getReactComponentName(fiber);
    if (!componentName) return undefined;
    const props = sanitizeReactProps(fiber.memoizedProps);
    const state =
      fiber.tag === 1 && fiber.stateNode?.state
        ? pickNonEmptySanitized([fiber.stateNode.state])
        : undefined;
    const node: FrameworkComponentNode = {
      framework: "react",
      version: 18,
      componentName,
      props,
      state,
    };
    budget.count += 1;

    if (fiber.child) {
      const childComps: any[] = [];
      collectReactChildComponents(fiber.child, childComps);
      if (childComps.length > 0) {
        const children: FrameworkComponentNode[] = [];
        for (const c of childComps) {
          if (budget.count >= MAX_TOTAL_NODES) break;
          const childNode = buildReactTree(c, depth + 1, budget);
          if (childNode) children.push(childNode);
        }
        if (children.length > 0) node.children = children;
      }
    }
    return node;
  }

  // ─── 3. Vue 2 采集 ───
  function buildVue2Tree(
    vm: any,
    depth = 0,
    budget = { count: 0 }
  ): FrameworkComponentNode | undefined {
    if (!vm || depth > MAX_DEPTH || budget.count >= MAX_TOTAL_NODES) {
      return undefined;
    }
    const rawName = vm.$options?.name || vm.$options?._componentTag;
    const componentName =
      rawName && rawName !== "" ? String(rawName) : "AnonymousComponent";
    const props = vm.$props ? pickNonEmptySanitized([vm.$props]) : undefined;
    const state = pickNonEmptySanitized([vm._data, vm.$data]);
    const node: FrameworkComponentNode = {
      framework: "vue",
      version: 2,
      componentName,
      props,
      state,
      isTarget: false,
    };
    budget.count += 1;

    if (Array.isArray(vm.$children) && vm.$children.length > 0) {
      const children: FrameworkComponentNode[] = [];
      for (let i = 0; i < Math.min(vm.$children.length, MAX_CHILDREN); i++) {
        if (budget.count >= MAX_TOTAL_NODES) break;
        const childNode = buildVue2Tree(vm.$children[i], depth + 1, budget);
        if (childNode) children.push(childNode);
      }
      if (children.length > 0) node.children = children;
    }
    return node;
  }

  try {
    const domCandidates =
      typeof document !== "undefined" ? collectDomCandidates() : [];
    const w = typeof window !== "undefined" ? (window as any) : undefined;

    // 收集 Vue 3 / Vue 2 根实例
    const vue3Roots: any[] = [];
    const vue2Roots: any[] = [];
    const seenVue3 = new Set<any>();
    const seenVue2 = new Set<any>();

    function addVue3Root(root: any) {
      if (root && typeof root === "object" && !seenVue3.has(root)) {
        seenVue3.add(root);
        vue3Roots.push(root);
      }
    }
    function addVue2Root(root: any) {
      if (root && typeof root === "object" && !seenVue2.has(root)) {
        seenVue2.add(root);
        vue2Roots.push(root);
      }
    }

    const hookApps = w?.__VUE_DEVTOOLS_GLOBAL_HOOK__?.apps;
    if (Array.isArray(hookApps)) {
      for (const appEntry of hookApps) {
        addVue3Root(unwrapVue3Root(appEntry));
      }
    }

    for (const el of domCandidates) {
      const anyEl = el as any;
      if (anyEl.__vue_app__) {
        addVue3Root(unwrapVue3Root(anyEl.__vue_app__));
      }
      const vnodeComp = anyEl._vnode?.component ?? anyEl.__vnode?.component;
      if (vnodeComp) {
        let root = vnodeComp;
        while (root.parent) root = root.parent;
        addVue3Root(root);
      }
      const parentComp =
        anyEl.__vueParentComponent ?? anyEl.__vueParentComponent$;
      if (parentComp) {
        let root = parentComp;
        while (root.parent) root = root.parent;
        addVue3Root(root);
      }
      if (anyEl.__vue__) {
        let root = anyEl.__vue__;
        while (root.$parent) root = root.$parent;
        addVue2Root(root);
      }
    }

    let snapshot: FrameworkSnapshot | undefined;
    const bestVue3 = pickBestTree(vue3Roots, function buildVue3Candidate(r) {
      return buildVue3Tree(r);
    });
    if (bestVue3) {
      snapshot = { rootComponent: bestVue3, parentChain: [] };
    }

    // 尝试 React 16-19
    if (!snapshot) {
      const reactRoots: any[] = [];
      const seenReact = new Set<any>();
      function inspectReactEl(el: Element | null | undefined) {
        if (!el || typeof el !== "object") return;
        let ownKeys: string[];
        try {
          ownKeys = Object.getOwnPropertyNames(el);
        } catch {
          return;
        }
        for (const key of ownKeys) {
          if (
            key.startsWith("__reactContainer$") ||
            key.startsWith("__reactFiber$")
          ) {
            const fiber = (el as any)[key];
            if (!fiber || typeof fiber !== "object") continue;
            let curr = fiber;
            while (curr.return) curr = curr.return;
            const entryFiber = curr.child ?? curr;
            if (entryFiber && !seenReact.has(entryFiber)) {
              seenReact.add(entryFiber);
              reactRoots.push(entryFiber);
            }
          }
        }
      }

      for (const el of domCandidates) {
        inspectReactEl(el);
        inspectReactEl((el as any).firstElementChild);
      }

      const bestReact = pickBestTree(
        reactRoots,
        function buildReactCandidate(r) {
          return buildReactTree(r);
        }
      );
      if (bestReact) {
        snapshot = { rootComponent: bestReact, parentChain: [] };
      }
    }

    // 回退 Vue 2
    if (!snapshot && vue2Roots.length > 0) {
      const bestVue2 = pickBestTree(vue2Roots, function buildVue2Candidate(r) {
        return buildVue2Tree(r);
      });
      if (bestVue2) {
        snapshot = { rootComponent: bestVue2, parentChain: [] };
      }
    }

    // 全局状态采集
    let globalState: Record<string, unknown> | undefined;
    if (w) {
      const globalKeys = [
        "__NEXT_DATA__",
        "__INITIAL_STATE__",
        "__PRELOADED_STATE__",
        "__NUXT__",
        "__APP_STATE__",
        "__STORE__",
        "__store__",
        "__data__",
      ];
      const collected: Record<string, unknown> = {};
      for (const key of globalKeys) {
        try {
          const val = w[key];
          if (val === undefined) continue;
          const sanitized = sanitizeState(val, 0, 4, new WeakSet());
          if (sanitized !== undefined) collected[key] = sanitized;
        } catch {
          collected[key] = "[UNSERIALIZABLE]";
        }
      }
      if (Object.keys(collected).length > 0) {
        globalState = collected;
      }
    }

    const res: MainWorldFrameworkStateResult = {};
    if (snapshot) res.snapshot = snapshot;
    if (globalState) res.globalState = globalState;
    return res;
  } catch {
    return {};
  }
}
