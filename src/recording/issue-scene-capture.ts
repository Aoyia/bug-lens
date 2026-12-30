import {
  buildIssueSequenceContext,
  defaultAnnotation,
  ISSUE_SEQUENCE_WINDOW_MS,
  markIssueSceneResult,
  normalizeAnnotation,
  normalizeExpected,
  withIssueNarrative,
} from "../domain/issue-scene.ts";
import { sanitizeIssueScene, sanitizeText } from "../domain/privacy-policy.ts";
import { getAdmissionRejection } from "../domain/session-admission.ts";
import { db } from "../storage/db.ts";
import { ensureOffscreenDocument } from "../shared/offscreen.ts";
import { t } from "../shared/i18n.ts";
import {
  message,
  type ConsoleEntry,
  type EvidenceAsset,
  type IssueScene,
  type IssueSequenceContext,
  type RecordingSession,
  type RuntimeMessage,
} from "../shared/protocol.ts";
import {
  buildCaptureIssue,
  dataUrlToBytes,
  toEvidenceImageMimeType,
} from "../shared/utils.ts";
import {
  assertTargetTabIsActive,
  captureTabScreenshot,
} from "./tab-screenshot.ts";

type CapturePayload = Extract<
  RuntimeMessage,
  { type: "issue-scene/capture" }
>["payload"];
type CommitPayload = Extract<
  RuntimeMessage,
  { type: "issue-scene/commit" }
>["payload"];
type Sender = chrome.runtime.MessageSender;

const issue = (code: string, messageText: string, recoverable = true) =>
  buildCaptureIssue(code, messageText, "issue-scene", recoverable);

