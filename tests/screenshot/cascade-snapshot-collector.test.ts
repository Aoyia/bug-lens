import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { collectCascadeIndex } from "../../src/screenshot/probes/cascade-snapshot-collector";

function createMockStyle(props: Record<string, string>) {
  const keys = Object.keys(props);
  const style: any = {
    length: keys.length,
    getPropertyValue: (name: string) => props[name] || "",
  };
  keys.forEach((k, idx) => {
    style[idx] = k;
  });
  return style;
}

function createMockCssRule(
  selectorText: string,
  props: Record<string, string>,
  onCssTextRead?: () => void
) {
  const rule: any = {
    type: 1,
    selectorText,
    style: createMockStyle(props),
  };
  Object.defineProperty(rule, "cssText", {
    get() {
      onCssTextRead?.();
      const body = Object.entries(props)
        .map(([k, v]) => `${k}: ${v};`)
        .join(" ");
      return `${selectorText} { ${body} }`;
    },
    enumerable: true,
  });
  return rule;
}

describe("Cascade Snapshot Collector (CSSOM 快照收集)", () => {
  test("在无 DOM 环境降级导出空快照结构", () => {
    const result = collectCascadeIndex({});
    assert.strictEqual(Array.isArray(result.sheets), true);
    assert.strictEqual(Array.isArray(result.rules), true);
    assert.strictEqual(Array.isArray(result.elements), true);
    assert.strictEqual(typeof result.perProperty, "object");
  });

  test("剪枝：仅序列化实际命中目标元素与祖先继承的规则及关联 stylesheet，未命中规则 0 序列化", () => {
    let unmatchedCssTextReads = 0;
    const unmatchedRules = Array.from({ length: 2000 }, (_, i) =>
      createMockCssRule(`.unused-${i}`, { color: "red" }, () => {
        unmatchedCssTextReads += 1;
      })
    );
    const matchedDirectRule = createMockCssRule(".btn.primary", {
      "background-color": "blue",
    });
    const matchedInheritedRule = createMockCssRule("#card-wrap", {
      color: "rgb(30, 30, 30)",
      padding: "12px",
    });

    const parentEl: any = {
      tagName: "DIV",
      id: "card-wrap",
      className: "   card   outer  ",
      classList: ["card", "outer"],
      parentElement: null,
      matches: (sel: string) => sel === "#card-wrap",
    };
    const targetEl: any = {
      tagName: "BUTTON",
      id: "",
      className: "  btn   primary  ",
      classList: ["btn", "primary"],
      parentElement: parentEl,
      matches: (sel: string) => sel === ".btn.primary",
    };

    const origDoc = (globalThis as any).document;
    (globalThis as any).document = {
      body: {},
      documentElement: {},
      styleSheets: [
        {
          href: "https://example.com/unused.css",
          ownerNode: { tagName: "LINK" },
          cssRules: unmatchedRules,
        },
        {
          href: "https://example.com/app.css",
          ownerNode: { tagName: "LINK" },
          cssRules: [matchedDirectRule, matchedInheritedRule],
        },
        {
          href: "https://example.com/empty.css",
          ownerNode: { tagName: "LINK" },
          cssRules: [
            createMockCssRule(".never-matched", { display: "flex" }, () => {
              unmatchedCssTextReads += 1;
            }),
          ],
        },
      ],
    };

    try {
      const result = collectCascadeIndex({ elements: [targetEl] });
      assert.equal(
        unmatchedCssTextReads,
        0,
        "未命中规则绝不应触发 cssText 序列化"
      );
      assert.equal(
        result.rules.length,
        2,
        "仅保留命中的 2 条规则（直属 + 继承）"
      );
      assert.equal(
        result.sheets.length,
        1,
        "仅保留被命中规则引用的 1 个 stylesheet"
      );
      assert.equal(result.sheets[0].href, "https://example.com/app.css");
      assert.equal(result.meta.ruleCount, 2);
      assert.equal(result.meta.sheetCount, 1);
      assert.equal(
        result.elements[0].selector,
        ".btn.primary",
        "多空格 className 必须清洗为合法选择器"
      );
      assert.equal(result.elements[0].matchedRuleIds.length, 1);
      assert.equal(result.elements[0].inheritedRules?.length, 1);
      assert.deepEqual(result.elements[0].inheritedRules?.[0].inheritedProps, {
        color: "rgb(30, 30, 30)",
      });
    } finally {
      (globalThis as any).document = origDoc;
    }
  });

  test("递归支持 @media / @layer / @supports 嵌套规则并正确过滤未激活条件与空白 className", () => {
    const activeMediaRule = {
      type: 4,
      conditionText: "(min-width: 768px)",
      media: { mediaText: "(min-width: 768px)" },
      cssRules: [
        {
          // @layer 嵌套在 @media 中
          cssRules: [createMockCssRule("span", { "font-size": "16px" })],
        },
      ],
    };
    const inactiveMediaRule = {
      type: 4,
      conditionText: "print",
      media: { mediaText: "print" },
      cssRules: [createMockCssRule("span", { color: "black" })],
    };
    const activeSupportsRule = {
      type: 12,
      conditionText: "(display: grid)",
      cssRules: [createMockCssRule("span", { display: "grid" })],
    };
    const inactiveSupportsRule = {
      type: 12,
      conditionText: "(display: non-existent)",
      cssRules: [createMockCssRule("span", { opacity: "0.5" })],
    };

    const blankClassEl: any = {
      tagName: "SPAN",
      id: "",
      className: "    ",
      classList: [],
      parentElement: null,
      matches: (sel: string) => sel === "span",
    };

    const origDoc = (globalThis as any).document;
    const origWin = (globalThis as any).window;
    const origCSS = (globalThis as any).CSS;

    (globalThis as any).window = {
      ...(origWin || {}),
      matchMedia: (q: string) => ({ matches: q !== "print" }),
    };
    (globalThis as any).CSS = {
      ...(origCSS || {}),
      supports: (cond: string) => cond === "(display: grid)",
    };
    (globalThis as any).document = {
      body: {},
      documentElement: {},
      styleSheets: [
        {
          href: "https://example.com/nested.css",
          ownerNode: { tagName: "STYLE" },
          cssRules: [
            activeMediaRule,
            inactiveMediaRule,
            activeSupportsRule,
            inactiveSupportsRule,
          ],
        },
      ],
    };

    try {
      const result = collectCascadeIndex({ elements: [blankClassEl] });
      assert.equal(
        result.elements[0].selector,
        "span",
        "纯空白 className 回退为 tagName，避免产出非法 '.'"
      );
      assert.equal(
        result.rules.length,
        2,
        "应命中激活的 @media/@layer 与 @supports 规则"
      );
      assert.equal(result.perProperty["font-size"]?.[0]?.value, "16px");
      assert.equal(result.perProperty["display"]?.[0]?.value, "grid");
      assert.equal(
        result.perProperty["color"],
        undefined,
        "未激活 @media print 应被跳过"
      );
      assert.equal(
        result.perProperty["opacity"],
        undefined,
        "未激活 @supports 应被跳过"
      );
    } finally {
      (globalThis as any).document = origDoc;
      (globalThis as any).window = origWin;
      (globalThis as any).CSS = origCSS;
    }
  });
});
