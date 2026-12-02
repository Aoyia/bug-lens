import type { RuntimeMessage } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import { db } from "../../storage/db";
import {
  annotateClickImage,
  dataUrlToBlob,
} from "../../shared/click-annotation";

export async function annotateImage(
  payload: Extract<
    RuntimeMessage,
    { type: "offscreen/annotate-image" }
  >["payload"]
): Promise<string> {
  // 绘制逻辑与 Background 本地标注共用 click-annotation，避免两份实现漂移
  const blob = await annotateClickImage(
    dataUrlToBlob(payload.dataUrl),
    payload
  );
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function renderIssueImage(
  payload: Extract<
    RuntimeMessage,
    { type: "offscreen/render-issue-image" }
  >["payload"]
): Promise<{ annotatedAssetId: string }> {
  const original = await db.getEvidenceAsset(payload.originalAssetId);
  if (!original)
    throw new Error(
      `ISSUE_ORIGINAL_ASSET_MISSING: ${t("issueOriginalAssetMissing")}`
    );
  // 以原始问题现场截图为基础绘制批注
  const bitmap = await createImageBitmap(
    new Blob([original.bytes], { type: original.mimeType })
  );
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("canvasContextUnavailable"));
    // JPEG 格式不支持透明度，预先填充纯白背景
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, bitmap.width, bitmap.height);

    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0);
    const x =
      bitmap.width * Math.min(1, Math.max(0, payload.annotation.point.xRatio));
    const y =
      bitmap.height * Math.min(1, Math.max(0, payload.annotation.point.yRatio));
    const unit = Math.max(2, Math.min(bitmap.width, bitmap.height) / 220);
    // 兼容单框 targetBox 与多框 targetBoxes 两种结构
    const boxes = payload.annotation.targetBoxes?.length
      ? payload.annotation.targetBoxes
      : payload.annotation.targetBox
        ? [payload.annotation.targetBox]
        : [];
    const dpr =
      payload.devicePixelRatio || Math.max(1, Math.round(bitmap.width / 1200));
    const borderWidth = Math.max(1, Math.round(1 * dpr));
    const radius = Math.max(2, Math.round(2 * dpr));

    for (const box of boxes) {
      const bx = Math.round(bitmap.width * box.xRatio);
      const by = Math.round(bitmap.height * box.yRatio);
      const bw = Math.round(bitmap.width * box.widthRatio);
      const bh = Math.round(bitmap.height * box.heightRatio);
      const r = Math.min(radius, bh * 0.1, bw * 0.1);

      context.save();
      context.strokeStyle = "#ef233c";
      context.lineWidth = borderWidth;
      if (typeof context.roundRect === "function") {
        context.beginPath();
        context.roundRect(bx, by, bw, bh, r);
        context.stroke();
      } else {
        context.strokeRect(bx, by, bw, bh);
      }
      context.restore();
    }
    if (payload.annotation.label) {
      context.save();
      context.font = `600 ${Math.max(14, unit * 12)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      const label = payload.annotation.label.slice(0, 80);
      const metrics = context.measureText(label);
      const padding = unit * 8;
      const labelX = Math.max(
        padding,
        Math.min(bitmap.width - metrics.width - padding * 2, x + unit * 18)
      );
      const labelY = Math.max(
        padding + unit * 14,
        Math.min(bitmap.height - padding, y - unit * 18)
      );
      context.fillStyle = "rgba(29,33,41,.9)";
      context.fillRect(
        labelX,
        labelY - unit * 18,
        metrics.width + padding * 2,
        unit * 26
      );
      context.fillStyle = "#ffffff";
      context.fillText(label, labelX + padding, labelY);
      context.restore();
    }
    if (payload.annotation.userAnnotations?.length) {
      // 绘制用户手动批注：矩形 / 箭头 / 文字
      const userBorderWidth = Math.max(2, Math.round(2.5 * dpr));
      for (const item of payload.annotation.userAnnotations) {
        context.save();
        const strokeColor = item.color || "#165dff";
        context.strokeStyle = strokeColor;
        context.fillStyle = strokeColor;
        context.lineWidth = userBorderWidth;

        if (item.type === "rect") {
          const rx = Math.round(bitmap.width * item.xRatio);
          const ry = Math.round(bitmap.height * item.yRatio);
          const rw = Math.round(bitmap.width * item.widthRatio);
          const rh = Math.round(bitmap.height * item.heightRatio);
          context.strokeRect(rx, ry, rw, rh);
        } else if (item.type === "arrow") {
          const sx = Math.round(bitmap.width * item.startXRatio);
          const sy = Math.round(bitmap.height * item.startYRatio);
          const ex = Math.round(bitmap.width * item.endXRatio);
          const ey = Math.round(bitmap.height * item.endYRatio);

          context.beginPath();
          context.moveTo(sx, sy);
          context.lineTo(ex, ey);
          context.stroke();

          const angle = Math.atan2(ey - sy, ex - sx);
          const headLen = Math.max(12, Math.round(14 * dpr));
          context.beginPath();
          context.moveTo(ex, ey);
          context.lineTo(
            ex - headLen * Math.cos(angle - Math.PI / 6),
            ey - headLen * Math.sin(angle - Math.PI / 6)
          );
          context.lineTo(
            ex - headLen * Math.cos(angle + Math.PI / 6),
            ey - headLen * Math.sin(angle + Math.PI / 6)
          );
          context.closePath();
          context.fill();
        } else if (item.type === "text" && item.text) {
          const tx = Math.round(bitmap.width * item.xRatio);
          const ty = Math.round(bitmap.height * item.yRatio);
          const fontSize = Math.max(
            14,
            Math.round((item.fontSize || 16) * dpr)
          );
          context.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
          const pad = Math.round(4 * dpr);

          context.fillStyle = strokeColor;
          context.fillText(item.text, tx, ty - pad / 2);
        }
        context.restore();
      }
    }
    const bytes = await (
      await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })
    ).arrayBuffer();
    // 批注结果作为新的证据资产落库
    const stored = await db.saveEvidenceAssetWithinBudget({
      id: payload.annotatedAssetId,
      sessionId: payload.sessionId,
      issueSceneId: payload.issueSceneId,
      kind: "issue-annotated",
      mimeType: "image/jpeg",
      bytes,
      width: bitmap.width,
      height: bitmap.height,
      createdAtEpochMs: Date.now(),
    });
    if (!stored.stored)
      throw new Error(
        `SESSION_STORAGE_LIMIT_REACHED: ${t("issueAnnotationImageNotSaved")}`
      );
    return { annotatedAssetId: payload.annotatedAssetId };
  } finally {
    bitmap.close();
  }
}
