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
import { exportPack, releaseExport } from "./pack-exporter.ts";

// 预先加载并初始化用户语言偏好，使 t() 在 offscreen 中与 background 保持一致
void initI18nPreference();
installProcessFlightRecorder("offscreen", getActiveSessionId);

const KEEPALIVE_PORT_NAME = "recording-keepalive";
const KEEPALIVE_INTERVAL_MS = 20_000;
let keepalivePort: chrome.runtime.Port | undefined;
let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
let keepaliveReconnectTimer: ReturnType<typeof setTimeout> | undefined;
let keepaliveSessionId: string | undefined;

function connectKeepalivePort(sessionId: string): void {
  if (
    typeof chrome === "undefined" ||
    typeof chrome.runtime?.connect !== "function"
  ) {
    return;
  }
  if (keepalivePort) {
    try {
      keepalivePort.disconnect();
    } catch {}
    keepalivePort = undefined;
  }
  try {
    const port = chrome.runtime.connect({ name: KEEPALIVE_PORT_NAME });
    keepalivePort = port;
    port.onDisconnect.addListener(() => {
      if (keepalivePort === port) {
        keepalivePort = undefined;
      }
      // Chrome MV3 约 5 分钟可能回收单条 Port；录制仍活跃时自动重连
      if (keepaliveSessionId === sessionId && isSessionActive(sessionId)) {
        if (keepaliveReconnectTimer) clearTimeout(keepaliveReconnectTimer);
        keepaliveReconnectTimer = setTimeout(() => {
          keepaliveReconnectTimer = undefined;
          if (keepaliveSessionId === sessionId && isSessionActive(sessionId)) {
            connectKeepalivePort(sessionId);
          }
        }, 1_000);
      }
    });
    port.postMessage({
      type: "keepalive-ping",
      sessionId,
      ts: Date.now(),
    });
  } catch {
    keepalivePort = undefined;
  }
}

function startRecordingKeepalive(sessionId: string): void {
  stopRecordingKeepalive();
  keepaliveSessionId = sessionId;
  connectKeepalivePort(sessionId);
  keepaliveTimer = setInterval(() => {
    if (!keepaliveSessionId || !isSessionActive(keepaliveSessionId)) {
      stopRecordingKeepalive();
      return;
    }
    if (!keepalivePort) {
      connectKeepalivePort(keepaliveSessionId);
      return;
    }
    try {
      keepalivePort.postMessage({
        type: "keepalive-ping",
        sessionId: keepaliveSessionId,
        ts: Date.now(),
      });
    } catch {
      connectKeepalivePort(keepaliveSessionId);
    }
  }, KEEPALIVE_INTERVAL_MS);
}

function stopRecordingKeepalive(): void {
  keepaliveSessionId = undefined;
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = undefined;
  }
  if (keepaliveReconnectTimer) {
    clearTimeout(keepaliveReconnectTimer);
    keepaliveReconnectTimer = undefined;
  }
  if (keepalivePort) {
    try {
      keepalivePort.disconnect();
    } catch {}
    keepalivePort = undefined;
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!isEnvelope(raw)) return;
  const incoming = raw as RuntimeMessage;
  // 仅处理明确指定发给 offscreen 的消息，其余消息直接忽略
  if (incoming.target && incoming.target !== "offscreen") return;

  (async () => {
    try {
      if (incoming.type === "offscreen/start-media") {
        await startMedia(incoming.payload);
        startRecordingKeepalive(incoming.payload.sessionId);
        sendResponse({ ok: true });
      } else if (incoming.type === "offscreen/stop-media") {
        try {
          await stopMedia(incoming.payload.sessionId);
          sendResponse({ ok: true });
        } finally {
          stopRecordingKeepalive();
        }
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
      } else if (incoming.type === "offscreen/release-export") {
        await releaseExport(incoming.payload.exportId);
        sendResponse({ ok: true });
      }
    } catch (error) {
      sendResponse({ ok: false, error: String(error) });
    }
  })();

  return true;
});
