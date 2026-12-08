import { isEn } from "../../shared/i18n.ts";
import {
  buildCompactControlHeader,
  buildWorkspaceIsolationGuardrail,
  buildWorkspaceSetupSection,
  buildZipPathBlock,
  resolvePromptIsEn,
  resolvePromptWorkspaceEnv,
} from "../../shared/compact-prompt.ts";
import type { AiSettings } from "../../shared/protocol";
import type {
  AIScreenshotPayload,
  ClipboardScreenshotPromptSettings,
  DomTreeNode,
  FlexSqueezeRiskInfo,
  GridItemContextInfo,
  TextOverflowInfo,
} from "./types.ts";

const ZIP_PATH_GUIDANCE_ZH =
  "文件路径：\n（ZIP 已下载至本地。真实绝对路径已写入剪贴板提示词，请以剪贴板中的路径为准；若剪贴板不可用，请手动填写本 ZIP 的绝对路径。）";
const ZIP_PATH_GUIDANCE_EN =
  "File Path:\n(The ZIP has been downloaded locally. The real absolute path was written to the clipboard prompt. If the clipboard is unavailable, please fill in the absolute path manually.)";

export function isWindowsEnvironment(payload?: AIScreenshotPayload): boolean {
  const ua = payload?.environment?.userAgent;
  if (typeof ua === "string" && ua.length > 0) return /windows|win32/i.test(ua);
  if (typeof navigator !== "undefined") {
    if (navigator.userAgent && /windows|win32/i.test(navigator.userAgent))
      return true;
    if (navigator.platform && /win/i.test(navigator.platform)) return true;
  }
  return false;
}

interface SourceLocationItem {
  componentName?: string;
  componentFile: string;
  componentLine?: number;
  isAnchor?: boolean;
}

function extractScreenshotDiagnostics(payload: AIScreenshotPayload) {
  const errCount = payload.environment.recentConsoleErrors.length;
  const reqCount = payload.environment.recentFailedRequests.length;
  const w = Math.round(payload.cropBounds.width);
  const h = Math.round(payload.cropBounds.height);
  const dpr = (payload.image.devicePixelRatio || 1).toFixed(2);

  const squeezedNodes: Array<{ selector: string; risk: FlexSqueezeRiskInfo }> =
    [];
  const truncatedNodes: Array<{
    selector: string;
    textOverflow: TextOverflowInfo;
  }> = [];
  const gridOverflowNodes: Array<{
    selector: string;
    gridSelf: GridItemContextInfo;
  }> = [];

  const checkLayoutDeviations = (node: any) => {
    if (!node) return;
    const selector = node.selector || node.tagName || "element";
    const risk = node.layoutContext?.flexSqueezeRisk || node.flexSqueezeRisk;
    if (risk?.isSqueezed) squeezedNodes.push({ selector, risk });
    const textOverflow = node.layoutContext?.textOverflow || node.textOverflow;
    if (textOverflow?.isTruncated)
      truncatedNodes.push({ selector, textOverflow });
    const gridSelf = node.layoutContext?.gridSelf || node.gridSelf;
    if (gridSelf?.isGridOverflow)
      gridOverflowNodes.push({ selector, gridSelf });
    if (Array.isArray(node.children)) {
      for (const child of node.children) checkLayoutDeviations(child);
    }
  };

  const sourceMap = new Map<string, SourceLocationItem>();
  const componentNamesSet = new Set<string>();

  const registerSource = (
    file?: string,
    line?: number,
    name?: string,
    isAnchor = false
  ) => {
    if (name) componentNamesSet.add(name);
    if (!file) return;
    const key = `${file}:${line ?? ""}`;
    const existing = sourceMap.get(key);
    if (!existing) {
      sourceMap.set(key, {
        componentFile: file,
        componentLine: line,
        componentName: name,
        isAnchor,
      });
    } else {
      if (!existing.componentName && name) existing.componentName = name;
      if (isAnchor) existing.isAnchor = true;
    }
  };

  if (payload.domContextTree) {
    for (const anchor of payload.domContextTree.anchors ?? []) {
      checkLayoutDeviations(anchor);
      registerSource(
        anchor.componentFile,
        anchor.componentLine,
        anchor.componentName,
        true
      );
    }
    for (const leaf of payload.domContextTree.leaves ?? []) {
      registerSource(
        leaf.componentFile,
        leaf.componentLine,
        leaf.componentName
      );
    }
    const scanTree = (node?: DomTreeNode) => {
      if (!node) return;
      registerSource(
        node.componentFile,
        node.componentLine,
        node.componentName
      );
      node.children?.forEach(scanTree);
    };
    if (payload.domContextTree.tree) {
      checkLayoutDeviations(payload.domContextTree.tree);
      scanTree(payload.domContextTree.tree);
    }
  }

  const compStates =
    payload.environment.frameworkComponentStates ||
    payload.environment.vueComponentStates;
  if (Array.isArray(compStates)) {
    for (const s of compStates) {
      registerSource(s.componentFile, s.componentLine, s.componentName);
    }
  }

  return {
    errCount,
    reqCount,
    w,
    h,
    dpr,
    squeezedNodes,
    truncatedNodes,
    gridOverflowNodes,
    sourceLocations: Array.from(sourceMap.values()),
    componentNamesSet,
    hasCascade: Boolean(payload.cascadeIndex),
    hasTextAnnotation: payload.annotations.some(
      (a) => a.type === "text" && a.text.trim().length > 0
    ),
  };
}

