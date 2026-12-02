import {
  getSessionTitle,
  type CustomTicketNarrative,
  type InteractionRecord,
} from "../../shared/protocol";
import { isEn } from "../../shared/i18n.ts";
import { resolveTicketTargetZipName } from "../../shared/export-filename.ts";
import { escapeHtml } from "../../shared/html-escape.ts";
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

const escapeText = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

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

export function buildTicketTemplate(
  snapshot: EvidencePackageSnapshot,
  zipPathOrFilename?: string
): string {
  const isEnglish = isEn();
  const session = snapshot.session;
  const startedAt =
    session.timeline?.startedAtEpochMs ??
    session.timeline?.createdAtEpochMs ??
    Date.now();
  const durationSec = Math.round((session.timeline?.durationMs ?? 0) / 1000);
  const envSummary =
    formatEnvironmentSummary(session.target?.environment) ||
    (isEnglish ? "Unknown" : "未知");
  const pageTitle = oneLine(
    getSessionTitle(session, isEnglish ? "Unknown" : "未知")
  );
  const pageUrl =
    oneLine(session.target?.initialUrl) || (isEnglish ? "Unknown" : "未知");

  const targetZipName = resolveTicketTargetZipName(
    session.id,
    zipPathOrFilename
  );

  // 1. 问题说明
  let actualDesc = "";
  let expectedDesc = "";
  if (snapshot.issueScenes && snapshot.issueScenes.length > 0) {
    const scene = snapshot.issueScenes[0];
    if (scene.narrative?.actual?.trim()) {
      actualDesc = scene.narrative.actual.trim();
    }
    if (
      scene.narrative?.expected?.text?.trim() &&
      scene.narrative.expected.confidence === "explicit"
    ) {
      expectedDesc = scene.narrative.expected.text.trim();
    }
  }

  // 2. 关键操作步骤（全量已生效步骤）
  const narrative = resolveTicketNarrative(
    { actual: actualDesc, expected: expectedDesc },
    snapshot.ticketCuration?.customTicketNarrative
  );
  actualDesc = narrative.actual;
  expectedDesc = narrative.expected;
  const interactions = snapshot.interactions ?? [];
  const stepLines: string[] = [];
  const formattedSteps = formatTicketInteractions(
    interactions,
    isEnglish,
    snapshot.ticketCuration?.customStepDescriptions
  );
  if (formattedSteps.length === 0) {
    stepLines.push(
      isEnglish ? "- No click interactions recorded" : "- 未记录点击交互"
    );
  } else {
    for (const step of formattedSteps) {
      stepLines.push(`${step.stepNum}. ${step.actionDesc}`);
    }
  }

  // 3. 自动捕获异常（仅存在异常时输出）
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

  const anomalyLines: string[] = [];
  if (failedRequests.length > 0) {
    anomalyLines.push(
      isEnglish
        ? `- Failed Requests (${failedRequests.length}):`
        : `- 失败接口（${failedRequests.length} 个）：`
    );
    const maxReqs = 5;
    failedRequests.slice(0, maxReqs).forEach((req) => {
      const method = req.method || "GET";
      const statusStr = req.status ? String(req.status) : "Failed";
      const statusText = req.statusText ? ` ${req.statusText}` : "";
      const duration = req.durationMs
        ? ` (${Math.round(req.durationMs)}ms)`
        : "";
      anomalyLines.push(
        `  - ${method} ${req.url} -> ${statusStr}${statusText}${duration}`
      );
    });
    if (failedRequests.length > maxReqs) {
      anomalyLines.push(
        isEnglish
          ? `  - ... (${failedRequests.length} total failed requests)`
          : `  - ...（等共 ${failedRequests.length} 个失败接口）`
      );
    }
  }

  if (consoleErrors.length > 0) {
    anomalyLines.push(
      isEnglish
        ? `- Console Errors (${consoleErrors.length}):`
        : `- 控制台报错（${consoleErrors.length} 条）：`
    );
    const maxErrors = 5;
    consoleErrors.slice(0, maxErrors).forEach((err) => {
      anomalyLines.push(`  - ${oneLine(err.text).slice(0, 200)}`);
    });
    if (consoleErrors.length > maxErrors) {
      anomalyLines.push(
        isEnglish
          ? `  - ... (${consoleErrors.length} total errors)`
          : `  - ...（等共 ${consoleErrors.length} 条报错）`
      );
    }
  }

  const formattedDateTime = formatIsoDateTime(startedAt);

  if (isEnglish) {
    const actualLine = `- Actual: ${actualDesc || "[Please specify the reported issue behavior here]"}`;
    const expectedLine = expectedDesc ? `\n- Expected: ${expectedDesc}` : "";
    const anomalySection =
      anomalyLines.length > 0
        ? `\n\n## [Captured Anomalies]\n${anomalyLines.join("\n")}`
        : "";
    return `## [Problem Description]
${actualLine}${expectedLine}

## [Environment]
- Page: ${pageTitle} (${pageUrl})
- Time: ${formattedDateTime} (Duration: ${durationSec}s)
- Environment: ${envSummary}

## [Key Steps]
${stepLines.join("\n")}${anomalySection}

## [Evidence Package]
- Attachment: \`${targetZipName}\` (Includes video recording, network traffic, DOM snapshots, and AI_PROMPT.md)
- AI Diagnostics: Send to your AI assistant after downloading: \`Please analyze ~/Downloads/${targetZipName} using bug-lens-triage skill or according to AI_PROMPT.md\``;
  }

  const actualLine = `- 实际表现：${actualDesc || "[请在此补充客户反馈的问题现象]"}`;
  const expectedLine = expectedDesc ? `\n- 预期表现：${expectedDesc}` : "";
  const anomalySection =
    anomalyLines.length > 0
      ? `\n\n## 【自动捕获异常】\n${anomalyLines.join("\n")}`
      : "";
  return `## 【问题说明】
${actualLine}${expectedLine}

## 【复现环境】
- 页面：${pageTitle} (${pageUrl})
- 时间：${formattedDateTime}（录制时长 ${durationSec}s）
- 环境：${envSummary}

## 【关键操作步骤】
${stepLines.join("\n")}${anomalySection}

## 【证据包附件】
- 附件文件名：\`${targetZipName}\`（含完整录屏、网络报文、DOM 快照与 AI_PROMPT.md）
- 研发 AI 排障：下载附件后发给 AI 助手：\`请使用 bug-lens-triage 技能或按包内 AI_PROMPT.md 分析 ~/Downloads/${targetZipName}\``;
}

