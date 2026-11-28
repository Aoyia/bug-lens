import { execFile } from "node:child_process";
import path from "node:path";

export type ShortcutModifier = "command" | "ctrl" | "alt" | "shift" | "macctrl";

export type ActionShortcut = {
  raw: string;
  modifiers: ShortcutModifier[];
  key: string;
};

export type NativeShortcutDiagnostics = {
  platform: NodeJS.Platform;
  browserAppName: string;
  focusedWindow?: string;
  sentAtEpochMs?: number;
};

export interface NativeShortcutDriver {
  preflight(): Promise<NativeShortcutDiagnostics>;
  press(shortcut: ActionShortcut): Promise<NativeShortcutDiagnostics>;
}

const MODIFIER_ALIASES = new Map<string, ShortcutModifier>([
  ["command", "command"],
  ["cmd", "command"],
  ["⌘", "command"],
  ["control", "ctrl"],
  ["ctrl", "ctrl"],
  ["^", "ctrl"],
  ["alt", "alt"],
  ["option", "alt"],
  ["⌥", "alt"],
  ["shift", "shift"],
  ["⇧", "shift"],
  ["macctrl", "macctrl"],
]);

function run(
  file: string,
  args: string[],
  timeout = 10_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout }, (error, stdout, stderr) => {
      if (error) {
        const execErr = error as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: NodeJS.Signals | null;
        };
        if (execErr.killed) {
          const signalSuffix = execErr.signal ? ` (${execErr.signal})` : "";
          reject(
            new Error(
              `${path.basename(file)} timed out after ${timeout}ms${signalSuffix}`
            )
          );
          return;
        }
        const code = execErr.code ?? "";
        const detail = stderr.trim() || error.message;
        reject(
          new Error(
            `${path.basename(file)} failed${code ? ` (${code})` : ""}: ${detail}`
          )
        );
        return;
      }
      resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

export function parseChromeShortcut(raw: string): ActionShortcut {
  const expanded = raw
    .replaceAll("⇧", "Shift+")
    .replaceAll("⌘", "Command+")
    .replaceAll("⌥", "Alt+")
    .replaceAll("⌃", "Ctrl+");
  const tokens = expanded
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length < 2)
    throw new Error(
      `ACTION_SHORTCUT_UNBOUND: 无效快捷键 ${JSON.stringify(raw)}`
    );

  const modifiers: ShortcutModifier[] = [];
  let key = "";
  for (const token of tokens) {
    const modifier =
      MODIFIER_ALIASES.get(token.toLocaleLowerCase()) ??
      MODIFIER_ALIASES.get(token);
    if (modifier) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
      continue;
    }
    if (key)
      throw new Error(
        `ACTION_SHORTCUT_UNSUPPORTED: 快捷键包含多个主键 ${JSON.stringify(raw)}`
      );
    if (!/^[a-z0-9]$/i.test(token))
      throw new Error(
        `ACTION_SHORTCUT_UNSUPPORTED: 不支持的主键 ${JSON.stringify(token)}`
      );
    key = token.toLocaleLowerCase();
  }

  if (!key || !modifiers.length)
    throw new Error(
      `ACTION_SHORTCUT_UNSUPPORTED: 快捷键缺少主键或修饰键 ${JSON.stringify(raw)}`
    );
  return { raw, modifiers, key };
}

function validateBrowserName(value: string): string {
  if (!value || !/^[a-z0-9 ._-]+$/i.test(value)) {
    throw new Error(
      `NATIVE_DRIVER_UNAVAILABLE: 无效浏览器进程名 ${JSON.stringify(value)}`
    );
  }
  return value;
}

function appleScriptString(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

const MACOS_VIRTUAL_KEYCODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  "9": 25,
  "7": 26,
  "8": 28,
  "0": 29,
  o: 31,
  u: 32,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
};

/**
 * 将单字符主键映射为 macOS HIToolbox 虚拟键码。
 */
export function macOSVirtualKeyCodeForKey(key: string): number {
  const code = MACOS_VIRTUAL_KEYCODES[key.toLocaleLowerCase()];
  if (code === undefined) {
    throw new Error(
      `ACTION_SHORTCUT_UNSUPPORTED: 不支持的 macOS 虚拟键码 ${JSON.stringify(key)}`
    );
  }
  return code;
}

function macOSPermissionHost(): string {
  return (
    process.env.E2E_PERMISSION_HOST_APP ??
    process.env.TERM_PROGRAM ??
    process.env.__CFBundleIdentifier ??
    "当前终端、IDE 或 Runner"
  );
}

