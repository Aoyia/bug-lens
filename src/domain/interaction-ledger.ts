import type {
  CircleGestureBounds,
  CircleGestureEllipse,
  ElementDescriptor,
  InteractionRecord,
} from "../shared/protocol";

export type InteractionEvent =
  | { type: "candidate"; interaction: InteractionRecord }
  | { type: "confirmed"; interaction: InteractionRecord }
  | { type: "cancelled"; interaction?: InteractionRecord }
  | { type: "superseded" }
  | {
      type: "circle-bounds-updated";
      bounds: CircleGestureBounds;
      ellipse: CircleGestureEllipse;
      coordinates: InteractionRecord["coordinates"];
      element: ElementDescriptor;
    }
  | {
      type: "screenshot-captured";
      assetId?: string;
      dataUrl?: string;
      source: "primary" | "fallback" | "video-frame";
    }
  | { type: "screenshot-unavailable"; issue: string };

export function applyInteractionEvent(
  current: InteractionRecord | undefined,
  event: InteractionEvent
): InteractionRecord | undefined {
  switch (event.type) {
    case "candidate":
      return current ?? event.interaction;

    case "confirmed":
      if (current?.status === "cancelled") return current;
      return {
        ...event.interaction,
        screenshot: current?.screenshot ?? event.interaction.screenshot,
      };

    case "cancelled":
      if (!current)
        return event.interaction
          ? { ...event.interaction, status: "cancelled" }
          : undefined;
      if (current.status === "confirmed" || current.status === "cancelled")
        return current;
      return { ...current, status: "cancelled" };

    case "superseded":
      if (!current || current.status === "cancelled") return current;
      return { ...current, status: "cancelled" };

    case "circle-bounds-updated": {
      if (
        !current ||
        current.status === "cancelled" ||
        current.kind !== "circle_highlight"
      ) {
        return current;
      }
      const circleGesture = current.metadata?.circleGesture;
      return {
        ...current,
        coordinates: event.coordinates,
        element: event.element,
        metadata: circleGesture
          ? {
              ...current.metadata,
              circleGesture: {
                ...circleGesture,
                bounds: event.bounds,
                ellipse: event.ellipse,
              },
            }
          : current.metadata,
      };
    }

    case "screenshot-captured":
      if (!current || current.status === "cancelled") return current;
      return {
        ...current,
        screenshot: {
          status: "captured",
          source: event.source,
          ...(event.assetId ? { assetId: event.assetId } : {}),
          ...(event.dataUrl ? { dataUrl: event.dataUrl } : {}),
        },
      };

    case "screenshot-unavailable":
      if (!current || current.status === "cancelled") return current;
      if (current.screenshot?.status === "captured") return current;
      return {
        ...current,
        screenshot: { status: "unavailable", issue: event.issue },
      };
  }
}
