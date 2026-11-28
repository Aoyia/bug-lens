# Bug Lens Triage 工具链与 Skill 优化清单及多阶段落地规划路线图 (v2.0)

> [!NOTE]
> **实现状态同步（`v0.7.44`）**：原规划期内联提及的旧 TypeScript CLI（原 TS 版 Triage CLI 与历史分发脚本）**已于 `v0.7.44` 正式退役并移除**，全面切换为原生 Rust CLI [`crates/bug-lens-cli/`](../../crates/bug-lens-cli/Cargo.toml)（分发产物位于 `.agents/skills/bug-lens-triage/bin/bug-lens-cli`，零外联网络约束）。
>
> - **已落地（`v0.7.44`）**：`get_request` 请求体与 headers 解耦及顶层 `requestBody`/`postData` 寻址（`crates/bug-lens-cli/src/tools/get_request.rs`）、流式防 Zip Bomb 解压 + `PackStorage` 磁盘按需惰性读取 + LRU K=10 缓存 + `data/*.json` 与 `INDEX.md` 自动派生（`crates/bug-lens-cli/src/pack/open.rs`、`crates/bug-lens-cli/src/pack/storage.rs`）、Rust 集成测试（`crates/bug-lens-cli/tests/cli_tests.rs`）与子进程契约测试（`tests/triage-cli/triage-cli-contract.test.ts`、`tests/triage-cli/triage-cli-bundle.test.ts`、`tests/triage-cli/triage-cli-skill-contract.test.ts`），以及现行两层检索版 `.agents/skills/bug-lens-triage/SKILL.md`。
> - **后续演进规划**：`--bizError` 业务错误过滤、控制台指纹折叠（`consoleSummary`）、独立 `get_css`（Winner Rules）与 `compare_frames`（`--settled` / `--final`）以及 v2 纯 JSON + CAS `ai-evidence-pack` 仍作为后续路线图规格保留于下文。

## 1. 执行摘要与工具链定位

### 1.1 工具链定位与生态分工

Bug Lens Triage 工具链是连接缺陷现场证据包（ZIP 归档/解压工作区）与大型语言模型（LLM）/自动化排查智能体（如 Google Antigravity、WorkBuddy、Claude Code 等）的核心中枢与协议翻译层。在整个缺陷排查生态中，工具链由协同工作的核心组件构成：

```text
+----------------------------------------------------------------------------------------------------+
|                                    Bug Lens Triage 工具链生态架构                                   |
+----------------------------------------------------------------------------------------------------+
|  [上游：证据包归档]                                                                                  |
|  - 现行导出包 (v1–v4 schema: data/*.js, media/*.webm, network/body-*.txt, cascade.json)            |
|  - 演进 v2 极简 AI 证据包 (manifest.json, session-data.json, network-details.json, network/blobs/) |
+----------------------------------------------------------------------------------------------------+
                                                  │
                                                  ▼
+----------------------------------------------------------------------------------------------------+
|  [中间层：原生 Rust Triage CLI] (crates/bug-lens-cli/)                                              |
|  - 解压管理与工作区隔离 (LRU K=10, .bug-lens-extract.json, INDEX.md 与 data/*.json 自动派生)        |
|  - 存储抽象与惰性加载 (PackStorage 磁盘按需读取，演进支持 CAS 寻址)                                   |
|  - 结构化查询引擎 (query_network, query_console, timeline, get_scene, get_request 等 12 命令)       |
+----------------------------------------------------------------------------------------------------+
          │                                                                   │
          ▼ (CLI Flags / --format json)                                       ▼ (Prompt Context)
+----------------------------------------------------+   +-------------------------------------------+
|  [本地二进制分发]                                   |   |  [顶层指引：bug-lens-triage Skill]         |
|  - .agents/skills/bug-lens-triage/bin/bug-lens-cli |   |  - 宏观 CLI 索引 + 微观 json 直读 / 三步定界|
|  - 5 平台 GitHub Releases + SHA-256 校验安装       |   |  - 自动输出字符预算控制 (apply_char_budget) |
|  - 严格零外联网络，单测强制门禁                     |   |  - 紧凑 Markdown / Mermaid 输出汇报契约   |
+----------------------------------------------------+   +-------------------------------------------+
                                                  │
                                                  ▼
+----------------------------------------------------------------------------------------------------+
|  [消费层：AI Agent 排查与修复执行] (Antigravity / WorkBuddy / Claude Code / 人类工程师)               |
|  - 根因定位 -> 业务代码映射 -> 最小化源码修复 -> Playwright 复现脚本自动验证                      |
+----------------------------------------------------------------------------------------------------+
```

