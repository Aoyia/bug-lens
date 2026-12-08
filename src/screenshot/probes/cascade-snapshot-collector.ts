import type {
  CascadeElementRef,
  CascadeIndex,
  CascadeInheritedRuleRef,
  CascadePropertySource,
  CascadeRuleSource,
  CascadeSheetSource,
  DomContextTreeV2,
} from "../../domain/screenshot-payload";

const INHERITABLE_PROPERTIES = new Set([
  "line-height",
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-align",
  "letter-spacing",
  "visibility",
  "word-break",
  "cursor",
]);

const MAX_NESTED_RULE_DEPTH = 10;

interface RawRuleEntry {
  sheetId: string;
  selectorText: string;
  rule: CSSStyleRule;
}

interface RuleIndexBucket {
  byClass: Map<string, RawRuleEntry[]>;
  byId: Map<string, RawRuleEntry[]>;
  byTag: Map<string, RawRuleEntry[]>;
  universal: RawRuleEntry[];
}

function addToMap(
  map: Map<string, RawRuleEntry[]>,
  key: string,
  entry: RawRuleEntry
): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(entry);
}

/** 按逗号拆分子选择器，按最具选择性的 key selector 投入分桶（延迟序列化 styleProps/cssText） */
function indexRawRule(entry: RawRuleEntry, bucket: RuleIndexBucket): void {
  const selectors = entry.selectorText.split(",");
  for (let i = 0; i < selectors.length; i++) {
    const rawSel = selectors[i].trim();
    if (!rawSel) continue;
    if (rawSel.includes("(")) {
      bucket.universal.push(entry);
      continue;
    }

    const parts = rawSel.split(/[\s>+~]+/);
    const lastPart = (parts[parts.length - 1] || rawSel).split(":")[0];
    const idMatch = lastPart.match(/#([\w-]+)/);
    if (idMatch) {
      addToMap(bucket.byId, idMatch[1], entry);
      continue;
    }
    const classMatch = lastPart.match(/\.([\w-]+)/);
    if (classMatch) {
      addToMap(bucket.byClass, classMatch[1], entry);
      continue;
    }
    const tagMatch = lastPart.match(/^([a-zA-Z][\w-]*)/);
    if (tagMatch) {
      addToMap(bucket.byTag, tagMatch[1].toLowerCase(), entry);
      continue;
    }
    bucket.universal.push(entry);
  }
}

function getCandidateRules(
  el: Element,
  bucket: RuleIndexBucket
): RawRuleEntry[] {
  const candidateSet = new Set<RawRuleEntry>();
  const addList = (list?: RawRuleEntry[]) => {
    if (!list) return;
    for (let i = 0; i < list.length; i++) candidateSet.add(list[i]);
  };

  if (el.id) addList(bucket.byId.get(el.id));

  if (el.classList && el.classList.length > 0) {
    for (let i = 0; i < el.classList.length; i++) {
      addList(bucket.byClass.get(el.classList[i]));
    }
  } else if (el.className && typeof el.className === "string") {
    const classes = el.className.trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < classes.length; i++)
      addList(bucket.byClass.get(classes[i]));
  }

  const tagName = el.tagName ? el.tagName.toLowerCase() : "";
  if (tagName) addList(bucket.byTag.get(tagName));
  addList(bucket.universal);
  return Array.from(candidateSet);
}

/** 构造合法的元素 CSS 选择器（清洗多空格 className，避免产出 ..foo 或孤立 .） */
function buildElementSelector(el: Element): string {
  if (el.id) return `#${el.id}`;
  const tagName = el.tagName ? el.tagName.toLowerCase() : "";
  if (el.className && typeof el.className === "string") {
    const classes = el.className.trim().split(/\s+/).filter(Boolean);
    if (classes.length > 0) return `.${classes.join(".")}`;
  }
  return tagName;
}

const isStyleRule = (rule: CSSRule): rule is CSSStyleRule =>
  (typeof CSSStyleRule !== "undefined" && rule instanceof CSSStyleRule) ||
  (typeof (rule as any)?.selectorText === "string" &&
    Boolean((rule as any)?.style) &&
    (rule as any).type !== 7);

const isKeyframesRule = (rule: CSSRule): boolean =>
  (typeof CSSKeyframesRule !== "undefined" &&
    rule instanceof CSSKeyframesRule) ||
  (rule as any)?.type === 7;

const isMediaRule = (rule: CSSRule): boolean =>
  (typeof CSSMediaRule !== "undefined" && rule instanceof CSSMediaRule) ||
  (rule as any)?.type === 4 ||
  (Boolean((rule as any)?.media) && Boolean((rule as any)?.cssRules));

