import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  CircleGestureDetector,
  type CircleGestureDetection,
  type PointerSample,
} from "../../src/domain/circle-gesture-detector.ts";

type EllipseStrokeOptions = {
  cx?: number;
  cy?: number;
  rx?: number;
  ry?: number;
  turns?: number;
  direction?: 1 | -1;
  startMs?: number;
  durationMs?: number;
  startAngle?: number;
  rotation?: number;
  count?: number;
  noisePx?: number;
  pointerType?: string;
  buttons?: number;
};

function ellipseStroke({
  cx = 500,
  cy = 400,
  rx = 80,
  ry = 80,
  turns = 1.7,
  direction = 1,
  startMs = 1_000,
  durationMs = 900,
  startAngle = 0,
  rotation = 0,
  count = Math.max(32, Math.ceil(turns * 80)),
  noisePx = 0,
  pointerType = "mouse",
  buttons = 0,
}: EllipseStrokeOptions = {}): PointerSample[] {
  const cosRotation = Math.cos(rotation);
  const sinRotation = Math.sin(rotation);
  return Array.from({ length: count + 1 }, (_, index) => {
    const progress = index / count;
    const angle = startAngle + direction * turns * Math.PI * 2 * progress;
    const tremor = noisePx === 0 ? 0 : Math.sin(index * 12.9898) * noisePx;
    const localX = rx * Math.cos(angle);
    const localY = ry * Math.sin(angle);
    return {
      x: cx + localX * cosRotation - localY * sinRotation + tremor,
      y: cy + localX * sinRotation + localY * cosRotation - tremor,
      t: startMs + durationMs * progress,
      pointerType,
      buttons,
    };
  });
}

function lineStroke(
  from: { x: number; y: number },
  to: { x: number; y: number },
  startMs: number,
  durationMs: number,
  count = 50
): PointerSample[] {
  return Array.from({ length: count + 1 }, (_, index) => {
    const progress = index / count;
    return {
      x: from.x + (to.x - from.x) * progress,
      y: from.y + (to.y - from.y) * progress,
      t: startMs + durationMs * progress,
      pointerType: "mouse",
      buttons: 0,
    };
  });
}

function detect(
  samples: PointerSample[],
  detector = new CircleGestureDetector()
): CircleGestureDetection | null {
  let detection: CircleGestureDetection | null = null;
  for (const sample of samples) {
    detection = detector.push(sample) ?? detection;
  }
  return detection;
}