1. **原生 Rust Triage CLI（`crates/bug-lens-cli/`）**：
   底层核心运行时（`v0.7.44` 已全面替换原 TS 版 CLI）。提供本地原生二进制执行入口（`crates/bug-lens-cli/src/cli.rs`），负责防 Zip Bomb 流式解压、工作区生命周期管理、完整性校验、时序对齐、字段抽取与 JSON 预算截断，确保零外部网络依赖与低峰值内存（32 MB 包 Peak RSS 约 4.73 MB）。
2. **`bug-lens-triage` Skill（`.agents/skills/bug-lens-triage/SKILL.md`）**：
   Agent 排查规则引擎。固化排查心智模型、工具调用顺序、防幻觉约束、汇报格式契约与按需下钻路径，引导 Agent 在最短轮次内锁定缺陷根因。

---

### 1.2 历史审计发现的断层与当前收敛状态

根据对 33 个 Antigravity 生产排查会话、WorkBuddy `fe1a7f96` 长会话（5 个 ZIP、158 次 Shell 交互）及 87 个真实 Bug Lens 证据包的实证逆向分析，早期工具链曾存在七大核心断层（其中 **F1、F2、F7 主体已在 `v0.7.44` Rust CLI 重构中解决**，**F3–F6 为持续演进方向**）：

| #      | 缺陷 / 摩擦点                                          | 原先位置 / 现行对应模块                                                                      | 实证数据与案例支持                                           | 状态与演进方向                                                                                                                                |
| ------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **F1** | **漏读顶层 `entry.requestBody`**<br>(P0 致命缺陷)      | 已修复于 `crates/bug-lens-cli/src/tools/get_request.rs`                                      | 会话 `9bf8fef7`<br>会话 `76629d18`<br>会话 `c001f2bc`        | **已落地（`v0.7.44`）**：已将请求体输出从 `headers` 门控解耦，并支持 `details`/`entry.requestBody`/`postData`/`entry.request` 全链路回退。    |
| **F2** | **全量内存冷启动加载**<br>(P1 性能瓶颈)                | 已重构于 `crates/bug-lens-cli/src/pack/open.rs` 与 `crates/bug-lens-cli/src/pack/storage.rs` | 87 个真实包全量统计<br>(解压态 824.19MB)                     | **已落地（`v0.7.44`）**：原生 Rust `PackStorage::Disk` 仅维护文件名与字节数索引，文件正文按需从磁盘读取。                                     |
| **F3** | **缺乏业务错误过滤能力**<br>(P1 功能缺失)              | `crates/bug-lens-cli/src/query/network.rs`                                                   | 会话 `7e860c64`<br>包 `05ed1726.zip`<br>会话 `4bb7e205`      | **规划中**：当前 `query_network --status failed` 仅判定 HTTP 异常/0 状态/网络错误，待扩充 `--bizError` 识别 HTTP 200 业务错误码。             |
| **F4** | **海量重复日志直接冲刷上下文**<br>(P1 体验摩擦)        | `crates/bug-lens-cli/src/query/console.rs`                                                   | 会话 `dd2ab2d7`<br>(单条日志重复 2619 次)<br>全包 76% 重复率 | **规划中**：待结合 `consoleSummary` 或查询端指纹折叠默认合并高频重复日志，并提供 `--unfold` 开关。                                            |
| **F5** | **CSS 胜出规则与独立 `get_css` 命令**<br>(P2 增强方向) | `crates/bug-lens-cli/src/query/cascade.rs`、`crates/bug-lens-cli/src/tools/get_scene.rs`     | 会话 `f6cb36e4`<br>会话 `5c613e8b`                           | **部分落地/继续演进**：`get_scene --selector --cssProperty` 已支持裁剪/布局偏差提取，后续演进独立 `get_css` 与 Portal 双向锚定。              |
| **F6** | **视觉过渡态与终态盲区**<br>(P2 采集缺失)              | `crates/bug-lens-cli/src/tools/get_screenshot.rs`                                            | 会话 `c001f2bc`<br>(手写 ffmpeg 抽帧 5 次)                   | **规划中**：待扩展端采集 `step-N-settled.jpg` 与 `final-frame.jpg` 并支持 `--settled` / `--final` / `compare_frames`。                        |
| **F7** | **Skill 提示词指引与脚本脱节**<br>(P2 认知摩擦)        | `.agents/skills/bug-lens-triage/SKILL.md`                                                    | 历史会话累计 149 次剥壳脚本                                  | **已收敛（`v0.7.44`）**：`open_pack` 自动生成纯 JSON（`data/session-data.json`）与 `INDEX.md`，Skill 已升级为“宏观 CLI + 微观 `jq`”两层规范。 |

