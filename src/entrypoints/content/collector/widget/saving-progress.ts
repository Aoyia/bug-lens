import type { ExportProgressPhase } from "../../../../shared/protocol";

const PHASE_CEILINGS: Record<ExportProgressPhase, number> = {
  finalizing: 26,
  assembling: 54,
  packing: 86,
  downloading: 96,
  done: 100,
};

const PHASE_ORDER: Record<ExportProgressPhase, number> = {
  finalizing: 0,
  assembling: 1,
  packing: 2,
  downloading: 3,
  done: 4,
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(min, value), max);

const getNow = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

const getWindow = (): (Window & typeof globalThis) | undefined =>
  typeof window !== "undefined" ? window : undefined;

const defaultRequestFrame = (callback: FrameRequestCallback): number => {
  const win = getWindow();
  if (win && typeof win.requestAnimationFrame === "function") {
    return win.requestAnimationFrame(callback);
  }
  if (win && typeof win.setTimeout === "function") {
    return win.setTimeout(() => callback(getNow()), 16);
  }
  return 0;
};

const defaultCancelFrame = (id: number): void => {
  const win = getWindow();
  if (win && typeof win.cancelAnimationFrame === "function") {
    win.cancelAnimationFrame(id);
    return;
  }
  win?.clearTimeout(id);
};

const defaultSetTimer = (callback: () => void, ms: number): number => {
  const win = getWindow();
  if (win && typeof win.setTimeout === "function") {
    return win.setTimeout(callback, ms);
  }
  return 0;
};

const defaultClearTimer = (id: number): void => {
  getWindow()?.clearTimeout(id);
};

export interface SavingProgressHooks {
  onRender(percent: number, phase: ExportProgressPhase): void;
  prefersReducedMotion?: () => boolean;
  now?: () => number;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
  setTimer?: (cb: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

/**
 * 将离散的导出进度事件平滑成单调递增的视觉进度。
 * 控制器不直接触碰 DOM，所有渲染都通过 hook 完成，便于独立测试和复用。
 */
export class SavingProgressController {
  private readonly hooks: SavingProgressHooks;
  private readonly now: () => number;
  private readonly requestFrame: (cb: FrameRequestCallback) => number;
  private readonly cancelFrame: (id: number) => void;
  private readonly setTimer: (cb: () => void, ms: number) => number;
  private readonly clearTimer: (id: number) => void;

  private displayed = 0;
  private target = 0;
  private phase: ExportProgressPhase = "finalizing";
  private active = false;
  private frameId?: number;
  private holdTimerId?: number;
  private holdResolve?: () => void;
  private lastTickMs = 0;
  private lastRenderedValue = -1;
  private lastRenderedPhase?: ExportProgressPhase;

  constructor(hooks: SavingProgressHooks) {
    this.hooks = hooks;
    this.now = hooks.now ?? getNow;
    this.requestFrame = hooks.requestFrame ?? defaultRequestFrame;
    this.cancelFrame = hooks.cancelFrame ?? defaultCancelFrame;
    this.setTimer = hooks.setTimer ?? defaultSetTimer;
    this.clearTimer = hooks.clearTimer ?? defaultClearTimer;
  }

  start(
    initialPhase: ExportProgressPhase = "finalizing",
    initialPercent = 12
  ): void {
    this.cancelAnimation();
    this.settleHold();
    this.phase = initialPhase;
    this.displayed = clamp(initialPercent, 0, 100);
    this.target = this.displayed;
    this.active = true;
    this.lastTickMs = this.now();
    this.lastRenderedValue = -1;
    this.lastRenderedPhase = undefined;
    this.render(true);

    if (!this.prefersReducedMotion()) this.scheduleFrame();
  }

  advance(phase: ExportProgressPhase, percent: number): void {
    if (!this.active || !Number.isFinite(percent)) return;
    const clamped = clamp(percent, 0, 100);
    this.target = Math.max(this.target, clamped);

    if (PHASE_ORDER[phase] >= PHASE_ORDER[this.phase]) {
      this.phase = phase;
    }

    if (this.phase === "done") {
      this.target = 100;
      this.displayed = 100;
      this.cancelAnimation();
      this.render(true);
      return;
    }

    if (this.prefersReducedMotion()) {
      this.displayed = this.target;
      this.render(true);
      return;
    }

    this.render();
    this.scheduleFrame();
  }

  complete(holdMs = 380): Promise<void> {
    this.cancelAnimation();
    this.settleHold();

    this.phase = "done";
    this.target = 100;
    this.displayed = 100;
    this.active = true;
    this.render(true);

    const hidden = typeof document !== "undefined" && Boolean(document.hidden);
    if (holdMs <= 0 || hidden) return Promise.resolve();

    return new Promise<void>((resolve) => {
      this.holdResolve = resolve;
      this.holdTimerId = this.setTimer(() => {
        this.holdTimerId = undefined;
        this.resolveHold();
      }, holdMs);
    });
  }

  stop(): void {
    this.active = false;
    this.cancelAnimation();
    this.settleHold();
  }

  getDisplayedPercent(): number {
    return this.displayed;
  }

  getPhase(): ExportProgressPhase {
    return this.phase;
  }

  private prefersReducedMotion(): boolean {
    try {
      return Boolean(this.hooks.prefersReducedMotion?.());
    } catch {
      return false;
    }
  }

  private scheduleFrame(): void {
    if (!this.active || this.frameId !== undefined) return;
    this.frameId = this.requestFrame(() => {
      this.frameId = undefined;
      if (!this.active) return;
      this.tick();
      this.scheduleFrame();
    });
  }

  private tick(): void {
    const current = this.now();
    const dtMs = clamp(current - this.lastTickMs, 0, 100);
    this.lastTickMs = current;

    if (this.displayed < this.target) {
      const damped =
        this.displayed +
        (this.target - this.displayed) * (1 - Math.exp(-dtMs / 140));
      this.displayed =
        Math.abs(this.target - damped) < 0.15 ? this.target : damped;
    }

    if (this.phase !== "done") {
      const ceiling = PHASE_CEILINGS[this.phase];
      if (this.displayed < ceiling) {
        this.displayed = Math.min(
          ceiling,
          this.displayed + (ceiling - this.displayed) * (dtMs / 4500)
        );
      }
    }

    this.render();
  }

  private render(force = false): void {
    const rounded = Math.round(this.displayed);
    const phaseChanged = this.lastRenderedPhase !== this.phase;
    const changedEnough =
      force ||
      rounded !== Math.round(this.lastRenderedValue) ||
      Math.abs(this.displayed - this.lastRenderedValue) >= 0.25;
    if (!changedEnough && !phaseChanged) return;

    this.lastRenderedValue = this.displayed;
    this.lastRenderedPhase = this.phase;
    this.hooks.onRender(rounded, this.phase);
  }

  private cancelAnimation(): void {
    if (this.frameId === undefined) return;
    this.cancelFrame(this.frameId);
    this.frameId = undefined;
  }

  private settleHold(): void {
    if (this.holdTimerId !== undefined) {
      this.clearTimer(this.holdTimerId);
      this.holdTimerId = undefined;
    }
    this.resolveHold();
  }

  private resolveHold(): void {
    const resolve = this.holdResolve;
    this.holdResolve = undefined;
    resolve?.();
  }
}
