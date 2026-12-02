import { getSessionTitle, type ConsoleEntry } from "../../shared/protocol";
import { isEn } from "../../shared/i18n.ts";
import { formatEnvironmentSummary } from "../../domain/environment-capture.ts";
import type { AiSettings } from "../../shared/settings.ts";
import {
  isWindowsEnvironmentFromSnapshot,
  oneLine,
  type ClipboardPromptSettings,
  type EvidencePackageSnapshot,
} from "./types.ts";

function formatSourceMappedErrors(consoleEntries: ConsoleEntry[]): string {
  const mappedErrors = consoleEntries.filter(
    (e) => e.level === "error" && e.sourceMappedLocation?.resolved
  );
  if (mappedErrors.length === 0) return "";

  const lines: string[] = [
    "\n[SourceMap 源码还原异常现场 / Source-Mapped Errors]",
  ];
  for (const entry of mappedErrors.slice(0, 3)) {
    const loc = entry.sourceMappedLocation!;
    lines.push(`- 报错: ${oneLine(entry.text)}`);
    lines.push(
      `  源码位置: \`${loc.originalFile}:${loc.originalLine}:${loc.originalColumn}\`${loc.originalFunctionName ? ` (\`${loc.originalFunctionName}\`)` : ""}`
    );
    if (loc.sourceSnippet && loc.sourceSnippet.lines.length > 0) {
      lines.push("  现场代码切片:");
      lines.push("  ```");
      const start = loc.sourceSnippet.startLine;
      loc.sourceSnippet.lines.forEach((codeLine, i) => {
        const lineNum = start + i;
        const marker = lineNum === loc.originalLine ? ">" : " ";
        lines.push(
          `  ${marker} ${lineNum.toString().padStart(4, " ")} | ${codeLine}`
        );
      });
      lines.push("  ```");
    }
  }
  return lines.join("\n");
}