describe("CircleGestureDetector", () => {
  test("detects a clockwise 1.6-turn circle with accurate geometry", () => {
    const detection = detect(
      ellipseStroke({
        turns: 1.6,
        durationMs: 900,
      })
    );

    assert.ok(detection);
    assert.equal(detection.direction, "cw");
    assert.ok(detection.turns >= 1.5);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 4);
    assert.ok(Math.abs(detection.ellipse.cy - 400) <= 4);
    assert.ok(Math.abs(detection.ellipse.rx - 80) <= 5);
    assert.ok(Math.abs(detection.ellipse.ry - 80) <= 5);
  });

  test("detects a counter-clockwise two-turn ellipse", () => {
    const detection = detect(
      ellipseStroke({
        cx: 620,
        cy: 340,
        rx: 140,
        ry: 60,
        turns: 2,
        direction: -1,
        startMs: 2_000,
        durationMs: 1_200,
      })
    );

    assert.ok(detection);
    assert.equal(detection.direction, "ccw");
    assert.ok(detection.turns >= 1.5);
    assert.ok(Math.abs(detection.ellipse.cx - 620) <= 5);
    assert.ok(Math.abs(detection.ellipse.cy - 340) <= 5);
  });

  test("excludes a leading straight approach and tightly detects the circle", () => {
    const approach = lineStroke(
      { x: 20, y: 400 },
      { x: 420, y: 400 },
      1_000,
      500
    );
    const circle = ellipseStroke({
      startMs: 1_500,
      startAngle: Math.PI,
      turns: 1.7,
    });

    const detection = detect([...approach, ...circle]);

    assert.ok(detection);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 5);
    assert.ok(Math.abs(detection.ellipse.cy - 400) <= 5);
    assert.ok(detection.bounds.left >= 410);
    assert.ok(detection.bounds.width <= 170);
    assert.ok(detection.bounds.height <= 170);
  });

  test("trims a 90px wrist-flick overshoot tail", () => {
    const samples = ellipseStroke({ turns: 1.7 });
    const lastCirclePoint = samples[samples.length - 1];
    for (let index = 1; index <= 6; index += 1) {
      samples.push({
        x: lastCirclePoint.x + (90 * index) / 6,
        y: lastCirclePoint.y,
        t: lastCirclePoint.t + index * 16,
        pointerType: "mouse",
        buttons: 0,
      });
    }

    const detection = detect(samples);

    assert.ok(detection);
    assert.ok(detection.bounds.left + detection.bounds.width <= 595);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 6);
    assert.ok(Math.abs(detection.ellipse.cy - 400) <= 6);
    assert.ok(Math.abs(detection.ellipse.rx - 80) <= 8);
    assert.ok(Math.abs(detection.ellipse.ry - 80) <= 8);
  });

  test("detects a brisk 320ms presentation circle", () => {
    const detection = detect(
      ellipseStroke({
        turns: 1.7,
        durationMs: 320,
        count: 96,
      })
    );

    assert.ok(detection);
    assert.ok(detection.durationMs >= 220);
    assert.ok(detection.durationMs < 400);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 6);
    assert.ok(Math.abs(detection.ellipse.cy - 400) <= 6);
  });

  test("detects a hand-drawn circle with +/-12px tremor", () => {
    const detection = detect(
      ellipseStroke({
        turns: 1.8,
        durationMs: 900,
        count: 160,
        noisePx: 12,
      })
    );

    assert.ok(detection);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 8);
    assert.ok(Math.abs(detection.ellipse.cy - 400) <= 8);
    assert.ok(Math.abs(detection.ellipse.rx - 80) <= 10);
    assert.ok(Math.abs(detection.ellipse.ry - 80) <= 10);
  });

  test("detects a 45-degree tilted 3:1 ellipse with rotation", () => {
    const detection = detect(
      ellipseStroke({
        rx: 150,
        ry: 50,
        rotation: Math.PI / 4,
        turns: 1.7,
      })
    );

    assert.ok(detection);
    assert.ok(Math.abs(detection.ellipse.rotation ?? 0) > 0.4);
    assert.ok(
      Math.abs(Math.abs(detection.ellipse.rotation ?? 0) - Math.PI / 4) < 0.15
    );
    assert.ok(Math.max(detection.ellipse.rx, detection.ellipse.ry) >= 140);
    assert.ok(Math.min(detection.ellipse.rx, detection.ellipse.ry) <= 60);
  });

  test("detects a 580x90 wide headline ellipse", () => {
    const detection = detect(
      ellipseStroke({
        rx: 290,
        ry: 45,
        turns: 1.7,
        durationMs: 2_000,
        count: 256,
      })
    );

    assert.ok(detection);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 5);
    assert.ok(Math.abs(detection.ellipse.rx - 290) <= 6);
    assert.ok(Math.abs(detection.ellipse.ry - 45) <= 5);
    assert.ok(detection.bounds.width <= 680);
  });

  test("detects a 240Hz 400px circle without overflowing the ring", () => {
    const detection = detect(
      ellipseStroke({
        rx: 200,
        ry: 200,
        turns: 1.7,
        durationMs: 2_400,
        count: 576,
      })
    );

    assert.ok(detection);
    assert.ok(detection.trail.length <= 64);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 3);
    assert.ok(Math.abs(detection.ellipse.cy - 400) <= 3);
    assert.ok(Math.abs(detection.ellipse.rx - 200) <= 5);
    assert.ok(Math.abs(detection.ellipse.ry - 200) <= 5);
  });

  test("detects a 20Hz low-FPS circle", () => {
    const detection = detect(
      ellipseStroke({
        turns: 1.8,
        durationMs: 1_000,
        count: 36,
      })
    );

    assert.ok(detection);
    assert.ok(Math.abs(detection.ellipse.cx - 500) <= 6);
    assert.ok(Math.abs(detection.ellipse.cy - 400) <= 6);
    assert.ok(Math.abs(detection.ellipse.rx - 80) <= 6);
    assert.ok(Math.abs(detection.ellipse.ry - 80) <= 6);
  });

  test("rejects a figure-eight with opposite-direction loops", () => {
    const samples = Array.from({ length: 241 }, (_, index) => {
      const progress = index / 240;
      const angle = progress * Math.PI * 4;
      return {
        x: 500 + 140 * Math.sin(angle),
        y: 400 + 90 * Math.sin(angle * 2),
        t: 1_000 + 1_600 * progress,
        pointerType: "mouse",
        buttons: 0,
      };
    });

    assert.equal(detect(samples), null);
  });

  test("rejects a four-corner square menu tracing loop", () => {
    const corners = [
      { x: 350, y: 300 },
      { x: 550, y: 300 },
      { x: 550, y: 450 },
      { x: 350, y: 450 },
      { x: 350, y: 300 },
    ];
    const samples: PointerSample[] = [];
    for (let round = 0; round < 3; round += 1) {
      for (let edge = 0; edge < 4; edge += 1) {
        const from = corners[edge];
        const to = corners[edge + 1];
        for (let index = 0; index < 28; index += 1) {
          const progress = index / 28;
          samples.push({
            x: from.x + (to.x - from.x) * progress,
            y: from.y + (to.y - from.y) * progress,
            t: 1_000 + samples.length * 6,
            pointerType: "mouse",
            buttons: 0,
          });
        }
      }
    }

    assert.equal(detect(samples), null);
  });

  test("rejects one-turn and 1.2-turn partial circles", () => {
    assert.equal(detect(ellipseStroke({ turns: 1 })), null);
    assert.equal(detect(ellipseStroke({ turns: 1.2 })), null);
  });

  test("rejects straight horizontal and diagonal lines", () => {
    assert.equal(
      detect(
        lineStroke({ x: 100, y: 300 }, { x: 700, y: 300 }, 1_000, 900, 120)
      ),
      null
    );
    assert.equal(
      detect(
        lineStroke({ x: 100, y: 100 }, { x: 600, y: 500 }, 2_000, 900, 120)
      ),
      null
    );
  });

  test("rejects rapid back-and-forth zig-zags", () => {
    const samples = Array.from({ length: 101 }, (_, index) => {
      const progress = index / 100;
      const leg = Math.floor(index / 10);
      const legProgress = (index % 10) / 10;
      return {
        x: 150 + 500 * (leg % 2 === 0 ? legProgress : 1 - legProgress),
        y: 150 + 400 * (leg % 2 === 0 ? legProgress : 1 - legProgress),
        t: 1_000 + progress * 1_200,
        pointerType: "mouse",
        buttons: 0,
      };
    });

    assert.equal(detect(samples), null);
  });

  test("rejects micro jitter and giant screen sweeps", () => {
    assert.equal(detect(ellipseStroke({ rx: 9, ry: 9 })), null);
    assert.equal(detect(ellipseStroke({ rx: 350, ry: 350 })), null);
  });

  test("rejects gestures below 180ms or beyond the time window", () => {
    assert.equal(
      detect(
        ellipseStroke({
          turns: 1.6,
          durationMs: 170,
        })
      ),
      null
    );
    assert.equal(
      detect(
        ellipseStroke({
          turns: 1,
          startMs: 2_000,
          durationMs: 3_100,
        })
      ),
      null
    );
  });

  test("rejects dragging and touch pointers", () => {
    assert.equal(detect(ellipseStroke({ buttons: 1 })), null);
    assert.equal(detect(ellipseStroke({ pointerType: "touch" })), null);
  });

  test("cooldown is region-scoped and allows a distant circle", () => {
    const detector = new CircleGestureDetector();
    const first = detect(
      ellipseStroke({
        cx: 300,
        cy: 300,
      }),
      detector
    );
    const duringCooldown = detect(
      ellipseStroke({
        cx: 300,
        cy: 300,
        startMs: 2_300,
      }),
      detector
    );
    const distant = detect(
      ellipseStroke({
        cx: 1_500,
        cy: 700,
        startMs: 3_500,
      }),
      detector
    );
    const sameRegionAfterCooldown = detect(
      ellipseStroke({
        cx: 300,
        cy: 300,
        startMs: 6_000,
      }),
      detector
    );

    assert.ok(first);
    assert.equal(duringCooldown, null);
    assert.ok(distant);
    assert.ok(sameRegionAfterCooldown);
  });

  test("normal browsing performance stays below the V2 regression gates", (t) => {
    const browseSamples = (rateHz: number, durationMs: number) => {
      const count = Math.round((rateHz * durationMs) / 1_000);
      return Array.from({ length: count }, (_, index) => {
        const progress = index / Math.max(1, count - 1);
        const time = progress * durationMs;
        return {
          x: 120 + progress * 620 + Math.sin(time / 280) * 34,
          y: 340 + Math.sin(time / 190) * 90,
          t: 10_000 + time,
          pointerType: "mouse",
          buttons: 0,
        } satisfies PointerSample;
      });
    };

    const standard = browseSamples(120, 5_000);
    const highRate = browseSamples(1_000, 3_000);
    const standardDetector = new CircleGestureDetector();
    const highRateDetector = new CircleGestureDetector();

    const standardStarted = performance.now();
    for (const sample of standard) standardDetector.push(sample);
    const standardElapsed = performance.now() - standardStarted;

    const highRateStarted = performance.now();
    for (const sample of highRate) highRateDetector.push(sample);
    const highRateElapsed = performance.now() - highRateStarted;

    t.diagnostic(
      `120Hz 5s (${standard.length} pts): ${standardElapsed.toFixed(3)}ms`
    );
    t.diagnostic(
      `1000Hz 3s (${highRate.length} pts): ${highRateElapsed.toFixed(3)}ms`
    );
    assert.ok(
      standardElapsed < 15,
      `120Hz 5s browse took ${standardElapsed.toFixed(3)}ms`
    );
    assert.ok(
      highRateElapsed < 20,
      `1000Hz 3s browse took ${highRateElapsed.toFixed(3)}ms`
    );
  });
});
