import {
  getSessionTitle,
  type ConsoleEntry,
  type FrameworkStateEvidence,
  type InteractionRecord,
  type NetworkEntry,
  type RecordingSession,
} from "../../shared/protocol";
import type { IssueScenePreview } from "../../preview/issue-scene-view";
import { EvidenceReportView } from "../../preview/evidence-report-view";
import { bindWorkspaceResizer } from "../../preview/workspace-resizer";
import { applyI18n, isEn, t } from "../../shared/i18n";
import "../../shared/ui/truncated-text";

type StaticReportData = {
  protocolVersion: 3;
  session: RecordingSession;
  interactions: InteractionRecord[];
  consoleEntries: ConsoleEntry[];
  networkEntries: NetworkEntry[];
  issueScenes: IssueScenePreview[];
  frameworkStates?: FrameworkStateEvidence[];
  hasMedia: boolean;
};

declare global {
  interface Window {
    __WEB_BUG_REPORT_DATA__?: StaticReportData;
    __BUG_LENS_DATA__?: StaticReportData;
  }
}

function tf(key: string, zh: string, en = zh): string {
  const v = t(key);
  return v && v !== key ? v : isEn() ? en : zh;
}

applyI18n();
// 顶层绑定工作区分隔栏拖拽，保证数据缺失或版本异常降级时仍可交互
bindWorkspaceResizer(document);

function loadReportData(): StaticReportData | undefined {
  if (typeof window !== "undefined") {
    if (window.__BUG_LENS_DATA__) return window.__BUG_LENS_DATA__;
    if (window.__WEB_BUG_REPORT_DATA__) return window.__WEB_BUG_REPORT_DATA__;
  }
  const scriptEl = document.getElementById("__BUG_LENS_DATA__");
  if (scriptEl?.textContent) {
    try {
      return JSON.parse(scriptEl.textContent) as StaticReportData;
    } catch {
      // 忽略解析失败
    }
  }
  return undefined;
}

const data = loadReportData();
const meta = document.querySelector<HTMLElement>("#meta")!;

if (!data || data.protocolVersion !== 3) {
  meta.textContent = tf(
    "reportDataMissing",
    "报告数据缺失或版本不兼容，请确认 ZIP 已完整解压。"
  );
  meta.classList.add("report-error");
} else {
  const wrap = <T>(items: T[]) => ({ all: items, included: items });
  const view = new EvidenceReportView(document, {
    mode: "read-only",
    getSnapshot: () => ({
      session: data.session,
      interactions: wrap(data.interactions),
      consoleEntries: wrap(data.consoleEntries),
      networkEntries: wrap(data.networkEntries),
      issueScenes: wrap(data.issueScenes ?? []),
      frameworkStates: data.frameworkStates ?? [],
      hasMedia: data.hasMedia,
    }),
  });

  const quality = document.querySelector<HTMLElement>("#quality-status")!;
  const overall = data.session.quality.overall;
  quality.textContent =
    overall === "complete"
      ? tf("qualityComplete", "证据完整")
      : overall === "partial"
        ? tf("qualityPartial", "证据部分缺失")
        : tf("qualityFailed", "证据采集失败");
  quality.dataset.quality = overall;

  const video = document.querySelector<HTMLVideoElement>("#video")!;
  const videoEmpty = document.querySelector<HTMLElement>("#video-empty")!;
  if (data.hasMedia) {
    const tryPlayVideo = (src: string, fallbackSrc?: string) => {
      video.src = src;
      video.hidden = false;
      videoEmpty.hidden = true;
      video.onerror = () => {
        if (fallbackSrc) {
          tryPlayVideo(fallbackSrc);
        } else {
          video.hidden = true;
          videoEmpty.hidden = false;
          videoEmpty.textContent = tf(
            "videoDecodeFailed",
            "录像文件无法读取，请确认 media 目录下的视频文件已完整解压。"
          );
        }
      };
    };
    tryPlayVideo("media/recording.webm", "media/recording.mp4");
    view.bindPlayer();
  } else {
    videoEmpty.textContent = tf(
      "noVideoPlayback",
      "本报告没有可播放的录像；交互和调试证据仍可查看。"
    );
  }

  document.title = `${getSessionTitle(data.session, "Bug Lens")} - ${tf("offlineReportTitle", "离线报告")}`;
  view.render();
}