const isSupportsRule = (rule: CSSRule): boolean =>
  (typeof CSSSupportsRule !== "undefined" && rule instanceof CSSSupportsRule) ||
  (rule as any)?.type === 12;

/** 递归展开顶层及 @media / @layer / @supports / @container 嵌套 CSSRuleList */
function collectRawRulesRecursive(
  cssRules: ArrayLike<CSSRule>,
  sheetId: string,
  bucket: RuleIndexBucket,
  depth = 0
): void {
  if (!cssRules || depth > MAX_NESTED_RULE_DEPTH) return;

  for (let i = 0; i < cssRules.length; i++) {
    const rule = cssRules[i];
    if (!rule || isKeyframesRule(rule)) continue;

    if (isStyleRule(rule)) {
      if (rule.selectorText) {
        indexRawRule(
          { sheetId, selectorText: rule.selectorText, rule },
          bucket
        );
      }
      continue;
    }

    const nestedRules = (rule as any).cssRules as
      ArrayLike<CSSRule> | undefined;
    if (!nestedRules || typeof nestedRules.length !== "number") continue;

    if (isMediaRule(rule)) {
      const mediaText =
        (rule as any).conditionText || (rule as any).media?.mediaText;
      if (
        mediaText &&
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function"
      ) {
        try {
          if (!window.matchMedia(mediaText).matches) continue;
        } catch {}
      }
    } else if (isSupportsRule(rule)) {
      const condText = (rule as any).conditionText;
      if (
        condText &&
        typeof CSS !== "undefined" &&
        typeof CSS.supports === "function"
      ) {
        try {
          if (!CSS.supports(condText)) continue;
        } catch {}
      }
    }

    collectRawRulesRecursive(nestedRules, sheetId, bucket, depth + 1);
  }
}

function extractStyleProps(
  style: CSSStyleDeclaration,
  inheritableOnly = false
): Record<string, string> {
  const props: Record<string, string> = {};
  for (let j = 0; j < style.length; j++) {
    const name = style[j];
    if (!inheritableOnly || INHERITABLE_PROPERTIES.has(name.toLowerCase())) {
      props[name] = style.getPropertyValue(name);
    }
  }
  return props;
}

export interface CollectCascadeOptions {
  domTree?: DomContextTreeV2;
  elements?: Element[];
  bounds?: { x: number; y: number; width: number; height: number };
}

