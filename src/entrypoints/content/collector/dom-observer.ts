import { message, type InteractionRecord } from "../../../shared/protocol";
import {
  type PrivacyMode,
  isSensitiveKeyName,
  containsSensitiveData,
} from "../../../domain/privacy-policy";
import { describe, isWidgetElement } from "./dom-snapshot";
import { normalizeCoordinates } from "./frame-geometry";

type SessionInfo = {
  nonce: string;
  sessionId: string;
  privacyMode: PrivacyMode;
  frameId?: number;
};

export type DomObserverDeps = {
  getSession(): SessionInfo | undefined;
  isIssueActive(): boolean;
  beginIssueSelection(): void;
  removeIssueUi(): void;
  /** 一次用户交互被确认为有效后触发（用于框架状态等周期证据采集）。 */
  onEvidenceTick?: () => void;
};

type InputSession = {
  firstCreatedAt: number;
  eventCount: number;
  lastInputType?: string;
  isTrusted: boolean;
  session: SessionInfo;
  idleTimer: number;
  maxTimer: number;
};

type ScrollSession = {
  scrollX: number;
  scrollY: number;
  dx: number;
  dy: number;
  direction: "up" | "down" | "left" | "right";
  isTrusted: boolean;
  session: SessionInfo;
  timer: number;
};

type KeyRepeatSession = {
  firstRecord: InteractionRecord;
  latestRecord: InteractionRecord;
  key: string;
  element: Element;
  repeatCount: number;
  idleTimer: number;
};

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift"]);
const ACTION_KEYS = new Set([
  "Enter",
  "Escape",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "Delete",
]);
const INTERACTIVE_TAGS = new Set([
  "button",
  "a",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "li",
]);
const INTERACTIVE_ROLE_RE =
  /^(button|tab|menuitem|menuitemcheckbox|menuitemradio|option|checkbox|radio|switch|link|treeitem)$/i;

export class DomObserver {
  private readonly pending = new Map<string, InteractionRecord>();
  private readonly inputSessions = new Map<Element, InputSession>();
  private keyRepeatSession: KeyRepeatSession | undefined;
  private attached = false;
  private lastScrollX = 0;
  private lastScrollY = 0;
  private scrollSession: ScrollSession | undefined;
  private lastConfirmedClick:
    | {
        id: string;
        element: Element;
        clientX: number;
        clientY: number;
        createdAt: number;
      }
    | undefined;

  private messageQueue: Array<() => void> = [];
  private isFlushScheduled = false;

  private readonly listenerSpecs: Array<{
    type: string;
    handler: EventListener;
    passive: boolean;
  }>;

  constructor(private readonly deps: DomObserverDeps) {
    this.listenerSpecs = [
      {
        type: "pointerdown",
        handler: this.onPointerdown.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "click",
        handler: this.onClick.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "input",
        handler: this.onInput.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "change",
        handler: this.onChange.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "submit",
        handler: this.onSubmit.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "keydown",
        handler: this.onKeydownAltS.bind(this) as EventListener,
        passive: false,
      },
      {
        type: "keydown",
        handler: this.onKeydownAction.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "keyup",
        handler: this.onKeyup.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "scroll",
        handler: this.onScroll.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "contextmenu",
        handler: this.onContextmenu.bind(this) as EventListener,
        passive: true,
      },
      {
        type: "dblclick",
        handler: this.onDblclick.bind(this) as EventListener,
        passive: true,
      },
    ];
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    for (const spec of this.listenerSpecs) {
      document.addEventListener(
        spec.type,
        spec.handler,
        spec.passive ? { capture: true, passive: true } : { capture: true }
      );
    }
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.flushMessageQueue();
    for (const spec of this.listenerSpecs) {
      document.removeEventListener(spec.type, spec.handler, true);
    }
  }

  clearPending(): void {
    this.flushMessageQueue();
    this.pending.clear();
    for (const s of this.inputSessions.values()) {
      window.clearTimeout(s.idleTimer);
      window.clearTimeout(s.maxTimer);
    }
    this.inputSessions.clear();
    if (this.keyRepeatSession) {
      window.clearTimeout(this.keyRepeatSession.idleTimer);
      this.keyRepeatSession = undefined;
    }
    if (this.scrollSession) {
      window.clearTimeout(this.scrollSession.timer);
      this.scrollSession = undefined;
    }
    this.lastConfirmedClick = undefined;
  }

