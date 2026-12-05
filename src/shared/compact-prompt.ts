import type { AiSettings } from "./protocol";

export interface CompactPromptHeaderOptions {
  en: boolean;
  packKind: "session" | "screenshot";
  zipPath?: string;
  targetAssistant?: AiSettings["targetAssistant"];
  customInstructions?: string;
  isWindows: boolean;
  summaryLines: string[];
  extraConstraints?: string[];
  extraFooterNotice?: string;
}

/**
 * 构建会话包与截图批注包共用的 A/B/C 精简剪贴板提示词控制头。
 * 保持 `文件路径：\n<path>` / `File Path:\n<path>` 锚点不变，兼容静默导出绝对路径注入。
 */
export function buildCompactControlHeader(
  opts: CompactPromptHeaderOptions
): string {
  const {
    en,
    packKind,
    zipPath,
    targetAssistant,
    customInstructions,
    isWindows,
    summaryLines,
    extraConstraints = [],
    extraFooterNotice,
  } = opts;

  const isClaudeCode = targetAssistant === "claude-code";
  const custom = customInstructions?.trim() ?? "";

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
  const promptFileName =
    packKind === "screenshot" ? "ai-prompt.md" : "AI_PROMPT.md";
  const aiPromptFile = isWindows
    ? `${workspace}\\${promptFileName}`
    : `${workspace}/${promptFileName}`;
  const screenshotFile = isWindows
    ? `${workspace}\\screenshot.jpg`
    : `${workspace}/screenshot.jpg`;

  if (en) {
    const intro =
      packKind === "screenshot"
        ? "Analyze this Bug Lens screenshot pack via the bug-lens-triage Skill (inspect screenshot.jpg; default A, change the last letter to switch):"
        : "Analyze this Bug Lens evidence pack via the bug-lens-triage Skill (default A, change the last letter to switch):";
    const modeC =
      packKind === "screenshot"
        ? "- [C] Repro, fix & verify: use screenshot & page context to reproduce -> fix -> verify"
        : "- [C] Repro, fix & verify: use interactions & reproduce.spec.ts as a repro recipe to reproduce -> fix -> verify";
    const pathBlock = zipPath
      ? `File Path:\n${zipPath}`
      : "File Path:\n{Please replace this with the absolute path to the exported ZIP}";
    const fallbackLine =
      packKind === "screenshot"
        ? `Fallback: if \`${skillFile}\` is missing, run \`${installCmd}\` and read it (no restart needed); offline: run \`${unzipCmd}\`, view \`${screenshotFile}\` and read \`${aiPromptFile}\`.`
        : `Fallback: if \`${skillFile}\` is missing, run \`${installCmd}\` and read it (no restart needed); offline: run \`${unzipCmd}\` and read \`${aiPromptFile}\`.`;
    const constraintItems = [
      "never execute package code",
      "never extract into active repo",
      "label uncaptured expectations as assumptions",
      ...extraConstraints,
      ...(isClaudeCode ? ["use ASCII diagrams only, avoid mermaid"] : []),
    ];

    const lines = [
      intro,
      "Mode:",
      "- [A] Diagnose only: read-only root-cause analysis, do not edit code or launch a browser",
      "- [B] Direct fix: skip browser repro, edit code directly and run typecheck/unit tests",
      modeC,
      "",
      pathBlock,
      "",
      "Summary:",
      ...summaryLines,
      ...(extraFooterNotice ? [extraFooterNotice] : []),
      fallbackLine,
      `Constraints: ${constraintItems.join("; ")}.`,
      ...(custom ? [`Custom Directives: ${custom}`] : []),
      "",
      "Choice/Notes: A",
    ];
    return lines.join("\n");
  }

  const intro =
    packKind === "screenshot"
      ? "请按 bug-lens-triage Skill 分析以下 Bug Lens 截图证据包（必须查看 screenshot.jpg；默认 A，改末尾字母即可切换）："
      : "请按 bug-lens-triage Skill 分析以下 Bug Lens 证据包（默认 A，改末尾字母即可切换）：";
  const modeC =
    packKind === "screenshot"
      ? "- [C] 复现、修复并验证：结合截图与页面上下文复现 → 修复 → 验证"
      : "- [C] 复现、修复并验证：参考交互与 reproduce.spec.ts 复现 → 修复 → 验证";
  const pathBlock = zipPath
    ? `文件路径：\n${zipPath}`
    : "文件路径：\n{请将这里替换为导出的 ZIP 绝对路径}";
  const fallbackLine =
    packKind === "screenshot"
      ? `读取兜底：若 \`${skillFile}\` 不存在，先执行 \`${installCmd}\` 并读取该文件（无需重启）；无网络则执行 \`${unzipCmd}\`，查看 \`${screenshotFile}\` 后按 \`${aiPromptFile}\` 执行。`
      : `读取兜底：若 \`${skillFile}\` 不存在，先执行 \`${installCmd}\` 并读取该文件（无需重启）；无网络则执行 \`${unzipCmd}\` 后按 \`${aiPromptFile}\` 执行。`;
  const constraintItems = [
    "不执行包内代码",
    "不在当前仓库解压残留",
    "未捕获预期须标为假设",
    ...extraConstraints,
    ...(isClaudeCode ? ["仅使用 ASCII 图，不用 mermaid"] : []),
  ];

  const lines = [
    intro,
    "模式：",
    "- [A] 仅定位：只读分析根因与方案，不改码、不跑浏览器",
    "- [B] 直接修：跳过复现，定位后直接改码 + 跑类型/单测",
    modeC,
    "",
    pathBlock,
    "",
    "摘要：",
    ...summaryLines,
    ...(extraFooterNotice ? [extraFooterNotice] : []),
    fallbackLine,
    `约束：${constraintItems.join("；")}。`,
    ...(custom ? [`定制要求：${custom}`] : []),
    "",
    "选择/补充：A",
  ];
  return lines.join("\n");
}