export function isMacOSInputPermissionError(error: unknown): boolean {
  return /not allowed to send keystrokes|不允许发送按键|accessibility permission|辅助功能权限|\(1002\)|not authorized to send apple events|-1743/i.test(
    String(error)
  );
}

export async function checkMacOSAccessibilityPermission(): Promise<{
  granted: boolean;
  error?: unknown;
}> {
  if (process.platform !== "darwin") {
    return { granted: true };
  }
  try {
    const { stdout } = await run("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      'ObjC.import("ApplicationServices"); String(Boolean($.AXIsProcessTrusted()));',
    ]);
    if (stdout.trim() === "true") {
      return { granted: true };
    }
    return {
      granted: false,
      error: new Error(
        "Accessibility permission is disabled (AXIsProcessTrusted=false)"
      ),
    };
  } catch (error) {
    return { granted: false, error };
  }
}

export function formatMacOSInputPermissionError(
  error: unknown,
  hostApp = macOSPermissionHost()
): string {
  return [
    "MACOS_ACCESSIBILITY_PERMISSION_REQUIRED: macOS 已阻止 E2E 发送系统级快捷键。",
    "这不是扩展录制失败，而是当前启动测试的应用没有获得模拟按键权限。",
    `当前启动应用：${hostApp}`,
    "请执行以下操作：",
    "1. 打开 系统设置 → 隐私与安全性 → 辅助功能。",
    `2. 启用 ${hostApp}；如果列表中没有，请手动添加实际使用的 Terminal、iTerm、Warp 或 IDE。`,
    "3. 在 隐私与安全性 → 自动化 中，允许该应用控制 System Events（若显示，也允许控制 Google Chrome for Testing）。",
    "4. 完全退出并重新打开该应用，然后再次运行 pnpm test:e2e。",
    "注意：Codex、Terminal、iTerm、Warp 和 IDE 的权限彼此独立；在 Codex 中能够运行，不代表终端已经获得权限。",
    `原始错误：${String(error)}`,
  ].join("\n");
}

function buildMacOSFocusHelpersJxa(): string {
  return [
    'ObjC.import("AppKit");',
    'ObjC.import("ApplicationServices");',
    'ObjC.import("Foundation");',
    "function unwrapName(app) {",
    "  if (!app || app.isNil()) return '';",
    "  var nameObj = app.localizedName;",
    "  return nameObj && !nameObj.isNil() ? ObjC.unwrap(nameObj) : '';",
    "}",
    "function findTargetApp(pid, appName) {",
    "  if (pid) {",
    "    var byPid = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);",
    "    if (byPid && !byPid.isNil()) return byPid;",
    "  }",
    "  var apps = $.NSWorkspace.sharedWorkspace.runningApplications;",
    "  var count = apps.count;",
    "  for (var i = 0; i < count; i++) {",
    "    var candidate = apps.objectAtIndex(i);",
    "    if (unwrapName(candidate) === appName) return candidate;",
    "  }",
    "  return null;",
    "}",
    "function ensureFrontmost(targetApp, pid, appName) {",
    "  if (targetApp) {",
    "    targetApp.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);",
    "  }",
    "  var targetPid = targetApp ? Number(targetApp.processIdentifier) : (pid || 0);",
    "  var deadline = Date.now() + 1500;",
    "  while (Date.now() < deadline) {",
    "    var front = $.NSWorkspace.sharedWorkspace.frontmostApplication;",
    "    if (front && !front.isNil()) {",
    "      var fPid = Number(front.processIdentifier);",
    "      var fName = unwrapName(front);",
    "      if (targetPid ? fPid === targetPid : fName === appName) {",
    "        return { ok: true, frontName: fName, frontPid: fPid };",
    "      }",
    "    }",
    "    $.NSThread.sleepForTimeInterval(0.025);",
    "  }",
    "  var cur = $.NSWorkspace.sharedWorkspace.frontmostApplication;",
    "  return {",
    "    ok: false,",
    "    frontName: unwrapName(cur),",
    "    frontPid: cur && !cur.isNil() ? Number(cur.processIdentifier) : 0",
    "  };",
    "}",
  ].join(" ");
}

type MacOSPreflightResult = {
  trusted: boolean;
  frontName: string;
  frontPid: number;
};

type MacOSPressResult = {
  ok: boolean;
  reason?: string;
  frontName?: string;
  frontPid?: number;
};

class MacOSShortcutDriver implements NativeShortcutDriver {
  private readonly browserAppName: string;
  private readonly browserPid?: number;