  private enqueueMessage(task: () => void): void {
    this.messageQueue.push(task);
    if (!this.isFlushScheduled) {
      this.isFlushScheduled = true;
      queueMicrotask(() => this.flushMessageQueue());
    }
  }

  public flushMessageQueue(): void {
    this.isFlushScheduled = false;
    if (this.messageQueue.length === 0) return;
    const tasks = this.messageQueue;
    this.messageQueue = [];
    for (const task of tasks) task();
  }

  // ─── Private ───

  private firstElement(path: EventTarget[]): Element | undefined {
    return path.find((item): item is Element => item instanceof Element);
  }

  private findInteractiveTarget(
    path: EventTarget[],
    fallback?: Element
  ): Element | undefined {
    const elements = path.filter(
      (item): item is Element => item instanceof Element
    );
    if (elements.length === 0) {
      return fallback && !isWidgetElement(fallback) ? fallback : undefined;
    }
    if (elements.some((el) => isWidgetElement(el))) return undefined;

    for (const el of elements) {
      const tag = el.tagName.toLowerCase();
      if (tag === "body" || tag === "html") break;

      if (INTERACTIVE_TAGS.has(tag)) return el;
      const role = el.getAttribute("role");
      if (role && INTERACTIVE_ROLE_RE.test(role)) return el;
      if (
        el.classList.contains("el-button") ||
        el.classList.contains("ant-btn") ||
        el.classList.contains("btn")
      ) {
        return el;
      }
    }

    const first = elements[0] ?? fallback;
    return first && !isWidgetElement(first) ? first : undefined;
  }

  private send(
    record: InteractionRecord,
    type:
      | "interaction/candidate"
      | "interaction/confirmed"
      | "interaction/cancelled"
  ): void {
    this.enqueueMessage(() => {
      void chrome.runtime.sendMessage(
        message(type, { interaction: record }, record.sessionId)
      );
    });
  }

  private sendConfirmed(record: InteractionRecord): void {
    this.send(record, "interaction/confirmed");
  }

  private actionableKey(event: KeyboardEvent): boolean {
    if (MODIFIER_KEYS.has(event.key)) return false;
    return (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      ACTION_KEYS.has(event.key)
    );
  }

  private onKeydownAction(event: KeyboardEvent): void {
    const session = this.deps.getSession();
    if (
      !session ||
      this.deps.isIssueActive() ||
      !event.isTrusted ||
      !this.actionableKey(event)
    ) {
      return;
    }

    const isShortcut = event.metaKey || event.ctrlKey || event.altKey;
    const element =
      this.firstElement(event.composedPath()) ??
      (event.target instanceof Element
        ? event.target
        : document.documentElement);
    if (isWidgetElement(element)) return;
    if (this.inputSessions.has(element)) this.flushInputSession(element);

    const record = this.createRecord(event, element, "confirmed", "keydown", {
      key: event.key,
      code: event.code,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      repeat: event.repeat,
      isShortcut: isShortcut || undefined,
      shortcut: isShortcut ? this.formatShortcut(event) : undefined,
    });

    if (event.repeat) {
      const s = this.keyRepeatSession;
      if (s && s.key === event.key && s.element === element) {
        window.clearTimeout(s.idleTimer);
        s.latestRecord = record;
        s.repeatCount += 1;
        s.idleTimer = window.setTimeout(
          () => this.flushKeyRepeatSession(),
          500
        );
        return;
      }
      this.flushKeyRepeatSession();
      this.keyRepeatSession = {
        firstRecord: record,
        latestRecord: record,
        key: event.key,
        element,
        repeatCount: 1,
        idleTimer: window.setTimeout(() => this.flushKeyRepeatSession(), 500),
      };
      return;
    }

    this.flushKeyRepeatSession();
    this.sendConfirmed(record);
  }

