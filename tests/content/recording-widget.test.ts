import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { RecordingWidget } from "../../src/entrypoints/content/collector/recording-widget.ts";
import {
  buildWidgetRootHtml,
  resolveDesktopSavingWidthPx,
} from "../../src/entrypoints/content/collector/widget/templates.ts";
import { t } from "../../src/shared/i18n.ts";

const WIDGET_SOURCE = resolve(
  process.cwd(),
  "src/entrypoints/content/collector/recording-widget.ts"
);
const WIDGET_SUBMODULES_DIR = resolve(
  process.cwd(),
  "src/entrypoints/content/collector/widget"
);

function readAllWidgetSources(): string {
  const mainSource = readFileSync(WIDGET_SOURCE, "utf8");
  const subSources = readdirSync(WIDGET_SUBMODULES_DIR)
    .filter((f) => f.endsWith(".ts"))
    .sort()
    .map((f) => readFileSync(resolve(WIDGET_SUBMODULES_DIR, f), "utf8"));
  return [mainSource, ...subSources].join("\n");
}

function loadDict(locale: "zh_CN" | "en") {
  return JSON.parse(
    readFileSync(
      resolve(process.cwd(), `src/_locales/${locale}/messages.json`),
      "utf8"
    )
  ) as Record<string, { message: string }>;
}

describe("RecordingWidget - Desktop Fluid Scale", () => {
  test("保存宽度按 1280–2560px 视口线性缩放并夹取在 224–256px", () => {
    assert.equal(resolveDesktopSavingWidthPx(900), 224);
    assert.equal(resolveDesktopSavingWidthPx(1280), 224);
    assert.equal(resolveDesktopSavingWidthPx(1512), 230);
    assert.equal(resolveDesktopSavingWidthPx(1920), 240);
    assert.equal(resolveDesktopSavingWidthPx(2560), 256);
    assert.equal(resolveDesktopSavingWidthPx(3840), 256);
  });

  test("模板包含截图专用隐藏属性，桌面与移动宿主均无条件隐藏", () => {
    const html = buildWidgetRootHtml({
      shortcutKeyText: "Alt+S",
      stopShortcutKeyText: "Ctrl+Shift+Y",
    });
    assert.match(
      html,
      /:host\(\[data-wbr-capture-hidden="true"\]\)\{display:none !important;\}/
    );
  });
});

function enableReducedMotion(): () => void {
  const win = globalThis.window as any;
  const originalMatchMedia = win.matchMedia;
  win.matchMedia = (query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false;
    },
  });
  return () => {
    win.matchMedia = originalMatchMedia;
  };
}