  constructor(browserAppName: string, browserPid?: number) {
    this.browserAppName = browserAppName;
    this.browserPid = browserPid;
  }

  async preflight(): Promise<NativeShortcutDiagnostics> {
    const validatedBrowserName = validateBrowserName(this.browserAppName);
    const pidArg = this.browserPid ? String(this.browserPid) : "0";
    const jxa = [
      buildMacOSFocusHelpersJxa(),
      `var target = findTargetApp(${pidArg}, ${JSON.stringify(validatedBrowserName)});`,
      `var focus = ensureFrontmost(target, ${pidArg}, ${JSON.stringify(validatedBrowserName)});`,
      "JSON.stringify({ trusted: Boolean($.AXIsProcessTrusted()), frontName: focus.frontName, frontPid: focus.frontPid });",
    ].join(" ");

    let result: { stdout: string; stderr: string };
    try {
      result = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa]);
    } catch (error) {
      if (isMacOSInputPermissionError(error)) {
        throw new Error(formatMacOSInputPermissionError(error));
      }
      throw new Error(
        `NATIVE_SHORTCUT_PREFLIGHT_FAILED: 预检全局快捷键驱动失败。${String(error)}`
      );
    }

    let parsed: MacOSPreflightResult;
    try {
      parsed = JSON.parse(result.stdout) as MacOSPreflightResult;
    } catch (error) {
      throw new Error(
        `NATIVE_SHORTCUT_PREFLIGHT_FAILED: 无法解析 JXA 预检输出 (${result.stdout}): ${String(error)}`
      );
    }

    if (!parsed.trusted) {
      throw new Error(
        formatMacOSInputPermissionError(
          new Error(
            "Accessibility permission is disabled (AXIsProcessTrusted=false)"
          )
        )
      );
    }

    return {
      platform: process.platform,
      browserAppName: this.browserAppName,
      focusedWindow: parsed.frontName,
    };
  }

  async press(shortcut: ActionShortcut): Promise<NativeShortcutDiagnostics> {
    const validatedBrowserName = validateBrowserName(this.browserAppName);
    const keyCode = macOSVirtualKeyCodeForKey(shortcut.key);
    const modifierMasks = shortcut.modifiers.map((modifier) => {
      if (modifier === "command") return "$.kCGEventFlagMaskCommand";
      if (modifier === "ctrl" || modifier === "macctrl")
        return "$.kCGEventFlagMaskControl";
      if (modifier === "alt") return "$.kCGEventFlagMaskAlternate";
      return "$.kCGEventFlagMaskShift";
    });
    const flagsExpr = modifierMasks.join(" | ");
    const pidArg = this.browserPid ? String(this.browserPid) : "0";

    // 核心契约：必须先确保目标浏览器进程处于物理前台并完成焦点的短暂收敛，再通过 CoreGraphics CGEventPost 发送系统级按键（严禁在 JXA 对 CGEvent 调用 CFRelease）。
    const jxa = [
      'ObjC.import("CoreGraphics");',
      buildMacOSFocusHelpersJxa(),
      "if (!Boolean($.AXIsProcessTrusted())) {",
      '  JSON.stringify({ ok: false, reason: "ACCESSIBILITY_DISABLED" });',
      "} else {",
      `  var target = findTargetApp(${pidArg}, ${JSON.stringify(validatedBrowserName)});`,
      `  var focus = ensureFrontmost(target, ${pidArg}, ${JSON.stringify(validatedBrowserName)});`,
      "  if (!focus.ok) {",
      '    JSON.stringify({ ok: false, reason: "FOCUS_FAILED", frontName: focus.frontName, frontPid: focus.frontPid });',
      "  } else {",
      "    $.NSThread.sleepForTimeInterval(0.08);",
      `    var flags = ${flagsExpr};`,
      `    var keyDown = $.CGEventCreateKeyboardEvent(null, ${keyCode}, true);`,
      "    $.CGEventSetFlags(keyDown, flags);",
      `    var keyUp = $.CGEventCreateKeyboardEvent(null, ${keyCode}, false);`,
      "    $.CGEventSetFlags(keyUp, flags);",
      "    $.CGEventPost($.kCGHIDEventTap, keyDown);",
      "    $.NSThread.sleepForTimeInterval(0.02);",
      "    $.CGEventPost($.kCGHIDEventTap, keyUp);",
      "    JSON.stringify({ ok: true, frontName: focus.frontName, frontPid: focus.frontPid });",
      "  }",
      "}",
    ].join(" ");

    let result: { stdout: string; stderr: string };
    try {
      result = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa]);
    } catch (error) {
      if (isMacOSInputPermissionError(error)) {
        throw new Error(formatMacOSInputPermissionError(error));
      }
      throw new Error(
        `NATIVE_SHORTCUT_FAILED: 系统级全局快捷键发送失败，无法拉起 Action Popup。${String(error)}`
      );
    }

    let parsed: MacOSPressResult;
    try {
      parsed = JSON.parse(result.stdout) as MacOSPressResult;
    } catch (error) {
      throw new Error(
        `NATIVE_SHORTCUT_FAILED: 无法解析 JXA 快捷键发送输出 (${result.stdout}): ${String(error)}`
      );
    }

    if (parsed.reason === "ACCESSIBILITY_DISABLED") {
      throw new Error(
        formatMacOSInputPermissionError(
          new Error(
            "Accessibility permission is disabled (AXIsProcessTrusted=false)"
          )
        )
      );
    }
    if (parsed.reason === "FOCUS_FAILED") {
      throw new Error(
        `BROWSER_FOCUS_FAILED: 无法置顶目标浏览器 (${this.browserAppName})，当前前台应用=${parsed.frontName || "unknown"}`
      );
    }
    if (!parsed.ok) {
      throw new Error(
        `NATIVE_SHORTCUT_FAILED: 系统级全局快捷键发送失败，无法拉起 Action Popup。${result.stdout}`
      );
    }

    return {
      platform: process.platform,
      browserAppName: this.browserAppName,
      focusedWindow: parsed.frontName,
      sentAtEpochMs: Date.now(),
    };
  }
}

