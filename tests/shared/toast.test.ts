import assert from "node:assert/strict";
import test from "node:test";
import {
  buildToastInnerHtml,
  formatShortcutKbdHtml,
  resolvePasteShortcut,
} from "../../src/shared/ui/toast.ts";

test("resolvePasteShortcut 与 formatShortcutKbdHtml 按平台归一化粘贴快捷键", () => {
  assert.equal(resolvePasteShortcut("⌘V", true), "⌘V");
  assert.equal(resolvePasteShortcut("⌘V", false), "Ctrl+V");
  assert.equal(resolvePasteShortcut("Ctrl+V", true), "⌘V");
  assert.equal(resolvePasteShortcut("⌘V", null), "⌘V");

  const winHtml = formatShortcutKbdHtml("AI Prompt 已复制，按 ⌘V 粘贴", false);
  assert.match(winHtml, /<kbd[^>]*>Ctrl\+V<\/kbd>/);

  const macHtml = formatShortcutKbdHtml(
    "AI Prompt 已复制，按 Ctrl+V 粘贴",
    true
  );
  assert.match(macHtml, /<kbd[^>]*>⌘V<\/kbd>/);
});

test("buildToastInnerHtml 双行模式将操作按钮渲染到右侧独立槽位", () => {
  const html = buildToastInnerHtml(
    "证据包已下载\nAI Prompt 已复制，按 ⌘V 粘贴",
    "normal",
    '<span id="__wbr_toast_action__">预览 ↗</span>',
    { isMac: false }
  );

  assert.match(html, /<div[^>]*>证据包已下载<\/div>/);
  assert.match(
    html,
    /<div[^>]*>AI Prompt 已复制，按 <kbd[^>]*>Ctrl\+V<\/kbd> 粘贴<\/div>/
  );
  assert.match(
    html,
    /<div data-wbr-toast-action-slot="true"[^>]*><span id="__wbr_toast_action__">预览 ↗<\/span><\/div>/
  );
});

test("buildToastInnerHtml 无操作按钮时不输出右侧分割槽位", () => {
  const html = buildToastInnerHtml(
    "截图证据包已下载\nAI Prompt 已复制，按 ⌘V 粘贴",
    "normal",
    "",
    { isMac: true }
  );

  assert.ok(!html.includes("data-wbr-toast-action-slot"));
  assert.match(html, /<kbd[^>]*>⌘V<\/kbd>/);
});
