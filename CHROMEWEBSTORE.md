# Chrome Web Store Listing & Submission Guide — Bug Lens

> **Version Alignment**: Manifest `v0.7.54`  
> **Target Store**: [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole)

---

## 1. 商店基本信息 (Store Listing — Copy & Paste)

### Extension Name

- **English (`en`)**:

```text
Bug Lens - Repro Steps & Bug Logs for Antigravity & Gemini 4 Neon
```

- **简体中文 (`zh_CN`)**:

```text
Bug Lens - 录制复现步骤与报错日志，适配反重力 Antigravity & Neon
```

### Short Description (Max 132 chars)

- **English (`en`)**:

```text
Stop wasting agent quota on bug repro. Record clicks, repro steps, console & network logs in 1 click for Antigravity & Neon.
```

- **简体中文 (`zh_CN`)**:

```text
别再用 Agent 盲点页面烧配额：5 秒录完复现步骤、Console 与网络日志，一键直出结构化诊断包给反重力 Antigravity & Neon。
```

### Detailed Description (English)

```text
Stop wasting agent time and quota letting AI blindly click through authenticated pages to reproduce a bug. Spend 5 seconds reproducing the issue yourself—Bug Lens automatically packages your interaction steps, Console errors, Network payloads, and DOM/framework state for Antigravity & Gemini 4 Neon (as well as Claude Code, Codex, Grok Build, and other AI assistants), helping the planner pinpoint root causes in one shot while saving time and tokens.

Debugging frontend issues with AI assistants often fails because critical runtime context is missing. Bug Lens bridges this gap with one-click recording to collect clean, reproducible diagnostic evidence and formatted prompts.

Key Features:

1. Full-Stack Context Capture
- Console & Runtime Logs: Accurately captures console errors, warnings, and stack traces.
- Network Traffic: Correlates failed API requests, HTTP status codes, headers, and payloads.
- User Interaction Timeline: Records clicks, inputs, and navigation actions leading up to the issue.
- Visual Evidence: Captures DOM state snapshots, visual click indicators, and synchronized tab recordings.

2. AI-Optimized Export Formats
- Generates token-efficient Markdown prompts and structured JSON data.
- Built-in formatting tailored for direct consumption by Grok Build, Claude Code, Codex, and custom AI agents.
- Automatically copies formatted AI prompts to the system clipboard upon export.

3. Privacy-First & 100% Local Processing
- All recording, log processing, and packaging happen strictly inside your local browser.
- Zero external data transmission or third-party telemetry.
- Automatic sanitization of sensitive data (Authorization headers, Cookies, and password fields).

How to Use:

1. Open the Bug Lens extension popup on your web application.
2. Click "Start Recording" (or press Alt+R / Option+R) and reproduce the bug.
3. Click "Stop & Export" to review captured evidence.
4. Paste the auto-copied AI prompt directly into your AI assistant for rapid root-cause analysis and automated fixes.

Privacy & Security:
Bug Lens does not collect, transmit, or share user data to remote servers. All diagnostic evidence is processed and stored locally.
```

### Detailed Description (Chinese / 中文详细说明)

```text
别再让 Agent 自己盲点登录态页面既慢又烧配额——自己花 5 秒复现一遍，Bug Lens 自动将交互步骤、Console 报错、网络请求报文与组件状态打包输出给反重力 Antigravity & Gemini 4 Neon（同时兼容 Claude Code、Codex、Grok Build 等 AI 编程助手），让 Planner 一步定位根因、省时省 Token。

在使用 AI 辅助排查前端问题时，往往因为缺少运行时上下文导致 AI 无法准确定位。Bug Lens 让你一键将浏览器异常会话打包为结构化、高保真的诊断证据与提示词，让 AI 一步到位精准修复 Bug。

核心特性：

1. 全维度现场捕获
- 报错与日志：精确抓取 Console Error、Warning 及完整调用栈
- 网络请求追踪：自动关联失败的 API 请求、状态码、Headers 与 Payload
- 交互时间线：记录触发 Bug 前后的用户点击、输入及页面跳转时序
- 可视化证据：支持 DOM 状态快照、点击高亮与音视频同步录制

2. 专为 AI 编程优化的导出格式
- 提供高 Token 效率的 Markdown 提示词与结构化 JSON 数据
- 深度适配 Grok Build、Claude Code、Codex 与各类 AI Agent 的上下文格式
- 导出完成后自动将结构化 Prompt 复制到系统剪贴板，即贴即用

3. 隐私与数据安全第一
- 纯本地处理：所有录制、日志解析与证据打包均在浏览器本地完成，绝无外部服务器上传
- 敏感数据脱敏：自动识别并遮蔽 Authorization、Cookie 及指定密码字段

3步极速工作流：

1. 捕获：在发生异常的网页点击 Bug Lens 开始录制（或使用快捷键 Alt+R / Option+R）并复现 Bug。
2. 导出：点击“结束并导出”，系统自动打包证据并生成 AI 诊断提示词。
3. 修复：直接粘贴给 Grok Build、Claude Code、Codex 等 AI 助手，秒级获取根本原因分析与修复代码。

隐私与安全性说明：
Bug Lens 不会向任何远程服务器收集、传输或共享用户数据。所有诊断证据均在本地存储与处理。
```

