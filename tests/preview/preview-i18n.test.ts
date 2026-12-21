import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const VIEW_SOURCE = resolve(
  process.cwd(),
  "src/preview/evidence-report-view.ts"
);

function loadDict(locale: "zh_CN" | "en") {
  return JSON.parse(
    readFileSync(
      resolve(process.cwd(), `src/_locales/${locale}/messages.json`),
      "utf8"
    )
  ) as Record<
    string,
    { message: string; placeholders?: Record<string, unknown> }
  >;
}

// 预览页框架层新增的本地化 key（复用 issueScenes 的除外）
const NEW_KEYS = [
  "recordingPreviewFallback",
  "previewDuration",
  "unknownDuration",
  "metricSteps",
  "metricDeleted",
  "metricScreenshots",
  "restoreLabelSteps",
  "restoreLabelLogs",
  "restoreLabelRequests",
  "clipExportNoVideo",
  "reportDataMissing",
  "qualityComplete",
  "qualityPartial",
  "qualityFailed",
  "videoDecodeFailed",
  "noVideoPlayback",
  "aiPromptCopied",
  "zipPathCopied",
  "exportSuccessCopied",
];

// 硬编码中文用户可见文案（改动前存在于 evidence-report-view.ts 的字符串字面量）
const HARDCODED_CHINESE = [
  "录制预览",
  "时长未知",
  "有效步骤",
  "已删除",
  "步骤截图",
  "问题现场",
  "步骤",
  "日志",
  "请求",
  "当前会话无可用录像，无法导出视频片段",
];

test("预览页框架层用户可见文案必须走 i18n（禁止硬编码中文）", () => {
  const source = readFileSync(VIEW_SOURCE, "utf8");
  for (const literal of HARDCODED_CHINESE) {
    assert.ok(
      !source.includes(`"${literal}"`) && !source.includes(`'${literal}'`),
      `evidence-report-view.ts 不得硬编码 '${literal}'，应通过 t() 提供`
    );
  }
  // 保留词也应走 t()：不出现中文引号包裹的字面量
  assert.ok(
    !/"[\u4e00-\u9fff]/.test(source),
    "evidence-report-view.ts 不应存在含中文的双引号字符串字面量"
  );
});

test("预览页框架层新 key 必须双语言齐全且 en 文案不得混入中文", () => {
  const zhDict = loadDict("zh_CN");
  const enDict = loadDict("en");
  for (const key of NEW_KEYS) {
    assert.ok(key in zhDict, `i18n key '${key}' 缺失于 zh_CN/messages.json`);
    assert.ok(key in enDict, `i18n key '${key}' 缺失于 en/messages.json`);
    assert.ok(zhDict[key].message.trim().length > 0, `zh 文案 '${key}' 为空`);
    assert.ok(enDict[key].message.trim().length > 0, `en 文案 '${key}' 为空`);
    assert.ok(
      !/[\u4e00-\u9fff]/.test(enDict[key].message),
      `en 文案 '${key}' 不得混入中文`
    );
  }
});

test("previewDuration 占位符必须双语言齐全且可被 t() 替换", () => {
  for (const locale of ["zh_CN", "en"] as const) {
    const dict = loadDict(locale);
    assert.ok(
      dict.previewDuration.placeholders?.seconds,
      `${locale} previewDuration 缺少 seconds 占位符声明`
    );
    assert.ok(
      dict.previewDuration.message.includes("$SECONDS$"),
      `${locale} previewDuration 文案缺少 $SECONDS$ 占位符`
    );
  }
  // 替换结果校验（非扩展环境回退字典路径）
  const zhResult = loadDict("zh_CN").previewDuration.message.replace(
    /\$SECONDS\$/,
    "32"
  );
  assert.equal(zhResult, "32 秒");
  const enResult = loadDict("en").previewDuration.message.replace(
    /\$SECONDS\$/,
    "32"
  );
  assert.equal(enResult, "32 sec");
});

test("framework-view 组件树节点属性与状态数量展示使用 i18n 字典", () => {
  const zhDict = loadDict("zh_CN");
  const enDict = loadDict("en");

  assert.ok("fwPropsCount" in zhDict && "fwPropsCount" in enDict);
  assert.ok("fwStateCount" in zhDict && "fwStateCount" in enDict);

  const zhProps = zhDict.fwPropsCount.message.replace(/\$COUNT\$/, "3");
  const enProps = enDict.fwPropsCount.message.replace(/\$COUNT\$/, "3");
  assert.equal(zhProps, "3 属性");
  assert.equal(enProps, "3 props");

  const zhState = zhDict.fwStateCount.message.replace(/\$COUNT\$/, "2");
  const enState = enDict.fwStateCount.message.replace(/\$COUNT\$/, "2");
  assert.equal(zhState, "2 状态");
  assert.equal(enState, "2 state");
});

