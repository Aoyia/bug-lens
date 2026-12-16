import type {
  CircleGestureBounds,
  CircleGestureEllipse,
} from "../shared/protocol.ts";

export type PointerSample = {
  x: number;
  y: number;
  t: number;
  pointerType?: string;
  buttons?: number;
};

export type CircleGestureDetectorOptions = {
  windowMs?: number;
  minDurationMs?: number;
  maxDurationMs?: number;
  maxGapMs?: number;
  minSampleDistancePx?: number;
  minAngleRad?: number;
  minDirectionConsistency?: number;
  minDiameterPx?: number;
  maxDiameterPx?: number;
  maxAspectRatio?: number;
  maxRadialCv?: number;
  minPoints?: number;
  cooldownMs?: number;
  maxTrailPoints?: number;
  boundsTrimQuantile?: number;
};

export type CircleGestureDetection = {
  bounds: CircleGestureBounds;
  ellipse: CircleGestureEllipse;
  turns: number;
  direction: "cw" | "ccw";
  durationMs: number;
  startedAtMs: number;
  detectedAtMs: number;
  trail: Array<{ x: number; y: number }>;
};

type NormalizedOptions = {
  windowMs: number;
  minDurationMs: number;
  maxDurationMs: number;
  maxGapMs: number;
  minSampleDistancePx: number;
  minAngleRad: number;
  minDirectionConsistency: number;
  minDiameterPx: number;
  maxDiameterPx: number;
  maxAspectRatio: number;
  maxRadialCv: number;
  minPoints: number;
  cooldownMs: number;
  maxTrailPoints: number;
  boundsTrimQuantile: number;
};

type CooldownAnchor = CircleGestureEllipse & {
  t: number;
};

const TAU = Math.PI * 2;
const CAPACITY = 512;
const MASK = CAPACITY - 1;
const TWO_PI = TAU;
const LOW_SPEED_CUTOFF_HZ = 4.5;
const SPEED_CUTOFF_GAIN = 0.015;
const DERIVATIVE_CUTOFF_HZ = 2;
const HUBER_CORE = 0.35;

const DEFAULT_OPTIONS: NormalizedOptions = {
  windowMs: 2_600,
  minDurationMs: 220,
  maxDurationMs: 2_500,
  maxGapMs: 350,
  minSampleDistancePx: 7,
  minAngleRad: Math.PI * 3,
  minDirectionConsistency: 0.8,
  minDiameterPx: 32,
  maxDiameterPx: 680,
  maxAspectRatio: 7.5,
  maxRadialCv: 0.55,
  minPoints: 12,
  cooldownMs: 3_000,
  maxTrailPoints: 64,
  boundsTrimQuantile: 0.05,
};

function positiveFinite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function nonNegativeFinite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeSignedAngle(angle: number): number {
  while (angle > Math.PI) angle -= TWO_PI;
  while (angle <= -Math.PI) angle += TWO_PI;
  return angle;
}

function quadrantFor(theta: number): number {
  const normalized = (theta + Math.PI) % TWO_PI;
  return Math.min(3, Math.floor(normalized / (Math.PI / 2)));
}

