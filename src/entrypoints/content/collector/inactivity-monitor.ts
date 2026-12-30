import {
  DEFAULT_IDLE_PAUSE_TIMEOUT_MS,
  normalizeIdlePauseTimeoutMs,
} from "../../../shared/recording-defaults";

export type InactivityCallbacks = {
  onPause(): void;
  onResume(): void;
  isBlocked(): boolean;
};

export class InactivityMonitor {
  private timeoutMs: number;
  private readonly REMOTE_RESUME_POINTER_DISTANCE_PX = 4;
  private lastActivityTime = Date.now();
  private _isIdlePaused = false;
  private _isRemoteIdlePaused = false;
  private remotePausePointerAnchor: { x: number; y: number } | undefined;
  private checkInterval: number | undefined;
  private listenersAttached = false;
  private visibilityAttached = false;
  private accumulatedPausedMs = 0;
  private pauseStartMs: number | undefined;
  private readonly events = [
    "pointermove",
    "pointerdown",
    "keydown",
    "scroll",
    "wheel",
    "touchstart",
  ];

  constructor(
    private readonly callbacks: InactivityCallbacks,
    timeoutMs: number = DEFAULT_IDLE_PAUSE_TIMEOUT_MS
  ) {
    this.timeoutMs = normalizeIdlePauseTimeoutMs(timeoutMs);
  }

  private isManualPaused = false;

  get isIdlePaused(): boolean {
    return this._isIdlePaused || this.isManualPaused;
  }

  getPausedDurationMs(): number {
    let currentPause = 0;
    if (this.isIdlePaused && this.pauseStartMs !== undefined) {
      currentPause = Date.now() - this.pauseStartMs;
    }
    return this.accumulatedPausedMs + currentPause;
  }

  start(timeoutMs?: number): void {
    if (timeoutMs !== undefined) {
      this.timeoutMs = normalizeIdlePauseTimeoutMs(timeoutMs, this.timeoutMs);
    }
    this.stop();
    this.lastActivityTime = Date.now();
    this._isIdlePaused = false;
    this._isRemoteIdlePaused = false;
    this.remotePausePointerAnchor = undefined;
    this.accumulatedPausedMs = 0;
    this.pauseStartMs = undefined;

    if (!this.listenersAttached) {
      this.events.forEach((type) => {
        window.addEventListener(type, this.handleActivity, {
          capture: true,
          passive: true,
        });
      });
      this.listenersAttached = true;
    }

    if (!this.visibilityAttached && typeof document !== "undefined") {
      document.addEventListener(
        "visibilitychange",
        this.handleVisibilityChange
      );
      this.visibilityAttached = true;
    }

    if (this.timeoutMs > 0) {
      this.checkInterval = window.setInterval(() => {
        if (this.callbacks.isBlocked()) return;
        if (
          typeof document !== "undefined" &&
          document.visibilityState === "hidden"
        ) {
          return;
        }
        if (
          !this._isIdlePaused &&
          !this._isRemoteIdlePaused &&
          Date.now() - this.lastActivityTime >= this.timeoutMs
        ) {
          this._isIdlePaused = true;
          this.pauseStartMs = Date.now();
          this.callbacks.onPause();
        }
      }, 2_000);
    }
  }

  toggleManualPause(): boolean {
    if (this.isManualPaused) {
      this.isManualPaused = false;
      this._isIdlePaused = false;
      if (this.pauseStartMs !== undefined) {
        this.accumulatedPausedMs += Date.now() - this.pauseStartMs;
        this.pauseStartMs = undefined;
      }
      this.callbacks.onResume();
      return false;
    } else {
      const now = Date.now();
      if (this._isIdlePaused && this.pauseStartMs !== undefined) {
        this.accumulatedPausedMs += now - this.pauseStartMs;
      }
      this.isManualPaused = true;
      this._isIdlePaused = false;
      this.pauseStartMs = now;
      this.callbacks.onPause();
      return true;
    }
  }