describe("RecordingWidget - Drag and Idle Dimming", () => {
  let widget: RecordingWidget;
  const storageMap = new Map<string, string>();
  let mockRootElement: any;

  const callbacks = {
    onStop: () => {},
    onMarkIssue: () => {},
    getStartedAtEpochMs: () => Date.now(),
    isIdlePaused: () => false,
  };

  beforeEach(() => {
    storageMap.clear();

    const sessionStorageMock = {
      getItem(key: string) {
        return storageMap.get(key) || null;
      },
      setItem(key: string, val: string) {
        storageMap.set(key, String(val));
      },
      removeItem(key: string) {
        storageMap.delete(key);
      },
      clear() {
        storageMap.clear();
      },
    };

    const listenersMap = new Map<any, Record<string, Function[]>>();

    const addListener = (target: any, type: string, fn: Function) => {
      let map = listenersMap.get(target);
      if (!map) {
        map = {};
        listenersMap.set(target, map);
      }
      if (!map[type]) map[type] = [];
      map[type].push(fn);
    };

    const removeListener = (target: any, type: string, fn: Function) => {
      const map = listenersMap.get(target);
      if (map && map[type]) {
        map[type] = map[type].filter((f) => f !== fn);
      }
    };

    const dispatch = (target: any, event: any) => {
      const type = typeof event === "string" ? event : event.type;
      const evt =
        typeof event === "object" && event !== null
          ? {
              stopPropagation: () => {},
              preventDefault: () => {},
              ...event,
            }
          : {
              type,
              stopPropagation: () => {},
              preventDefault: () => {},
            };
      const map = listenersMap.get(target);
      if (map && map[type]) {
        map[type].forEach((fn) => fn(evt));
      }
    };

    const dragHandle = {
      textContent: "⋮⋮",
      capturedPointerIds: [] as number[],
      releasedPointerIds: [] as number[],
      setPointerCapture(pointerId: number) {
        this.capturedPointerIds.push(pointerId);
      },
      releasePointerCapture(pointerId: number) {
        this.releasedPointerIds.push(pointerId);
      },
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
    };

    const dockBtn = {
      id: "__wbr_dock_btn__",
      title: "",
      attributes: {} as Record<string, string>,
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v);
        if (k === "title") this.title = String(v);
      },
      getAttribute(k: string) {
        return this.attributes[k];
      },
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      click() {
        dispatch(this, { type: "click" });
      },
    };

    const statusDot = {
      style: {} as Record<string, string>,
      capturedPointerIds: [] as number[],
      releasedPointerIds: [] as number[],
      setPointerCapture(pointerId: number) {
        this.capturedPointerIds.push(pointerId);
      },
      releasePointerCapture(pointerId: number) {
        this.releasedPointerIds.push(pointerId);
      },
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
    };

    const bubbleArrow = {
      id: "__wbr_widget_bubble_arrow__",
      style: {
        setProperty(prop: string, val: string) {
          (bubbleArrow.style as any)[prop] = val;
        },
      },
    };

    const stopBtn = {
      title: "",
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
    };

    const issueBtn = {
      disabled: false,
      title: "",
      textContent: "",
      style: { opacity: "1" },
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
    };

    const savingLabel = {
      textContent: "",
      offsetWidth: 0,
      classList: {
        add() {},
        remove() {},
      },
    };

    const savingPct = {
      textContent: "",
      style: {
        setProperty() {},
      },
    };

    const savingOrb = {
      style: {
        setProperty() {},
      },
    };

    const savingShellStyle: Record<string, any> = {
      width: "",
      setProperty(prop: string, val: string) {
        savingShellStyle[prop] = val;
      },
      removeProperty(prop: string) {
        savingShellStyle[prop] = "";
      },
    };
    const savingShell = {
      style: savingShellStyle,
      offsetWidth: 419,
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 419, height: 36 };
      },
    };

    const timerDisplay = {
      textContent: "00:00",
      _innerHTML: "",
      capturedPointerIds: [] as number[],
      releasedPointerIds: [] as number[],
      setPointerCapture(pointerId: number) {
        this.capturedPointerIds.push(pointerId);
      },
      releasePointerCapture(pointerId: number) {
        this.releasedPointerIds.push(pointerId);
      },
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(val: string) {
        this._innerHTML = val;
        this.textContent = val.replace(/<[^>]*>/g, "");
        const labelMatch = val.match(
          /class="__wbr_saving_label__[^"]*">([^<]*)</
        );
        if (labelMatch) savingLabel.textContent = labelMatch[1];
        const percentMatch = val.match(/class="__wbr_saving_pct__">([^<]*)</);
        if (percentMatch) savingPct.textContent = percentMatch[1];
      },
      querySelector(sel: string) {
        if (sel.includes("__wbr_saving_label__")) {
          return this._innerHTML.includes("__wbr_saving_label__")
            ? savingLabel
            : null;
        }
        return null;
      },
    };

    const recTag = {
      textContent: "REC",
      style: {},
      attributes: { "data-wbr-rec-idle": "true" } as Record<string, string>,
      setAttribute(key: string, value: string) {
        this.attributes[key] = String(value);
      },
      removeAttribute(key: string) {
        delete this.attributes[key];
      },
      getAttribute(key: string) {
        return this.attributes[key];
      },
    };

    const classSet = new Set<string>();
    const styleObj: Record<string, string> = {};

    const mobileArrow = {
      textContent: "‹",
      style: {},
    };

    const mobileMenuTimer = {
      textContent: "00:00",
      style: {},
    };

    const mobileStatusDot = {
      style: {} as Record<string, string>,
    };

    const mobileRecTag = {
      textContent: "REC",
      style: {} as Record<string, string>,
    };

    const mobileHealthMsg = {
      textContent: "",
      title: "",
      style: { display: "none" },
    };

    const mobileIssueLabel = {
      textContent: "标记截图",
    };

    const mobileTicketLabel = {
      textContent: "提工单",
    };

    const mobileStopLabel = {
      textContent: "结束并导出",
    };

    const mobileDiscardLabel = {
      textContent: "丢弃",
    };

    const mobileDockBtn = {
      id: "__wbr_mobile_dock_btn__",
      title: "靠左",
      attributes: { "aria-label": "靠左" } as Record<string, string>,
      _innerHTML: "",
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(val: string) {
        this._innerHTML = val;
        this.textContent = val.replace(/<[^>]*>/g, "");
      },
      textContent: "靠左",
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v);
        if (k === "title") this.title = String(v);
        if (k === "aria-label") this.attributes["aria-label"] = String(v);
      },
      getAttribute(k: string) {
        return this.attributes[k];
      },
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      click() {
        dispatch(this, { type: "click" });
      },
    };

    const mobileCloseBtn = {
      id: "__wbr_mobile_close_btn__",
      title: "",
      setAttribute(k: string, v: string) {},
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      click() {
        dispatch(this, { type: "click" });
      },
    };

    const mobileIssueBtn = {
      id: "__wbr_mobile_issue_btn__",
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      click() {
        dispatch(this, { type: "click" });
      },
    };

    const mobileTicketBtn = {
      id: "__wbr_mobile_ticket_btn__",
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      click() {
        dispatch(this, { type: "click" });
      },
    };

    const mobileStopBtn = {
      id: "__wbr_mobile_stop_btn__",
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      click() {
        dispatch(this, { type: "click" });
      },
    };

    const mobileDiscardBtn = {
      id: "__wbr_mobile_discard_btn__",
      textContent: "丢弃录制",
      classList: {
        add(cls: string) {},
        remove(cls: string) {},
      },
      style: {
        setProperty(k: string, v: string) {},
        removeProperty(k: string) {},
      },
      addEventListener(type: string, fn: Function) {
        addListener(this, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(this, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(this, evt);
      },
      click() {
        dispatch(this, { type: "click" });
      },
    };

    let rootInnerHTML = "";
    mockRootElement = {
      id: "__wbr_recording_widget__",
      get innerHTML() {
        return rootInnerHTML;
      },
      set innerHTML(val: string) {
        rootInnerHTML = val;
      },
      attributes: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      style: {
        ...styleObj,
        setProperty(prop: string, val: string) {
          styleObj[prop] = val;
          (mockRootElement.style as any)[prop] = val;
        },
        removeProperty(prop: string) {
          delete styleObj[prop];
          (mockRootElement.style as any)[prop] = "";
        },
      },
      classList: {
        add(cls: string) {
          classSet.add(cls);
        },
        remove(cls: string) {
          classSet.delete(cls);
        },
        contains(cls: string) {
          return classSet.has(cls);
        },
      },
      setAttribute(k: string, v: string) {
        this.attributes[k] = String(v);
        if (k === "data-wbr-mobile-mode")
          this.dataset.wbrMobileMode = String(v);
        if (k === "data-wbr-edge") this.dataset.wbrEdge = String(v);
        if (k === "data-wbr-suppressed") this.dataset.wbrSuppressed = String(v);
      },
      removeAttribute(k: string) {
        delete this.attributes[k];
        if (k === "data-wbr-mobile-mode") delete this.dataset.wbrMobileMode;
        if (k === "data-wbr-edge") delete this.dataset.wbrEdge;
        if (k === "data-wbr-suppressed") delete this.dataset.wbrSuppressed;
      },
      getAttribute(k: string) {
        return this.attributes[k];
      },
      getBoundingClientRect() {
        return { left: 100, top: 100, width: 200, height: 40 };
      },
      addEventListener(type: string, fn: Function) {
        addListener(mockRootElement, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(mockRootElement, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(mockRootElement, evt);
      },
      querySelector(sel: string) {
        if (sel === ".wbr-shell") return savingShell;
        if (sel.includes("__wbr_saving_orb__")) {
          return timerDisplay._innerHTML.includes("__wbr_saving_orb__")
            ? savingOrb
            : null;
        }
        if (sel.includes("__wbr_saving_pct__")) {
          return timerDisplay._innerHTML.includes("__wbr_saving_pct__")
            ? savingPct
            : null;
        }
        if (sel.includes("__wbr_saving_label__")) {
          return timerDisplay._innerHTML.includes("__wbr_saving_label__")
            ? savingLabel
            : null;
        }
        if (sel.includes("drag_handle")) return dragHandle;
        if (sel === "#__wbr_dock_btn__") return dockBtn;
        if (sel === ".__wbr_mobile_menu_header__ .__wbr_dot")
          return mobileStatusDot;
        if (sel === "[data-wbr-mobile-rec-tag]") return mobileRecTag;
        if (sel === ".__wbr_dot") return statusDot;
        if (sel.includes("stop_btn") && !sel.includes("mobile")) return stopBtn;
        if (sel.includes("issue_btn") && !sel.includes("mobile"))
          return issueBtn;
        if (sel.includes("widget_bubble_arrow")) return bubbleArrow;
        if (sel.includes("timer_display")) return timerDisplay;
        if (sel.includes("rec-tag")) return recTag;
        if (sel.includes("toast_action")) return toastActionBtn;
        if (sel.includes("mobile_arrow")) return mobileArrow;
        if (sel.includes("mobile_menu_timer")) return mobileMenuTimer;
        if (sel.includes("mobile_health_msg")) return mobileHealthMsg;
        if (sel.includes("mobile_ticket_label")) return mobileTicketLabel;
        if (sel.includes("mobile_stop_label")) return mobileStopLabel;
        if (sel.includes("mobile_discard_label")) return mobileDiscardLabel;
        if (sel.includes("mobile_issue_label")) return mobileIssueLabel;
        if (sel.includes("mobile_dock_btn")) return mobileDockBtn;
        if (sel.includes("mobile_close_btn")) return mobileCloseBtn;
        if (sel.includes("mobile_issue_btn")) return mobileIssueBtn;
        if (sel.includes("mobile_ticket_btn")) return mobileTicketBtn;
        if (sel.includes("mobile_stop_btn")) return mobileStopBtn;
        if (sel.includes("mobile_discard_btn")) return mobileDiscardBtn;
        return null;
      },
      remove() {},
    };

    const toastActionBtn = {
      id: "__wbr_toast_action__",
      textContent: "预览 ↗",
      style: {
        ...mockRootElement.style,
        color: "#165dff",
        textDecoration: "none",
        cursor: "pointer",
        cssText: "cursor: pointer;",
      },
      addEventListener: mockRootElement.addEventListener,
      removeEventListener: mockRootElement.removeEventListener,
      dispatchEvent: mockRootElement.dispatchEvent,
    };

    const appendedElements: any[] = [];
    const doc = {
      documentElement: {
        clientWidth: 1024,
        clientHeight: 768,
      },
      body: {
        appendChild(child: any) {
          appendedElements.push(child);
        },
      },
      createElement(tag: string) {
        let _innerHTML = "";
        const elStyle: any = {
          cssText: "",
          setProperty(prop: string, val: string) {
            elStyle[prop] = val;
            if (el.id === "__wbr_recording_widget__") {
              mockRootElement.style.setProperty(prop, val);
            }
          },
          removeProperty(prop: string) {
            delete elStyle[prop];
            elStyle[prop] = "";
            if (el.id === "__wbr_recording_widget__") {
              mockRootElement.style.removeProperty(prop);
            }
          },
        };
        const el: any = {
          id: "",
          style: elStyle,
          get innerHTML() {
            return _innerHTML;
          },
          set innerHTML(val: string) {
            _innerHTML = val;
            el.textContent = val.replace(/<[^>]*>/g, "");
            if (el.id === "__wbr_recording_widget__") {
              mockRootElement.innerHTML = val;
            }
          },
          textContent: "",
          attributes: {} as Record<string, string>,
          dataset: {} as Record<string, string>,
          setAttribute(k: string, v: string) {
            this.attributes[k] = String(v);
            if (el.id === "__wbr_recording_widget__") {
              mockRootElement.setAttribute(k, v);
            }
          },
          removeAttribute(k: string) {
            delete this.attributes[k];
            if (el.id === "__wbr_recording_widget__") {
              mockRootElement.removeAttribute(k);
            }
          },
          getAttribute(k: string) {
            return this.attributes[k];
          },
          remove() {
            const idx = appendedElements.indexOf(el);
            if (idx !== -1) appendedElements.splice(idx, 1);
          },
          querySelector(sel: string) {
            if (sel.includes("widget_bubble_arrow")) return bubbleArrow;
            return mockRootElement.querySelector(sel);
          },
          classList: mockRootElement.classList,
          addEventListener: mockRootElement.addEventListener,
          removeEventListener: mockRootElement.removeEventListener,
          dispatchEvent: mockRootElement.dispatchEvent,
          getBoundingClientRect() {
            if (el.id === "__wbr_widget_bubble__") {
              return { left: 0, top: 0, width: 320, height: 88 };
            }
            return mockRootElement.getBoundingClientRect();
          },
        };
        return el;
      },
      querySelector(sel: string) {
        if (sel === "#__wbr_recording_widget__") return mockRootElement;
        const found = appendedElements.find((e) => e.id && `#${e.id}` === sel);
        if (found) return found;
        return mockRootElement.querySelector(sel);
      },
      addEventListener() {},
    };

    const localStorageMock = {
      getItem(key: string) {
        return storageMap.get(key) || null;
      },
      setItem(key: string, val: string) {
        storageMap.set(key, String(val));
      },
      removeItem(key: string) {
        storageMap.delete(key);
      },
      clear() {
        storageMap.clear();
      },
    };

    storageMap.set("__wbr_widget_bubble_seen__", "true");

    let timeoutIdSeq = 1000;
    const pendingTimeouts = new Map<number, Function>();
    let intervalCallback: Function | undefined;
    const mockWindow: any = {
      innerWidth: 1200,
      innerHeight: 800,
      __WEB_BUG_REPORT_I18N__: {
        locale: "zh-CN",
        dict: loadDict("zh_CN"),
      },
      setInterval(fn: Function) {
        intervalCallback = fn;
        return 1;
      },
      clearInterval() {},
      setTimeout(fn: Function, ms: number) {
        if (ms === 1500 || ms === 8000 || ms === 250) {
          const id = ++timeoutIdSeq;
          pendingTimeouts.set(id, fn);
          return id;
        }
        return setTimeout(fn, ms) as any;
      },
      clearTimeout(id: any) {
        pendingTimeouts.delete(id);
        clearTimeout(id);
      },
      addEventListener(type: string, fn: Function) {
        addListener(mockWindow, type, fn);
      },
      removeEventListener(type: string, fn: Function) {
        removeListener(mockWindow, type, fn);
      },
      dispatchEvent(evt: any) {
        dispatch(mockWindow, evt);
      },
      visualViewport: {
        addEventListener(type: string, fn: Function) {
          addListener(mockWindow.visualViewport, type, fn);
        },
        removeEventListener(type: string, fn: Function) {
          removeListener(mockWindow.visualViewport, type, fn);
        },
        dispatchEvent(evt: any) {
          dispatch(mockWindow.visualViewport, evt);
        },
      },
      triggerIdleDimTimer() {
        // 触发最近一次仍处于 pending 状态的桌面闲置变淡计时器
        const ids = [...pendingTimeouts.keys()];
        const lastId = ids[ids.length - 1];
        if (lastId !== undefined) {
          const fn = pendingTimeouts.get(lastId)!;
          pendingTimeouts.delete(lastId);
          fn();
        }
      },
      triggerBubbleTimer() {
        const ids = [...pendingTimeouts.keys()];
        for (const id of ids) {
          const fn = pendingTimeouts.get(id);
          if (fn) {
            pendingTimeouts.delete(id);
            fn();
          }
        }
      },
      triggerInterval() {
        if (intervalCallback) intervalCallback();
      },
    };
    mockWindow.top = mockWindow;

    Object.defineProperty(globalThis, "document", {
      value: doc,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: mockWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      value: sessionStorageMock,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: localStorageMock,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    if (widget && (widget as any).container) {
      widget.unmount();
    }
  });

  const openMobileMenu = () => {
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      button: 0,
      clientX: 350,
      clientY: 400,
    });
    (globalThis.window as any).dispatchEvent({ type: "pointerup" });
    return (globalThis.document as any).querySelector("#__wbr_mobile_menu__");
  };

  test("mounts with drag handle and elements rendered", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    assert.equal((widget as any).container !== undefined, true);
    const dragHandle = mockRootElement.querySelector(".__wbr_drag_handle");
    assert.ok(dragHandle);
    assert.equal(dragHandle.textContent, "⋮⋮");
  });

  test("document.body 未就绪时并发 mount 只创建一个宿主和一个计时器", () => {
    const doc = globalThis.document as any;
    const win = globalThis.window as any;
    const mountedHosts: any[] = [];
    const activeIntervals = new Set<number>();
    let nextIntervalId = 1;

    win.setInterval = () => {
      const id = nextIntervalId++;
      activeIntervals.add(id);
      return id;
    };
    win.clearInterval = (id: number) => {
      activeIntervals.delete(id);
    };
    doc.body = null;
    doc.querySelectorAll = (selector: string) =>
      selector === "#__wbr_recording_widget__" ? [...mountedHosts] : [];

    widget = new RecordingWidget(callbacks);
    widget.mount();
    widget.mount();

    doc.body = {
      appendChild(child: any) {
        mountedHosts.push(child);
        return child;
      },
    };
    win.dispatchEvent({ type: "DOMContentLoaded" });

    assert.equal(mountedHosts.length, 1);
    assert.equal(activeIntervals.size, 1);
  });

  test("document.body 未就绪时 unmount 会取消待执行的 DOMContentLoaded 挂载", () => {
    const doc = globalThis.document as any;
    const win = globalThis.window as any;
    const mountedHosts: any[] = [];

    doc.body = null;
    doc.querySelectorAll = (selector: string) =>
      selector === "#__wbr_recording_widget__" ? [...mountedHosts] : [];

    widget = new RecordingWidget(callbacks);
    widget.mount();
    widget.unmount();

    doc.body = {
      appendChild(child: any) {
        mountedHosts.push(child);
        return child;
      },
    };
    win.dispatchEvent({ type: "DOMContentLoaded" });

    assert.equal(mountedHosts.length, 0);
  });

  test("mount 会清理文档中已有的同名旧宿主", () => {
    const doc = globalThis.document as any;
    const activeHosts: any[] = [];
    const staleHost = {
      id: "__wbr_recording_widget__",
      remove() {
        const index = activeHosts.indexOf(staleHost);
        if (index !== -1) activeHosts.splice(index, 1);
      },
    };
    activeHosts.push(staleHost);
    doc.body = {
      appendChild(child: any) {
        activeHosts.push(child);
        return child;
      },
    };
    doc.querySelectorAll = (selector: string) =>
      selector === "#__wbr_recording_widget__" ? [...activeHosts] : [];

    widget = new RecordingWidget(callbacks);
    widget.mount();

    assert.equal(activeHosts.length, 1);
    assert.notEqual(activeHosts[0], staleHost);
    assert.equal(activeHosts[0].id, "__wbr_recording_widget__");
  });

  test("桌面常驻完整条在闲置 1.5 秒后变淡，并在鼠标移入时恢复亮度", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    assert.equal(mockRootElement.classList.contains("__wbr_idle_dim__"), false);

    (globalThis.window as any).triggerIdleDimTimer();

    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      true,
      "桌面完整条应在闲置超时后变淡"
    );

    mockRootElement.dispatchEvent({ type: "mouseenter" });
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "鼠标移入后应立即恢复完整亮度"
    );
  });

  test("悬停期间保持明亮，鼠标移出后才启动 1.5 秒闲置变淡计时", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    // 鼠标悬停：即使闲置计时器到点也不应变淡
    mockRootElement.dispatchEvent({ type: "mouseenter" });
    (globalThis.window as any).triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "悬停期间完整条必须保持明亮"
    );

    // 悬停期间移动鼠标：持续保持明亮
    mockRootElement.dispatchEvent({ type: "mousemove" });
    (globalThis.window as any).triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "悬停移动时完整条必须持续保持明亮"
    );

    // 鼠标移出后才开始闲置变淡倒计时
    mockRootElement.dispatchEvent({ type: "mouseleave" });
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "鼠标移出时不应立即变淡"
    );
    (globalThis.window as any).triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      true,
      "鼠标移出且 1.5 秒超时后完整条应变淡"
    );
  });

  test("resets saved position to default on explicit resetPosition for a new recording session", () => {
    sessionStorage.setItem(
      "__wbr_widget_pos__",
      JSON.stringify({ right: "120px", top: "240px" })
    );

    widget = new RecordingWidget(callbacks);
    widget.resetPosition();

    assert.equal(
      sessionStorage.getItem("__wbr_widget_pos__"),
      null,
      "Saved position should be cleared when starting a new recording session"
    );
  });

  test("restores saved drag position on re-mount within the same session", () => {
    sessionStorage.setItem(
      "__wbr_widget_pos__",
      JSON.stringify({ right: "120px", top: "240px" })
    );

    widget = new RecordingWidget(callbacks);
    widget.mount();

    // 同一会话内重挂载（标记问题后返回）应恢复用户拖拽的位置，
    // 而非跳回默认右下角遮挡页面内容
    assert.equal(
      sessionStorage.getItem("__wbr_widget_pos__"),
      JSON.stringify({ right: "120px", top: "240px" }),
      "Saved position should survive re-mount within the same session"
    );
    assert.equal(
      mockRootElement.style.top,
      "240px",
      "Widget should restore the saved top position"
    );
    assert.equal(
      mockRootElement.style.right,
      "120px",
      "Widget should restore the saved right position"
    );
    assert.equal(
      mockRootElement.style.bottom,
      "auto",
      "Widget should clear bottom when restoring top/right position"
    );
    assert.equal(
      mockRootElement.style.left,
      "auto",
      "Widget should clear left when restoring top/right position"
    );
  });

  test("clamps restored position to current viewport bounds", () => {
    // 窗口比保存位置时更小：保存的 right/top 超出视口，应被钳制回可视范围
    sessionStorage.setItem(
      "__wbr_widget_pos__",
      JSON.stringify({ right: "5000px", top: "3000px" })
    );

    widget = new RecordingWidget(callbacks);
    widget.mount();

    const rect = mockRootElement.getBoundingClientRect(); // width 200, height 40
    const maxRight = 1200 - rect.width; // 1000
    const maxTop = 800 - rect.height; // 760
    assert.equal(
      mockRootElement.style.top,
      `${maxTop}px`,
      "Restored top should be clamped to the visible viewport"
    );
    assert.equal(
      mockRootElement.style.right,
      `${maxRight}px`,
      "Restored right should be clamped to the visible viewport"
    );
  });

  test("sessionId 匹配时恢复已保存位置（例如在同一次会话内刷新页面）", () => {
    sessionStorage.setItem(
      "__wbr_widget_pos__",
      JSON.stringify({ sessionId: "session-123", right: "150px", top: "180px" })
    );

    widget = new RecordingWidget({
      ...callbacks,
      getSessionId: () => "session-123",
    });
    widget.mount();

    assert.equal(
      mockRootElement.style.top,
      "180px",
      "匹配 sessionId 时应恢复位置"
    );
    assert.equal(
      mockRootElement.style.right,
      "150px",
      "匹配 sessionId 时应恢复位置"
    );
  });

  test("sessionId 不匹配时不恢复位置（新会话已开始）", () => {
    mockRootElement.style.top = "";
    mockRootElement.style.right = "";

    sessionStorage.setItem(
      "__wbr_widget_pos__",
      JSON.stringify({ sessionId: "old-session", right: "150px", top: "180px" })
    );

    widget = new RecordingWidget({
      ...callbacks,
      getSessionId: () => "new-session",
    });
    widget.mount();

    assert.equal(
      mockRootElement.style.top,
      "",
      "来自其他会话的已保存位置应被忽略"
    );
    assert.equal(
      mockRootElement.style.right,
      "",
      "来自其他会话的已保存位置应被忽略"
    );
  });

  test("setSavingState(false) restores interactive state after a failed stop", () => {
    const startMs = Date.now() - 10_000; // 已录制 10 秒
    widget = new RecordingWidget({
      ...callbacks,
      getStartedAtEpochMs: () => startMs,
    });
    widget.mount();

    const timerDisplay = mockRootElement.querySelector(
      "#__wbr_timer_display__"
    );
    assert.equal(timerDisplay.textContent, "00:10");

    // 进入保存中：隐藏交互（saving class）、冻结计时并显示 spinner 文案
    widget.setSavingState(true);
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), true);
    assert.match(timerDisplay.innerHTML, /__wbr_spinner/);
    assert.notEqual(timerDisplay.textContent, "00:10");

    // 停止失败后恢复：saving 样式移除、计时显示回到 mm:ss、计时器重新运行
    widget.setSavingState(false);
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), false);
    assert.equal(timerDisplay.textContent, "00:10");

    // 计时器已重启：再次触发 interval 仍正常刷新显示（不再残留 spinner）
    (globalThis.window as any).triggerInterval();
    assert.equal(timerDisplay.textContent, "00:10");
    assert.match(timerDisplay.textContent, /^\d{2}:\d{2}$/);
  });

  test("导出保存态渲染状态光球、固定长条与单调递增百分比", () => {
    const restoreReducedMotion = enableReducedMotion();
    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();

      widget.setSavingState(true, undefined, {
        kind: "export",
        exportMode: "ai",
      });

      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-kind"),
        "export"
      );
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-done"),
        undefined
      );
      assert.ok(
        mockRootElement.querySelector(".__wbr_saving_orb__"),
        "导出保存态必须渲染状态光球"
      );
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_ring__"),
        null,
        "进度环不得继续作为第二套进度编码"
      );
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_pct__").textContent,
        "12%"
      );

      widget.updateSavingProgress({
        sessionId: "saving-export",
        phase: "finalizing",
        percent: 22,
        exportMode: "ai",
      });
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_label__").textContent,
        t("savingPhaseFinalizing")
      );
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_pct__").textContent,
        "22%"
      );

      widget.updateSavingProgress({
        sessionId: "saving-export",
        phase: "assembling",
        percent: 41,
        exportMode: "ai",
      });
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_label__").textContent,
        t("savingPhaseAssembling")
      );
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_pct__").textContent,
        "41%"
      );

      widget.updateSavingProgress({
        sessionId: "saving-export",
        phase: "assembling",
        percent: 24,
        exportMode: "ai",
      });
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_pct__").textContent,
        "41%",
        "更低的后到百分比不得让视觉进度回退"
      );
    } finally {
      restoreReducedMotion();
    }
  });

  test("快速导出会合并中间阶段并保证文案最短停留", () => {
    const win = globalThis.window as any;
    const perf = globalThis.performance;
    const originalSetTimeout = win.setTimeout;
    const originalClearTimeout = win.clearTimeout;
    const originalPerfNow = perf.now;

    let nowMs = 10_000;
    let nextTimerId = 9000;
    let captureLabelTimers = false;
    const scheduled = new Map<number, { fn: () => void; ms: number }>();

    perf.now = () => nowMs;
    win.setTimeout = (fn: () => void, ms: number) => {
      if (captureLabelTimers && ms > 250 && ms <= 420) {
        const id = ++nextTimerId;
        scheduled.set(id, { fn, ms });
        return id;
      }
      return originalSetTimeout(fn, ms);
    };
    win.clearTimeout = (id: number) => {
      if (scheduled.delete(id)) return;
      originalClearTimeout(id);
    };

    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();

      widget.setSavingState(true, undefined, {
        kind: "export",
        exportMode: "ai",
      });
      const label = () =>
        mockRootElement.querySelector(".__wbr_saving_label__").textContent;
      assert.equal(label(), t("savingPhaseFinalizing"));

      // 经过 50ms 后快速连续到达 assembling 和 packing
      captureLabelTimers = true;
      nowMs += 50;
      widget.updateSavingProgress({
        sessionId: "saving-fast",
        phase: "assembling",
        percent: 38,
        exportMode: "ai",
      });
      assert.equal(scheduled.size, 1);

      nowMs += 20;
      widget.updateSavingProgress({
        sessionId: "saving-fast",
        phase: "packing",
        percent: 62,
        exportMode: "ai",
      });

      assert.equal(
        label(),
        t("savingPhaseFinalizing"),
        "阶段切换前必须保留当前文案的最短停留"
      );
      assert.equal(
        scheduled.size,
        1,
        "前一个待定阶段定时器应被取消并合并为最新阶段定时器"
      );

      const pendingEntry = Array.from(scheduled.values())[0];
      assert.ok(pendingEntry.ms > 0 && pendingEntry.ms <= 370);

      // 模拟最短停留结束并触发定时器回调
      nowMs += pendingEntry.ms;
      scheduled.clear();
      pendingEntry.fn();

      assert.equal(
        label(),
        t("savingPhasePacking"),
        "快速阶段必须合并，只显示最新文案"
      );
      assert.notEqual(label(), t("savingPhaseAssembling"));

      widget.updateSavingProgress({
        sessionId: "saving-fast",
        phase: "done",
        percent: 100,
        exportMode: "ai",
      });
      assert.equal(label(), t("savingDoneAi"));
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-done"),
        "true"
      );
    } finally {
      perf.now = originalPerfNow;
      win.setTimeout = originalSetTimeout;
      win.clearTimeout = originalClearTimeout;
    }
  });

  test("桌面进入保存态先锁定原宽度再 FLIP 到视口响应宽度，失败退出时清理形变状态", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    widget.setSavingState(true);

    assert.equal(
      mockRootElement.classList.contains("__wbr_saving_morph__"),
      true,
      "桌面保存态必须启动 FLIP 宽度形变"
    );
    assert.equal(
      (widget as any).ctx.renderRoot.querySelector(".wbr-shell").style.width,
      "224px",
      "1200px 视口应回退到保存胶囊 224px 最小宽度"
    );

    widget.setSavingState(false);
    assert.equal(
      mockRootElement.classList.contains("__wbr_saving_morph__"),
      false,
      "保存失败退出时必须移除形变过渡状态"
    );
    assert.equal(
      (widget as any).ctx.renderRoot.querySelector(".wbr-shell").style.width,
      "",
      "退出保存态后不得残留显式宽度"
    );
  });

  test("桌面保存形变在 1280px、1920px、2560px 视口使用对应响应目标宽度", () => {
    const win = globalThis.window as any;
    const cases = [
      [1280, "224px"],
      [1920, "240px"],
      [2560, "256px"],
    ] as const;

    for (const [viewportWidth, expectedWidth] of cases) {
      win.innerWidth = viewportWidth;
      widget = new RecordingWidget(callbacks);
      widget.mount();

      widget.setSavingState(true);
      assert.equal(
        (widget as any).ctx.renderRoot.querySelector(".wbr-shell").style.width,
        expectedWidth,
        `${viewportWidth}px 视口应形变到 ${expectedWidth}`
      );

      widget.setSavingState(false);
      widget.unmount();
    }
  });

  test("桌面保存形变优先采用 getComputedStyle 解析后的 --wbr-saving-w", () => {
    const win = globalThis.window as any;
    const previousGetComputedStyle = win.getComputedStyle;
    win.innerWidth = 1920;
    win.getComputedStyle = () => ({
      getPropertyValue(property: string) {
        assert.equal(property, "--wbr-saving-w");
        return "231px";
      },
    });

    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      widget.setSavingState(true);

      assert.equal(
        (widget as any).ctx.renderRoot.querySelector(".wbr-shell").style.width,
        "231px",
        "已解析的 CSS 自定义属性应优先于视口公式"
      );

      widget.setSavingState(false);
    } finally {
      if (previousGetComputedStyle === undefined) {
        delete win.getComputedStyle;
      } else {
        win.getComputedStyle = previousGetComputedStyle;
      }
    }
  });

  test("未解析的 clamp 宽度会安全回退到视口公式", () => {
    const win = globalThis.window as any;
    const previousGetComputedStyle = win.getComputedStyle;
    win.innerWidth = 1920;
    win.getComputedStyle = () => ({
      getPropertyValue(property: string) {
        assert.equal(property, "--wbr-saving-w");
        return "clamp(224px, calc(192px + 2.5vw), 256px)";
      },
    });

    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      widget.setSavingState(true);

      assert.equal(
        (widget as any).ctx.renderRoot.querySelector(".wbr-shell").style.width,
        "240px",
        "非纯像素的 clamp 字符串不得被 parseFloat 误解析"
      );

      widget.setSavingState(false);
    } finally {
      if (previousGetComputedStyle === undefined) {
        delete win.getComputedStyle;
      } else {
        win.getComputedStyle = previousGetComputedStyle;
      }
    }
  });

  test("丢弃保存态与导出进度完全隔离", async () => {
    const restoreReducedMotion = enableReducedMotion();
    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      widget.setSavingState(true, t("discarding"), { kind: "discard" });

      const timerDisplay = mockRootElement.querySelector(
        "#__wbr_timer_display__"
      );
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-kind"),
        "discard"
      );
      assert.match(timerDisplay.innerHTML, /__wbr_discard_pulse__/);
      assert.doesNotMatch(timerDisplay.innerHTML, /__wbr_saving_pct__/);
      assert.doesNotMatch(timerDisplay.innerHTML, /__wbr_saving_ring__/);
      const discardHtml = timerDisplay.innerHTML;

      widget.updateSavingProgress({
        sessionId: "discard-isolated",
        phase: "done",
        percent: 100,
        exportMode: "ai",
      });
      await widget.completeSavingVisual(t("savingDoneAi"), 0);

      assert.equal(timerDisplay.innerHTML, discardHtml);
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-done"),
        undefined
      );
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-kind"),
        "discard"
      );
    } finally {
      restoreReducedMotion();
    }
  });

  test("completeSavingVisual 展示翠绿对勾完成态并在退出保存态时恢复计时格式", async () => {
    const restoreReducedMotion = enableReducedMotion();
    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      widget.setSavingState(true, undefined, {
        kind: "export",
        exportMode: "ai",
      });

      await widget.completeSavingVisual(t("savingDoneAi"), 0);

      const timerDisplay = mockRootElement.querySelector(
        "#__wbr_timer_display__"
      );
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-done"),
        "true"
      );
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_label__").textContent,
        t("savingDoneAi")
      );
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_pct__").textContent,
        "100%"
      );
      assert.ok(
        mockRootElement.querySelector(".__wbr_saving_orb__"),
        "完成态应将状态光球切换为翠绿对勾"
      );
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_ring__"),
        null,
        "完成态不得恢复旧进度环"
      );

      widget.setSavingState(false);
      assert.equal(mockRootElement.classList.contains("__wbr_saving__"), false);
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-kind"),
        undefined
      );
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-done"),
        undefined
      );
      assert.match(timerDisplay.textContent, /^\d{2}:\d{2}$/);
    } finally {
      restoreReducedMotion();
    }
  });

  test("document.hidden 时 completeSavingVisual 立即完成且不安排视觉保持计时器", async () => {
    const win = globalThis.window as any;
    const originalSetTimeout = win.setTimeout;
    let holdTimerScheduled = false;
    win.setTimeout = (fn: () => void, ms: number) => {
      if (ms === 560) {
        holdTimerScheduled = true;
        return 9876;
      }
      return originalSetTimeout(fn, ms);
    };
    Object.defineProperty(globalThis.document, "hidden", {
      value: true,
      configurable: true,
    });

    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      widget.setSavingState(true, undefined, {
        kind: "export",
        exportMode: "ai",
      });

      await widget.completeSavingVisual(t("savingDoneAi"), 560);

      assert.equal(holdTimerScheduled, false);
      assert.equal(
        mockRootElement.querySelector(".__wbr_saving_pct__").textContent,
        "100%"
      );
      assert.equal(
        mockRootElement.getAttribute("data-wbr-saving-done"),
        "true"
      );
    } finally {
      win.setTimeout = originalSetTimeout;
      delete (globalThis.document as any).hidden;
    }
  });

  test("deducts paused duration correctly in timer display when idle paused", () => {
    let isPaused = false;
    let pausedDurationMs = 0;
    const startMs = Date.now() - 10_000; // 已经开始录制 10 秒

    const testCallbacks = {
      ...callbacks,
      getStartedAtEpochMs: () => startMs,
      isIdlePaused: () => isPaused,
      getPausedDurationMs: () => pausedDurationMs,
    };

    widget = new RecordingWidget(testCallbacks);
    widget.mount();

    // 初始运行状态：已录制 10 秒，显示 00:10
    (globalThis.window as any).triggerInterval();
    const timerDisplay = mockRootElement.querySelector(
      "#__wbr_timer_display__"
    );
    assert.equal(timerDisplay.textContent, "00:10");

    // 切换为闲置暂停状态，暂停了 4 秒
    isPaused = true;
    pausedDurationMs = 4_000;
    (globalThis.window as any).triggerInterval();

    // 应扣除 4 秒暂停时间：显示 00:06，左侧 Tag 显示本地化闲置暂停文案
    assert.equal(timerDisplay.textContent, "00:06");
    const recTag = mockRootElement.querySelector("[data-wbr-rec-tag]");
    assert.equal(recTag?.textContent, t("idlePaused"));
  });

  test("setIssueSelecting(false) restores mark-issue button after a cancelled selection", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    const issueBtn = mockRootElement.querySelector(
      "#__wbr_issue_btn__"
    ) as unknown as {
      disabled: boolean;
      textContent: string;
      style: { opacity: string };
    };
    assert.ok(issueBtn, "Issue button should exist in widget");
    assert.equal(issueBtn.disabled, false);

    // 进入选择模式（proceedToIssueSelection）：按钮禁用并显示「选择中…」
    widget.setIssueSelecting(true);
    assert.equal(issueBtn.disabled, true);
    assert.equal(issueBtn.textContent, t("selecting"));
    assert.equal(issueBtn.style.opacity, ".72");

    // 取消选择后恢复（onCancel 路径）：按钮可用、文案回到「标记问题 (快捷键)」
    widget.setIssueSelecting(false);
    assert.equal(issueBtn.disabled, false);
    assert.equal(
      issueBtn.textContent,
      `${t("markIssue")} (${widget.shortcutKeyText})`
    );
    assert.equal(issueBtn.style.opacity, "1");
  });

  test("卸载并重新挂载会自动清除 isSelectingIssue 状态", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    widget.setIssueSelecting(true);
    widget.unmount();
    widget.mount();

    const issueBtn = mockRootElement.querySelector(
      "#__wbr_issue_btn__"
    ) as unknown as {
      disabled: boolean;
      textContent: string;
      style: { opacity: string };
    };
    assert.equal(
      issueBtn.disabled,
      false,
      "重新挂载后标记按钮不得处于禁用状态"
    );
    assert.equal(
      issueBtn.textContent,
      `${t("markIssue")} (${widget.shortcutKeyText})`,
      "重新挂载后标记按钮必须恢复默认文本"
    );
  });

  test("shows toast notification with zen light style consistent with preview page", () => {
    widget = new RecordingWidget(callbacks);
    widget.showToast("测试提示文本");

    const toast = document.querySelector("#__wbr_toast__") as HTMLElement;
    assert.ok(toast, "Toast element should exist in DOM");
    assert.match(toast.textContent || "", /测试提示文本/);
    assert.match(toast.style.cssText, /background:\s*#ffffff/);
    assert.match(toast.style.cssText, /color:\s*#1d2129/);
    assert.match(
      toast.style.cssText,
      /border:\s*1px solid rgba\(0,\s*0,\s*0,\s*0\.08\)/
    );
  });

  test("shows an error toast with a red icon", () => {
    widget = new RecordingWidget(callbacks);
    widget.showToast("导出失败", 2800, "error");

    const toast = document.querySelector("#__wbr_toast__") as HTMLElement;
    assert.ok(toast, "Toast element should exist in DOM");
    assert.match(toast.textContent || "", /导出失败/);
    assert.match(toast.innerHTML, /color:#d5484c/);
  });

  test("录制挂件 showToast 支持双行渲染", () => {
    widget = new RecordingWidget(callbacks);
    widget.showToast("主标题\n副标题 (按 ⌘V 粘贴)");
    const toast = document.querySelector("#__wbr_toast__") as HTMLElement;
    assert.ok(toast, "页面必须渲染 #__wbr_toast__");
    assert.ok(toast.innerHTML.includes("主标题"), "Toast 应包含主标题");
    assert.ok(toast.innerHTML.includes("副标题"), "Toast 应包含副标题");
    assert.ok(
      toast.innerHTML.includes("<kbd"),
      "Toast 中的快捷键应被包装为 kbd 键帽"
    );
  });

  test("录制挂件 showToast 支持右侧独立操作按钮并响应点击与悬停", () => {
    widget = new RecordingWidget(callbacks);
    let clicked = false;
    widget.showToast("主标题\n副标题", 5000, "normal", {
      label: "预览 ↗",
      onClick: () => {
        clicked = true;
      },
    });

    const toast = document.querySelector("#__wbr_toast__") as HTMLElement;
    assert.ok(toast, "页面必须渲染 #__wbr_toast__");
    assert.ok(
      toast.innerHTML.includes('data-wbr-toast-action-slot="true"'),
      "Toast 应将操作按钮渲染在右侧独立槽位中"
    );
    assert.ok(
      !toast.innerHTML.includes("·"),
      "操作按钮不应再用中点分隔符拼接在副文案末尾"
    );
    const actionBtn = toast.querySelector(
      "#__wbr_toast_action__"
    ) as HTMLElement;
    assert.ok(actionBtn, "Toast 中应渲染操作按钮 #__wbr_toast_action__");
    assert.equal(actionBtn.textContent, "预览 ↗");
    assert.match(actionBtn.style.cssText, /cursor:\s*pointer/);

    // 触发鼠标悬停与移出
    actionBtn.dispatchEvent({ type: "mouseenter" } as unknown as Event);
    assert.equal(actionBtn.style.color, "#0e42d2");
    assert.equal(actionBtn.style.backgroundColor, "rgba(22, 93, 255, 0.12)");
    actionBtn.dispatchEvent({ type: "mouseleave" } as unknown as Event);
    assert.equal(actionBtn.style.color, "#165dff");
    assert.equal(actionBtn.style.backgroundColor, "rgba(22, 93, 255, 0.06)");

    // 点击操作按钮触发回调
    actionBtn.dispatchEvent({
      type: "click",
      stopPropagation: () => {},
    } as unknown as Event);
    assert.equal(clicked, true, "点击操作按钮必须触发 onClick 回调");
  });

  test("录制挂件 showToast 支持 3 行独立渲染且操作按钮右置并与副标题解耦", () => {
    widget = new RecordingWidget(callbacks);
    widget.showToast(
      "主标题\n副标题 (按 ⌘V 粘贴)\n第三行引导提示",
      6000,
      "normal",
      {
        label: "预览 ↗",
        onClick: () => {},
      }
    );

    const toast = document.querySelector("#__wbr_toast__") as HTMLElement;
    assert.ok(toast, "页面必须渲染 #__wbr_toast__");
    assert.match(
      toast.innerHTML,
      /<div[^>]*>主标题<\/div>/,
      "第 1 行主标题应渲染在独立 div 中"
    );
    assert.match(
      toast.innerHTML,
      /<div[^>]*>副标题 \(按 <kbd[^>]*>⌘V<\/kbd> 粘贴\)<\/div>/,
      "第 2 行副标题应独立渲染，不混入操作按钮"
    );
    assert.match(
      toast.innerHTML,
      /<div data-wbr-toast-action-slot="true"[^>]*><span id="__wbr_toast_action__"[^>]*>预览 ↗<\/span><\/div>/,
      "操作按钮应渲染在右侧独立槽位中"
    );
    assert.match(
      toast.innerHTML,
      /<div[^>]*border-top:1px solid rgba\(0,0,0,0\.06\)!important;[^>]*>第三行引导提示<\/div>/,
      "第 3 行引导提示应渲染在带顶部边框分隔的独立 div 中"
    );
  });

  test("首次挂载录制悬浮条时展示跟随轻气泡，且气泡展示期间保持明亮", () => {
    storageMap.delete("__wbr_widget_bubble_seen__");
    widget = new RecordingWidget(callbacks);
    widget.mount();

    const bubble = document.querySelector(
      "#__wbr_widget_bubble__"
    ) as HTMLElement;
    assert.ok(bubble, "首次录制必须在 DOM 中挂载提示气泡");
    assert.match(bubble.textContent || "", /正在录制/);
    assert.match(bubble.textContent || "", /⌥S|Option\+S|Alt\+S/);

    // 气泡展示期间，即使触发闲置倒计时也不变淡
    (globalThis.window as any).triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "气泡展示期间悬浮条必须保持明亮"
    );
  });

  test("引导状态读取未完成时进入保存态，读取返回后不得闪现气泡", async () => {
    const prevChrome = (globalThis as any).chrome;
    let resolveRead!: (value: { hasSeenWidgetBubble: boolean }) => void;
    (globalThis as any).chrome = {
      storage: {
        local: {
          get: () =>
            new Promise<{ hasSeenWidgetBubble: boolean }>((resolve) => {
              resolveRead = resolve;
            }),
        },
      },
    };

    try {
      storageMap.delete("__wbr_widget_bubble_seen__");
      widget = new RecordingWidget(callbacks);
      widget.mount();
      widget.setSavingState(true);

      resolveRead({ hasSeenWidgetBubble: false });
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(
        document.querySelector("#__wbr_widget_bubble__"),
        null,
        "保存态下不得出现引导气泡"
      );
      assert.equal((widget as any).guideBubbleController.isShowing(), false);
    } finally {
      widget?.unmount();
      (globalThis as any).chrome = prevChrome;
    }
  });

  test("引导气泡展示时 mouseleave 不启动闲置变淡，关闭气泡后才恢复计时", () => {
    storageMap.delete("__wbr_widget_bubble_seen__");
    widget = new RecordingWidget(callbacks);
    widget.mount();

    const bubble = document.querySelector(
      "#__wbr_widget_bubble__"
    ) as HTMLElement;
    assert.ok(bubble, "首次录制必须展示引导气泡");
    assert.equal((widget as any).guideBubbleController.isShowing(), true);

    mockRootElement.dispatchEvent({ type: "mouseleave" });
    (globalThis.window as any).triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "引导气泡展示期间 mouseleave 不得启动闲置变淡"
    );
    assert.equal(
      (widget as any).idleDimTimer,
      undefined,
      "引导气泡展示期间不得安排桌面闲置计时器"
    );

    bubble.dispatchEvent({ type: "click" } as unknown as Event);
    assert.equal(
      (widget as any).guideBubbleController.isShowing(),
      false,
      "点击气泡后应立即结束展示状态"
    );
    assert.notEqual(
      (widget as any).idleDimTimer,
      undefined,
      "气泡关闭后应恢复 1.5 秒桌面闲置计时"
    );

    (globalThis.window as any).triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      true,
      "气泡关闭且闲置计时到点后应正常变淡"
    );
  });

  test("气泡不自动消失，只有用户点击关闭或确认才关闭并记录已看标记", () => {
    storageMap.delete("__wbr_widget_bubble_seen__");
    widget = new RecordingWidget(callbacks);
    widget.mount();

    let bubble = document.querySelector(
      "#__wbr_widget_bubble__"
    ) as HTMLElement;
    assert.ok(bubble, "挂载初始必须有气泡");

    // 不论触发多少次常规计时器，气泡都不得自动消失
    (globalThis.window as any).triggerBubbleTimer();
    bubble = document.querySelector("#__wbr_widget_bubble__") as HTMLElement;
    assert.ok(bubble, "气泡不得自动消失");

    // 用户点击气泡上的关闭/我知道了
    bubble.dispatchEvent({ type: "click" } as unknown as Event);
    // 触发 250ms 淡出移除计时
    (globalThis.window as any).triggerBubbleTimer();

    bubble = document.querySelector("#__wbr_widget_bubble__") as HTMLElement;
    assert.equal(bubble, null, "用户点击后气泡必须从 DOM 移除");
    assert.equal(storageMap.get("__wbr_widget_bubble_seen__"), "true");
  });

  test("点击气泡立即关闭并记录已看标记", () => {
    storageMap.delete("__wbr_widget_bubble_seen__");
    widget = new RecordingWidget(callbacks);
    widget.mount();

    const bubble = document.querySelector(
      "#__wbr_widget_bubble__"
    ) as HTMLElement;
    assert.ok(bubble, "挂载初始必须有气泡");

    // 点击气泡
    bubble.dispatchEvent({ type: "click" } as unknown as Event);
    // 触发 250ms 淡出移除计时
    (globalThis.window as any).triggerBubbleTimer();

    const bubbleAfter = document.querySelector("#__wbr_widget_bubble__");
    assert.equal(bubbleAfter, null, "点击气泡后应立即淡出销毁");
    assert.equal(storageMap.get("__wbr_widget_bubble_seen__"), "true");
  });

  test("PC 桌面端常驻完整条：悬停保持明亮，移出 1500ms 后仅变淡且按钮不隐藏", () => {
    const win = globalThis.window as any;
    win.innerWidth = 1200;
    win.innerHeight = 800;

    widget = new RecordingWidget(callbacks);
    widget.mount();

    // PC 桌面端不应挂载移动仿真模式属性
    assert.equal(
      mockRootElement.dataset.wbrMobileMode,
      undefined,
      "PC 端不得挂载 data-wbr-mobile-mode"
    );

    // PC 桌面端子流程隐身调用不影响挂件可见性
    widget.setSuppressedForSubflow(true);
    assert.equal(
      mockRootElement.attributes["data-wbr-suppressed"],
      undefined,
      "PC 端 setSuppressedForSubflow 不得给挂件挂载 data-wbr-suppressed"
    );
    widget.setSuppressedForSubflow(false);

    // PC 桌面端鼠标移出后 1500ms 进入闲置变淡状态
    mockRootElement.dispatchEvent({ type: "mouseleave" });
    win.triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      true,
      "PC 桌面端鼠标移出 1500ms 后应进入闲置变淡状态"
    );

    // 鼠标移入恢复完整亮度
    mockRootElement.dispatchEvent({ type: "mouseenter" });
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "PC 桌面端鼠标移入应恢复完整亮度"
    );
  });

  test("截图隐藏状态独立于桌面子流程抑制，并在 unmount 后复位", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    widget.setHiddenForCapture(true);
    assert.equal(
      mockRootElement.getAttribute("data-wbr-capture-hidden"),
      "true",
      "截图前必须无条件隐藏桌面挂件宿主"
    );

    widget.setSuppressedForSubflow(true);
    assert.equal(
      mockRootElement.getAttribute("data-wbr-suppressed"),
      undefined,
      "桌面 setSuppressedForSubflow 行为必须保持不变"
    );

    widget.setHiddenForCapture(false);
    assert.equal(
      mockRootElement.getAttribute("data-wbr-capture-hidden"),
      undefined,
      "截图结束或失败后必须移除截图隐藏属性"
    );

    widget.setHiddenForCapture(true);
    widget.unmount();
    assert.equal((widget as any).isHiddenForCapture, false);

    mockRootElement.removeAttribute("data-wbr-capture-hidden");
    widget.mount();
    assert.equal(
      mockRootElement.getAttribute("data-wbr-capture-hidden"),
      undefined,
      "重新 mount 不得携带已过期的截图隐藏状态"
    );
  });

  test("PC 桌面端拖拽手柄 Pointer Events 拖拽与视口 resize 边界钳制", () => {
    const win = globalThis.window as any;
    win.innerWidth = 1200;
    win.innerHeight = 800;
    storageMap.delete("__wbr_widget_bubble_seen__");

    widget = new RecordingWidget(callbacks);
    widget.mount();

    const dragHandle = mockRootElement.querySelector(".__wbr_drag_handle");
    assert.ok(dragHandle);

    // 1. pointerdown -> pointermove -> pointerup 正常拖拽（含越界钳制与指针捕获）
    dragHandle.dispatchEvent({
      type: "pointerdown",
      pointerId: 7,
      button: 0,
      clientX: 150,
      clientY: 120,
    });
    assert.deepEqual(dragHandle.capturedPointerIds, [7]);

    // 拖出右边界与下边界：应钳制在 [0, 1200 - 200] 与 [0, 800 - 40]
    win.dispatchEvent({
      type: "pointermove",
      pointerId: 7,
      clientX: 1500,
      clientY: 1000,
    });
    assert.equal(mockRootElement.style.right, "0px");
    assert.equal(mockRootElement.style.top, "760px");

    win.dispatchEvent({ type: "pointerup", pointerId: 7 });
    assert.deepEqual(dragHandle.releasedPointerIds, [7]);
    assert.ok(sessionStorage.getItem("__wbr_widget_pos__"));

    // 2. pointercancel 同样结束拖拽并释放指针捕获
    dragHandle.dispatchEvent({
      type: "pointerdown",
      pointerId: 9,
      button: 0,
      clientX: 120,
      clientY: 110,
    });
    win.dispatchEvent({
      type: "pointermove",
      pointerId: 9,
      clientX: 100,
      clientY: 300,
    });
    win.dispatchEvent({ type: "pointercancel", pointerId: 9 });
    assert.deepEqual(dragHandle.releasedPointerIds, [7, 9]);

    // 3. 视口 resize（含 visualViewport resize）：位置应重新钳制进新视口
    (widget as any).container!.style.setProperty("right", "1100px");
    (widget as any).container!.style.setProperty("top", "750px");
    win.innerWidth = 1000;
    win.innerHeight = 600;
    win.visualViewport.dispatchEvent({ type: "resize" });

    assert.equal(mockRootElement.style.right, "800px"); // maxRight = 1000 - 200
    assert.equal(mockRootElement.style.top, "560px"); // maxTop = 600 - 40
  });

  test("PC 桌面端主动贴边收起（Variant A）：默认展开，点击贴边按钮就近贴边，轻点展开、拖拽换边与保存态自动展开", () => {
    const win = globalThis.window as any;
    win.innerWidth = 1200;
    win.innerHeight = 800;
    let rectLeft = 940;
    let rectTop = 720;
    let rectWidth = 420;
    let rectHeight = 36;
    mockRootElement.getBoundingClientRect = () => ({
      left: rectLeft,
      top: rectTop,
      right: rectLeft + rectWidth,
      bottom: rectTop + rectHeight,
      width: rectWidth,
      height: rectHeight,
    });

    widget = new RecordingWidget(callbacks);
    widget.mount();

    // 1. 默认挂载不得处于贴边态，且方向指示朝右
    assert.equal(mockRootElement.getAttribute("data-wbr-docked"), undefined);
    assert.equal(mockRootElement.getAttribute("data-wbr-dock-side"), "right");

    // 2. 点击内嵌贴边按钮 -> 就近贴右侧，箭头为 ‹，不持久化贴边态
    const dockBtn = mockRootElement.querySelector("#__wbr_dock_btn__");
    assert.ok(dockBtn);
    dockBtn.click();

    assert.equal(mockRootElement.getAttribute("data-wbr-docked"), "true");
    assert.equal(mockRootElement.getAttribute("data-wbr-edge"), "right");
    assert.equal(mockRootElement.style.right, "0px");
    assert.equal(mockRootElement.style.left, "auto");
    assert.equal(
      mockRootElement.querySelector(".__wbr_mobile_arrow__").textContent,
      "‹"
    );

    // 3. 贴边态下拖拽跨半屏到左侧 -> 自动吸附左侧并翻转箭头为 ›（不展开）
    rectLeft = 1128;
    rectTop = 720;
    rectWidth = 72;
    rectHeight = 32;
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      pointerId: 31,
      button: 0,
      clientX: 1160,
      clientY: 736,
    });
    rectLeft = 120;
    rectTop = 260;
    win.dispatchEvent({
      type: "pointermove",
      pointerId: 31,
      clientX: 160,
      clientY: 276,
    });
    win.dispatchEvent({ type: "pointerup", pointerId: 31 });

    assert.equal(mockRootElement.getAttribute("data-wbr-docked"), "true");
    assert.equal(mockRootElement.getAttribute("data-wbr-edge"), "left");
    assert.equal(mockRootElement.style.left, "0px");
    assert.equal(mockRootElement.style.right, "auto");
    assert.equal(
      mockRootElement.querySelector(".__wbr_mobile_arrow__").textContent,
      "›"
    );

    // 4. 贴边态下视口 resize 保持贴边并重新钳制高度
    win.innerHeight = 400;
    win.dispatchEvent({ type: "resize" });
    assert.equal(mockRootElement.getAttribute("data-wbr-docked"), "true");
    assert.equal(mockRootElement.style.left, "0px");

    // 5. 贴边态下轻点（未拖动超过 6px）-> 恢复原完整录制条并靠左侧展开
    win.innerHeight = 800;
    rectLeft = 0;
    rectTop = 260;
    rectWidth = 72;
    rectHeight = 32;
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      pointerId: 32,
      button: 0,
      clientX: 24,
      clientY: 276,
    });
    rectWidth = 420;
    rectHeight = 36;
    win.dispatchEvent({ type: "pointerup", pointerId: 32 });

    assert.equal(mockRootElement.getAttribute("data-wbr-docked"), undefined);
    assert.equal(mockRootElement.getAttribute("data-wbr-edge"), undefined);
    assert.equal(mockRootElement.style.right, "764px"); // 1200 - 420 - 16

    // 6. 贴边态进入保存态时自动退出贴边态，避免保存胶囊被截断
    rectLeft = 16;
    dockBtn.click();
    assert.equal(mockRootElement.getAttribute("data-wbr-docked"), "true");
    assert.equal(mockRootElement.getAttribute("data-wbr-edge"), "left");

    widget.setSavingState(true);
    assert.equal(mockRootElement.getAttribute("data-wbr-docked"), undefined);
    assert.equal(mockRootElement.getAttribute("data-wbr-edge"), undefined);
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), true);
  });

  test("PC 桌面端扩大拖拽热区：拖动红点或计时器同样可移动录制条并更新贴边方向", () => {
    const win = globalThis.window as any;
    win.innerWidth = 1200;
    win.innerHeight = 800;
    let rectLeft = 750;
    let rectTop = 720;
    mockRootElement.getBoundingClientRect = () => ({
      left: rectLeft,
      top: rectTop,
      right: rectLeft + 420,
      bottom: rectTop + 36,
      width: 420,
      height: 36,
    });

    widget = new RecordingWidget(callbacks);
    widget.mount();

    const timerEl = mockRootElement.querySelector("#__wbr_timer_display__");
    const dotEl = mockRootElement.querySelector(".__wbr_dot");
    assert.ok(timerEl);
    assert.ok(dotEl);

    timerEl.dispatchEvent({
      type: "pointerdown",
      pointerId: 41,
      button: 0,
      clientX: 800,
      clientY: 738,
    });
    assert.deepEqual(timerEl.capturedPointerIds, [41]);

    rectLeft = 40;
    rectTop = 180;
    win.dispatchEvent({
      type: "pointermove",
      pointerId: 41,
      clientX: 90,
      clientY: 198,
    });
    assert.equal(mockRootElement.getAttribute("data-wbr-dock-side"), "left");
    win.dispatchEvent({ type: "pointerup", pointerId: 41 });
    assert.deepEqual(timerEl.releasedPointerIds, [41]);

    dotEl.dispatchEvent({
      type: "pointerdown",
      pointerId: 42,
      button: 0,
      clientX: 70,
      clientY: 198,
    });
    assert.deepEqual(dotEl.capturedPointerIds, [42]);
    win.dispatchEvent({ type: "pointerup", pointerId: 42 });
    assert.deepEqual(dotEl.releasedPointerIds, [42]);
  });

  test("桌面主动贴边模板包含内嵌贴边按钮与水平边缘胶囊样式，且双语 i18n 齐全", () => {
    const html = buildWidgetRootHtml({
      shortcutKeyText: "⌥S",
      stopShortcutKeyText: "⇧⌘Y",
    });
    assert.match(
      html,
      /<button id="__wbr_dock_btn__" class="__wbr_dock_btn__"/
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\[data-wbr-docked="true"\]:not\(\.__wbr_saving__\)\) \.wbr-shell\{min-width:72px;max-width:86px;height:32px;/
    );
    assert.match(
      html,
      /:host\(\[data-layout="mobile"\]\) \.__wbr_dock_btn__\{display:none;\}/
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\):not\(\[data-wbr-docked="true"\]\):not\(\.__wbr_saving__\)\) \.__wbr_dot/
    );

    const zh = loadDict("zh_CN");
    const en = loadDict("en");
    assert.ok(zh.widgetDockToEdge?.message);
    assert.ok(en.widgetDockToEdge?.message);
    assert.ok(zh.widgetExpandFromEdge?.message);
    assert.ok(en.widgetExpandFromEdge?.message);
  });

  test("移动仿真态全新双态交互：默认侧边磁吸胶囊、轻点侧边菜单展开、一键换边、全胶囊拖拽吸附与子流程互斥隐身", () => {
    const win = globalThis.window as any;
    win.innerWidth = 375;
    win.innerHeight = 667;
    storageMap.delete("__wbr_widget_bubble_seen__");

    let stoppedExportMode: string | undefined;
    let markIssueCalled = false;
    let discardCalled = false;

    const testCallbacks = {
      ...callbacks,
      onStop: (info?: { exportMode?: string }) => {
        stoppedExportMode = info?.exportMode;
      },
      onMarkIssue: () => {
        markIssueCalled = true;
      },
      onDiscard: () => {
        discardCalled = true;
      },
    };

    widget = new RecordingWidget(testCallbacks);
    widget.mount();

    // 1. 验证移动仿真模式属性与默认右侧靠边停靠
    assert.equal(
      mockRootElement.dataset.wbrMobileMode,
      "true",
      "应挂载 data-wbr-mobile-mode='true'"
    );
    assert.equal(mockRootElement.dataset.wbrEdge, "right", "默认应贴右侧停靠");
    const arrow = mockRootElement.querySelector(".__wbr_mobile_arrow__");
    assert.ok(arrow);
    assert.equal(arrow.textContent, "‹", "贴右侧时箭头向内指向左");

    // 验证 Y 坐标避开顶部 56px 和底部 76px
    const topPx = Number.parseFloat(mockRootElement.style.top || "0");
    assert.ok(
      topPx >= 56 && topPx <= 667 - 76 - 32,
      `Y 坐标 ${topPx} 应在安全保护区内`
    );

    // 2. 全胶囊轻点（移动距离 < 6px）：展开紧凑侧边菜单
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      button: 0,
      clientX: 350,
      clientY: 400,
    });
    win.dispatchEvent({
      type: "pointerup",
    });

    const menu = document.querySelector("#__wbr_mobile_menu__");
    assert.ok(menu, "轻点胶囊后应在 DOM 中展开移动端侧边菜单");
    const backdrop = document.querySelector("#__wbr_mobile_menu_backdrop__");
    assert.ok(backdrop, "应有 Light Dismiss 透明点击拦截遮罩");

    // 3. 一键换边：点击菜单内换边按钮，胶囊与菜单贴至左侧（方案 A：12×12 图标 + aria-label 同步）
    const dockBtn = mockRootElement.querySelector("#__wbr_mobile_dock_btn__");
    assert.ok(dockBtn);
    assert.match(dockBtn.textContent, /靠左/);
    assert.equal(dockBtn.title, "靠左");
    assert.equal(dockBtn.getAttribute("aria-label"), "靠左");
    dockBtn.click();

    assert.equal(
      mockRootElement.dataset.wbrEdge,
      "left",
      "点击换边后胶囊应贴靠左边缘"
    );
    assert.equal(arrow.textContent, "›", "贴左侧时箭头向内指向右");
    assert.match(dockBtn.textContent, /靠右/, "换边后按钮文案应翻转为靠右");
    assert.equal(dockBtn.title, "靠右", "换边后按钮 title 应翻转为靠右");
    assert.equal(
      dockBtn.getAttribute("aria-label"),
      "靠右",
      "换边后按钮 aria-label 应翻转为靠右"
    );

    // 4. 关闭菜单（Light Dismiss / Close Btn）
    const closeBtn = mockRootElement.querySelector("#__wbr_mobile_close_btn__");
    assert.ok(closeBtn);
    closeBtn.click();
    assert.equal(
      document.querySelector("#__wbr_mobile_menu__"),
      null,
      "点击关闭菜单应收起菜单"
    );

    // 再次轻点打开菜单测试操作按钮回调
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      button: 0,
      clientX: 10,
      clientY: 400,
    });
    win.dispatchEvent({ type: "pointerup" });
    assert.ok(document.querySelector("#__wbr_mobile_menu__"));

    // 点击工单按钮触发 onStop(ticket) 且关闭菜单
    const ticketBtn = mockRootElement.querySelector(
      "#__wbr_mobile_ticket_btn__"
    );
    assert.ok(ticketBtn);
    ticketBtn.click();
    assert.equal(stoppedExportMode, "ticket");
    assert.equal(document.querySelector("#__wbr_mobile_menu__"), null);

    // 5. 子流程互斥隐身（仅移动仿真态生效）
    widget.setSuppressedForSubflow(true);
    assert.equal(
      mockRootElement.attributes["data-wbr-suppressed"],
      "true",
      "进入子流程时移动端挂件应设置 data-wbr-suppressed='true'"
    );

    widget.setSuppressedForSubflow(false);
    assert.equal(
      mockRootElement.attributes["data-wbr-suppressed"],
      undefined,
      "退出子流程时应清除 data-wbr-suppressed"
    );

    // 6. 全胶囊平滑拖拽（移动距离 >= 6px）与松手磁吸吸附
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      button: 0,
      clientX: 10,
      clientY: 400,
    });
    // 向右拖拽 260px，中心到达 > 187.5px 区域
    win.dispatchEvent({
      type: "pointermove",
      clientX: 270,
      clientY: 420,
    });
    win.dispatchEvent({ type: "pointerup" });

    assert.equal(
      mockRootElement.dataset.wbrEdge,
      "right",
      "松手后应自动磁吸至最近的右边缘"
    );
    const savedPos = JSON.parse(
      sessionStorage.getItem("__wbr_widget_pos__") || "{}"
    );
    assert.equal(savedPos.edge, "right");
    assert.ok(typeof savedPos.yRatio === "number");

    // 7. 移动仿真态 Saving 状态
    widget.setSavingState(true, "保存中...");
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), true);
    assert.match(
      mockRootElement.querySelector("#__wbr_timer_display__").innerHTML,
      /保存中\.\.\./
    );
    widget.setSavingState(false);
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), false);
  });

  test("移动菜单操作按钮使用桌面文案和 tooltip，并在语言热更新时同步", () => {
    const win = globalThis.window as any;
    win.innerWidth = 375;
    win.innerHeight = 667;

    widget = new RecordingWidget(callbacks);
    widget.mount();
    const menu = openMobileMenu();
    assert.ok(menu);

    const zhTitles = [
      ["__wbr_mobile_issue_btn__", `圈选异常区域 (${widget.shortcutKeyText})`],
      ["__wbr_mobile_ticket_btn__", "结束录制并复制工单模板"],
      [
        "__wbr_mobile_stop_btn__",
        `结束录制并复制 AI Prompt (${widget.stopShortcutKeyText})`,
      ],
      ["__wbr_mobile_discard_btn__", "放弃并删除本次录制"],
    ] as const;
    for (const [id, title] of zhTitles) {
      assert.ok(
        menu.innerHTML.includes(
          `id="${id}" type="button" class="__wbr_mobile_action_btn__" title="${title}"`
        ),
        `${id} 首次渲染应带桌面同款中文 tooltip`
      );
    }
    assert.ok(
      menu.innerHTML.includes(
        '<span class="__wbr_mobile_stop_label__">结束并导出</span>'
      ),
      "停止按钮首次渲染应使用结束并导出文案"
    );

    win.__WEB_BUG_REPORT_I18N__ = {
      locale: "en-US",
      dict: loadDict("en"),
    };
    widget.updateLanguage();

    const enTitles = [
      [
        "#__wbr_mobile_issue_btn__",
        `Capture Issue Area (${widget.shortcutKeyText})`,
      ],
      ["#__wbr_mobile_ticket_btn__", "Stop recording and copy ticket template"],
      [
        "#__wbr_mobile_stop_btn__",
        `Stop Recording & Copy AI Prompt (${widget.stopShortcutKeyText})`,
      ],
      ["#__wbr_mobile_discard_btn__", "Discard and delete this recording"],
    ] as const;
    for (const [selector, title] of enTitles) {
      assert.equal(
        mockRootElement.querySelector(selector).title,
        title,
        `${selector} 语言热更新后应刷新 tooltip`
      );
    }
    assert.equal(
      mockRootElement.querySelector(".__wbr_mobile_stop_label__").textContent,
      "Stop & Export",
      "停止按钮语言热更新后应与桌面文案一致"
    );
  });

  test("打开暂停菜单时同步状态徽标，并在恢复与健康状态变化时实时更新", () => {
    const win = globalThis.window as any;
    win.innerWidth = 375;
    win.innerHeight = 667;
    let paused = true;

    widget = new RecordingWidget({
      ...callbacks,
      isPaused: () => paused,
      isIdlePaused: () => false,
    });
    widget.mount();
    widget.updatePauseState(true);

    const menu = openMobileMenu();
    assert.ok(menu);
    assert.match(
      menu.innerHTML,
      /<span class="__wbr_dot dot" style="background:#ffc107;animation:none"><\/span><span class="rec" data-wbr-mobile-rec-tag style="color:#ffc107">已暂停<\/span>/
    );

    paused = false;
    widget.updatePauseState(false);
    const dot = mockRootElement.querySelector(
      ".__wbr_mobile_menu_header__ .__wbr_dot"
    );
    const tag = mockRootElement.querySelector("[data-wbr-mobile-rec-tag]");
    assert.equal(dot.style.background, "#f53f3f");
    assert.equal(dot.style.animation, "wbr-pulse 1.5s infinite");
    assert.equal(tag.textContent, "REC");
    assert.equal(tag.style.color, "#fff");

    widget.updateHealth({
      code: "STORAGE_NEAR_LIMIT",
      badgeText: "FULL",
      badgeColor: "#f79009",
      message: "storage nearly full",
    } as any);
    assert.equal(dot.style.background, "#f79009");
    assert.equal(dot.style.animation, "none");
    assert.equal(tag.textContent, "FULL");
    assert.equal(tag.style.color, "#f79009");
  });

  test("闲置暂停菜单标签随语言热更新，并覆盖普通暂停标签", () => {
    const win = globalThis.window as any;
    win.innerWidth = 375;
    win.innerHeight = 667;
    let paused = true;
    let idlePaused = true;

    widget = new RecordingWidget({
      ...callbacks,
      isPaused: () => paused,
      isIdlePaused: () => idlePaused,
    });
    widget.mount();
    widget.updatePauseState(true);

    const menu = openMobileMenu();
    assert.ok(menu);
    assert.ok(menu.innerHTML.includes(">闲置已暂停</span>"));

    win.__WEB_BUG_REPORT_I18N__ = {
      locale: "en-US",
      dict: loadDict("en"),
    };
    widget.updateLanguage();
    const mobileTag = mockRootElement.querySelector(
      "[data-wbr-mobile-rec-tag]"
    );
    assert.equal(
      mockRootElement.querySelector("[data-wbr-rec-tag]").textContent,
      "Paused (Idle)"
    );
    assert.equal(mobileTag.textContent, "Paused (Idle)");

    idlePaused = false;
    widget.updatePauseState(true);
    assert.equal(mobileTag.textContent, "Paused");

    win.__WEB_BUG_REPORT_I18N__ = {
      locale: "zh-CN",
      dict: loadDict("zh_CN"),
    };
    widget.updateLanguage();
    assert.equal(
      mockRootElement.querySelector("[data-wbr-rec-tag]").textContent,
      "已暂停"
    );
    assert.equal(mobileTag.textContent, "已暂停");
    assert.equal(paused, true);
  });

  test("移动端切回 PC 桌面端：清除移动态坐标与闲置态，并切换为桌面 1.5 秒闲置计时", () => {
    const win = globalThis.window as any;
    win.innerWidth = 375;
    win.innerHeight = 667;
    sessionStorage.clear();

    widget = new RecordingWidget(callbacks);
    widget.mount();

    // 移动态下确认有 inline top/right/left/bottom 样式
    assert.equal(mockRootElement.dataset.wbrMobileMode, "true");
    assert.notEqual(mockRootElement.style.top, "");
    mockRootElement.classList.add("__wbr_idle_dim__");
    (widget as any).guideBubbleController.dismiss();

    // 模拟切回 PC 桌面端 (1280x800)
    win.innerWidth = 1280;
    win.innerHeight = 800;
    win.visualViewport.dispatchEvent({ type: "resize" });

    // 验证移动模式属性被移除
    assert.equal(mockRootElement.dataset.wbrMobileMode, undefined);
    assert.equal(mockRootElement.dataset.wbrEdge, undefined);

    // 验证 inline top/bottom/left/right 已被彻底移除，恢复由 PC 默认 CSS 规则生效
    assert.equal(mockRootElement.style.top, "");
    assert.equal(mockRootElement.style.bottom, "");
    assert.equal(mockRootElement.style.left, "");
    assert.equal(mockRootElement.style.right, "");
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "切回桌面时必须先清除移动端遗留的闲置态"
    );
    assert.equal(
      (widget as any).guideBubbleController.isShowing(),
      false,
      "引导关闭后不得阻塞桌面闲置计时"
    );
    assert.equal((widget as any).isHovering, false);
    assert.notEqual(
      (widget as any).idleDimTimer,
      undefined,
      "切回桌面后必须安排 1.5 秒闲置计时"
    );

    win.triggerIdleDimTimer();
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      true,
      "桌面模式应重新启用自身的 1.5 秒闲置变淡计时"
    );

    // 再切回移动端时应清掉桌面闲置态，由移动端 3 秒计时接管
    win.innerWidth = 375;
    win.innerHeight = 667;
    win.visualViewport.dispatchEvent({ type: "resize" });
    assert.equal(mockRootElement.dataset.wbrMobileMode, "true");
    assert.equal(
      mockRootElement.classList.contains("__wbr_idle_dim__"),
      false,
      "切到移动端时必须清除桌面闲置态并交给移动端计时器"
    );
  });

  test("移动仿真态 Code Review 缺陷修复综合验证：移动拖拽中 unmount 清理监听器、healthMsg XSS 转义、快捷键不裁切与气泡边界钳制", () => {
    const win = globalThis.window as any;
    win.innerWidth = 375;
    win.innerHeight = 667;
    storageMap.delete("__wbr_widget_bubble_seen__");

    widget = new RecordingWidget({ ...callbacks, isMac: false });
    widget.mount();

    // 1. 验证 Windows 快捷键完整性与无死折叠按钮
    assert.equal(widget.shortcutKeyText, "Alt+S");
    assert.equal(widget.stopShortcutKeyText, "Ctrl+Shift+Y");
    assert.ok(
      !mockRootElement.innerHTML.includes("__wbr_collapse_toggle_btn__")
    );

    // 2. healthMsg XSS 转义与移动菜单 Shadow DOM CSS 规则验证
    const maliciousMsg = '<script>alert("xss")</script>&"\'';
    widget.updateHealth({
      code: "RECORDER_ERROR",
      message: maliciousMsg,
      badgeText: "ERR",
      badgeColor: "#f53f3f",
    } as any);
    // 打开移动菜单
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      button: 0,
      clientX: 350,
      clientY: 400,
    });
    win.dispatchEvent({ type: "pointerup" });
    const mobileMenu = document.querySelector("#__wbr_mobile_menu__");
    assert.ok(mobileMenu);
    assert.match(mobileMenu.innerHTML, /width:\s*max-content/);
    assert.match(
      mobileMenu.innerHTML,
      /max-width:\s*min\(calc\(100vw - 92px\),\s*240px\)/
    );
    assert.doesNotMatch(mobileMenu.innerHTML, /<script>/);
    assert.match(mobileMenu.innerHTML, /&lt;script&gt;/);

    // 3. 气泡宽度钳制：移动端贴右停靠时气泡 max-width 应受控避开左边缘
    const bubble = document.querySelector(
      "#__wbr_widget_bubble__"
    ) as HTMLElement;
    if (bubble) {
      const bubbleMaxWidthStr =
        (bubble.style as any)["max-width"] || bubble.style.maxWidth || "";
      assert.match(bubbleMaxWidthStr, /px/);
      const bubbleMaxWidth = Number.parseFloat(bubbleMaxWidthStr);
      assert.ok(
        bubbleMaxWidth <= 375 - 68 - 16,
        "气泡 max-width 必须钳制在视口可用宽度内"
      );
    }

    // 4. 移动拖拽中途调用 unmount()，全局 window 监听器必须干净移除
    mockRootElement.dispatchEvent({
      type: "pointerdown",
      button: 0,
      clientX: 350,
      clientY: 400,
    });
    // 移动 > 6px 激活拖拽状态
    win.dispatchEvent({
      type: "pointermove",
      clientX: 300,
      clientY: 400,
    });
    assert.equal((widget as any).isDragging, true);

    // 此时直接 unmount
    widget.unmount();
    assert.equal((widget as any).isDragging, false);
    assert.equal((widget as any).cleanupDragListeners, undefined);
  });

  test("构造参数 isMac 与 setIsMac() 动态刷新快捷键文案与 tooltip", () => {
    widget = new RecordingWidget({ ...callbacks, isMac: false });
    widget.mount();

    assert.equal(widget.shortcutKeyText, "Alt+S");
    assert.equal(widget.stopShortcutKeyText, "Ctrl+Shift+Y");

    const issueBtn = mockRootElement.querySelector("#__wbr_issue_btn__");
    const stopBtn = mockRootElement.querySelector("#__wbr_stop_btn__");
    assert.match(issueBtn.textContent, /Alt\+S/);
    assert.match(issueBtn.title, /Alt\+S/);
    assert.match(stopBtn.title, /Ctrl\+Shift\+Y/);

    widget.setIsMac(true);
    assert.equal(widget.shortcutKeyText, "⌥S");
    assert.equal(widget.stopShortcutKeyText, "⇧⌘Y");
    assert.match(issueBtn.textContent, /⌥S/);
    assert.match(issueBtn.title, /⌥S/);
    assert.match(stopBtn.title, /⇧⌘Y/);
  });

  test("showToast 样式包含窄屏折行与 max-width: calc(100vw - 24px) 约束", () => {
    widget = new RecordingWidget(callbacks);
    widget.showToast(
      "窄屏长文本提示\n第二行包含 ⌘V 与可折行操作",
      4000,
      "normal",
      {
        label: "查看详情",
        onClick: () => {},
      }
    );

    const toast = document.querySelector("#__wbr_toast__") as HTMLElement;
    assert.ok(toast);
    assert.match(toast.style.cssText, /max-width:\s*calc\(100vw - 24px\)/);
    assert.match(toast.style.cssText, /box-sizing:\s*border-box/);
    assert.match(toast.style.cssText, /flex-wrap:\s*wrap/);
    assert.match(toast.style.cssText, /word-break:\s*break-word/);
  });

  test("桌面模板使用流体设计令牌，闲置仅变淡且不隐藏四个操作按钮", () => {
    const html = buildWidgetRootHtml({
      shortcutKeyText: "Alt+S",
      stopShortcutKeyText: "Ctrl+Shift+Y",
    });

    assert.doesNotMatch(
      html,
      /__wbr_collapsed__/,
      "桌面模板不得残留旧折叠态 class 或按折叠态隐藏按钮的规则"
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\)\{--wbr-shell-h:clamp\(34px,calc\(30px \+ 0\.3125vw\),38px\);--wbr-shell-py:3px;[^}]*--wbr-btn-h:calc\(var\(--wbr-shell-h\) - var\(--wbr-shell-py\) \* 2 - 2px\);[^}]*--wbr-font-size:clamp\(11px,calc\(10px \+ 0\.078125vw\),12px\);[^}]*--wbr-saving-w:clamp\(224px,calc\(192px \+ 2\.5vw\),256px\);/,
      "桌面流式令牌必须限定在非移动宿主并包含壳体、按钮、字号与保存宽度"
    );
    const desktopTokenBlock =
      html.match(/:host\(:not\(\[data-layout="mobile"\]\)\)\{([^}]*)\}/)?.[1] ??
      "";
    for (const token of [
      "--wbr-shell-h",
      "--wbr-shell-py",
      "--wbr-shell-pl",
      "--wbr-shell-gap",
      "--wbr-btn-h",
      "--wbr-font-size",
      "--wbr-btn-px",
      "--wbr-stop-px",
      "--wbr-discard-px",
      "--wbr-discard-confirm-px",
      "--wbr-btn-gap",
      "--wbr-group-gap",
      "--wbr-icon-size",
      "--wbr-stop-icon-size",
      "--wbr-dot-size",
      "--wbr-handle-font",
      "--wbr-divider-h",
      "--wbr-kbd-h",
      "--wbr-kbd-px",
      "--wbr-kbd-font",
      "--wbr-rec-font",
      "--wbr-saving-w",
      "--wbr-saving-px",
      "--wbr-saving-label-font",
      "--wbr-saving-pct-font",
      "--wbr-health-max-w",
    ]) {
      assert.ok(
        desktopTokenBlock.includes(`${token}:`),
        `桌面作用域必须定义 ${token}`
      );
    }
    assert.equal(
      desktopTokenBlock.match(/--wbr-[\w-]+:/g)?.length,
      26,
      "桌面流体令牌列表必须保持 26 个统一设计变量"
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\) \.wbr-shell\{[^}]*gap:var\(--wbr-shell-gap\);[^}]*height:var\(--wbr-shell-h\);[^}]*padding:var\(--wbr-shell-py\) var\(--wbr-shell-py\) var\(--wbr-shell-py\) var\(--wbr-shell-pl\);/,
      "桌面完整胶囊应使用同心流体内边距和壳体高度令牌"
    );
    assert.match(
      html,
      /\.wbr-shell\{[^}]*font:12px\/1 [^}]*\}/,
      "共享壳体应保留移动端安全的 12px 字体基准"
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\.__wbr_idle_dim__\) \.wbr-shell\{opacity:\.62;/,
      "桌面闲置态应通过软透明度降低视觉权重"
    );
    assert.match(
      html,
      /\.__wbr_btn\{[^}]*height:var\(--wbr-btn-h,28px\);[^}]*padding:0 var\(--wbr-btn-px,7px\);[^}]*font:500 var\(--wbr-font-size,11\.5px\)\/1 [^}]*gap:var\(--wbr-btn-gap,4px\);/,
      "按钮应使用桌面流体高度、内边距、字号与间距令牌，并保留移动端回退值"
    );
    assert.match(
      html,
      /\.__wbr_saving_label__\{display:block;overflow:hidden;font-size:var\(--wbr-saving-label-font,12px\);/,
      "保存标签应使用独立的桌面流体字号并保留 12px 回退值"
    );
    assert.match(
      html,
      /\.__wbr_btn_icon__\{width:var\(--wbr-icon-size,12px\);height:var\(--wbr-icon-size,12px\);/,
      "操作图标应通过 CSS 宽高令牌缩放并保留 viewBox 清晰度"
    );
    assert.match(
      html,
      /:host\(\[data-layout="mobile"\]\) \.wbr-shell\{min-width:68px;max-width:80px;height:32px;/,
      "移动端壳体必须继续使用固定 68–80 × 32px 布局"
    );
    assert.match(
      html,
      /<span class="__wbr_divider__" aria-hidden="true"><\/span><div class="__wbr_btn_group">/,
      "状态区与操作区之间应保留垂直分隔线"
    );
    assert.match(
      html,
      /M14 2L7\.2 8\.8/,
      "提工单按钮应使用区别于取景框的纸飞机图标"
    );
    assert.doesNotMatch(
      html,
      /__wbr_idle_dim__[^{}]*#__wbr_(?:issue|ticket|discard)_btn__/,
      "桌面闲置变淡规则不得隐藏任何操作按钮"
    );
    for (const id of [
      "__wbr_issue_btn__",
      "__wbr_ticket_btn__",
      "__wbr_stop_btn__",
      "__wbr_discard_btn__",
    ]) {
      assert.ok(html.includes(`id="${id}"`), `桌面模板必须保留按钮 ${id}`);
    }
  });

  test("保存态模板使用流体宽度令牌与 Codex 字素扫光，同时保持移动端宽度", () => {
    const html = buildWidgetRootHtml({
      shortcutKeyText: "Alt+S",
      stopShortcutKeyText: "Ctrl+Shift+Y",
    });

    assert.match(
      html,
      /@property --wbr-saving-w\{syntax:"<length>";inherits:true;initial-value:240px;\}/,
      "保存宽度必须注册为可计算长度的 CSS 自定义属性"
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\.__wbr_saving__\) \.wbr-shell\{width:var\(--wbr-saving-w\);height:var\(--wbr-shell-h\);min-width:var\(--wbr-saving-w\);max-width:var\(--wbr-saving-w\);/,
      "桌面保存壳宽高必须绑定流体保存宽度与壳体高度令牌"
    );
    assert.match(
      html,
      /:host\(\[data-layout="mobile"\]\.__wbr_saving__\) \.wbr-shell\{width:88px;min-width:80px;max-width:96px;/,
      "移动保存壳应收敛到 80–96px 的吸边胶囊"
    );
    assert.match(
      html,
      /\.__wbr_spinner\.__wbr_saving_orb__\{[^}]*width:8px;height:8px;[^}]*background:conic-gradient\(#38bdf8,#818cf8,#38bdf8\);[^}]*animation:wbr-orb-spin 3s linear infinite;/,
      "左侧状态应由 8px、3 秒旋转的极光光球编码"
    );
    assert.doesNotMatch(
      html,
      /__wbr_saving_ring__|__wbr_ring_arc__|__wbr_ring_check__/,
      "保存模板不得残留旧进度环结构"
    );
    assert.match(
      html,
      /:host\(\.__wbr_saving__\) \.__wbr_saving_fill__,:host\(\.__wbr_saving__\) \.__wbr_saving_front__\{display:none !important;\}/,
      "整颗胶囊的羽化底色和前沿光必须彻底关闭"
    );
    assert.match(
      html,
      /\.__wbr_saving_track__\{[^}]*grid-column:2\/4;[^}]*height:4px;[^}]*background:rgba\(255,255,255,0\.08\);/,
      "保存态必须提供固定的 4px 长条轨道"
    );
    assert.match(
      html,
      /\.__wbr_saving_track_fill__\{[^}]*width:var\(--wbr-save-position,12%\);[^}]*background:linear-gradient\(90deg,#38bdf8,#818cf8\);/,
      "长条填充必须直接由真实进度驱动"
    );
    assert.match(
      html,
      /:host\(\.__wbr_saving__\[data-wbr-saving-done="true"\]\) \.__wbr_saving_track_fill__\{background:linear-gradient\(90deg,#10b981,#6ee7b7\);/,
      "完成态长条必须切换为翠绿渐变"
    );
    assert.match(
      html,
      /\.__wbr_saving_grapheme__\{color:inherit;-webkit-text-fill-color:currentColor;\}/,
      "文案必须拆成可逐字素着色的 span"
    );
    assert.match(
      html,
      /animation:wbr-saving-cursor 900ms ease-in-out infinite;/,
      "运行态必须保留 900ms 呼吸的流式光标"
    );
    assert.match(
      html,
      /:host\(\.__wbr_saving__\[data-wbr-saving-done="true"\]\) \.__wbr_saving_grapheme__\{color:#d1fae5 !important;-webkit-text-fill-color:#d1fae5 !important;\}/,
      "完成态必须强制覆盖所有字素颜色"
    );
    assert.match(
      html,
      /:host\(\.__wbr_saving__\[data-wbr-saving-done="true"\]\) \.wbr-shell::after\{animation:wbr-border-sweep \.4s/,
      "完成态应通过 400ms 翠绿边框光扫收尾"
    );
    assert.match(
      html,
      /:host\(\.__wbr_saving__\[data-wbr-saving-done="true"\]\) \.__wbr_saving_pct__\{display:block;visibility:hidden;\}/,
      "完成态必须隐藏 100% 但保留占位，避免轨道横向跳动"
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\.__wbr_saving__\[data-wbr-saving-kind="discard"\]\) \.wbr-shell\{width:var\(--wbr-saving-w\);min-width:var\(--wbr-saving-w\);max-width:var\(--wbr-saving-w\);border-color:rgba\(255,255,255,0\.13\);\}/,
      "丢弃态必须与导出态同宽并移除红色边框"
    );
    assert.match(
      html,
      /:host\(\[data-layout="mobile"\]\.__wbr_saving__\) \.__wbr_saving_text_wrap__/,
      "移动端必须隐藏阶段文字"
    );
    assert.match(
      html,
      /:host\(\.__wbr_saving__:not\(\[data-wbr-saving-kind="discard"\]\)\) \.__wbr_saving_track__\{display:block;\}/,
      "移动端仍必须显示固定长条"
    );
    assert.match(
      html,
      /@media \(prefers-reduced-motion:reduce\)\{[\s\S]*__wbr_spinner\.__wbr_saving_orb__[^{}]*\{animation:none;/,
      "减少动态效果模式必须停用光球和呼吸动效"
    );
    assert.match(
      html,
      /@media \(prefers-reduced-motion:reduce\)\{[\s\S]*__wbr_saving_track_fill__::after\{animation:none;/,
      "减少动态效果模式必须停用长条 sheen 和流式光标"
    );
    assert.match(
      html,
      /\.__wbr_drag_handle,\.__wbr_dot,\[data-wbr-rec-tag\],\.__wbr_btn_group,\.__wbr_divider__,\.__wbr_mobile_arrow__\{transition:opacity \.11s ease-out,transform \.12s cubic-bezier\(\.4,0,1,1\),filter \.11s ease-out;\}/,
      "录制态元素进入保存态时必须具备退场过渡，避免同步硬切"
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\.__wbr_saving__\) \.wbr-shell\{[^}]*justify-content:flex-end;/,
      "桌面保存态壳体须右对齐锚定退场按钮组，避免计时脱流引发左跳"
    );
    assert.match(
      html,
      /:host\(:not\(\[data-layout="mobile"\]\)\.__wbr_saving__\.__wbr_saving_morph__\) \.wbr-shell\{min-width:0;max-width:none;\}/,
      "形变过渡期间必须解除 min/max-width 钳位，避免 width transition 在首帧被 max-width 截断"
    );
    assert.match(
      html,
      /@keyframes wbr-saving-content-in\{from\{opacity:0;transform:translateX\(10px\) scale\(\.97\);filter:blur\(2px\);\}to\{opacity:1;transform:translateX\(0\) scale\(1\);filter:blur\(0\);\}\}/,
      "保存态内容须沿收缩方向带微位移顺势落位"
    );
  });

  test("普通录制隐藏冗余 REC 标签，暂停及非 RECORDING 健康状态自动显示", () => {
    const html = buildWidgetRootHtml({
      shortcutKeyText: "Alt+S",
      stopShortcutKeyText: "Ctrl+Shift+Y",
    });
    assert.match(
      html,
      /<span data-wbr-rec-tag data-wbr-rec-idle="true">REC<\/span>/
    );
    assert.match(
      html,
      /\[data-wbr-rec-tag\]\[data-wbr-rec-idle="true"\]\{display:none;\}/
    );

    widget = new RecordingWidget(callbacks);
    widget.mount();
    const recTag = mockRootElement.querySelector("[data-wbr-rec-tag]");
    assert.equal(recTag.textContent, "REC");
    assert.equal(recTag.getAttribute("data-wbr-rec-idle"), "true");

    widget.updatePauseState(true);
    assert.equal(recTag.textContent, t("widgetPaused"));
    assert.equal(recTag.getAttribute("data-wbr-rec-idle"), undefined);

    widget.updatePauseState(false);
    assert.equal(recTag.textContent, "REC");
    assert.equal(recTag.getAttribute("data-wbr-rec-idle"), "true");

    widget.updateHealth({
      code: "STORAGE_NEAR_LIMIT",
      badgeText: "FULL",
      badgeColor: "#f79009",
      message: "storage nearly full",
    } as any);
    assert.equal(recTag.textContent, "FULL");
    assert.equal(recTag.getAttribute("data-wbr-rec-idle"), undefined);

    widget.updateHealth({
      code: "RECORDING",
      badgeText: "REC",
      badgeColor: "#d92d20",
      message: "healthy",
    } as any);
    assert.equal(recTag.textContent, "REC");
    assert.equal(recTag.getAttribute("data-wbr-rec-idle"), "true");

    widget.updateHealth({
      code: "UNRECOVERABLE",
      badgeText: "ERR",
      badgeColor: "#101828",
      message: "unrecoverable",
    } as any);
    assert.equal(recTag.textContent, "ERR");
    assert.equal(recTag.getAttribute("data-wbr-rec-idle"), undefined);
  });

  test("支持 attachShadow 时优先挂载 Open Shadow DOM 并设置 data-layout 响应式属性", () => {
    let capturedMode: string | undefined;
    let shadowHtml = "";
    const origCreate = (globalThis.document as any).createElement;
    (globalThis.document as any).createElement = (tag: string) => {
      const el = origCreate(tag);
      el.attachShadow = (init: { mode: string }) => {
        capturedMode = init.mode;
        return {
          get innerHTML() {
            return shadowHtml;
          },
          set innerHTML(val: string) {
            shadowHtml = val;
          },
          querySelector: (sel: string) => mockRootElement.querySelector(sel),
        };
      };
      return el;
    };

    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      assert.equal(
        capturedMode,
        "open",
        "必须使用 Open Shadow DOM 以保证 Playwright E2E 自动穿透"
      );
      assert.ok(
        shadowHtml.includes("#__wbr_stop_btn__"),
        "Shadow DOM 内应保留核心按钮 ID"
      );
      assert.equal(mockRootElement.getAttribute("data-layout"), "desktop");
    } finally {
      (globalThis.document as any).createElement = origCreate;
    }
  });
});

describe("RecordingWidget - i18n", () => {
  test("暂停状态标签不得硬编码英文文案，必须走 t()", () => {
    const source = readAllWidgetSources();
    assert.ok(
      !source.includes('"IDLE PAUSED"') && !source.includes("'IDLE PAUSED'"),
      "recording-widget.ts 不得硬编码 'IDLE PAUSED'，应通过 t('idlePaused') 提供"
    );
    assert.ok(
      !source.includes('"PAUSED"') && !source.includes("'PAUSED'"),
      "recording-widget.ts 不得硬编码 'PAUSED'，应通过 t('widgetPaused') 提供"
    );
  });

  test("悬浮条与气泡 i18n key 必须双语言齐全且 en 文案不得混入中文", () => {
    const zhDict = loadDict("zh_CN");
    const enDict = loadDict("en");
    for (const key of [
      "idlePaused",
      "widgetPaused",
      "widgetBubbleGuide",
      "widgetBubbleGotIt",
      "widgetToolbarIssueTooltip",
      "widgetToolbarStopTooltip",
      "widgetCollapseTooltip",
      "widgetExpandTooltip",
      "discardRecording",
      "confirmDiscard",
      "widgetToolbarDiscardTooltip",
      "widgetStopAndExport",
      "discarding",
      "recordingDiscarded",
      "savingPhaseFinalizing",
      "savingPhaseAssembling",
      "savingPhasePacking",
      "savingPhaseDownloading",
      "savingDoneAi",
      "savingDoneTicket",
    ] as const) {
      assert.ok(key in zhDict, `i18n key '${key}' 缺失于 zh_CN/messages.json`);
      assert.ok(key in enDict, `i18n key '${key}' 缺失于 en/messages.json`);
      assert.ok(zhDict[key].message.trim().length > 0, `zh 文案 '${key}' 为空`);
      assert.ok(enDict[key].message.trim().length > 0, `en 文案 '${key}' 为空`);
      assert.ok(
        !/[\u4e00-\u9fff]/.test(enDict[key].message),
        `en 文案 '${key}' 不得混入中文`
      );
    }
    assert.equal(zhDict.widgetStopAndExport.message, "结束并导出");
    assert.equal(enDict.widgetStopAndExport.message, "Stop & Export");
  });

  test("悬浮条圈选与停止按钮具有强化的 Tooltip 语义与快捷键提示", () => {
    const source = readAllWidgetSources();
    assert.ok(
      source.includes(
        't("widgetToolbarIssueTooltip", [this.shortcutKeyText])'
      ) || source.includes('t("widgetToolbarIssueTooltip"'),
      "悬浮条 📷 按钮必须使用 widgetToolbarIssueTooltip 并注入快捷键"
    );
    assert.ok(
      source.includes(
        't("widgetToolbarStopTooltip", [this.stopShortcutKeyText])'
      ) || source.includes('t("widgetToolbarStopTooltip"'),
      "悬浮条 ⏹ 按钮必须使用 widgetToolbarStopTooltip 并注入快捷键"
    );
  });

  test("新手引导气泡按钮文案必须为行动驱动型 '开始操作'", () => {
    const zhDict = loadDict("zh_CN");
    const enDict = loadDict("en");
    assert.equal(zhDict.widgetBubbleGotIt.message, "开始操作");
    assert.match(enDict.widgetBubbleGotIt.message, /Start|Reproduce/i);
  });
});

describe("RecordingWidget - Smooth Close and Saving Lifecycle", () => {
  let widget: RecordingWidget;
  let mockRootElement: any;
  const callbacks = {
    onStop: () => {},
    onMarkIssue: () => {},
    getStartedAtEpochMs: () => Date.now(),
    isIdlePaused: () => false,
  };

  let stopBtnMock: any;
  let issueBtnMock: any;
  let discardBtnMock: any;
  let dragHandleMock: any;
  let stopCallCount = 0;
  let issueCallCount = 0;
  let discardCallCount = 0;

  beforeEach(() => {
    stopCallCount = 0;
    issueCallCount = 0;
    discardCallCount = 0;
    const createMockBtn = () => {
      const btnListeners = new Map<string, Function[]>();
      const btnClassSet = new Set<string>();
      return {
        style: {},
        disabled: false,
        textContent: "",
        title: "",
        classList: {
          add(cls: string) {
            btnClassSet.add(cls);
          },
          remove(cls: string) {
            btnClassSet.delete(cls);
          },
          contains(cls: string) {
            return btnClassSet.has(cls);
          },
        },
        addEventListener(event: string, fn: Function) {
          if (!btnListeners.has(event)) btnListeners.set(event, []);
          btnListeners.get(event)!.push(fn);
        },
        removeEventListener(event: string, fn: Function) {
          if (btnListeners.has(event)) {
            const arr = btnListeners.get(event)!;
            const idx = arr.indexOf(fn);
            if (idx >= 0) arr.splice(idx, 1);
          }
        },
        dispatchEvent(evt: any) {
          const fns = btnListeners.get(evt.type) || [];
          fns.forEach((fn) => fn(evt));
        },
        click() {
          const fns = btnListeners.get("click") || [];
          fns.forEach((fn) =>
            fn({
              stopPropagation() {},
              preventDefault() {},
              clientX: 10,
              clientY: 10,
            })
          );
        },
      };
    };
    stopBtnMock = createMockBtn();
    issueBtnMock = createMockBtn();
    discardBtnMock = createMockBtn();
    dragHandleMock = createMockBtn();

    const classSet = new Set<string>();
    mockRootElement = {
      id: "__wbr_recording_widget__",
      getBoundingClientRect() {
        return {
          left: 10,
          top: 10,
          right: 100,
          bottom: 50,
          width: 90,
          height: 40,
        };
      },
      style: {
        setProperty() {},
      },
      classList: {
        add(cls: string) {
          classSet.add(cls);
        },
        remove(cls: string) {
          classSet.delete(cls);
        },
        contains(cls: string) {
          return classSet.has(cls);
        },
      },
      setAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      querySelector(sel: string) {
        if (sel.includes("timer_display")) {
          return { innerHTML: "", textContent: "" };
        }
        if (sel.includes("stop_btn")) {
          return stopBtnMock;
        }
        if (sel.includes("issue_btn")) {
          return issueBtnMock;
        }
        if (sel.includes("discard_btn")) {
          return discardBtnMock;
        }
        if (sel.includes("drag_handle")) {
          return dragHandleMock;
        }
        return null;
      },
      remove() {},
    };

    (globalThis as any).document = {
      body: {
        appendChild() {},
      },
      createElement() {
        return mockRootElement;
      },
    };
    const winListeners = new Map<string, Function[]>();
    (globalThis as any).window = {
      top: {},
      addEventListener(type: string, fn: Function) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type)!.push(fn);
      },
      removeEventListener(type: string, fn: Function) {
        if (winListeners.has(type)) {
          const arr = winListeners.get(type)!;
          const idx = arr.indexOf(fn);
          if (idx >= 0) arr.splice(idx, 1);
        }
      },
      setInterval() {
        return 1;
      },
      clearInterval() {},
      setTimeout(fn: () => void, ms: number) {
        return setTimeout(fn, ms);
      },
      clearTimeout(id: any) {
        clearTimeout(id);
      },
    };
    (globalThis as any).window.top = (globalThis as any).window;
  });

  afterEach(() => {
    if ((widget as any)?.container) {
      widget.unmount();
    }
  });

  test("closeSmoothly 添加 __wbr_closing__ 类并平滑卸载挂件", async () => {
    widget = new RecordingWidget({
      ...callbacks,
      onStop: () => {
        stopCallCount++;
      },
    });
    widget.mount();
    assert.equal((widget as any).container !== undefined, true);
    assert.equal(widget.isClosing, false);

    const closePromise = widget.closeSmoothly(20);
    assert.equal(widget.isClosing, true);
    assert.equal(mockRootElement.classList.contains("__wbr_closing__"), true);
    await closePromise;
    assert.equal(widget.isClosing, false);
    assert.equal((widget as any).container, undefined);
  });

  test("closeSmoothly 并发调用返回同一 Promise，同时等待完成", async () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    const p1 = widget.closeSmoothly(25);
    const p2 = widget.closeSmoothly(25);
    assert.equal(p1, p2);
    await Promise.all([p1, p2]);
    assert.equal((widget as any).container, undefined);
  });

  test("在 closeSmoothly 执行期间调用 mount()，中止正在关闭的旧挂件并成功挂载新挂件", async () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();
    assert.equal((widget as any).container !== undefined, true);

    const closePromise = widget.closeSmoothly(50);
    assert.equal(widget.isClosing, true);

    // 在关闭过程中重新 mount（如快速开启新会话）
    widget.mount();
    assert.equal(widget.isClosing, false);
    assert.equal((widget as any).container !== undefined, true);

    // 原关闭任务即使到期，也不得销毁新挂载的 widget
    await closePromise;
    assert.equal((widget as any).container !== undefined, true);
  });

  test("在 closeSmoothly 执行期间调用 unmount()，清理定时器并正常 resolve", async () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();

    const closePromise = widget.closeSmoothly(50);
    assert.equal(widget.isClosing, true);

    widget.unmount();
    assert.equal(widget.isClosing, false);
    assert.equal((widget as any).container, undefined);

    // closePromise 应当正常 resolve 而不是 hang
    await closePromise;
  });

  test("isSaving 或 isClosing 状态下点击 stop 与 issue 按钮被拦截，不触发重复回调", () => {
    widget = new RecordingWidget({
      ...callbacks,
      onStop: () => {
        stopCallCount++;
      },
      onMarkIssue: () => {
        issueCallCount++;
      },
    });
    widget.mount();

    // 正常状态点击：应当触发
    stopBtnMock.click();
    issueBtnMock.click();
    assert.equal(stopCallCount, 1);
    assert.equal(issueCallCount, 1);

    // setSavingState(true) 状态下点击：应当被拦截阻断
    widget.setSavingState(true);
    stopBtnMock.click();
    issueBtnMock.click();
    assert.equal(stopCallCount, 1);
    assert.equal(issueCallCount, 1);

    // 恢复正常后点击：恢复响应
    widget.setSavingState(false);
    stopBtnMock.click();
    assert.equal(stopCallCount, 2);

    // closeSmoothly 关闭状态下点击：应当被拦截阻断
    void widget.closeSmoothly(50);
    stopBtnMock.click();
    issueBtnMock.click();
    assert.equal(stopCallCount, 2);
    assert.equal(issueCallCount, 1);
  });

  test("setSavingState(true) 激活 isSaving 状态并在挂件添加 __wbr_saving__ 类", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();
    assert.equal(widget.isSaving, false);

    widget.setSavingState(true);
    assert.equal(widget.isSaving, true);
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), true);

    widget.setSavingState(false);
    assert.equal(widget.isSaving, false);
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), false);
  });

  test("未 mount 时调用 closeSmoothly 安全返回无异常", async () => {
    widget = new RecordingWidget(callbacks);
    assert.equal((widget as any).container, undefined);
    await widget.closeSmoothly(10);
    assert.equal((widget as any).container, undefined);
  });

  test("closeSmoothly(0) 立即卸载挂件并 resolve", async () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();
    assert.equal((widget as any).container !== undefined, true);
    await widget.closeSmoothly(0);
    assert.equal(widget.isClosing, false);
    assert.equal((widget as any).container, undefined);
  });

  test("isClosing 状态下调用 setSavingState 无效，不破坏关闭状态", async () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();
    const p = widget.closeSmoothly(30);
    assert.equal(widget.isClosing, true);
    widget.setSavingState(true);
    widget.setSavingState(false);
    assert.equal(widget.isClosing, true);
    await p;
    assert.equal((widget as any).container, undefined);
  });

  test("isClosing 状态下 updateLanguage、updatePauseState 与 updateHealth 安全忽略不操作 DOM", async () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();
    const p = widget.closeSmoothly(30);
    widget.updateLanguage();
    widget.updatePauseState(true);
    widget.updateHealth({ badgeColor: "#000", message: "ok" } as any);
    assert.equal(widget.isClosing, true);
    await p;
  });

  test("setSavingState 处理期间保持明亮，结束后重新启动 1.5 秒闲置变淡计时", () => {
    let timeoutMs = 0;
    const origSetTimeout = (globalThis as any).window.setTimeout;
    (globalThis as any).window.setTimeout = (fn: () => void, ms: number) => {
      timeoutMs = ms;
      return 999;
    };
    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      mockRootElement.classList.add("__wbr_idle_dim__");
      widget.setSavingState(true);
      assert.equal(
        mockRootElement.classList.contains("__wbr_idle_dim__"),
        false,
        "进入保存态时必须立即清除桌面闲置变淡"
      );
      widget.setSavingState(false);
      assert.equal(widget.isSaving, false);
      assert.equal(timeoutMs, 1500);
    } finally {
      (globalThis as any).window.setTimeout = origSetTimeout;
    }
  });

  test("isSaving 状态下 updateLanguage、updatePauseState 与 updateHealth 安全忽略不操作 DOM", () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();
    widget.setSavingState(true);
    assert.equal(widget.isSaving, true);

    widget.updateLanguage();
    widget.updatePauseState(true);
    widget.updateHealth({ badgeColor: "#000", message: "warn" } as any);
    assert.equal(widget.isSaving, true);
    assert.equal(mockRootElement.classList.contains("__wbr_saving__"), true);
  });

  test("closeSmoothly(NaN) 安全回退默认时长并正常关闭", async () => {
    widget = new RecordingWidget(callbacks);
    widget.mount();
    assert.equal((widget as any).container !== undefined, true);
    // 传入 NaN，测试内部 safeDuration 防御性机制生效且顺利 resolve
    const p = widget.closeSmoothly(NaN as any);
    assert.equal(widget.isClosing, true);
    // 手动调用 unmount 加速结束测试并验证状态闭环
    widget.unmount();
    await p;
    assert.equal((widget as any).container, undefined);
  });

  test("document.hidden 为 true 时 closeSmoothly 立即卸载挂件不依赖定时器", async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(
      (globalThis as any).document,
      "hidden"
    );
    Object.defineProperty((globalThis as any).document, "hidden", {
      configurable: true,
      get: () => true,
    });
    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();
      assert.equal((widget as any).container !== undefined, true);

      await widget.closeSmoothly(260);
      assert.equal(widget.isClosing, false);
      assert.equal((widget as any).container, undefined);
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(
          (globalThis as any).document,
          "hidden",
          prevDescriptor
        );
      } else {
        delete (globalThis as any).document.hidden;
      }
    }
  });

  test("在拖拽过程中调用 unmount()，能通过 cleanupDragListeners 干净移除 Pointer Events 与 resize 监听器", () => {
    const removedWinTypes: string[] = [];
    const removedViewportTypes: string[] = [];
    const origRemoveEventListener = (globalThis as any).window
      .removeEventListener;
    (globalThis as any).window.removeEventListener = (
      type: string,
      fn: any
    ) => {
      removedWinTypes.push(type);
      return origRemoveEventListener.call((globalThis as any).window, type, fn);
    };
    (globalThis as any).window.visualViewport = {
      addEventListener() {},
      removeEventListener(type: string) {
        removedViewportTypes.push(type);
      },
    };

    try {
      widget = new RecordingWidget(callbacks);
      widget.mount();

      // 触发 pointerdown 开启拖拽，并分发一次 pointermove
      const dragHandle = mockRootElement.querySelector(".__wbr_drag_handle");
      assert.ok(dragHandle);
      dragHandle.dispatchEvent({
        type: "pointerdown",
        pointerId: 3,
        button: 0,
        stopPropagation() {},
        preventDefault() {},
        clientX: 100,
        clientY: 200,
      });

      // 在拖拽中突然卸载
      widget.unmount();
      assert.ok(
        removedWinTypes.includes("pointermove") &&
          removedWinTypes.includes("pointerup") &&
          removedWinTypes.includes("pointercancel"),
        "卸载时应当清理 pointermove、pointerup 与 pointercancel 监听器"
      );
      assert.ok(
        removedWinTypes.includes("resize") &&
          removedViewportTypes.includes("resize"),
        "卸载时应当清理 window 与 visualViewport 的 resize 监听器"
      );
    } finally {
      (globalThis as any).window.removeEventListener = origRemoveEventListener;
    }
  });

  test("discard 按钮行内二次确认：首次点击进入确认态，二次点击触发 onDiscard", () => {
    widget = new RecordingWidget({
      ...callbacks,
      onDiscard: () => {
        discardCallCount++;
      },
    });
    widget.mount();

    assert.equal(discardBtnMock.textContent, t("discardRecording"));
    assert.equal(
      discardBtnMock.classList.contains("__wbr_confirming__"),
      false
    );

    // 首次点击：仅进入确认态，不触发 onDiscard
    discardBtnMock.click();
    assert.equal(discardCallCount, 0);
    assert.equal(discardBtnMock.textContent, t("confirmDiscard"));
    assert.equal(discardBtnMock.classList.contains("__wbr_confirming__"), true);

    // 二次点击：触发 onDiscard 并恢复按钮初始状态
    discardBtnMock.click();
    assert.equal(discardCallCount, 1);
    assert.equal(discardBtnMock.textContent, t("discardRecording"));
    assert.equal(
      discardBtnMock.classList.contains("__wbr_confirming__"),
      false
    );
  });

  test("discard 按钮行内二次确认：超时 3 秒未点击或点击其他按钮时自动恢复", () => {
    let confirmTimeoutFn: (() => void) | undefined;
    const origSetTimeout = (globalThis as any).window.setTimeout;
    (globalThis as any).window.setTimeout = (fn: () => void, ms: number) => {
      if (ms === 3000) {
        confirmTimeoutFn = fn;
        return 3001;
      }
      return origSetTimeout(fn, ms);
    };

    try {
      widget = new RecordingWidget({
        ...callbacks,
        onStop: () => {
          stopCallCount++;
        },
        onDiscard: () => {
          discardCallCount++;
        },
      });
      widget.mount();

      // 首次点击进入确认态
      discardBtnMock.click();
      assert.equal(
        discardBtnMock.classList.contains("__wbr_confirming__"),
        true
      );
      assert.ok(confirmTimeoutFn, "应当注册 3000ms 超时恢复定时器");

      // 触发 3 秒超时：自动恢复为初始态
      confirmTimeoutFn!();
      assert.equal(
        discardBtnMock.classList.contains("__wbr_confirming__"),
        false
      );
      assert.equal(discardBtnMock.textContent, t("discardRecording"));
      assert.equal(discardCallCount, 0);

      // 再次点击重新进入确认态，随后点击 stopBtn 应主动重置确认态
      discardBtnMock.click();
      assert.equal(
        discardBtnMock.classList.contains("__wbr_confirming__"),
        true
      );
      stopBtnMock.click();
      assert.equal(stopCallCount, 1);
      assert.equal(
        discardBtnMock.classList.contains("__wbr_confirming__"),
        false
      );
      assert.equal(discardCallCount, 0);
    } finally {
      (globalThis as any).window.setTimeout = origSetTimeout;
    }
  });
});