---

## 2. Triage CLI 缺陷修复与能力补齐方案

### 2.1 P0 缺陷修复回顾：`get_request` 请求体提取与解耦（已落地 `v0.7.44`）

#### 2.1.1 历史缺陷根因剖析

早期 TS 版 `get_request` 曾存在两处逻辑缺陷（现已在 Rust 版 `crates/bug-lens-cli/src/tools/get_request.rs` 中彻底消除）：

1. **门控强耦合缺陷**：请求体输出被嵌套在 `headers` 门控分支内，当传入 `--include body` 时请求体被跳过；
2. **字段寻址链遗漏缺陷**：仅检查 `entry.request.postData` 与 `entry.request.body`，遗漏了 CDP/扩展直接写入的顶层 `entry.requestBody` 与 `entry.postData`。

#### 2.1.2 现行 Rust 实现与契约校验

`crates/bug-lens-cli/src/tools/get_request.rs` 已将 `body` / `headers` / `request-body` 解耦，并实现完整寻址回退链：

```rust
// 现行实现摘录：crates/bug-lens-cli/src/tools/get_request.rs
if include_set.contains("body")
    || include_set.contains("headers")
    || include_set.contains("request-body")
    || include_set.contains("request_body")
{
    let req_body = details
        .and_then(|d| d.request_body.as_deref().or(d.post_data.as_deref()))
        .filter(|s| !s.is_empty())
        .or_else(|| entry.request_body.as_deref().filter(|s| !s.is_empty()))
        .or_else(|| entry.post_data.as_deref().filter(|s| !s.is_empty()))
        .or_else(|| {
            entry.request.as_ref().and_then(|r| {
                r.post_data
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .or_else(|| r.body.as_deref().filter(|s| !s.is_empty()))
            })
        });
    if let Some(rb) = req_body {
        lines.push("\n## Request Body".to_string());
        lines.push(slice_chars(rb, 4000).to_string());
    }
}
```

#### 2.1.3 自动化回归覆盖

上述多级请求体寻址与 `--include body` 独立输出已纳入 `crates/bug-lens-cli/tests/cli_tests.rs` 及 `tests/triage-cli/triage-cli-contract.test.ts` 回归门禁，覆盖 `details.requestBody`、顶层 `entry.requestBody`、`entry.postData` 与 `entry.request.body` 全路径。

---

### 2.2 P1 协议与性能演进

#### 2.2.1 双模协议支持与向下兼容架构

为消除历史会话中的正则剥壳脚本，Triage CLI 采用“自动剥壳派生 + 原生纯 JSON 直读”的兼容演进路线：

