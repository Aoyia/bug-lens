import type {
  AnnotationItem,
  RectBounds,
} from "../../domain/screenshot-payload";
import type {
  AnnotationModel,
  UserAnnotationItem,
} from "../../shared/protocol";
import { escapeHtml } from "../../shared/html-escape";

/** IssueEditor SVG viewBox 与 AnnotationController 共享的归一化逻辑坐标系（0..1000） */
export const RATIO_VIEWBOX_SIZE = 1000;
export const RATIO_FULL_SELECTION: RectBounds = {
  x: 0,
  y: 0,
  width: RATIO_VIEWBOX_SIZE,
  height: RATIO_VIEWBOX_SIZE,
};

const DEFAULT_ISSUE_COLOR = "#165dff";

/** 将 IssueScene 比例坐标批注转为 AnnotationController 通用批注模型（0..1000 空间） */
export function fromUserAnnotations(
  items?: UserAnnotationItem[]
): AnnotationItem[] {
  if (!items?.length) return [];
  const out: AnnotationItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const color = item.color || DEFAULT_ISSUE_COLOR;
    if (item.type === "rect") {
      out.push({
        id: `issue_ann_${i}`,
        type: "rect",
        color,
        bounds: {
          x: item.xRatio * RATIO_VIEWBOX_SIZE,
          y: item.yRatio * RATIO_VIEWBOX_SIZE,
          width: item.widthRatio * RATIO_VIEWBOX_SIZE,
          height: item.heightRatio * RATIO_VIEWBOX_SIZE,
        },
      });
    } else if (item.type === "arrow") {
      out.push({
        id: `issue_ann_${i}`,
        type: "arrow",
        color,
        startPoint: {
          x: item.startXRatio * RATIO_VIEWBOX_SIZE,
          y: item.startYRatio * RATIO_VIEWBOX_SIZE,
        },
        endPoint: {
          x: item.endXRatio * RATIO_VIEWBOX_SIZE,
          y: item.endYRatio * RATIO_VIEWBOX_SIZE,
        },
      });
    } else if (item.type === "text") {
      out.push({
        id: `issue_ann_${i}`,
        type: "text",
        color,
        position: {
          x: item.xRatio * RATIO_VIEWBOX_SIZE,
          y: item.yRatio * RATIO_VIEWBOX_SIZE,
        },
        text: item.text,
      });
    }
  }
  return out;
}

/** 将 AnnotationController 通用批注模型还原为 IssueScene 比例坐标格式（0..1） */
export function toUserAnnotations(
  items: AnnotationItem[]
): UserAnnotationItem[] {
  const out: UserAnnotationItem[] = [];
  for (const item of items) {
    const color = item.color || DEFAULT_ISSUE_COLOR;
    if (item.type === "rect") {
      out.push({
        type: "rect",
        color,
        xRatio: item.bounds.x / RATIO_VIEWBOX_SIZE,
        yRatio: item.bounds.y / RATIO_VIEWBOX_SIZE,
        widthRatio: item.bounds.width / RATIO_VIEWBOX_SIZE,
        heightRatio: item.bounds.height / RATIO_VIEWBOX_SIZE,
      });
    } else if (item.type === "arrow") {
      out.push({
        type: "arrow",
        color,
        startXRatio: item.startPoint.x / RATIO_VIEWBOX_SIZE,
        startYRatio: item.startPoint.y / RATIO_VIEWBOX_SIZE,
        endXRatio: item.endPoint.x / RATIO_VIEWBOX_SIZE,
        endYRatio: item.endPoint.y / RATIO_VIEWBOX_SIZE,
      });
    } else if (item.type === "text" && item.text) {
      out.push({
        type: "text",
        color,
        xRatio: item.position.x / RATIO_VIEWBOX_SIZE,
        yRatio: item.position.y / RATIO_VIEWBOX_SIZE,
        text: item.text,
      });
    }
  }
  return out;
}

/** 将视口指针坐标映射至 SVG 0..1000 归一化坐标系 */
export function clientToRatioSpace(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number }
): { x: number; y: number } {
  const xRatio = Math.min(
    1,
    Math.max(0, (clientX - rect.left) / Math.max(1, rect.width))
  );
  const yRatio = Math.min(
    1,
    Math.max(0, (clientY - rect.top) / Math.max(1, rect.height))
  );
  return { x: xRatio * RATIO_VIEWBOX_SIZE, y: yRatio * RATIO_VIEWBOX_SIZE };
}

/** 将共享 AnnotationItem 列表与目标定位框渲染至 SVG viewBox="0 0 1000 1000" */
export function renderAnnotationsToSvg(
  svg: SVGSVGElement,
  options: {
    annotation: AnnotationModel;
    items: AnnotationItem[];
    tempItem: AnnotationItem | null;
  }
): void {
  const { annotation, items, tempItem } = options;
  const boxes = annotation.targetBoxes?.length
    ? annotation.targetBoxes
    : annotation.targetBox
      ? [annotation.targetBox]
      : [];
  const boxMarkup = boxes
    .map(
      (box) =>
        `<rect data-issue-handle="true" x="${box.xRatio * RATIO_VIEWBOX_SIZE}" y="${box.yRatio * RATIO_VIEWBOX_SIZE}" width="${box.widthRatio * RATIO_VIEWBOX_SIZE}" height="${box.heightRatio * RATIO_VIEWBOX_SIZE}" rx="2" ry="2" fill="none" stroke="#ef233c" stroke-width="3" vector-effect="non-scaling-stroke" style="cursor:move"></rect>`
    )
    .join("");
  const defs = `<defs><marker id="user-arrow-head" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${DEFAULT_ISSUE_COLOR}"/></marker></defs>`;
  const rect = svg.getBoundingClientRect();
  const scaleX = rect.width > 0 ? RATIO_VIEWBOX_SIZE / rect.width : 1;
  const scaleY = rect.height > 0 ? RATIO_VIEWBOX_SIZE / rect.height : 1;

  const renderItem = (item: AnnotationItem, dashed: boolean): string => {
    const color = item.color || DEFAULT_ISSUE_COLOR;
    const dashAttr = dashed ? ' stroke-dasharray="4,4"' : "";
    if (item.type === "rect") {
      const { x, y, width, height } = item.bounds;
      return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="2" ry="2" fill="none" stroke="${color}" stroke-width="3"${dashAttr} vector-effect="non-scaling-stroke"></rect>`;
    }
    if (item.type === "arrow") {
      return `<line x1="${item.startPoint.x}" y1="${item.startPoint.y}" x2="${item.endPoint.x}" y2="${item.endPoint.y}" stroke="${color}" stroke-width="3"${dashAttr} vector-effect="non-scaling-stroke" marker-end="url(#user-arrow-head)"></line>`;
    }
    if (item.type === "text" && item.text) {
      return `<g transform="translate(${item.position.x}, ${item.position.y}) scale(${scaleX}, ${scaleY})"><text x="0" y="0" fill="${color}" font-size="16" font-weight="700" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${escapeHtml(item.text)}</text></g>`;
    }
    return "";
  };

  let markup = defs + boxMarkup;
  for (const item of items) markup += renderItem(item, false);
  if (tempItem) markup += renderItem(tempItem, true);
  svg.innerHTML = markup;
}