function formatSourceLocationSection(
  en: boolean,
  sourceLocations: SourceLocationItem[],
  componentNamesSet: Set<string>
): string {
  if (sourceLocations.length > 0) {
    const core = sourceLocations.find((s) => s.isAnchor) || sourceLocations[0];
    const coreLineStr = core.componentLine ? `:${core.componentLine}` : "";
    const coreNameStr = core.componentName
      ? `<${core.componentName.replace(/^<|>$/g, "")}>`
      : "Target Component";
    const coreLocationTarget = `\`${core.componentFile}${coreLineStr}\``;
    const fileList = sourceLocations
      .map(
        (s) =>
          `    * \`${s.componentFile}${s.componentLine ? `:${s.componentLine}` : ""}\`${s.componentName ? ` (${s.componentName})` : ""}`
      )
      .join("\n");

    return en
      ? `\n- 🎯 源码物理定位 (Source Code Location):\n  - Primary Component: ${coreNameStr} -> ${coreLocationTarget}\n  - Involved Source Files:\n${fileList}\n  💡 Tip: Physical source paths captured. Open the file and line directly in your IDE to investigate and patch.`
      : `\n- 🎯 源码物理定位 (Source Code Location):\n  - 核心标注组件: ${coreNameStr} -> ${coreLocationTarget}\n  - 涉及组件清单:\n${fileList}\n  💡 提示：已捕获物理源码路径，请直接在 IDE 中打开对应文件及行号进行代码排查与修复。`;
  }

  const compList = Array.from(componentNamesSet);
  const compTags = compList
    .slice(0, 3)
    .map((c) => `<${c.replace(/^<|>$/g, "")}>`)
    .join(", ");
  return en
    ? `\n- 🎯 源码物理定位 (Source Code Location):\n  - No physical source paths captured (the page may be a production build or minified). Please refer to DOM structure and component name(s)${compTags ? ` (e.g. ${compTags})` : ""} for global codebase search.`
    : `\n- 🎯 源码物理定位 (Source Code Location):\n  - 未捕获到物理源码路径（页面可能处于生产构建或混淆模式），请参考 DOM 结构与组件名${compTags ? `（如 ${compTags}）` : ""}在工程中进行全局搜索。`;
}

