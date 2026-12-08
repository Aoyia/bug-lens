import type { RecordingSession } from "../shared/protocol.ts";
import { t } from "../shared/i18n.ts";

/**
 * 在预览页顶栏渲染常驻隐私模式角标：
 * - safe 模式：中性样式，提示「安全模式」
 * - raw 模式：红色警示样式，提示「原始模式 · 未脱敏」
 * 数据源为会话录制时的隐私选项（session.options.privacyMode）。
 */
export function applyPrivacyBadge(
  root: Pick<Document, "getElementById">,
  session: RecordingSession | undefined
): void {
  const badge = root.getElementById("privacy-badge");
  if (!badge) return;
  if (!session) {
    badge.hidden = true;
    return;
  }
  const mode = session.options.privacyMode;
  badge.hidden = false;
  const isRaw = mode === "raw";
  const isStrict = mode === "strict";
  const labelKey = isRaw
    ? "privacyModeRaw"
    : isStrict
      ? "privacyModeStrict"
      : "privacyModeSafe";
  const descKey = isRaw
    ? "privacyModeRawDesc"
    : isStrict
      ? "privacyModeStrictDesc"
      : "privacyModeSafeDesc";
  if (typeof badge.setAttribute === "function") {
    badge.setAttribute("data-i18n", labelKey);
    badge.setAttribute("data-i18n-title", descKey);
  }
  badge.textContent = t(labelKey);
  badge.title = t(descKey);
  badge.classList.toggle("is-raw", isRaw);
  badge.classList.toggle("is-safe", !isRaw);
}
