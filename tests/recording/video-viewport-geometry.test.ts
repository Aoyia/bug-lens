import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_MAX_OUTPUT_LONG_EDGE,
  MIN_OUTPUT_DIMENSION,
  alignEvenDimension,
  computeCenteredContainRect,
  computeDestinationContainRect,
  computeLockedMobileOutputSize,
  computeTopLeftInTabRect,
} from "../../src/recording/video-viewport-geometry.ts";

test("alignEvenDimension rounds down to even integers and clamps invalid inputs", () => {
  assert.equal(alignEvenDimension(750), 750);
  assert.equal(alignEvenDimension(751), 750);
  assert.equal(alignEvenDimension(375), 374);
  assert.equal(alignEvenDimension(10), MIN_OUTPUT_DIMENSION);
  assert.equal(alignEvenDimension(Number.NaN), MIN_OUTPUT_DIMENSION);
  assert.equal(alignEvenDimension(-100), MIN_OUTPUT_DIMENSION);
});

test("computeLockedMobileOutputSize caps DPR scale at 2 and clamps long edge to 1920", () => {
  assert.deepEqual(
    computeLockedMobileOutputSize({ width: 375, height: 667 }, 3),
    { width: 750, height: 1334 }
  );

  assert.deepEqual(
    computeLockedMobileOutputSize({ width: 375, height: 667 }, 1),
    { width: 374, height: 666 }
  );

  assert.deepEqual(
    computeLockedMobileOutputSize({ width: 414, height: 896 }, 3),
    { width: 828, height: 1792 }
  );

  const clamped = computeLockedMobileOutputSize(
    { width: 600, height: 1200 },
    3,
    DEFAULT_MAX_OUTPUT_LONG_EDGE
  );
  assert.equal(clamped.height, 1920);
  assert.equal(clamped.width, 960);
  assert.equal(clamped.width % 2, 0);
  assert.equal(clamped.height % 2, 0);

  const fallback = computeLockedMobileOutputSize(
    { width: 0, height: -5 },
    Number.NaN
  );
  assert.ok(fallback.width >= MIN_OUTPUT_DIMENSION);
  assert.ok(fallback.height >= MIN_OUTPUT_DIMENSION);
  assert.equal(fallback.width % 2, 0);
  assert.equal(fallback.height % 2, 0);
});

test("computeCenteredContainRect matches measured Chromium tabCapture layouts", () => {
  // 375x667 竖屏嵌入 3024x1964 合成帧：实测 x=960, y=0, width=1104, height=1964
  assert.deepEqual(computeCenteredContainRect(3024, 1964, 375, 667), {
    x: 960,
    y: 0,
    width: 1104,
    height: 1964,
  });

  // 667x375 横屏嵌入 3024x1964 合成帧：实测 x=0, y=132, width=3024, height=1700
  assert.deepEqual(computeCenteredContainRect(3024, 1964, 667, 375), {
    x: 0,
    y: 132,
    width: 3024,
    height: 1700,
  });

  // DevTools 400x691 嵌入 3024x1964：实测 x=942, y=0, width=1138, height=1964（允许 <= 2px 亚像素取整差异）
  const devtoolsRect = computeCenteredContainRect(3024, 1964, 400, 691);
  assert.equal(devtoolsRect.y, 0);
  assert.equal(devtoolsRect.height, 1964);
  assert.ok(Math.abs(devtoolsRect.width - 1138) <= 2);
  assert.ok(Math.abs(devtoolsRect.x - 942) <= 2);

  // 同宽高比直接返回全帧
  assert.deepEqual(computeCenteredContainRect(1280, 720, 1280, 720), {
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
  });
});

test("computeDestinationContainRect preserves aspect ratio inside locked portrait canvas", () => {
  // 同比例竖屏满铺
  assert.deepEqual(computeDestinationContainRect(1104, 1964, 750, 1334), {
    x: 0,
    y: 0,
    width: 750,
    height: 1334,
  });

  // 横屏 16:9 内容居中放入 750x1334 竖屏画布：宽 750、上下留黑边
  const landscapeInPortrait = computeDestinationContainRect(
    3024,
    1700,
    750,
    1334
  );
  assert.equal(landscapeInPortrait.x, 0);
  assert.equal(landscapeInPortrait.width, 750);
  assert.equal(landscapeInPortrait.height, 422);
  assert.equal(landscapeInPortrait.y, 456);

  // 超窄内容居中放入宽画布：左右留黑边
  const portraitInWide = computeDestinationContainRect(750, 1334, 1280, 720);
  assert.equal(portraitInWide.y, 0);
  assert.equal(portraitInWide.height, 720);
  assert.ok(portraitInWide.x > 0);
  assert.ok(portraitInWide.width < 1280);
});

test("computeTopLeftInTabRect extracts top-left emulated viewport inside outer tab surface", () => {
  // 3024x1964 中嵌入 1280x778 Tab 内容区 (x=0, y=63, w=3024, h=1838)，其中左上角 375x667 视口：
  assert.deepEqual(computeTopLeftInTabRect(3024, 1964, 375, 667, 1280, 778), {
    x: 0,
    y: 63,
    width: 886,
    height: 1576,
  });

  // 当视口与 Tab 尺寸一致时，回退至居中 contain 矩形
  assert.deepEqual(
    computeTopLeftInTabRect(3024, 1964, 1280, 778, 1280, 778),
    computeCenteredContainRect(3024, 1964, 1280, 778)
  );

  // 非法 Tab 尺寸回退至居中 contain 矩形
  assert.deepEqual(
    computeTopLeftInTabRect(3024, 1964, 375, 667, 0, 0),
    computeCenteredContainRect(3024, 1964, 375, 667)
  );
});