```text
                          bug-lens-cli open_pack <path>
                                  │
                  ┌───────────────┴───────────────┐
                  ▼                               ▼
       [检测到根目录 session-data.json]  [现行 v1–v4 包 data/*.js]
                  │                               │
        (v2 极简标准协议分支)            (自动剥壳派生 JSON 分支)
                  │                               │
    - 直读 session-data.json             - parse_window_assignment_json 剥壳
    - 直读 network-details.json          - 自动派生 data/session-data.json
    - network/blobs/ CAS 内容寻址        - 生成 INDEX.md 与读取 network/body-*.txt
                  │                               │
                  └───────────────┬───────────────┘
                                  ▼
                   实例化 LoadedSessionPack 统一实体
```

1. **现行版本（`v0.7.44`）**：`crates/bug-lens-cli/src/pack/open.rs` 在 `open_pack` 阶段将 `data/session-data.js` 与 `data/network-details.js` 自动剥离 JS 包装并派生为 `data/session-data.json` 与 `data/network-details.json`，同时输出 `INDEX.md`。
2. **v2 极简协议演进**：扩展端落地 v2 规范后，CLI 优先检测根目录 `session-data.json`、`network-details.json`、`issues/<sceneId>/dom-styles.json` 与 `network/blobs/<sha256:16>.bin`（CAS 寻址），无需派生双写。

#### 2.2.2 磁盘按需惰性读取架构（已落地 `v0.7.44`）

早先全量 `readFileSync` 将整包载入内存的方式已在 Rust 版 `crates/bug-lens-cli/src/pack/storage.rs` 中重构为 `PackStorage::Disk`（记录相对路径与 `byteLength` 的轻量 `BTreeMap<String, u64>` 索引，内容通过 `read_bytes` / `read_text` 按需从工作区磁盘流式读取）。实测在 32 MB 证据包解包场景下，原生 Rust CLI 峰值内存（Peak RSS）降至约 `4.73 MB`、冷启动耗时约 `2.31 ms`。

#### 2.2.3 `query_network` 业务错误过滤能力（`--bizError`）[规划中]

**业务背景**：
在企业级前端应用中，API 网关常统一返回 HTTP `200 OK`，实际业务报错通过响应体内部字段体现。AI 在处理鉴权失效、参数校验失败、RPC 超时等故障时，仅靠 `query_network --status failed` 无法命中，必须对大量 200 请求逐一探测。

**参数与规则设计（规划在 `crates/bug-lens-cli/src/query/network.rs` 扩充）**：

1. **参数扩展**：
   - CLI 参数：`query_network --bizError`（布尔开关）或 `--status biz_error`；
   - 过滤阈值：`--bizCode <patterns>`（可选自定义业务错误码，如 `500,401,SYSTEM_ERROR`）；
2. **轻量探测规则参考逻辑**：
   对 HTTP 200~299 的请求，基于局部响应体 JSON 嗅探识别业务异常：

```typescript
// 参考探测逻辑（未来落地至 crates/bug-lens-cli/src/query/network.rs）
export interface BizErrorInfo {
  isBizError: boolean;
  code?: string | number;
  message?: string;
  matchedRule: string;
}

const COMMON_SUCCESS_CODES = new Set([
  0,
  200,
  "0",
  "200",
  "SUCCESS",
  "OK",
  "success",
  "ok",
]);

export function detectBusinessErrorFromText(bodySnippet: string): BizErrorInfo {
  const trimmed = bodySnippet.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return { isBizError: false, matchedRule: "not_json" };
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") {
      return { isBizError: false, matchedRule: "primitive_json" };
    }

    // 1. 显式 success 标志检测
    if (parsed.success === false || parsed.isSuccess === false) {
      return {
        isBizError: true,
        code: parsed.code ?? parsed.result ?? parsed.errCode ?? "FAIL",
        message:
          parsed.message ?? parsed.msg ?? parsed.errorMsg ?? parsed.error,
        matchedRule: "explicit_success_false",
      };
    }

    // 2. 状态码字段检测
    const rawCode =
      parsed.code ??
      parsed.result ??
      parsed.errCode ??
      parsed.errorCode ??
      parsed.retCode ??
      parsed.status;

    if (rawCode !== undefined && !COMMON_SUCCESS_CODES.has(rawCode)) {
      const codeStr = String(rawCode).toLowerCase();
      if (
        typeof rawCode === "number" ||
        codeStr.includes("err") ||
        codeStr.includes("fail") ||
        codeStr.includes("invalid") ||
        codeStr.includes("denied")
      ) {
        return {
          isBizError: true,
          code: rawCode,
          message:
            parsed.message ?? parsed.msg ?? parsed.errorMsg ?? parsed.error,
          matchedRule: "abnormal_code_value",
        };
      }
    }

    // 3. 错误消息关键字段检测
    if (
      (parsed.error && typeof parsed.error === "string") ||
      (parsed.exception && typeof parsed.exception === "string")
    ) {
      return {
        isBizError: true,
        code: rawCode ?? "EXCEPTION",
        message: parsed.error ?? parsed.exception,
        matchedRule: "exception_field_present",
      };
    }
  } catch {
    if (
      /"success"\s*:\s*false/i.test(bodySnippet) ||
      /"code"\s*:\s*(?:[1-9]\d{2,}|-[1-9]\d*)/.test(bodySnippet)
    ) {
      return { isBizError: true, matchedRule: "heuristic_regex" };
    }
  }

  return { isBizError: false, matchedRule: "none" };
}
```