  private createRecord(
    event: Event | { isTrusted: boolean },
    element: Element,
    status: InteractionRecord["status"],
    kind: InteractionRecord["kind"] = "click",
    metadata?: InteractionRecord["metadata"],
    options?: {
      session?: SessionInfo;
      createdAt?: number;
      minimalElement?: boolean;
    }
  ): InteractionRecord {
    const session = options?.session ?? this.deps.getSession()!;
    const now = options?.createdAt ?? Date.now();
    const id = crypto.randomUUID();
    const pointer =
      typeof MouseEvent !== "undefined" && event instanceof MouseEvent
        ? event
        : undefined;
    const keyboard =
      typeof KeyboardEvent !== "undefined" && event instanceof KeyboardEvent
        ? event
        : undefined;
    const rect = element.getBoundingClientRect();
    const localX = pointer?.clientX ?? Math.max(0, rect.left + rect.width / 2);
    const localY = pointer?.clientY ?? Math.max(0, rect.top + rect.height / 2);
    const norm = normalizeCoordinates(localX, localY);
    const clientX = norm.clientX;
    const clientY = norm.clientY;
    const pointerType =
      typeof PointerEvent !== "undefined" && event instanceof PointerEvent
        ? event.pointerType || "unknown"
        : keyboard
          ? "keyboard"
          : kind === "navigation"
            ? "navigation"
            : "form";
    const scrollX =
      typeof window !== "undefined" && typeof window.scrollX === "number"
        ? window.scrollX
        : 0;
    const scrollY =
      typeof window !== "undefined" && typeof window.scrollY === "number"
        ? window.scrollY
        : 0;

    return {
      id,
      sessionId: session.nonce,
      kind,
      status,
      createdAt: now,
      page: {
        url:
          typeof window !== "undefined" && window.location
            ? window.location.href
            : typeof location !== "undefined"
              ? location.href
              : "",
        title: typeof document !== "undefined" ? document.title : "",
        frameId:
          typeof session.frameId === "number" && session.frameId >= 0
            ? session.frameId
            : window.top === window
              ? 0
              : -1,
      },
      input: {
        pointerType,
        button: pointer?.button ?? 0,
        isTrusted: event.isTrusted,
      },
      coordinates: {
        clientX,
        clientY,
        localX,
        localY,
        pageX:
          typeof pointer?.pageX === "number"
            ? pointer.pageX + (clientX - localX)
            : clientX + scrollX,
        pageY:
          typeof pointer?.pageY === "number"
            ? pointer.pageY + (clientY - localY)
            : clientY + scrollY,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        devicePixelRatio: window.devicePixelRatio,
        viewport: norm.viewport,
      },
      element: describe(element, session.privacyMode, {
        rect,
        minimal: options?.minimalElement,
      }),
      metadata,
      screenshot: { status: "pending" },
    };
  }

  private isElementSensitive(element: Element): boolean {
    if (
      typeof HTMLInputElement !== "undefined" &&
      element instanceof HTMLInputElement &&
      element.type.toLowerCase() === "password"
    ) {
      return true;
    }
    const attrs = [
      element.getAttribute("name"),
      element.id || element.getAttribute("id"),
      element.getAttribute("autocomplete"),
      element.getAttribute("aria-label"),
    ];
    return attrs.some((v) => Boolean(v && isSensitiveKeyName(v)));
  }

