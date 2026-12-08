import type {
  DomAncestorSnapshot,
  ElementDescriptor,
  TargetDomSnapshot,
} from "../../../shared/protocol";
import {
  type PrivacyMode,
  isSensitiveKeyName,
  containsSensitiveData,
} from "../../../domain/privacy-policy";
import {
  elementAtPoint,
  isIgnoredOverlayElement,
} from "../../../shared/dom/element-picker";

export type RectLike = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// ─── Utilities ───

export const isWidgetElement = isIgnoredOverlayElement;

export function cssEscape(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

function isIconLikeElement(element: Element, tag: string): boolean {
  return (
    tag === "i" ||
    tag === "svg" ||
    Array.from(element.classList).some((c) => /icon|ico\b/i.test(c))
  );
}

export function textOf(
  element: Element,
  privacyMode: PrivacyMode
): string | undefined {
  const isInput =
    typeof HTMLInputElement !== "undefined" &&
    element instanceof HTMLInputElement;
  const isTextarea =
    typeof HTMLTextAreaElement !== "undefined" &&
    element instanceof HTMLTextAreaElement;
  const isSelect =
    typeof HTMLSelectElement !== "undefined" &&
    element instanceof HTMLSelectElement;

  if (
    isInput &&
    (element as HTMLInputElement).type?.toLowerCase() === "password"
  ) {
    return undefined;
  }
  if (privacyMode === "strict" && (isInput || isTextarea || isSelect)) {
    return undefined;
  }
  if (privacyMode === "safe" && (isInput || isTextarea || isSelect)) {
    const attrs = [
      element.getAttribute("name"),
      element.id || element.getAttribute("id"),
      element.getAttribute("autocomplete"),
      element.getAttribute("aria-label"),
    ];
    if (attrs.some((v) => v && isSensitiveKeyName(v))) return undefined;
    const val =
      isInput || isTextarea
        ? (element as HTMLInputElement | HTMLTextAreaElement).value
        : (element as HTMLSelectElement).value;
    if (containsSensitiveData(val)) return undefined;
  }

  const labelled =
    element.getAttribute("aria-label") ||
    element.getAttribute("alt") ||
    element.getAttribute("title");
  const text =
    labelled ||
    (isInput || isTextarea
      ? (element as HTMLInputElement | HTMLTextAreaElement).value
      : element.textContent);
  const clean = text?.replace(/\s+/g, " ").trim().slice(0, 256) || undefined;
  if (!clean) return undefined;

  const tag = element.tagName.toLowerCase();
  if (
    isIconLikeElement(element, tag) &&
    !labelled &&
    (clean.length <= 1 || /^[\ue000-\uf8ff]$/u.test(clean))
  ) {
    return undefined;
  }
  return clean;
}

export function getFrameSelector(frameEl: Element): string {
  if (frameEl.id && !/[0-9a-f]{8,}|uuid|random/i.test(frameEl.id)) {
    return `iframe#${cssEscape(frameEl.id)}`;
  }
  for (const attr of ["data-testid", "data-test", "data-cy"]) {
    const val = frameEl.getAttribute(attr);
    if (val) return `iframe[${attr}="${cssEscape(val)}"]`;
  }
  const name = frameEl.getAttribute("name");
  if (name) return `iframe[name="${cssEscape(name)}"]`;
  const rawSrc = frameEl.getAttribute("src");
  if (
    rawSrc &&
    !rawSrc.startsWith("about:") &&
    !rawSrc.startsWith("blob:") &&
    !rawSrc.startsWith("data:")
  ) {
    try {
      const base = frameEl.ownerDocument?.baseURI || "http://localhost";
      const u = new URL(rawSrc, base);
      const path = u.pathname !== "/" ? u.pathname : rawSrc;
      return `iframe[src*="${cssEscape(path)}"]`;
    } catch {
      return `iframe[src*="${cssEscape(rawSrc)}"]`;
    }
  }
  const validClass = Array.from(frameEl.classList).find(
    (c) => !/[0-9a-f]{8,}|uuid|random/i.test(c)
  );
  if (validClass) return `iframe.${cssEscape(validClass)}`;
  const parent = frameEl.parentElement;
  if (parent) {
    const iframes = Array.from(
      parent.querySelectorAll(":scope > iframe, iframe")
    );
    const idx = iframes.indexOf(frameEl);
    if (idx >= 0) return `iframe:nth-of-type(${idx + 1})`;
  }
  return "iframe";
}

export function getFrameSelectorChain(win: Window | null): string[] {
  if (!win) return [];
  const chain: string[] = [];
  let curr: Window | null = win;
  let depth = 0;

  while (curr && depth < 5) {
    let isTop = false;
    try {
      isTop = !curr.parent || curr.parent === curr || curr === curr.top;
    } catch {
      isTop = false;
    }
    if (isTop) break;

    let frameEl: Element | null = null;
    try {
      frameEl = (curr as any).frameElement;
    } catch {
      frameEl = null;
    }

    if (frameEl) {
      chain.unshift(getFrameSelector(frameEl));
      try {
        curr = frameEl.ownerDocument?.defaultView ?? null;
      } catch {
        curr = null;
      }
    } else {
      let selector = "iframe";
      try {
        if (curr.name) {
          selector = `iframe[name="${cssEscape(curr.name)}"]`;
        } else if (
          curr.location?.pathname &&
          curr.location.pathname !== "/" &&
          curr.location.pathname !== "blank"
        ) {
          selector = `iframe[src*="${cssEscape(curr.location.pathname)}"]`;
        }
      } catch {
        selector = "iframe";
      }
      chain.unshift(selector);
      try {
        curr = curr.parent !== curr ? curr.parent : null;
      } catch {
        curr = null;
      }
    }
    depth++;
  }

  return chain;
}

// ─── Locators ───

function prefixLocatorsWithFrameChain(
  locators: ElementDescriptor["locators"],
  element: Element
): ElementDescriptor["locators"] {
  const frameChain = getFrameSelectorChain(
    element.ownerDocument?.defaultView ?? null
  );
  if (frameChain.length === 0) return locators;
  const prefix = `${frameChain.join(" >>> ")} >>> `;
  const frameReason = `位于子 Frame (${frameChain.join(" >>> ")})`;
  for (const c of locators) {
    c.expression = `${prefix}${c.expression}`;
    c.reasons = [frameReason, ...c.reasons];
  }
  return locators;
}

export function buildLocators(
  element: Element,
  privacyMode: PrivacyMode,
  cachedText?: string | null
): ElementDescriptor["locators"] {
  const candidates: ElementDescriptor["locators"] = [];
  const root = element.getRootNode() as Document | ShadowRoot;
  const add = (
    kind: string,
    expression: string,
    score: number,
    reasons: string[]
  ) => {
    let matchCount = 0;
    try {
      matchCount = root.querySelectorAll(expression).length;
    } catch {
      matchCount = 0;
    }
    const loc = {
      kind,
      expression,
      matchCount,
      stabilityScore: score,
      reasons,
    };
    candidates.push(loc);
    return loc;
  };

  for (const attr of ["data-testid", "data-test", "data-cy"]) {
    const value = element.getAttribute(attr);
    if (value) {
      const loc = add("testId", `[${attr}="${cssEscape(value)}"]`, 0.98, [
        `${attr} 是测试属性`,
      ]);
      if (loc.matchCount === 1) {
        return prefixLocatorsWithFrameChain([loc], element);
      }
    }
  }

  if (element.id && !/[0-9a-f]{8,}|uuid|random/i.test(element.id)) {
    const loc = add("id", `#${cssEscape(element.id)}`, 0.9, ["稳定 ID"]);
    if (loc.matchCount === 1) {
      const sorted = candidates
        .sort((a, b) => b.stabilityScore - a.stabilityScore)
        .slice(0, 8);
      return prefixLocatorsWithFrameChain(sorted, element);
    }
  }

  const tag = element.tagName.toLowerCase();
  const role =
    element.getAttribute("role") || (tag === "button" ? "button" : undefined);
  if (role) {
    add("role", `[role="${cssEscape(role)}"]`, 0.86, ["语义角色"]);
  }

  const name = element.getAttribute("name");
  if (name) {
    add("attribute", `${tag}[name="${cssEscape(name)}"]`, 0.78, ["name 属性"]);
  }

  const text =
    cachedText !== undefined
      ? (cachedText ?? undefined)
      : textOf(element, privacyMode);
  if (text && text.length < 80) {
    candidates.push({
      kind: "text",
      expression: text,
      matchCount: 1,
      stabilityScore: 0.6,
      reasons: ["可见文本摘要"],
    });
  }
  add("css", tag, 0.25, ["CSS 兜底定位器"]);

  const sorted = candidates
    .sort((a, b) => b.stabilityScore - a.stabilityScore)
    .slice(0, 8);
  return prefixLocatorsWithFrameChain(sorted, element);
}

const ICON_SEMANTIC_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/close|cancel/i, "关闭图标"],
  [/arrow-left|prev|back|fold|collapse/i, "返回/折叠"],
  [/arrow-right|next|expand|unfold/i, "前进/展开"],
  [/arrow-down|caret-down/i, "下拉"],
  [/arrow-up|caret-up/i, "收起"],
  [/delete|remove|trash/i, "删除"],
  [/edit|pencil/i, "编辑"],
  [/search/i, "搜索"],
  [/refresh|reload/i, "刷新"],
  [/info|help|question/i, "详情/提示"],
  [/check|success/i, "确认"],
  [/more/i, "更多"],
];