3. **CLI 输出增强**：在 `query_network` 输出列表中，对于识别出的业务错误展示 `200 [BIZ_ERR: code=500]` 与摘要文本。

#### 2.2.4 控制台日志指纹折叠与展示适配 [规划中]

在生产环境下，单包控制台日志常含大量重复轮询或告警：

1. **聚合折叠模型**：CLI 优先读取 v2 的 `consoleSummary`，或在 `crates/bug-lens-cli/src/query/console.rs` 中对历史包按 `[level, location, normalizedText]` 实时折叠；
2. **终端展示格式**：
   ```text
   [#042] [WARN] [x128 times | +120ms..+14500ms] ResizeObserver loop completed with undelivered notifications.
          location: vendors.js:1042:18
   [#043] [ERROR] [x1 time | +3400ms] Uncaught TypeError: Cannot read properties of undefined (reading 'permissions')
          sourceMapped: app/views/Editor.vue:341:12 (handleSubmit)
   ```
3. **交互控制开关**：`--unfold` 全量时间线展开、`--minCount <N>` 仅筛选高频重复日志。

---

### 2.3 P2 高级诊断工具扩充 [规划中]

#### 2.3.1 浮层与 CSS 诊断工具（`get_css` 命令）

当前 `crates/bug-lens-cli/src/tools/get_scene.rs` 与 `crates/bug-lens-cli/src/query/cascade.rs` 已提供 `--selector` 与 `--cssProperty` 级联查询及布局溢出自动诊断（`text_overflow` / `flex_squeeze` / `grid_overflow`）。后续可独立提供专精命令：

```bash
# 规划语法
bug-lens-cli get_css [--selector <cssSelector>] [--sceneId <sceneUuid>] [--property <prop>] [--format text|json]
```

**输出契约结构**：

- 优先消费 v2 规范的 `issues/<sceneId>/dom-styles.json`（Winner Rules），兼容降级消费 `cascade.json` + `dom-context.json`；
- 统一返回 Target Element、`Winner CSS Rules`（含来源样式表与 Specificity）、核心盒模型几何属性与 Portal 双向关联拓扑：

```markdown
# 典型输出示例

## Target: `button.el-dropdown-link` (@ app/widgets/NavBar.vue:42)

- **Box Dimensions**: 120px x 36px (client), scrollWidth=180px (overflow: 60px)
- **Winner Styles**:
  - `white-space: nowrap` (from: `.el-dropdown-link` in `navbar.vue?vue&type=style`)
  - `overflow: hidden` (from: `.el-dropdown-link` in `navbar.vue?vue&type=style`)
  - `text-overflow: ellipsis` (from: `.el-dropdown-link` in `navbar.vue?vue&type=style`)
  - `flex-shrink: 1` (from: `.flex-container > *` in `layout.css:12`)
- **Portal Linkage**:
  - Associated Dropdown Overlay: `#el-popper-4912` (mounted at `body > div:last-child`)
  - Trigger Action: `click` at +4200ms
