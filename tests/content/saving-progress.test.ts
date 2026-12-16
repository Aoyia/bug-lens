import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SavingProgressController,
  type SavingProgressHooks,
} from "../../src/entrypoints/content/collector/widget/saving-progress.ts";
import type { ExportProgressPhase } from "../../src/shared/protocol.ts";

type RenderRecord = {
  percent: number;
  phase: ExportProgressPhase;
};

type TimerRecord = {
  callback: () => void;
  ms: number;
  canceled: boolean;
};

function createHarness(
  options: Pick<SavingProgressHooks, "prefersReducedMotion"> = {}
) {
  let nowMs = 0;
  let nextFrameId = 1;
  let nextTimerId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, TimerRecord>();
  const renders: RenderRecord[] = [];

  const controller = new SavingProgressController({
    prefersReducedMotion: options.prefersReducedMotion,
    now: () => nowMs,
    requestFrame(callback) {
      const id = nextFrameId++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame(id) {
      frames.delete(id);
    },
    setTimer(callback, ms) {
      const id = nextTimerId++;
      timers.set(id, { callback, ms, canceled: false });
      return id;
    },
    clearTimer(id) {
      const timer = timers.get(id);
      if (timer) timer.canceled = true;
      timers.delete(id);
    },
    onRender(percent, phase) {
      renders.push({ percent, phase });
    },
  });

  const runFrame = (deltaMs = 16): void => {
    nowMs += deltaMs;
    const pending = [...frames.entries()];
    frames.clear();
    for (const [, callback] of pending) callback(nowMs);
  };

  const runFrames = (count: number, deltaMs = 16): void => {
    for (let i = 0; i < count; i++) runFrame(deltaMs);
  };

  const fireTimer = (id: number): void => {
    const timer = timers.get(id);
    assert.ok(timer, `timer ${id} should still be pending`);
    timers.delete(id);
    timer.callback();
  };

  return {
    controller,
    frames,
    timers,
    renders,
    runFrame,
    runFrames,
    fireTimer,
  };
}

test("start renders immediately; reduced motion skips rAF and advances directly", () => {
  const animated = createHarness();
  animated.controller.start("finalizing", 12);

  assert.deepEqual(animated.renders, [{ percent: 12, phase: "finalizing" }]);
  assert.equal(animated.frames.size, 1);

  const reduced = createHarness({ prefersReducedMotion: () => true });
  reduced.controller.start("assembling", 30);

  assert.deepEqual(reduced.renders, [{ percent: 30, phase: "assembling" }]);
  assert.equal(reduced.frames.size, 0);

  reduced.controller.advance("assembling", 47);
  assert.equal(reduced.controller.getDisplayedPercent(), 47);
  assert.equal(reduced.controller.getPhase(), "assembling");
  assert.deepEqual(reduced.renders.at(-1), {
    percent: 47,
    phase: "assembling",
  });
  assert.equal(reduced.frames.size, 0);
});

test("advance enforces monotonic targets, phases and clamped percentages", () => {
  const harness = createHarness();
  const { controller } = harness;

  controller.start("assembling", 10);
  controller.advance("assembling", 20);
  assert.equal(controller.getDisplayedPercent(), 10);
  assert.equal(controller.getPhase(), "assembling");

  controller.advance("finalizing", 2);
  assert.equal(controller.getPhase(), "assembling");
  harness.runFrame(100);
  assert.ok(controller.getDisplayedPercent() > 2);
  assert.ok(controller.getDisplayedPercent() <= 54);

  controller.advance("packing", 250);
  assert.equal(controller.getPhase(), "packing");
  harness.runFrames(40, 100);
  assert.equal(controller.getDisplayedPercent(), 100);

  controller.advance("finalizing", -50);
  assert.equal(controller.getPhase(), "packing");
  assert.equal(controller.getDisplayedPercent(), 100);

  controller.advance("done", 100);
  controller.advance("assembling", 12);
  assert.equal(controller.getPhase(), "done");
  assert.equal(controller.getDisplayedPercent(), 100);
});

test("rAF damping catches the target and creep respects every phase ceiling", () => {
  const cases: Array<{
    phase: Exclude<ExportProgressPhase, "done">;
    ceiling: number;
    target: number;
  }> = [
    { phase: "finalizing", ceiling: 26, target: 12 },
    { phase: "assembling", ceiling: 54, target: 34 },
    { phase: "packing", ceiling: 86, target: 66 },
    { phase: "downloading", ceiling: 96, target: 76 },
  ];

  for (const { phase, ceiling, target } of cases) {
    const harness = createHarness();
    const { controller } = harness;
    controller.start(phase, Math.min(10, target));
    controller.advance(phase, target);

    harness.runFrames(220);

    const displayed = controller.getDisplayedPercent();
    assert.ok(displayed > target, `${phase} should creep beyond its target`);
    assert.ok(
      displayed <= ceiling,
      `${phase} displayed ${displayed} should stay within ${ceiling}`
    );

    const percentages = harness.renders.map((render) => render.percent);
    for (let i = 1; i < percentages.length; i++) {
      assert.ok(
        percentages[i] >= percentages[i - 1],
        `${phase} percentages must never regress: ${percentages.join(", ")}`
      );
    }
    assert.ok(
      harness.renders.every((render) => render.phase === phase),
      `${phase} should never render a regressed phase`
    );
  }
});

test("complete snaps to done, holds for holdMs and resolves", async () => {
  const harness = createHarness();
  const { controller } = harness;

  controller.start();
  controller.advance("assembling", 33);
  const completion = controller.complete(380);

  assert.equal(controller.getPhase(), "done");
  assert.equal(controller.getDisplayedPercent(), 100);
  assert.deepEqual(harness.renders.at(-1), { percent: 100, phase: "done" });
  assert.equal(harness.frames.size, 0);
  assert.equal(harness.timers.size, 1);

  const [timerId, timer] = [...harness.timers.entries()][0];
  assert.equal(timer.ms, 380);
  harness.fireTimer(timerId);
  await completion;
  assert.equal(harness.timers.size, 0);
});

test("stop mid-hold cancels the timer and resolves the pending completion", async () => {
  const harness = createHarness();
  const { controller } = harness;

  controller.start();
  const completion = controller.complete(500);
  const timerId = [...harness.timers.keys()][0];
  assert.notEqual(timerId, undefined);

  controller.stop();
  await completion;

  assert.equal(harness.timers.size, 0);
  assert.equal(controller.getPhase(), "done");
  assert.equal(controller.getDisplayedPercent(), 100);
});

test("complete(0) and hidden documents resolve immediately without a hold timer", async () => {
  const immediateHarness = createHarness();
  immediateHarness.controller.start();
  await immediateHarness.controller.complete(0);
  assert.equal(immediateHarness.timers.size, 0);

  const previousDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    "document"
  );
  Object.defineProperty(globalThis, "document", {
    value: { hidden: true },
    configurable: true,
  });

  try {
    const hiddenHarness = createHarness();
    hiddenHarness.controller.start();
    await hiddenHarness.controller.complete(380);
    assert.equal(hiddenHarness.timers.size, 0);
    assert.equal(hiddenHarness.controller.getDisplayedPercent(), 100);
    assert.equal(hiddenHarness.controller.getPhase(), "done");
  } finally {
    if (previousDocument) {
      Object.defineProperty(globalThis, "document", previousDocument);
    } else {
      delete (globalThis as { document?: Document }).document;
    }
  }
});

test("stop cancels rAF, ignores advance calls, and start reactivates the controller", () => {
  const harness = createHarness();
  const { controller } = harness;

  controller.start("assembling", 30);
  controller.advance("assembling", 40);
  assert.equal(harness.frames.size, 1);

  controller.stop();
  assert.equal(harness.frames.size, 0);

  controller.advance("packing", 80);
  assert.equal(controller.getDisplayedPercent(), 30);
  assert.equal(controller.getPhase(), "assembling");

  controller.start("finalizing", 18);
  assert.equal(controller.getDisplayedPercent(), 18);
  assert.equal(controller.getPhase(), "finalizing");
  assert.equal(harness.frames.size, 1);
});