export function collectCascadeIndex(
  options: CollectCascadeOptions = {}
): CascadeIndex {
  const emptyResult = (): CascadeIndex => ({
    sheets: [],
    rules: [],
    elements: [],
    perProperty: {},
    meta: {
      sheetCount: 0,
      ruleCount: 0,
      elementCount: 0,
      capturedAtEpochMs: Date.now(),
    },
  });

  if (typeof document === "undefined") return emptyResult();

  // 1. 先确定选区目标元素；无目标时跳过全页 CSSOM 扫描
  const targetElements: Element[] = [];
  if (options.elements && options.elements.length > 0) {
    targetElements.push(...options.elements);
  } else if (options.domTree) {
    const uniqueSelectors = new Set([
      ...options.domTree.anchors.map((a) => a.selector),
      ...options.domTree.leaves.map((l) => l.selector),
    ]);
    for (const sel of uniqueSelectors) {
      try {
        const el = document.querySelector(sel);
        if (el) targetElements.push(el);
      } catch {}
    }
  }
  if (targetElements.length === 0) return emptyResult();

  // 2. 遍历 styleSheets，递归展开嵌套规则并建轻量分桶（零提前序列化）
  const sheetById = new Map<string, CascadeSheetSource>();
  const ruleBucket: RuleIndexBucket = {
    byClass: new Map(),
    byId: new Map(),
    byTag: new Map(),
    universal: [],
  };

  let sheetCounter = 0;
  for (const sheet of Array.from(document.styleSheets || [])) {
    const sheetId = `s_${sheetCounter++}`;
    const ownerNode = sheet.ownerNode as HTMLElement | null;
    let cssRules: CSSRuleList | null = null;
    try {
      cssRules = sheet.cssRules;
    } catch {
      cssRules = null;
    }
    sheetById.set(sheetId, {
      id: sheetId,
      href: sheet.href || undefined,
      ownerNodeTag: ownerNode?.tagName?.toLowerCase(),
      rulesCount: cssRules ? cssRules.length : 0,
      isInline: ownerNode?.tagName?.toLowerCase() === "style",
    });
    if (cssRules) collectRawRulesRecursive(cssRules, sheetId, ruleBucket, 0);
  }

  // 3. 仅对实际命中目标元素或祖先可继承属性的规则延迟序列化
  const matchedRules: CascadeRuleSource[] = [];
  const materializedMap = new Map<RawRuleEntry, CascadeRuleSource>();
  const usedSheetIds = new Set<string>();
  let ruleCounter = 0;

  const materializeRule = (entry: RawRuleEntry): CascadeRuleSource => {
    const existing = materializedMap.get(entry);
    if (existing) return existing;
    const materialized: CascadeRuleSource = {
      id: `r_${ruleCounter++}`,
      sheetId: entry.sheetId,
      selectorText: entry.selectorText,
      cssText: entry.rule.cssText || "",
      styleProps: extractStyleProps(entry.rule.style, false),
    };
    materializedMap.set(entry, materialized);
    matchedRules.push(materialized);
    usedSheetIds.add(entry.sheetId);
    return materialized;
  };

  const elements: CascadeElementRef[] = [];
  const perPropertyMap: Record<string, CascadePropertySource[]> = {};
  const pushProp = (prop: string, ps: CascadePropertySource) => {
    (perPropertyMap[prop] ??= []).push(ps);
  };

  const ancestorCache = new WeakMap<
    Element,
    {
      inheritedRules: CascadeInheritedRuleRef[];
      propertySources: CascadePropertySource[];
    }
  >();

  let elementCounter = 0;
  for (const el of targetElements) {
    const elId = `e_${elementCounter++}`;
    const matchedRuleIds: string[] = [];
    const tagName = el.tagName ? el.tagName.toLowerCase() : "";
    const selector = buildElementSelector(el);

    for (const entry of getCandidateRules(el, ruleBucket)) {
      try {
        if (el.matches?.(entry.selectorText)) {
          const r = materializeRule(entry);
          matchedRuleIds.push(r.id);
          for (const [prop, value] of Object.entries(r.styleProps)) {
            pushProp(prop, { property: prop, value, sourceRuleId: r.id });
          }
        }
      } catch {}
    }

    const inheritedRules: CascadeInheritedRuleRef[] = [];
    let currParent = el.parentElement;
    while (
      currParent &&
      currParent !== document.body &&
      currParent !== document.documentElement
    ) {
      const cached = ancestorCache.get(currParent);
      if (cached) {
        inheritedRules.push(...cached.inheritedRules);
        for (const ps of cached.propertySources) pushProp(ps.property, ps);
        currParent = currParent.parentElement;
        continue;
      }

      const parentTagName = currParent.tagName
        ? currParent.tagName.toLowerCase()
        : "";
      const parentSelector = buildElementSelector(currParent);
      const parentInheritedRules: CascadeInheritedRuleRef[] = [];
      const parentPropertySources: CascadePropertySource[] = [];

      for (const entry of getCandidateRules(currParent, ruleBucket)) {
        try {
          if (currParent.matches?.(entry.selectorText)) {
            const inheritedProps = extractStyleProps(entry.rule.style, true);
            const propEntries = Object.entries(inheritedProps);
            if (propEntries.length > 0) {
              const r = materializeRule(entry);
              for (const [prop, value] of propEntries) {
                const ps: CascadePropertySource = {
                  property: prop,
                  value,
                  sourceRuleId: r.id,
                  inheritedFromSelector: parentSelector,
                };
                parentPropertySources.push(ps);
                pushProp(prop, ps);
              }
              const ruleRef: CascadeInheritedRuleRef = {
                ancestorSelector: parentSelector,
                ancestorTagName: parentTagName,
                ruleId: r.id,
                inheritedProps,
              };
              parentInheritedRules.push(ruleRef);
              inheritedRules.push(ruleRef);
            }
          }
        } catch {}
      }

      ancestorCache.set(currParent, {
        inheritedRules: parentInheritedRules,
        propertySources: parentPropertySources,
      });
      currParent = currParent.parentElement;
    }

    if (
      typeof HTMLElement !== "undefined" &&
      el instanceof HTMLElement &&
      el.style?.length > 0
    ) {
      for (let k = 0; k < el.style.length; k++) {
        const prop = el.style[k];
        pushProp(prop, {
          property: prop,
          value: el.style.getPropertyValue(prop),
          isInline: true,
        });
      }
    }

    elements.push({
      id: elId,
      selector,
      tagName,
      matchedRuleIds,
      inheritedRules: inheritedRules.length > 0 ? inheritedRules : undefined,
    });
  }

  // 4. 仅保留被命中规则引用的关联 stylesheet
  const sheets: CascadeSheetSource[] = [];
  for (const sheetId of usedSheetIds) {
    const sheet = sheetById.get(sheetId);
    if (sheet) sheets.push(sheet);
  }

  return {
    sheets,
    rules: matchedRules,
    elements,
    perProperty: perPropertyMap,
    meta: {
      sheetCount: sheets.length,
      ruleCount: matchedRules.length,
      elementCount: elements.length,
      capturedAtEpochMs: Date.now(),
    },
  };
}