function normalizeOptions(
  options: CircleGestureDetectorOptions
): NormalizedOptions {
  const minDurationMs = positiveFinite(
    options.minDurationMs,
    DEFAULT_OPTIONS.minDurationMs
  );
  const minDiameterPx = positiveFinite(
    options.minDiameterPx,
    DEFAULT_OPTIONS.minDiameterPx
  );
  const directionConsistency = nonNegativeFinite(
    options.minDirectionConsistency,
    DEFAULT_OPTIONS.minDirectionConsistency
  );
  const boundsTrimQuantile =
    typeof options.boundsTrimQuantile === "number" &&
    Number.isFinite(options.boundsTrimQuantile)
      ? clamp(options.boundsTrimQuantile, 0, 0.2)
      : DEFAULT_OPTIONS.boundsTrimQuantile;

  return {
    windowMs: positiveFinite(options.windowMs, DEFAULT_OPTIONS.windowMs),
    minDurationMs,
    maxDurationMs: Math.max(
      minDurationMs,
      positiveFinite(options.maxDurationMs, DEFAULT_OPTIONS.maxDurationMs)
    ),
    maxGapMs: nonNegativeFinite(options.maxGapMs, DEFAULT_OPTIONS.maxGapMs),
    minSampleDistancePx: nonNegativeFinite(
      options.minSampleDistancePx,
      DEFAULT_OPTIONS.minSampleDistancePx
    ),
    minAngleRad: positiveFinite(
      options.minAngleRad,
      DEFAULT_OPTIONS.minAngleRad
    ),
    minDirectionConsistency: Math.min(1, directionConsistency),
    minDiameterPx,
    maxDiameterPx: Math.max(
      minDiameterPx,
      positiveFinite(options.maxDiameterPx, DEFAULT_OPTIONS.maxDiameterPx)
    ),
    maxAspectRatio: Math.max(
      1,
      positiveFinite(options.maxAspectRatio, DEFAULT_OPTIONS.maxAspectRatio)
    ),
    maxRadialCv: nonNegativeFinite(
      options.maxRadialCv,
      DEFAULT_OPTIONS.maxRadialCv
    ),
    minPoints: Math.max(
      4,
      Math.floor(positiveFinite(options.minPoints, DEFAULT_OPTIONS.minPoints))
    ),
    cooldownMs: nonNegativeFinite(
      options.cooldownMs,
      DEFAULT_OPTIONS.cooldownMs
    ),
    maxTrailPoints: Math.max(
      1,
      Math.floor(
        positiveFinite(options.maxTrailPoints, DEFAULT_OPTIONS.maxTrailPoints)
      )
    ),
    boundsTrimQuantile,
  };
}

function filterAlpha(dtSeconds: number, cutoffHz: number): number {
  const timeConstant = 1 / (TWO_PI * cutoffHz);
  return dtSeconds / (dtSeconds + timeConstant);
}

/**
 * Incremental circle detector.
 *
 * The non-triggering hot path stays inside a fixed-capacity numeric ring. Expensive
 * covariance and polar verification only runs after a cheap turning-angle gate finds
 * a plausible suffix.
 */
export class CircleGestureDetector {
  private readonly options: NormalizedOptions;
  private readonly xs = new Float64Array(CAPACITY);
  private readonly ys = new Float64Array(CAPACITY);
  private readonly ts = new Float64Array(CAPACITY);
  private readonly prefTurn = new Float64Array(CAPACITY);
  private readonly prefAbsTurn = new Float64Array(CAPACITY);
  private readonly prefLen = new Float64Array(CAPACITY);
  private readonly stepTurn = new Float64Array(CAPACITY);
  private readonly tmpW = new Float64Array(CAPACITY);

  private head = 0;
  private tail = 0;
  private lastSeenT: number | null = null;
  private cooldown: CooldownAnchor | null = null;

  private filterInitialized = false;
  private filterLastT = 0;
  private filterLastRawX = 0;
  private filterLastRawY = 0;
  private filteredX = 0;
  private filteredY = 0;
  private velocityX = 0;
  private velocityY = 0;
  private speed = 0;
  private previousTangentX = 0;
  private previousTangentY = 0;
  private chordReady = false;
  private tangentReady = false;

  constructor(options: CircleGestureDetectorOptions = {}) {
    this.options = normalizeOptions(options);
  }

