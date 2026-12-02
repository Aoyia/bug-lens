export interface ViewportSize {
  width: number;
  height: number;
}

export interface Rect2D {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoViewportCropConfig {
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  lockedWidth: number;
  lockedHeight: number;
  tabWidth?: number;
  tabHeight?: number;
}

export const DEFAULT_MAX_OUTPUT_LONG_EDGE = 1920;
export const MIN_OUTPUT_DIMENSION = 64;
export const MAX_OUTPUT_DPR_SCALE = 2;

function toPositiveFinite(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * 向下对齐为偶数尺寸并保证不低于最小分辨率下限，满足 VP9/H.264 编码器色度子采样要求。
 */
export function alignEvenDimension(
  value: number,
  min = MIN_OUTPUT_DIMENSION
): number {
  const safeMin = Math.max(2, Math.floor(toPositiveFinite(min, 2) / 2) * 2);
  if (!Number.isFinite(value) || value <= safeMin) {
    return safeMin;
  }
  return Math.max(safeMin, Math.floor(value / 2) * 2);
}

/**
 * 根据移动端视口与 DPR 计算锁定输出画布尺寸（dpr 封顶 2x、长边封顶 1920、偶数对齐）。
 */
export function computeLockedMobileOutputSize(
  viewport: ViewportSize,
  dpr = 1,
  maxLongEdge = DEFAULT_MAX_OUTPUT_LONG_EDGE
): ViewportSize {
  const safeW = Math.max(1, toPositiveFinite(viewport?.width, 375));
  const safeH = Math.max(1, toPositiveFinite(viewport?.height, 667));
  const safeDpr = toPositiveFinite(dpr, 1);
  const effectiveScale = Math.min(MAX_OUTPUT_DPR_SCALE, Math.max(1, safeDpr));
  const safeMaxEdge = Math.max(
    MIN_OUTPUT_DIMENSION,
    toPositiveFinite(maxLongEdge, DEFAULT_MAX_OUTPUT_LONG_EDGE)
  );

  let scaledW = safeW * effectiveScale;
  let scaledH = safeH * effectiveScale;
  const longEdge = Math.max(scaledW, scaledH);
  if (longEdge > safeMaxEdge) {
    const ratio = safeMaxEdge / longEdge;
    scaledW *= ratio;
    scaledH *= ratio;
  }

  return {
    width: alignEvenDimension(scaledW),
    height: alignEvenDimension(scaledH),
  };
}

/**
 * 按居中 contain 规律推算 tabCapture 合成帧内的实际页面视口区域。
 */
export function computeCenteredContainRect(
  frameWidth: number,
  frameHeight: number,
  viewportWidth: number,
  viewportHeight: number
): Rect2D {
  const safeFrameW = Math.max(2, Math.round(toPositiveFinite(frameWidth, 2)));
  const safeFrameH = Math.max(2, Math.round(toPositiveFinite(frameHeight, 2)));
  const safeVpW = toPositiveFinite(viewportWidth, 0);
  const safeVpH = toPositiveFinite(viewportHeight, 0);

  if (safeVpW <= 0 || safeVpH <= 0) {
    return { x: 0, y: 0, width: safeFrameW, height: safeFrameH };
  }

  const frameAspect = safeFrameW / safeFrameH;
  const viewportAspect = safeVpW / safeVpH;
  if (Math.abs(frameAspect - viewportAspect) < 0.005) {
    return { x: 0, y: 0, width: safeFrameW, height: safeFrameH };
  }

  let x = 0;
  let y = 0;
  let width = safeFrameW;
  let height = safeFrameH;

  if (frameAspect > viewportAspect) {
    height = safeFrameH;
    width = Math.min(
      safeFrameW,
      Math.max(2, Math.round(safeFrameH * viewportAspect))
    );
    x = Math.max(0, Math.round((safeFrameW - width) / 2));
  } else {
    width = safeFrameW;
    height = Math.min(
      safeFrameH,
      Math.max(2, Math.round(safeFrameW / viewportAspect))
    );
    y = Math.max(0, Math.round((safeFrameH - height) / 2));
  }

  if (x + width > safeFrameW) {
    width = Math.max(1, safeFrameW - x);
  }
  if (y + height > safeFrameH) {
    height = Math.max(1, safeFrameH - y);
  }

  return { x, y, width, height };
}

/**
 * 当移动端仿真视口位于外层桌面 Tab 内容区左上角（非居中）时，
 * 先定位外层 Tab 在视频帧中的居中表面，再按视口/Tab 比例提取左上角有效视口矩形。
 */
export function computeTopLeftInTabRect(
  frameWidth: number,
  frameHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  tabWidth: number,
  tabHeight: number
): Rect2D {
  const safeVpW = toPositiveFinite(viewportWidth, 0);
  const safeVpH = toPositiveFinite(viewportHeight, 0);
  const safeTabW = toPositiveFinite(tabWidth, 0);
  const safeTabH = toPositiveFinite(tabHeight, 0);

  if (
    safeVpW <= 0 ||
    safeVpH <= 0 ||
    safeTabW <= 0 ||
    safeTabH <= 0 ||
    (safeVpW >= safeTabW - 2 && safeVpH >= safeTabH - 2)
  ) {
    return computeCenteredContainRect(
      frameWidth,
      frameHeight,
      viewportWidth,
      viewportHeight
    );
  }

  const tabRect = computeCenteredContainRect(
    frameWidth,
    frameHeight,
    safeTabW,
    safeTabH
  );
  const width = Math.min(
    tabRect.width,
    Math.max(2, Math.round(tabRect.width * (safeVpW / safeTabW)))
  );
  const height = Math.min(
    tabRect.height,
    Math.max(2, Math.round(tabRect.height * (safeVpH / safeTabH)))
  );

  return {
    x: tabRect.x,
    y: tabRect.y,
    width,
    height,
  };
}

/**
 * 计算源矩形等比居中适配锁定输出画布的目标绘制区（contain 模式，无拉伸不裁切）。
 */
export function computeDestinationContainRect(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number
): Rect2D {
  const safeDstW = Math.max(2, Math.round(toPositiveFinite(dstWidth, 2)));
  const safeDstH = Math.max(2, Math.round(toPositiveFinite(dstHeight, 2)));
  const safeSrcW = toPositiveFinite(srcWidth, 0);
  const safeSrcH = toPositiveFinite(srcHeight, 0);

  if (safeSrcW <= 0 || safeSrcH <= 0) {
    return { x: 0, y: 0, width: safeDstW, height: safeDstH };
  }

  const srcAspect = safeSrcW / safeSrcH;
  const dstAspect = safeDstW / safeDstH;

  let x = 0;
  let y = 0;
  let width = safeDstW;
  let height = safeDstH;

  if (srcAspect > dstAspect) {
    width = safeDstW;
    height = Math.min(safeDstH, Math.max(2, Math.round(safeDstW / srcAspect)));
    y = Math.max(0, Math.round((safeDstH - height) / 2));
  } else if (srcAspect < dstAspect) {
    height = safeDstH;
    width = Math.min(safeDstW, Math.max(2, Math.round(safeDstH * srcAspect)));
    x = Math.max(0, Math.round((safeDstW - width) / 2));
  }

  if (x + width > safeDstW) {
    width = Math.max(1, safeDstW - x);
  }
  if (y + height > safeDstH) {
    height = Math.max(1, safeDstH - y);
  }

  return { x, y, width, height };
}