function cleanLabelText(raw: string | null | undefined): string | undefined {
  const cleaned = raw
    ?.replace(/\s+/g, " ")
    .replace(/[:：]\s*$/, "")
    .trim();
  return cleaned ? cleaned.slice(0, 256) : undefined;
}

export function resolveAccessibleName(element: Element): string | undefined {
  const ariaLabel = element.getAttribute("aria-label")?.trim();
  if (ariaLabel) return ariaLabel.slice(0, 256);

  const title = element.getAttribute("title")?.trim();
  if (title) return title.slice(0, 256);

  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy && element.ownerDocument) {
    const texts = labelledBy
      .split(/\s+/)
      .filter(Boolean)
      .map((id) =>
        element.ownerDocument.getElementById(id)?.textContent?.trim()
      )
      .filter(Boolean);
    if (texts.length > 0) return texts.join(" ").slice(0, 256);
  }

  const tag = element.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    if (element.id && element.ownerDocument) {
      const labelText = cleanLabelText(
        element.ownerDocument.querySelector(
          `label[for="${cssEscape(element.id)}"]`
        )?.textContent
      );
      if (labelText) return labelText;
    }
    const parentLabelText = cleanLabelText(
      element.closest("label")?.textContent
    );
    if (parentLabelText) return parentLabelText;

    const formItem = element.closest(
      ".el-form-item, .ant-form-item, .form-group, .form-item, [class*='form-item']"
    );
    if (formItem) {
      const formLabelText = cleanLabelText(
        formItem.querySelector(
          ".el-form-item__label, .ant-form-item-label, label, [class*='label']"
        )?.textContent
      );
      if (formLabelText) return formLabelText;
    }
    const placeholder = element.getAttribute("placeholder")?.trim();
    if (placeholder) return placeholder.slice(0, 256);
  }

  if (isIconLikeElement(element, tag)) {
    const classStr = Array.from(element.classList).join(" ").toLowerCase();
    for (const [pattern, label] of ICON_SEMANTIC_PATTERNS) {
      if (pattern.test(classStr)) return label;
    }
  }

  return undefined;
}

