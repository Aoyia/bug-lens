import {
  getSessionTitle,
  type CustomTicketNarrative,
  type InteractionRecord,
} from "../../shared/protocol";
import { isEn } from "../../shared/i18n.ts";
import { resolveSessionFilenameLabel } from "../../domain/export-filename-label.ts";
import { resolveTicketTargetZipName } from "../../shared/export-filename.ts";
import { escapeHtml } from "../../shared/html-escape.ts";
import { formatUrlForDisplay } from "../../shared/url-display.ts";
import {
  groupInteractions,
  type TranslateFn,
} from "../../domain/interaction-grouping.ts";
import { formatEnvironmentSummary } from "../../domain/environment-capture.ts";
import {
  formatIsoDateTime,
  oneLine,
  uint8ArrayToBase64,
  type EvidencePackageSnapshot,
  type FormattedTicketStep,
} from "./types.ts";

const TICKET_STEP_MESSAGES = {
  zh: {
    stepClick: "点击",
    stepCircleHighlight: "画圈聚焦",
    circleHighlightRegionLabel: "圈选区域",
    stepInput: "输入",
    stepShortcut: "快捷键 $1",
    stepKey: "按键 $1",
    stepNavigation: "页面导航 ($1)",
    stepAtomicTitle: "$1 $2",
    stepFormSubmitTitle: "输入并回车提交 $1",
    stepFormInputTitle: "输入 $1",
    stepContinuousClickTitle: "连续点击 $1 次 $2",
    stepCompositeTitle: "操作 $1",
    stepInputValue: '输入: "$1"',
    stepInputRedacted: "输入: $1 字符 (脱敏)",
    stepInputTextValue: '输入文本: "$1"',
    stepInputTextRedacted: "输入文本 ($1 字符脱敏)",
    stepEnterSubmit: "回车提交",
    stepTypingEvents: "$1 次打字",
    stepPhysicalEvents: "$1 次动作",
  },
  en: {
    stepClick: "Click",
    stepCircleHighlight: "Circle highlight",
    circleHighlightRegionLabel: "circled region",
    stepInput: "Input",
    stepShortcut: "Shortcut $1",
    stepKey: "Key $1",
    stepNavigation: "Page navigation ($1)",
    stepAtomicTitle: "$1 $2",
    stepFormSubmitTitle: "Input & Enter submit $1",
    stepFormInputTitle: "Input on $1",
    stepContinuousClickTitle: "Clicked $1 times $2",
    stepCompositeTitle: "Interact with $1",
    stepInputValue: 'Input: "$1"',
    stepInputRedacted: "Input: $1 chars (redacted)",
    stepInputTextValue: 'Input text: "$1"',
    stepInputTextRedacted: "Input text ($1 chars redacted)",
    stepEnterSubmit: "Enter submit",
    stepTypingEvents: "$1 typing events",
    stepPhysicalEvents: "$1 physical events",
  },
} as const;

function createTicketStepTranslator(isEnglish: boolean): TranslateFn {
  const dict: Record<string, string> = isEnglish
    ? TICKET_STEP_MESSAGES.en
    : TICKET_STEP_MESSAGES.zh;
  return (key, substitutions) => {
    let msg = dict[key] ?? key;
    const subs = Array.isArray(substitutions)
      ? substitutions
      : substitutions !== undefined
        ? [substitutions]
        : [];
    subs.forEach((val, idx) => {
      msg = msg.replace(`$${idx + 1}`, val);
    });
    return msg;
  };
}

