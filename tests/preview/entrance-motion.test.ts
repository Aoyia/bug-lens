import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error scripts/build.mjs 是未生成类型声明的构建脚本
import { compileReportStaticCss } from "../../scripts/build.mjs";
import {
  createWorkspaceEntrance,
  DEFAULT_ENTRANCE_DURATION_MS,
  DEFAULT_SLOW_LOAD_DELAY_MS,
  type WorkspaceEntranceOptions,
} from "../../src/preview/entrance-motion.ts";

interface MockElement {
  hidden: boolean;
  attributes: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

interface TimerRecord {
  callback: () => void;
  delay: number;
}

function createElement(
  attributes: Record<string, string> = {},
  hidden = false
): MockElement {
  return {
    hidden,
    attributes: { ...attributes },
    getAttribute(name) {
      return this.attributes[name] ?? null;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    removeAttribute(name) {
      delete this.attributes[name];
    },
  };
}

function createWorkspaceFixture() {
  const tabBox = createElement({ "data-loading": "pending" });
  const tabBody = createElement({ class: "zen-tab-body" });
  const loadBeam = createElement(
    { id: "workspace-load-beam", class: "zen-load-beam" },
    true
  );
  const metrics = createElement({ id: "metrics", class: "metrics" });
  const nodes: Record<string, MockElement | null> = {
    ".zen-tab-box": tabBox,
    ".zen-tab-body": tabBody,
    "#workspace-load-beam": loadBeam,
    "#metrics": metrics,
  };
  const root = {
    querySelector(selector: string) {
      return nodes[selector] ?? null;
    },
  } as unknown as Document;

  return { root, tabBox, tabBody, loadBeam, metrics };
}

function createFakeTimers() {
  let nextId = 1;
  const records = new Map<number, TimerRecord>();
  const active = new Set<number>();
  const cancelled: number[] = [];

  const invoke = (id: number) => {
    const record = records.get(id);
    assert.ok(record, `expected timer ${id} to exist`);
    active.delete(id);
    record.callback();
  };

  return {
    cancelled,
    setTimeout(callback: () => void, delay: number) {
      const id = nextId++;
      records.set(id, { callback, delay });
      active.add(id);
      return id;
    },
    clearTimeout(id: number) {
      if (!active.delete(id)) return;
      cancelled.push(id);
    },
    activeIds() {
      return [...active];
    },
    activeDelays() {
      return [...active].map((id) => records.get(id)!.delay);
    },
    runDelay(delay: number) {
      const entry = [...active]
        .map((id) => [id, records.get(id)!] as const)
        .find(([, record]) => record.delay === delay);
      assert.ok(entry, `expected an active ${delay}ms timer`);
      invoke(entry[0]);
    },
    invoke,
  };
}

function optionsFor(
  timers: ReturnType<typeof createFakeTimers>,
  overrides: Partial<WorkspaceEntranceOptions> = {}
): WorkspaceEntranceOptions {
  return {
    prefersReducedMotion: () => false,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    ...overrides,
  };
}

test("快速加载取消慢加载计时器并完整播放一次入场", () => {
  const fixture = createWorkspaceFixture();
  const timers = createFakeTimers();
  const controller = createWorkspaceEntrance(fixture.root, optionsFor(timers));

  assert.equal(DEFAULT_SLOW_LOAD_DELAY_MS, 220);
  assert.equal(DEFAULT_ENTRANCE_DURATION_MS, 1200);
  assert.deepEqual(timers.activeDelays(), [220]);

  controller.enter();

  assert.equal(fixture.tabBox.getAttribute("data-loading"), null);
  assert.equal(fixture.loadBeam.hidden, true);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), "entering");
  assert.equal(fixture.metrics.getAttribute("data-entrance"), "entering");
  assert.deepEqual(timers.activeDelays(), [1200]);

  timers.runDelay(1200);

  assert.equal(fixture.tabBody.getAttribute("data-entrance"), null);
  assert.equal(fixture.metrics.getAttribute("data-entrance"), null);
  assert.deepEqual(timers.activeDelays(), []);
});

test("超过 220ms 时仅显示顶部光束，就绪后清除它并播放入场", () => {
  const fixture = createWorkspaceFixture();
  const timers = createFakeTimers();
  const controller = createWorkspaceEntrance(fixture.root, optionsFor(timers));

  timers.runDelay(220);

  assert.equal(fixture.tabBox.getAttribute("data-loading"), "slow");
  assert.equal(fixture.loadBeam.hidden, false);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), null);

  controller.enter();

  assert.equal(fixture.tabBox.getAttribute("data-loading"), null);
  assert.equal(fixture.loadBeam.hidden, true);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), "entering");
  assert.equal(fixture.metrics.getAttribute("data-entrance"), "entering");
  assert.deepEqual(timers.activeDelays(), [1200]);

  timers.runDelay(1200);

  assert.equal(fixture.tabBody.getAttribute("data-entrance"), null);
  assert.equal(fixture.metrics.getAttribute("data-entrance"), null);
});

test("减弱动态效果时直接显示内容且不安排入场清理计时器", () => {
  const fixture = createWorkspaceFixture();
  const timers = createFakeTimers();
  const controller = createWorkspaceEntrance(
    fixture.root,
    optionsFor(timers, { prefersReducedMotion: () => true })
  );

  controller.enter();

  assert.equal(fixture.tabBox.getAttribute("data-loading"), null);
  assert.equal(fixture.loadBeam.hidden, true);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), null);
  assert.equal(fixture.metrics.getAttribute("data-entrance"), null);
  assert.deepEqual(timers.activeDelays(), []);
});