function formatLayoutWarnings(
  en: boolean,
  diag: ReturnType<typeof extractScreenshotDiagnostics>
): string {
  let out = "";
  if (!diag.hasTextAnnotation) {
    out += en
      ? `\n- ⚠️ [User Expectation Note] No explicit text expectation captured. The following diagnosis is based on inferred deviations between code and visuals.`
      : `\n- ⚠️ [用户期望说明] 未捕获用户显式文本期望，以下排查与修复分析基于代码与图像偏离的推断假设。`;
  }
  if (diag.squeezedNodes.length > 0) {
    const listStr = diag.squeezedNodes
      .map((item) =>
        en
          ? `  - Node \`${item.selector}\`: Intrinsic width ${item.risk.intrinsicWidth}px, compressed to ${item.risk.renderedWidth}px (Loss: ${item.risk.squeezedWidthDelta}px / ${(item.risk.squeezeRatio * 100).toFixed(1)}%), current \`flex-shrink: ${item.risk.flexShrink}\`.`
          : `  - 节点 \`${item.selector}\`：固有宽度 ${item.risk.intrinsicWidth}px，实际被压缩至 ${item.risk.renderedWidth}px (挤压损耗 ${item.risk.squeezedWidthDelta}px / ${(item.risk.squeezeRatio * 100).toFixed(1)}%)，当前 \`flex-shrink: ${item.risk.flexShrink}\`。`
      )
      .join("\n");
    out += en
      ? `\n- ⚠️ [Auto-Diagnosis] Detected ${diag.squeezedNodes.length} DOM element(s) with Flex squeeze deformation risks:\n${listStr}\n  💡 Suggestion: Check Flex scaling rules; this is typically caused by missing \`flex-shrink: 0;\` or unconstrained wrapping.`
      : `\n- ⚠️ [自动诊断] 检测到 ${diag.squeezedNodes.length} 个 DOM 元素因父级 Flex 布局限制存在挤压变形风险：\n${listStr}\n  💡 提示：此异常通常因缺少 \`flex-shrink: 0;\` 或未限制无折行引起，请优先检查上述元素的 Flex 缩放规则。`;
  }
  if (diag.truncatedNodes.length > 0) {
    const listStr = diag.truncatedNodes
      .map((item) =>
        en
          ? `  - Node \`${item.selector}\`: Occurred ${item.textOverflow.truncationType} truncation (Scroll: ${item.textOverflow.scrollDimension.width}x${item.textOverflow.scrollDimension.height}px > Client: ${item.textOverflow.clientDimension.width}x${item.textOverflow.clientDimension.height}px, Overflow: ${item.textOverflow.overflowDelta.width}px W / ${item.textOverflow.overflowDelta.height}px H).`
          : `  - 节点 \`${item.selector}\`：发生 ${item.textOverflow.truncationType} 截断 (真实尺寸 ${item.textOverflow.scrollDimension.width}x${item.textOverflow.scrollDimension.height}px > 裁剪尺寸 ${item.textOverflow.clientDimension.width}x${item.textOverflow.clientDimension.height}px，溢出损耗 ${item.textOverflow.overflowDelta.width}px 宽 / ${item.textOverflow.overflowDelta.height}px 高)。`
      )
      .join("\n");
    out += en
      ? `\n- ⚠️ [Auto-Diagnosis] Detected ${diag.truncatedNodes.length} DOM element(s) with text truncation / overflow:\n${listStr}\n  💡 Suggestion: Check parent container width constraints, \`text-overflow: ellipsis;\` or \`white-space: nowrap;\` rules.`
      : `\n- ⚠️ [自动诊断] 检测到 ${diag.truncatedNodes.length} 个 DOM 元素存在文本隐蔽截断与 Overflow 溢出：\n${listStr}\n  💡 提示：请检查父容器宽度限制、\`text-overflow: ellipsis;\` 或 \`white-space: nowrap;\` 规则。`;
  }
  if (diag.gridOverflowNodes.length > 0) {
    const listStr = diag.gridOverflowNodes
      .map((item) =>
        en
          ? `  - Node \`${item.selector}\`: ${item.gridSelf.reason || "Grid item overflowed track"}`
          : `  - 节点 \`${item.selector}\`：${item.gridSelf.reason || "Grid 项轨道被撑爆"}`
      )
      .join("\n");
    out += en
      ? `\n- ⚠️ [Auto-Diagnosis] Detected ${diag.gridOverflowNodes.length} CSS Grid item(s) overflowing due to default \`min-width: auto\`:\n${listStr}\n  💡 Fix suggestion: Add \`min-width: 0;\` to the Grid child item to allow elastic shrinking.`
      : `\n- ⚠️ [自动诊断] 检测到 ${diag.gridOverflowNodes.length} 个 CSS Grid 子项因默认 \`min-width: auto\` 产生轨道溢出：\n${listStr}\n  💡 修复建议：在该 Grid 子项样式中添加 \`min-width: 0;\` 允许网格轨道弹性收缩。`;
  }
  return out;
}

