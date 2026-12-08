import type {
  FrameworkComponentNode,
  FrameworkSnapshot,
} from "../../shared/protocol";
import { redactAndSanitizeState } from "../../domain/privacy-policy";

const VUE_SENSITIVE_KEY_REGEX =
  /(password|token|secret|auth|cookie|authorization|jwt|bearer)/i;

function redactAndSanitize(obj: any): any {
  return redactAndSanitizeState(
    obj,
    0,
    3,
    new WeakSet(),
    VUE_SENSITIVE_KEY_REGEX
  );
}

function pickFirstNonEmptyState(candidates: Array<any>): any {
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const sanitized = redactAndSanitize(candidate);
    if (
      sanitized &&
      typeof sanitized === "object" &&
      Object.keys(sanitized).length > 0
    ) {
      return sanitized;
    }
  }
  return undefined;
}

function extractVue3Component(
  comp: any,
  isTarget = false
): FrameworkComponentNode | undefined {
  if (!comp) return undefined;
  const rawName =
    comp.type?.__name || comp.type?.name || comp.type?.options?.name;
  const componentName =
    rawName && rawName !== "" ? rawName : "AnonymousComponent";

  const props = comp.props ? redactAndSanitize(comp.props) : undefined;
  const state = pickFirstNonEmptyState([
    comp.setupState,
    comp.devtoolsRawSetupState,
    comp.data,
  ]);

  return {
    framework: "vue",
    version: 3,
    componentName,
    props: props && Object.keys(props).length > 0 ? props : undefined,
    state,
    isTarget,
  };
}

function extractVue2Component(
  vm: any,
  isTarget = false
): FrameworkComponentNode | undefined {
  if (!vm) return undefined;
  const rawName = vm.$options?.name || vm.$options?._componentTag;
  const componentName =
    rawName && rawName !== "" ? rawName : "AnonymousComponent";

  const props = vm.$props ? redactAndSanitize(vm.$props) : undefined;
  const state = vm._data ? redactAndSanitize(vm._data) : undefined;

  return {
    framework: "vue",
    version: 2,
    componentName,
    props: props && Object.keys(props).length > 0 ? props : undefined,
    state: state && Object.keys(state).length > 0 ? state : undefined,
    isTarget,
  };
}

export function isVueProject(): boolean {
  if (typeof window === "undefined" || !document) return false;

  const w = window as any;
  if (
    w.__VUE__ ||
    w.Vue ||
    (w.__VUE_DEVTOOLS_GLOBAL_HOOK__?.apps &&
      w.__VUE_DEVTOOLS_GLOBAL_HOOK__.apps.length > 0)
  ) {
    return true;
  }

  try {
    if (
      document.querySelector("[data-v-app]") ||
      document.querySelector("[data-v-]") ||
      document.querySelector("#app[data-v-]")
    ) {
      return true;
    }
  } catch {}

  const candidates = [
    document.getElementById("app"),
    document.getElementById("__nuxt"),
    document.body,
  ];
  for (const el of candidates) {
    if (
      el &&
      ((el as any).__vue__ ||
        (el as any).__vue_app__ ||
        (el as any).__vueParentComponent ||
        (el as any).__vnode ||
        (el as any)._vnode)
    ) {
      return true;
    }
  }

  return false;
}

const MAX_VUE_TREE_NODES = 120;
const MAX_VUE_VNODE_DEPTH = 24;