  push(sample: PointerSample): CircleGestureDetection | null {
    if (
      !Number.isFinite(sample.x) ||
      !Number.isFinite(sample.y) ||
      !Number.isFinite(sample.t)
    ) {
      return null;
    }

    if (
      (sample.pointerType !== undefined && sample.pointerType !== "mouse") ||
      (sample.buttons !== undefined && sample.buttons !== 0)
    ) {
      this.reset();
      return null;
    }

    if (
      this.lastSeenT !== null &&
      (sample.t < this.lastSeenT ||
        sample.t - this.lastSeenT > this.options.maxGapMs)
    ) {
      this.reset();
    }
    this.lastSeenT = sample.t;

    const cutoff = sample.t - this.options.windowMs;
    while (this.head < this.tail && this.ts[this.head & MASK] < cutoff) {
      this.head += 1;
    }

    if (!this.filterInitialized) {
      this.filterInitialized = true;
      this.filterLastT = sample.t;
      this.filterLastRawX = sample.x;
      this.filterLastRawY = sample.y;
      this.filteredX = sample.x;
      this.filteredY = sample.y;
      this.velocityX = 0;
      this.velocityY = 0;
      this.speed = 0;
      this.chordReady = false;
      this.tangentReady = false;
    } else {
      const dtSeconds = (sample.t - this.filterLastT) / 1_000;
      if (dtSeconds > 0) {
        const derivativeAlpha = filterAlpha(dtSeconds, DERIVATIVE_CUTOFF_HZ);
        const rawVelocityX = (sample.x - this.filterLastRawX) / dtSeconds;
        const rawVelocityY = (sample.y - this.filterLastRawY) / dtSeconds;
        this.velocityX += derivativeAlpha * (rawVelocityX - this.velocityX);
        this.velocityY += derivativeAlpha * (rawVelocityY - this.velocityY);
        this.speed = Math.hypot(this.velocityX, this.velocityY);

        const cutoffHz = LOW_SPEED_CUTOFF_HZ + SPEED_CUTOFF_GAIN * this.speed;
        const alpha = filterAlpha(dtSeconds, cutoffHz);
        this.filteredX += alpha * (sample.x - this.filteredX);
        this.filteredY += alpha * (sample.y - this.filteredY);
      }
      this.filterLastT = sample.t;
      this.filterLastRawX = sample.x;
      this.filterLastRawY = sample.y;
    }

    const pointCount = this.tail - this.head;
    if (pointCount > 0) {
      const lastIndex = (this.tail - 1) & MASK;
      const maxStep = Math.max(14, this.options.minSampleDistancePx);
      const adaptiveStep = clamp(
        this.options.minSampleDistancePx + this.speed * 0.006,
        this.options.minSampleDistancePx,
        maxStep
      );
      if (
        Math.hypot(
          this.filteredX - this.xs[lastIndex],
          this.filteredY - this.ys[lastIndex]
        ) < adaptiveStep
      ) {
        return null;
      }
    }

    if (pointCount >= CAPACITY) {
      this.head += 1;
    }

    const logicalIndex = this.tail;
    const index = logicalIndex & MASK;
    const previousIndex = (logicalIndex - 1) & MASK;
    const previousPreviousIndex = (logicalIndex - 2) & MASK;
    let stepTurn = 0;

    if (this.tail - this.head >= 2) {
      const chordX = this.filteredX - this.xs[previousPreviousIndex];
      const chordY = this.filteredY - this.ys[previousPreviousIndex];
      if (this.chordReady) {
        const tangentX = 0.65 * chordX + 0.35 * this.previousTangentX;
        const tangentY = 0.65 * chordY + 0.35 * this.previousTangentY;
        if (this.tangentReady) {
          const previousAngle = Math.atan2(
            this.previousTangentY,
            this.previousTangentX
          );
          const currentAngle = Math.atan2(tangentY, tangentX);
          stepTurn = normalizeSignedAngle(currentAngle - previousAngle);
        }
        this.previousTangentX = tangentX;
        this.previousTangentY = tangentY;
        this.tangentReady = true;
      }
      this.chordReady = true;
    }

    const segmentLength =
      this.tail > this.head
        ? Math.hypot(
            this.filteredX - this.xs[previousIndex],
            this.filteredY - this.ys[previousIndex]
          )
        : 0;
    this.xs[index] = this.filteredX;
    this.ys[index] = this.filteredY;
    this.ts[index] = sample.t;
    this.stepTurn[index] = stepTurn;
    this.prefTurn[index] = this.prefTurn[previousIndex] + stepTurn;
    this.prefAbsTurn[index] =
      this.prefAbsTurn[previousIndex] + Math.abs(stepTurn);
    this.prefLen[index] = this.prefLen[previousIndex] + segmentLength;
    this.tail += 1;

    return this.evaluateSuffixWindows(sample.t);
  }

  reset(): void {
    this.head = 0;
    this.tail = 0;
    this.lastSeenT = null;
    this.filterInitialized = false;
    this.filterLastT = 0;
    this.filterLastRawX = 0;
    this.filterLastRawY = 0;
    this.filteredX = 0;
    this.filteredY = 0;
    this.velocityX = 0;
    this.velocityY = 0;
    this.speed = 0;
    this.previousTangentX = 0;
    this.previousTangentY = 0;
    this.chordReady = false;
    this.tangentReady = false;
  }

