import type { PrivacyAnnotation } from "../../../domain/screenshot-payload";
import type { AnnotationRenderer } from "../annotation-types";
import { boundsBoxInteraction } from "./rect-renderer";

function drawMosaicFromSource(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  tileSize: number
): void {
  const offCanvas = document.createElement("canvas");
  offCanvas.width = Math.max(1, Math.floor(dw / tileSize));
  offCanvas.height = Math.max(1, Math.floor(dh / tileSize));
  const offCtx = offCanvas.getContext("2d");
  if (!offCtx) return;
  offCtx.imageSmoothingEnabled = false;
  offCtx.drawImage(
    source,
    sx,
    sy,
    sw,
    sh,
    0,
    0,
    offCanvas.width,
    offCanvas.height
  );
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    offCanvas,
    0,
    0,
    offCanvas.width,
    offCanvas.height,
    dx,
    dy,
    dw,
    dh
  );
  ctx.restore();
}

export const privacyRenderer: AnnotationRenderer<PrivacyAnnotation> = {
  type: "privacy",
  ...boundsBoxInteraction,

  draw(ctx, ann, rc) {
    const scale = rc?.dpr ?? 1;
    const x = Math.round(ann.bounds.x * scale);
    const y = Math.round(ann.bounds.y * scale);
    const w = Math.round(ann.bounds.width * scale);
    const h = Math.round(ann.bounds.height * scale);
    if (w <= 0 || h <= 0) return;

    const viewDpr =
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    if (rc.viewportImage && typeof document !== "undefined") {
      drawMosaicFromSource(
        ctx,
        rc.viewportImage,
        x * viewDpr,
        y * viewDpr,
        w * viewDpr,
        h * viewDpr,
        x,
        y,
        w,
        h,
        8
      );
    } else if (scale !== 1 && typeof document !== "undefined" && ctx.canvas) {
      drawMosaicFromSource(
        ctx,
        ctx.canvas,
        x,
        y,
        w,
        h,
        x,
        y,
        w,
        h,
        Math.max(6, Math.round(10 * scale))
      );
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
      ctx.lineWidth = 1 * scale;
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    } else {
      ctx.fillStyle = "rgba(100, 116, 139, 0.7)";
      ctx.fillRect(x, y, w, h);
    }
  },
};
