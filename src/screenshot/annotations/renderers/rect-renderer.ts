import type { RectAnnotation } from "../../../domain/screenshot-payload";
import { pointInRectEdgeBand } from "../../overlay/overlay-geometry";
import type { AnnotationRenderer } from "../annotation-types";

/** rect 与 privacy 共享的矩形边界交互逻辑（命中、四角手柄、平移、缩放） */
export const boundsBoxInteraction: Pick<
  AnnotationRenderer<
    | RectAnnotation
    | { type: "privacy"; id: string; bounds: RectAnnotation["bounds"] }
  >,
  "hitTest" | "hitTestHandle" | "drag" | "resize"
> = {
  hitTest(ann, x, y) {
    return pointInRectEdgeBand(x, y, ann.bounds);
  },

  hitTestHandle(ann, x, y) {
    const radius = 8;
    const { x: bx, y: by, width: bw, height: bh } = ann.bounds;
    const handles = [
      { name: "nw", x: bx, y: by },
      { name: "ne", x: bx + bw, y: by },
      { name: "se", x: bx + bw, y: by + bh },
      { name: "sw", x: bx, y: by + bh },
    ];
    for (const h of handles) {
      if (Math.hypot(x - h.x, y - h.y) <= radius) return h.name;
    }
    return null;
  },

  drag(ann, dx, dy) {
    ann.bounds.x += dx;
    ann.bounds.y += dy;
  },

  resize(ann, dx, dy, handle) {
    let { x, y, width, height } = ann.bounds;
    if (handle === "nw") {
      x += dx;
      width -= dx;
      y += dy;
      height -= dy;
    } else if (handle === "ne") {
      width += dx;
      y += dy;
      height -= dy;
    } else if (handle === "se") {
      width += dx;
      height += dy;
    } else if (handle === "sw") {
      x += dx;
      width -= dx;
      height += dy;
    }
    if (width > 10 && height > 10) ann.bounds = { x, y, width, height };
  },
};

export const rectRenderer: AnnotationRenderer<RectAnnotation> = {
  type: "rect",
  ...boundsBoxInteraction,

  draw(ctx, ann, rc) {
    const dpr = rc?.dpr ?? 1;
    const lw = dpr === 1 ? 2 : Math.max(2, Math.round(2 * dpr));
    const rx = Math.floor(ann.bounds.x * dpr);
    const ry = Math.floor(ann.bounds.y * dpr);
    const rw = Math.round(ann.bounds.width * dpr);
    const rh = Math.round(ann.bounds.height * dpr);
    const rOuter = Math.min(6 * dpr, Math.min(rw, rh) / 2);
    const rInner = Math.max(0, rOuter - lw);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = ann.color || "#FA5252";
    ctx.beginPath();
    if ((ctx as any).roundRect && rw > 2 * lw && rh > 2 * lw) {
      (ctx as any).roundRect(rx, ry, rw, rh, rOuter);
      (ctx as any).roundRect(
        rx + lw,
        ry + lw,
        rw - 2 * lw,
        rh - 2 * lw,
        rInner
      );
    } else {
      ctx.rect(rx, ry, rw, rh);
      if (rw > 2 * lw && rh > 2 * lw)
        ctx.rect(rx + lw, ry + lw, rw - 2 * lw, rh - 2 * lw);
    }
    ctx.fill("evenodd");
    ctx.restore();
  },
};
