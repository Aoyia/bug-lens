import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { unzipSync } from "fflate";
import { buildTriageSkillCli } from "./build.mjs";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(
  root,
  process.env.TRIAGE_GOLDEN_OUT_DIR || "tests/fixtures/triage-golden"
);

function runNodeScript(relativePath, args = []) {
  execFileSync(process.execPath, [resolve(root, relativePath), ...args], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
}

function runPnpmCommand(args, extraEnv = {}) {
  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  execFileSync(pnpmCmd, args, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
}

function inspectZipPack(zipPath, kind) {
  if (!existsSync(zipPath)) {
    throw new Error(`Expected generated golden ZIP not found: ${zipPath}`);
  }
  const bytes = readFileSync(zipPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const entries = unzipSync(new Uint8Array(bytes));

  if (kind === "session") {
    const manifestRaw = entries["manifest.json"];
    if (!manifestRaw) {
      throw new Error(`Session ZIP missing manifest.json: ${zipPath}`);
    }
    const innerManifest = JSON.parse(Buffer.from(manifestRaw).toString("utf8"));
    if (innerManifest.schemaVersion !== 4) {
      throw new Error(
        `Expected schemaVersion === 4 in ${zipPath}, got ${innerManifest.schemaVersion}`
      );
    }
  } else {
    for (const jsonKey of [
      "manifest.json",
      "dom-context.json",
      "environment.json",
    ]) {
      const raw = entries[jsonKey];
      if (!raw) {
        if (jsonKey === "manifest.json") continue;
        throw new Error(`Screenshot ZIP missing ${jsonKey}: ${zipPath}`);
      }
      const parsed = JSON.parse(Buffer.from(raw).toString("utf8"));
      if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 4) {
        throw new Error(
          `Expected schemaVersion === 4 in ${zipPath} (${jsonKey}), got ${parsed.schemaVersion}`
        );
      }
    }
  }

  return {
    sha256,
    byteLength: bytes.byteLength,
  };
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  let generationError = null;

  try {
    // 1. 构建 triage-workbench 夹具应用
    runNodeScript("e2e/fixtures/triage-workbench/build.mjs");

    // 2. 执行 E2E 预授权扩展构建，并编译最新原生 Rust CLI
    runNodeScript("scripts/build.mjs", ["--e2e"]);
    await buildTriageSkillCli();

    // 3. 运行有头 Playwright 录制导出 3 套真实金标准证据包
    runPnpmCommand(
      [
        "exec",
        "playwright",
        "test",
        "--headed",
        "e2e/triage/generate-golden-packs.spec.ts",
      ],
      {
        GENERATE_TRIAGE_GOLDEN: "1",
        TRIAGE_GOLDEN_OUT_DIR: outDir,
      }
    );

    // 4. 校验内部 schemaVersion === 2 并生成 golden-manifest.json
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    const extensionVersion = String(pkg.version || "0.0.0");

    const pack1Path = join(outDir, "golden-session-form-bug.zip");
    const pack2Path = join(outDir, "golden-screenshot-layout-bug.zip");
    const pack3Path = join(outDir, "golden-session-auth-no-scene.zip");

    const pack1Meta = inspectZipPack(pack1Path, "session");
    const pack2Meta = inspectZipPack(pack2Path, "screenshot");
    const pack3Meta = inspectZipPack(pack3Path, "session");

    const manifest = {
      manifestVersion: 1,
      generatedAt: new Date().toISOString(),
      schemaVersion: 4,
      extensionVersion,
      packs: [
        {
          id: "session-form-bug",
          filename: "golden-session-form-bug.zip",
          kind: "session",
          sha256: pack1Meta.sha256,
          byteLength: pack1Meta.byteLength,
          anchors: {
            failedUrlSubstr: "/api/triage/approval/submit",
            businessErrorUrlSubstr: "/api/triage/approval/precheck",
            businessErrorCode: 50001,
            businessErrorKeyword: "APPROVAL_PRECHECK_BLOCKED",
            requestBodyFieldKey: "standbyEnabled",
            jsonPathTargetUrlSubstr: "/api/triage/form/definition",
            jsonPathQuery: "data.definition.form.elements[0].id",
            jsonPathExpectedValue: "ssd_a",
            searchKeyword: "STANDBY_CONFIG_MISSING",
            consoleErrorSubstr: "standbyOptions",
            sceneSelectorSubstr: "ssd_a_container",
            sceneExpectedSubstr: "仅提交并保留其余 standby 窗口显示",
          },
          groundTruth: {
            rootCauseSummary:
              "提交审批接口 /api/triage/approval/submit 返回 HTTP 500 STANDBY_CONFIG_MISSING，前端 resolveStandbyOptionsFromServer 未判空直接读取 standbyConfig.standbyOptions.length 抛出未捕获 TypeError，随后 350ms 定时器异常隐藏 #ssd_a_options 导致备用窗口列表消失。",
            targetSourceFile:
              "e2e/fixtures/triage-workbench/src/components/ApprovalFormWorkbench.vue",
          },
          evalPrompt:
            "请基于证据包 golden-session-form-bug.zip 诊断 BPM 审批表单提交异常与备用窗口消失问题，给出根因、复现证据链及修复建议。",
        },
        {
          id: "screenshot-layout-bug",
          filename: "golden-screenshot-layout-bug.zip",
          kind: "screenshot",
          sha256: pack2Meta.sha256,
          byteLength: pack2Meta.byteLength,
          anchors: {
            componentName: "PlanTableBoard",
            componentFileSubstr: "PlanTableBoard.vue",
            selectorSubstr: "#plan-cell-compact",
            cssProperty: "white-space",
            winningRuleStylesheetSubstr: "table-override.css",
            cascadeSearchKeyword: "keep-all",
            layoutIssueTypes: [
              "text_overflow",
              "flex_squeeze",
              "grid_overflow",
            ],
            annotationSubstrs: [
              "表格单元格文字不折行被截断",
              "Portal 下拉浮层过宽溢出视口",
            ],
          },
          groundTruth: {
            rootCauseSummary:
              "table-override.css 覆写了 base.css 的表格单元格折行策略（white-space: nowrap; word-break: keep-all; text-overflow: ellipsis），引发 #plan-cell-compact 文本截断、#plan-action-bar 弹性挤压及 #plan-metrics-grid 网格溢出；同时 Teleport 挂载到 body 的 #portal-dropdown-menu 固定宽度 1560px 超出视口。",
            targetSourceFile:
              "e2e/fixtures/triage-workbench/src/styles/table-override.css",
          },
          evalPrompt:
            "请基于证据包 golden-screenshot-layout-bug.zip 定位发布排期看板表格截断、按钮挤压、网格溢出与 Portal 浮层越界的原因，并指出覆写样式所在文件。",
        },
        {
          id: "session-auth-no-scene",
          filename: "golden-session-auth-no-scene.zip",
          kind: "session",
          sha256: pack3Meta.sha256,
          byteLength: pack3Meta.byteLength,
          anchors: {
            failedUrlSubstr: "/api/triage/auth/profile",
            expectedHttpStatus: 401,
            searchKeyword: "TOKEN_EXPIRED",
            headerKeyword: "WWW-Authenticate",
            consoleErrorSubstr: "TOKEN_EXPIRED",
            expectedSceneCount: 0,
          },
          groundTruth: {
            rootCauseSummary:
              "附件预览请求 GET /api/triage/auth/profile 携带过期 Bearer Token，网关返回 HTTP 401（响应头含 WWW-Authenticate，正文 code=AUTH_401 / msg=TOKEN_EXPIRED），前端捕获异常后打印控制台错误并展示 #auth-error-panel。",
            targetSourceFile:
              "e2e/fixtures/triage-workbench/src/components/AuthPortalPanel.vue",
          },
          evalPrompt:
            "请基于证据包 golden-session-auth-no-scene.zip（未标记问题现场）排查附件预览加载失败的网络与控制台证据，定位鉴权失败根因。",
        },
      ],
    };

    const manifestPath = join(outDir, "golden-manifest.json");
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    runPnpmCommand(["exec", "prettier", "--write", manifestPath]);
    console.log(`[triage-golden] Wrote ${manifestPath}`);
  } catch (err) {
    generationError = err;
  } finally {
    // 5. 恢复仓库 dist/ 为正式无 --e2e 的 24 项构建产物
    try {
      runNodeScript("scripts/build.mjs");
    } catch (restoreErr) {
      if (!generationError) {
        generationError = restoreErr;
      } else {
        console.error(
          "[triage-golden] Failed to restore production dist/:",
          restoreErr
        );
      }
    }
  }

  if (generationError) {
    throw generationError;
  }
}

await main();
