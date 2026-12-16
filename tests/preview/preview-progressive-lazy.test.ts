import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { h } from "preact";
import render from "preact-render-to-string";
import { ConsoleTab } from "../../src/preview/ConsoleTab.tsx";
import { NetworkTab } from "../../src/preview/NetworkTab.tsx";
import { StreamTab } from "../../src/preview/StreamTab.tsx";
import { InteractionsTab } from "../../src/preview/InteractionsTab.tsx";
import { PROGRESSIVE_PAGE_SIZE } from "../../src/preview/ProgressiveList.tsx";
import type {
  ConsoleEntry,
  InteractionRecord,
  NetworkEntry,
} from "../../src/shared/protocol.ts";

function makeConsoleEntries(count: number): ConsoleEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `c-${i}`,
    sessionId: "s-perf",
    createdAt: 1000 + i * 10,
    level: i % 5 === 0 ? "error" : "log",
    text: `Console message #${i}`,
    source: "app.js",
  }));
}

function makeNetworkEntries(count: number): NetworkEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `n-${i}`,
    sessionId: "s-perf",
    createdAt: 1000 + i * 10,
    method: "GET",
    url: `https://api.example.com/items/${i}`,
    status: i % 10 === 0 ? 500 : 200,
  }));
}

function makeInteractions(count: number): InteractionRecord[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `int-${i}`,
    sessionId: "s-perf",
    kind: "click",
    status: "confirmed",
    createdAt: 1000 + i * 1000,
    page: {
      url: `https://example.com/step-${i}`,
      title: `Page ${i}`,
      frameId: 0,
    },
    input: { pointerType: "mouse", button: 0, isTrusted: true },
    coordinates: {
      clientX: 10 + i,
      clientY: 20 + i,
      pageX: 10 + i,
      pageY: 20 + i,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1280, height: 800 },
    },
    element: {
      tagName: "BUTTON",
      text: `Action ${i}`,
      classNames: [],
      attributes: {},
      boundingBox: { x: 10, y: 20, width: 100, height: 32 },
      locators: [],
    },
    screenshot: { status: "disabled" },
  }));
}

test("EvidenceReportView 已移除 scheduleIdleFlush 隐藏 Tab 预挂载，仅在切换时按需渲染", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/preview/evidence-report-view.ts"),
    "utf8"
  );
  assert.ok(
    !source.includes("scheduleIdleFlush"),
    "evidence-report-view.ts 不应再存在 scheduleIdleFlush 后台全量挂载隐藏 Tab"
  );
  assert.ok(
    !source.includes("requestIdleCallback"),
    "evidence-report-view.ts 不应通过 requestIdleCallback 强制预渲染隐藏 Tab"
  );
  assert.ok(
    source.includes("this.flushActiveTabIfDirty("),
    "evidence-report-view.ts 应仅在首屏与 Tab 切换回调中调用 flushActiveTabIfDirty 按需渲染"
  );
});

test("useFilteredList 大列表（>=500）支持 150ms 输入防抖，小列表零延迟同步过滤", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/shared/ui/useFilteredList.ts"),
    "utf8"
  );
  assert.match(
    source,
    /list\.length\s*>=\s*500\s*\?\s*150\s*:\s*0/,
    "大列表应启用 150ms 防抖、小列表零延迟"
  );
  assert.ok(
    source.includes("effectiveQuery"),
    "useFilteredList 应基于 effectiveQuery 计算过滤结果"
  );
});

