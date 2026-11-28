import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-ignore scripts/build.mjs has no .d.ts declaration file
import * as buildScript from "../../scripts/build.mjs";
import {
  buildRealScreenshotZipBytes,
  buildRealSessionZipBytes,
} from "../helpers/triage-cli-fixture.ts";

const { buildTriageSkillCli, getTriageCliBinaryPath } = buildScript;
const BINARY_PATH: string = getTriageCliBinaryPath();

async function ensureNativeBinary(): Promise<string> {
  if (!existsSync(BINARY_PATH)) {
    await buildTriageSkillCli();
  }
  return BINARY_PATH;
}

function runCliJson<T = unknown>(
  binaryPath: string,
  args: string[],
  workspaceDir: string
): T {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BUG_LENS_CLI_WORKSPACE: workspaceDir,
  };
  delete env.BUG_LENS_WORKSPACE_DIR;

  const res = spawnSync(binaryPath, args, {
    encoding: "utf8",
    env,
  });
  assert.equal(
    res.status,
    0,
    `CLI command "${args.join(" ")}" failed (status=${res.status}): ${res.stderr || res.stdout}`
  );
  return JSON.parse(res.stdout) as T;
}

test("Contract: buildEvidencePackage export schema matches triage-cli reader expectations", async () => {
  const binaryPath = await ensureNativeBinary();
  const tempRoot = mkdtempSync(join(tmpdir(), "bug-lens-contract-"));
  const workspaceDir = join(tempRoot, "ws");
  try {
    const explicitPath = join(tempRoot, "explicit.zip");
    writeFileSync(
      explicitPath,
      buildRealSessionZipBytes({ expectedConfidence: "explicit" })
    );

    const overviewJson = runCliJson<{
      kind: string;
      integrity: { valid: boolean };
      issueScenes: Array<{ expectedConfidence: string; actual: string }>;
    }>(
      binaryPath,
      ["open_pack", explicitPath, "--format", "json"],
      workspaceDir
    );
    assert.equal(overviewJson.kind, "session");
    assert.equal(overviewJson.integrity.valid, true);
    assert.equal(overviewJson.issueScenes.length, 1);
    assert.equal(overviewJson.issueScenes[0].expectedConfidence, "explicit");
    assert.match(overviewJson.issueScenes[0].actual, /3 个选择窗口全部消失/);

    const sceneJson = runCliJson<{
      narrative: { confidence: string };
      targets: Array<{ element: { id: string } }>;
    }>(
      binaryPath,
      [
        "get_scene",
        "--pack",
        explicitPath,
        "--format",
        "json",
        "--includeImage",
        "false",
      ],
      workspaceDir
    );
    assert.equal(sceneJson.narrative.confidence, "explicit");
    assert.equal(sceneJson.targets[0].element.id, "ssd_a_container");

    const reqJson = runCliJson<{ extractedJson: unknown }>(
      binaryPath,
      [
        "get_request",
        "--pack",
        explicitPath,
        "--id",
        "20535.366",
        "--jsonPath",
        "data.definition.form.name",
        "--format",
        "json",
      ],
      workspaceDir
    );
    assert.equal(
      reqJson.extractedJson,
      "bd_module_professional_assignment_portal"
    );

    const fwJson = runCliJson<{
      totalStates: number;
      overview: Array<{ components: string[] }>;
    }>(
      binaryPath,
      ["get_framework_state", "--pack", explicitPath, "--format", "json"],
      workspaceDir
    );
    assert.equal(fwJson.totalStates, 1);
    assert.deepEqual(fwJson.overview[0].components, [
      "BpmSelectFromFieldEditor",
      "BpmProcessForm",
    ]);

    const missingPath = join(tempRoot, "missing-exp.zip");
    writeFileSync(
      missingPath,
      buildRealSessionZipBytes({ expectedConfidence: "missing" })
    );
    const missingSceneJson = runCliJson<{
      narrative: { confidence: string; confidenceNotice?: string };
    }>(
      binaryPath,
      [
        "get_scene",
        "--pack",
        missingPath,
        "--format",
        "json",
        "--includeImage",
        "false",
      ],
      workspaceDir
    );
    assert.equal(missingSceneJson.narrative.confidence, "missing");
    assert.match(
      missingSceneJson.narrative.confidenceNotice ?? "",
      /UNCAPTURED_EXPECTATION/
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Contract: buildScreenshotZipPackage export schema matches triage-cli screenshot reader expectations", async () => {
  const binaryPath = await ensureNativeBinary();
  const tempRoot = mkdtempSync(join(tmpdir(), "bug-lens-ss-contract-"));
  const workspaceDir = join(tempRoot, "ws");
  try {
    const ssPath = join(tempRoot, "screenshot.zip");
    writeFileSync(ssPath, await buildRealScreenshotZipBytes());

    const overviewJson = runCliJson<{
      kind: string;
      screenshotPath: string;
      smallestCommonAncestorSelector: string;
      anchors: Array<{ componentName: string }>;
      hasCascade: boolean;
    }>(binaryPath, ["open_pack", ssPath, "--format", "json"], workspaceDir);
    assert.equal(overviewJson.kind, "screenshot");
    assert.equal(overviewJson.screenshotPath, "screenshot.jpg");
    assert.equal(
      overviewJson.smallestCommonAncestorSelector,
      "div#app > main.portal-view"
    );
    assert.equal(
      overviewJson.anchors[0].componentName,
      "AssignmentSubmitButton"
    );
    assert.equal(overviewJson.hasCascade, true);

    const cascadeRule = runCliJson<string>(
      binaryPath,
      [
        "read_pack_file",
        "--pack",
        ssPath,
        "cascade.json",
        "--jsonPath",
        "rules[0].cssText",
      ],
      workspaceDir
    );
    assert.equal(cascadeRule, "pointer-events: none;");

    const ssSceneJson = runCliJson<{
      kind: string;
      textComments: string[];
      screenshotPath: string;
      savedImagePath?: string;
    }>(
      binaryPath,
      [
        "get_scene",
        "--pack",
        ssPath,
        "--format",
        "json",
        "--includeImage",
        "true",
      ],
      workspaceDir
    );
    assert.equal(ssSceneJson.kind, "screenshot");
    assert.deepEqual(ssSceneJson.textComments, ["按钮点击后无反应"]);
    assert.equal(ssSceneJson.screenshotPath, "screenshot.jpg");
    assert.ok(
      ssSceneJson.savedImagePath && existsSync(ssSceneJson.savedImagePath),
      "Expected savedImagePath to be exported on disk when --includeImage true"
    );
    assert.ok(statSync(ssSceneJson.savedImagePath!).size > 0);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
