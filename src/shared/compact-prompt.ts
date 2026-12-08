import type { AiSettings } from "./protocol";

export interface PromptWorkspaceEnv {
  targetZipPath: string;
  targetZipPathPs: string;
  workspacePath: string;
  unzipCmd: string;
  cliBinCmd: string;
  cliInstallHint: string;
}

/** 统一解析提示词语言偏好（覆盖 zh-CN / en-US / auto） */
export function resolvePromptIsEn(
  promptLanguage: AiSettings["promptLanguage"] | undefined,
  fallbackIsEn: boolean
): boolean {
  if (promptLanguage === "en-US") return true;
  if (promptLanguage === "zh-CN") return false;
  return fallbackIsEn;
}

/** 统一构造 ZIP 路径区块，保持 `文件路径：\n<path>` / `File Path:\n<path>` 静默导出注入锚点 */
export function buildZipPathBlock(en: boolean, zipPath?: string): string {
  if (en) {
    return zipPath
      ? `File Path:\n${zipPath}`
      : "File Path:\n{Please replace this with the absolute path to the exported ZIP}";
  }
  return zipPath
    ? `文件路径：\n${zipPath}`
    : "文件路径：\n{请将这里替换为导出的 ZIP 绝对路径}";
}

/** 统一构造跨平台（Windows / POSIX）单例工作区解压与原生 Rust CLI 路由参数 */
export function resolvePromptWorkspaceEnv(
  isWindows: boolean,
  en: boolean,
  zipPath?: string
): PromptWorkspaceEnv {
  const placeholder = en ? "<ZIP_PATH>" : "<ZIP路径>";
  const targetZipPath = zipPath
    ? `"${zipPath.replace(/"/g, '\\"')}"`
    : placeholder;
  const targetZipPathPs = zipPath
    ? `'${zipPath.replace(/'/g, "''")}'`
    : `'${placeholder}'`;
  const workspacePath = isWindows
    ? "$env:TEMP\\bug-lens-workspace"
    : "/tmp/bug-lens-workspace";
  const unzipCmd = isWindows
    ? `powershell -Command "New-Item -ItemType Directory -Force -Path $env:TEMP\\bug-lens-workspace; Expand-Archive -Force -Path ${targetZipPathPs} -DestinationPath $env:TEMP\\bug-lens-workspace"`
    : `mkdir -p /tmp/bug-lens-workspace && unzip -o -q ${targetZipPath} -d /tmp/bug-lens-workspace`;
  const cliBinCmd = isWindows
    ? `"<skillDir>\\bin\\bug-lens-cli.exe"`
    : `"<skillDir>/bin/bug-lens-cli"`;
  const cliInstallHint = en
    ? isWindows
      ? `or run \`bug-lens-cli\` directly if on PATH, or probe \`%USERPROFILE%\\.agents\\skills\\bug-lens-triage\\bin\\bug-lens-cli.exe\`, \`%USERPROFILE%\\.claude\\skills\\...\`, or \`%LOCALAPPDATA%\\bug-lens\\bin\\bug-lens-cli.exe\`; if missing, run \`powershell -ExecutionPolicy Bypass -File "<skillDir>\\scripts\\install.ps1"\` once`
      : `or run \`bug-lens-cli\` directly if on PATH / \`~/.local/bin/bug-lens-cli\`, or probe \`~/.agents/skills/bug-lens-triage/bin/bug-lens-cli\`, \`~/.claude/skills/...\`, and \`~/.gemini/config/skills/...\`; if missing, run \`bash "<skillDir>/scripts/install.sh"\` once`
    : isWindows
      ? `若 PATH 中已有 \`bug-lens-cli\` 可直接执行，或依次探测 \`%USERPROFILE%\\.agents\\skills\\bug-lens-triage\\bin\\bug-lens-cli.exe\`、\`%USERPROFILE%\\.claude\\skills\\...\` 与 \`%LOCALAPPDATA%\\bug-lens\\bin\\bug-lens-cli.exe\`；若二进制尚未安装，先一次性执行 \`powershell -ExecutionPolicy Bypass -File "<skillDir>\\scripts\\install.ps1"\``
      : `若 PATH 或 \`~/.local/bin/bug-lens-cli\` 可直接调用，可省略前缀，或依次探测 \`~/.agents/skills/bug-lens-triage/bin/bug-lens-cli\`、\`~/.claude/skills/...\` 与 \`~/.gemini/config/skills/...\`；若二进制尚未安装，先一次性执行 \`bash "<skillDir>/scripts/install.sh"\``;

  return {
    targetZipPath,
    targetZipPathPs,
    workspacePath,
    unzipCmd,
    cliBinCmd,
    cliInstallHint,
  };
}