function computeViewportCropDimensions(
  imageW: number,
  imageH: number,
  viewport: { width: number; height: number },
  tabDimensions?: { width?: number; height?: number }
): { width: number; height: number } | null {
  if (
    imageW <= 0 ||
    imageH <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return null;
  }

  const imageAspect = imageW / imageH;
  const viewportAspect = viewport.width / viewport.height;
  const tabW = tabDimensions?.width;
  const tabH = tabDimensions?.height;
  const hasTabDimensions =
    typeof tabW === "number" &&
    typeof tabH === "number" &&
    tabW > 0 &&
    tabH > 0;

  let cropW = imageW;
  let cropH = imageH;
  let shouldCrop = false;

  if (hasTabDimensions) {
    if (tabW <= viewport.width + 2 && tabH <= viewport.height + 2) {
      return null;
    }
    const tabAspect = tabW / tabH;
    if (Math.abs(imageAspect - tabAspect) < 0.08) {
      if (
        Math.abs(imageAspect - viewportAspect) > 0.05 ||
        tabH > viewport.height + 2
      ) {
        const scaleX = imageW / tabW;
        const scaleY = imageH / tabH;
        cropW = Math.min(
          imageW,
          Math.max(1, Math.round(viewport.width * scaleX))
        );
        cropH = Math.min(
          imageH,
          Math.max(1, Math.round(viewport.height * scaleY))
        );
        shouldCrop = true;
      }
    }
  } else if (Math.abs(imageAspect - viewportAspect) > 0.15) {
    if (imageAspect > viewportAspect) {
      const scale = imageH / viewport.height;
      cropW = Math.min(imageW, Math.max(1, Math.round(viewport.width * scale)));
      cropH = imageH;
    } else {
      const scale = imageW / viewport.width;
      cropW = imageW;
      cropH = Math.min(
        imageH,
        Math.max(1, Math.round(viewport.height * scale))
      );
    }
    shouldCrop = true;
  }

  if (!shouldCrop || (cropW === imageW && cropH === imageH)) {
    return null;
  }
  return { width: cropW, height: cropH };
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function isPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isJpegSofMarker(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

/**
 * 零依赖纯字节头解析图片物理像素尺寸（支持 PNG IHDR 与 JPEG SOF0/SOF2 等帧段）。
 * 无法识别或格式损坏时返回 null，由调用方按视口与 DPR 回退估算。
 */
export function readImageDimensions(
  bytes: Uint8Array,
  mimeType?: string
): { width: number; height: number } | null {
  if (!bytes || bytes.length === 0) return null;

  const allowPng = !mimeType || mimeType.toLowerCase().includes("png");
  const allowJpeg =
    !mimeType ||
    mimeType.toLowerCase().includes("jpeg") ||
    mimeType.toLowerCase().includes("jpg");

  // 1. PNG：检查 8 字节魔数及首块 IHDR（偏移 16..23 为 width/height uint32 BE）
  if (
    allowPng &&
    isPngSignature(bytes) &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const width = readUint32BE(bytes, 16);
    const height = readUint32BE(bytes, 20);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // 2. JPEG：以 SOI (0xFF 0xD8) 开头，顺序扫描标记段直到命中 SOFn
  if (
    allowJpeg &&
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8
  ) {
    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) break;

      const marker = bytes[offset];
      offset += 1;

      // 无长度字段的独立标记或 SOS（之后为熵编码流）
      if (marker === 0x00 || marker === 0xd9 || marker === 0xda) break;
      if (
        marker === 0x01 ||
        marker === 0xd8 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        continue;
      }

      if (offset + 2 > bytes.length) break;
      const segmentLength = readUint16BE(bytes, offset);
      if (segmentLength < 2) break;

      if (isJpegSofMarker(marker)) {
        if (segmentLength < 7 || offset + 7 > bytes.length) return null;
        const height = readUint16BE(bytes, offset + 3);
        const width = readUint16BE(bytes, offset + 5);
        if (width > 0 && height > 0) return { width, height };
        return null;
      }

      offset += segmentLength;
    }
  }

  return null;
}

export class IssueSceneCapture {
  private readonly pending = new Set<Promise<unknown>>();

  private readonly isStopping: (sessionId: string) => boolean;

  constructor(isStopping: (sessionId: string) => boolean) {
    this.isStopping = isStopping;
  }

  /** 采集问题现场：时序切片冻结 → 归一化批注 → 原始截图 → draft；失败降级 partial。 */
  capture(
    payload: CapturePayload,
    sender: Sender
  ): Promise<{ scene: IssueScene; dataUrl?: string }> {
    return this.track(this.captureImpl(payload, sender));
  }

  /** 提交问题描述：合并 narrative/批注后保存，经 offscreen 渲染批注图置 complete；失败降级 partial。 */
  commit(payload: CommitPayload, sender: Sender): Promise<IssueScene> {
    return this.track(this.commitImpl(payload, sender));
  }

  /** 取消问题现场：仅允许删除当前会话的 scene，找不到时静默返回。 */
  cancel(issueSceneId: string, nonce: string, sender: Sender): Promise<void> {
    return this.track(this.cancelImpl(issueSceneId, nonce, sender));
  }

  async drain(): Promise<string[]> {
    const errors: string[] = [];
    for (let round = 0; round < 3 && this.pending.size; round += 1) {
      const results = await Promise.allSettled([...this.pending]);
      for (const result of results)
        if (result.status === "rejected")
          errors.push(t("cleanupIssueSceneWriteFailed", String(result.reason)));
    }
    return errors;
  }

  /** 录制停止时兜底：把仍在 capturing/draft/committed 的场景统一标记为 partial。 */
  async finalizeUnfinished(sessionId: string): Promise<void> {
    const scenes = await db.getIssueScenes(sessionId);
    await Promise.all(
      scenes
        .filter(
          (scene) =>
            scene.status === "capturing" ||
            scene.status === "draft" ||
            scene.status === "committed"
        )
        .map((scene) =>
          db.updateIssueScene(scene.id, (current) =>
            markIssueSceneResult(
              current,
              "partial",
              issue(
                "ISSUE_SCENE_INCOMPLETE",
                "录制结束时问题现场尚未完成，已保留已有信息。"
              )
            )
          )
        )
    );
  }

  private track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task)
    );
    return task;
  }

  /**
   * 会话准入校验：会话存在、非停止中、状态在录制状态集内、消息来自录制目标
   * tab 且 nonce 匹配；任一不满足抛 ISSUE_SESSION_REJECTED 拒绝该请求。
   */
  private async getAcceptedSession(nonce: string, sender: Sender) {
    const session = await db.getActiveSession();
    const rejection = getAdmissionRejection({
      session,
      tabId: sender.tab?.id,
      nonce,
      isStopping: this.isStopping,
    });
    if (rejection || !session) {
      throw new Error(
        `ISSUE_SESSION_REJECTED: ${t("issueSessionRejected")}${
          rejection ? ` (${rejection})` : ""
        }`
      );
    }
    if ((sender.frameId ?? 0) !== 0)
      throw new Error(
        `FRAME_GEOMETRY_UNAVAILABLE: ${t("issueFrameGeometryUnavailable")}`
      );
    return session;
  }

  /**
   * 以"标记当下"为锚点，冻结窗口内已入库的交互与 Console 报错为时序切片。
   * 数据在入库时已按 privacyMode 脱敏，此处仅做紧凑投影（P1 Sequence 维度）。
   */
  private async buildSequenceContext(
    session: RecordingSession,
    anchorEpochMs: number
  ): Promise<IssueSequenceContext | undefined> {
    const [interactions, consoleEntries] = await Promise.all([
      db.getInteractions(session.id),
      session.options.captureConsole
        ? db.getConsole(session.id)
        : Promise.resolve([] as ConsoleEntry[]),
    ]);
    return buildIssueSequenceContext({
      anchorEpochMs,
      windowMs: ISSUE_SEQUENCE_WINDOW_MS,
      interactions,
      consoleEntries,
    });
  }

  /**
   * 视口自适应裁剪兜底：
   * 当 captureVisibleTab 截取了宽屏外层窗口，但当前为移动端竖屏仿真视口（右侧带大片空白）时，
   * 将有效页面区域准确裁切出来，使底图比例与坐标系严格契合移动端视口。
   */
  async cropViewportIfAspectMismatch(
    dataUrl: string,
    viewport: { width: number; height: number },
    tabDimensions?: { width?: number; height?: number }
  ): Promise<{
    dataUrl: string;
    width: number;
    height: number;
    bytes: ArrayBuffer;
  } | null> {
    if (
      typeof fetch !== "function" ||
      typeof createImageBitmap !== "function" ||
      typeof OffscreenCanvas !== "function" ||
      viewport.width <= 0 ||
      viewport.height <= 0
    ) {
      return null;
    }

    // 预检 1（零解码）：桌面端物理 Tab 与逻辑视口一致时，直接跳过 fetch + createImageBitmap 整图解码
    const tabW = tabDimensions?.width;
    const tabH = tabDimensions?.height;
    if (
      typeof tabW === "number" &&
      typeof tabH === "number" &&
      tabW > 0 &&
      tabH > 0 &&
      tabW <= viewport.width + 2 &&
      tabH <= viewport.height + 2
    ) {
      return null;
    }

    // 预检 2（仅解析图像字节头，零全图解码）：若字节头已可判定无需裁剪则直接跳过解码
    try {
      const parsed = dataUrlToBytes(dataUrl);
      const headerDims = readImageDimensions(parsed.bytes, parsed.mimeType);
      if (
        headerDims &&
        !computeViewportCropDimensions(
          headerDims.width,
          headerDims.height,
          viewport,
          tabDimensions
        )
      ) {
        return null;
      }
    } catch {
      // 字节头无法解析或测试桩场景继续走下方位图解码
    }

    try {
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      const bitmap = await createImageBitmap(blob);
      const crop = computeViewportCropDimensions(
        bitmap.width,
        bitmap.height,
        viewport,
        tabDimensions
      );
      if (!crop) {
        bitmap.close?.();
        return null;
      }

      const offscreen = new OffscreenCanvas(crop.width, crop.height);
      const ctx = offscreen.getContext("2d");
      if (!ctx) {
        bitmap.close?.();
        return null;
      }

      ctx.drawImage(
        bitmap,
        0,
        0,
        crop.width,
        crop.height,
        0,
        0,
        crop.width,
        crop.height
      );
      bitmap.close?.();

      const croppedBlob = await offscreen.convertToBlob({
        type: "image/jpeg",
        quality: 0.92,
      });
      const arrayBuffer = await croppedBlob.arrayBuffer();
      const uint8 = new Uint8Array(arrayBuffer);

      let binary = "";
      const chunkSize = 8192;
      for (let i = 0; i < uint8.length; i += chunkSize) {
        binary += String.fromCharCode(
          ...uint8.subarray(i, Math.min(i + chunkSize, uint8.length))
        );
      }
      const croppedDataUrl = `data:image/jpeg;base64,${btoa(binary)}`;

      return {
        dataUrl: croppedDataUrl,
        width: crop.width,
        height: crop.height,
        bytes: arrayBuffer,
      };
    } catch {
      return null;
    }
  }

  private async captureImpl(
    payload: CapturePayload,
    sender: Sender
  ): Promise<{ scene: IssueScene; dataUrl?: string }> {
    const session = await this.getAcceptedSession(payload.nonce, sender);
    const sceneId = crypto.randomUUID();
    // 未带批注时以默认锚点（0,0）归一化，保证 annotation 结构始终合法
    const annotation = normalizeAnnotation(
      payload.annotation ??
        defaultAnnotation({ clientX: 0, clientY: 0 }, payload.page.viewport)
    );
    const base: IssueScene = {
      id: sceneId,
      sessionId: session.id,
      ...(payload.sourceInteractionId
        ? { sourceInteractionId: payload.sourceInteractionId }
        : {}),
      status: "capturing",
      observedAtEpochMs: payload.observedAtEpochMs,
      selectionStartedAtEpochMs: payload.selectionStartedAtEpochMs,
      sequenceContext: await this.buildSequenceContext(
        session,
        payload.selectionStartedAtEpochMs ?? payload.observedAtEpochMs
      ),
      page: payload.page,
      target: payload.target,
      targets: payload.targets,
      annotation,
      narrative: payload.expectedAtMarkTime
        ? {
            actual: "",
            expected: normalizeExpected(payload.expectedAtMarkTime),
          }
        : undefined,
      screenshot: { status: "pending" },
      issues: [],
    };
    const sanitized = sanitizeIssueScene(base, session.options.privacyMode);
    const metadataWrite = await db.saveIssueSceneWithinBudget(sanitized);
    if (!metadataWrite.stored)
      throw new Error(
        `SESSION_STORAGE_LIMIT_REACHED: ${t("issueMetadataNotSaved")}`
      );

    const realWindowId = sender.tab?.windowId ?? session.target.windowId;
    const realTabId = sender.tab?.id ?? session.target.tabId;

    try {
      const checkActive = () =>
        assertTargetTabIsActive({
          session,
          targetTabId: realTabId,
          windowId: realWindowId,
          scopeToWindow: true,
          errorMessage: t("issueTargetTabNotActive"),
        });
      await checkActive();
      let dataUrl = await captureTabScreenshot({
        tabId: realTabId,
        windowId: realWindowId,
        defaultToCurrentWindow: true,
        cdpTimeoutMs: 2500,
        quality: 92,
      });
      await checkActive();

      let tabDimensions: { width: number; height: number } | undefined;
      if (
        typeof sender.tab?.width === "number" &&
        typeof sender.tab?.height === "number" &&
        sender.tab.width > 0 &&
        sender.tab.height > 0
      ) {
        tabDimensions = { width: sender.tab.width, height: sender.tab.height };
      } else if (
        typeof chrome !== "undefined" &&
        chrome.tabs &&
        typeof chrome.tabs.get === "function" &&
        typeof realTabId === "number"
      ) {
        try {
          const tab = await chrome.tabs.get(realTabId);
          if (
            typeof tab?.width === "number" &&
            typeof tab?.height === "number" &&
            tab.width > 0 &&
            tab.height > 0
          ) {
            tabDimensions = { width: tab.width, height: tab.height };
          }
        } catch {
          // 忽略查询失败
        }
      }

      let bytes: ArrayBuffer;
      let width: number;
      let height: number;
      let mimeType: EvidenceAsset["mimeType"] = "image/jpeg";

      const cropResult = await this.cropViewportIfAspectMismatch(
        dataUrl,
        payload.page.viewport,
        tabDimensions
      );

      if (cropResult) {
        dataUrl = cropResult.dataUrl;
        bytes = cropResult.bytes;
        width = cropResult.width;
        height = cropResult.height;
        mimeType = "image/jpeg";
      } else {
        const parsed = dataUrlToBytes(dataUrl, {
          defaultMimeType: "image/jpeg",
          invalidErrorMessage: `ISSUE_SCREENSHOT_INVALID: ${t("issueScreenshotInvalid")}`,
        });
        bytes = parsed.buffer;
        mimeType = toEvidenceImageMimeType(parsed.mimeType, "image/jpeg");
        const parsedDimensions = readImageDimensions(
          parsed.bytes,
          parsed.mimeType
        );
        const fallbackScale = Math.max(1, payload.page.devicePixelRatio);
        width =
          parsedDimensions?.width ??
          Math.round(payload.page.viewport.width * fallbackScale);
        height =
          parsedDimensions?.height ??
          Math.round(payload.page.viewport.height * fallbackScale);
      }

      const assetId = crypto.randomUUID();
      const assetWrite = await db.saveEvidenceAssetWithinBudget({
        id: assetId,
        sessionId: session.id,
        issueSceneId: sceneId,
        kind: "issue-original",
        mimeType,
        bytes,
        width,
        height,
        createdAtEpochMs: Date.now(),
      });
      const next = await db.updateIssueScene(sceneId, (current) =>
        assetWrite.stored
          ? {
              ...current,
              status: "draft",
              screenshot: { status: "captured", originalAssetId: assetId },
            }
          : markIssueSceneResult(
              {
                ...current,
                screenshot: {
                  status: "partial",
                  issue: `SESSION_STORAGE_LIMIT_REACHED: ${t(
                    "issueOriginalScreenshotNotSaved"
                  )}`,
                },
              },
              "partial",
              issue(
                "SESSION_STORAGE_LIMIT_REACHED",
                t("issueSceneStorageLimitReached")
              )
            )
      );
      if (!next)
        throw new Error(
          `ISSUE_SCENE_NOT_FOUND: ${t("issueSceneNotFoundAfterCapture")}`
        );
      return { scene: next, dataUrl };
    } catch (error) {
      const next = await db.updateIssueScene(sceneId, (current) =>
        markIssueSceneResult(
          {
            ...current,
            screenshot: {
              status: "unavailable",
              issue: sanitizeText(String(error), session.options.privacyMode),
            },
          },
          "partial",
          issue(
            "ISSUE_SCREENSHOT_UNAVAILABLE",
            sanitizeText(String(error), session.options.privacyMode)
          )
        )
      );
      if (!next) throw error;
      return { scene: next };
    }
  }

  private async commitImpl(
    payload: CommitPayload,
    sender: Sender
  ): Promise<IssueScene> {
    const session = await this.getAcceptedSession(payload.nonce, sender);
    const current = await db.getIssueScene(payload.issueSceneId);
    if (!current || current.sessionId !== session.id)
      throw new Error(`ISSUE_SCENE_NOT_FOUND: ${t("issueSceneNotFound")}`);
    const committed = sanitizeIssueScene(
      withIssueNarrative(current, payload.narrative, payload.annotation),
      session.options.privacyMode
    );
    const saved = await db.saveIssueSceneWithinBudget(committed);
    if (!saved.stored)
      throw new Error(
        `SESSION_STORAGE_LIMIT_REACHED: ${t("issueNarrativeNotSaved")}`
      );
    if (!committed.screenshot.originalAssetId)
      return db.updateIssueScene(committed.id, (scene) =>
        markIssueSceneResult(
          scene,
          "partial",
          issue(
            "ISSUE_SCREENSHOT_UNAVAILABLE",
            t("issueSceneSavedWithoutScreenshot")
          )
        )
      ) as Promise<IssueScene>;
    try {
      await ensureOffscreenDocument();
      const result = await chrome.runtime.sendMessage(
        message(
          "offscreen/render-issue-image",
          {
            sessionId: session.id,
            issueSceneId: committed.id,
            originalAssetId: committed.screenshot.originalAssetId,
            annotatedAssetId: crypto.randomUUID(),
            annotation: committed.annotation,
            devicePixelRatio: committed.page.devicePixelRatio,
          },
          session.id,
          "offscreen"
        )
      );
      const next = await db.updateIssueScene(committed.id, (scene) =>
        result?.ok
          ? {
              ...scene,
              status: "complete",
              screenshot: {
                ...scene.screenshot,
                annotatedAssetId: result.annotatedAssetId,
              },
            }
          : markIssueSceneResult(
              scene,
              "partial",
              issue(
                "ISSUE_ANNOTATION_FAILED",
                String(result?.error ?? t("annotationImageGenerationFailed"))
              )
            )
      );
      if (!next)
        throw new Error(
          `ISSUE_SCENE_NOT_FOUND: ${t("issueSceneNotFoundAfterAnnotation")}`
        );
      return next;
    } catch (error) {
      const next = await db.updateIssueScene(committed.id, (scene) =>
        markIssueSceneResult(
          scene,
          "partial",
          issue(
            "ISSUE_ANNOTATION_FAILED",
            sanitizeText(String(error), session.options.privacyMode)
          )
        )
      );
      if (!next) throw error;
      return next;
    }
  }

  private async cancelImpl(
    issueSceneId: string,
    nonce: string,
    sender: Sender
  ): Promise<void> {
    const session = await this.getAcceptedSession(nonce, sender);
    const scene = await db.getIssueScene(issueSceneId);
    if (!scene || scene.sessionId !== session.id) return;
    await db.deleteIssueScene(scene.id);
  }
}