  clearAll(): void {
    this.reset();
    this.cooldown = null;
  }

  private evaluateSuffixWindows(now: number): CircleGestureDetection | null {
    const pointCount = this.tail - this.head;
    if (pointCount < this.options.minPoints) return null;

    const end = this.tail - 1;
    const endIndex = end & MASK;
    const headIndex = this.head & MASK;
    const totalAbsTurn =
      this.prefAbsTurn[endIndex] - this.prefAbsTurn[headIndex];
    if (totalAbsTurn < this.options.minAngleRad * 0.8) return null;

    const endTurn = this.prefTurn[endIndex];
    let searchStart = end - (this.options.minPoints - 1);
    let attempts = 0;
    while (searchStart >= this.head && attempts < 5) {
      let candidateStart = -1;
      for (let start = searchStart; start >= this.head; start -= 1) {
        const startIndex = start & MASK;
        const durationMs = this.ts[endIndex] - this.ts[startIndex];
        if (durationMs < this.options.minDurationMs) continue;
        if (durationMs > this.options.maxDurationMs) break;

        const netTurn = endTurn - this.prefTurn[startIndex];
        const absNet = Math.abs(netTurn);
        if (absNet < this.options.minAngleRad * 0.92) continue;
        const absTurn =
          this.prefAbsTurn[endIndex] - this.prefAbsTurn[startIndex];
        if (absNet / Math.max(absTurn, 1e-6) < 0.62) continue;
        candidateStart = start;
        break;
      }
      if (candidateStart < 0) break;

      const candidateIndex = candidateStart & MASK;
      const netTurn = endTurn - this.prefTurn[candidateIndex];
      const detection = this.verifyCandidate(candidateStart, end, now, netTurn);
      if (detection) {
        if (this.isCoolingDown(detection.ellipse, now)) return null;
        this.cooldown = { ...detection.ellipse, t: now };
        this.reset();
        return detection;
      }

      attempts += 1;
      if (candidateStart <= this.head) break;
      searchStart = Math.max(this.head, candidateStart - 8);
    }

    return null;
  }

  private isCoolingDown(ellipse: CircleGestureEllipse, now: number): boolean {
    const previous = this.cooldown;
    return Boolean(
      previous &&
      now >= previous.t &&
      now - previous.t <= this.options.cooldownMs &&
      Math.hypot(ellipse.cx - previous.cx, ellipse.cy - previous.cy) <=
        Math.max(80, Math.max(previous.rx, previous.ry) * 2.5)
    );
  }