  private inputMetadata(
    element: Element,
    session: { privacyMode: PrivacyMode },
    inputTypeOverride?: string
  ): InteractionRecord["metadata"] {
    const isSensitive = this.isElementSensitive(element);
    const isStrict = session.privacyMode === "strict";
    const isRaw = session.privacyMode === "raw";
    const shouldRedact = (raw: string) =>
      !isRaw && (isStrict || isSensitive || containsSensitiveData(raw));

    if (
      typeof HTMLInputElement !== "undefined" &&
      element instanceof HTMLInputElement
    ) {
      const password = element.type.toLowerCase() === "password";
      const rawVal = element.value;
      const redact = shouldRedact(rawVal);
      return {
        inputType: inputTypeOverride || element.type || "text",
        value: !redact ? rawVal.slice(0, 2_048) : undefined,
        valueLength: rawVal.length,
        valueRedacted: redact || password || undefined,
        checked: ["checkbox", "radio"].includes(element.type.toLowerCase())
          ? element.checked
          : undefined,
      };
    }
    if (
      typeof HTMLTextAreaElement !== "undefined" &&
      element instanceof HTMLTextAreaElement
    ) {
      const rawVal = element.value;
      const redact = shouldRedact(rawVal);
      return {
        inputType: inputTypeOverride || "textarea",
        value: !redact ? rawVal.slice(0, 2_048) : undefined,
        valueLength: rawVal.length,
        valueRedacted: redact || undefined,
      };
    }
    if (
      typeof HTMLSelectElement !== "undefined" &&
      element instanceof HTMLSelectElement
    ) {
      const selected = Array.from(element.selectedOptions);
      const rawValue = selected.map((option) => option.value).join(",");
      const redact = shouldRedact(rawValue);
      return {
        inputType: element.multiple ? "select-multiple" : "select-one",
        value: !redact ? rawValue.slice(0, 2_048) : undefined,
        valueLength: rawValue.length,
        valueRedacted: redact || undefined,
        selectedCount: selected.length,
      };
    }
    const text = element.textContent ?? "";
    const redact = shouldRedact(text);
    return {
      inputType: inputTypeOverride || "contenteditable",
      value: !redact ? text.slice(0, 2_048) : undefined,
      valueLength: text.length,
      valueRedacted: redact || undefined,
    };
  }

  // ─── Event Handlers ───

  private onPointerdown(event: PointerEvent): void {
    if (this.deps.isIssueActive()) return;
    const session = this.deps.getSession();
    if (!session || !event.isTrusted) return;
    const element = this.findInteractiveTarget(
      event.composedPath(),
      event.target instanceof Element ? event.target : undefined
    );
    if (!element || isWidgetElement(element)) return;
    const record = this.createRecord(event, element, "candidate");
    this.pending.set(record.id, record);
    this.send(record, "interaction/candidate");
    window.setTimeout(() => {
      if (this.pending.get(record.id)?.status === "candidate") {
        this.pending.delete(record.id);
        void chrome.runtime.sendMessage(
          message(
            "interaction/cancelled",
            { interactionId: record.id, interaction: record },
            record.sessionId
          )
        );
      }
    }, 750);
  }

  private onClick(event: MouseEvent): void {
    if (this.deps.isIssueActive()) return;
    const session = this.deps.getSession();
    if (!session || !event.isTrusted) return;
    const element = this.findInteractiveTarget(
      event.composedPath(),
      event.target instanceof Element ? event.target : undefined
    );
    if (!element || isWidgetElement(element)) return;
    const nearest = Array.from(this.pending.values()).find(
      (candidate) =>
        Math.abs(
          (candidate.coordinates.localX ?? candidate.coordinates.clientX) -
            event.clientX
        ) < 3 &&
        Math.abs(
          (candidate.coordinates.localY ?? candidate.coordinates.clientY) -
            event.clientY
        ) < 3
    );
    const record = nearest
      ? {
          ...nearest,
          status: "confirmed" as const,
          confirmedAt: Date.now(),
          element: describe(element, session.privacyMode),
        }
      : this.createRecord(event, element, "confirmed");
    if (nearest) this.pending.delete(nearest.id);
    this.send(record, "interaction/confirmed");
    this.lastConfirmedClick = {
      id: record.id,
      element,
      clientX: event.clientX,
      clientY: event.clientY,
      createdAt: Date.now(),
    };
    this.deps.onEvidenceTick?.();
  }

  private flushInputSession(element: Element, useChangeMeta = false): void {
    const s = this.inputSessions.get(element);
    if (!s) return;
    window.clearTimeout(s.idleTimer);
    window.clearTimeout(s.maxTimer);
    this.inputSessions.delete(element);

    const activeSession = this.deps.getSession() ?? s.session;
    const meta = this.inputMetadata(
      element,
      activeSession,
      useChangeMeta ? undefined : s.lastInputType
    );
    const record = this.createRecord(
      { isTrusted: s.isTrusted },
      element,
      "confirmed",
      "input",
      {
        ...meta,
        inputEventCount: s.eventCount > 1 ? s.eventCount : undefined,
      },
      {
        session: activeSession,
        createdAt: s.firstCreatedAt,
      }
    );
    this.sendConfirmed(record);
  }