### Category

```text
Developer Tools
```

### Single Purpose Statement

```text
Record browser tab interactions, console error logs, network traffic, and DOM state to generate self-contained, reproducible web bug reports and structured AI prompts locally.
```

---

## 2. 权限说明清单 (Permissions Justification)

> Chrome 审核团队要求对 `manifest.json` 中声明的每一项权限提供具体的业务逻辑理由。直接复制下方表格右侧文本填写至开发者后台：

| Permission                  | Category | Standard Justification for Chrome Web Store Review                                                                                 |
| :-------------------------- | :------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| `activeTab`                 | Required | Required to inspect the user-selected active tab and initialize recording controls when the user clicks the extension action.      |
| `tabs`                      | Required | Required to query current tab properties and maintain tab identification during multi-tab recording sessions.                      |
| `alarms`                    | Required | Required to schedule non-blocking background cleanup tasks and maintain session state heartbeats.                                  |
| `clipboardWrite`            | Required | Required to copy the structured AI Prompt markdown directly to the system clipboard upon export completion for instant AI pasting. |
| `debugger`                  | Required | Required to attach Chrome DevTools Protocol (CDP) for capturing raw network traffic and console error logs while recording bugs.   |
| `downloads`                 | Required | Required to save and export packaged bug evidence archives (ZIP files containing video and JSON logs) directly to local storage.   |
| `offscreen`                 | Required | Required to host audio/video encoding and file archiving in an offscreen document without freezing the extension popup UI.         |
| `scripting`                 | Required | Required to dynamically inject visual interaction trackers (click indicators) into the active page during recording sessions.      |
| `storage`                   | Required | Required to save user preferences, recording configurations, and draft bug evidence locally on the device.                         |
| `tabCapture`                | Required | Required to capture visual tab video and audio streams for generating bug reproduction video files.                                |
| `unlimitedStorage`          | Required | Required to hold temporary video recordings and extensive console log artifacts locally without quota limits.                      |
| `webNavigation`             | Required | Required to track page navigation events during recording so evidence collection remains uninterrupted across reloads.             |
| `http://*/*`, `https://*/*` | Host     | Requested on-demand to allow users to capture network payloads and console logs on specific web application domains.               |

---

## 3. 图像与媒体资产规划 (Graphics & Media Specification)

### 宣传视频 (Promo Video · YouTube URLs)

- **English Promo (`en`) — Chrome Web Store / Edge Add-ons 主推**：`https://www.youtube.com/watch?v=7gA0mI0c6O0`（短链：`https://youtu.be/7gA0mI0c6O0`） — `Ready`
- **Chinese Promo (`zh-CN`) — 简体中文演示**：`https://www.youtube.com/watch?v=5_ETXR_h1Xk`（短链：`https://youtu.be/5_ETXR_h1Xk`） — `Ready`

### 商店图标与截图清单（5 张 `1280×800` `rgb24` 无 Alpha）

