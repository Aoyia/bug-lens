import { strToU8, zipSync, type Zippable } from "fflate";
import {
  formatPayloadToMarkdownForZip,
  normalizeDomTreeKeyOrder,
  type AIScreenshotPayload,
} from "../../domain/screenshot-payload";
import {
  buildScreenshotZipFilename,
  formatLocalTimestamp,
} from "../../shared/export-filename";

export { formatLocalTimestamp };

export interface ScreenshotZipResult {
  blob: Blob;
  blobUrl: string;
  filename: string;
  markdownPrompt: string;
}

/** 辅助将 Base64 dataURL 转化为 Uint8Array */
export function base64ToUint8Array(base64Data: string): Uint8Array {
  const commaIdx = base64Data.indexOf(",");
  const raw = atob(
    commaIdx !== -1 ? base64Data.slice(commaIdx + 1) : base64Data
  );
  const u8 = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
  return u8;
}

/** 辅助将字符串编码为 Uint8Array（复用 fflate.strToU8） */
export const stringToUint8Array = (str: string): Uint8Array => strToU8(str);

const compressedText = (text: string): [Uint8Array, { level: 6 }] => [
  strToU8(text),
  { level: 6 },
];

const compressedJson = (value: unknown): [Uint8Array, { level: 6 }] =>
  compressedText(JSON.stringify(value, null, 2));

/**
 * 组装截图 ZIP 证据包 (fflate zipSync 差异化高性能压缩：图片走 Level 0 存储，文本走 Level 6 压缩)
 */
export function buildScreenshotZipPackage(
  payload: AIScreenshotPayload
): ScreenshotZipResult {
  // zip 内 ai-prompt.md 使用引导文案（打包先于下载，无法预知真实绝对路径）
  const markdownPrompt = formatPayloadToMarkdownForZip(payload);
  const filename = buildScreenshotZipFilename();

  const zipFiles: Zippable = {
    "screenshot.jpg": [
      base64ToUint8Array(payload.image.base64Data),
      { level: 0 },
    ],
    "ai-prompt.md": compressedText(markdownPrompt),
    "dom-context.json": compressedJson(
      normalizeDomTreeKeyOrder(payload.domContextTree)
    ),
    "environment.json": compressedJson(payload.environment),
    ...(payload.cascadeIndex
      ? { "cascade.json": compressedJson(payload.cascadeIndex) }
      : {}),
  };

  const zippedUint8 = zipSync(zipFiles);
  const blob = new Blob([zippedUint8 as BlobPart], { type: "application/zip" });
  const blobUrl =
    typeof URL !== "undefined" && URL.createObjectURL
      ? URL.createObjectURL(blob)
      : "";

  return {
    blob,
    blobUrl,
    filename,
    markdownPrompt,
  };
}

/**
 * 触发浏览器通用静默/显式文件下载
 */
export function triggerZipDownload(blobUrl: string, filename: string): void {
  if (typeof document === "undefined" || !blobUrl) return;
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  a.style.display = "none";
  a.setAttribute("data-bug-lens-internal", "true");
  a.addEventListener("click", (e) => e.stopPropagation(), { capture: true });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    if (a.parentElement) a.parentElement.removeChild(a);
  }, 1000);
}
