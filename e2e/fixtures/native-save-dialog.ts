import { execFile } from "node:child_process";
import path from "node:path";
import {
  checkMacOSAccessibilityPermission,
  formatMacOSInputPermissionError,
  isMacOSInputPermissionError,
} from "./native-shortcut.ts";
import { withOsInteractionLock } from "./os-mutex.ts";

function run(
  file: string,
  args: string[],
  timeout = 15_000,
  extraEnv?: Record<string, string>
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        timeout,
        env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      },
      (error, stdout, stderr) => {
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
      }
    );
  });
}

const MACOS_SAVE_DIALOG_SWIFT = [
  "import Cocoa",
  "import ApplicationServices",
  "",
  "func asAXElement(_ obj: AnyObject?) -> AXUIElement? {",
  "  guard let obj = obj, CFGetTypeID(obj) == AXUIElementGetTypeID() else {",
  "    return nil",
  "  }",
  "  return unsafeBitCast(obj, to: AXUIElement.self)",
  "}",
  "",
  "func copyAXAttribute(_ el: AXUIElement, _ attr: CFString) -> AnyObject? {",
  "  var value: AnyObject?",
  "  let err = AXUIElementCopyAttributeValue(el, attr, &value)",
  "  return err == .success ? value : nil",
  "}",
  "",
  "func copyAXElements(_ el: AXUIElement, _ attr: CFString) -> [AXUIElement] {",
  "  guard let raw = copyAXAttribute(el, attr) as? [AnyObject] else {",
  "    return []",
  "  }",
  "  return raw.compactMap { asAXElement($0) }",
  "}",
  "",
  "func copyAXString(_ el: AXUIElement, _ attr: CFString) -> String? {",
  "  return copyAXAttribute(el, attr) as? String",
  "}",
  "",
  "func findSaveSheet(_ appEl: AXUIElement) -> (window: AXUIElement, sheet: AXUIElement)? {",
  "  let windows = copyAXElements(appEl, kAXWindowsAttribute as CFString)",
  "  for win in windows {",
  '    let sheets = copyAXElements(win, "AXSheets" as CFString)',
  "    if let firstSheet = sheets.first {",
  "      return (win, firstSheet)",
  "    }",
  "    for child in copyAXElements(win, kAXChildrenAttribute as CFString) {",
  '      if copyAXString(child, kAXRoleAttribute as CFString) == "AXSheet" {',
  "        return (win, child)",
  "      }",
  "    }",
  '    if copyAXString(win, kAXRoleAttribute as CFString) == "AXSheet" {',
  "      return (win, win)",
  "    }",
  "  }",
  "  return nil",
  "}",
  "",
  "func hasGoToPopover(_ sheet: AXUIElement) -> Bool {",
  '  if !copyAXElements(sheet, "AXSheets" as CFString).isEmpty {',
  "    return true",
  "  }",
  "  for child in copyAXElements(sheet, kAXChildrenAttribute as CFString) {",
  "    let role = copyAXString(child, kAXRoleAttribute as CFString)",
  '    if role == "AXPopover" || role == "AXSheet" {',
  "      return true",
  "    }",
  "  }",
  "  return false",
  "}",
  "",
  "func postKey(_ vk: CGKeyCode, _ flags: CGEventFlags = []) {",
  "  if let down = CGEvent(keyboardEventSource: nil, virtualKey: vk, keyDown: true) {",
  "    down.flags = flags",
  "    down.post(tap: .cghidEventTap)",
  "  }",
  "  Thread.sleep(forTimeInterval: 0.02)",
  "  if let up = CGEvent(keyboardEventSource: nil, virtualKey: vk, keyDown: false) {",
  "    up.flags = flags",
  "    up.post(tap: .cghidEventTap)",
  "  }",
  "}",
  "",
  "func resolveTargetPid(_ pidHint: Int32, _ appName: String) -> pid_t? {",
  "  if pidHint > 0, NSRunningApplication(processIdentifier: pidHint) != nil {",
  "    return pidHint",
  "  }",
  "  for app in NSWorkspace.shared.runningApplications {",
  "    if app.localizedName == appName {",
  "      return app.processIdentifier",
  "    }",
  "  }",
  "  return nil",
  "}",
  "",
  "guard AXIsProcessTrusted() else {",
  '  fputs("Accessibility permission is disabled (AXIsProcessTrusted=false)\\n", stderr)',
  "  exit(2)",
  "}",
  "",
  "let env = ProcessInfo.processInfo.environment",
  'let pidHint = Int32(env["BUG_LENS_SAVE_PID"] ?? "0") ?? 0',
  'let appName = env["BUG_LENS_SAVE_APP"] ?? ""',
  'let targetDir = env["BUG_LENS_SAVE_DIR"] ?? ""',
  'let timeoutMs = Double(env["BUG_LENS_SAVE_TIMEOUT_MS"] ?? "15000") ?? 15000',
  "guard !targetDir.isEmpty else {",
  '  fputs("Missing BUG_LENS_SAVE_DIR\\n", stderr)',
  "  exit(1)",
  "}",
  "guard let targetPid = resolveTargetPid(pidHint, appName) else {",
  '  fputs("Target browser process not found: \\(appName) (pid=\\(pidHint))\\n", stderr)',
  "  exit(1)",
  "}",
  "",
  "let appEl = AXUIElementCreateApplication(targetPid)",
  "let appearBudget = max(4.0, min(15.0, (timeoutMs / 1000.0) * 0.5))",
  "let appearDeadline = Date().addingTimeInterval(appearBudget)",
  "var found: (window: AXUIElement, sheet: AXUIElement)? = nil",
  "while Date() < appearDeadline {",
  "  if let hit = findSaveSheet(appEl) {",
  "    found = hit",
  "    break",
  "  }",
  "  Thread.sleep(forTimeInterval: 0.1)",
  "}",
  "guard let hit = found else {",
  '  fputs("Save sheet did not appear\\n", stderr)',
  "  exit(1)",
  "}",
  "",
  "AXUIElementPerformAction(hit.window, kAXRaiseAction as CFString)",
  "if let runningApp = NSRunningApplication(processIdentifier: targetPid) {",
  "  runningApp.activate()",
  "}",
  "let focusDeadline = Date().addingTimeInterval(1.5)",
  "while Date() < focusDeadline {",
  "  if NSWorkspace.shared.frontmostApplication?.processIdentifier == targetPid {",
  "    break",
  "  }",
  "  Thread.sleep(forTimeInterval: 0.025)",
  "}",
  "Thread.sleep(forTimeInterval: 0.2)",
  "",
  "let pb = NSPasteboard.general",
  "let prevClipboard = pb.string(forType: .string)",
  "defer {",
  "  pb.clearContents()",
  "  if let prev = prevClipboard {",
  "    pb.setString(prev, forType: .string)",
  "  }",
  "}",
  "",
  "postKey(5, [.maskCommand, .maskShift])",
  "Thread.sleep(forTimeInterval: 0.45)",
  "",
  "pb.clearContents()",
  "pb.setString(targetDir, forType: .string)",
  "postKey(0, .maskCommand)",
  "Thread.sleep(forTimeInterval: 0.08)",
  "postKey(9, .maskCommand)",
  "Thread.sleep(forTimeInterval: 0.25)",
  "",
  "postKey(36)",
  "Thread.sleep(forTimeInterval: 0.6)",
  "if let afterGo = findSaveSheet(appEl), hasGoToPopover(afterGo.sheet) {",
  "  postKey(36)",
  "  Thread.sleep(forTimeInterval: 0.5)",
  "}",
  "",
  "if let current = findSaveSheet(appEl) {",
  "  if let rawDef = copyAXAttribute(current.sheet, kAXDefaultButtonAttribute as CFString),",
  "     let defBtn = asAXElement(rawDef) {",
  "    AXUIElementPerformAction(defBtn, kAXPressAction as CFString)",
  "  } else {",
  "    postKey(36)",
  "  }",
  "}",
  "Thread.sleep(forTimeInterval: 0.4)",
  "if findSaveSheet(appEl) != nil {",
  "  postKey(36)",
  "}",
  "",
  "let closeDeadline = Date().addingTimeInterval(10.0)",
  "while Date() < closeDeadline {",
  "  if findSaveSheet(appEl) == nil {",
  "    exit(0)",
  "  }",
  "  Thread.sleep(forTimeInterval: 0.1)",
  "}",
  'let frontName = NSWorkspace.shared.frontmostApplication?.localizedName ?? "unknown"',
  'fputs("Save button did not take effect or sheet stayed open (frontmost=\\(frontName))\\n", stderr)',
  "postKey(53)",
  "Thread.sleep(forTimeInterval: 0.2)",
  "postKey(53)",
  "exit(1)",
].join("\n");