// ─── Element Descriptor ───

export interface DescribeOptions {
  /** 复用外部已计算的 getBoundingClientRect，避免重复触发 Reflow */
  rect?: RectLike;
  /** 对根文档（如 documentElement 滚动）跳过全页 textContent 扫描与全量 buildLocators */
  minimal?: boolean;
}

export function describe(
  element: Element,
  privacyMode: PrivacyMode,
  options?: DescribeOptions
): ElementDescriptor {
  const rect = options?.rect ?? element.getBoundingClientRect();
  const attributes: Record<string, string> = {};
  for (const attr of Array.from(element.attributes)) {
    if (
      /^(data-testid|data-test|data-cy|name|type|role|href)$/.test(attr.name) ||
      attr.name.startsWith("aria-")
    ) {
      attributes[attr.name] = attr.value.slice(0, 512);
    }
  }
  const tagName = element.tagName.toLowerCase();
  const role = element.getAttribute("role") || undefined;
  const isMinimal = Boolean(options?.minimal || tagName === "html");
  const text = isMinimal ? undefined : textOf(element, privacyMode);
  const locators = isMinimal
    ? prefixLocatorsWithFrameChain(
        [
          {
            kind: "css",
            expression: tagName,
            matchCount: 1,
            stabilityScore: 0.25,
            reasons: ["CSS 兜底定位器"],
          },
        ],
        element
      )
    : buildLocators(element, privacyMode, text ?? null);

  return {
    tagName,
    id: element.id || undefined,
    classNames: Array.from(element.classList).slice(0, 12),
    attributes,
    text,
    role,
    accessibleName: isMinimal ? undefined : resolveAccessibleName(element),
    boundingBox: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
    locators,
    framework: undefined,
  };
}

// ─── HTML Snapshot ───

