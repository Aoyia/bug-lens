import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  SavingLabelShimmer,
  SAVING_LABEL_BASE_ALPHA,
  computeSavingLabelAlphas,
  segmentSavingLabel,
} from "../../src/entrypoints/content/collector/widget/saving-label-shimmer.ts";

const assertBase = (alphas: readonly number[]) => {
  for (const alpha of alphas) {
    assert.equal(alpha, SAVING_LABEL_BASE_ALPHA);
  }
};

describe("SavingLabelShimmer", () => {
  test("segments CJK and combining graphemes by display width", () => {
    const segments = segmentSavingLabel("界e\u0301界");
    assert.deepEqual(
      segments.map((segment) => segment.text),
      ["界", "e\u0301", "界"]
    );
    assert.deepEqual(
      segments.map((segment) => segment.width),
      [2, 1, 2]
    );
  });

  test("matches the Codex 600ms / 1s / 4s cadence", () => {
    const atRest = computeSavingLabelAlphas("Working", 0);
    assertBase(atRest);

    const left = computeSavingLabelAlphas("Working", 850);
    assert.ok(left[0] > 0.8);
    assert.equal(left.at(-1), SAVING_LABEL_BASE_ALPHA);

    const middle = computeSavingLabelAlphas("Working", 1100);
    assert.equal(
      middle.indexOf(Math.max(...middle)),
      Math.floor(middle.length / 2)
    );
    assert.ok(middle[Math.floor(middle.length / 2)] > 0.9);

    const right = computeSavingLabelAlphas("Working", 1350);
    assert.ok((right.at(-1) ?? 0) > 0.8);
    assert.equal(right[0], SAVING_LABEL_BASE_ALPHA);

    assertBase(computeSavingLabelAlphas("Working", 3600));

    const nextSweep = computeSavingLabelAlphas("Working", 5100);
    assert.equal(
      nextSweep.indexOf(Math.max(...nextSweep)),
      Math.floor(nextSweep.length / 2)
    );
  });

  test("controller paints the sweep and clears colors when stopped", () => {
    let now = 0;
    let queuedFrame: FrameRequestCallback | undefined;
    const paints: (readonly number[] | null)[] = [];
    const shimmer = new SavingLabelShimmer({
      onPaint: (alphas) => paints.push(alphas),
      now: () => now,
      requestFrame: (callback) => {
        queuedFrame = callback;
        return 1;
      },
      cancelFrame: () => {
        queuedFrame = undefined;
      },
    });

    shimmer.setText("Working");
    shimmer.start();
    assertBase(paints.at(-1) ?? []);

    now = 850;
    queuedFrame?.(now);
    assert.ok((paints.at(-1)?.[0] ?? 0) > 0.8);

    shimmer.stop();
    assert.equal(paints.at(-1), null);
  });
});