  private onInput(event: Event): void {
    const session = this.deps.getSession();
    if (!session || this.deps.isIssueActive() || !event.isTrusted) return;
    const element =
      this.firstElement(event.composedPath()) ??
      (event.target instanceof Element ? event.target : undefined);
    if (!element || isWidgetElement(element)) return;

    const inputType =
      typeof InputEvent !== "undefined" && event instanceof InputEvent
        ? event.inputType
        : undefined;
    const existing = this.inputSessions.get(element);
    if (existing) {
      window.clearTimeout(existing.idleTimer);
      existing.eventCount += 1;
      existing.lastInputType = inputType;
      existing.isTrusted = event.isTrusted;
      existing.session = session;
      existing.idleTimer = window.setTimeout(
        () => this.flushInputSession(element),
        1500
      );
      return;
    }

    const idleTimer = window.setTimeout(
      () => this.flushInputSession(element),
      1500
    );
    const maxTimer = window.setTimeout(
      () => this.flushInputSession(element),
      10_000
    );
    this.inputSessions.set(element, {
      firstCreatedAt: Date.now(),
      eventCount: 1,
      lastInputType: inputType,
      isTrusted: event.isTrusted,
      session,
      idleTimer,
      maxTimer,
    });
    element.addEventListener(
      "blur",
      () => {
        const active = this.inputSessions.get(element);
        if (active) {
          window.clearTimeout(active.idleTimer);
          active.idleTimer = window.setTimeout(
            () => this.flushInputSession(element),
            300
          );
        }
      },
      { once: true }
    );
  }

  private onChange(event: Event): void {
    const session = this.deps.getSession();
    if (!session || this.deps.isIssueActive() || !event.isTrusted) return;
    const element =
      this.firstElement(event.composedPath()) ??
      (event.target instanceof Element ? event.target : undefined);
    if (!element || isWidgetElement(element)) return;

    if (
      typeof HTMLInputElement !== "undefined" &&
      element instanceof HTMLInputElement &&
      element.type === "file"
    ) {
      this.onFileUpload(event, element, session);
      return;
    }

    if (this.inputSessions.has(element)) {
      this.flushInputSession(element, true);
    } else {
      this.sendConfirmed(
        this.createRecord(
          event,
          element,
          "confirmed",
          "change",
          this.inputMetadata(element, session)
        )
      );
    }
  }

  private onSubmit(event: SubmitEvent): void {
    const session = this.deps.getSession();
    if (!session || this.deps.isIssueActive() || !event.isTrusted) return;
    const form =
      event.target instanceof HTMLFormElement ? event.target : undefined;
    if (!form || isWidgetElement(form)) return;
    this.sendConfirmed(
      this.createRecord(event, form, "confirmed", "submit", {
        formMethod: form.method.toUpperCase(),
        formAction: form.action,
      })
    );
  }

  private flushScrollSession(): void {
    const s = this.scrollSession;
    if (!s) return;
    this.scrollSession = undefined;
    const activeSession = this.deps.getSession() ?? s.session;
    const record = this.createRecord(
      { isTrusted: s.isTrusted },
      document.documentElement,
      "confirmed",
      "scroll",
      {
        scrollX: s.scrollX,
        scrollY: s.scrollY,
        scrollDeltaX: s.dx,
        scrollDeltaY: s.dy,
        scrollDirection: s.direction,
      },
      {
        session: activeSession,
        minimalElement: true,
      }
    );
    this.sendConfirmed(record);
  }

  private onScroll(event: Event): void {
    const session = this.deps.getSession();
    if (!session || this.deps.isIssueActive()) return;
    const target = event.target instanceof Element ? event.target : undefined;
    if (target && isWidgetElement(target)) return;
    const prevX = this.lastScrollX;
    const prevY = this.lastScrollY;
    const curX = window.scrollX;
    const curY = window.scrollY;
    const dx = Math.abs(curX - prevX);
    const dy = Math.abs(curY - prevY);
    this.lastScrollX = curX;
    this.lastScrollY = curY;
    if (dx < 50 && dy < 50) return;

    const direction: ScrollSession["direction"] =
      dy > dx
        ? curY > prevY
          ? "down"
          : "up"
        : curX > prevX
          ? "right"
          : "left";

    if (this.scrollSession) {
      window.clearTimeout(this.scrollSession.timer);
      this.scrollSession.scrollX = curX;
      this.scrollSession.scrollY = curY;
      this.scrollSession.dx = dx;
      this.scrollSession.dy = dy;
      this.scrollSession.direction = direction;
      this.scrollSession.isTrusted = event.isTrusted;
      this.scrollSession.session = session;
    } else {
      this.scrollSession = {
        scrollX: curX,
        scrollY: curY,
        dx,
        dy,
        direction,
        isTrusted: event.isTrusted,
        session,
        timer: 0,
      };
    }
    this.scrollSession.timer = window.setTimeout(
      () => this.flushScrollSession(),
      300
    );
  }