| Asset                              | Dimensions & Format    | Asset Path & Theme                                                                                                                                                                                                                  | Status |
| :--------------------------------- | :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----- |
| **Store Icon**                     | 128×128 PNG            | `src/icons/icon_idle_128.png`                                                                                                                                                                                                       | Ready  |
| **Screenshot 1 (Hero / Capture)**  | 1280×800 PNG (`rgb24`) | `demo-studio/deliverables/store-screenshots-v0.7.45/{en,zh}/01-hero-capture.png`（同步至 `store-assets/screenshot1.png`）<br>一键全维度捕获：点击轨迹、Console 报错与网络时序。                                                     | Ready  |
| **Screenshot 2 (Ticket Preview)**  | 1280×800 PNG (`rgb24`) | `demo-studio/deliverables/store-screenshots-v0.7.45/{en,zh}/02-ticket-preview.png`（同步至 `store-assets/screenshot2.png`、`docs/assets/webstore-screenshot-evidence.png`）<br>工单预览与裁剪：剔除误操作步骤，输出干净离线证据包。 | Ready  |
| **Screenshot 3 (Annotation)**      | 1280×800 PNG (`rgb24`) | `demo-studio/deliverables/store-screenshots-v0.7.45/{en,zh}/03-screenshot-annotation.png`（同步至 `store-assets/screenshot3.png`）<br>Option+X 截图标注：像素测量、箭头指向与双语批注。                                             | Ready  |
| **Screenshot 4 (Popup & Privacy)** | 1280×800 PNG (`rgb24`) | `demo-studio/deliverables/store-screenshots-v0.7.45/{en,zh}/04-popup-privacy.png`<br>100% 本地运算，敏感 Token/Cookie 自动脱敏与快捷开关面板。                                                                                      | Ready  |
| **Screenshot 5 (AI & CLI Triage)** | 1280×800 PNG (`rgb24`) | `demo-studio/deliverables/store-screenshots-v0.7.45/{en,zh}/05-ai-cli-triage.png`<br>原生 Rust CLI 过滤 99.6% 噪音，直连 Grok Build / Claude Code / Codex 定位根因。                                                                | Ready  |
| **Small Promo Tile**               | 440×280 PNG (`rgb24`)  | `store-assets/promo_small_440x280.png`                                                                                                                                                                                              | Ready  |
| **Marquee Promo Tile**             | 1400×560 PNG (`rgb24`) | `store-assets/promo_marquee_1400x560.png`                                                                                                                                                                                           | Ready  |

---

## 4. 隐私与数据管理 (Privacy Practices)

针对 Chrome Web Store 后台 **Privacy practices** 问卷的填报标准：

- **Single Purpose Certifications**:
  - [x] Data is NOT sold to third parties.
  - [x] Data is NOT used or transferred for purposes unrelated to the item's core functionality.
  - [x] Data is NOT used or transferred to determine creditworthiness or for lending purposes.

- **Data Collection Declarations**:
  - **Do you collect user data?**: Select **No** (All processing is strictly local).

---

## 5. 打包上架标准流程 (Release SOP)

### 步骤 1: 验证与编译生成 Release 包

```bash
# 1. 运行类型检查与测试
pnpm run typecheck

# 2. 编译并打包为 Release ZIP
pnpm run package
```

产物位置：根目录下生成 `dist-zip/bug-lens-v0.7.54.zip`

### 步骤 2: 提交至 Chrome Developer Dashboard

1. 打开 [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole)。
2. 点击 "Add new item" 或进入现有扩展包管理页面，上传最新版本的 ZIP 文件。
3. 复制本文件 第 1 节 中的 `Extension Name`、`Short Description`、`Detailed Description`、`Category` 与 `Single Purpose`。
4. 在权限理由页面，按 第 2 节 的表格，将每一项权限的 `Justification` 逐一粘贴至后台文本框。
5. 上传 `src/icons/icon_idle_128.png` 图标及制作好的 1280×800 截图。
6. 在 Privacy practices 页按照 第 4 节 进行勾选并提供公开隐私政策地址（填 GitHub README 链接或 `PRIVACY.md`）。
7. 确认无误后点击 "Submit for review" 提交审核。

---

## 6. 版本变更记录 (Version History)

