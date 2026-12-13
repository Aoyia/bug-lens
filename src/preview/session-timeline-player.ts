import type { InteractionRecord, RecordingSession } from "../shared/protocol";
import type { IssueScenePreview } from "./issue-scene-view";
import {
  compileSessionTimeline,
  type CompiledTimeline,
  type SecondaryTabSnapshotView,
} from "../domain/tab-video-coverage";
import { t } from "../shared/i18n";

export type SeekVideoContext = {
  interaction?: InteractionRecord;
  screenshotRecord?: InteractionRecord;
};

export type TimelinePlayerSnapshot = {
  session: RecordingSession;
  interactions: { included: InteractionRecord[] };
  issueScenes?: { included: IssueScenePreview[] };
  hasMedia: boolean;
};

type CachedDom = {
  video: HTMLVideoElement;
  container: HTMLElement | null;
  controls: HTMLElement;
  playBtn: HTMLButtonElement;
  playIcon: HTMLElement;
  pauseIcon: HTMLElement;
  timeText: HTMLElement;
  seekbar: HTMLElement;
  track: HTMLElement;
  fill: HTMLElement;
  thumb: HTMLElement;
  fsBtn: HTMLButtonElement;
  fsIcon: HTMLElement;
  fsExitIcon: HTMLElement;
  skipCheckbox: HTMLInputElement | null;
  hud: HTMLElement | null;
  shotLayer: HTMLDivElement | null;
  shotImg: HTMLImageElement | null;
  shotText: HTMLSpanElement | null;
  backBtn: HTMLButtonElement | null;
  awayBadge: HTMLDivElement | null;
};

const CONTROLS_HTML =
  `<button id="play-pause-btn" class="player-btn" type="button">` +
  `<svg id="play-icon" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>` +
  `<svg id="pause-icon" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" hidden><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>` +
  `</button><div id="video-time-text" class="player-time-text">00:00 / 00:00</div>` +
  `<div id="zen-seekbar-container" class="zen-seekbar-container"><div id="seekbar-track" class="seekbar-track"><div id="seekbar-fill" class="seekbar-fill"></div><div id="seekbar-thumb" class="seekbar-thumb"></div></div></div>` +
  `<button id="fullscreen-btn" class="player-btn" type="button">` +
  `<svg id="fullscreen-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path></svg>` +
  `<svg id="fullscreen-exit-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" hidden><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"></path></svg></button>`;

