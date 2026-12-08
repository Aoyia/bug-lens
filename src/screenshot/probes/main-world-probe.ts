import type { FrameworkProbeEntry } from "../../shared/protocol";

/**
 * 在页面主世界运行的框架组件探针。
 *
 * 为什么需要主世界：content script 运行在 Chrome 的隔离世界，页面框架
 * （Vue/React）挂在 DOM 元素上的 __vue__/__reactFiber$ 等 expando 属性
 * 属于页面主世界，content script 永远读不到。因此由 background 以
 * chrome.scripting.executeScript({ world: "MAIN" }) 将该函数序列化注入页面。
 *
 * 注意：该函数会被 toString() 序列化后注入，必须 100% 自包含——
 * 除类型（编译期擦除）与标准全局外不得引用任何模块作用域成员；
 * 内部辅助函数统一使用 function 声明，避免 esbuild keepNames 注入外部 __name helper。
 */
export function runMainWorldFrameworkProbe(
  probeIds: string[]
): Record<string, FrameworkProbeEntry | null> {
  const MAX_PATH = 8;
  const MAX_HOPS = 15;
  const SENSITIVE_VALUE_RE =
    /(password|token|secret|auth|cookie|authorization|jwt|bearer)/i;
  const SENSITIVE_KEY_RE =
    /(password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|authorization|credential|session_id|cookie|creditcard|card_number|cvv|ssn|idcard|id_card|phone|mobile|jwt|bearer|session|private|key)/i;
  const INTERNAL_KEY_RE = /^(__v_|\$\$typeof|_owner|_store|_self|_source)/;

  /** 路径标准化：将绝对路径、Vite/@fs、Webpack 虚拟路径归一化为相对路径 */
  function normalizeFilePath(filePath: any): string | undefined {
    if (!filePath || typeof filePath !== "string") return undefined;
    let p = filePath.replace(/\\/g, "/").trim().split("?")[0].split("#")[0];
    p = p.replace(/^\/@fs\//, "/").replace(/^webpack:\/\/\/?(?:\.\/)?/, "");

    const anchorMatch = p.match(
      /(?:^|\/)((?:src|app|components|views|pages|lib|e2e)\/.*)$/i
    );
    if (anchorMatch) return anchorMatch[1];

    const nmMatch = p.match(/(?:^|\/)(node_modules\/.*)$/i);
    if (nmMatch) return nmMatch[1];

    p = p.replace(/^[a-zA-Z]:\//, "").replace(/^(\.\/|\/)+/, "");
    return p || undefined;
  }

  /** 数据脱敏与防爆安全序列化 */
  function sanitizeValue(val: any, depth = 0, seen = new WeakSet()): any {
    if (val === null || val === undefined) return val;
    if (typeof val === "boolean" || typeof val === "number") return val;
    if (typeof val === "string") {
      return SENSITIVE_VALUE_RE.test(val) ? "[REDACTED_SENSITIVE_KEY]" : val;
    }
    if (typeof val === "function") return "[Function]";
    if (typeof val === "object") {
      if (
        (typeof Node !== "undefined" && val instanceof Node) ||
        (typeof Element !== "undefined" && val instanceof Element) ||
        typeof val.nodeType === "number" ||
        (typeof val.getAttribute === "function" &&
          (val.tagName !== undefined || val.nodeType !== undefined)) ||
        (typeof window !== "undefined" && val === window) ||
        (typeof document !== "undefined" && val === document)
      ) {
        return "[DOM Element]";
      }
      if (seen.has(val)) return "[Circular]";
      seen.add(val);
      if (depth >= 3) return "[Truncated]";
      if (Array.isArray(val)) {
        const out: any[] = [];
        const len = Math.min(val.length, 10);
        for (let i = 0; i < len; i++) {
          out.push(sanitizeValue(val[i], depth + 1, seen));
        }
        return out;
      }
      const res: Record<string, any> = {};
      const keys = Object.keys(val).slice(0, 20);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (INTERNAL_KEY_RE.test(k)) continue;
        res[k] = SENSITIVE_KEY_RE.test(k)
          ? "[REDACTED_SENSITIVE_KEY]"
          : sanitizeValue(val[k], depth + 1, seen);
      }
      return res;
    }
    const str = String(val);
    return SENSITIVE_VALUE_RE.test(str) ? "[REDACTED_SENSITIVE_KEY]" : str;
  }

  function extractVueState(vnodeOrVm: any): {
    props?: Record<string, unknown>;
    data?: Record<string, unknown>;
    componentFile?: string;
  } {
    let rawProps: any = null;
    let rawData: any = null;
    let filePath: string | undefined;

    if (vnodeOrVm) {
      const isVue2 =
        !vnodeOrVm.type && (vnodeOrVm._isVue || vnodeOrVm.$options);
      if (isVue2) {
        filePath =
          vnodeOrVm.$options?.__file || vnodeOrVm.constructor?.options?.__file;
        rawProps = vnodeOrVm.$props;
        rawData = vnodeOrVm.$data || vnodeOrVm._data;
      } else {
        filePath =
          vnodeOrVm.type?.__file ||
          vnodeOrVm.type?.__file_name ||
          vnodeOrVm.$options?.__file;
        rawProps =
          vnodeOrVm.props && typeof vnodeOrVm.props === "object"
            ? vnodeOrVm.props
            : vnodeOrVm.$props;

        // 优先提取 setupState（Vue 3 SFC / <script setup> / Composition API），支持 Ref 解包
        if (vnodeOrVm.setupState && typeof vnodeOrVm.setupState === "object") {
          const setupKeys = Object.keys(vnodeOrVm.setupState).filter(
            function isPublicSetupKey(k) {
              return !k.startsWith("__") && !k.startsWith("$");
            }
          );
          if (setupKeys.length > 0) {
            const s: Record<string, any> = {};
            for (let i = 0; i < setupKeys.length; i++) {
              const k = setupKeys[i];
              const val = vnodeOrVm.setupState[k];
              s[k] =
                val && typeof val === "object" && "__v_isRef" in val
                  ? val.value
                  : val;
            }
            rawData = s;
          }
        }

        // 兜底检查 Options API data / Vue 2 $data
        if (!rawData && vnodeOrVm.data && typeof vnodeOrVm.data === "object") {
          if (Object.keys(vnodeOrVm.data).length > 0) rawData = vnodeOrVm.data;
        } else if (!rawData && (vnodeOrVm.$data || vnodeOrVm._data)) {
          rawData = vnodeOrVm.$data || vnodeOrVm._data;
        }
      }
    }

    const cleanProps = rawProps ? sanitizeValue(rawProps) : undefined;
    const cleanData = rawData ? sanitizeValue(rawData) : undefined;

    return {
      props:
        cleanProps && Object.keys(cleanProps).length > 0
          ? cleanProps
          : undefined,
      data:
        cleanData && Object.keys(cleanData).length > 0 ? cleanData : undefined,
      componentFile: filePath ? normalizeFilePath(filePath) : undefined,
    };
  }

  /** 将有效组件名加入路径链，保留生产混淆单字母组件名 */
  function push(path: string[], name: string | undefined): void {
    if (!name || name === "undefined" || name === "Anonymous") return;
    const normalized = name.replace(/^<|>$/g, "");
    if (normalized && !path.includes(normalized)) path.push(normalized);
  }

  function buildVueEntry(
    rawPath: string[],
    version: 2 | 3,
    stateInfo: {
      props?: Record<string, unknown>;
      data?: Record<string, unknown>;
      componentFile?: string;
    }
  ): FrameworkProbeEntry | null {
    const fullPath = [...rawPath].reverse();
    if (fullPath.length === 0) return null;
    const res: FrameworkProbeEntry = {
      componentName: fullPath[fullPath.length - 1],
      componentPath: fullPath,
      framework: "vue",
      version,
      props: stateInfo.props,
      data: stateInfo.data,
    };
    if (stateInfo.componentFile) {
      res.componentFile = stateInfo.componentFile;
      res.filePath = stateInfo.componentFile;
    }
    return res;
  }

  /** 统一的 Vue 3 组件链遍历器（合并 __vueParentComponent$ / __vnode / __vue_app__ / DevTools hook 四条路径） */
  function walkVue3Chain(
    start: any,
    stepNext: (node: any) => any
  ): FrameworkProbeEntry | null {
    const rawPath: string[] = [];
    const stateInfo = extractVueState(start);
    let vnode = start;
    let hops = 0;
    while (vnode && hops < MAX_HOPS) {
      const type = vnode.type;
      if (!stateInfo.componentFile && (type?.__file || type?.__file_name)) {
        stateInfo.componentFile = normalizeFilePath(
          type.__file || type.__file_name
        );
      }
      push(rawPath, type?.name || type?.__name);
      vnode = stepNext(vnode);
      hops += 1;
      if (rawPath.length >= MAX_PATH) break;
    }
    return buildVueEntry(rawPath, 3, stateInfo);
  }

  function nextVue3Parent(node: any): any {
    return node.parent;
  }

  function nextVue3HookNode(node: any): any {
    return node.subTree?.component || node.parent;
  }

  function detectReact(
    el: Element,
    fiberKey: string
  ): FrameworkProbeEntry | null {
    const rawPath: string[] = [];
    const hostFiber = (el as any)[fiberKey];
    let debugSource: { fileName?: string; lineNumber?: number } | undefined =
      hostFiber?._debugSource;
    let compFiber: any = null;
    let fiber = hostFiber;
    let hops = 0;

    while (fiber && hops < MAX_HOPS) {
      if (!debugSource && fiber._debugSource) debugSource = fiber._debugSource;
      const type = fiber.type;
      const isHost = fiber.tag === 5 || typeof type === "string";

      if (!isHost) {
        if (!compFiber) compFiber = fiber;
        let name: string | undefined;
        if (typeof type === "function") {
          name = type.displayName || type.name;
        } else if (typeof type === "object" && type !== null) {
          name =
            type.displayName ||
            type.name ||
            type.render?.displayName ||
            type.render?.name ||
            type.type?.displayName ||
            type.type?.name;
        }
        if (name) push(rawPath, name);
      }

      fiber = fiber.return;
      hops += 1;
      if (rawPath.length >= MAX_PATH) break;
    }

    let cleanProps: Record<string, unknown> | undefined;
    let cleanData: Record<string, unknown> | undefined;

    if (compFiber) {
      const rawProps = compFiber.memoizedProps || compFiber.pendingProps;
      if (
        rawProps &&
        typeof rawProps === "object" &&
        !Array.isArray(rawProps)
      ) {
        const filtered: Record<string, unknown> = {};
        let filteredCount = 0;
        const propKeys = Object.keys(rawProps);
        for (let i = 0; i < propKeys.length; i++) {
          const k = propKeys[i];
          if (
            k === "children" ||
            k === "key" ||
            k === "ref" ||
            k.startsWith("__") ||
            INTERNAL_KEY_RE.test(k)
          ) {
            continue;
          }
          filtered[k] = rawProps[k];
          filteredCount += 1;
          if (filteredCount >= 20) break;
        }
        const sanitized = sanitizeValue(filtered);
        if (sanitized && Object.keys(sanitized).length > 0) {
          cleanProps = sanitized;
        }
      }

      const extractedData: Record<string, any> = {};
      if (compFiber.tag === 1) {
        const rawState = compFiber.stateNode?.state || compFiber.memoizedState;
        if (rawState && typeof rawState === "object") {
          Object.assign(extractedData, rawState);
        }
      } else if (
        compFiber.memoizedState &&
        typeof compFiber.memoizedState === "object" &&
        !("queue" in compFiber.memoizedState) &&
        !("next" in compFiber.memoizedState) &&
        !("memoizedState" in compFiber.memoizedState)
      ) {
        Object.assign(extractedData, compFiber.memoizedState);
      } else {
        let hook = compFiber.memoizedState;
        let hookHops = 0;
        let stateIdx = 0;
        let refIdx = 0;
        let memoIdx = 0;

        while (hook && typeof hook === "object" && hookHops < 30) {
          hookHops++;
          const mState = hook.memoizedState;
          const isEffect =
            mState &&
            typeof mState === "object" &&
            (typeof mState.create === "function" ||
              typeof mState.destroy === "function" ||
              ("tag" in mState && "create" in mState));

          if (!isEffect) {
            if (hook.queue && typeof hook.queue === "object") {
              extractedData[`useState_${stateIdx++}`] = mState;
            } else if (
              mState &&
              typeof mState === "object" &&
              "current" in mState &&
              hook.queue === null
            ) {
              const cur = mState.current;
              extractedData[`useRef_${refIdx++}`] =
                cur &&
                typeof cur === "object" &&
                (cur.nodeType !== undefined ||
                  (typeof Element !== "undefined" && cur instanceof Element))
                  ? "[DOM Element]"
                  : cur;
            } else if (
              Array.isArray(mState) &&
              mState.length === 2 &&
              Array.isArray(mState[1]) &&
              hook.queue === null
            ) {
              if (typeof mState[0] !== "function") {
                extractedData[`useMemo_${memoIdx++}`] = mState[0];
              }
            } else if (mState !== undefined && hook.queue !== undefined) {
              extractedData[`state_${stateIdx++}`] = mState;
            }
          }
          hook = hook.next;
        }
      }

      const sanitized = sanitizeValue(extractedData);
      if (sanitized && Object.keys(sanitized).length > 0) {
        cleanData = sanitized;
      }
    }

    const fullPath = [...rawPath].reverse();
    if (fullPath.length === 0 && !compFiber) return null;

    const compName =
      fullPath.length > 0
        ? fullPath[fullPath.length - 1]
        : typeof compFiber?.type === "function"
          ? compFiber.type.displayName || compFiber.type.name
          : undefined;

    const result: FrameworkProbeEntry = {
      componentName: compName,
      componentPath:
        fullPath.length > 0 ? fullPath : compName ? [compName] : undefined,
      framework: "react",
      version: 18,
    };

    if (debugSource) {
      const componentFile = normalizeFilePath(debugSource.fileName);
      if (componentFile) {
        result.componentFile = componentFile;
        result.filePath = componentFile;
      }
      if (
        typeof debugSource.lineNumber === "number" &&
        debugSource.lineNumber > 0
      ) {
        result.componentLine = debugSource.lineNumber;
      }
    }
    if (cleanProps !== undefined) result.props = cleanProps;
    if (cleanData !== undefined) result.data = cleanData;
    return result;
  }

  function detect(el: Element): FrameworkProbeEntry | null {
    try {
      // 1. React Fiber
      const ownNames = Object.getOwnPropertyNames(el);
      for (let i = 0; i < ownNames.length; i++) {
        const k = ownNames[i];
        if (
          k.startsWith("__reactFiber$") ||
          k.startsWith("__reactInternalInstance$")
        ) {
          return detectReact(el, k);
        }
      }

      // 2. Vue 3 / Vue 2 沿 DOM 向上探测
      let host: Element | null = el;
      while (host) {
        const anyHost = host as any;
        const vnode3 =
          anyHost.__vueParentComponent$ || anyHost.__vueParentComponent;
        if (vnode3) return walkVue3Chain(vnode3, nextVue3Parent);

        if (anyHost.__vnode?.component) {
          return walkVue3Chain(anyHost.__vnode.component, nextVue3Parent);
        }

        const vue2 = anyHost.__vue__;
        if (vue2) {
          const rawPath: string[] = [];
          const stateInfo = extractVueState(vue2);
          let vm = vue2;
          let hops = 0;
          while (vm && hops < MAX_HOPS) {
            const options = vm.$options;
            if (!stateInfo.componentFile && options?.__file) {
              stateInfo.componentFile = normalizeFilePath(options.__file);
            }
            push(rawPath, options?.name || options?._componentTag);
            vm = vm.$parent;
            hops += 1;
            if (rawPath.length >= MAX_PATH) break;
          }
          return buildVueEntry(rawPath, 2, stateInfo);
        }

        if (anyHost.__vue_app__?._instance) {
          return walkVue3Chain(anyHost.__vue_app__._instance, nextVue3Parent);
        }

        host = host.parentElement;
      }

      // 3. 兜底：通过 Vue DevTools Hook 注册的 Vue 3 应用实例
      const hook = (window as any).__VUE_DEVTOOLS_GLOBAL_HOOK__;
      if (hook?.apps?.length > 0) {
        for (let a = 0; a < hook.apps.length; a++) {
          const rawEntry = hook.apps[a];
          const rawApp =
            rawEntry?.app && typeof rawEntry.app === "object"
              ? rawEntry.app
              : rawEntry;
          const appInstance =
            rawApp?._instance || rawApp?._container?._vnode?.component;
          if (appInstance) {
            const entry = walkVue3Chain(appInstance, nextVue3HookNode);
            if (entry) return entry;
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  const results: Record<string, FrameworkProbeEntry | null> = {};
  try {
    const probeIdSet = new Set(probeIds);
    const els = document.querySelectorAll("[data-bug-lens-probe-id]");
    for (let i = 0; i < els.length; i++) {
      const el = els[i] as Element;
      const id = el.getAttribute("data-bug-lens-probe-id");
      if (id && probeIdSet.has(id)) {
        results[id] = detect(el);
      }
    }
  } catch {
    return results;
  }
  return results;
}
