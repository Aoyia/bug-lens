import type { Locale } from "./site";

export interface ReleaseHighlight {
  title: string;
  desc: string;
}

export interface ReleaseEntry {
  version: string;
  date: string;
  cliCommand?: string;
  highlights: Record<Locale, ReleaseHighlight[]>;
}

export const RELEASES: ReleaseEntry[] = [
  {
    version: "0.7.54",
    date: "2026-12-30",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "问题现场「保存并结束」对齐导出工作流配置：",
          desc: "修复桌面端与移动端 H5 问题现场编辑器点击「保存并结束」时跳过用户导出配置的问题。提交问题现场后统一复用录制条的结束导出流程，严格遵循 stopAction（预览 / 静默导出）与 autoCopyPrompt 设置，并完整保留保存进度条、剪贴板自动复制与提示反馈；同时增加保存态与关闭态守卫，防止导出期间误弹新手引导气泡。",
        },
        {
          title: "导出证据包支持基于人工文本的语义化命名：",
          desc: "导出 ZIP 文件名按「自定义会话标题 → 首个问题现场的实际现象 → 首个问题现场的预期结果」优先级生成确定性可读标签，不回退到页面标题、URL 或报错文案（strict 隐私模式不附加标签），并保留 web-bug-report- 前缀与短 ID、本地时间戳后缀，便于在下载目录中快速辨识。",
        },
      ],
      en: [
        {
          title: "Issue Editor Save & Stop Follows Export Workflow Settings: ",
          desc: "Fixes Save & Stop inside IssueEditor bypassing workflow settings on both desktop and mobile H5. After committing the issue scene, it now reuses the recording widget's stop/export handler so stopAction (preview vs silentExport), autoCopyPrompt, clipboard copy, saving progress bar, and toast feedback stay fully consistent, while guarding the onboarding bubble against flashing during saving or closing.",
        },
        {
          title: "Deterministic Human-Authored Export ZIP Naming: ",
          desc: "Adds a readable filename label resolved strictly from human-authored text in priority order: custom session title → first non-empty issue scene actual text → first non-empty expected text. Never falls back to page titles, URLs, or errors (omitted in strict privacy mode), while keeping the web-bug-report- prefix, short ID, and local timestamp suffix intact.",
        },
      ],
    },
  },
  {
    version: "0.7.53",
    date: "2026-12-30",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "画圈聚焦自动收集与额外标注三层防重复：",
          desc: "恢复录屏画圈手势的自动收集（circle_highlight），识别瞬间抢在浮层出现前抓取干净画面并绘制外白内红高亮矩形框，拖拽或缩放选区框时基于短期内存原图缓存无重影重绘。点击浮层「标记现场」（含编辑器重选）提交后自动撤销原画圈并精确回扣质量计数，取消编辑保留原画圈；同时在问题上下文与预览/导出读取层兜底去重，未升级的画圈步骤会作为独立原子项展示并按需注入 AI Prompt 提示（Playwright 复现脚本继续跳过）。",
        },
        {
          title: "闲置自动暂停阈值可配置：",
          desc: "在 Popup 快捷面板与 Options 设置页新增「闲置自动暂停」选项（30 秒 / 1 分钟 / 5 分钟 / 不暂停），选择「不暂停」时停用子 iframe 活跃心跳上报并避免因无操作自动暂停录制；配置在存储策略、会话握手与双端偏好间保持同步。",
        },
        {
          title: "移动端录制条文案、Tooltip 与暂停状态对齐桌面端：",
          desc: "将移动端展开菜单的停止按钮文案统一为「结束并导出」，补齐 4 个操作按钮的悬浮提示并支持语言热更新；首次引导文案中的旧词「标点」更新为「圈出问题」，并同步菜单头部圆点与 REC / 已暂停 / 闲置已暂停 / 健康状态徽标。",
        },
      ],
      en: [
        {
          title:
            "Circle Highlight Auto-Collection & Three-Layer Deduplication: ",
          desc: "Restores automatic circle_highlight recording with clean pre-overlay highlight-box screenshots and flicker-free re-annotation from a short-lived raw frame cache when dragging or resizing. Promoting a circle via Mark Scene (including editor Reselect) supersedes the original record and adjusts quality counts while cancelling restores it; sequence context and preview/export readers also enforce deduplication. Unpromoted circles appear as atomic steps and conditionally add AI prompt hints while Playwright generation continues skipping them.",
        },
        {
          title: "Configurable Idle Auto-Pause Threshold: ",
          desc: "Adds an Idle Auto-Pause setting (30s / 1 min / 5 min / Never) across both the Popup panel and Options page, disabling subframe activity heartbeats when set to Never and syncing consistently with storage policy, session handshake, and app settings.",
        },
        {
          title: "Mobile Recording Bar Copy, Tooltips & Live Status Sync: ",
          desc: "Aligns the mobile menu stop label with desktop Stop & Export, adds matching tooltips with language hot-reload across all 4 action buttons, updates mobile onboarding copy to say pinpoint an issue, and keeps the mobile menu header dot and status badge (REC / Paused / Idle Paused / Health) synced live.",
        },
      ],
    },
  },
  {
    version: "0.7.52",
    date: "2026-12-21",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "截图大图一键定位交互步骤：",
          desc: "在预览工作区与离线 HTML 报告的大图查看器工具栏新增「定位步骤」按钮与 L 快捷键（忽略带修饰键组合），点击后自动收起上层工单弹窗、切回步骤页签并按聚合卡片 ID 精确定位，居中平滑滚动、脉冲高亮并联动录像时间轴；标题同步显示聚合步骤编号，问题现场图与回退图自动隐藏该按钮。",
        },
        {
          title: "多标签闲置恢复防误触与录制导出稳定性加固：",
          desc: "过滤切回标签页时首个合成 pointermove（4px 基准锚点）避免误解除远端闲置暂停；为 CDP 启用/自动附加指令增加 5s 超时、移动端视口探测增加 2s 超时；将富文本工单 HTML 剪贴板写入严格限定于 ticket 导出模式，并稳定保存进度文案时机与原生 CLI 二进制原子替换。",
        },
      ],
      en: [
        {
          title: "One-Click Locate Step from Screenshot Lightbox: ",
          desc: "Adds a Locate Step toolbar button and L shortcut (ignoring modifier combos) to the screenshot viewer across both Preview and offline HTML reports—closing overlapping ticket modals, switching to the Steps tab, scrolling the matched grouped card into view with a pulse highlight, and syncing video playback. Viewer titles now reflect grouped step numbers, and the button hides on issue-scene and fallback images.",
        },
        {
          title: "Multi-Tab Idle Resume Guard & Recording/Export Hardening: ",
          desc: "Ignores the initial synthetic pointermove (4px anchor) when switching back to a tab during remote idle pause; adds 5s timeouts to CDP enable/auto-attach commands and a 2s timeout to mobile viewport probing; scopes rich-text ticket HTML clipboard copy strictly to ticket export mode; stabilizes saving progress label timing and switches native CLI binary installation to atomic replace.",
        },
      ],
    },
  },
  {
    version: "0.7.51",
    date: "2026-12-17",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "画圈手势智能圈选与导出保存分阶段进度流水线：",
          desc: "录制期间新增鼠标画圈手势识别（circle-gesture-detector）与实时光晕目标解析覆盖层，支持快捷圈选问题区域；同步上线打包导出分阶段进度同步与悬浮挂件微光提示（finalizing → assembling → packing → downloading），并在原生 Rust CLI 中补齐暂停区间扣除与有效视频时长标注。",
        },
        {
          title: "多标签页闲置漂移修复与预览工作区体验升级：",
          desc: "修复跨标签页录制闲置计时漂移、页面刷新挂件重复挂载及播放器图标状态切换；新增预览工作区入场动效（支持减弱动态）、步骤卡片与工单弹窗长 URL 折叠展示，以及预览页与离线报告共享主题样式抽离。",
        },
      ],
      en: [
        {
          title:
            "Circle-to-Select Gesture Capture & Staged Saving Progress Pipeline: ",
          desc: "Adds pointer circle-gesture detection and a live region-target resolution overlay for instant issue annotation during recording; introduces staged export progress reporting with a shimmer indicator on the recording widget and paused-interval wall-span / effective video duration reporting in the native Rust CLI.",
        },
        {
          title: "Multi-Tab Idle Drift Fix & Preview Workspace Polish: ",
          desc: "Fixes multi-tab idle-time drift, duplicate recording widget injection on page refresh, and timeline player icon state toggles; adds reduced-motion-aware preview workspace entrance motion, collapsible long URLs in step cards and ticket previews, and shared preview/report theme styles.",
        },
      ],
    },
  },
  {
    version: "0.7.50",
    date: "2026-12-10",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "多标签页视频覆盖与全景时间线回放集成：",
          desc: "新增跨标签页录制焦点事件与视频覆盖编排（tab-video-coverage）及统一时间线播放器（session-timeline-player），在预览工作区与离线 HTML 报告中无缝串联主录屏视频与辅标签页关键帧快照；同步完成扩展中英文商店名称与简介（面向 Antigravity 与 Gemini 4 Neon）及 short_name 适配。",
        },
        {
          title: "架构精简重构与 i18n / 皮肤状态修复：",
          desc: "完成核心采集、导出、样式令牌与共享工具模块化重构并补齐单元测试；修复预览页与授权页语言热切换同步，以及落日柔雾/猫猫手账主题下的激活态悬停对比度。",
        },
      ],
      en: [
        {
          title: "Multi-Tab Video Coverage & Unified Session Timeline Player: ",
          desc: "Introduces tab-focus video coverage compilation and a unified timeline player that stitches primary tab video with secondary tab snapshot segments across both the Preview workspace and offline HTML reports; updates bilingual extension store listing copy for Antigravity and Gemini 4 Neon with manifest short_name.",
        },
        {
          title: "Core Architecture Refactoring & i18n / Theme State Fixes: ",
          desc: "Streamlines collector, exporter, CSS token, and shared utility modules with expanded unit test coverage; fixes runtime i18n language hot-reload synchronization and active tab/button hover contrast across Sunset Mist and Neko themes.",
        },
      ],
    },
  },
  {
    version: "0.7.49",
    date: "2026-12-08",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "录屏主世界框架组件树采集与 SourceMap 精准还原：",
          desc: "新增 MAIN 世界自包含探针，打通录屏期间 Vue 3（含微前端双 Vue 与 DevTools v6 包装解包、元素/Fragment VNode 深度穿透）及 React 18 createRoot 组件树与全局状态脱敏采集；修复带无值缓存 hash 的脚本 SourceMap 路径推导、200 非 JSON 响应识别与负缓存，以及隐私脱敏吞入堆栈 :line:col 的畸变问题。",
        },
        {
          title: "原生 Rust Triage CLI 降噪升级与拖拽区域框选：",
          desc: "Rust CLI 新增 Console 重复折叠、HTTP 200 协议层业务错误嗅探、埋点域名降噪、| 多模式查询与更健壮的时间线锚点定位；录制标注支持鼠标拖拽框选问题区域、首次引导提示与嵌套选框独立删除。",
        },
      ],
      en: [
        {
          title:
            "MAIN-World Vue 3 / React 18 Tree Capture & Query-Hashed SourceMap Fix: ",
          desc: "Adds a self-contained MAIN-world probe so recording frameworkStates capture full nested Vue 3 (including micro-app dual-Vue and DevTools v6 wrappers), React 18 createRoot trees, and globalState; fixes query-hashed .map URL resolution, 200 non-JSON fallback classification with negative caching, and stack :line:col preservation during URL privacy sanitization.",
        },
        {
          title:
            "Native Rust Triage CLI Hardening & Drag-Box Region Selection: ",
          desc: "Upgrades the Rust CLI with duplicate console folding, HTTP 200 business-error detection, telemetry domain filtering, | multi-pattern queries, and resilient timeline anchors; adds drag-box issue region selection with first-use guidance and independent inner nested box deletion.",
        },
      ],
    },
  },
  {
    version: "0.7.48",
    date: "2026-12-06",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "落日柔雾皮肤令牌收敛、高对比度与状态打磨：",
          desc: "全面对齐 sunset-tokens.css 语义变量契约，修复 Popup 英文冲突按钮拥挤、设置按钮气泡越界及 Options 窄屏分段控件溢出问题；将高密度文本与状态徽标对比度提升至 WCAG AA 标准，并完整扩展 prefers-reduced-motion 减弱动态与系统深色模式隔离。",
        },
        {
          title: "猫猫手账细节精修与离线报告皮肤切换修复：",
          desc: "修复 Options 窄屏探头猫硬编码定位冲突、Preview 问题现场面板多卡片滚动受限、英文弹窗按钮截断与主按钮猫耳贴边裁剪；同时解决离线 HTML 报告切换按钮前置色点权重覆盖问题与 <=900px 窄屏堆叠排版。",
        },
      ],
      en: [
        {
          title:
            "Sunset Mist Token Convergence, Contrast & Interaction Polish: ",
          desc: "Aligns semantic CSS tokens across Popup, Options, and Preview; resolves English conflict-button crowding, rightmost popup tooltip clipping, and narrow Options segmented-control overflow; upgrades dense data text contrast to WCAG AA (>= 4.5:1) with full prefers-reduced-motion and dark-scheme isolation.",
        },
        {
          title: "Neko Stationery Craft Polish & Offline Report Toggle Fix: ",
          desc: "Replaces rigid Options sticker offsets with responsive bounds, enables vertical scrolling in the Neko Preview issue-scenes pane, refines seamless button cat-ear alignment across viewports, and fixes offline HTML report toggle dot specificity and <= 900px stacked layout.",
        },
      ],
    },
  },
  {
    version: "0.7.47",
    date: "2026-12-05",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "A/B/C 分档精简剪贴板提示词与 Skill 模式路由：",
          desc: "将默认剪贴板提示词切换为多行 A/B/C 透明控制头（A 仅定位、B 直接修、C 复现修复并验证，默认 A），完整覆盖会话录制包与截图批注包；同步升级 bug-lens-triage Skill，支持按档位分流执行并在 C 档以交互记录、问题现场与 reproduce.spec.ts 作为 AI 复现配方。",
        },
        {
          title: "修复猫猫手账皮肤预览工作台滚动失效：",
          desc: "为猫猫皮肤预览页与离线报告工作区补充网格行高约束与面板 min-height: 0，保留探头猫与和纸胶带贴纸外溢效果的同时，恢复交互步骤、Console 日志与框架状态面板的正常滚动及窄屏纵向堆叠布局。",
        },
      ],
      en: [
        {
          title:
            "A/B/C Mode-Gated Compact Clipboard Prompt & Triage Skill Routing: ",
          desc: "Promotes the compact clipboard prompt to the default template with an inline multiline A/B/C mode selector (A diagnose-only, B direct fix, C reproduce-fix-verify; default A) across both session and screenshot packs; updates bug-lens-triage Skill to honor mode gates and treat interactions, issue scenes, and reproduce.spec.ts as AI reproduction recipes.",
        },
        {
          title:
            "Fix Neko Stationery Theme Preview & Offline Report Scrolling: ",
          desc: "Adds CSS Grid row sizing and panel min-height: 0 constraints scoped to the Neko theme so the Interactions, Console, and Framework State panels scroll normally on desktop and stack cleanly on narrow viewports without clipping the protruding cat and washi-tape stickers.",
        },
      ],
    },
  },
  {
    version: "0.7.46",
    date: "2026-12-03",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "全新多皮肤系统（落日柔雾 & 猫猫手账）与离线报告同步：",
          desc: "新增「落日柔雾」磨砂弥散光感与「猫猫」真实手账贴纸两套主题皮肤，完整覆盖 Popup、设置页、预览页与独立离线 HTML 报告（构建期内联 WebP 零外链，严格 CSP 兼容），支持设置页单行卡片一键切换、离线报告右上角三态循环切换及导出皮肤自动同步。",
        },
        {
          title: "设置页双栏防抖重构、图标提示延迟与展示素材升级：",
          desc: "将设置页左侧导航栏与右侧滚动区物理拆离，彻底消除高速滚动与弹性回弹下的侧栏抖动并精简顶栏与皮肤描述文案；全站图标按钮引入非对称 Tooltip 悬停延迟（450ms 悬停防误触、即时隐藏与点击即消）；官网演示视频与宽屏截图同步升级至 1080p30 与 Retina 2x。",
        },
      ],
      en: [
        {
          title:
            "Multi-Theme Skin System (Sunset Mist & Neko Journal) & Report Sync: ",
          desc: "Introduces Sunset Mist frosted ambient glow and Neko real-cat stationery themes across Popup, Options, Preview, and standalone offline HTML reports (build-time inlined WebP assets with strict CSP compatibility), complete with one-click theme cards, 3-state report theme toggling, and export theme synchronization.",
        },
        {
          title:
            "Zero-Jitter Split-Pane Options, Tooltip Hover Delay & 2x Media Refresh: ",
          desc: "Decouples the Options sidebar from the scrolling content pane to eliminate fast-scroll and overscroll jitter while streamlining the topbar and single-line theme descriptions; adds asymmetric tooltip hover delays (450ms hover / immediate leave & click dismiss) across icon buttons; upgrades landing demos to 1080p30 and Retina 2x screenshots.",
        },
      ],
    },
  },
  {
    version: "0.7.45",
    date: "2026-12-02",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "移动端录屏自适应分辨率裁剪与动态视口适配：",
          desc: "移动端仿真起录自动锁定高分竖屏画布（上限 2x DPR / 1920px 偶数对齐），通过 Offscreen 专属 Web Worker（WebGL2 主路径 + Canvas 2D 降级）实时居中裁剪，兼容居中 DevTools 与左上角嵌套布局，并在录制中途拖拽缩放、横竖屏切换或退出仿真时无缝等比居中不断流；PC 桌面端完全旁路零额外开销。",
        },
        {
          title: "官网 Astro 5 重构、多语言演示与录制稳定性加固：",
          desc: "官网迁移至 Astro 5 静态架构并上线中英文独立演示视频，AI 助手适配更名为 Grok Build；同步重构模块目录、修复后台标签页挂件关闭竞态与 CDP 跨源停录死锁，并补齐像素级移动录屏与全链路 E2E 回归覆盖。",
        },
      ],
      en: [
        {
          title: "Adaptive Mobile Video Cropping & Live Viewport Adaptation: ",
          desc: "Automatically locks high-DPI portrait canvas dimensions (up to 2x DPR / 1920px even-aligned) when recording in mobile emulation, using an offscreen Web Worker (WebGL2 primary with Canvas 2D fallback) to crop both centered DevTools and top-left tab layouts while adapting seamlessly to mid-recording resizes, orientation flips, and PC exit with zero overhead on desktop recordings.",
        },
        {
          title:
            "Astro 5 Website Rebuild, Localized Demos & Recording Hardening: ",
          desc: "Migrates the landing site to Astro 5 SSG with localized English/Chinese demo videos and renames the Cursor assistant preset to Grok Build; reorganizes workspace modules, resolves background widget close races and CDP OOPIF stop deadlocks, and expands pixel-verified mobile recording and full E2E coverage.",
        },
      ],
    },
  },
  {
    version: "0.7.44",
    date: "2026-11-26",
    cliCommand: "npx skills add Aoyia/bug-lens-skill -g -y",
    highlights: {
      zh: [
        {
          title: "原生 Rust Triage CLI 与跨平台安全分发：",
          desc: "以原生编译的 Rust 二进制（bin/bug-lens-cli）全面替代旧 JS 脚本，具备流式防 Zip Bomb 解压、原子目录切换、低内存无损分页与扩展顶层 requestBody/error 完整提取，配套 5 平台 GitHub Releases 二进制与 SHA-256 校验安装脚本。",
        },
        {
          title: "工单交互策展与渐进式快捷导出引导：",
          desc: "重构图文预览弹窗，支持模块删除、截图移除、内联编辑、撤回重做、原子合并步骤排除及 URL 协议白名单加固；新增阶段式快捷导出引导与老用户平滑迁移，修复枚举配置回切缺陷并优化交互语义分组。",
        },
      ],
      en: [
        {
          title: "Native Rust Triage CLI & Cross-Platform Distribution: ",
          desc: "Replaces the legacy JS script with a native Rust binary (bin/bug-lens-cli) featuring streaming zip-bomb protection, atomic extraction swaps, lossless pagination, full requestBody/error extraction, and 5-target GitHub Releases binaries with SHA-256 verified installers.",
        },
        {
          title: "Interactive Ticket Curation & Progressive Quick Export: ",
          desc: "Rebuilds the ticket preview modal with module deletion, screenshot removal, inline editing, undo/redo, atomic merged-step exclusion, and http/https URL allowlisting; introduces staged quick-export onboarding with seamless legacy migration, fixes enum reset locks, and refines interaction grouping.",
        },
      ],
    },
  },
  {
    version: "0.7.43",
    date: "2026-11-21",
    highlights: {
      zh: [
        {
          title: "移动端仿真交互与桌面端零回归重构：",
          desc: "全新贴边磁吸胶囊与桌面级紧凑侧边菜单（占屏面积直降 44.7%），彻底消除移动端底部 TabBar 遮挡；严格模式隔离机制保障 PC 桌面端 100% 保持原样并完全移除多余折叠按钮。",
        },
        {
          title: "问题现场与截图标注全链路修复：",
          desc: "IssueEditor 三段式零遮挡布局与 Service Worker 视口物理缩放比精准裁剪（红框 0% 偏移）；SelectionOverlay 选区联动滚屏与智能贴底换位；ScreenshotOverlay 放大镜释手隐藏与防溢底增强。",
        },
      ],
      en: [
        {
          title: "Mobile Emulation UX Redesign & Zero PC Regression: ",
          desc: "Redesigns mobile recording controls with edge-docked pills and desktop-grade compact side menus (reducing screen coverage by 44.7%) to eliminate bottom TabBar overlap; strict mode isolation ensures PC desktop experience remains 100% pristine with redundant collapse toggles removed.",
        },
        {
          title: "Issue Scene & Screenshot Overlay Hardening: ",
          desc: "Zero-overlap three-tier IssueEditor layout with physical Tab scale viewport screenshot cropping (eliminating coordinate drift); SelectionOverlay scrolling synchronization and bottom smart flipping; ScreenshotOverlay magnifier release-hide and bottom overflow prevention.",
        },
      ],
    },
  },
  {
    version: "0.7.42",
    date: "2026-11-20",
    highlights: {
      zh: [
        {
          title: "移动端模拟全链路适配与工作区自由分栏：",
          desc: "全面适配桌面 Chrome DevTools 移动端模拟：录制悬浮条、独立截图工具栏、选区提示条与问题编辑器支持窄屏折行、Pointer Events 触控交互、真实缩放比例裁剪及宿主 macOS 快捷键识别；预览页与离线报告新增左右工作区可拖拽分隔栏并支持比例持久化。",
        },
        {
          title: "离线报告严格 CSP 零报错与导出时间戳命名：",
          desc: "将离线报告 i18n 字典外链至 assets/i18n-data.js，并将 truncated-text 组件切换为 Constructable Stylesheets，在严格 CSP 下消除内联脚本与样式拦截（确保 file:// 双击离线报告正常渲染中文）；导出录制与截图 ZIP 自动注入本地时间戳并对齐 Session ID 居中格式。",
        },
      ],
      en: [
        {
          title: "Mobile Emulation Adaptation & Resizable Workspace: ",
          desc: "Adapts the recording widget, screenshot overlay, selection bar, and issue editor for Chrome DevTools mobile emulation with responsive wrapping, unified Pointer Events touch controls, real bitmap-scale cropping, and host platform shortcut detection; adds a draggable horizontal split resizer with persisted ratio to both Preview and offline reports.",
        },
        {
          title: "Strict-CSP Offline Reports & Timestamped Exports: ",
          desc: "Externalizes offline report localization into assets/i18n-data.js and migrates truncated-text to Constructable Stylesheets to satisfy strict CSP without inline script/style violations on file:// opens; embeds readable local timestamps into exported session and screenshot ZIP filenames.",
        },
      ],
    },
  },
  {
    version: "0.7.41",
    date: "2026-11-12",
    highlights: {
      zh: [
        {
          title: "统一解压工作区与两层排查架构：",
          desc: "open_pack 全量幂等解压至独立工作区并落盘录屏与完整截图，自动生成标准 data/*.json 与 INDEX.md 索引，融合 CLI 宏观过滤与 jq/ffmpeg 微观深潜；内置定长 LRU 自动淘汰机制。",
        },
        {
          title: "结构化提示词路由与模块解耦重构：",
          desc: "新增精简（Compact）剪贴板提示词与自适应安装路由；独立工单与 Playwright 预览弹窗体验升级，收敛空间几何探测与焦点防护底层模块。",
        },
      ],
      en: [
        {
          title: "Unified Extract-First Workspace & Two-Tier Triage: ",
          desc: "open_pack idempotently extracts archives to an isolated workspace with recording media and full step screenshots, auto-generates data/*.json and INDEX.md, pairs macro CLI filtering with jq/ffmpeg deep dives, and introduces LRU pack eviction.",
        },
        {
          title: "Compact Prompt Routing & Architecture Decoupling: ",
          desc: "Introduces compact clipboard prompts with adaptive install fallback; refactors ticket and Playwright modals while unifying spatial geometry probes and focus/scroll shields.",
        },
      ],
    },
  },
  {
    version: "0.7.40",
    date: "2026-11-06",
    highlights: {
      zh: [
        {
          title: "问题场景编辑器与工单系统升级：",
          desc: "深度优化缺陷标记与速记卡交互体验，支持富文本批注、DOM 锚点高亮与多场景切换；结构化工单模态框适配全新设计系统 Tokens。",
        },
        {
          title: "隐私脱敏策略与端侧构建优化：",
          desc: "解耦 Content 注入脚本与冗余资源暴露，优化产物包体积；强化 LocalStorage/Cookie 脱敏与安全模式感知，完善交互聚合与回放性能。",
        },
      ],
      en: [
        {
          title: "Enhanced Issue Scene Editor & Ticket Modal: ",
          desc: "Streamlined defect marking and quick-card interactions with rich-text annotations, DOM anchor highlighting, and multi-scene switching; ticket modal upgraded to modern design tokens.",
        },
        {
          title: "Refined Privacy Sanitization & Bundle Optimization: ",
          desc: "Decouples injected content scripts, trims redundant resources, strengthens LocalStorage/Cookie masking with safe mode perception, and polishes interaction grouping.",
        },
      ],
    },
  },
  {
    version: "0.7.39",
    date: "2026-11-03",
    highlights: {
      zh: [
        {
          title: "零依赖 AI 诊断 Skill 与内置 CLI：",
          desc: "收敛 12 项内存直读与级联溯源能力至 bug-lens-triage Skill 内置的零依赖 CLI（scripts/bug-lens-cli.mjs），支持一行 npx skills add 全局安装，彻底消除独立 MCP 配置门槛。",
        },
        {
          title: "会话级包路径记忆与截图直出：",
          desc: "open_pack 命令一步到位自动导出关键场景截图并建立会话状态缓存，后续下钻命令无需重复传包路径，极大减少终端交互与弹窗打断。",
        },
      ],
      en: [
        {
          title: "Zero-Dependency Triage Skill & Bundled CLI: ",
          desc: "Consolidates all 12 in-memory inspection and CSS cascade tracing capabilities into the bug-lens-triage Agent Skill with a bundled zero-dependency CLI (scripts/bug-lens-cli.mjs), installable via a single npx skills add command.",
        },
        {
          title: "Active Pack Cache & Instant Screenshot Export: ",
          desc: "open_pack automatically extracts key scene screenshots and caches active pack state across invocations, eliminating repetitive --pack flags and terminal interruption prompts.",
        },
      ],
    },
  },
  {
    version: "0.7.38",
    date: "2026-11-03",
    highlights: {
      zh: [
        {
          title: "内存直读与专属诊断 Skill：",
          desc: "发布免解压直读架构与 bug-lens-triage Agent 技能，支持 AI 免解压直读 ZIP 证据包，自动分流视觉级联溯源（cascade.json）与运行时序下钻，实现从证据到源码修复的标准化闭环。",
        },
        {
          title: "跨标签页无缝录制与并行解析：",
          desc: "支持衍生标签页自动追踪与分布式录制挂件状态同步，升级 Worker 并行 SourceMap 解析、全量黑匣子性能遥测与结构化缺陷工单导出。",
        },
      ],
      en: [
        {
          title: "In-Memory Inspection & Triage Skill: ",
          desc: "Enables zero-extraction in-memory ZIP inspection and the bug-lens-triage Agent Skill, automating CSS cascade pinpointing (cascade.json) and chronological timeline drill-down for defect triage.",
        },
        {
          title: "Seamless Multi-Tab Recording & Parallel SourceMap: ",
          desc: "Supports derived tab auto-tracking and distributed widget state sync, powered by parallel Worker SourceMap resolution, blackbox telemetry archives, and structured bug ticket export.",
        },
      ],
    },
  },
  {
    version: "0.7.37",
    date: "2026-10-23",
    highlights: {
      zh: [
        {
          title: "Windows 与跨平台单例工作区：",
          desc: "原生支持 Windows PowerShell 与 POSIX 终端环境自适应，提供强制覆写解压指令，保障 O(1) 恒定最小存储占用。",
        },
        {
          title: "绝对路径自动内联与安全转义：",
          desc: "下载完成后自动将本地真实路径转义注入解压命令，AI 编程助手即拷即跑，彻底告别手动替换与工作区污染。",
        },
      ],
      en: [
        {
          title: "Windows & Cross-Platform O(1) Workspace: ",
          desc: "Natively supports Windows PowerShell and POSIX shells with idempotent overwrite unzip commands for zero workspace pollution and minimal storage.",
        },
        {
          title: "Safe Inlined Path Injection: ",
          desc: "Automatically escapes and inlines local downloaded ZIP paths into diagnostic CLI commands for friction-free copy-paste execution.",
        },
      ],
    },
  },
  {
    version: "0.7.36",
    date: "2026-10-22",
    highlights: {
      zh: [
        {
          title: "全新设置页毛玻璃分段控制：",
          desc: "采用 iOS 26 风格 Liquid Glass 交互组件与防抖动排版，响应式体验更丝滑。",
        },
        {
          title: "截图文字标注体验重构：",
          desc: "引入流式自动折行（Flow Layout）、Halo 发光描边与高辨识度配色（#FA5352），大幅提升批注可读性。",
        },
      ],
      en: [
        {
          title: "Liquid Glass Segmented Controls: ",
          desc: "iOS 26 style liquid glass controls with zero-shift responsive layout for seamless workflow switching.",
        },
        {
          title: "Redesigned Screenshot Annotations: ",
          desc: "Fluid auto-wrap flow layout, glowing halo strokes, and high-contrast #FA5352 vibrant red annotations.",
        },
      ],
    },
  },
  {
    version: "0.7.35",
    date: "2026-09-28",
    highlights: {
      zh: [
        {
          title: "Chrome 原生风格设置页：",
          desc: "支持独立选项页、快捷键自定义、自动化采集开关与存储策略管控。",
        },
        {
          title: "跨标签页录制体验：",
          desc: "增强跨 Tab 会话感知、录制暂停与恢复状态同步及预览 Toast 便捷动作。",
        },
      ],
      en: [
        {
          title: "Chrome-Style Options Hub: ",
          desc: "Standalone settings dashboard with shortcut customization, automation toggles, and storage controls.",
        },
        {
          title: "Multi-Tab Recording Polish: ",
          desc: "Enhanced cross-tab session tracking, synchronized pause states, and instant preview toast actions.",
        },
      ],
    },
  },
  {
    version: "0.7.34",
    date: "2026-09-05",
    highlights: {
      zh: [
        {
          title: "前端框架源码探针：",
          desc: "支持 Vue 2、Vue 3 及 React 源码路径与行号高精度解析，深度解包响应式状态。",
        },
      ],
      en: [
        {
          title: "Framework Source Code Probes: ",
          desc: "Pinpoints Vue 2, Vue 3, and React source paths and line numbers with automated state unboxing.",
        },
      ],
    },
  },
  {
    version: "0.7.33",
    date: "2026-09-04",
    highlights: {
      zh: [
        {
          title: "极限高频压力与导出性能：",
          desc: "优化后台 IndexedDB 批量事务与静默导出流水线，通过 21 套端到端全量压力测试硬化。",
        },
      ],
      en: [
        {
          title: "High-Frequency Burst Hardening: ",
          desc: "Mitigates transaction locks via batching and hardens performance across 21 full-suite E2E stress runs.",
        },
      ],
    },
  },
];

export const LATEST_RELEASE: ReleaseEntry = RELEASES[0];
export const OLDEST_RELEASE: ReleaseEntry = RELEASES[RELEASES.length - 1];
export const PREVIOUS_RELEASE: ReleaseEntry | undefined = RELEASES[1];