| Version   | Date       | Changes Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Store Status         |
| :-------- | :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------- |
| `v0.7.54` | 2026-12-30 | Make IssueEditor Save & Stop reuse the recording widget stop/export workflow on both desktop and mobile H5 so `stopAction` (`preview` / `silentExport`), `autoCopyPrompt`, clipboard copy, saving progress, and toast feedback stay consistent, while guarding the onboarding bubble against flashing during saving/closing; add deterministic human-authored export ZIP filename labels (`customTitle` → first scene `actual` → first scene `expected`, omitted in `strict` mode); fix a Rust clippy lint in `bug-lens-cli`.                                               | Ready for Submission |
| `v0.7.53` | 2026-12-30 | Restore automatic circle-gesture highlight collection (`circle_highlight`) with clean highlight-box screenshots and live drag/resize re-annotation, plus three-layer promotion deduplication (`sourceInteractionId`, `supersede`, sequence/export guards) when escalating to an Issue Scene; add configurable idle auto-pause threshold (`30s` / `1m` / `5m` / `Never`) in Popup and Options; sync mobile recording bar stop label (`Stop & Export`), action tooltips, onboarding copy, and live header pause/health badge with desktop.                                    | Submitted            |
| `v0.7.52` | 2026-12-21 | Add quick locate-step action and L shortcut in the screenshot lightbox across Preview and offline HTML reports, jumping directly to grouped interaction cards with tab switching, pulse highlight, smooth scroll, and video seek; prevent synthetic initial pointermove from falsely resuming remote idle pause across tabs; add timeouts to CDP enable/auto-attach (5s) and mobile viewport probe (2s), and restrict rich-text ticket HTML clipboard copy strictly to ticket export mode; stabilize saving progress label timing and harden atomic CLI binary replacement. | Submitted            |
| `v0.7.51` | 2026-12-17 | Add circle-to-select gesture detection and animated region-target capture overlay during recording; introduce staged saving progress & shimmer indicator on the recording widget; fix multi-tab idle-time drift, page-refresh widget duplication, and paused-interval duration calculation in native Rust CLI; add preview workspace entrance motion, collapsible long URLs in step cards & ticket preview, and shared preview/report theme styles.                                                                                                                         | Submitted            |
| `v0.7.50` | 2026-12-10 | Add multi-tab video coverage tracking and unified session timeline playback integration across secondary tabs; update bilingual extension listing name & short description for Antigravity and Gemini 4 Neon with manifest short_name; refactor core modules, sync i18n language hot-reload, and guard active theme hover states.                                                                                                                                                                                                                                           | Submitted            |
| `v0.7.49` | 2026-12-08 | Add drag-box region selection and independent nested box deletion in recording annotation; fix Vue 3/React 18 component tree & globalState capture via MAIN-world probing, preserve valueless query params and stack :line:col during privacy sanitization, and fix query-hashed SourceMap URL resolution; harden native Rust triage CLI with console deduplication, HTTP 200 business-error detection, telemetry filtering, and E2E coverage.                                                                                                                              | Submitted            |
| `v0.7.48` | 2026-12-06 | Polish Sunset Mist and Neko Stationery themes across Popup, Options, Preview, and offline HTML reports: unify Sunset design tokens with WCAG AA contrast and missing states; refine Neko responsive sticker bounds, cat-ear alignment, and issue-scenes panel scrolling; fix offline report toggle dot specificity and stacked narrow-viewport layout.                                                                                                                                                                                                                      | Submitted            |
| `v0.7.47` | 2026-12-05 | Default compact clipboard prompt with inline multiline A/B/C mode selector (diagnose-only / direct-fix / reproduce-fix-verify) paired with mode-gated bug-lens-triage Skill routing; fix Neko stationery theme preview and offline HTML report panel scrolling while preserving protruding sticker accents.                                                                                                                                                                                                                                                                 | Submitted            |
| `v0.7.46` | 2026-12-03 | Multi-theme skin system introducing Sunset Mist and Neko real-cat stationery skins across Popup, Options, Preview, and offline HTML reports with sync toggle; decoupled zero-jitter fixed Options sidebar, streamlined topbar, asymmetric tooltip hover delay, and Retina 2x / 1080p30 site showcase refresh.                                                                                                                                                                                                                                                               | Submitted            |
| `v0.7.45` | 2026-12-02 | Adaptive mobile video recording crop with offscreen WebGL2/2D worker and live orientation/resize contain adaptation, Grok Build assistant rename & localized demo videos, Astro 5 SSG site rebuild, and recording/CDP/E2E reliability hardening.                                                                                                                                                                                                                                                                                                                            | Submitted            |
| `v0.7.44` | 2026-11-26 | Native Rust triage CLI with streaming zip-bomb protection and cross-platform SHA-256 installers, interactive ticket curation with URL protocol allowlisting, progressive quick-export onboarding, and refined interaction grouping.                                                                                                                                                                                                                                                                                                                                         | Submitted            |
| `v0.7.43` | 2026-11-21 | Redesigned mobile emulation UX with edge-docked pill & compact side menu, zero-overlap IssueEditor & SelectionOverlay scroll mode, exact viewport screenshot cropping, and zero-regression PC desktop isolation.                                                                                                                                                                                                                                                                                                                                                            | Submitted            |
| `v0.7.42` | 2026-11-20 | Chrome DevTools mobile emulation UI & Pointer Events adaptation, draggable preview/report workspace split resizer, strict-CSP externalized offline report i18n, and local-timestamped ZIP export filenames.                                                                                                                                                                                                                                                                                                                                                                 | Submitted            |
| `v0.7.41` | 2026-11-12 | Unified extract-first workspace with plain data/*.json & INDEX.md, two-tier triage CLI with LRU pack management, and decoupled ticket/preview architecture.                                                                                                                                                                                                                                                                                                                                                                                                                 | Submitted            |
| `v0.7.40` | 2026-11-06 | Enhanced Issue Scene Editor & Ticket modal workflow with design system tokens; refined privacy sanitization, decoupled content scripts, and optimized bundle size.                                                                                                                                                                                                                                                                                                                                                                                                          | Submitted            |
| `v0.7.39` | 2026-11-03 | Zero-dependency bug-lens-triage Skill with bundled in-memory CLI; single-step open_pack with auto image extraction and cross-command active pack cache; streamlined single skill entrypoint.                                                                                                                                                                                                                                                                                                                                                                                | Submitted            |
| `v0.7.38` | 2026-11-03 | In-memory ZIP inspection and CSS cascade queries; seamless multi-tab recording with distributed widget sync and parallel SourceMap resolution.                                                                                                                                                                                                                                                                                                                                                                                                                              | Submitted            |
| `v0.7.37` | 2026-10-23 | Adaptive O(1) singleton workspace prompts with Windows PowerShell & POSIX unzipping; safe auto-injected absolute paths; zero workspace pollution.                                                                                                                                                                                                                                                                                                                                                                                                                           | Submitted            |
| `v0.7.36` | 2026-10-22 | iOS 26 liquid glass segmented control in settings; redesigned flow layout text annotations with halo stroke and vibrant red `#FA5352`; website changelog timeline.                                                                                                                                                                                                                                                                                                                                                                                                          | Submitted            |
| `v0.7.35` | 2026-09-28 | Standalone Chrome-style settings dashboard, zero-shift controls, enhanced multi-tab session perception, and synchronized recording status.                                                                                                                                                                                                                                                                                                                                                                                                                                  | Submitted            |
| `v0.7.34` | 2026-09-05 | High-precision source path & line number extraction for Vue 2, Vue 3 & React, Hooks reactive state unpacking, sensitive sanitization, offline fixture app E2E matrix.                                                                                                                                                                                                                                                                                                                                                                                                       | Ready for Submission |
| `v0.7.33` | 2026-09-04 | Silent export responsiveness optimization, IndexedDB write batching & transaction lock mitigation, full 21 E2E stress suite hardening.                                                                                                                                                                                                                                                                                                                                                                                                                                      | Ready for Submission |
| `v0.7.32` | 2026-08-21 | Widget position persistence across sessions, recording lock states, export toast card UI optimizations, and database loading performance optimizations.                                                                                                                                                                                                                                                                                                                                                                                                                     | Ready for Submission |
| `v0.7.3`  | 2026-08-21 | Store listing and notification text refinement with Codex & AI assistant representations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Submitted            |
| `v0.7.2`  | 2026-08-19 | Fix silent export package missing offline HTML report template & assets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Submitted            |
| `v0.7.1`  | 2026-08-19 | Store listing optimization for AI coding assistant workflows (Cursor, Claude Code, Antigravity).                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Submitted            |
| `v0.6.0`  | 2026-08-12 | Alignment with CDP log capture, clipboard AI prompt copy, pnpm tooling.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Submitted            |