const formatTime = (sec: number): string =>
  !sec || !isFinite(sec) || sec < 0
    ? "00:00"
    : `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

const viewKey = (v?: SecondaryTabSnapshotView): string =>
  v ? `${v.interactionId ?? ""}|${v.screenshotUrl ?? ""}|${v.url}` : "";

/** 统一会话时钟播放器（预览页与离线报告共用，60fps O(log N) 零分配 + GPU 合成 + 离线 Infinity 兜底）。 */
export class SessionTimelinePlayer {
  private dom: CachedDom | null = null;
  private tl: CompiledTimeline | undefined;
  private tlSnapRef: TimelinePlayerSnapshot | undefined;
  private tlVideoDur = 0;

  private bound = false;
  private isPlaying = false;
  private isDragging = false;
  private wasPlaying = false;
  private trackWidth = 0;
  private sessionTimeSec = 0;
  private lastTickMs = 0;
  private rafId: number | undefined;
  private lastTimeText = "";
  private lastRatio = -1;
  private lastActiveId: string | undefined;
  private curView: SecondaryTabSnapshotView | undefined;
  private curViewKey = "";
  private showVideoForKey: string | undefined;
  private hudTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly root: Document,
    private readonly getSnapshot: () => TimelinePlayerSnapshot | undefined,
    private readonly callbacks?: {
      onOpenImage?: (interactionId: string) => void;
      onActiveInteractionChange?: (interactionId: string | undefined) => void;
    }
  ) {
    this.mountDom();
  }

  private getCompiled(): CompiledTimeline | undefined {
    const snap = this.getSnapshot();
    if (!snap) return undefined;
    const raw = this.dom?.video.duration ?? 0;
    const dur = raw > 0 && isFinite(raw) ? raw : 0;
    if (this.tl && this.tlSnapRef === snap && this.tlVideoDur === dur)
      return this.tl;
    this.tlSnapRef = snap;
    this.tlVideoDur = dur;
    this.tl = compileSessionTimeline(
      snap.session,
      snap.interactions.included,
      snap.issueScenes?.included ?? [],
      dur
    );
    return this.tl;
  }

  /** 离线 WebM 无头信息返回 Infinity 时以编译期权威有效录像时长兜底。 */
  private effectiveVideoSec(tl: CompiledTimeline): number {
    const raw = this.dom?.video.duration ?? 0;
    return raw > 0 && isFinite(raw)
      ? raw
      : this.dom?.video.src
        ? tl.totalVideoSec
        : 0;
  }

  private inActiveVideo(tl: CompiledTimeline, sec: number): boolean {
    const dur = this.effectiveVideoSec(tl);
    if (dur <= 0) return false;
    const epochMs = tl.originMs + sec * 1000;
    return (
      !tl.isPausedAt(epochMs) &&
      tl.toVideoSec(epochMs) < Math.max(0, dur - 0.04)
    );
  }

  private mountDom(): CachedDom | null {
    if (this.dom?.controls.isConnected) return this.dom;
    const video = this.root.querySelector<HTMLVideoElement>("#video");
    const viewport = this.root.querySelector<HTMLElement>(".video-viewport");
    const container =
      video?.closest<HTMLElement>(".zen-video-container") ?? null;
    if (!video || !container) return null;

    let controls = this.root.getElementById("zen-player-controls");
    if (!controls) {
      controls = this.root.createElement("div");
      controls.id = "zen-player-controls";
      controls.className = "zen-player-controls";
      controls.hidden = true;
      controls.innerHTML = CONTROLS_HTML;
      container.appendChild(controls);
    }

    let hud = container.querySelector<HTMLElement>(".zen-video-hud");
    if (!hud) {
      hud = this.root.createElement("div");
      hud.className = "zen-video-hud";
      container.appendChild(hud);
    }

    let shotLayer: HTMLDivElement | null = null;
    let awayBadge: HTMLDivElement | null = null;
    if (viewport) {
      shotLayer = this.root.createElement("div");
      shotLayer.id = "secondary-tab-media-overlay";
      shotLayer.className = "secondary-tab-shot-layer";
      shotLayer.hidden = true;
      shotLayer.innerHTML =
        `<img class="secondary-tab-shot" alt="" />` +
        `<div class="secondary-tab-pill"><span class="secondary-tab-pill-text"></span><button type="button" class="secondary-tab-back-btn"></button></div>`;
      awayBadge = this.root.createElement("div");
      awayBadge.id = "secondary-tab-away-badge";
      awayBadge.className = "secondary-tab-away-badge";
      awayBadge.hidden = true;
      viewport.append(shotLayer, awayBadge);
    }

    const dom: CachedDom = {
      video,
      container,
      controls,
      playBtn: controls.querySelector<HTMLButtonElement>("#play-pause-btn")!,
      playIcon: controls.querySelector<HTMLElement>("#play-icon")!,
      pauseIcon: controls.querySelector<HTMLElement>("#pause-icon")!,
      timeText: controls.querySelector<HTMLElement>("#video-time-text")!,
      seekbar: controls.querySelector<HTMLElement>("#zen-seekbar-container")!,
      track: controls.querySelector<HTMLElement>("#seekbar-track")!,
      fill: controls.querySelector<HTMLElement>("#seekbar-fill")!,
      thumb: controls.querySelector<HTMLElement>("#seekbar-thumb")!,
      fsBtn: controls.querySelector<HTMLButtonElement>("#fullscreen-btn")!,
      fsIcon: controls.querySelector<HTMLElement>("#fullscreen-icon")!,
      fsExitIcon: controls.querySelector<HTMLElement>("#fullscreen-exit-icon")!,
      skipCheckbox: this.root.getElementById(
        "skip-annotation-checkbox"
      ) as HTMLInputElement | null,
      hud,
      shotLayer,
      shotImg: shotLayer?.querySelector(".secondary-tab-shot") ?? null,
      shotText: shotLayer?.querySelector(".secondary-tab-pill-text") ?? null,
      backBtn: shotLayer?.querySelector(".secondary-tab-back-btn") ?? null,
      awayBadge,
    };

    dom.shotImg?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.curView?.interactionId)
        this.callbacks?.onOpenImage?.(this.curView.interactionId);
    });
    dom.backBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!this.curViewKey) return;
      this.showVideoForKey = this.curViewKey;
      this.syncOverlayVisibility();
    });

    this.dom = dom;
    return dom;
  }

  bind(): void {
    const dom = this.mountDom();
    if (!dom) return;
    dom.controls.hidden = false;
    this.trackWidth = dom.track.getBoundingClientRect().width;
    if (this.bound) return this.refresh();
    this.bound = true;

    dom.playBtn.title = t("playPause");
    if (dom.container && !dom.container.hasAttribute("tabindex")) {
      dom.container.setAttribute("tabindex", "0");
    }
    if (dom.skipCheckbox) {
      try {
        const saved = localStorage.getItem("bug_lens_skip_annotation");
        if (saved !== null) dom.skipCheckbox.checked = saved === "true";
        dom.skipCheckbox.addEventListener("change", () => {
          try {
            localStorage.setItem(
              "bug_lens_skip_annotation",
              String(dom.skipCheckbox?.checked)
            );
          } catch {}
        });
      } catch {}
    }

    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => {
        this.trackWidth = dom.track.getBoundingClientRect().width;
        this.lastRatio = -1;
        this.syncUI();
      }).observe(dom.track);
    }

    dom.playBtn.addEventListener("click", () => this.togglePlay(false));
    dom.video.addEventListener("click", () => {
      dom.container?.focus();
      this.togglePlay(true);
    });
    dom.video.addEventListener("dblclick", () => this.toggleFullscreen(true));
    const onMeta = () => {
      this.tl = undefined;
      this.renderYellowSegments();
      this.syncUI();
    };
    dom.video.addEventListener("loadedmetadata", onMeta);
    dom.video.addEventListener("durationchange", onMeta);

    const seekByPointer = (e: PointerEvent) => {
      const tl = this.getCompiled();
      if (!tl || tl.totalDurationSec <= 0) return;
      const rect = dom.seekbar.getBoundingClientRect();
      this.trackWidth = dom.track.getBoundingClientRect().width || rect.width;
      const ratio =
        rect.width > 0
          ? Math.max(0, Math.min(rect.width, e.clientX - rect.left)) /
            rect.width
          : 0;
      this.setSessionTime(ratio * tl.totalDurationSec, {
        syncVideo: true,
        resetOverride: true,
      });
    };
    dom.seekbar.addEventListener("pointerdown", (e: PointerEvent) => {
      const tl = this.getCompiled();
      if (!tl || tl.totalDurationSec <= 0) return;
      this.isDragging = true;
      this.wasPlaying = this.isPlaying;
      this.pause();
      dom.seekbar.setPointerCapture?.(e.pointerId);
      dom.thumb.classList.add("is-dragging");
      dom.seekbar.classList.add("is-dragging");
      seekByPointer(e);
    });
    dom.seekbar.addEventListener("pointermove", (e: PointerEvent) => {
      if (!this.isDragging) return;
      e.preventDefault();
      seekByPointer(e);
    });
    const endDrag = (e: PointerEvent) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      dom.seekbar.releasePointerCapture?.(e.pointerId);
      dom.thumb.classList.remove("is-dragging");
      dom.seekbar.classList.remove("is-dragging");
      if (this.wasPlaying) this.play();
    };
    dom.seekbar.addEventListener("pointerup", endDrag);
    dom.seekbar.addEventListener("pointercancel", endDrag);

    dom.fsBtn.addEventListener("click", () => this.toggleFullscreen(false));
    this.root.addEventListener("fullscreenchange", () =>
      this.syncFullscreenUI()
    );

    window.addEventListener("keydown", (e: KeyboardEvent) => {
      const active = this.root.activeElement as HTMLElement | null;
      if (
        active &&
        (/INPUT|TEXTAREA|SELECT/.test(active.tagName) ||
          active.isContentEditable)
      )
        return;
      if (
        !dom.container ||
        (dom.container !== active && !dom.container.contains(active))
      )
        return;
      if (e.code === "Space") {
        e.preventDefault();
        this.togglePlay(true);
      } else if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
        e.preventDefault();
        const delta = e.shiftKey ? 1 : 5;
        const step = e.code === "ArrowLeft" ? -delta : delta;
        const total = this.getCompiled()?.totalDurationSec ?? 0;
        this.setSessionTime(
          Math.max(0, Math.min(total, this.sessionTimeSec + step)),
          { syncVideo: true, resetOverride: true }
        );
        this.showHud(step > 0 ? `» +${delta}s` : `« -${delta}s`);
      }
    });

    this.syncPlayIcons();
    this.syncFullscreenUI();
    this.renderYellowSegments();
    this.syncUI();
  }

  seekToEpoch(timestampMs: number, context?: SeekVideoContext): void {
    const tl = this.getCompiled();
    if (!tl) return;
    const sec = Math.max(
      0,
      Math.min(
        tl.totalDurationSec || Number.MAX_SAFE_INTEGER,
        (timestampMs - tl.originMs) / 1000
      )
    );
    this.pause();
    this.setSessionTime(sec, { syncVideo: true, context, resetOverride: true });
  }

  refresh(): void {
    this.tl = undefined;
    if (this.dom) this.dom.playBtn.title = t("playPause");
    if (this.curView) {
      this.renderOverlayContent(this.curView);
      this.syncOverlayVisibility();
    }
    this.syncFullscreenUI();
    this.renderYellowSegments();
    this.syncUI();
  }

  play(): void {
    const tl = this.getCompiled();
    if (!tl || tl.totalDurationSec <= 0) return;
    if (this.sessionTimeSec >= tl.totalDurationSec - 0.05) {
      this.setSessionTime(0, { syncVideo: true, resetOverride: true });
    }
    this.isPlaying = true;
    this.lastTickMs = performance.now();
    this.syncPlayIcons();
    this.syncMediaPlayback(tl);
    if (this.rafId == null) this.rafId = requestAnimationFrame(this.onTick);
  }

  pause(): void {
    this.isPlaying = false;
    if (this.rafId != null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = undefined;
    }
    if (this.dom && !this.dom.video.paused) this.dom.video.pause();
    this.syncPlayIcons();
    this.syncUI();
  }

  private readonly onTick = (): void => {
    if (!this.isPlaying || this.isDragging) {
      this.rafId = undefined;
      return;
    }
    const tl = this.getCompiled();
    if (!tl || tl.totalDurationSec <= 0) return this.pause();

    const now = performance.now();
    const dt = Math.max(0, (now - this.lastTickMs) / 1000);
    this.lastTickMs = now;

    const video = this.dom?.video;
    let nextSec = this.sessionTimeSec + dt;
    if (
      video &&
      !video.paused &&
      !video.ended &&
      this.inActiveVideo(tl, this.sessionTimeSec)
    ) {
      const epochMs = tl.originMs + this.sessionTimeSec * 1000;
      const nextPause = tl.nextPauseStartAfter(epochMs);
      if (
        nextPause != null &&
        video.currentTime >= tl.toVideoSec(nextPause) - 0.03
      ) {
        video.pause();
        nextSec = (nextPause - tl.originMs) / 1000 + dt;
      } else {
        nextSec = Math.max(
          this.sessionTimeSec,
          (tl.toEpochMs(video.currentTime || 0) - tl.originMs) / 1000
        );
      }
    }

    if (this.dom?.skipCheckbox?.checked && tl.skipIntervals.length) {
      for (const { startSec, endSec } of tl.skipIntervals) {
        if (nextSec >= startSec && nextSec < endSec - 0.1) {
          if (video)
            video.currentTime = tl.toVideoSec(tl.originMs + endSec * 1000);
          nextSec = endSec;
          break;
        }
      }
    }

    if (nextSec >= tl.totalDurationSec) {
      this.setSessionTime(tl.totalDurationSec, { syncVideo: true });
      return this.pause();
    }

    this.setSessionTime(nextSec, { syncVideo: false });
    this.syncMediaPlayback(tl);
    this.rafId = requestAnimationFrame(this.onTick);
  };

  private togglePlay(withHud: boolean): void {
    if (this.isPlaying) {
      this.pause();
      if (withHud) this.showHud(t("hudPause"));
    } else {
      this.play();
      if (withHud) this.showHud(t("hudPlay"));
    }
  }

  private setSessionTime(
    sec: number,
    opts?: {
      syncVideo?: boolean;
      context?: SeekVideoContext;
      resetOverride?: boolean;
    }
  ): void {
    const tl = this.getCompiled();
    const total = tl?.totalDurationSec ?? 0;
    this.sessionTimeSec = Math.max(0, total > 0 ? Math.min(total, sec) : sec);
    this.lastTickMs = performance.now();

    if (tl) {
      const epochMs = tl.originMs + this.sessionTimeSec * 1000;
      if (opts?.syncVideo && this.dom) {
        const dur = this.effectiveVideoSec(tl);
        const mapped = tl.toVideoSec(epochMs);
        const target = dur > 0 ? Math.min(dur, mapped) : mapped;
        if (Math.abs((this.dom.video.currentTime || 0) - target) > 0.03) {
          this.dom.video.currentTime = target;
        }
      }
      if (opts?.resetOverride) this.showVideoForKey = undefined;
      if (tl.hasSecondaryTabs || opts?.context?.interaction) {
        const view = tl.secondaryViewAt(
          epochMs,
          opts?.context?.interaction ? opts.context : undefined
        );
        const nextKey = viewKey(view);
        this.curView = view;
        if (!view) {
          this.curViewKey = "";
          this.showVideoForKey = undefined;
        } else if (nextKey !== this.curViewKey) {
          if (this.showVideoForKey && this.showVideoForKey !== nextKey)
            this.showVideoForKey = undefined;
          this.curViewKey = nextKey;
          this.renderOverlayContent(view);
        }
        this.syncOverlayVisibility();
      } else if (this.curView) {
        this.curView = undefined;
        this.curViewKey = "";
        this.syncOverlayVisibility();
      }

      const nextId =
        opts?.context?.interaction?.id ?? tl.activeInteractionIdAt(epochMs);
      if (nextId !== this.lastActiveId) {
        this.lastActiveId = nextId;
        this.callbacks?.onActiveInteractionChange?.(nextId);
      }
    }
    this.syncUI();
  }

  private syncMediaPlayback(tl: CompiledTimeline): void {
    const video = this.dom?.video;
    if (!video) return;
    if (this.inActiveVideo(tl, this.sessionTimeSec)) {
      const target = tl.toVideoSec(tl.originMs + this.sessionTimeSec * 1000);
      if (Math.abs((video.currentTime || 0) - target) > 0.25)
        video.currentTime = target;
      if (video.paused && !video.ended)
        void video.play().catch(() => undefined);
    } else if (!video.paused) {
      video.pause();
    }
  }

  private renderYellowSegments(): void {
    const tl = this.getCompiled();
    const track = this.dom?.track;
    if (!track || !tl || tl.totalDurationSec <= 0) return;
    track
      .querySelectorAll(".seekbar-yellow-segment")
      .forEach((el) => el.remove());
    tl.skipIntervals.forEach(({ startSec, endSec }, i) => {
      const end = Math.min(tl.totalDurationSec, endSec);
      if (end <= startSec) return;
      const el = this.root.createElement("div");
      el.className = "seekbar-yellow-segment";
      el.style.left = `${(startSec / tl.totalDurationSec) * 100}%`;
      el.style.width = `${Math.max(0.5, ((end - startSec) / tl.totalDurationSec) * 100)}%`;
      el.title = t("seekbarSegmentTitle", [
        String(i + 1),
        startSec.toFixed(1),
        end.toFixed(1),
      ]);
      track.appendChild(el);
    });
  }

  private syncUI(): void {
    const dom = this.dom;
    if (!dom) return;
    const total = this.getCompiled()?.totalDurationSec ?? 0;
    const text = `${formatTime(this.sessionTimeSec)} / ${formatTime(total)}`;
    if (text !== this.lastTimeText) {
      this.lastTimeText = text;
      dom.timeText.textContent = text;
    }
    const ratio =
      total > 0 ? Math.max(0, Math.min(1, this.sessionTimeSec / total)) : 0;
    if (Math.abs(ratio - this.lastRatio) < 0.0002) return;
    this.lastRatio = ratio;
    dom.fill.style.transform = `scaleX(${ratio})`;
    if (this.trackWidth > 0) {
      dom.thumb.style.left = "0px";
      dom.thumb.style.translate = `${this.trackWidth * ratio}px 0`;
    } else {
      dom.thumb.style.translate = "";
      dom.thumb.style.left = `${ratio * 100}%`;
    }
  }

  private renderOverlayContent(v: SecondaryTabSnapshotView): void {
    const dom = this.dom;
    if (!dom) return;
    const label = v.title || v.url || "";
    if (dom.shotText) {
      dom.shotText.textContent = t("otherTabShotNotice");
      dom.shotText.title = label;
    }
    if (dom.backBtn) dom.backBtn.textContent = t("backToRecording");
    if (dom.shotImg) {
      if (v.screenshotUrl) {
        dom.shotImg.src = v.screenshotUrl;
        dom.shotImg.alt = label;
        dom.shotImg.title = v.interactionId ? t("clickToZoomSnapshot") : "";
      } else {
        dom.shotImg.removeAttribute("src");
      }
    }
    if (dom.awayBadge) {
      dom.awayBadge.textContent = t("awayFromRecordedTab");
      dom.awayBadge.title = label;
    }
  }

  private syncOverlayVisibility(): void {
    const dom = this.dom;
    if (!dom?.shotLayer || !dom.awayBadge) return;
    if (!this.curView) {
      dom.shotLayer.hidden = true;
      dom.awayBadge.hidden = true;
      return;
    }
    const showShot =
      Boolean(this.curView.screenshotUrl) &&
      this.showVideoForKey !== this.curViewKey;
    dom.shotLayer.hidden = !showShot;
    dom.awayBadge.hidden = showShot;
  }

  private syncPlayIcons(): void {
    const dom = this.dom;
    if (!dom) return;
    // SVGElement 没有 hidden 属性，必须通过 attribute 切换
    dom.playIcon.toggleAttribute("hidden", this.isPlaying);
    dom.pauseIcon.toggleAttribute("hidden", !this.isPlaying);
    dom.thumb.classList.toggle("is-playing", this.isPlaying);
  }

  private showHud(text: string): void {
    const hud = this.dom?.hud;
    if (!hud) return;
    hud.textContent = text;
    hud.classList.add("is-visible");
    if (this.hudTimer) clearTimeout(this.hudTimer);
    this.hudTimer = setTimeout(() => hud.classList.remove("is-visible"), 800);
  }

  private toggleFullscreen(withHud: boolean): void {
    if (!this.root.fullscreenElement) {
      void this.dom?.container?.requestFullscreen().catch(() => undefined);
      if (withHud) this.showHud(t("hudFullscreen"));
    } else {
      void this.root.exitFullscreen().catch(() => undefined);
      if (withHud) this.showHud(t("hudExitFullscreen"));
    }
  }

  private syncFullscreenUI(): void {
    const dom = this.dom;
    if (!dom) return;
    const isFs = Boolean(this.root.fullscreenElement);
    dom.fsIcon.toggleAttribute("hidden", isFs);
    dom.fsExitIcon.toggleAttribute("hidden", !isFs);
    dom.fsBtn.classList.toggle("active", isFs);
    dom.fsBtn.title = isFs
      ? t("exitFullscreenEsc")
      : t("enterFullscreenDblclick");
  }
}
