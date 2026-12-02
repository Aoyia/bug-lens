export {
  isWindowsEnvironmentFromSnapshot,
  uint8ArrayToBase64,
  type ClipboardPromptSettings,
  type EvidencePackageFile,
  type EvidencePackageSnapshot,
  type FormattedTicketStep,
  type StaticReportAssets,
} from "./evidence/types.ts";
export {
  buildAiPrompt,
  buildClipboardAiPrompt,
  buildCompactAiPrompt,
} from "./evidence/ai-prompt-builder.ts";
export {
  buildTicketBundle,
  buildTicketHtml,
  buildTicketTemplate,
  formatTicketInteractions,
} from "./evidence/ticket-formatter.ts";
export { buildEvidencePackage } from "./evidence/package-packager.ts";