export function buildTicketHtml(
  snapshot: EvidencePackageSnapshot,
  zipPathOrFilename?: string
): string {
  const isEnglish = isEn();
  const session = snapshot.session;
  const startedAt =
    session.timeline?.startedAtEpochMs ??
    session.timeline?.createdAtEpochMs ??
    Date.now();
  const durationSec = Math.round((session.timeline?.durationMs ?? 0) / 1000);
  const envSummary =
    formatEnvironmentSummary(session.target?.environment) ||
    (isEnglish ? "Unknown" : "未知");
  const pageTitle = oneLine(
    getSessionTitle(session, isEnglish ? "Unknown" : "未知")
  );
  const pageUrl =
    oneLine(session.target?.initialUrl) || (isEnglish ? "Unknown" : "未知");

  const targetZipName = resolveTicketTargetZipName(
    session.id,
    zipPathOrFilename
  );

  // 1. 问题说明
  let actualDesc = "";
  let expectedDesc = "";
  if (snapshot.issueScenes && snapshot.issueScenes.length > 0) {
    const scene = snapshot.issueScenes[0];
    if (scene.narrative?.actual?.trim()) {
      actualDesc = scene.narrative.actual.trim();
    }
    if (
      scene.narrative?.expected?.text?.trim() &&
      scene.narrative.expected.confidence === "explicit"
    ) {
      expectedDesc = scene.narrative.expected.text.trim();
    }
  }

  const baseActual = actualDesc;
  const baseExpected = expectedDesc;
  const narrative = resolveTicketNarrative(
    { actual: baseActual, expected: baseExpected },
    snapshot.ticketCuration?.customTicketNarrative
  );
  const actualIsPlaceholder = !narrative.actual;
  actualDesc = narrative.actual;
  expectedDesc = narrative.expected;
  const hiddenShots =
    snapshot.ticketCuration?.excludedScreenshotInteractionIds ??
    new Set<string>();

  // 建立步骤截图查找映射
  const assetByInteractionId = new Map<
    string,
    { bytes: Uint8Array; mimeType: string; width?: number; height?: number }
  >();
  if (snapshot.interactionAssets) {
    for (const asset of snapshot.interactionAssets) {
      if (
        asset.interactionId &&
        !assetByInteractionId.has(asset.interactionId)
      ) {
        assetByInteractionId.set(asset.interactionId, asset);
      }
    }
  }

  // 2. 关键操作步骤列表与内嵌截图
  const interactions = snapshot.interactions ?? [];
  const stepItemsHtml: string[] = [];
  const formattedSteps = formatTicketInteractions(
    interactions,
    isEnglish,
    snapshot.ticketCuration?.customStepDescriptions
  );
  if (formattedSteps.length === 0) {
    stepItemsHtml.push(
      `<p data-ticket-empty="steps" style="margin: 6px 0; color: #86909c;">${isEnglish ? "No click interactions recorded" : "未记录点击交互"}</p>`
    );
  } else {
    formattedSteps.forEach((step) => {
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
      const assetId = candidateIds.find((id) => assetByInteractionId.has(id));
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

      stepItemsHtml.push(
        `<div data-ticket-block="step" data-interaction-id="${escapeHtml(step.interactionId)}" data-step-ids="${escapeHtml(step.interactionIds.join(","))}" data-default-desc="${escapeHtml(step.defaultActionDesc)}" data-custom="${step.isCustomDesc}"><p style="margin: 8px 0 3px 0; line-height: 1.5;"><strong>${step.stepNum}.</strong> <span data-ticket-slot="step-desc">${escapeText(step.actionDesc)}</span></p>${imgTag}</div>`
      );
    });
  }

  // 3. 自动捕获异常（仅存在异常时输出）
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

  const anomalyItemsHtml: string[] = [];
  if (failedRequests.length > 0) {
    const maxReqs = 5;
    const reqList = failedRequests
      .slice(0, maxReqs)
      .map((req) => {
        const method = req.method || "GET";
        const statusStr = req.status ? String(req.status) : "Failed";
        const statusText = req.statusText ? ` ${req.statusText}` : "";
        const duration = req.durationMs
          ? ` (${Math.round(req.durationMs)}ms)`
          : "";
        return `<p data-ticket-block="network" data-entry-id="${escapeHtml(req.id)}" style="margin: 2px 0 2px 14px; line-height: 1.4;">• <code>${escapeText(method)}</code> ${escapeText(req.url)} -&gt; <span style="color: #cf1322;">${escapeText(statusStr)}${escapeText(statusText)}</span>${duration}</p>`;
      })
      .join("");
    const moreReq =
      failedRequests.length > maxReqs
        ? `<p style="margin: 2px 0 2px 14px; font-size: 12.5px; color: #86909c;"><em>... (${failedRequests.length} total failed requests)</em></p>`
        : "";
    anomalyItemsHtml.push(
      `<p style="margin: 4px 0 2px 0;">• <strong>${isEnglish ? "Failed Requests" : "失败接口"} (${failedRequests.length})：</strong></p>${reqList}${moreReq}`
    );
  }

  if (consoleErrors.length > 0) {
    const maxErrors = 5;
    const errList = consoleErrors
      .slice(0, maxErrors)
      .map(
        (err) =>
          `<p data-ticket-block="console" data-entry-id="${escapeHtml(err.id)}" style="margin: 2px 0 2px 14px; line-height: 1.4;"><code style="color: #cf1322;">${escapeText(oneLine(err.text).slice(0, 200))}</code></p>`
      )
      .join("");
    const moreErr =
      consoleErrors.length > maxErrors
        ? `<p style="margin: 2px 0 2px 14px; font-size: 12.5px; color: #86909c;"><em>... (${consoleErrors.length} total errors)</em></p>`
        : "";
    anomalyItemsHtml.push(
      `<p style="margin: 4px 0 2px 0;">• <strong>${isEnglish ? "Console Errors" : "控制台报错"} (${consoleErrors.length})：</strong></p>${errList}${moreErr}`
    );
  }

  const formattedDateTime = formatIsoDateTime(startedAt);

  const anomalySectionHtml =
    anomalyItemsHtml.length > 0
      ? `<h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #cf1322;">${isEnglish ? "【Captured Anomalies】" : "【自动捕获异常】"}</h3>${anomalyItemsHtml.join("")}`
      : "";

  const actualText =
    actualDesc ||
    (isEnglish
      ? "[Please specify the reported issue behavior here]"
      : "[请在此补充客户反馈的问题现象]");
  const expectedClearedAttr =
    baseExpected && narrative.expectedCustom && !expectedDesc
      ? ` data-base-expected="${escapeHtml(baseExpected)}" data-expected-cleared="true"`
      : "";
  const expectedHtml = expectedDesc
    ? `<p data-custom="${narrative.expectedCustom}" data-default-text="${escapeHtml(baseExpected)}" style="margin: 4px 0 8px 0;"><strong>${isEnglish ? "Expected:" : "预期表现："}</strong><span data-ticket-slot="narrative-expected">${escapeText(expectedDesc)}</span></p>`
    : "";

  const pageUrlHtml = isSafeHttpUrl(pageUrl)
    ? `<a href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener noreferrer">${escapeText(pageUrl)}</a>`
    : escapeText(pageUrl);

  return `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; color: #1f2329; line-height: 1.6;">
  <h3 style="margin: 10px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Problem Description】" : "【问题说明】"}</h3>
  <p data-custom="${narrative.actualCustom}" data-default-text="${escapeHtml(baseActual)}"${expectedClearedAttr} style="margin: 4px 0 8px 0;"><strong>${isEnglish ? "Actual:" : "实际表现："}</strong><span data-ticket-slot="narrative-actual"${actualIsPlaceholder ? ' data-placeholder="true"' : ""}>${escapeText(actualText)}</span></p>${expectedHtml}

  <h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Environment】" : "【复现环境】"}</h3>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Page:" : "页面："}</strong>${escapeText(pageTitle)} (${pageUrlHtml})</p>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Time:" : "时间："}</strong>${formattedDateTime} (${isEnglish ? "Duration: " : "录制时长 "}${durationSec}s)</p>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Environment:" : "环境："}</strong>${escapeText(envSummary)}</p>${anomalySectionHtml}

  <h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Key Steps】" : "【关键操作步骤】"}</h3>
  ${stepItemsHtml.join("\n  ")}

  <h3 style="margin: 14px 0 6px 0; font-size: 15px; font-weight: 600; color: #1f2329;">${isEnglish ? "【Evidence Package】" : "【证据包附件】"}</h3>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "Attachment:" : "附件文件名："}</strong><code>${escapeText(targetZipName)}</code> (${isEnglish ? "Includes recording video, network traffic, DOM snapshots, and AI_PROMPT.md" : "含完整录屏、网络报文、DOM 快照与 AI_PROMPT.md"})</p>
  <p style="margin: 3px 0; line-height: 1.5;">• <strong>${isEnglish ? "AI Diagnostics:" : "研发 AI 排障："}</strong><code>${escapeText(isEnglish ? `Please analyze ~/Downloads/${targetZipName} using bug-lens-triage skill or according to AI_PROMPT.md` : `请使用 bug-lens-triage 技能或按包内 AI_PROMPT.md 分析 ~/Downloads/${targetZipName}`)}</code></p>
</div>`;
}

export function buildTicketBundle(
  snapshot: EvidencePackageSnapshot,
  zipPathOrFilename?: string
): { markdown: string; html: string } {
  return {
    markdown: buildTicketTemplate(snapshot, zipPathOrFilename),
    html: buildTicketHtml(snapshot, zipPathOrFilename),
  };
}