test("animate 为 false 时立即清除加载态", () => {
  const fixture = createWorkspaceFixture();
  const timers = createFakeTimers();
  const controller = createWorkspaceEntrance(fixture.root, optionsFor(timers));

  controller.enter({ animate: false });

  assert.equal(fixture.tabBox.getAttribute("data-loading"), null);
  assert.equal(fixture.loadBeam.hidden, true);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), null);
  assert.equal(fixture.metrics.getAttribute("data-entrance"), null);
  assert.deepEqual(timers.activeDelays(), []);
});

test("fail 取消慢加载并清除所有加载与入场状态", () => {
  const fixture = createWorkspaceFixture();
  const timers = createFakeTimers();
  const controller = createWorkspaceEntrance(fixture.root, optionsFor(timers));

  controller.fail();
  controller.fail();
  controller.enter();

  assert.equal(fixture.tabBox.getAttribute("data-loading"), null);
  assert.equal(fixture.loadBeam.hidden, true);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), null);
  assert.equal(fixture.metrics.getAttribute("data-entrance"), null);
  assert.deepEqual(timers.activeDelays(), []);
});

test("enter 幂等，重复操作不会重启或替换入场计时器", () => {
  const fixture = createWorkspaceFixture();
  const timers = createFakeTimers();
  const controller = createWorkspaceEntrance(fixture.root, optionsFor(timers));

  controller.enter();
  const entranceId = timers.activeIds()[0];
  controller.enter({ animate: false });
  controller.fail();

  assert.deepEqual(timers.activeIds(), [entranceId]);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), "entering");
  assert.equal(fixture.metrics.getAttribute("data-entrance"), "entering");
});

test("dispose 取消慢加载和入场计时器，并阻止迟到的回调修改状态", () => {
  const fixture = createWorkspaceFixture();
  const timers = createFakeTimers();
  const initialController = createWorkspaceEntrance(
    fixture.root,
    optionsFor(timers)
  );
  const slowLoadId = timers.activeIds()[0];

  initialController.dispose();
  timers.invoke(slowLoadId);
  initialController.enter();
  initialController.fail();

  assert.equal(fixture.tabBox.getAttribute("data-loading"), "pending");
  assert.equal(fixture.loadBeam.hidden, true);

  const secondTimers = createFakeTimers();
  const controller = createWorkspaceEntrance(
    fixture.root,
    optionsFor(secondTimers)
  );
  controller.enter();
  const entranceId = secondTimers.activeIds().at(-1)!;

  controller.dispose();
  secondTimers.invoke(entranceId);

  assert.ok(secondTimers.cancelled.includes(entranceId));
  assert.deepEqual(secondTimers.activeIds(), []);
  assert.equal(fixture.tabBody.getAttribute("data-entrance"), "entering");
  assert.equal(fixture.metrics.getAttribute("data-entrance"), "entering");
});

test("缺少工作区节点时各生命周期操作均安全返回", () => {
  const timers = createFakeTimers();
  const root = {
    querySelector() {
      return null;
    },
  } as unknown as Document;
  const controller = createWorkspaceEntrance(root, optionsFor(timers));

  assert.doesNotThrow(() => timers.runDelay(220));
  assert.doesNotThrow(() => controller.enter());
  assert.doesNotThrow(() => timers.runDelay(1200));

  const failedController = createWorkspaceEntrance(
    root,
    optionsFor(createFakeTimers())
  );
  assert.doesNotThrow(() => failedController.fail());
  assert.doesNotThrow(() => failedController.dispose());
});

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("预览 HTML 只保留轻量光束和舞台辉光，六个面板保持原样", () => {
  const html = readFileSync(
    resolve(projectRoot, "src/entrypoints/preview/index.html"),
    "utf-8"
  );
  const beamMarkup = html.slice(
    html.indexOf('id="workspace-load-beam"'),
    html.indexOf('<div class="zen-stage-ambient"')
  );

  assert.match(html, /class="zen-tab-box" data-loading="pending"/);
  assert.match(html, /class="zen-tab-body"/);
  assert.match(beamMarkup, /\bhidden\b/);
  assert.doesNotMatch(beamMarkup, /zen-tab-pane/);
  assert.match(html, /class="zen-stage-ambient" aria-hidden="true"/);
  assert.doesNotMatch(
    html,
    /workspace-loading-skeleton|zen-skeleton-card|zen-loading-skeleton/
  );
  assert.equal(html.match(/class="zen-tab-pane"/g)?.length, 6);
});

test("入场 CSS 使用主题色和临界阻尼，并完整支持减弱动态效果", () => {
  const css = readFileSync(
    resolve(projectRoot, "src/entrypoints/preview/styles/entrance-motion.css"),
    "utf-8"
  );

  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /--bl-accent/);
  assert.match(css, /cubic-bezier\(0\.21, 1\.02, 0\.43, 1\.01\)/);
  assert.match(css, /zen-parallax-card-rise 680ms/);
  assert.match(css, /filter: blur\(96px\)/);
  assert.match(
    css,
    /:not\(\[data-entrance="entering"\]\) \.zen-stage-ambient \{\s+filter: none;/
  );
  assert.match(css, /html\[data-theme="sunset"\]/);
  assert.match(css, /html\[data-theme="neko"\]/);
  assert.match(css, /animation: none !important;/);
  assert.doesNotMatch(css, /background-position/);
});

test("离线报告静态 CSS 不包含工作区入场样式", async () => {
  const reportCss = await compileReportStaticCss({ minify: false });

  assert.doesNotMatch(reportCss, /zen-stage-ambient|zen-parallax-card-rise/);
});