test("framework-view 组件详情 Props/State 标签必须走 i18n 字典", () => {
  const zhDict = loadDict("zh_CN");
  const enDict = loadDict("en");

  assert.ok("fwProps" in zhDict && "fwProps" in enDict);
  assert.ok("fwState" in zhDict && "fwState" in enDict);
  assert.ok(zhDict.fwProps.message.trim().length > 0);
  assert.ok(enDict.fwProps.message.trim().length > 0);
  assert.ok(zhDict.fwState.message.trim().length > 0);
  assert.ok(enDict.fwState.message.trim().length > 0);
  assert.ok(
    !/[\u4e00-\u9fff]/.test(enDict.fwProps.message),
    "en 文案 fwProps 不得混入中文"
  );
  assert.ok(
    !/[\u4e00-\u9fff]/.test(enDict.fwState.message),
    "en 文案 fwState 不得混入中文"
  );

  const source = readFileSync(
    resolve(process.cwd(), "src/preview/framework-view.ts"),
    "utf8"
  );
  assert.ok(
    !source.includes(">Props:</span>"),
    "framework-view.ts 不得硬编码 >Props:</span>"
  );
  assert.ok(
    !source.includes(">State:</span>"),
    "framework-view.ts 不得硬编码 >State:</span>"
  );
  assert.ok(
    source.includes('t("fwProps")'),
    'framework-view.ts 应使用 t("fwProps")'
  );
  assert.ok(
    source.includes('t("fwState")'),
    'framework-view.ts 应使用 t("fwState")'
  );
});

test("playwrightModal 文本与关闭按钮应具备完整双语国际化键值", () => {
  for (const locale of ["zh_CN", "en"] as const) {
    const dict = loadDict(locale);
    assert.ok(
      dict.playwrightModalTitle?.message,
      `${locale} 缺少 playwrightModalTitle`
    );
    assert.ok(
      dict.playwrightModalSubtitle?.message,
      `${locale} 缺少 playwrightModalSubtitle`
    );
    assert.ok(dict.copyScript?.message, `${locale} 缺少 copyScript`);
    assert.ok(dict.close?.message, `${locale} 缺少 close`);
  }
});

test("shortcutsPanel 快捷键速查面板各按键说明与 aria-label 应具备完整双语国际化键值", () => {
  const requiredKeys = [
    "shortcutsTitle",
    "shortcutsCloseAria",
    "shortcutSecVideo",
    "shortcutPlayPause",
    "shortcutBack5s",
    "shortcutFwd5s",
    "shortcutBack1s",
    "shortcutFwd1s",
    "shortcutFullscreen",
    "shortcutDblclickVideo",
    "shortcutSecImageViewer",
    "shortcutPrevNext",
    "shortcutZoomInOut",
    "shortcutRotate",
    "shortcutLocateStep",
    "shortcutResetZoom",
    "shortcutSecWorkspace",
    "shortcutSwitchTab",
    "shortcutTabFocusNote",
    "shortcutShowPanel",
  ];
  for (const locale of ["zh_CN", "en"] as const) {
    const dict = loadDict(locale);
    for (const key of requiredKeys) {
      assert.ok(dict[key]?.message, `${locale} 缺少快捷键国际化键: ${key}`);
    }
  }
});

test("预览页 document lang 必须随当前 locale 同步", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/entrypoints/preview/index.ts"),
    "utf8"
  );
  assert.ok(
    source.includes("document.documentElement.lang = getLocale()"),
    "preview/index.ts 应在初始化与语言切换后同步 document.documentElement.lang"
  );
});

test("预览页语言热切换必须刷新隐私角标且设置页自定义指令占位符已国际化", () => {
  const previewSource = readFileSync(
    resolve(process.cwd(), "src/entrypoints/preview/index.ts"),
    "utf8"
  );
  const langChangeBlockMatch = previewSource.match(
    /changes\["user_language_preference"\][\s\S]*?reportView\.render\(\);/
  );
  assert.ok(langChangeBlockMatch, "preview/index.ts 应包含语言热切换监听块");
  assert.ok(
    langChangeBlockMatch[0].includes(
      "applyPrivacyBadge(document, runtime.currentSession)"
    ),
    "语言热切换时必须重新渲染 privacy-badge 文本与 tooltip"
  );

  const optionsSource = readFileSync(
    resolve(process.cwd(), "src/options/OptionsApp.tsx"),
    "utf8"
  );
  assert.ok(
    optionsSource.includes('t("settingCustomInstructionsPlaceholder")'),
    "OptionsApp.tsx 自定义指令 placeholder 应走 i18n"
  );
  assert.ok(
    !optionsSource.includes('placeholder="例如：优先分析 React'),
    "OptionsApp.tsx 不得硬编码中文 placeholder"
  );

  const zhDict = loadDict("zh_CN");
  const enDict = loadDict("en");
  assert.ok(zhDict.settingCustomInstructionsPlaceholder?.message);
  assert.ok(enDict.settingCustomInstructionsPlaceholder?.message);
  assert.ok(
    !/[\u4e00-\u9fff]/.test(
      enDict.settingCustomInstructionsPlaceholder.message
    ),
    "en settingCustomInstructionsPlaceholder 不得包含中文"
  );
});