function buildPromptBody(
  payload: AIScreenshotPayload,
  pathLine: string,
  zipPath?: string
): string {
  const en = isEn();
  const diag = extractScreenshotDiagnostics(payload);
  const sourceSection = formatSourceLocationSection(
    en,
    diag.sourceLocations,
    diag.componentNamesSet
  );
  const warnings = formatLayoutWarnings(en, diag);
  const env = resolvePromptWorkspaceEnv(
    isWindowsEnvironment(payload),
    en,
    zipPath
  );

  if (en) {
    const title = payload.environment.title || "Unknown Page";
    const url = payload.environment.url || "Unknown URL";
    const cascadeHint = diag.hasCascade
      ? `\n- Cascade Index: Style adjustment mode active. Package includes \`cascade.json\` (schema: \`sheets\` / \`rules\` / \`elements[matchedRuleIds, inheritedRules]\` / \`perProperty[prop][]{value, sourceRuleId}\`). Query matched CSS rules and stylesheet URLs via \`bug-lens-triage\` CLI (\`open_pack\`, \`get_scene --selector "..." --cssProperty "..."\`, or \`search_pack\`) or inspect \`cascade.json\` in the extracted workspace.`
      : "";
    const workspaceSetup = buildWorkspaceSetupSection({
      en: true,
      env,
      preferredDetail:
        'to idempotently extract the pack to an isolated workspace directory and generate `INDEX.md`, then run `get_scene --selector "..."`, `search_pack`, and `get_framework_state` (call `read_file` on the printed `screenshot.jpg` path to view it visually; query `dom-context.json` / `cascade.json` directly with `jq` when needed). Skip manual `unzip` below.',
      workspaceNote:
        "Evidence files screenshot.jpg and JSON context reside here",
    });

    return `Please act as a Senior Frontend/Fullstack Debugging Expert and analyze the following local Bug Lens screenshot evidence package (Note: always inspect the screenshot image \`screenshot.jpg\` alongside code and DOM logic):

${pathLine}

Metadata Summary:
- Page & URL: ${title} (${url})
- Crop Dimensions: ${diag.w}x${diag.h} (dpr: ${diag.dpr})
- Anomalies: ${diag.errCount} console error(s) | ${diag.reqCount} failed network request(s)${sourceSection}${cascadeHint}${warnings}

${workspaceSetup}

Please follow the Dual-Track Intent Analysis Framework:
1. Visual & Intent Identification:
   - ⚠️ Always open and inspect \`screenshot.jpg\` first! Combine the visual annotations (red boxes, arrows, highlights, text) with \`intentFlags\` in \`dom-context.json\` for assessment.
   - Bug Fix Track: Visual anomalies/misalignments, error logs, or annotations indicating "broken feature/display issue/API failure".
   - Feature Development Track: Annotations describing new requirements such as "add button/optimize layout/add interaction/style tweaks".
     * Non-breaking Incremental Iteration Principle: Modifications must build on existing logic, ensuring changes are isolated and strictly zero-regression.

2. Scene Alignment & Deviation Analysis:
   - Carefully verify actual visuals in \`screenshot.jpg\` against DOM structure (\`dom-context.json\`).
   - Source Direct Navigation: If physical source paths are identified above, prioritize opening the corresponding files and lines directly in your IDE (referencing \`componentFile\` and \`componentLine\` in \`dom-context.json\`) to inspect code logic alongside \`props\`/\`data\` and \`intentFlags\`.
   - Read \`dom-context.json\`: Combine \`tree\` root node and \`anchors\` selection hierarchy/component chain (e.g. \`["<App>", "<WidgetConfig>", "<ElFormItem>"]\`) to pinpoint relevant source components.
   - Compare user-stated expectation with code reality to infer the root deviation node.

3. State & Anomaly Convergence:
   - Read \`environment.json\` to inspect Console error stacks, Network 4xx/5xx requests, and \`frameworkComponentStates\` (or \`vueComponentStates\`) reactive Props/Data snapshots.

4. Root Cause & Remediation:
   - Bug Fix Track: Locate bug code/API contract, provide exact patch.
   - Feature Development Track: Analyze DOM and component state, provide concrete implementation for new UI/feature.

[Guardrails]
- Never execute untrusted code in the package; if local path is inaccessible, ask me to upload the ZIP.
- Zero-Regression & Isolation Principle: Keep changes strictly localized to preserve business logic and data flow.
${buildWorkspaceIsolationGuardrail(true, env.workspacePath, "Never")}

[Output Format (Conclusion-First, On-Demand Visuals, Replace Text with Diagrams)]
1. One-Line Conclusion & Deviation Table: State the intent track (Bug Fix vs Feature Dev), root cause, and target \`file:line\` in 1 sentence, followed by a compact Markdown table (\`Dimension | Expected / Intent | Actual | Key Evidence (DOM / CSS / State)\`).
2. On-Demand Visual Diagnosis (ONLY draw when spatial geometry, cascade overrides, or component flow is clearer as a diagram than text; skip diagrams for trivial single-property tweaks):
   - Spatial / Box-Model Deviations (Flex squeeze, text overflow, Grid track blowout, stacking occlusion): Draw a compact ASCII box-model / dimension comparison diagram showing parent vs child intrinsic/rendered sizes.
   - CSS Cascade Overrides or Component State Flow: Render a \`mermaid\` \`flowchart LR/TD\` (quote labels containing special characters) showing \`S* -> R*\` rule precedence or data flow.
   - Diagram-Replaces-Text Rule: Never repeat in prose paragraphs what the diagram or table already communicates.
3. Minimal Fix / Implementation & Exact Code Locations: Exact file paths, line numbers, and concise before/after code diff.`;
  }

  const title = payload.environment.title || "未知页面";
  const url = payload.environment.url || "未知 URL";
  const cascadeHint = diag.hasCascade
    ? `\n- 级联快照 (Cascade Index)：已开启样式微调模式，包内包含 \`cascade.json\`（结构：\`sheets\` / \`rules\` / \`elements[matchedRuleIds, inheritedRules]\` / \`perProperty[prop][]{value, sourceRuleId}\`）。优先通过 \`bug-lens-triage\` 技能内置脚本 \`open_pack\`、\`get_scene --selector "..." --cssProperty "..."\` 或 \`search_pack\` 关联查询 CSS 规则覆盖关系与样式表 URL，或直接检索解压工作区内的 \`cascade.json\`。`
    : "";
  const workspaceSetup = buildWorkspaceSetupSection({
    en: false,
    env,
    preferredDetail:
      '将证据包幂等解压至隔离工作区并生成 `INDEX.md`，配合 `get_scene --selector "..."`、`search_pack` 与 `get_framework_state` 分析（直接对打印出的 `screenshot.jpg` 路径调用 `read_file` 查看视觉画面；按需用 `jq` 直读工作区内的 `dom-context.json` 与 `cascade.json`），跳过下方手动 `unzip`。',
    workspaceNote: "解压与后续排查均以此目录为准",
  });

  return `请作为高级 Frontend/Fullstack 调试专家，分析以下本地 Bug Lens 截图证据包（注意：必须结合查看截图图片 \`screenshot.jpg\` 进行视觉画面与逻辑对比）：

${pathLine}

元数据摘要：
- 页面 & URL：${title} (${url})
- 选区尺寸：${diag.w}x${diag.h} (dpr: ${diag.dpr})
- 异常日志：${diag.errCount} 条 Console 报错 | ${diag.reqCount} 个失败网络请求${sourceSection}${cascadeHint}${warnings}

${workspaceSetup}

请按双轨意图分析框架展开排查：
1. 截图与意图分轨识别 (Visual & Intent Identification)：
   - ⚠️ 请务必优先打开并查看 \`screenshot.jpg\` 视觉图片！结合图片上绘制的视觉标注（红框、箭头、高亮区、文本）与 \`dom-context.json\` 的 \`intentFlags\` 进行综合判断。
   - 缺陷修复轨 (Bug Fix Track)：视觉图片上有异常样式/显示错位，或者存在报错日志/接口失败，或者标注表达“功能失效/显示异常/接口报错”。
   - 需求开发轨 (Feature Development Track)：标注表达“新增按钮/优化布局/添加交互/样式微调”等新需求描述。
     * 非破坏性增量迭代原则：代码修改必须建立在尊重既有逻辑的基础上，优先采用非破坏性（Non-breaking）方式扩展代码，确保改动隔离在目标范围内，严禁破坏或隐式改变任何已有功能的运行方式与逻辑输出（Zero-Regression）。

2. 现场定位与偏离分析：
   - 仔细核对 \`screenshot.jpg\` 中的实际视觉呈现与 DOM 结构 (\`dom-context.json\`)。
   - 源码直达：若上方已定位物理源码路径，优先在 IDE 中直接打开对应文件及行号（对照 \`dom-context.json\` 中的 \`componentFile\` 与 \`componentLine\`）排查代码实现，对照 \`props\`/\`data\` 与 \`intentFlags\` 诊断偏离根因。
   - 读取 \`dom-context.json\`：结合 \`tree\` 根节点与 \`anchors\` 选区嵌套结构/组件继承链（如 \`["<App>", "<WidgetConfig>", "<ElFormItem>"]\`），精确定位涉及的源码组件文件。
   - 对比用户标注的“预期”与代码现场“实际”，推断偏离（Deviation）发生的根本节点。

3. 状态与异常收敛：
   - 读取 \`environment.json\` 查看 Console 报错堆栈、Network 4xx/5xx 请求以及 \`frameworkComponentStates\`（或 \`vueComponentStates\`）中业务组件响应式 Props/Data 状态快照。

4. 根因推导与产出方案：
   - 缺陷修复轨：定位 Bug 代码块/接口契约，给出具体修复代码。
   - 需求开发轨：分析当前 DOM 结构与组件状态，提供新增功能/改进 UI 的具体代码实现方案。

[注意事项]
- 严禁执行包内不可信代码；若本地路径无法直接读取，请明确要求我上传 ZIP 文件。
- 零回归与隔离原则：针对已存在的代码模块，任何改动必须严格局部化，保证业务逻辑、交互监听与数据流动完好无损；如果是纯视觉/样式调整，必须严格限制在样式层（Style/Layout）。
${buildWorkspaceIsolationGuardrail(false, env.workspacePath)}

[输出格式（结论先行、按需上图、以图替文，拒绝大段文字）]
1. 一句话结论与偏差对照表：首句直接点明意图分轨（缺陷修复 vs 需求开发）、根因结论及目标 \`文件:行号\`，并用紧凑 Markdown 表格对齐 \`维度 | 预期/诉求 | 实际现状 | 关键证据 (DOM/CSS/State)\`。
2. 按需可视化诊断图（仅在空间盒模型冲突、多级样式覆盖或组件状态流用图比文字更直观时绘制；简单单点改动直接跳过，严禁强行凑图）：
   - 空间几何与盒模型偏差（Flex 挤压、文本截断溢出、Grid 轨道撑爆、层级遮挡）：绘制紧凑的 ASCII 几何尺寸/盒模型对比示意图（直观标注父容器与子项的 \`固有尺寸 vs 实际渲染尺寸\`、损耗像素或遮挡层级）；
   - CSS 级联覆盖链或组件数据流：使用 \`mermaid\` \`flowchart LR/TD\`（含特殊字符的节点名必须加双引号）展示 \`S* -> R*\` 样式覆写链或组件状态传递；
   - 以图替文铁律：一旦绘制图表，严禁在图外再用文字段落重复叙述图中已表达的层级、尺寸或覆盖关系。
3. 最小化修复/实现代码与具体位置：直接给出精确源码路径、行号及修改代码对比。`;
}