/** 用工单定制覆写机器推导的【问题说明】；expected 为空字符串表示显式清空。 */
function resolveTicketNarrative(
  base: { actual: string; expected: string },
  custom?: CustomTicketNarrative
): {
  actual: string;
  expected: string;
  actualCustom: boolean;
  expectedCustom: boolean;
} {
  const actualCustom = Boolean(custom?.actual?.trim());
  const expectedCustom = custom?.expected !== undefined;
  return {
    actual: actualCustom ? oneLine(custom!.actual) : base.actual,
    expected: expectedCustom ? oneLine(custom!.expected) : base.expected,
    actualCustom,
    expectedCustom,
  };
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function formatTicketInteractions(
  interactions: InteractionRecord[],
  isEnglish: boolean,
  customDescs?: Record<string, string>
): FormattedTicketStep[] {
  if (!interactions || interactions.length === 0) return [];

  const cards = groupInteractions(
    interactions,
    createTicketStepTranslator(isEnglish),
    3000,
    isEnglish
  );

  return cards.map((card, index) => {
    const interactionIds = card.children.map((c) => c.id);
    const customDescRaw =
      customDescs?.[card.id] ||
      card.children.map((c) => customDescs?.[c.id]).find(Boolean) ||
      "";
    const customDesc = oneLine(customDescRaw);
    return {
      stepNum: index + 1,
      actionDesc: customDesc || card.aggregatedMeta.title,
      defaultActionDesc: card.aggregatedMeta.title,
      isCustomDesc: Boolean(customDesc),
      interactionId: card.id,
      interactionIds,
      screenshotInteractionId: card.aggregatedMeta.primaryScreenshotRecord?.id,
    };
  });
}

interface TicketViewModel {
  isEnglish: boolean;
  formattedDateTime: string;
  durationSec: number;
  envSummary: string;
  pageTitle: string;
  pageUrl: string;
  targetZipName: string;
  baseActual: string;
  baseExpected: string;
  actualDesc: string;
  expectedDesc: string;
  actualCustom: boolean;
  expectedCustom: boolean;
  actualIsPlaceholder: boolean;
  formattedSteps: FormattedTicketStep[];
  failedRequests: NonNullable<EvidencePackageSnapshot["networkEntries"]>;
  consoleErrors: NonNullable<EvidencePackageSnapshot["consoleEntries"]>;
}

const MAX_TICKET_ANOMALIES = 5;

function buildTicketViewModel(
  snapshot: EvidencePackageSnapshot,
  zipPathOrFilename?: string
): TicketViewModel {
  const isEnglish = isEn();
  const unknown = isEnglish ? "Unknown" : "未知";
  const session = snapshot.session;
  const startedAt =
    session.timeline?.startedAtEpochMs ??
    session.timeline?.createdAtEpochMs ??
    Date.now();
  const durationSec = Math.round((session.timeline?.durationMs ?? 0) / 1000);
  const envSummary =
    formatEnvironmentSummary(session.target?.environment) || unknown;
  const pageTitle = oneLine(getSessionTitle(session, unknown));
  const pageUrl = oneLine(session.target?.initialUrl) || unknown;
  const targetZipName = resolveTicketTargetZipName(
    session.id,
    zipPathOrFilename,
    undefined,
    resolveSessionFilenameLabel(snapshot)
  );

  let baseActual = "";
  let baseExpected = "";
  const firstScene = snapshot.issueScenes?.[0];
  if (firstScene?.narrative?.actual?.trim()) {
    baseActual = firstScene.narrative.actual.trim();
  }
  if (
    firstScene?.narrative?.expected?.text?.trim() &&
    firstScene.narrative.expected.confidence === "explicit"
  ) {
    baseExpected = firstScene.narrative.expected.text.trim();
  }

  const narrative = resolveTicketNarrative(
    { actual: baseActual, expected: baseExpected },
    snapshot.ticketCuration?.customTicketNarrative
  );

  const formattedSteps = formatTicketInteractions(
    snapshot.interactions ?? [],
    isEnglish,
    snapshot.ticketCuration?.customStepDescriptions
  );

  const failedRequests = (snapshot.networkEntries ?? []).filter(
    (e) =>
      (e.status !== undefined && e.status >= 400 && e.status <= 599) ||
      Boolean(e.error) ||
      Boolean(e.corsErrorStatus) ||
      Boolean(e.blockedReason)
  );
  const consoleErrors = (snapshot.consoleEntries ?? []).filter(
    (e) => e.level === "error"
  );

  return {
    isEnglish,
    formattedDateTime: formatIsoDateTime(startedAt),
    durationSec,
    envSummary,
    pageTitle,
    pageUrl,
    targetZipName,
    baseActual,
    baseExpected,
    actualDesc: narrative.actual,
    expectedDesc: narrative.expected,
    actualCustom: narrative.actualCustom,
    expectedCustom: narrative.expectedCustom,
    actualIsPlaceholder: !narrative.actual,
    formattedSteps,
    failedRequests,
    consoleErrors,
  };
}

function formatFailedRequestParts(
  req: TicketViewModel["failedRequests"][number]
) {
  return {
    method: req.method || "GET",
    statusStr: req.status ? String(req.status) : "Failed",
    statusText: req.statusText ? ` ${req.statusText}` : "",
    duration: req.durationMs ? ` (${Math.round(req.durationMs)}ms)` : "",
  };
}

function renderTicketMarkdown(vm: TicketViewModel): string {
  const { isEnglish } = vm;
  const stepLines =
    vm.formattedSteps.length === 0
      ? [isEnglish ? "- No click interactions recorded" : "- 未记录点击交互"]
      : vm.formattedSteps.map((step) => `${step.stepNum}. ${step.actionDesc}`);

  const anomalyLines: string[] = [];
  if (vm.failedRequests.length > 0) {
    anomalyLines.push(
      isEnglish
        ? `- Failed Requests (${vm.failedRequests.length}):`
        : `- 失败接口（${vm.failedRequests.length} 个）：`
    );
    vm.failedRequests.slice(0, MAX_TICKET_ANOMALIES).forEach((req) => {
      const { method, statusStr, statusText, duration } =
        formatFailedRequestParts(req);
      anomalyLines.push(
        `  - ${method} ${req.url} -> ${statusStr}${statusText}${duration}`
      );
    });
    if (vm.failedRequests.length > MAX_TICKET_ANOMALIES) {
      anomalyLines.push(
        isEnglish
          ? `  - ... (${vm.failedRequests.length} total failed requests)`
          : `  - ...（等共 ${vm.failedRequests.length} 个失败接口）`
      );
    }
  }

  if (vm.consoleErrors.length > 0) {
    anomalyLines.push(
      isEnglish
        ? `- Console Errors (${vm.consoleErrors.length}):`
        : `- 控制台报错（${vm.consoleErrors.length} 条）：`
    );
    vm.consoleErrors.slice(0, MAX_TICKET_ANOMALIES).forEach((err) => {
      anomalyLines.push(`  - ${oneLine(err.text).slice(0, 200)}`);
    });
    if (vm.consoleErrors.length > MAX_TICKET_ANOMALIES) {
      anomalyLines.push(
        isEnglish
          ? `  - ... (${vm.consoleErrors.length} total errors)`
          : `  - ...（等共 ${vm.consoleErrors.length} 条报错）`
      );
    }
  }

  if (isEnglish) {
    const actualLine = `- Actual: ${vm.actualDesc || "[Please specify the reported issue behavior here]"}`;
    const expectedLine = vm.expectedDesc
      ? `\n- Expected: ${vm.expectedDesc}`
      : "";
    const anomalySection =
      anomalyLines.length > 0
        ? `\n\n## [Captured Anomalies]\n${anomalyLines.join("\n")}`
        : "";
    return `## [Problem Description]
${actualLine}${expectedLine}

## [Environment]
- Page: ${vm.pageTitle} (${vm.pageUrl})
- Time: ${vm.formattedDateTime} (Duration: ${vm.durationSec}s)
- Environment: ${vm.envSummary}

## [Key Steps]
${stepLines.join("\n")}${anomalySection}

## [Evidence Package]
- Attachment: \`${vm.targetZipName}\` (Includes video recording, network traffic, DOM snapshots, and AI_PROMPT.md)
- AI Diagnostics: Send to your AI assistant after downloading: \`Please analyze ~/Downloads/${vm.targetZipName} using bug-lens-triage skill or according to AI_PROMPT.md\``;
  }

  const actualLine = `- 实际表现：${vm.actualDesc || "[请在此补充客户反馈的问题现象]"}`;
  const expectedLine = vm.expectedDesc
    ? `\n- 预期表现：${vm.expectedDesc}`
    : "";
  const anomalySection =
    anomalyLines.length > 0
      ? `\n\n## 【自动捕获异常】\n${anomalyLines.join("\n")}`
      : "";
  return `## 【问题说明】
${actualLine}${expectedLine}

## 【复现环境】
- 页面：${vm.pageTitle} (${vm.pageUrl})
- 时间：${vm.formattedDateTime}（录制时长 ${vm.durationSec}s）
- 环境：${vm.envSummary}

## 【关键操作步骤】
${stepLines.join("\n")}${anomalySection}

## 【证据包附件】
- 附件文件名：\`${vm.targetZipName}\`（含完整录屏、网络报文、DOM 快照与 AI_PROMPT.md）
- 研发 AI 排障：下载附件后发给 AI 助手：\`请使用 bug-lens-triage 技能或按包内 AI_PROMPT.md 分析 ~/Downloads/${vm.targetZipName}\``;
}

function renderTicketHtml(
  vm: TicketViewModel,
  snapshot: EvidencePackageSnapshot
): string {
  const { isEnglish } = vm;
  const hiddenShots =
    snapshot.ticketCuration?.excludedScreenshotInteractionIds ??
    new Set<string>();

  const assetByInteractionId = new Map<
    string,
    { bytes: Uint8Array; mimeType: string; width?: number; height?: number }
  >();
  for (const asset of snapshot.interactionAssets ?? []) {
    if (asset.interactionId && !assetByInteractionId.has(asset.interactionId)) {
      assetByInteractionId.set(asset.interactionId, asset);
    }
  }

  const stepItemsHtml =
    vm.formattedSteps.length === 0
      ? [
          `<p data-ticket-empty="steps" style="margin: 6px 0; color: #86909c;">${isEnglish ? "No click interactions recorded" : "未记录点击交互"}</p>`,
        ]
      : vm.formattedSteps.map((step) => {
          const candidateIds = step.screenshotInteractionId
            ? [
                step.screenshotInteractionId,
                ...step.interactionIds.filter(
                  (id) => id !== step.screenshotInteractionId
                ),
              ]
            : step.interactionIds;
          const isShotHidden = step.interactionIds.some((id) =>
            hiddenShots.has(id)
          );
          const assetId = candidateIds.find((id) =>
            assetByInteractionId.has(id)
          );
          const asset = assetId ? assetByInteractionId.get(assetId) : undefined;
          let imgTag = "";
          if (asset && asset.bytes.byteLength > 0 && !isShotHidden && assetId) {
            const base64 = uint8ArrayToBase64(asset.bytes);
            const sizeAttrs =
              asset.width && asset.height
                ? ` width="${asset.width}" height="${asset.height}"`
                : "";
            imgTag = `<div style="margin: 6px 0 10px 0;"><img src="data:${asset.mimeType};base64,${base64}"${sizeAttrs} data-interaction-id="${escapeHtml(assetId)}" style="max-width: 520px; width: 100%; height: auto; border: 1px solid #dcdfe6; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); display: block; cursor: zoom-in;" alt="Step ${step.stepNum} screenshot" title="${isEnglish ? "Click to enlarge" : "点击放大查看大图"}" /><div style="margin-top: 4px; font-size: 12px; color: #86909c;"><em>[${isEnglish ? `Step ${step.stepNum} Screenshot` : `步骤 ${step.stepNum} 截图`}]</em></div></div>`;
          }
          return `<div data-ticket-block="step" data-interaction-id="${escapeHtml(step.interactionId)}" data-step-ids="${escapeHtml(step.interactionIds.join(","))}" data-default-desc="${escapeHtml(step.defaultActionDesc)}" data-custom="${step.isCustomDesc}"><p style="margin: 8px 0 3px 0; line-height: 1.5;"><strong>${step.stepNum}.</strong> <span data-ticket-slot="step-desc">${escapeHtml(step.actionDesc)}</span></p>${imgTag}</div>`;
        });

  const anomalyItemsHtml: string[] = [];
  if (vm.failedRequests.length > 0) {
    const reqList = vm.failedRequests
      .slice(0, MAX_TICKET_ANOMALIES)
      .map((req) => {
        const { method, statusStr, statusText, duration } =
          formatFailedRequestParts(req);
        return `<p data-ticket-block="network" data-entry-id="${escapeHtml(req.id)}" style="margin: 2px 0 2px 14px; line-height: 1.4;">• <code>${escapeHtml(method)}</code> ${escapeHtml(req.url)} -&gt; <span style="color: #cf1322;">${escapeHtml(statusStr)}${escapeHtml(statusText)}</span>${duration}</p>`;
      })
      .join("");
    const moreReq =
      vm.failedRequests.length > MAX_TICKET_ANOMALIES
        ? `<p style="margin: 2px 0 2px 14px; font-size: 12.5px; color: #86909c;"><em>... (${vm.failedRequests.length} total failed requests)</em></p>`
        : "";
    anomalyItemsHtml.push(
      `<p style="margin: 4px 0 2px 0;">• <strong>${isEnglish ? "Failed Requests" : "失败接口"} (${vm.failedRequests.length})：</strong></p>${reqList}${moreReq}`
    );
  }

  if (vm.consoleErrors.length > 0) {
    const errList = vm.consoleErrors
      .slice(0, MAX_TICKET_ANOMALIES)
      .map(
        (err) =>
          `<p data-ticket-block="console" data-entry-id="${escapeHtml(err.id)}" style="margin: 2px 0 2px 14px; line-height: 1.4;"><code style="color: #cf1322;">${escapeHtml(oneLine(err.text).slice(0, 200))}</code></p>`
      )
      .join("");
    const moreErr =
      vm.consoleErrors.length > MAX_TICKET_ANOMALIES
        ? `<p style="margin: 2px 0 2px 14px; font-size: 12.5px; color: #86909c;"><em>... (${vm.consoleErrors.length} total errors)</em></p>`
        : "";
    anomalyItemsHtml.push(
      `<p style="margin: 4px 0 2px 0;">• <strong>${isEnglish ? "Console Errors" : "控制台报错"} (${vm.consoleErrors.length})：</strong></p>${errList}${moreErr}`
    );
  }

  const anomalySectionHtml =
    anomalyItemsHtml.length > 0
      ? `<h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #cf1322;">${isEnglish ? "【Captured Anomalies】" : "【自动捕获异常】"}</h3>${anomalyItemsHtml.join("")}`
      : "";

  const actualText =
    vm.actualDesc ||
    (isEnglish
      ? "[Please specify the reported issue behavior here]"
      : "[请在此补充客户反馈的问题现象]");
  const expectedClearedAttr =
    vm.baseExpected && vm.expectedCustom && !vm.expectedDesc
      ? ` data-base-expected="${escapeHtml(vm.baseExpected)}" data-expected-cleared="true"`
      : "";
  const expectedHtml = vm.expectedDesc
    ? `<p data-custom="${vm.expectedCustom}" data-default-text="${escapeHtml(vm.baseExpected)}" style="margin: 4px 0 8px 0;"><strong>${isEnglish ? "Expected:" : "预期表现："}</strong><span data-ticket-slot="narrative-expected">${escapeHtml(vm.expectedDesc)}</span></p>`
    : "";

  const pageUrlHtml = isSafeHttpUrl(vm.pageUrl)
    ? `<a href="${escapeHtml(vm.pageUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(vm.pageUrl)}">${escapeHtml(formatUrlForDisplay(vm.pageUrl).short)}</a>`
    : escapeHtml(vm.pageUrl);

  return `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; color: #1f2329; line-height: 1.6;">
  <h3 style="margin: 10px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Problem Description】" : "【问题说明】"}</h3>
  <p data-custom="${vm.actualCustom}" data-default-text="${escapeHtml(vm.baseActual)}"${expectedClearedAttr} style="margin: 4px 0 8px 0;"><strong>${isEnglish ? "Actual:" : "实际表现："}</strong><span data-ticket-slot="narrative-actual"${vm.actualIsPlaceholder ? ' data-placeholder="true"' : ""}>${escapeHtml(actualText)}</span></p>${expectedHtml}

  <h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Environment】" : "【复现环境】"}</h3>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Page:" : "页面："}</strong>${escapeHtml(vm.pageTitle)} (${pageUrlHtml})</p>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Time:" : "时间："}</strong>${vm.formattedDateTime} (${isEnglish ? "Duration: " : "录制时长 "}${vm.durationSec}s)</p>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Environment:" : "环境："}</strong>${escapeHtml(vm.envSummary)}</p>${anomalySectionHtml}

  <h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Key Steps】" : "【关键操作步骤】"}</h3>
  ${stepItemsHtml.join("\n  ")}

  <h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Evidence Package】" : "【证据包附件】"}</h3>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Attachment:" : "附件文件名："}</strong><code>${escapeHtml(vm.targetZipName)}</code> (${isEnglish ? "Includes recording video, network traffic, DOM snapshots, and AI_PROMPT.md" : "含完整录屏、网络报文、DOM 快照与 AI_PROMPT.md"})</p>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "AI Diagnostics:" : "研发 AI 排障："}</strong><code>${escapeHtml(isEnglish ? `Please analyze ~/Downloads/${vm.targetZipName} using bug-lens-triage skill or according to AI_PROMPT.md` : `请使用 bug-lens-triage 技能或按包内 AI_PROMPT.md 分析 ~/Downloads/${vm.targetZipName}`)}</code></p>
</div>`;
}

export function buildTicketTemplate(
  snapshot: EvidencePackageSnapshot,
  zipPathOrFilename?: string
): string {
  return renderTicketMarkdown(
    buildTicketViewModel(snapshot, zipPathOrFilename)
  );
}

export function buildTicketHtml(
  snapshot: EvidencePackageSnapshot,
  zipPathOrFilename?: string
): string {
  return renderTicketHtml(
    buildTicketViewModel(snapshot, zipPathOrFilename),
    snapshot
  );
}

export function buildTicketBundle(
  snapshot: EvidencePackageSnapshot,
  zipPathOrFilename?: string
): { markdown: string; html: string } {
  const vm = buildTicketViewModel(snapshot, zipPathOrFilename);
  return {
    markdown: renderTicketMarkdown(vm),
    html: renderTicketHtml(vm, snapshot),
  };
}