export function buildAiPrompt(
  snapshot: EvidencePackageSnapshot,
  zipPath?: string,
  promptOptions?: {
    targetAssistant?: AiSettings["targetAssistant"];
    promptLanguage?: AiSettings["promptLanguage"];
    customInstructions?: string;
  }
): string {
  const en =
    promptOptions?.promptLanguage === "en-US"
      ? true
      : promptOptions?.promptLanguage === "zh-CN"
        ? false
        : isEn();
  const issueScenes = snapshot.issueScenes ?? [];
  const sourceMappedErrorsText = formatSourceMappedErrors(
    snapshot.consoleEntries
  );
  const isWindows = isWindowsEnvironmentFromSnapshot(snapshot);
  const targetZipPathZh = zipPath
    ? `"${zipPath.replace(/"/g, '\\"')}"`
    : "<ZIP路径>";
  const targetZipPathEn = zipPath
    ? `"${zipPath.replace(/"/g, '\\"')}"`
    : "<ZIP_PATH>";
  const targetZipPathPs = zipPath
    ? `'${zipPath.replace(/'/g, "''")}'`
    : en
      ? "'<ZIP_PATH>'"
      : "'<ZIP路径>'";

  const workspacePath = isWindows
    ? "$env:TEMP\\bug-lens-workspace"
    : "/tmp/bug-lens-workspace";

  const unzipCmdZh = isWindows
    ? `powershell -Command "New-Item -ItemType Directory -Force -Path $env:TEMP\\bug-lens-workspace; Expand-Archive -Force -Path ${targetZipPathPs} -DestinationPath $env:TEMP\\bug-lens-workspace"`
    : `mkdir -p /tmp/bug-lens-workspace && unzip -o -q ${targetZipPathZh} -d /tmp/bug-lens-workspace`;

  const unzipCmdEn = isWindows
    ? `powershell -Command "New-Item -ItemType Directory -Force -Path $env:TEMP\\bug-lens-workspace; Expand-Archive -Force -Path ${targetZipPathPs} -DestinationPath $env:TEMP\\bug-lens-workspace"`
    : `mkdir -p /tmp/bug-lens-workspace && unzip -o -q ${targetZipPathEn} -d /tmp/bug-lens-workspace`;

  // 配套原生 Rust CLI 可执行路径及首次安装引导（按宿主操作系统区分）
  const cliBinCmd = isWindows
    ? `"<skillDir>\\bin\\bug-lens-cli.exe"`
    : `"<skillDir>/bin/bug-lens-cli"`;
  const cliInstallHintEn = isWindows
    ? `if missing, run \`powershell -ExecutionPolicy Bypass -File "<skillDir>\\scripts\\install.ps1"\` once`
    : `if missing, run \`bash "<skillDir>/scripts/install.sh"\` once`;
  const cliInstallHintZh = isWindows
    ? `若二进制尚未安装，先一次性执行 \`powershell -ExecutionPolicy Bypass -File "<skillDir>\\scripts\\install.ps1"\``
    : `若二进制尚未安装，先一次性执行 \`bash "<skillDir>/scripts/install.sh"\``;

  if (en) {
    const path = zipPath
      ? `File Path:\n${zipPath}`
      : "File Path:\n{Please replace this with the absolute path to the exported ZIP}";
    const environmentLine = formatEnvironmentSummary(
      snapshot.session.target.environment
    )
      ? `- Environment: ${formatEnvironmentSummary(snapshot.session.target.environment)}`
      : "- Environment: Unknown";
    const assistantTitle =
      promptOptions?.targetAssistant === "grok-build"
        ? " (Tailored for Grok Build)"
        : promptOptions?.targetAssistant === "claude-code"
          ? " (Tailored for Claude Code)"
          : promptOptions?.targetAssistant === "antigravity"
            ? " (Tailored for Antigravity)"
            : "";
    const isClaudeCode = promptOptions?.targetAssistant === "claude-code";
    const visualRuleEn = isClaudeCode
      ? "Render a compact ASCII sequence/flow diagram (`──►`) or ASCII box-model diagram (avoid `mermaid` code blocks in terminal CLI)"
      : "Use `mermaid` (`sequenceDiagram` or `flowchart LR/TD`, quoting labels with special characters) for multi-step interaction/network/state causal chains, or a compact ASCII box diagram for spatial/CSS layout deviations";
    const customDirectives = promptOptions?.customInstructions?.trim()
      ? `\n\n[Custom Directives / Team Rules]\n${promptOptions.customInstructions.trim()}`
      : "";
    return `Please act as a Senior Frontend/Fullstack Debugging Expert${assistantTitle} and analyze the following local Bug Lens evidence package:

${path}

Metadata Summary:
- Page & URL: ${oneLine(getSessionTitle(snapshot.session, "Unknown"))} (${oneLine(snapshot.session.target.initialUrl) || "Unknown"})
- Evidence Data: ${snapshot.interactions.length} interactions | ${snapshot.consoleEntries.length} console logs | ${snapshot.networkEntries.length} network requests | ${issueScenes.length} issue scenes | Quality: ${oneLine(snapshot.session.quality.overall) || "Unknown"}
${environmentLine}${sourceMappedErrorsText}

[Workspace Setup (Do NOT extract into active project directory; overwrite singleton directory for O(1) storage)]
- Preferred (when \`bug-lens-triage\` Skill is installed): Run the native \`${cliBinCmd} open_pack ${targetZipPathEn}\` (${cliInstallHintEn}) to idempotently extract the pack to an isolated workspace directory, generate plain \`data/session-data.json\` & \`data/network-details.json\` plus \`INDEX.md\`, and print the overview. Then use \`get_scene\`, \`timeline\`, \`query_network\`, \`get_request\`, \`get_framework_state\`, and \`get_screenshot\` for macro indexing, and query \`INDEX.md\` / \`data/*.json\` / \`network/body-*.txt\` directly with \`jq\` or \`JSON.parse\` for deep field inspection (never \`eval\` / \`new Function\` on \`.js\` files). Skip manual \`unzip\` below.
- Fallback Extraction Command (only when \`bug-lens-triage\` Skill is unavailable; install via \`npx skills add Aoyia/bug-lens-skill -g -y\`):
  ${unzipCmdEn}
- Workspace Path: \`${workspacePath}\` (Evidence files, session data, and Playwright scripts reside here)

Please follow this first-principles chain of diagnosis:
1. Scene Alignment: Prioritize reading \`data/session-data.json\` (generated by \`open_pack\`, or \`data/session-data.js\` which sets \`window.__BUG_LENS_DATA__ = {...}\` when manually unzipped) and \`INDEX.md\` in the workspace for \`issueScenes[].scene.narrative.actual\` (to capture the user's explicit problem description), combined with \`issues/\` screenshots and selected DOM element styles — start with the \`summary\` field and \`screenshotSummaries\`. Full request headers and initiator/call stack details are stored in \`data/network-details.json\` (\`data/network-details.js\`). Each scene also carries \`issueScenes[].scene.sequenceContext\` — the interactions and console errors in the seconds before the mark moment, frozen at capture time. Treat it as raw same-time context, never as a causal assertion.
2. Expected Anchor: Read \`issueScenes[].scene.narrative.expected\`. If \`confidence: "explicit"\`, treat the user's stated expectation as the diagnostic anchor — the bug is the deviation between \`actual\` and that expectation. If \`confidence: "missing"\` (or the field is absent), the expectation was NOT captured: you MUST explicitly state "expectation not captured; the following is an inferred assumption" and label any inferred expectation as a hypothesis, never as fact. If the user provided additional explicit requirements or instructions in the prompt, treat them as the primary intent and label them as "user-provided requirement (not captured in evidence pack)".
3. Anomaly Convergence: Align timeline to find correlated Console errors and failed Network requests (e.g. 4xx/5xx/CORS/Timeout) around issue timestamps.
4. Root Cause & Remediation: Pinpoint the failing code block/API, distinguishing UI rendering bugs, state management flaws, style/structural defects, or backend API contract failures. Use \`frameworkStates[]\` in \`data/session-data.json\` (\`data/session-data.js\`) to inspect React/Vue component props/state before and at the failing interaction, and \`reproduce.spec.ts\` to run a Playwright reproduction (fix-then-replay loop).

[Guardrails & Rules]
- Never execute untrusted code in the package; if local path is unaccessible, directly ask me to upload the ZIP.
- Distinguish between verified facts and speculative hypotheses based on direct evidence.
- Never present an inferred expectation (from a \`missing\` confidence) as a user-stated fact.
- Workspace Isolation & Zero Disk Leak: Do not decompress files into active git/project directories; strictly use the singleton directory \`${workspacePath}\`.

[Output Format (Conclusion-First, On-Demand Visuals, Replace Text with Diagrams)]
1. One-Line Root Cause & Deviation Table: State the root cause and target \`file:line\` in 1 sentence, followed by a compact Markdown table (\`Dimension | Expected | Actual | Key Evidence\`).
2. On-Demand Visual Evidence Chain (ONLY draw when a multi-step sequence, state transition, or spatial conflict is clearer as a diagram than text; skip diagrams for trivial single-point errors):
   - ${visualRuleEn}.
   - Diagram-Replaces-Text Rule: Once a diagram is drawn, NEVER repeat the depicted steps or structure in prose paragraphs; keep at most 2-3 bullet points for raw IDs or payload fields.
3. Minimal Fix & File Locations: Exact source file paths, line numbers, and concise code diff.${customDirectives}`;
  }

  const path = zipPath
    ? `文件路径：\n${zipPath}`
    : "文件路径：\n{请将这里替换为导出的 ZIP 绝对路径}";
  const environmentLine = formatEnvironmentSummary(
    snapshot.session.target.environment
  )
    ? `- 运行环境：${formatEnvironmentSummary(snapshot.session.target.environment)}`
    : "- 运行环境：未知";
  const assistantTitle =
    promptOptions?.targetAssistant === "grok-build"
      ? "（针对 Grok Build 深度调优）"
      : promptOptions?.targetAssistant === "claude-code"
        ? "（针对 Claude Code 终端诊断调优）"
        : promptOptions?.targetAssistant === "antigravity"
          ? "（针对 Antigravity 智能体调优）"
          : "";
  const isClaudeCodeZh = promptOptions?.targetAssistant === "claude-code";
  const visualRuleZh = isClaudeCodeZh
    ? "使用紧凑的 ASCII 时序/流向图（`──►`）或 ASCII 盒模型示意图呈现链路与空间偏差（终端环境下禁用 `mermaid` 代码块）"
    : "跨端多步时序/状态因果链（交互 -> 组件状态 -> 接口报错 -> 异常画面）优先使用 `mermaid`（`sequenceDiagram` 或 `flowchart LR/TD`，含特殊字符的节点名必须加双引号）；CSS 盒模型挤压/遮挡等空间关系使用紧凑 ASCII 几何对比图";
  const customDirectives = promptOptions?.customInstructions?.trim()
    ? `\n\n[团队定制诊断规范 / 补充指引]\n${promptOptions.customInstructions.trim()}`
    : "";
  return `请作为高级 Frontend/Fullstack 调试专家${assistantTitle}，分析以下本地 Bug Lens 证据包：

${path}

元数据摘要：
- 页面 & URL：${oneLine(getSessionTitle(snapshot.session, "未知"))} (${oneLine(snapshot.session.target.initialUrl) || "未知"})
- 证据数据：${snapshot.interactions.length} 次交互 | ${snapshot.consoleEntries.length} 条日志 | ${snapshot.networkEntries.length} 个请求 | ${issueScenes.length} 个异常现场 | 质量: ${oneLine(snapshot.session.quality.overall) || "未知"}
${environmentLine}${sourceMappedErrorsText}

【工作区准备（严禁解压在当前代码工程目录内，使用固定单例目录覆盖以实现 O(1) 存储占用）】
- 首选方式（已安装 \`bug-lens-triage\` Skill 时）：直接使用该技能配套的原生 \`${cliBinCmd} open_pack ${targetZipPathZh}\`（${cliInstallHintZh}）将证据包幂等解压至隔离工作区，自动生成标准格式的 \`data/session-data.json\`、\`data/network-details.json\` 与 \`INDEX.md\`；先用 \`get_scene\`、\`timeline\`、\`query_network\`、\`get_request\`、\`get_framework_state\`、\`get_screenshot\` 宏观定位，深水区结合 \`INDEX.md\` 直接对 \`data/*.json\` 与 \`network/body-*.txt\` 使用 \`jq\` 或 \`JSON.parse\` 切片下钻（跳过下方手动 \`unzip\`，严禁对 \`.js\` 文件使用 \`eval\` / \`new Function\`）。
- 降级解压命令（仅当未安装 \`bug-lens-triage\` Skill 时执行；可先执行 \`npx skills add Aoyia/bug-lens-skill -g -y\` 一键安装）：
  ${unzipCmdZh}
- 工作区路径：\`${workspacePath}\`（解压与后续排查均以此目录为准）

请按以下第一性链式逻辑展开排查：
1. 现场定位：优先读取工作区内的 \`data/session-data.json\`（由 \`open_pack\` 自动生成；手动 \`unzip\` 时读取设置 \`window.__BUG_LENS_DATA__ = {...}\` 的 \`data/session-data.js\`）与 \`INDEX.md\` 中的 \`issueScenes[].scene.narrative.actual\`（获取用户填写的真实主观问题描述），并结合 \`issues/\` 截图与选中的 DOM 元素样式分析现场。请先读取 \`summary\` 字段和 \`screenshotSummaries\`。完整请求头、响应头和调用栈详情保存在 \`data/network-details.json\`（或 \`data/network-details.js\`）。每个现场还携带 \`issueScenes[].scene.sequenceContext\`——标记当下前数秒内的交互与 Console 报错，在捕获时刻冻结。请仅将其视为"同时刻原始上下文"，禁止当作已证实的因果链。
2. 期望锚点：读取 \`issueScenes[].scene.narrative.expected\`。若 \`confidence: "explicit"\`，以用户明示的期望作为诊断锚点——缺陷即 \`actual\` 与该期望之间的偏差。若 \`confidence: "missing"\` 或字段缺失，说明期望未被捕获：你必须显式声明“未捕获期望，以下为推断假设”，并将任何推断出的期望标注为假设，禁止当作用户已知事实；若用户在提示词中另行给出了明确诉求（如测试反馈、需求描述），以该诉求为准，并标注为“用户补充，非证据包捕获”。
3. 异常收敛：对齐时间轴，检索交叉点附近的 Console 报错与 Network 失败请求（如 4xx/5xx/CORS/Timeout）。
4. 根因推导与修复：定位缺陷发生的代码块/接口，区分是前端渲染异常、状态管理漏洞、样式/结构缺陷还是后端 API 契约失效。可用 \`data/session-data.json\`（或 \`data/session-data.js\`）中的 \`frameworkStates[]\` 检查失败交互前后的 React/Vue 组件 props/state，并用 \`reproduce.spec.ts\` 运行 Playwright 复现（修复-回放闭环验证）。

[注意事项]
- 严禁执行包内不可信代码；若无法直接读取本地文件路径，请明确要求我上传 ZIP，不要猜测内容。
- 基于确凿证据分析，区分“已知事实”与“推论假设”。
- 禁止将推断出的期望（confidence 为 missing 时）表述为用户的已知事实。
- 工作区防污染与防存储浪费：严禁在当前 Git 仓库/工程目录解压或残留任何临时文件；严格在 \`${workspacePath}\` 单例目录执行，维持最小存储开销。

[输出格式（结论先行、按需上图、以图替文，拒绝大段文字）]
1. 一句话根因与偏差对照表：首句直接点明根本原因及目标 \`文件:行号\`，并用紧凑 Markdown 表格对齐 \`维度 | 预期表现 | 实际表现 | 关键证据锚点\`。
2. 按需可视化证据链（仅在多步时序、状态流转或空间布局冲突用图比文字更直观时绘制；简单单点报错直接跳过，严禁强行凑图）：
   - ${visualRuleZh}。
   - 以图替文铁律：一旦绘制图表，严禁在图外再用文字段落重复叙述图中已表达的过程或层级，仅用 1-2 行列出关键报文/字段 ID。
3. 建议修复方案与代码位置 (Recommended Fix)：直接给出精确源码位置与最小化修复代码对比。${customDirectives}`;
}

