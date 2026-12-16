export const SAVING_LABEL_SWEEP_START_DELAY_MS = 600;
export const SAVING_LABEL_SWEEP_DURATION_MS = 1000;
export const SAVING_LABEL_SWEEP_INTERVAL_MS = 4000;
export const SAVING_LABEL_BASE_ALPHA = 0.5;

export interface SavingLabelSegment {
  text: string;
  width: number;
}

export interface SavingLabelShimmerHooks {
  onPaint: (alphas: readonly number[] | null) => void;
  prefersReducedMotion?: () => boolean;
  now?: () => number;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
}

const WIDE_GRAPHEME_RE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}]/u;

interface SegmenterLike {
  segment(input: string): Iterable<{ segment: string }>;
}

type SegmenterConstructor = new (
  locale: string,
  options: { granularity: "grapheme" }
) => SegmenterLike;

const SegmenterCtor = (Intl as unknown as { Segmenter?: SegmenterConstructor })
  .Segmenter;
const labelSegmenter = SegmenterCtor
  ? new SegmenterCtor("zh", { granularity: "grapheme" })
  : null;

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

const graphemeWidth = (grapheme: string): number =>
  WIDE_GRAPHEME_RE.test(grapheme) ? 2 : 1;

export function segmentSavingLabel(text: string): SavingLabelSegment[] {
  if (!text) return [];
  const graphemes = labelSegmenter
    ? Array.from(labelSegmenter.segment(text), (part) => part.segment)
    : Array.from(text);
  return graphemes.map((grapheme) => ({
    text: grapheme,
    width: graphemeWidth(grapheme),
  }));
}

/**
 * Codex TUI summary shimmer: a whole-grapheme cosine band.
 * 600ms settle, 1s sweep, 3s rest, with a band at least six columns wide.
 */
export function computeSavingLabelAlphas(
  text: string,
  elapsedMs: number
): number[] {
  const segments = segmentSavingLabel(text);
  if (segments.length === 0) return [];

  const width = Math.max(
    segments.reduce((sum, segment) => sum + segment.width, 0),
    1
  );
  const halfWidth = Math.max(width * 0.1, 3);
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const sweepElapsed = Math.max(0, elapsed - SAVING_LABEL_SWEEP_START_DELAY_MS);
  const sweep = Math.min(
    sweepElapsed % SAVING_LABEL_SWEEP_INTERVAL_MS,
    SAVING_LABEL_SWEEP_DURATION_MS
  );
  const position =
    (sweep / SAVING_LABEL_SWEEP_DURATION_MS) * (width + halfWidth * 2) -
    halfWidth;

  let column = 0;
  return segments.map((segment) => {
    const center = column + segment.width / 2;
    column += segment.width;
    const distance = Math.min(Math.abs(center - position) / halfWidth, 1);
    const intensity = 0.5 * (1 + Math.cos(Math.PI * distance));
    return SAVING_LABEL_BASE_ALPHA + (1 - SAVING_LABEL_BASE_ALPHA) * intensity;
  });
}

export class SavingLabelShimmer {
  private readonly hooks: SavingLabelShimmerHooks;
  private readonly now: () => number;
  private readonly requestFrame: (callback: FrameRequestCallback) => number;
  private readonly cancelFrame: (id: number) => void;
  private active = false;
  private frameId?: number;
  private text = "";
  private startMs = 0;

  constructor(hooks: SavingLabelShimmerHooks) {
    this.hooks = hooks;
    this.now = hooks.now ?? getNow;
    this.requestFrame = hooks.requestFrame ?? defaultRequestFrame;
    this.cancelFrame = hooks.cancelFrame ?? defaultCancelFrame;
  }

  setText(text: string): void {
    this.text = text;
    this.startMs = this.now();
    if (this.prefersReducedMotion()) {
      this.hooks.onPaint(null);
      return;
    }
    this.paint();
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.startMs = this.now();
    if (this.prefersReducedMotion()) {
      this.hooks.onPaint(null);
      return;
    }
    this.paint();
    this.scheduleFrame();
  }

  stop(): void {
    this.active = false;
    if (this.frameId !== undefined) {
      this.cancelFrame(this.frameId);
      this.frameId = undefined;
    }
    this.hooks.onPaint(null);
  }

  private paint(): void {
    this.hooks.onPaint(
      computeSavingLabelAlphas(this.text, this.now() - this.startMs)
    );
  }

  private scheduleFrame(): void {
    if (!this.active || this.frameId !== undefined) return;
    this.frameId = this.requestFrame(() => {
      this.frameId = undefined;
      if (!this.active) return;
      if (this.prefersReducedMotion()) {
        this.stop();
        return;
      }
      this.paint();
      this.scheduleFrame();
    });
  }

  private prefersReducedMotion(): boolean {
    try {
      return Boolean(this.hooks.prefersReducedMotion?.());
    } catch {
      return false;
    }
  }
}