export function formatPayloadToMarkdown(
  payload: AIScreenshotPayload,
  zipPath?: string
): string {
  return buildPromptBody(payload, buildZipPathBlock(isEn(), zipPath), zipPath);
}

export function buildAiPromptTemplate(
  payload: AIScreenshotPayload,
  zipPath?: string
): string {
  return formatPayloadToMarkdown(payload, zipPath);
}

export function formatPayloadToMarkdownForZip(
  payload: AIScreenshotPayload
): string {
  return buildPromptBody(
    payload,
    isEn() ? ZIP_PATH_GUIDANCE_EN : ZIP_PATH_GUIDANCE_ZH
  );
}

export function buildClipboardScreenshotPrompt(
  payload: AIScreenshotPayload,
  zipPath?: string,
  ai?: ClipboardScreenshotPromptSettings
): string {
  if (ai?.promptTemplate === "compact") {
    return buildCompactScreenshotPrompt(payload, zipPath, {
      targetAssistant: ai.targetAssistant,
      promptLanguage: ai.promptLanguage,
      customInstructions: ai.customInstructions,
    });
  }
  return formatPayloadToMarkdown(payload, zipPath);
}

export function buildCompactScreenshotPrompt(
  payload: AIScreenshotPayload,
  zipPath?: string,
  options?: {
    targetAssistant?: AiSettings["targetAssistant"];
    promptLanguage?: AiSettings["promptLanguage"];
    customInstructions?: string;
  }
): string {
  const en = resolvePromptIsEn(options?.promptLanguage, isEn());
  const isWindows = isWindowsEnvironment(payload);
  const diag = extractScreenshotDiagnostics(payload);

  const sourceSummary = diag.sourceLocations
    .slice(0, 3)
    .map(
      (s) =>
        `\`${s.componentFile}${s.componentLine ? `:${s.componentLine}` : ""}\`${s.componentName ? ` (${s.componentName})` : ""}`
    )
    .join(", ");

  const title = payload.environment.title || (en ? "Unknown Page" : "未知页面");
  const url = payload.environment.url || (en ? "Unknown URL" : "未知 URL");
  const layoutHints: string[] = [];
  if (diag.squeezedNodes.length > 0)
    layoutHints.push(
      `${en ? "Flex squeeze" : "Flex 挤压"} ×${diag.squeezedNodes.length}`
    );
  if (diag.truncatedNodes.length > 0)
    layoutHints.push(
      `${en ? "Text truncation" : "文本截断"} ×${diag.truncatedNodes.length}`
    );
  if (diag.gridOverflowNodes.length > 0)
    layoutHints.push(
      `${en ? "Grid overflow" : "Grid 溢出"} ×${diag.gridOverflowNodes.length}`
    );

  return buildCompactControlHeader({
    en,
    packKind: "screenshot",
    zipPath,
    targetAssistant: options?.targetAssistant,
    customInstructions: options?.customInstructions,
    isWindows,
    summaryLines: en
      ? [
          `- Page: ${title} (${url})`,
          `- Data: crop ${diag.w}×${diag.h} (dpr ${diag.dpr}) · ${diag.errCount} console errors · ${diag.reqCount} failed requests · cascade ${diag.hasCascade ? "on" : "off"}`,
          ...(sourceSummary ? [`- Source: ${sourceSummary}`] : []),
          ...(layoutHints.length > 0
            ? [`- Auto-Diagnosis: ${layoutHints.join(" · ")}`]
            : []),
        ]
      : [
          `- 页面：${title}（${url}）`,
          `- 数据：选区 ${diag.w}×${diag.h} (dpr ${diag.dpr}) · ${diag.errCount} 报错 · ${diag.reqCount} 失败请求 · 级联快照${diag.hasCascade ? "已开启" : "未开启"}`,
          ...(sourceSummary ? [`- 源码定位：${sourceSummary}`] : []),
          ...(layoutHints.length > 0
            ? [`- 自动诊断：${layoutHints.join(" · ")}`]
            : []),
        ],
    extraConstraints: en
      ? [
          "keep changes localized with zero regression",
          ...(!diag.hasTextAnnotation
            ? [
                "no explicit text annotation captured; any inferred requirement must be labeled as an assumption",
              ]
            : []),
        ]
      : [
          "修改严格局部化，保证零回归",
          ...(!diag.hasTextAnnotation
            ? ["未捕获显式文本批注，推断诉求须标为假设"]
            : []),
        ],
  });
}

export function formatPayloadToHtml(
  payload: AIScreenshotPayload,
  imageBase64: string
): string {
  const escapedMarkdown = formatPayloadToMarkdown(payload)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  return `<div data-bug-lens-version="${payload.version}" data-timestamp="${payload.timestamp}">
      <img src="${imageBase64}" alt="Bug Lens Screenshot" style="max-width: 100%; border: 1px solid #ccc; border-radius: 8px;" />
      <hr />
      <pre style="white-space: pre-wrap; font-family: monospace; background: #f6f8fa; padding: 12px; border-radius: 6px;">${escapedMarkdown}</pre>
    </div>`;
}