test("ConsoleTab 首屏最多挂载 200 条并展示渐进展开控件，低于阈值不渲染控件", () => {
  const large = makeConsoleEntries(250);
  const htmlLarge = render(
    h(ConsoleTab, {
      snapshot: { session: undefined, all: large, included: large },
      editable: false,
    })
  );
  assert.equal(
    (htmlLarge.match(/class="console-row /g) || []).length,
    PROGRESSIVE_PAGE_SIZE,
    "250 条日志首屏应仅渲染 200 条"
  );
  assert.match(htmlLarge, /data-testid="progressive-list-footer"/);
  assert.match(htmlLarge, /data-testid="progressive-show-more"/);
  assert.match(htmlLarge, /data-testid="progressive-expand-all"/);
  assert.match(htmlLarge, /content-visibility:\s*auto/);

  const small = makeConsoleEntries(12);
  const htmlSmall = render(
    h(ConsoleTab, {
      snapshot: { session: undefined, all: small, included: small },
      editable: false,
    })
  );
  assert.equal((htmlSmall.match(/class="console-row /g) || []).length, 12);
  assert.doesNotMatch(htmlSmall, /data-testid="progressive-list-footer"/);
});

test("NetworkTab 首屏最多挂载 200 条并展示渐进展开控件", () => {
  const large = makeNetworkEntries(240);
  const htmlLarge = render(
    h(NetworkTab, {
      snapshot: { session: undefined, all: large, included: large },
      editable: false,
    })
  );
  assert.equal(
    (htmlLarge.match(/class="network-row /g) || []).length,
    PROGRESSIVE_PAGE_SIZE
  );
  assert.match(htmlLarge, /data-testid="progressive-list-footer"/);
  assert.match(htmlLarge, /content-visibility:\s*auto/);
});

test("StreamTab 首屏最多挂载 200 条并展示渐进展开控件", () => {
  const largeConsole = makeConsoleEntries(230);
  const htmlLarge = render(
    h(StreamTab, {
      snapshot: {
        session: undefined,
        interactions: [],
        consoleEntries: largeConsole,
        networkEntries: [],
      },
    })
  );
  assert.equal(
    (htmlLarge.match(/class="stream-node"/g) || []).length,
    PROGRESSIVE_PAGE_SIZE
  );
  assert.match(htmlLarge, /data-testid="progressive-list-footer"/);
  assert.match(htmlLarge, /content-visibility:\s*auto/);
});

test("InteractionsTab 全量渲染步骤卡片且不启用 content-visibility 以避免裁切左侧步骤条与滚动条跳动", () => {
  const largeSteps = makeInteractions(225);
  const htmlLarge = render(
    h(InteractionsTab, {
      snapshot: {
        all: largeSteps,
        included: largeSteps,
        hasMedia: false,
      },
      editable: false,
      onOpenImage: () => {},
    })
  );
  assert.equal(
    (htmlLarge.match(/class="item grouped-card /g) || []).length,
    225,
    "操作时间轴应全量挂载步骤卡片，避免分段隐藏尾部步骤并保证视频高亮联动"
  );
  assert.match(htmlLarge, /data-step="225"/);
  assert.doesNotMatch(htmlLarge, /data-testid="progressive-list-footer"/);
  assert.doesNotMatch(
    htmlLarge,
    /content-visibility:\s*auto/,
    "步骤卡片不得设置 content-visibility: auto，否则 contain: paint 会裁切负偏移的 ::before/::after 步骤条"
  );
});

test("preview/index.html 与 report/index.html 已清除被 Preact 覆盖的死 HTML 并保留核心占位符", () => {
  const previewHtml = readFileSync(
    resolve(process.cwd(), "src/entrypoints/preview/index.html"),
    "utf8"
  );
  const reportHtml = readFileSync(
    resolve(process.cwd(), "src/entrypoints/report/index.html"),
    "utf8"
  );
  for (const [name, html] of [
    ["preview/index.html", previewHtml],
    ["report/index.html", reportHtml],
  ]) {
    assert.ok(
      !html.includes('id="console-level-filter"'),
      `${name} 不应残留被 Preact 覆盖丢弃的 #console-level-filter`
    );
    assert.ok(
      !html.includes('id="network-search-input"'),
      `${name} 不应残留被 Preact 覆盖丢弃的 #network-search-input`
    );
    assert.ok(
      html.includes('id="tab-pane-console"'),
      `${name} 必须保留 #tab-pane-console`
    );
    assert.ok(
      html.includes('id="tab-pane-network"'),
      `${name} 必须保留 #tab-pane-network`
    );
    assert.ok(
      html.includes('id="tab-pane-framework"'),
      `${name} 必须保留 #tab-pane-framework`
    );
    assert.ok(
      html.includes('id="issue-scenes"'),
      `${name} 必须保留 #issue-scenes`
    );
    assert.ok(
      html.includes('id="interactions"'),
      `${name} 必须保留 #interactions`
    );
  }
  assert.ok(
    reportHtml.includes(
      '<script id="__BUG_LENS_DATA__" type="application/json"></script>'
    ),
    "report/index.html 必须保留 __BUG_LENS_DATA__ 占位符"
  );
});
