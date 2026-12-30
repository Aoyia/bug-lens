import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import { InactivityMonitor } from "../../src/entrypoints/content/collector/inactivity-monitor.ts";

// InactivityMonitor 直接引用全局 window（setInterval / addEventListener），
// 在 node 测试环境注入 fake window：收集事件监听器并暴露手动派发能力。
type FakeWindow = {
  dispatch: (type: string, extra?: Record<string, unknown>) => void;
  tickAllIntervals: () => void;
  activeIntervalCount: () => number;
};

function installFakeWindow(): FakeWindow {
  const listeners: Record<
    string,
    Array<{ fn: (...args: unknown[]) => void }>
  > = {};
  let intervalSeq = 0;
  const intervals = new Map<number, () => void>();

  (globalThis as Record<string, unknown>).window = {
    setInterval: (fn: () => void) => {
      intervalSeq += 1;
      intervals.set(intervalSeq, fn);
      return intervalSeq;
    },
    clearInterval: (id: number) => {
      intervals.delete(id);
    },
    addEventListener: (
      type: string,
      fn: (...args: unknown[]) => void,
      _options?: unknown
    ) => {
      (listeners[type] ??= []).push({ fn });
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      listeners[type] = (listeners[type] ?? []).filter(
        (entry) => entry.fn !== fn
      );
    },
  };

  return {
    dispatch(type: string, extra?: Record<string, unknown>) {
      (listeners[type] ?? []).forEach((entry) => entry.fn({ type, ...extra }));
    },
    tickAllIntervals() {
      [...intervals.values()].forEach((fn) => fn());
    },
    activeIntervalCount() {
      return intervals.size;
    },
  };
}

