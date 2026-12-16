export const DEFAULT_SLOW_LOAD_DELAY_MS = 220;
export const DEFAULT_ENTRANCE_DURATION_MS = 1200;

export interface WorkspaceEntranceOptions {
  prefersReducedMotion?: () => boolean;
  slowLoadDelayMs?: number;
  entranceDurationMs?: number;
  setTimeout?: (cb: () => void, ms: number) => number;
  clearTimeout?: (id: number) => void;
}

export interface WorkspaceEntranceController {
  enter(options?: { animate?: boolean }): void;
  fail(): void;
  dispose(): void;
}

export function createWorkspaceEntrance(
  root: Document,
  options: WorkspaceEntranceOptions = {}
): WorkspaceEntranceController {
  const prefersReducedMotion =
    options.prefersReducedMotion ??
    (() =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const schedule =
    options.setTimeout ??
    ((callback: () => void, ms: number) =>
      globalThis.setTimeout(callback, ms) as unknown as number);
  const cancel =
    options.clearTimeout ??
    ((id: number) =>
      globalThis.clearTimeout(
        id as unknown as ReturnType<typeof globalThis.setTimeout>
      ));
  const slowLoadDelayMs = options.slowLoadDelayMs ?? DEFAULT_SLOW_LOAD_DELAY_MS;
  const entranceDurationMs =
    options.entranceDurationMs ?? DEFAULT_ENTRANCE_DURATION_MS;

  const tabBox = root.querySelector<HTMLElement>(".zen-tab-box");
  const tabBody = root.querySelector<HTMLElement>(".zen-tab-body");
  const loadBeam = root.querySelector<HTMLElement>("#workspace-load-beam");
  const metrics = root.querySelector<HTMLElement>("#metrics");

  let settled = false;
  let disposed = false;
  let slowLoadTimer: number | undefined;
  let entranceTimer: number | undefined;

  const cancelTimer = (timer: number | undefined): undefined => {
    if (timer !== undefined) cancel(timer);
    return undefined;
  };

  const removeEntranceState = (): void => {
    tabBody?.removeAttribute("data-entrance");
    metrics?.removeAttribute("data-entrance");
  };

  const clearLoadingState = (): void => {
    tabBox?.removeAttribute("data-loading");
    if (loadBeam) loadBeam.hidden = true;
  };

  slowLoadTimer = schedule(() => {
    slowLoadTimer = undefined;
    if (settled || disposed) return;
    tabBox?.setAttribute("data-loading", "slow");
    if (loadBeam) loadBeam.hidden = false;
  }, slowLoadDelayMs);

  return {
    enter({ animate = true } = {}) {
      if (settled || disposed) return;
      settled = true;
      slowLoadTimer = cancelTimer(slowLoadTimer);
      clearLoadingState();

      if (!animate || prefersReducedMotion()) {
        entranceTimer = cancelTimer(entranceTimer);
        removeEntranceState();
        return;
      }

      tabBody?.setAttribute("data-entrance", "entering");
      metrics?.setAttribute("data-entrance", "entering");
      entranceTimer = schedule(() => {
        entranceTimer = undefined;
        if (disposed) return;
        removeEntranceState();
      }, entranceDurationMs);
    },

    fail() {
      if (settled || disposed) return;
      settled = true;
      slowLoadTimer = cancelTimer(slowLoadTimer);
      entranceTimer = cancelTimer(entranceTimer);
      clearLoadingState();
      removeEntranceState();
    },

    dispose() {
      disposed = true;
      settled = true;
      slowLoadTimer = cancelTimer(slowLoadTimer);
      entranceTimer = cancelTimer(entranceTimer);
    },
  };
}