export interface NativeSaveDialogDriver {
  saveToDirectory(absolutePath: string, timeoutMs?: number): Promise<void>;
  isAvailable?(): Promise<boolean>;
}

export class MacOSSaveDialogDriver implements NativeSaveDialogDriver {
  private readonly browserAppName: string;
  private readonly browserPid?: number;

  constructor(browserAppName: string, browserPid?: number) {
    this.browserAppName = browserAppName;
    this.browserPid = browserPid;
  }

  async isAvailable(): Promise<boolean> {
    if (process.platform !== "darwin") return false;
    const status = await checkMacOSAccessibilityPermission();
    return status.granted;
  }

  async saveToDirectory(
    absolutePath: string,
    timeoutMs = 15_000
  ): Promise<void> {
    if (process.platform !== "darwin") {
      throw new Error(
        "NATIVE_SAVE_UNSUPPORTED: Native save dialog driver is only supported on macOS."
      );
    }

    const permission = await checkMacOSAccessibilityPermission();
    if (!permission.granted) {
      throw new Error(formatMacOSInputPermissionError(permission.error));
    }

    try {
      await withOsInteractionLock(
        () =>
          run("/usr/bin/swift", ["-e", MACOS_SAVE_DIALOG_SWIFT], timeoutMs, {
            BUG_LENS_SAVE_PID: String(this.browserPid ?? 0),
            BUG_LENS_SAVE_APP: this.browserAppName,
            BUG_LENS_SAVE_DIR: absolutePath,
            BUG_LENS_SAVE_TIMEOUT_MS: String(timeoutMs),
          }),
        { label: "native-save-dialog" }
      );
    } catch (error) {
      if (isMacOSInputPermissionError(error)) {
        throw new Error(formatMacOSInputPermissionError(error));
      }
      throw new Error(
        `NATIVE_SAVE_FAILED: 无法操作保存对话框。${String(error)}`
      );
    }
  }
}

export class UnsupportedSaveDialogDriver implements NativeSaveDialogDriver {
  async saveToDirectory(): Promise<void> {
    throw new Error(
      "NATIVE_SAVE_UNSUPPORTED: Native save dialog driver is only supported on macOS."
    );
  }
}

export function createNativeSaveDialogDriver(
  browserAppName: string,
  browserPid?: number
): NativeSaveDialogDriver {
  if (process.platform === "darwin")
    return new MacOSSaveDialogDriver(browserAppName, browserPid);
  return new UnsupportedSaveDialogDriver();
}
