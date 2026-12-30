import assert from "node:assert/strict";
import test from "node:test";

import {
  applyInteractionEvent,
  type InteractionEvent,
} from "../../src/domain/interaction-ledger.ts";
import type { InteractionRecord } from "../../src/shared/protocol.ts";

function interaction(status: InteractionRecord["status"]): InteractionRecord {
  return {
    id: "interaction-1",
    sessionId: "session-1",
    kind: "click",
    status,
    createdAt: 1_000,
    page: { url: "https://example.test", title: "Example", frameId: 0 },
    input: { pointerType: "mouse", button: 0, isTrusted: true },
    coordinates: {
      clientX: 10,
      clientY: 20,
      pageX: 10,
      pageY: 20,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      viewport: { width: 1280, height: 720 },
    },
    element: {
      tagName: "button",
      classNames: [],
      attributes: {},
      boundingBox: { x: 0, y: 0, width: 100, height: 40 },
      locators: [],
    },
    screenshot: { status: "pending" },
  };
}

function applySequence(
  events: InteractionEvent[]
): InteractionRecord | undefined {
  return events.reduce<InteractionRecord | undefined>(
    (current, event) => applyInteractionEvent(current, event),
    undefined
  );
}

test("a late screenshot cannot downgrade a confirmed interaction", () => {
  const candidate = interaction("candidate");
  const confirmed = {
    ...candidate,
    status: "confirmed" as const,
    confirmedAt: 1_050,
  };

  const result = applySequence([
    { type: "candidate", interaction: candidate },
    { type: "confirmed", interaction: confirmed },
    {
      type: "screenshot-captured",
      dataUrl: "data:image/png;base64,AA==",
      source: "primary",
    },
  ]);

  assert.equal(result?.status, "confirmed");
  assert.equal(result?.confirmedAt, 1_050);
  assert.deepEqual(result?.screenshot, {
    status: "captured",
    source: "primary",
    dataUrl: "data:image/png;base64,AA==",
  });
});

test("a cancelled candidate stays cancelled when its screenshot finishes", () => {
  const result = applySequence([
    { type: "candidate", interaction: interaction("candidate") },
    { type: "cancelled" },
    {
      type: "screenshot-captured",
      dataUrl: "data:image/png;base64,AA==",
      source: "primary",
    },
  ]);

  assert.equal(result?.status, "cancelled");
  assert.equal(result?.screenshot.status, "pending");
});

test("confirmation preserves a screenshot that completed first", () => {
  const candidate = interaction("candidate");
  const confirmed = {
    ...candidate,
    status: "confirmed" as const,
    confirmedAt: 1_050,
  };
  const result = applySequence([
    { type: "candidate", interaction: candidate },
    {
      type: "screenshot-captured",
      dataUrl: "data:image/png;base64,AA==",
      source: "primary",
    },
    { type: "confirmed", interaction: confirmed },
  ]);

  assert.equal(result?.status, "confirmed");
  assert.equal(result?.screenshot.status, "captured");
});

test("a cancellation tombstone prevents a late candidate from reappearing", () => {
  const candidate = interaction("candidate");
  const result = applySequence([
    { type: "cancelled", interaction: candidate },
    { type: "candidate", interaction: candidate },
  ]);

  assert.equal(result?.status, "cancelled");
});

test("a late candidate cannot downgrade a confirmed-only interaction", () => {
  const candidate = interaction("candidate");
  const confirmed = {
    ...candidate,
    status: "confirmed" as const,
    confirmedAt: 1_050,
  };
  const result = applySequence([
    { type: "confirmed", interaction: confirmed },
    { type: "candidate", interaction: candidate },
  ]);

  assert.equal(result?.status, "confirmed");
  assert.equal(result?.confirmedAt, 1_050);
});

test("a cancellation cannot be resurrected by a late confirmation", () => {
  const candidate = interaction("candidate");
  const confirmed = {
    ...candidate,
    status: "confirmed" as const,
    confirmedAt: 1_050,
  };
  const result = applySequence([
    { type: "cancelled", interaction: candidate },
    { type: "confirmed", interaction: confirmed },
  ]);

  assert.equal(result?.status, "cancelled");
});

test("superseded cancels a confirmed circle highlight and blocks late screenshots", () => {
  const circle: InteractionRecord = {
    ...interaction("confirmed"),
    kind: "circle_highlight",
    screenshot: { status: "pending" },
  };
  const superseded = applyInteractionEvent(circle, { type: "superseded" });

  assert.equal(superseded?.status, "cancelled");
  const afterLateScreenshot = applyInteractionEvent(superseded, {
    type: "screenshot-captured",
    source: "primary",
    assetId: "late-asset",
  });
  assert.equal(afterLateScreenshot, superseded);
  assert.equal(afterLateScreenshot?.screenshot.status, "pending");
});

test("circle-bounds-updated replaces geometry while preserving gesture metadata", () => {
  const circle: InteractionRecord = {
    ...interaction("confirmed"),
    kind: "circle_highlight",
    metadata: {
      inputType: "pointer",
      circleGesture: {
        bounds: { left: 10, top: 20, width: 30, height: 40 },
        ellipse: { cx: 25, cy: 40, rx: 15, ry: 20 },
        turns: 1.25,
        direction: "cw",
        durationMs: 900,
      },
    },
  };
  const coordinates = {
    ...circle.coordinates,
    clientX: 80,
    clientY: 90,
    viewport: { width: 1024, height: 768 },
  };
  const element = { ...circle.element, text: "Updated target" };
  const updated = applyInteractionEvent(circle, {
    type: "circle-bounds-updated",
    bounds: { left: 50, top: 60, width: 70, height: 80 },
    ellipse: { cx: 85, cy: 100, rx: 35, ry: 40 },
    coordinates,
    element,
  });

  assert.equal(updated?.coordinates, coordinates);
  assert.equal(updated?.element, element);
  assert.deepEqual(updated?.metadata?.circleGesture?.bounds, {
    left: 50,
    top: 60,
    width: 70,
    height: 80,
  });
  assert.deepEqual(updated?.metadata?.circleGesture?.ellipse, {
    cx: 85,
    cy: 100,
    rx: 35,
    ry: 40,
  });
  assert.equal(updated?.metadata?.circleGesture?.turns, 1.25);
  assert.equal(updated?.metadata?.inputType, "pointer");
  assert.equal(
    applyInteractionEvent(interaction("confirmed"), {
      type: "circle-bounds-updated",
      bounds: { left: 50, top: 60, width: 70, height: 80 },
      ellipse: { cx: 85, cy: 100, rx: 35, ry: 40 },
      coordinates,
      element,
    })?.kind,
    "click"
  );
});