```

#### 2.3.2 视觉关键帧差分与对比工具（`compare_frames` 与 `get_screenshot` 扩展）

1. **`get_screenshot` 扩展**：规划支持 `--settled`（读取 `step-N-settled.jpg`）与 `--final` / `--kind final`（读取 `final-frame.jpg`）；
2. **新增 `compare_frames --step <N>`**：对比瞬态帧与稳定帧的尺寸与局部像素变化区域，提示表单置红、弹窗出现或加载态消失位置。

---

## 3. `bug-lens-triage` Skill 演进与工作流设计

### 3.1 提示词工作流收敛状态

在 `v0.7.44` 中，`.agents/skills/bug-lens-triage/SKILL.md` 已完成第一轮收敛：确立了通过 `.agents/skills/bug-lens-triage/bin/bug-lens-cli` 进行“宏观 CLI 索引 + 微观派生 JSON/原始文件直读”的两层检索体系（`open_pack` 自动生成 `data/session-data.json`、`data/network-details.json` 与 `INDEX.md`，严禁对 `.js` 文件 `eval`）。随着下文 v2 规范能力逐步就绪，Skill 将进一步收敛向“全 CLI 驱动（`--bizError`、`get_css`、`--settled`/`--final`）”。

---

### 3.2 AI Agent 三步排查心智模型（v2 演进目标）

```text
+----------------------------------------------------------------------------------------------------+
|                               AI Agent 三步排查心智模型 (Three-Step Triage)                         |
+----------------------------------------------------------------------------------------------------+
|  [Step 1: Inspect Manifest 宏观定界与靶点锚定]                                                       |
|  - 命令: open_pack "<zipPath>"                                                                     |
|  - 目标: 提取会话环境、时序起止、现场 actual 描述、DOM 靶点选择器与组件定位、明确 Branch A/B 分支    |
+----------------------------------------------------------------------------------------------------+
                                                  │
                                                  ▼
+----------------------------------------------------------------------------------------------------+
|  [Step 2: Correlated Trace 关联因果探测与双通道过滤]                                               |
|  - 通道 1 (网络异常): query_network --status failed 联合 query_network --bizError                   |
|  - 通道 2 (脚本异常): query_console --level error (折叠模式) 锁定 sourceMapped 源码行列号           |
|  - 通道 3 (时序聚合): timeline --around scene:1 --windowMs 10000 还原因果推进链条                  |
+----------------------------------------------------------------------------------------------------+
                                                  │
                                                  ▼
+----------------------------------------------------------------------------------------------------+
|  [Step 3: Dual Grounding 视觉终态与状态双重定序]                                                   |
|  - 视觉校验: get_screenshot --settled / --final 核验真实报错与弹窗画面                              |
|  - 状态穿透: get_framework_state (主世界探针提取的 React Fiber / Vue 响应式状态)                      |
|  - 样式确证: get_css / get_scene --cssProperty 锁定胜出 CSS 选择器与冲突样式属性                    |
|  - 定案归因: 映射业务源码 -> 实施最小修复 -> 运行 reproduce.spec.ts 验证                            |
+----------------------------------------------------------------------------------------------------+
```

---

### 3.3 面向 v2 规范的 Skill 演进草案（供未来扩展参考）

> 注：现行线上已生效的 Skill 文档位于 `.agents/skills/bug-lens-triage/SKILL.md`（严格对齐当前 `crates/bug-lens-cli/` 的 12 条已实现命令，由 `tests/triage-cli/triage-cli-skill-contract.test.ts` 守卫防漂移）。下方片段仅展示当 `--bizError`、`get_css` 与 `--settled`/`--final` 落地后对应的指令演进目标：

```bash
# 阶段一：宏观测界与分流
"<skillDir>/bin/bug-lens-cli" open_pack "<绝对路径.zip>"

# Branch A（截图样式与布局）
"<skillDir>/bin/bug-lens-cli" get_css --selector "<目标选择器或类名>"