  private verifyCandidate(
    start: number,
    end: number,
    now: number,
    netTurn: number
  ): CircleGestureDetection | null {
    const count = end - start + 1;
    if (count < this.options.minPoints) return null;

    let meanX = 0;
    let meanY = 0;
    for (let logical = start; logical <= end; logical += 1) {
      const index = logical & MASK;
      meanX += this.xs[index];
      meanY += this.ys[index];
    }
    meanX /= count;
    meanY /= count;

    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (let logical = start; logical <= end; logical += 1) {
      const index = logical & MASK;
      const dx = this.xs[index] - meanX;
      const dy = this.ys[index] - meanY;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
    cxx /= count;
    cyy /= count;
    cxy /= count;

    let angleRad = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    let cosA = Math.cos(angleRad);
    let sinA = Math.sin(angleRad);
    let semiA = this.semiMajor(cxx, cyy, cxy);
    let semiB = this.semiMinor(cxx, cyy, cxy);
    if (semiA < 0.5 || semiB < 0.5) return null;

    for (let logical = start; logical <= end; logical += 1) {
      const index = logical & MASK;
      const dx = this.xs[index] - meanX;
      const dy = this.ys[index] - meanY;
      const u = cosA * dx + sinA * dy;
      const v = -sinA * dx + cosA * dy;
      const radius = Math.hypot(u / semiA, v / semiB);
      const error = Math.abs(radius - 1);
      this.tmpW[index] =
        error <= HUBER_CORE ? 1 : HUBER_CORE / (2 * error * error + HUBER_CORE);
    }

    let weightSum = 0;
    let weightedX = 0;
    let weightedY = 0;
    for (let logical = start; logical <= end; logical += 1) {
      const index = logical & MASK;
      const weight = this.tmpW[index];
      weightSum += weight;
      weightedX += weight * this.xs[index];
      weightedY += weight * this.ys[index];
    }
    if (weightSum <= 0) return null;
    meanX = weightedX / weightSum;
    meanY = weightedY / weightSum;

    cxx = 0;
    cyy = 0;
    cxy = 0;
    for (let logical = start; logical <= end; logical += 1) {
      const index = logical & MASK;
      const weight = this.tmpW[index];
      const dx = this.xs[index] - meanX;
      const dy = this.ys[index] - meanY;
      cxx += weight * dx * dx;
      cyy += weight * dy * dy;
      cxy += weight * dx * dy;
    }
    cxx /= weightSum;
    cyy /= weightSum;
    cxy /= weightSum;
    angleRad = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    cosA = Math.cos(angleRad);
    sinA = Math.sin(angleRad);
    semiA = this.semiMajor(cxx, cyy, cxy);
    semiB = this.semiMinor(cxx, cyy, cxy);
    if (semiA < 0.5 || semiB < 0.5) return null;

    // More than one revolution gives stable extrema even when the gesture ends
    // (and therefore the PCA coordinate mean is biased) mid-ellipse. Huber weight
    // gating keeps wrist-flick tails out of these extents.
    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    let extentCount = 0;
    for (let logical = start; logical <= end; logical += 1) {
      const index = logical & MASK;
      if (this.tmpW[index] < 0.5) continue;
      const dx = this.xs[index] - meanX;
      const dy = this.ys[index] - meanY;
      const u = cosA * dx + sinA * dy;
      const v = -sinA * dx + cosA * dy;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
      extentCount += 1;
    }
    if (extentCount >= this.options.minPoints) {
      const midU = (minU + maxU) / 2;
      const midV = (minV + maxV) / 2;
      meanX += cosA * midU - sinA * midV;
      meanY += sinA * midU + cosA * midV;
      semiA = (maxU - minU) / 2;
      semiB = (maxV - minV) / 2;
    }

    const majorD = 2 * Math.max(semiA, semiB);
    const minorD = 2 * Math.min(semiA, semiB);
    if (
      minorD < this.options.minDiameterPx ||
      majorD < this.options.minDiameterPx ||
      majorD > this.options.maxDiameterPx
    ) {
      return null;
    }
    const aspect = majorD / minorD;
    if (!Number.isFinite(aspect) || aspect > this.options.maxAspectRatio) {
      return null;
    }

    let straightSteps = 0;
    let sharpCorners = 0;
    let cornerRun = 0;
    for (let logical = start + 1; logical <= end; logical += 1) {
      const step = Math.abs(this.stepTurn[logical & MASK]);
      if (step < 0.045) straightSteps += 1;
      if (step >= 0.12) {
        cornerRun += step;
      } else {
        if (cornerRun >= 0.95 && cornerRun < 2.2) sharpCorners += 1;
        cornerRun = 0;
      }
    }
    if (cornerRun >= 0.95 && cornerRun < 2.2) sharpCorners += 1;
    const stepCount = Math.max(1, count - 1);
    if (aspect < 2.5 && straightSteps / stepCount > 0.5 && sharpCorners >= 4) {
      return null;
    }

    let quadrantMask = 0;
    let previousTheta = 0;
    let signedPolar = 0;
    let absPolar = 0;
    let radiusWeightedSum = 0;
    let radiusSquaredWeightedSum = 0;
    let usableRadiusCount = 0;
    let radialWeightSum = 0;

    for (let logical = start; logical <= end; logical += 1) {
      const index = logical & MASK;
      const dx = this.xs[index] - meanX;
      const dy = this.ys[index] - meanY;
      const u = cosA * dx + sinA * dy;
      const v = -sinA * dx + cosA * dy;
      const theta = Math.atan2(v / semiB, u / semiA);
      const radius = Math.hypot(u / semiA, v / semiB);
      const weight = this.tmpW[index];
      if (radius >= 0.35) usableRadiusCount += 1;
      radialWeightSum += weight;
      radiusWeightedSum += weight * radius;
      radiusSquaredWeightedSum += weight * radius * radius;
      quadrantMask |= 1 << quadrantFor(theta);

      if (logical > start) {
        const delta = normalizeSignedAngle(theta - previousTheta);
        signedPolar += delta;
        absPolar += Math.abs(delta);
      }
      previousTheta = theta;
    }

    if (quadrantMask !== 0b1111) return null;
    if (Math.abs(signedPolar) < this.options.minAngleRad * 0.95) {
      return null;
    }
    if (signedPolar * netTurn <= 0) return null;
    if (
      Math.abs(signedPolar) / Math.max(absPolar, 1e-6) <
      this.options.minDirectionConsistency
    ) {
      return null;
    }
    if (usableRadiusCount / count < 0.82) return null;
    if (radialWeightSum <= 0) return null;

    const radiusMean = radiusWeightedSum / radialWeightSum;
    if (radiusMean < 0.6 || radiusMean > 1.3) return null;
    const radiusVariance = Math.max(
      0,
      radiusSquaredWeightedSum / radialWeightSum - radiusMean * radiusMean
    );
    if (Math.sqrt(radiusVariance) / radiusMean > this.options.maxRadialCv) {
      return null;
    }

    const turns = Math.max(Math.abs(signedPolar), Math.abs(netTurn)) / TAU;
    if (turns + 1e-6 < this.options.minAngleRad / TAU) return null;

    if ((semiA - semiB) / semiA < 0.05) {
      const radius = (semiA + semiB) / 2;
      semiA = radius;
      semiB = radius;
      angleRad = 0;
      cosA = 1;
      sinA = 0;
    }

    const boundRx = Math.hypot(semiA * cosA, semiB * sinA);
    const boundRy = Math.hypot(semiA * sinA, semiB * cosA);
    let rotation = angleRad;
    let rx = semiA;
    let ry = semiB;
    if (rotation > Math.PI / 4) {
      const previousRx = rx;
      rx = ry;
      ry = previousRx;
      rotation -= Math.PI / 2;
    } else if (rotation < -Math.PI / 4) {
      const previousRx = rx;
      rx = ry;
      ry = previousRx;
      rotation += Math.PI / 2;
    }
    if (Math.abs(rotation) < 1e-9) rotation = 0;

    const startIndex = start & MASK;
    const endIndex = end & MASK;
    const trail = this.downsampleTrail(start, end, this.options.maxTrailPoints);

    return {
      bounds: {
        left: meanX - boundRx,
        top: meanY - boundRy,
        width: boundRx * 2,
        height: boundRy * 2,
      },
      ellipse: {
        cx: meanX,
        cy: meanY,
        rx,
        ry,
        rotation,
      },
      turns,
      direction: signedPolar >= 0 ? "cw" : "ccw",
      durationMs: this.ts[endIndex] - this.ts[startIndex],
      startedAtMs: this.ts[startIndex],
      detectedAtMs: now,
      trail,
    };
  }

  private semiMajor(cxx: number, cyy: number, cxy: number): number {
    const midpoint = (cxx + cyy) / 2;
    const radius = Math.hypot((cxx - cyy) / 2, cxy);
    return Math.sqrt(2 * Math.max(0, midpoint + radius));
  }

  private semiMinor(cxx: number, cyy: number, cxy: number): number {
    const midpoint = (cxx + cyy) / 2;
    const radius = Math.hypot((cxx - cyy) / 2, cxy);
    return Math.sqrt(2 * Math.max(0, midpoint - radius));
  }

  private downsampleTrail(
    start: number,
    end: number,
    maxPoints: number
  ): Array<{ x: number; y: number }> {
    const count = end - start + 1;
    const trail: Array<{ x: number; y: number }> = [];
    if (count <= maxPoints) {
      for (let logical = start; logical <= end; logical += 1) {
        const index = logical & MASK;
        trail.push({ x: this.xs[index], y: this.ys[index] });
      }
      return trail;
    }
    if (maxPoints === 1) {
      const index = end & MASK;
      return [{ x: this.xs[index], y: this.ys[index] }];
    }
    for (let i = 0; i < maxPoints; i += 1) {
      const logical = start + Math.round((i * (count - 1)) / (maxPoints - 1));
      const index = logical & MASK;
      trail.push({ x: this.xs[index], y: this.ys[index] });
    }
    return trail;
  }
}
