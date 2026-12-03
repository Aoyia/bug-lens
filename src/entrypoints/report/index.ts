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
import {
  DEFAULT_THEME,
  THEME_IDS,
  normalizeTheme,
  type ThemeId,
} from "../../shared/theme";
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

function translateWithFallback(
  key: string,
  zhFallback: string,
  enFallback: string
): string {
  const translated = t(key);
  if (translated && translated !== key) {
    return translated;
  }
  return isEn() ? enFallback : zhFallback;
}

function getNextReportTheme(current: ThemeId): ThemeId {
  const index = THEME_IDS.indexOf(current);
  return THEME_IDS[(index + 1) % THEME_IDS.length];
}

function getReportThemeLabel(theme: ThemeId): string {
  switch (theme) {
    case "sunset":
      return translateWithFallback(
        "reportThemeSwitchToSunset",
        "落日柔雾",
        "Sunset Mist"
      );
    case "neko":
      return translateWithFallback("reportThemeSwitchToNeko", "猫猫", "Neko");
    case "classic":
    default:
      return translateWithFallback(
        "reportThemeSwitchToClassic",
        "经典瓷白",
        "Classic"
      );
  }
}

function bindReportThemeToggle(): void {
  const toggleBtn = document.querySelector<HTMLButtonElement>(
    "#report-theme-toggle"
  );
  if (!toggleBtn) return;

  const syncState = () => {
    const current = normalizeTheme(
      document.documentElement.getAttribute("data-theme")
    );
    const next = getNextReportTheme(current);
    toggleBtn.textContent = getReportThemeLabel(next);
    toggleBtn.dataset.theme = current;
    toggleBtn.dataset.nextTheme = next;
    toggleBtn.title = translateWithFallback(
      "reportThemeToggleTitle",
      "切换报告外观皮肤",
      "Toggle report visual theme"
    );
    toggleBtn.setAttribute("aria-pressed", String(current !== DEFAULT_THEME));
  };

  syncState();
  toggleBtn.addEventListener("click", () => {
    const current = normalizeTheme(
      document.documentElement.getAttribute("data-theme")
    );
    const next = getNextReportTheme(current);
    if (next === DEFAULT_THEME) {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", next);
    }
    syncState();
  });
}

// 自动翻译离线 HTML DOM 节点
applyI18n();
bindReportThemeToggle();
// 顶层绑定工作区分隔栏拖拽，保证数据缺失或版本异常降级时仍可交互
bindWorkspaceResizer(document);

function loadReportData(): StaticReportData | undefined {
  if (typeof window !== "undefined") {
    if (window.__BUG_LENS_DATA__) {
      return window.__BUG_LENS_DATA__;
    }
    if (window.__WEB_BUG_REPORT_DATA__) {
      return window.__WEB_BUG_REPORT_DATA__;
    }
  }
  const scriptEl = document.getElementById("__BUG_LENS_DATA__");
  if (scriptEl && scriptEl.textContent) {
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
  meta.textContent =
    t("reportDataMissing", undefined) ||
    "报告数据缺失或版本不兼容，请确认 ZIP 已完整解压。";
  meta.classList.add("report-error");
} else {
  const view = new EvidenceReportView(document, {
    mode: "read-only",
    getSnapshot: () => ({
      session: data.session,
      interactions: { all: data.interactions, included: data.interactions },
      consoleEntries: {
        all: data.consoleEntries,
        included: data.consoleEntries,
      },
      networkEntries: {
        all: data.networkEntries,
        included: data.networkEntries,
      },
      issueScenes: {
        all: data.issueScenes ?? [],
        included: data.issueScenes ?? [],
      },
      frameworkStates: data.frameworkStates ?? [],
      hasMedia: data.hasMedia,
    }),
  });

  const quality = document.querySelector<HTMLElement>("#quality-status")!;
  quality.textContent =
    data.session.quality.overall === "complete"
      ? t("qualityComplete") !== "qualityComplete"
        ? t("qualityComplete")
        : "证据完整"
      : data.session.quality.overall === "partial"
        ? t("qualityPartial") !== "qualityPartial"
          ? t("qualityPartial")
          : "证据部分缺失"
        : t("qualityFailed") !== "qualityFailed"
          ? t("qualityFailed")
          : "证据采集失败";
  quality.dataset.quality = data.session.quality.overall;

  const video = document.querySelector<HTMLVideoElement>("#video")!;
  const videoEmpty = document.querySelector<HTMLElement>("#video-empty")!;
  if (data.hasMedia) {
    // 优先尝试流式断点高容错的 webm，若不存在则回退至 mp4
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
          videoEmpty.textContent =
            t("videoDecodeFailed") !== "videoDecodeFailed"
              ? t("videoDecodeFailed")
              : "录像文件无法读取，请确认 media 目录下的视频文件已完整解压。";
        }
      };
    };
    tryPlayVideo("media/recording.webm", "media/recording.mp4");
  } else {
    videoEmpty.textContent =
      t("noVideoPlayback") !== "noVideoPlayback"
        ? t("noVideoPlayback")
        : "本报告没有可播放的录像；交互和调试证据仍可查看。";
  }

  const suffix =
    t("offlineReportTitle") !== "offlineReportTitle"
      ? t("offlineReportTitle")
      : "离线报告";
  document.title = `${getSessionTitle(data.session, "Bug Lens")} - ${suffix}`;
  view.render();
}