# Branch B（运行时异常与报文）
"<skillDir>/bin/bug-lens-cli" query_network --status failed
"<skillDir>/bin/bug-lens-cli" query_network --bizError
"<skillDir>/bin/bug-lens-cli" query_console --level error
"<skillDir>/bin/bug-lens-cli" timeline --around scene:1 --windowMs 10000
"<skillDir>/bin/bug-lens-cli" get_request "<requestId>" --jsonPath "data.result.errors"
"<skillDir>/bin/bug-lens-cli" get_framework_state --component "<ComponentName>"
"<skillDir>/bin/bug-lens-cli" get_screenshot --step 1 --settled
"<skillDir>/bin/bug-lens-cli" get_screenshot --final
```

---

## 4. 优先级清单与多阶段落地规划 (Roadmap)

### 4.1 实施优先级评级标准

- **P0（紧急阻塞级）**：导致 AI 排查链路中断、核心证据缺失的缺陷，立即执行；
- **P1（协议与性能级）**：消除格式摩擦、降低内存与 Token 消耗的核心能力；
- **P2（高级诊断与体验级）**：扩展 CSS/浮层与视觉差分高级命令、完善视觉终态与 Skill 演进。

---

### 4.2 Phase 1: P0 与内存性能优化（已落地 `v0.7.44`）

- **已实施成果**：
  1. 原生 Rust CLI 重写（`crates/bug-lens-cli/`），`get_request` 请求体提取从 `headers` 门控解耦，覆盖 `details`/`entry.requestBody`/`postData`/`entry.request`（`crates/bug-lens-cli/src/tools/get_request.rs`）；
  2. `PackStorage::Disk` 磁盘按需惰性读取取代全盘预加载（`crates/bug-lens-cli/src/pack/storage.rs`），`open_pack` 自动剥壳生成 `data/session-data.json`、`data/network-details.json` 与 `INDEX.md`（`crates/bug-lens-cli/src/pack/open.rs`）；
  3. 完善测试守卫：`crates/bug-lens-cli/tests/cli_tests.rs`、`tests/triage-cli/triage-cli-contract.test.ts`、`tests/triage-cli/triage-cli-bundle.test.ts`、`tests/triage-cli/triage-cli-skill-contract.test.ts` 纳入 CI 门禁。

---

### 4.3 Phase 2: 过滤降噪与 v2 纯 JSON 协议支持 [规划中]

- **实施范围**：
  1. **v2 极简纯 JSON 协议与 CAS 寻址**：扩展端支持 `ai-minimal` 输出根目录 `session-data.json`、`network-details.json` 与 `network/blobs/<sha256:16>.bin`，CLI 优先直读并保持 v1–v4 自动剥壳兼容；
  2. **`query_network --bizError`**：识别 HTTP 200 下的 `{ code != 0, success == false }` 业务错误；
  3. **控制台日志折叠与去重**：`query_console` 默认折叠重复签名日志并提供 `--unfold` / `--minCount`。
- **验收标准**：
  - 构造 v2 与 v1–v4 双版本夹具，验证 CLI 零报错加载与 CAS 读取；
  - `--bizError` 准确识别主流业务报错 JSON；
  - 万条重复日志在默认折叠模式下输出控制在 50 行 / 5KB 内。

---

### 4.4 Phase 3: P2 高级诊断工具与双稳态视觉增强 [规划中]

- **实施范围**：
  1. **独立 `get_css` 命令与 Winner Rules**：消费 `dom-styles.json` 与 `dom-context.json`，输出 Winner CSS Rules 与 Portal 关联拓扑；
  2. **视觉关键帧差分与对比**：`get_screenshot` 支持 `--settled` 与 `--final`，新增 `compare_frames --step <N>`；
  3. **`bug-lens-triage` Skill 同步升级**：严格遵循 `crates/bug-lens-cli/` 先实现、契约测试同步补齐、最后更新 `.agents/skills/bug-lens-triage/SKILL.md` 的同批推进纪律，避免文档超前漂移。

---

### 4.5 多阶段任务对比汇总矩阵

| 阶段 / 任务项                                                      | 优先级    | 当前状态               | 负责模块 / 影响面                                                                               | 验证方法与验收标准                                                                                                 |
| ------------------------------------------------------------------ | --------- | ---------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Phase 1: `get_request` 请求体修复与解耦**                        | **P0**    | **已落地 (`v0.7.44`)** | `crates/bug-lens-cli/src/tools/get_request.rs`                                                  | `pnpm test:rust` 与 `tests/triage-cli/triage-cli-contract.test.ts` 验证 `--include body` 与顶层 `requestBody` 提取 |
| **Phase 1: Rust 磁盘按需读取 (`PackStorage`) 与 JSON 自动派生**    | **P1**    | **已落地 (`v0.7.44`)** | `crates/bug-lens-cli/src/pack/storage.rs`、`crates/bug-lens-cli/src/pack/open.rs`               | 32MB 包 Peak RSS ~4.73MB、冷启动 ~2.31ms，防 Zip Bomb 与 LRU K=10 通过测试                                         |
| **Phase 1: 两层检索 Skill 规范与防漂移门禁**                       | **P2**    | **已落地 (`v0.7.44`)** | `.agents/skills/bug-lens-triage/SKILL.md`、`tests/triage-cli/triage-cli-skill-contract.test.ts` | 严格 12 命令白名单与产物契约测试在 3 OS CI 矩阵全绿                                                                |
| **Phase 2: `query_network --bizError` 业务错误过滤**               | **P0/P1** | **规划中**             | `crates/bug-lens-cli/src/query/network.rs`                                                      | 包含典型 HTTP 200 业务错误 JSON 的单测识别率 100%                                                                  |
| **Phase 2: v2 极简 JSON 原生支持与 CAS 寻址**                      | **P1**    | **规划中**             | `src/export/`、`src/preview/evidence-package.ts`、`crates/bug-lens-cli/src/pack/`               | 双版本包夹具验证透明加载与 CAS blob 读取                                                                           |
| **Phase 2: 控制台日志指纹折叠 (`--unfold`)**                       | **P1**    | **规划中**             | `crates/bug-lens-cli/src/query/console.rs`                                                      | 5,000 条重复日志夹具下默认折叠输出 `< 5KB`                                                                         |
| **Phase 3: 独立 `get_css` 与 Portal 浮层拓扑**                     | **P2**    | **规划中**             | `src/entrypoints/content/collector/dom-snapshot.ts`、`crates/bug-lens-cli/src/query/cascade.rs` | 在含弹窗/下拉浮层包中正确输出 Winner Rules 与宿主锚点                                                              |
| **Phase 3: `--settled` / `--final` 稳态终态帧与 `compare_frames`** | **P2**    | **规划中**             | `src/recording/`、`crates/bug-lens-cli/src/tools/get_screenshot.rs`                             | `get_screenshot --step 1 --settled` 与 `--final` 稳定输出图像路径                                                  |

---

## 5. 协同接口与各方契约 (Cross-Milestone Contracts)

1. **与采集端规范（`docs/specifications/ai-evidence-pack-spec.md`）的契约**：
   - 演进至 v2 时文件命名严格匹配：`manifest.json`、`session-data.json`、`network-details.json`、`network/blobs/<sha256:16>.bin`、`screenshots/*-settled.jpg`、`screenshots/final-frame.jpg`；
   - 字段类型严格遵循 TypeScript 与 Rust Serde 契约，扩展未知字段通过 `#[serde(flatten)]` 无损透传。
2. **与 Agent 消费端的契约**：
   - CLI 所有命令保证返回纯文本或受 `apply_json_budget` 保护的合法 JSON，输出字符数受控于 `maxChars`；
   - 截图与图像资产通过工作区磁盘路径（`savedImagePath` 等）交由 Agent `read_file` 读取，不向文本流倾倒大体积 Base64。
3. **向后兼容性契约**：
   - 工具链对历史 v1–v4 数据包保持 100% 只读兼容，自动剥壳派生 `data/session-data.json` 与 `data/network-details.json`，保证既有归档资产不受任何破坏。