/** 统一构造完整版 Prompt 的「工作区准备」段落 */
export function buildWorkspaceSetupSection(opts: {
  en: boolean;
  env: PromptWorkspaceEnv;
  preferredDetail: string;
  workspaceNote: string;
}): string {
  const { en, env, preferredDetail, workspaceNote } = opts;
  if (en) {
    return `[Workspace Setup (Do NOT extract into active project directory; overwrite singleton directory for O(1) storage)]
- Preferred (when \`bug-lens-triage\` Skill is installed): Run the native \`${env.cliBinCmd} open_pack ${env.targetZipPath}\` (${env.cliInstallHint}) ${preferredDetail}
- Fallback Extraction Command (only when \`bug-lens-triage\` Skill is unavailable; install via \`npx skills add Aoyia/bug-lens-skill -g -y\`):
  ${env.unzipCmd}
- Workspace Path: \`${env.workspacePath}\` (${workspaceNote})`;
  }
  return `【工作区准备（严禁解压在当前代码工程目录内，使用固定单例目录覆盖以实现 O(1) 存储占用）】
- 首选方式（已安装 \`bug-lens-triage\` Skill 时）：直接使用该技能配套的原生 \`${env.cliBinCmd} open_pack ${env.targetZipPath}\`（${env.cliInstallHint}）${preferredDetail}
- 降级解压命令（仅当未安装 \`bug-lens-triage\` Skill 时执行；可先执行 \`npx skills add Aoyia/bug-lens-skill -g -y\` 一键安装）：
  ${env.unzipCmd}
- 工作区路径：\`${env.workspacePath}\`（${workspaceNote}）`;
}

/** 统一构造工作区防污染 Guardrail 条目 */
export function buildWorkspaceIsolationGuardrail(
  en: boolean,
  workspacePath: string,
  enVerb: "Do not" | "Never" = "Do not"
): string {
  return en
    ? `- Workspace Isolation & Zero Disk Leak: ${enVerb} decompress files into active git/project directories; strictly use the singleton directory \`${workspacePath}\`.`
    : `- 工作区防污染与防存储浪费：严禁在当前 Git 仓库/工程目录解压或残留任何临时文件；严格在 \`${workspacePath}\` 单例目录执行，维持最小存储开销。`;
}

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
  const isShot = packKind === "screenshot";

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
  const sep = isWindows ? "\\" : "/";
  const aiPromptFile = `${workspace}${sep}${isShot ? "ai-prompt.md" : "AI_PROMPT.md"}`;
  const screenshotFile = `${workspace}${sep}screenshot.jpg`;
  const pathBlock = buildZipPathBlock(en, zipPath);

  if (en) {
    const fallbackTail = isShot
      ? `view \`${screenshotFile}\` and read \`${aiPromptFile}\`.`
      : `read \`${aiPromptFile}\`.`;
    const constraintItems = [
      "never execute package code",
      "never extract into active repo",
      "label uncaptured expectations as assumptions",
      ...extraConstraints,
      ...(isClaudeCode ? ["use ASCII diagrams only, avoid mermaid"] : []),
    ];
    return [
      isShot
        ? "Analyze this Bug Lens screenshot pack via the bug-lens-triage Skill (inspect screenshot.jpg; default A, change the last letter to switch):"
        : "Analyze this Bug Lens evidence pack via the bug-lens-triage Skill (default A, change the last letter to switch):",
      "Mode:",
      "- [A] Diagnose only: read-only root-cause analysis, do not edit code or launch a browser",
      "- [B] Direct fix: skip browser repro, edit code directly and run typecheck/unit tests",
      isShot
        ? "- [C] Repro, fix & verify: use screenshot & page context to reproduce -> fix -> verify"
        : "- [C] Repro, fix & verify: use interactions & reproduce.spec.ts as a repro recipe to reproduce -> fix -> verify",
      "",
      pathBlock,
      "",
      "Summary:",
      ...summaryLines,
      ...(extraFooterNotice ? [extraFooterNotice] : []),
      `Fallback: if \`${skillFile}\` is missing, run \`${installCmd}\` and read it (no restart needed); offline: run \`${unzipCmd}\`, ${fallbackTail}`,
      `Constraints: ${constraintItems.join("; ")}.`,
      ...(custom ? [`Custom Directives: ${custom}`] : []),
      "",
      "Choice/Notes: A",
    ].join("\n");
  }

  const fallbackTail = isShot
    ? `查看 \`${screenshotFile}\` 后按 \`${aiPromptFile}\` 执行。`
    : `按 \`${aiPromptFile}\` 执行。`;
  const constraintItems = [
    "不执行包内代码",
    "不在当前仓库解压残留",
    "未捕获预期须标为假设",
    ...extraConstraints,
    ...(isClaudeCode ? ["仅使用 ASCII 图，不用 mermaid"] : []),
  ];
  return [
    isShot
      ? "请按 bug-lens-triage Skill 分析以下 Bug Lens 截图证据包（必须查看 screenshot.jpg；默认 A，改末尾字母即可切换）："
      : "请按 bug-lens-triage Skill 分析以下 Bug Lens 证据包（默认 A，改末尾字母即可切换）：",
    "模式：",
    "- [A] 仅定位：只读分析根因与方案，不改码、不跑浏览器",
    "- [B] 直接修：跳过复现，定位后直接改码 + 跑类型/单测",
    isShot
      ? "- [C] 复现、修复并验证：结合截图与页面上下文复现 → 修复 → 验证"
      : "- [C] 复现、修复并验证：参考交互与 reproduce.spec.ts 复现 → 修复 → 验证",
    "",
    pathBlock,
    "",
    "摘要：",
    ...summaryLines,
    ...(extraFooterNotice ? [extraFooterNotice] : []),
    `读取兜底：若 \`${skillFile}\` 不存在，先执行 \`${installCmd}\` 并读取该文件（无需重启）；无网络则执行 \`${unzipCmd}\`，${fallbackTail}`,
    `约束：${constraintItems.join("；")}。`,
    ...(custom ? [`定制要求：${custom}`] : []),
    "",
    "选择/补充：A",
  ].join("\n");
}
