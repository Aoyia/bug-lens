import { sanitizeFilenameSlug } from "../shared/export-filename";
import { sanitizeText } from "./privacy-policy";

export type SessionFilenameLabelSource = {
  session: {
    customTitle?: string;
    options?: { privacyMode?: "safe" | "strict" | "raw" };
  };
  issueScenes?: Array<{
    narrative?: {
      actual?: string;
      expected?: { text?: string };
    };
  }>;
};

/** 仅从明确由用户撰写的字段中选取经隐私脱敏后的可导出文件名标签。 */
export function resolveSessionFilenameLabel(
  source?: SessionFilenameLabelSource
): string {
  if (!source || source.session.options?.privacyMode === "strict") return "";

  const candidates = [
    source.session.customTitle,
    ...(source.issueScenes ?? []).map((scene) => scene.narrative?.actual),
    ...(source.issueScenes ?? []).map(
      (scene) => scene.narrative?.expected?.text
    ),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const slug = sanitizeFilenameSlug(sanitizeText(candidate, "safe", 200));
    if (slug) return slug;
  }
  return "";
}