class LinuxShortcutDriver implements NativeShortcutDriver {
  private readonly browserAppName: string;
  private readonly windowClass: string;

  constructor(browserAppName: string, windowClass: string) {
    this.browserAppName = browserAppName;
    this.windowClass = windowClass;
  }

  async preflight(): Promise<NativeShortcutDiagnostics> {
    if (!process.env.DISPLAY)
      throw new Error("NATIVE_DRIVER_UNAVAILABLE: Linux E2E 缺少 DISPLAY");
    await run("xdotool", ["getactivewindow"]);
    return { platform: process.platform, browserAppName: this.browserAppName };
  }

  async press(shortcut: ActionShortcut): Promise<NativeShortcutDiagnostics> {
    const search = await run("xdotool", [
      "search",
      "--onlyvisible",
      "--class",
      this.windowClass,
    ]);
    const windowId = search.stdout.split(/\s+/).filter(Boolean).at(-1);
    if (!windowId || !/^\d+$/.test(windowId))
      throw new Error("BROWSER_FOCUS_FAILED: 未找到 Chrome 窗口");
    await run("xdotool", ["windowactivate", "--sync", windowId]);
    const modifierNames = shortcut.modifiers.map((modifier) => {
      if (modifier === "command") return "super";
      if (modifier === "macctrl") return "ctrl";
      return modifier;
    });
    await run("xdotool", [
      "key",
      "--window",
      windowId,
      "--clearmodifiers",
      [...modifierNames, shortcut.key].join("+"),
    ]);
    return {
      platform: process.platform,
      browserAppName: this.browserAppName,
      focusedWindow: windowId,
      sentAtEpochMs: Date.now(),
    };
  }
}

class UnsupportedShortcutDriver implements NativeShortcutDriver {
  private readonly browserAppName: string;

  constructor(browserAppName: string) {
    this.browserAppName = browserAppName;
  }

  async preflight(): Promise<NativeShortcutDiagnostics> {
    throw new Error(
      `NATIVE_DRIVER_UNAVAILABLE: 尚未支持 ${process.platform} 系统快捷键驱动`
    );
  }

  async press(): Promise<NativeShortcutDiagnostics> {
    return this.preflight();
  }
}

export function browserAppNameFromExecutable(executablePath: string): string {
  return process.env.E2E_BROWSER_APP_NAME || path.basename(executablePath);
}

export function createNativeShortcutDriver(
  browserAppName: string,
  browserPid?: number
): NativeShortcutDriver {
  if (process.platform === "darwin")
    return new MacOSShortcutDriver(browserAppName, browserPid);
  if (process.platform === "linux") {
    return new LinuxShortcutDriver(
      browserAppName,
      process.env.E2E_BROWSER_WINDOW_CLASS || "chromium|google-chrome|chrome"
    );
  }
  return new UnsupportedShortcutDriver(browserAppName);
}