export function snapshotHtml(element: Element): {
  sanitizedHtml?: string;
  htmlTruncated?: boolean;
} {
  try {
    const clone = element.cloneNode(true) as Element;
    clone
      .querySelectorAll("script,style,object,embed")
      .forEach((node) => node.remove());
    clone.querySelectorAll("input,textarea,select").forEach((node) => {
      node.removeAttribute("value");
      node.textContent = "";
    });
    const iframes: Element[] = [];
    if (clone.tagName.toLowerCase() === "iframe") iframes.push(clone);
    clone.querySelectorAll("iframe").forEach((node) => iframes.push(node));
    for (const iframe of iframes) {
      iframe.setAttribute("data-bug-lens-frame", "true");
      iframe.removeAttribute("srcdoc");
      iframe.textContent = "";
    }
    clone.querySelectorAll("*").forEach((node) => {
      for (const attribute of Array.from(node.attributes)) {
        if (
          /^on/i.test(attribute.name) ||
          /^(value|srcdoc|nonce)$/i.test(attribute.name)
        ) {
          node.removeAttribute(attribute.name);
        } else if (attribute.value.length > 512) {
          node.setAttribute(attribute.name, attribute.value.slice(0, 512));
        }
      }
    });
    const html = clone.outerHTML;
    return html.length > 32_768
      ? {
          sanitizedHtml: `${html.slice(0, 32_768)}\n[TRUNCATED]`,
          htmlTruncated: true,
        }
      : { sanitizedHtml: html };
  } catch {
    return {};
  }
}

// ─── DOM Snapshot ───

const SNAPSHOT_STYLE_KEYS = [
  "display",
  "visibility",
  "opacity",
  "position",
  "z-index",
  "width",
  "height",
  "color",
  "background-color",
  "pointer-events",
  "overflow",
] as const;

function toAncestorSnapshot(el: Element): DomAncestorSnapshot {
  return {
    tagName: el.tagName.toLowerCase(),
    id: el.id || undefined,
    classNames: Array.from(el.classList).slice(0, 12),
    role: el.getAttribute("role") || undefined,
    accessibleName: el.getAttribute("aria-label") || undefined,
  };
}

export function buildDomSnapshot(
  element: Element,
  privacyMode: PrivacyMode,
  precomputedRect?: RectLike
): TargetDomSnapshot {
  const ancestors: DomAncestorSnapshot[] = [];
  let currEl: Element | null = element;
  let parent = element.parentElement;
  while (ancestors.length < 5) {
    if (parent) {
      ancestors.push(toAncestorSnapshot(parent));
      currEl = parent;
      parent = parent.parentElement;
    } else {
      const win: Window | null = currEl?.ownerDocument?.defaultView ?? null;
      let frameEl: Element | null = null;
      try {
        if (win && win !== win.top) frameEl = (win as any).frameElement;
      } catch {
        frameEl = null;
      }
      if (frameEl && ancestors.length < 5) {
        ancestors.push(toAncestorSnapshot(frameEl));
        currEl = frameEl;
        parent = frameEl.parentElement;
      } else {
        break;
      }
    }
  }
  const rawStyle =
    typeof getComputedStyle !== "undefined" ? getComputedStyle(element) : null;
  const computedStyle: Record<string, string> = {};
  if (rawStyle) {
    for (const key of SNAPSHOT_STYLE_KEYS) {
      computedStyle[key] =
        typeof rawStyle.getPropertyValue === "function"
          ? rawStyle.getPropertyValue(key) || ""
          : (rawStyle as any)[key] || "";
    }
  }
  const input = element as HTMLInputElement;
  const frameChain = getFrameSelectorChain(
    element.ownerDocument?.defaultView ?? null
  );
  const frameSelector =
    frameChain.length > 0 ? frameChain.join(" >>> ") : undefined;

  return {
    capturedAtEpochMs: Date.now(),
    element: describe(
      element,
      privacyMode,
      precomputedRect ? { rect: precomputedRect } : undefined
    ),
    ...snapshotHtml(element),
    ancestors,
    frameSelector,
    state: {
      disabled:
        "disabled" in element
          ? Boolean((element as HTMLButtonElement).disabled)
          : undefined,
      checked: "checked" in element ? Boolean(input.checked) : undefined,
      selected:
        "selected" in element
          ? Boolean((element as HTMLOptionElement).selected)
          : undefined,
      expanded:
        element.getAttribute("aria-expanded") === "true"
          ? true
          : element.getAttribute("aria-expanded") === "false"
            ? false
            : undefined,
      hidden: rawStyle
        ? rawStyle.display === "none" || rawStyle.visibility === "hidden"
        : false,
    },
    computedStyle,
  } as TargetDomSnapshot & { frameSelector?: string };
}

// ─── Element at Point ───

export function pageElementAtPoint(
  clientX: number,
  clientY: number,
  selectionLayer: HTMLElement | undefined,
  _editorEl: HTMLElement | undefined
): Element | undefined {
  return (
    elementAtPoint(clientX, clientY, { hideElement: selectionLayer }) ??
    undefined
  );
}