  private onContextmenu(event: MouseEvent): void {
    const session = this.deps.getSession();
    if (!session || this.deps.isIssueActive() || !event.isTrusted) return;
    const element = this.firstElement(event.composedPath());
    if (!element || isWidgetElement(element)) return;
    this.sendConfirmed(
      this.createRecord(event, element, "confirmed", "contextmenu")
    );
  }

  private onDblclick(event: MouseEvent): void {
    const session = this.deps.getSession();
    if (!session || this.deps.isIssueActive() || !event.isTrusted) return;
    const element = this.firstElement(event.composedPath());
    if (!element || isWidgetElement(element)) return;

    const last = this.lastConfirmedClick;
    if (
      last &&
      last.element === element &&
      Math.abs(last.clientX - event.clientX) < 3 &&
      Math.abs(last.clientY - event.clientY) < 3 &&
      Date.now() - last.createdAt < 100
    ) {
      this.enqueueMessage(() => {
        void chrome.runtime.sendMessage(
          message(
            "interaction/upgrade",
            {
              interactionId: last.id,
              kind: "dblclick",
            },
            session.sessionId
          )
        );
      });
      this.lastConfirmedClick = undefined;
      return;
    }

    this.sendConfirmed(
      this.createRecord(event, element, "confirmed", "dblclick")
    );
  }

  private onFileUpload(
    event: Event,
    input: HTMLInputElement,
    session: SessionInfo
  ): void {
    const files = input.files;
    if (!files || files.length === 0) return;
    const safeMode = session.privacyMode !== "raw";
    this.sendConfirmed(
      this.createRecord(event, input, "confirmed", "file", {
        fileCount: files.length,
        fileNames: safeMode ? undefined : Array.from(files).map((f) => f.name),
        fileTypes: Array.from(files).map((f) => f.type),
        fileSizes: safeMode ? undefined : Array.from(files).map((f) => f.size),
        fileAccept: input.accept || undefined,
      })
    );
  }

  private onKeydownAltS(event: KeyboardEvent): void {
    const session = this.deps.getSession();
    if (!session || !event.isTrusted) return;
    const isAltS =
      event.altKey &&
      (event.key.toLowerCase() === "s" || event.code === "KeyS");
    if (isAltS) {
      event.preventDefault();
      event.stopPropagation();
      if (this.deps.isIssueActive()) {
        this.deps.removeIssueUi();
      } else {
        this.deps.beginIssueSelection();
      }
    }
  }

  private flushKeyRepeatSession(): void {
    const s = this.keyRepeatSession;
    if (!s) return;
    window.clearTimeout(s.idleTimer);
    this.keyRepeatSession = undefined;
    const merged: InteractionRecord = {
      ...s.latestRecord,
      createdAt: s.firstRecord.createdAt,
      metadata: {
        ...s.latestRecord.metadata,
        repeatCount: s.repeatCount,
      },
    };
    this.sendConfirmed(merged);
  }

  private formatShortcut(event: KeyboardEvent): string | undefined {
    const parts: string[] = [];
    if (event.metaKey) parts.push("Cmd");
    if (event.ctrlKey) parts.push("Ctrl");
    if (event.altKey) parts.push("Alt");
    if (event.shiftKey) parts.push("Shift");
    if (!MODIFIER_KEYS.has(event.key)) {
      parts.push(event.key.length === 1 ? event.key.toUpperCase() : event.key);
    }
    return parts.length > 1 ? parts.join("+") : undefined;
  }

  private onKeyup(event: KeyboardEvent): void {
    if (this.keyRepeatSession?.key === event.key) this.flushKeyRepeatSession();
  }
}