function unwrapVue3AppRoot(entry: any): any {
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
  limit = 20,
  vnodeDepth = 0,
  visitedVnodes = new WeakSet<object>(),
  seenComps = new Set<any>()
): void {
  if (!vnode || out.length >= limit || vnodeDepth > MAX_VUE_VNODE_DEPTH) {
    return;
  }
  if (Array.isArray(vnode)) {
    for (const item of vnode) {
      if (out.length >= limit) break;
      collectVue3ChildComponents(
        item,
        ownerComp,
        out,
        limit,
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
      limit,
      vnodeDepth + 1,
      visitedVnodes,
      seenComps
    );
  }

  if (Array.isArray(vnode.children)) {
    for (const child of vnode.children) {
      if (out.length >= limit) break;
      collectVue3ChildComponents(
        child,
        ownerComp,
        out,
        limit,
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
      limit,
      vnodeDepth + 1,
      visitedVnodes,
      seenComps
    );
  }

  if (Array.isArray(vnode.dynamicChildren)) {
    for (const child of vnode.dynamicChildren) {
      if (out.length >= limit) break;
      collectVue3ChildComponents(
        child,
        ownerComp,
        out,
        limit,
        vnodeDepth + 1,
        visitedVnodes,
        seenComps
      );
    }
  }
}

function buildVueTree(
  comp: any,
  isVue3: boolean,
  depth = 0,
  maxDepth = 6,
  budget: { count: number } = { count: 0 }
): FrameworkComponentNode | undefined {
  if (!comp || depth > maxDepth || budget.count >= MAX_VUE_TREE_NODES) {
    return undefined;
  }

  const node = isVue3 ? extractVue3Component(comp) : extractVue2Component(comp);
  if (!node) return undefined;
  budget.count += 1;

  const children: FrameworkComponentNode[] = [];
  if (isVue3) {
    try {
      const childComps: any[] = [];
      collectVue3ChildComponents(comp.subTree, comp, childComps, 20);
      for (const childComp of childComps) {
        if (budget.count >= MAX_VUE_TREE_NODES) break;
        const childNode = buildVueTree(
          childComp,
          true,
          depth + 1,
          maxDepth,
          budget
        );
        if (childNode) {
          children.push(childNode);
        }
      }
    } catch {}
  } else {
    try {
      if (comp.$children) {
        let siblingCount = 0;
        for (const child of comp.$children) {
          if (siblingCount >= 20 || budget.count >= MAX_VUE_TREE_NODES) break;
          const childNode = buildVueTree(
            child,
            false,
            depth + 1,
            maxDepth,
            budget
          );
          if (childNode) {
            children.push(childNode);
            siblingCount++;
          }
        }
      }
    } catch {}
  }

  if (children.length > 0) {
    node.children = children;
  }

  return node;
}

export function detectVue(
  targetElement: HTMLElement
): FrameworkSnapshot | undefined {
  if (!targetElement) return undefined;

  if (!isVueProject()) {
    return undefined;
  }

  let curr: HTMLElement | null = targetElement;
  let vue3Comp: any = null;
  let vue2Vm: any = null;

  while (curr && curr !== document.body) {
    const comp3 =
      (curr as any).__vueParentComponent || (curr as any).__vnode?.component;
    if (comp3) {
      vue3Comp = comp3;
      break;
    }

    const vm2 = (curr as any).__vue__;
    if (vm2) {
      vue2Vm = vm2;
      break;
    }

    curr = curr.parentElement;
  }

  if (!vue3Comp && !vue2Vm) {
    return undefined;
  }

  const parentChain: FrameworkComponentNode[] = [];

  if (vue3Comp) {
    const targetComponent = extractVue3Component(vue3Comp, true);

    let parent = vue3Comp.parent;
    while (parent) {
      const node = extractVue3Component(parent);
      if (node) {
        parentChain.unshift(node);
      }
      parent = parent.parent;
    }

    let rootInstance =
      parentChain.length > 0
        ? (() => {
            let p = vue3Comp.parent;
            while (p && p.parent) p = p.parent;
            return p;
          })()
        : vue3Comp;
    if (!rootInstance) rootInstance = vue3Comp;

    const rootComponent = buildVueTree(rootInstance, true);

    return {
      targetComponent,
      rootComponent,
      parentChain,
    };
  }

  if (vue2Vm) {
    const targetComponent = extractVue2Component(vue2Vm, true);

    let parent = vue2Vm.$parent;
    while (parent) {
      const node = extractVue2Component(parent);
      if (node) {
        parentChain.unshift(node);
      }
      parent = parent.$parent;
    }

    const rootVm =
      parentChain.length > 0
        ? (() => {
            let p = vue2Vm.$parent;
            while (p && p.$parent) p = p.$parent;
            return p;
          })()
        : vue2Vm;

    const rootComponent = buildVueTree(rootVm, false);

    return {
      targetComponent,
      rootComponent,
      parentChain,
    };
  }

  return undefined;
}

function countTreeNodes(node: FrameworkComponentNode | undefined): number {
  if (!node) return 0;
  let total = 1;
  if (node.children) {
    for (const child of node.children) {
      total += countTreeNodes(child);
    }
  }
  return total;
}

function pickBestTree(
  roots: any[],
  isVue3: boolean
): FrameworkComponentNode | undefined {
  let bestTree: FrameworkComponentNode | undefined;
  let bestScore = -1;
  for (const root of roots) {
    const tree = buildVueTree(root, isVue3);
    if (!tree) continue;
    const nodeCount = countTreeNodes(tree);
    const namedBonus = tree.componentName !== "AnonymousComponent" ? 1 : 0;
    const score = nodeCount * 10 + namedBonus;
    if (score > bestScore) {
      bestScore = score;
      bestTree = tree;
    }
  }
  return bestTree;
}

/**
 * 独立证据流：无需目标元素，直接捕获整棵 Vue 组件树（脱敏）。
 * 优先使用 DevTools hook 暴露的根实例（兼容 DevTools v6 包装结构与 App._instance），
 * 其次扫描 [data-v-app] / #app / #__nuxt / micro-app-body / body 挂载节点。
 * 微前端 Vue 2 宿主与 Vue 3 子应用共存时，优先返回业务 Vue 3 组件树。
 */
export function captureVueTree(): FrameworkSnapshot | undefined {
  if (!isVueProject()) return undefined;

  const vue3Roots: any[] = [];
  const vue2Roots: any[] = [];
  const seenVue3 = new Set<any>();
  const seenVue2 = new Set<any>();

  const addVue3Root = (root: any) => {
    if (root && typeof root === "object" && !seenVue3.has(root)) {
      seenVue3.add(root);
      vue3Roots.push(root);
    }
  };
  const addVue2Root = (root: any) => {
    if (root && typeof root === "object" && !seenVue2.has(root)) {
      seenVue2.add(root);
      vue2Roots.push(root);
    }
  };

  try {
    const hook = (window as any).__VUE_DEVTOOLS_GLOBAL_HOOK__;
    if (hook?.apps && hook.apps.length > 0) {
      for (const appEntry of hook.apps) {
        addVue3Root(unwrapVue3AppRoot(appEntry));
      }
    }

    const domCandidates: any[] = [];
    const seenEls = new Set<any>();
    const pushEl = (el: any) => {
      if (el && typeof el === "object" && !seenEls.has(el)) {
        seenEls.add(el);
        domCandidates.push(el);
      }
    };

    try {
      const vApps = document.querySelectorAll?.("[data-v-app]");
      if (vApps) {
        for (let i = 0; i < Math.min(vApps.length, 10); i++) {
          pushEl(vApps[i]);
        }
      }
    } catch {}

    pushEl(document.getElementById?.("app"));
    pushEl(document.getElementById?.("__nuxt"));

    try {
      const microChildren = document.querySelectorAll?.("micro-app-body > *");
      if (microChildren) {
        for (let i = 0; i < Math.min(microChildren.length, 10); i++) {
          pushEl(microChildren[i]);
        }
      }
    } catch {}

    pushEl(document.body);
    try {
      const bodyChildren = (document.body as any)?.children;
      if (bodyChildren) {
        for (let i = 0; i < Math.min(bodyChildren.length, 20); i++) {
          pushEl(bodyChildren[i]);
        }
      }
    } catch {}

    for (const el of domCandidates) {
      const vueApp = el.__vue_app__;
      if (vueApp) {
        addVue3Root(unwrapVue3AppRoot(vueApp));
      }
      const vnodeComp = el._vnode?.component ?? el.__vnode?.component;
      if (vnodeComp) {
        let root = vnodeComp;
        while (root.parent) root = root.parent;
        addVue3Root(root);
      }
      const parentComp = el.__vueParentComponent ?? el.__vueParentComponent$;
      if (parentComp) {
        let root = parentComp;
        while (root.parent) root = root.parent;
        addVue3Root(root);
      }
      const vm2 = el.__vue__;
      if (vm2) {
        let root = vm2;
        while (root.$parent) root = root.$parent;
        addVue2Root(root);
      }
    }

    const bestVue3 = pickBestTree(vue3Roots, true);
    if (bestVue3) {
      return { rootComponent: bestVue3, parentChain: [] };
    }

    const bestVue2 = pickBestTree(vue2Roots, false);
    if (bestVue2) {
      return { rootComponent: bestVue2, parentChain: [] };
    }
  } catch {
    return undefined;
  }

  return undefined;
}