describe("InactivityMonitor - 暂停/继续竞态修复 (A3)", () => {
  let fw: FakeWindow;
  let onPauseCalls: number;
  let onResumeCalls: number;
  let monitor: InactivityMonitor;

  beforeEach(() => {
    fw = installFakeWindow();
    onPauseCalls = 0;
    onResumeCalls = 0;
    mock.timers.enable({ apis: ["setInterval", "Date"] });
    monitor = new InactivityMonitor({
      onPause: () => {
        onPauseCalls += 1;
      },
      onResume: () => {
        onResumeCalls += 1;
      },
      isBlocked: () => false,
    });
  });

  afterEach(() => {
    mock.timers.reset();
    delete (globalThis as Record<string, unknown>).window;
  });

  test("30 秒无操作后自动进入闲置暂停", () => {
    monitor.start();
    mock.timers.tick(15_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false);

    mock.timers.tick(16_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true);
    assert.equal(onPauseCalls, 1);
    monitor.stop();
  });

  test("闲置暂停后鼠标移动自动恢复录制", () => {
    monitor.start();
    mock.timers.tick(31_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true);

    // 用户移动鼠标（handleActivity），触发自动恢复
    fw.dispatch("pointermove");
    assert.equal(monitor.isIdlePaused, false, "闲置暂停后移动鼠标应自动恢复");
    assert.equal(onResumeCalls, 1, "应调用 onResume");
    monitor.stop();
  });

  test("闲置暂停后调用 resume() 恢复录制，且不会被再次暂停", () => {
    monitor.start();
    mock.timers.tick(31_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true);

    // 移动鼠标或调用 resume 均恢复录制
    if (monitor.isIdlePaused) monitor.resume();
    else monitor.toggleManualPause();

    assert.equal(onResumeCalls, 1, "调用 resume 应恢复录制");
    assert.equal(monitor.isIdlePaused, false, "恢复后不应处于暂停态");
    // 继续录制后（又过了 2s 间隔检查），不应再次触发暂停
    mock.timers.tick(2_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false, "恢复后不应再次暂停");
    monitor.stop();
  });

  test("手动暂停后点击继续（resume）正确恢复", () => {
    monitor.start();
    monitor.toggleManualPause();
    assert.equal(monitor.isIdlePaused, true);
    assert.equal(onPauseCalls, 1);

    monitor.resume();
    assert.equal(monitor.isIdlePaused, false);
    assert.equal(onResumeCalls, 1);
    monitor.stop();
  });

  test("录制进行中 toggleManualPause 进入手动暂停，再次调用恢复", () => {
    monitor.start();
    monitor.toggleManualPause();
    assert.equal(monitor.isIdlePaused, true);
    assert.equal(onPauseCalls, 1);

    monitor.toggleManualPause();
    assert.equal(monitor.isIdlePaused, false);
    assert.equal(onResumeCalls, 1);
    monitor.stop();
  });

  test("recordActivity() 外部心跳能重置闲置倒计时防止误暂停", () => {
    monitor.start();
    mock.timers.tick(20_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false);

    // 外部（如子 iframe 交互）调用 recordActivity() 刷新活跃时间
    monitor.recordActivity();

    // 再过去 15 秒（总计 35 秒，但离上次 recordActivity 仅 15 秒）
    mock.timers.tick(15_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false, "心跳刷新后不应在 30 秒时误暂停");

    // 再过去 16 秒（离 recordActivity 超过 30 秒），应正常触发闲置暂停
    mock.timers.tick(16_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true, "超时后仍应正常触发闲置暂停");
    assert.equal(onPauseCalls, 1);
    monitor.stop();
  });

  test("闲置暂停状态下调用 recordActivity() 自动恢复录制", () => {
    monitor.start();
    mock.timers.tick(31_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true, "应已进入闲置暂停");
    assert.equal(onPauseCalls, 1);

    // 收到外部交互心跳，自动恢复录制
    monitor.recordActivity();
    assert.equal(monitor.isIdlePaused, false, "心跳应自动恢复闲置暂停");
    assert.equal(onResumeCalls, 1, "应调用 onResume");
    monitor.stop();
  });

  test("后台不可见标签页（visibilityState=hidden）满 30 秒不触发 onPause", () => {
    const prevDocument = (globalThis as Record<string, unknown>).document;
    let visibilityState = "hidden";
    const visListeners = new Set<() => void>();
    (globalThis as Record<string, unknown>).document = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener(type: string, fn: () => void) {
        if (type === "visibilitychange") visListeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === "visibilitychange") visListeners.delete(fn);
      },
    };
    try {
      monitor.start();
      mock.timers.tick(35_000);
      fw.tickAllIntervals();
      assert.equal(monitor.isIdlePaused, false, "后台标签页不应触发闲置暂停");
      assert.equal(onPauseCalls, 0);

      // 切回前景后重置倒计时，满 30s 才触发
      visibilityState = "visible";
      visListeners.forEach((fn) => fn());
      mock.timers.tick(20_000);
      fw.tickAllIntervals();
      assert.equal(monitor.isIdlePaused, false);

      mock.timers.tick(12_000);
      fw.tickAllIntervals();
      assert.equal(monitor.isIdlePaused, true);
      assert.equal(onPauseCalls, 1);
      monitor.stop();
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
    }
  });

  test("syncRemotePauseState(false) 静默复位本地闲置态且不重复触发 onResume；syncRemotePauseState(true) 后本页交互可唤醒全局", () => {
    monitor.start();
    mock.timers.tick(31_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true);
    assert.equal(onPauseCalls, 1);

    // 另一标签页恢复后广播 isPaused=false -> 静默复位本地闲置态
    monitor.syncRemotePauseState(false);
    assert.equal(monitor.isIdlePaused, false);
    assert.equal(onResumeCalls, 0, "远端同步恢复不应重复触发本地 onResume");

    // 另一标签页闲置后广播 isPaused=true -> 本页发生交互应触发 onResume 唤醒全局
    monitor.syncRemotePauseState(true);
    fw.dispatch("pointermove");
    assert.equal(onResumeCalls, 1, "远端暂停态下本页交互应触发 onResume");
    monitor.stop();
  });

  test("远端暂停态下首个带坐标 pointermove 与微小抖动不误唤醒，真实移动或点击立即唤醒", () => {
    monitor.start();
    monitor.syncRemotePauseState(true);

    // 模拟切回后台 Tab 时浏览器合成的光标位置同步 pointermove
    fw.dispatch("pointermove", { clientX: 600, clientY: 320 });
    assert.equal(onResumeCalls, 0, "首个带坐标 pointermove 应仅建立基准");

    // 小于 4px 的微小抖动仍不误唤醒
    fw.dispatch("pointermove", { clientX: 602, clientY: 322 });
    assert.equal(onResumeCalls, 0, "小于阈值的位移不应误唤醒");

    // 真实移动 >= 4px 立即唤醒
    fw.dispatch("pointermove", { clientX: 610, clientY: 320 });
    assert.equal(onResumeCalls, 1, "达到阈值的鼠标移动应唤醒全局会话");

    // 再次进入远端暂停后，pointerdown 立即唤醒无需先移动
    monitor.syncRemotePauseState(true);
    fw.dispatch("pointerdown", { clientX: 610, clientY: 320 });
    assert.equal(onResumeCalls, 2, "点击事件应立即唤醒全局会话");
    monitor.stop();
  });

  test("自定义闲置阈值（60 秒）在 31 秒不暂停，满 60 秒才暂停", () => {
    monitor.start(60_000);
    mock.timers.tick(31_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false);
    assert.equal(onPauseCalls, 0);

    mock.timers.tick(30_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true);
    assert.equal(onPauseCalls, 1);

    // stop() 后无参 start() 仍保留已配置的 60s 阈值
    monitor.stop();
    monitor.start();
    mock.timers.tick(31_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false);
    mock.timers.tick(30_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, true);
    assert.equal(onPauseCalls, 2);
    monitor.stop();
  });

  test("阈值为 0 时禁用自动暂停（一直录制），且 stop/start 后保持禁用", () => {
    monitor.start(0);
    assert.equal(
      fw.activeIntervalCount(),
      0,
      "禁用自动暂停时不应创建检测定时器"
    );
    mock.timers.tick(10 * 60_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false);
    assert.equal(onPauseCalls, 0);

    // 传入非法值时保留既有阈值（0），不应被静默重置为默认值
    monitor.start(Number.NaN);
    assert.equal(fw.activeIntervalCount(), 0);

    // 停止后无参重启仍不启用自动暂停
    monitor.stop();
    monitor.start();
    assert.equal(fw.activeIntervalCount(), 0);
    mock.timers.tick(10 * 60_000);
    fw.tickAllIntervals();
    assert.equal(monitor.isIdlePaused, false);
    assert.equal(onPauseCalls, 0);

    // 手动暂停与恢复仍可正常工作
    monitor.toggleManualPause();
    assert.equal(monitor.isIdlePaused, true);
    assert.equal(onPauseCalls, 1);
    monitor.resume();
    assert.equal(monitor.isIdlePaused, false);
    assert.equal(onResumeCalls, 1);
    monitor.stop();
  });
});
