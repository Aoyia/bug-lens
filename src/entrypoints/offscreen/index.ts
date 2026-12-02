import { isEnvelope, type RuntimeMessage } from "../../shared/protocol";
import { initI18nPreference } from "../../shared/i18n";
import { loadStaticReportAssets } from "../../preview/static-report-assets";
import { installProcessFlightRecorder } from "../../diagnostics/diagnostics-store";
import {
  clearPrecomputedMediaIntegrity,
  flushMedia,
  getActiveSessionId,
  getPrecomputedMediaIntegrity,
  isSessionActive,
  pauseMedia,
  resumeMedia,
  startMedia,
  stopMedia,
  updateViewport,
} from "./media-recorder-session.ts";
import { annotateImage, renderIssueImage } from "./image-annotator.ts";
import { exportPack } from "./pack-exporter.ts";

// 预先加载并初始化用户语言偏好，使 t() 在 offscreen 中与 background 保持一致
void initI18nPreference();
installProcessFlightRecorder("offscreen", getActiveSessionId);

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!isEnvelope(raw)) return;
  const incoming = raw as RuntimeMessage;
  // 仅处理明确指定发给 offscreen 的消息，其余消息直接忽略
  if (incoming.target && incoming.target !== "offscreen") return;

  (async () => {
    try {
      if (incoming.type === "offscreen/start-media") {
        await startMedia(incoming.payload);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/stop-media") {
        await stopMedia(incoming.payload.sessionId);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/flush-media") {
        flushMedia();
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/pause-media") {
        await pauseMedia(incoming.payload.sessionId);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/resume-media") {
        await resumeMedia(incoming.payload.sessionId);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/update-viewport") {
        updateViewport(incoming.payload);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/status") {
        sendResponse({
          ok: true,
          active: isSessionActive(incoming.payload.sessionId),
        });
      } else if (incoming.type === "offscreen/annotate-image") {
        const dataUrl = await annotateImage(incoming.payload);
        sendResponse({ ok: true, dataUrl });
      } else if (incoming.type === "offscreen/render-issue-image") {
        const result = await renderIssueImage(incoming.payload);
        sendResponse({ ok: true, ...result });
      } else if (incoming.type === "offscreen/preload-export") {
        void loadStaticReportAssets().catch(() => {});
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/export-pack") {
        try {
          const result = await exportPack(
            incoming.payload,
            getPrecomputedMediaIntegrity(incoming.payload.sessionId)
          );
          sendResponse({ ok: true, ...result });
        } finally {
          clearPrecomputedMediaIntegrity(incoming.payload.sessionId);
        }
      }
    } catch (error) {
      sendResponse({ ok: false, error: String(error) });
    }
  })();

  return true;
});