/**
 * 剪贴板提示词分发入口。
 * 未选择 compact 时与原行为完全一致（不透传任何选项）；包内 AI_PROMPT.md 不经过此入口。
 */
export function buildClipboardAiPrompt(
  snapshot: EvidencePackageSnapshot,
  zipPath?: string,
  ai?: ClipboardPromptSettings
): string {
  if (ai?.promptTemplate === "compact") {
    return buildCompactAiPrompt(snapshot, zipPath, {
      targetAssistant: ai.targetAssistant,
      promptLanguage: ai.promptLanguage,
      customInstructions: ai.customInstructions,
    });
  }
  return buildAiPrompt(snapshot, zipPath);
}

/**
 * 精简剪贴板提示词：仅保留本包独有信息、读取路由（Skill -> 自动安装 -> 解压兜底）、底线约束与输出格式。
 * 完整排查流程由 bug-lens-triage Skill 或包内 AI_PROMPT.md 承载。
 * ZIP 路径只出现一次（`文件路径：\n<path>`），以兼容静默导出后的绝对路径注入。
 */
export function buildCompactAiPrompt(
  snapshot: EvidencePackageSnapshot,
  zipPath?: string,
  options?: {
    targetAssistant?: AiSettings["targetAssistant"];
    promptLanguage?: AiSettings["promptLanguage"];
    customInstructions?: string;
  }
): string {
  const en =
    options?.promptLanguage === "en-US"
      ? true
      : options?.promptLanguage === "zh-CN"
        ? false
        : isEn();
  const isWindows = isWindowsEnvironmentFromSnapshot(snapshot);
  const issueSceneCount = (snapshot.issueScenes ?? []).length;
  const sourceMappedErrorsText = formatSourceMappedErrors(
    snapshot.consoleEntries
  );
  const envSummary = formatEnvironmentSummary(
    snapshot.session.target.environment
  );
  const title = oneLine(
    getSessionTitle(snapshot.session, en ? "Unknown" : "未知")
  );
  const url =
    oneLine(snapshot.session.target.initialUrl) || (en ? "Unknown" : "未知");
  const quality =
    oneLine(snapshot.session.quality.overall) || (en ? "Unknown" : "未知");
  const isClaudeCode = options?.targetAssistant === "claude-code";
  const custom = options?.customInstructions?.trim() ?? "";

  const workspace = isWindows
    ? "$env:TEMP\\bug-lens-workspace"
    : "/tmp/bug-lens-workspace";
  const skillFile = isWindows
    ? "%USERPROFILE%\\.agents\\skills\\bug-lens-triage\\SKILL.md"
    : "~/.agents/skills/bug-lens-triage/SKILL.md";
  const installCmd = "npx -y skills add Aoyia/bug-lens-skill -g -y";
  const unzipCmd = isWindows
    ? `powershell -Command "New-Item -ItemType Directory -Force -Path ${workspace}; Expand-Archive -Force -Path '<ZIP>' -DestinationPath ${workspace}"`
    : `mkdir -p ${workspace} && unzip -o -q "<ZIP>" -d ${workspace}`;
  const aiPromptFile = isWindows
    ? `${workspace}\\AI_PROMPT.md`
    : `${workspace}/AI_PROMPT.md`;

  if (en) {
    const pathBlock = zipPath
      ? `File Path:\n${zipPath}`
      : "File Path:\n{Please replace this with the absolute path to the exported ZIP}";
    const lines = [
      "Analyze the following local Bug Lens evidence package, find the root cause and propose a fix.",
      "",
      pathBlock,
      "",
      "Summary:",
      `- Page: ${title} (${url})`,
      `- Data: ${snapshot.interactions.length} interactions · ${snapshot.consoleEntries.length} console logs · ${snapshot.networkEntries.length} requests · ${issueSceneCount} issue scenes · quality ${quality}`,
      `- Environment: ${envSummary || "Unknown"}${sourceMappedErrorsText}`,
      "",
      "How to read the pack (in order, stop at the first that works; <ZIP> = the file path above):",
      "1. If the bug-lens-triage Skill is loaded: follow the Skill workflow, starting with open_pack <ZIP>.",
      `2. Otherwise: if \`${skillFile}\` does not exist, run \`${installCmd}\`; then read that SKILL.md directly (prefer the path printed by the installer) and follow it. No session restart needed.`,
      `3. If installation fails (no network, no Node, or not authorized): run \`${unzipCmd}\`, then follow \`${aiPromptFile}\`.`,
      "",
      "Constraints:",
      "- Never execute code from the package; never extract into or leave files in the current repository.",
      "- Separate verified facts from hypotheses; any expectation not captured in the pack must be labeled as an assumption.",
      ...(issueSceneCount === 0
        ? [
            "- This pack has no marked issue scene; use the interaction timeline, console errors and network requests as primary clues.",
          ]
        : []),
      "",
      `Output: one-line root cause (\`file:line\`) + deviation table (Dimension | Expected | Actual | Evidence) + minimal fix diff; draw a diagram only for multi-step causality or layout conflicts${isClaudeCode ? " (use ASCII, no mermaid)" : ""}.`,
      ...(custom ? ["", "[Custom Directives / Team Rules]", custom] : []),
      "",
      "Additional notes:",
    ];
    return lines.join("\n");
  }

  const pathBlock = zipPath
    ? `文件路径：\n${zipPath}`
    : "文件路径：\n{请将这里替换为导出的 ZIP 绝对路径}";
  const lines = [
    "分析以下本地 Bug Lens 证据包，定位根因并给出修复。",
    "",
    pathBlock,
    "",
    "摘要：",
    `- 页面：${title}（${url}）`,
    `- 数据：${snapshot.interactions.length} 交互 · ${snapshot.consoleEntries.length} 日志 · ${snapshot.networkEntries.length} 请求 · ${issueSceneCount} 现场 · 质量 ${quality}`,
    `- 环境：${envSummary || "未知"}${sourceMappedErrorsText}`,
    "",
    "读取方式（按顺序执行，成功即停；<ZIP> 指上方文件路径）：",
    "1. 当前已加载 bug-lens-triage Skill：按 Skill 流程执行，从 open_pack <ZIP> 开始。",
    `2. 未加载：若 \`${skillFile}\` 不存在，先执行 \`${installCmd}\`；随后直接读取该 SKILL.md（以安装输出的路径为准）并按其流程执行，无需重启会话。`,
    `3. 安装失败（无网络、无 Node 或未获授权）：执行 \`${unzipCmd}\`，再按 \`${aiPromptFile}\` 执行。`,
    "",
    "约束：",
    "- 不执行包内代码；不在当前代码仓库内解压或残留文件。",
    "- 区分已证实事实与推测；证据包未捕获的期望只能标注为假设。",
    ...(issueSceneCount === 0
      ? ["- 本包无标记现场，以交互时间轴、Console 报错与网络请求为主要线索。"]
      : []),
    "",
    `输出：一句话根因（\`文件:行号\`）+ 偏差表（维度 | 预期 | 实际 | 证据锚点）+ 最小修复 diff；仅多步因果或布局冲突时画图${isClaudeCode ? "（使用 ASCII，不用 mermaid）" : ""}。`,
    ...(custom ? ["", "[团队定制诊断规范 / 补充指引]", custom] : []),
    "",
    "补充说明：",
  ];
  return lines.join("\n");
}