  /**
   * 显式恢复录制：无论当前处于闲置自动暂停还是手动暂停，都回到录制状态。
   * 用于「继续」按钮，避免与 handleActivity 的自动恢复产生竞态
   * （用户点「继续」时若因鼠标移动已自动恢复，取反逻辑会误判为再次暂停）。
   */
  resume(): void {
    const wasPaused = this._isIdlePaused || this.isManualPaused;
    this._isIdlePaused = false;
    this.isManualPaused = false;
    this.remotePausePointerAnchor = undefined;
    const now = Date.now();
    this.lastActivityTime = now;
    if (wasPaused) {
      if (this.pauseStartMs !== undefined) {
        this.accumulatedPausedMs += now - this.pauseStartMs;
        this.pauseStartMs = undefined;
      }
      this.callbacks.onResume();
    }
  }

  stop(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = undefined;
    }
    if (this.listenersAttached) {
      this.events.forEach((type) => {
        window.removeEventListener(type, this.handleActivity, true);
      });
      this.listenersAttached = false;
    }
    if (this.visibilityAttached && typeof document !== "undefined") {
      document.removeEventListener(
        "visibilitychange",
        this.handleVisibilityChange
      );
      this.visibilityAttached = false;
    }
    this._isIdlePaused = false;
    this._isRemoteIdlePaused = false;
    this.remotePausePointerAnchor = undefined;
    this.isManualPaused = false;
    this.accumulatedPausedMs = 0;
    this.pauseStartMs = undefined;
  }

  /**
   * 同步来自 Background 广播的全局暂停态：
   * - 远端恢复（false）：静默复位本地闲置态，不重复触发 onResume；
   * - 远端暂停（true）：标记 _isRemoteIdlePaused，确保用户切回本 Tab 交互时可自动唤醒全局会话。
   */
  syncRemotePauseState(isPaused: boolean): void {
    if (this.isManualPaused) return;
    const now = Date.now();
    if (!isPaused) {
      if (this._isIdlePaused && this.pauseStartMs !== undefined) {
        this.accumulatedPausedMs += Math.max(0, now - this.pauseStartMs);
      }
      this._isIdlePaused = false;
      this._isRemoteIdlePaused = false;
      this.remotePausePointerAnchor = undefined;
      this.pauseStartMs = undefined;
      this.lastActivityTime = now;
    } else if (!this._isIdlePaused) {
      if (!this._isRemoteIdlePaused) {
        this.remotePausePointerAnchor = undefined;
      }
      this._isRemoteIdlePaused = true;
    }
  }

  /**
   * 外部活动信号驱动（如子 iframe 活跃心跳）：
   * 重置空闲计时器；若当前因闲置已自动暂停，自动恢复录制。
   */
  recordActivity(): void {
    this.handleActivity();
  }

  private handleVisibilityChange = (): void => {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      this.lastActivityTime = Date.now();
    }
  };

  private handleActivity = (event?: Event): void => {
    if (this.isManualPaused) return;
    if (
      this._isRemoteIdlePaused &&
      !this._isIdlePaused &&
      event?.type === "pointermove"
    ) {
      const pointer = event as { clientX?: unknown; clientY?: unknown };
      if (
        typeof pointer.clientX === "number" &&
        Number.isFinite(pointer.clientX) &&
        typeof pointer.clientY === "number" &&
        Number.isFinite(pointer.clientY)
      ) {
        if (!this.remotePausePointerAnchor) {
          // 切回后台标签页时浏览器会合成首个光标位置同步 pointermove，仅建立基准不误唤醒远端暂停
          this.remotePausePointerAnchor = {
            x: pointer.clientX,
            y: pointer.clientY,
          };
          return;
        }
        const distance = Math.hypot(
          pointer.clientX - this.remotePausePointerAnchor.x,
          pointer.clientY - this.remotePausePointerAnchor.y
        );
        if (distance < this.REMOTE_RESUME_POINTER_DISTANCE_PX) {
          return;
        }
      }
    }
    const now = Date.now();
    this.lastActivityTime = now;
    if (this._isIdlePaused || this._isRemoteIdlePaused) {
      this._isIdlePaused = false;
      this._isRemoteIdlePaused = false;
      this.remotePausePointerAnchor = undefined;
      if (this.pauseStartMs !== undefined) {
        this.accumulatedPausedMs += Math.max(0, now - this.pauseStartMs);
        this.pauseStartMs = undefined;
      }
      this.callbacks.onResume();
    }
  };
}
