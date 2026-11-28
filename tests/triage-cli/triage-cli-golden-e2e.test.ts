import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { unzipSync } from "fflate";
// @ts-ignore scripts/build.mjs has no .d.ts declaration file
import * as buildScript from "../../scripts/build.mjs";

const { buildTriageSkillCli, getTriageCliBinaryPath } = buildScript;
const BINARY_PATH: string = getTriageCliBinaryPath();

const GOLDEN_DIR = resolve(import.meta.dirname, "../fixtures/triage-golden");
const GOLDEN_MANIFEST_PATH = join(GOLDEN_DIR, "golden-manifest.json");
const EXPECTED_EXPORT_SCHEMA_VERSION = 4;
const REGEN_HINT =
  "Run `pnpm generate:triage-fixtures` to regenerate golden fixtures.";

interface SessionFormBugAnchors {
  failedUrlSubstr: string;
  businessErrorUrlSubstr: string;
  businessErrorCode: number;
  businessErrorKeyword: string;
  requestBodyFieldKey: string;
  jsonPathTargetUrlSubstr: string;
  jsonPathQuery: string;
  jsonPathExpectedValue: string;
  searchKeyword: string;
  consoleErrorSubstr: string;
  sceneSelectorSubstr: string;
  sceneExpectedSubstr: string;
}

interface ScreenshotLayoutBugAnchors {
  componentName: string;
  componentFileSubstr: string;
  selectorSubstr: string;
  cssProperty: string;
  winningRuleStylesheetSubstr: string;
  cascadeSearchKeyword: string;
  layoutIssueTypes: string[];
  annotationSubstrs: string[];
}

interface SessionAuthNoSceneAnchors {
  failedUrlSubstr: string;
  expectedHttpStatus: number;
  searchKeyword: string;
  headerKeyword: string;
  consoleErrorSubstr: string;
  expectedSceneCount: number;
}

interface GoldenPackEntry<TAnchors = Record<string, unknown>> {
  id: string;
  filename: string;
  kind: "session" | "screenshot";
  sha256: string;
  byteLength: number;
  anchors: TAnchors;
  groundTruth: {
    rootCauseSummary: string;
    targetSourceFile: string;
  };
  evalPrompt: string;
}

interface GoldenManifest {
  manifestVersion: number;
  generatedAt: string;
  schemaVersion: number;
  extensionVersion: string;
  packs: GoldenPackEntry[];
}

interface CliRunResult {
  status: number;
  stdout: string;
  stderr: string;
}

async function ensureNativeBinary(): Promise<string> {
  if (!existsSync(BINARY_PATH)) {
    await buildTriageSkillCli();
  }
  return BINARY_PATH;
}

function runCli(
  binaryPath: string,
  args: string[],
  workspaceDir: string
): CliRunResult {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BUG_LENS_CLI_WORKSPACE: workspaceDir,
  };
  delete env.BUG_LENS_WORKSPACE_DIR;

  const res = spawnSync(binaryPath, args, {
    encoding: "utf8",
    env,
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function runCliText(
  binaryPath: string,
  args: string[],
  workspaceDir: string
): string {
  const res = runCli(binaryPath, args, workspaceDir);
  assert.equal(
    res.status,
    0,
    `CLI command "${args.join(" ")}" failed (status=${res.status}): ${res.stderr || res.stdout}`
  );
  return res.stdout;
}

function runCliJson<T = unknown>(
  binaryPath: string,
  args: string[],
  workspaceDir: string
): T {
  const stdout = runCliText(binaryPath, args, workspaceDir);
  try {
    return JSON.parse(stdout) as T;
  } catch (err) {
    assert.fail(
      `CLI command "${args.join(" ")}" did not emit valid JSON: ${(err as Error).message}\nstdout:\n${stdout}`
    );
  }
}

function loadGoldenManifest(): GoldenManifest {
  assert.ok(
    existsSync(GOLDEN_MANIFEST_PATH),
    `Missing golden-manifest.json at ${GOLDEN_MANIFEST_PATH}. ${REGEN_HINT}`
  );
  const raw = readFileSync(GOLDEN_MANIFEST_PATH, "utf8");
  return JSON.parse(raw) as GoldenManifest;
}

function getPackEntry<TAnchors>(
  manifest: GoldenManifest,
  id: string
): GoldenPackEntry<TAnchors> {
  const entry = manifest.packs.find((p) => p.id === id);
  assert.ok(
    entry,
    `Missing pack "${id}" in golden-manifest.json. ${REGEN_HINT}`
  );
  return entry as GoldenPackEntry<TAnchors>;
}

function getPackZipPath(entry: GoldenPackEntry<unknown>): string {
  const zipPath = join(GOLDEN_DIR, entry.filename);
  assert.ok(
    existsSync(zipPath),
    `Missing golden ZIP "${entry.filename}" at ${zipPath}. ${REGEN_HINT}`
  );
  return zipPath;
}

function assertNonEmptyFile(filePath: string | undefined, label: string): void {
  assert.ok(filePath && filePath.length > 0, `Expected non-empty ${label}`);
  assert.ok(
    existsSync(filePath),
    `Expected ${label} to exist on disk at ${filePath}`
  );
  assert.ok(
    statSync(filePath).size > 0,
    `Expected ${label} at ${filePath} to be non-empty`
  );
}

test("Golden Gate: manifest schemaVersion, SHA-256, byteLength, groundTruth, and ZIP internal structure", () => {
  const manifest = loadGoldenManifest();

  assert.equal(
    manifest.manifestVersion,
    1,
    `Expected manifestVersion === 1. ${REGEN_HINT}`
  );
  assert.ok(
    typeof manifest.generatedAt === "string" &&
      manifest.generatedAt.trim().length > 0,
    `Expected non-empty generatedAt. ${REGEN_HINT}`
  );
  assert.equal(
    manifest.schemaVersion,
    EXPECTED_EXPORT_SCHEMA_VERSION,
    `Expected golden-manifest.json schemaVersion === ${EXPECTED_EXPORT_SCHEMA_VERSION}. ${REGEN_HINT}`
  );
  assert.ok(
    typeof manifest.extensionVersion === "string" &&
      manifest.extensionVersion.trim().length > 0,
    `Expected non-empty extensionVersion. ${REGEN_HINT}`
  );
  assert.ok(
    Array.isArray(manifest.packs) && manifest.packs.length === 3,
    `Expected exactly 3 packs in golden-manifest.json. ${REGEN_HINT}`
  );

  const expectedSpecs: Array<{
    id: string;
    filename: string;
    kind: "session" | "screenshot";
  }> = [
    {
      id: "session-form-bug",
      filename: "golden-session-form-bug.zip",
      kind: "session",
    },
    {
      id: "screenshot-layout-bug",
      filename: "golden-screenshot-layout-bug.zip",
      kind: "screenshot",
    },
    {
      id: "session-auth-no-scene",
      filename: "golden-session-auth-no-scene.zip",
      kind: "session",
    },
  ];

  for (const spec of expectedSpecs) {
    const pack = getPackEntry(manifest, spec.id);
    assert.equal(pack.filename, spec.filename);
    assert.equal(pack.kind, spec.kind);
    assert.ok(
      typeof pack.groundTruth?.rootCauseSummary === "string" &&
        pack.groundTruth.rootCauseSummary.trim().length > 0,
      `Pack "${spec.id}" must provide non-empty groundTruth.rootCauseSummary. ${REGEN_HINT}`
    );
    assert.ok(
      typeof pack.groundTruth?.targetSourceFile === "string" &&
        pack.groundTruth.targetSourceFile.trim().length > 0,
      `Pack "${spec.id}" must provide non-empty groundTruth.targetSourceFile. ${REGEN_HINT}`
    );
    assert.ok(
      typeof pack.evalPrompt === "string" && pack.evalPrompt.trim().length > 0,
      `Pack "${spec.id}" must provide non-empty evalPrompt. ${REGEN_HINT}`
    );
    assert.ok(
      pack.anchors && typeof pack.anchors === "object",
      `Pack "${spec.id}" must provide anchors object. ${REGEN_HINT}`
    );

    const zipPath = getPackZipPath(pack);
    const zipBytes = readFileSync(zipPath);
    assert.equal(
      zipBytes.byteLength,
      pack.byteLength,
      `Byte length mismatch for ${pack.filename} (expected ${pack.byteLength}, actual ${zipBytes.byteLength}). ${REGEN_HINT}`
    );
    const actualSha256 = createHash("sha256").update(zipBytes).digest("hex");
    assert.equal(
      actualSha256,
      pack.sha256,
      `SHA-256 mismatch for ${pack.filename} (expected ${pack.sha256}, actual ${actualSha256}). ${REGEN_HINT}`
    );

    const entries = unzipSync(zipBytes);
    if (pack.kind === "session") {
      const manifestRaw = entries["manifest.json"];
      assert.ok(
        manifestRaw,
        `Session pack "${pack.filename}" is missing manifest.json. ${REGEN_HINT}`
      );
      const innerManifest = JSON.parse(
        Buffer.from(manifestRaw).toString("utf8")
      ) as { schemaVersion?: number; files?: Record<string, unknown> };
      assert.equal(
        innerManifest.schemaVersion,
        EXPECTED_EXPORT_SCHEMA_VERSION,
        `Session pack "${pack.filename}" inner manifest.json schemaVersion must be ${EXPECTED_EXPORT_SCHEMA_VERSION}. ${REGEN_HINT}`
      );
      assert.ok(
        entries["data/session-data.js"],
        `Session pack "${pack.filename}" is missing data/session-data.js. ${REGEN_HINT}`
      );
    } else {
      if (entries["manifest.json"]) {
        const innerManifest = JSON.parse(
          Buffer.from(entries["manifest.json"]).toString("utf8")
        ) as { schemaVersion?: number };
        assert.equal(
          innerManifest.schemaVersion,
          EXPECTED_EXPORT_SCHEMA_VERSION,
          `Screenshot pack "${pack.filename}" inner manifest.json schemaVersion must be ${EXPECTED_EXPORT_SCHEMA_VERSION}. ${REGEN_HINT}`
        );
      }
      const domCtxRaw = entries["dom-context.json"];
      const envRaw = entries["environment.json"];
      const aiPromptRaw = entries["ai-prompt.md"];
      const hasShot = Boolean(
        entries["screenshot.jpg"] ?? entries["screenshot.png"]
      );
      assert.ok(
        domCtxRaw && envRaw && aiPromptRaw && hasShot,
        `Screenshot pack "${pack.filename}" is missing required payload files (dom-context.json, environment.json, ai-prompt.md, screenshot.*). ${REGEN_HINT}`
      );
      const domCtx = JSON.parse(Buffer.from(domCtxRaw).toString("utf8")) as {
        schemaVersion?: number;
        anchors?: unknown[];
      };
      const envJson = JSON.parse(Buffer.from(envRaw).toString("utf8")) as {
        schemaVersion?: number;
        url?: string;
      };
      if (domCtx.schemaVersion !== undefined) {
        assert.equal(
          domCtx.schemaVersion,
          EXPECTED_EXPORT_SCHEMA_VERSION,
          `Screenshot pack "${pack.filename}" dom-context.json schemaVersion mismatch. ${REGEN_HINT}`
        );
      }
      if (envJson.schemaVersion !== undefined) {
        assert.equal(
          envJson.schemaVersion,
          EXPECTED_EXPORT_SCHEMA_VERSION,
          `Screenshot pack "${pack.filename}" environment.json schemaVersion mismatch. ${REGEN_HINT}`
        );
      }
      assert.ok(
        Array.isArray(domCtx.anchors) && domCtx.anchors.length > 0,
        `Screenshot pack "${pack.filename}" dom-context.json must contain non-empty anchors. ${REGEN_HINT}`
      );
    }
  }
});

test("Golden Pack 1 (session-form-bug): covers all 12 Rust CLI commands dynamically without hardcoded IDs", async () => {
  const manifest = loadGoldenManifest();
  const pack = getPackEntry<SessionFormBugAnchors>(
    manifest,
    "session-form-bug"
  );
  const anchors = pack.anchors;
  const zipPath = getPackZipPath(pack);
  const binaryPath = await ensureNativeBinary();

  const tempRoot = mkdtempSync(join(tmpdir(), "bug-lens-golden-p1-"));
  const workspaceDir = join(tempRoot, "ws");
  const extractDest = join(tempRoot, "extracted");

  try {
    // 1. open_pack (text & json)
    const openText = runCliText(
      binaryPath,
      ["open_pack", zipPath],
      workspaceDir
    );
    assert.match(openText, /# Bug Lens Evidence Pack \(kind: session\)/);
    assert.match(openText, /savedImagePath/);

    const openJson = runCliJson<{
      kind: string;
      workspaceDir?: string;
      recordingPaths?: string[];
      integrity: { valid: boolean; schemaVersion?: number };
      files: Array<{ path: string; byteLength: number }>;
    }>(binaryPath, ["open_pack", zipPath, "--format", "json"], workspaceDir);
    assert.equal(openJson.kind, "session");
    assert.equal(openJson.integrity.valid, true);
    assert.equal(
      openJson.integrity.schemaVersion,
      EXPECTED_EXPORT_SCHEMA_VERSION
    );
    assert.ok(
      openJson.files.some((f) => /^network\/body-.*\.txt$/.test(f.path)),
      "Expected split network/body-*.txt files in session pack"
    );
    const hasRecordingInFiles = openJson.files.some(
      (f) => f.path === "media/recording.webm" && f.byteLength > 0
    );
    const hasRecordingInPaths = (openJson.recordingPaths ?? []).some((p) =>
      p.endsWith("media/recording.webm")
    );
    assert.ok(
      hasRecordingInFiles || hasRecordingInPaths,
      "Expected real media/recording.webm entry in session pack"
    );
    if (openJson.workspaceDir) {
      assertNonEmptyFile(
        join(openJson.workspaceDir, "media/recording.webm"),
        "extracted media/recording.webm"
      );
    }

    // 2. get_scene
    const sceneJson = runCliJson<{
      narrative: { actual?: string | null; expected?: string | null };
      targets: Array<{
        element?: { id?: string; selector?: string };
        sanitizedHtml?: string;
      }>;
      savedImagePath?: string;
    }>(
      binaryPath,
      ["get_scene", "--format", "json", "--includeImage", "true"],
      workspaceDir
    );
    assert.ok(
      typeof sceneJson.narrative.actual === "string" &&
        sceneJson.narrative.actual.trim().length > 0,
      "Expected non-empty scene narrative.actual"
    );
    assert.ok(
      (sceneJson.narrative.expected ?? "").includes(
        anchors.sceneExpectedSubstr
      ),
      `Expected scene narrative.expected to contain "${anchors.sceneExpectedSubstr}"`
    );
    assert.ok(
      sceneJson.targets.length > 0 &&
        JSON.stringify(sceneJson.targets).includes(anchors.sceneSelectorSubstr),
      `Expected scene targets to contain "${anchors.sceneSelectorSubstr}"`
    );
    assertNonEmptyFile(sceneJson.savedImagePath, "scene savedImagePath");

    // 3. timeline --around scene:1
    const timelineJson = runCliJson<{
      windowDescription: string;
      totalMatched: number;
      events: Array<{ kind: string; summary: string }>;
    }>(
      binaryPath,
      ["timeline", "--around", "scene:1", "--format", "json"],
      workspaceDir
    );
    assert.ok(
      typeof timelineJson.windowDescription === "string" &&
        timelineJson.windowDescription.length > 0
    );
    assert.ok(timelineJson.totalMatched > 0);
    assert.ok(
      timelineJson.events.length > 0,
      "Expected non-empty timeline events around scene:1"
    );

    // 4. query_network (--status failed / --status 2xx / --urlContains)
    const failedNet = runCliJson<{
      items: Array<{
        id: string;
        status: number;
        url: string;
        isFailure: boolean;
      }>;
    }>(
      binaryPath,
      ["query_network", "--status", "failed", "--format", "json"],
      workspaceDir
    );
    const submitItem = failedNet.items.find((item) =>
      item.url.includes(anchors.failedUrlSubstr)
    );
    assert.ok(
      submitItem,
      `Expected failed request matching "${anchors.failedUrlSubstr}"`
    );
    assert.equal(submitItem.status, 500);
    assert.equal(submitItem.isFailure, true);
    assert.ok(submitItem.id.length > 0);

    const precheckNet = runCliJson<{
      items: Array<{ id: string; status: number; url: string }>;
    }>(
      binaryPath,
      [
        "query_network",
        "--status",
        "2xx",
        "--urlContains",
        anchors.businessErrorUrlSubstr,
        "--format",
        "json",
      ],
      workspaceDir
    );
    const precheckItem = precheckNet.items.find((item) =>
      item.url.includes(anchors.businessErrorUrlSubstr)
    );
    assert.ok(
      precheckItem,
      `Expected 2xx request matching "${anchors.businessErrorUrlSubstr}"`
    );
    assert.ok(precheckItem.status >= 200 && precheckItem.status < 300);

    const defNet = runCliJson<{
      items: Array<{ id: string; status: number; url: string }>;
    }>(
      binaryPath,
      [
        "query_network",
        "--urlContains",
        anchors.jsonPathTargetUrlSubstr,
        "--format",
        "json",
      ],
      workspaceDir
    );
    const defItem = defNet.items.find((item) =>
      item.url.includes(anchors.jsonPathTargetUrlSubstr)
    );
    assert.ok(
      defItem,
      `Expected network request matching "${anchors.jsonPathTargetUrlSubstr}"`
    );

    // 5. get_request (definition jsonPath / precheck business error / submit request_body)
    const defReq = runCliJson<{ extractedJson: unknown }>(
      binaryPath,
      [
        "get_request",
        defItem.id,
        "--jsonPath",
        anchors.jsonPathQuery,
        "--format",
        "json",
      ],
      workspaceDir
    );
    assert.equal(defReq.extractedJson, anchors.jsonPathExpectedValue);

    const precheckReq = runCliJson<{ bodyText?: string }>(
      binaryPath,
      ["get_request", precheckItem.id, "--format", "json"],
      workspaceDir
    );
    const precheckBody = precheckReq.bodyText ?? JSON.stringify(precheckReq);
    // privacyMode="safe" 会把响应体中的 `code` 键脱敏为 `[REDACTED:code]`
    assert.ok(
      precheckBody.includes(String(anchors.businessErrorCode)) ||
        precheckBody.includes("[REDACTED:code]"),
      `Expected precheck response to include code ${anchors.businessErrorCode} or [REDACTED:code]`
    );
    assert.ok(
      precheckBody.includes(anchors.businessErrorKeyword),
      `Expected precheck response to include "${anchors.businessErrorKeyword}"`
    );

    const submitReq = runCliJson<{
      entry?: {
        requestBody?: string;
        postData?: string;
        request?: { postData?: string; body?: string };
      };
      details?: { requestBody?: string; postData?: string };
    }>(
      binaryPath,
      [
        "get_request",
        submitItem.id,
        "--include",
        "request_body",
        "--format",
        "json",
      ],
      workspaceDir
    );
    const submitReqBody =
      submitReq.details?.requestBody ??
      submitReq.details?.postData ??
      submitReq.entry?.requestBody ??
      submitReq.entry?.postData ??
      submitReq.entry?.request?.postData ??
      submitReq.entry?.request?.body ??
      "";
    assert.ok(
      submitReqBody.includes(anchors.requestBodyFieldKey),
      `Expected submit request_body to contain "${anchors.requestBodyFieldKey}"`
    );

    // 6. query_console --level error
    const consoleJson = runCliJson<{
      matchedCount: number;
      items: Array<{ level: string; text: string; stack?: string }>;
    }>(
      binaryPath,
      ["query_console", "--level", "error", "--format", "json"],
      workspaceDir
    );
    assert.ok(consoleJson.matchedCount >= 1);
    assert.ok(
      consoleJson.items.some((item) =>
        `${item.text}\n${item.stack ?? ""}`.includes(anchors.consoleErrorSubstr)
      ),
      `Expected error console entry containing "${anchors.consoleErrorSubstr}"`
    );

    // 7. get_screenshot --step 1
    const stepShot = runCliJson<{
      kind: string;
      relativePath: string;
      savedPath?: string;
      byteLength: number;
    }>(
      binaryPath,
      ["get_screenshot", "--step", "1", "--format", "json"],
      workspaceDir
    );
    assert.equal(stepShot.kind, "step");
    assert.ok(stepShot.byteLength > 0);
    assertNonEmptyFile(stepShot.savedPath, "step 1 screenshot savedPath");

    // 8. get_interactions
    const interactionsJson = runCliJson<{
      totalInteractions: number;
      matchedCount: number;
      items: Array<{ index: number; item: { kind?: string } }>;
    }>(binaryPath, ["get_interactions", "--format", "json"], workspaceDir);
    assert.ok(interactionsJson.totalInteractions > 0);
    assert.ok(interactionsJson.matchedCount > 0);
    assert.ok(interactionsJson.items.length > 0);

    // 9. get_framework_state (do not assert targetComponent non-null on session recording)
    const fwJson = runCliJson<{
      totalStates: number;
      overview: Array<{
        localStorageKeys?: string[];
        sessionStorageKeys?: string[];
      }>;
      selectedState?: {
        webStorage?: {
          localStorage?: Record<string, unknown>;
          sessionStorage?: Record<string, unknown>;
        };
      } | null;
    }>(binaryPath, ["get_framework_state", "--format", "json"], workspaceDir);
    assert.ok(fwJson.totalStates >= 1);
    assert.ok(Array.isArray(fwJson.overview) && fwJson.overview.length >= 1);
    const hasOverviewWebStorage = fwJson.overview.some(
      (o) =>
        (o.localStorageKeys?.length ?? 0) > 0 ||
        (o.sessionStorageKeys?.length ?? 0) > 0
    );
    const hasSelectedWebStorage = Boolean(
      fwJson.selectedState?.webStorage &&
      (Object.keys(fwJson.selectedState.webStorage.localStorage ?? {}).length >
        0 ||
        Object.keys(fwJson.selectedState.webStorage.sessionStorage ?? {})
          .length > 0)
    );
    assert.ok(
      hasOverviewWebStorage || hasSelectedWebStorage,
      "Expected real webStorage data in get_framework_state output"
    );

    // 10. search_pack
    const searchMissing = runCliJson<{
      totalHits: number;
      hits: Array<{ scope: string; snippet: string }>;
    }>(
      binaryPath,
      ["search_pack", anchors.searchKeyword, "--format", "json"],
      workspaceDir
    );
    assert.ok(
      searchMissing.totalHits > 0 && searchMissing.hits.length > 0,
      `Expected search_pack hit for "${anchors.searchKeyword}"`
    );

    const searchPrecheck = runCliJson<{
      totalHits: number;
      hits: Array<{ scope: string; snippet: string }>;
    }>(
      binaryPath,
      ["search_pack", anchors.businessErrorKeyword, "--format", "json"],
      workspaceDir
    );
    assert.ok(
      searchPrecheck.totalHits > 0 && searchPrecheck.hits.length > 0,
      `Expected search_pack hit for "${anchors.businessErrorKeyword}"`
    );

    // 11. read_pack_file
    const indexMd = runCliText(
      binaryPath,
      ["read_pack_file", "INDEX.md"],
      workspaceDir
    );
    assert.match(indexMd, /# Bug Lens Evidence Workspace Index/);

    const summaryRaw = runCliText(
      binaryPath,
      ["read_pack_file", "data/session-data.json", "--jsonPath", "summary"],
      workspaceDir
    );
    const summaryObj = JSON.parse(summaryRaw) as Record<string, unknown>;
    assert.ok(summaryObj && typeof summaryObj === "object");

    // 12. extract_pack --dest <tmpDir>
    const extractJson = runCliJson<{
      destDir: string;
      writtenFiles: string[];
    }>(
      binaryPath,
      ["extract_pack", "--dest", extractDest, "--format", "json"],
      workspaceDir
    );
    assert.ok(extractJson.writtenFiles.length > 0);
    assertNonEmptyFile(
      join(extractDest, "manifest.json"),
      "extracted manifest.json"
    );
    assertNonEmptyFile(
      join(extractDest, "data/session-data.json"),
      "extracted data/session-data.json"
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Golden Pack 2 (screenshot-layout-bug): layout diagnostics, CSS cascade, Portal annotations, and Vue 3 component probe", async () => {
  const manifest = loadGoldenManifest();
  const pack = getPackEntry<ScreenshotLayoutBugAnchors>(
    manifest,
    "screenshot-layout-bug"
  );
  const anchors = pack.anchors;
  const zipPath = getPackZipPath(pack);
  const binaryPath = await ensureNativeBinary();

  const tempRoot = mkdtempSync(join(tmpdir(), "bug-lens-golden-p2-"));
  const workspaceDir = join(tempRoot, "ws");

  try {
    // 1. open_pack (text & json)
    const openText = runCliText(
      binaryPath,
      ["open_pack", zipPath],
      workspaceDir
    );
    assert.ok(openText.includes("Layout & Overflow Diagnostics"));
    assert.ok(openText.includes("CSS Cascade Index"));
    assert.ok(openText.includes("Annotated DOM Anchors"));
    for (const issueType of anchors.layoutIssueTypes) {
      assert.ok(
        openText.includes(issueType),
        `Expected open_pack text overview to report layout issue "${issueType}"`
      );
    }

    const openJson = runCliJson<{
      kind: string;
      hasCascade: boolean;
      anchors: Array<{
        componentName?: string;
        componentFile?: string;
      }>;
    }>(binaryPath, ["open_pack", zipPath, "--format", "json"], workspaceDir);
    assert.equal(openJson.kind, "screenshot");
    assert.equal(openJson.hasCascade, true);
    assert.ok(
      openJson.anchors.some(
        (a) =>
          a.componentName === anchors.componentName &&
          (a.componentFile ?? "").includes(anchors.componentFileSubstr)
      ),
      `Expected anchor with component "${anchors.componentName}" and file "${anchors.componentFileSubstr}"`
    );

    // 2. get_scene (--selector + --cssProperty + --includeImage false / true)
    const sceneCascadeText = runCliText(
      binaryPath,
      [
        "get_scene",
        "--selector",
        anchors.selectorSubstr,
        "--cssProperty",
        anchors.cssProperty,
        "--includeImage",
        "false",
      ],
      workspaceDir
    );
    assert.ok(
      sceneCascadeText.includes(anchors.winningRuleStylesheetSubstr),
      `Expected get_scene cascade match to include "${anchors.winningRuleStylesheetSubstr}"`
    );

    const sceneJson = runCliJson<{
      kind: string;
      textComments: string[];
      deviations: Array<{ kind: string }>;
      savedImagePath?: string;
    }>(
      binaryPath,
      [
        "get_scene",
        "--includeImage",
        "true",
        "--format",
        "json",
        "--maxChars",
        "120000",
      ],
      workspaceDir
    );
    assert.equal(sceneJson.kind, "screenshot");
    assertNonEmptyFile(sceneJson.savedImagePath, "screenshot savedImagePath");

    const joinedComments = sceneJson.textComments.join("\n");
    for (const expectedAnnotation of anchors.annotationSubstrs) {
      assert.ok(
        joinedComments.includes(expectedAnnotation),
        `Expected textComments to contain annotation "${expectedAnnotation}"`
      );
    }

    const deviationKinds = new Set(sceneJson.deviations.map((d) => d.kind));
    for (const issueType of anchors.layoutIssueTypes) {
      assert.ok(
        deviationKinds.has(issueType),
        `Expected get_scene deviations to contain "${issueType}"`
      );
    }

    // 3. search_pack "keep-all"
    const searchJson = runCliJson<{
      totalHits: number;
      hits: Array<{ category: string; detail: string }>;
    }>(
      binaryPath,
      ["search_pack", anchors.cascadeSearchKeyword, "--format", "json"],
      workspaceDir
    );
    assert.ok(searchJson.totalHits > 0);
    assert.ok(
      searchJson.hits.some(
        (h) =>
          h.category === "cascade-rule" ||
          h.detail.includes(anchors.cascadeSearchKeyword)
      ),
      `Expected cascade search hit for "${anchors.cascadeSearchKeyword}"`
    );

    // 4. read_pack_file "cascade.json" --jsonPath "rules[0]"
    const firstRuleRaw = runCliText(
      binaryPath,
      ["read_pack_file", "cascade.json", "--jsonPath", "rules[0]"],
      workspaceDir
    );
    const firstRule = JSON.parse(firstRuleRaw) as Record<string, unknown>;
    assert.ok(
      firstRule && typeof firstRule === "object",
      "Expected valid object from cascade.json rules[0]"
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Golden Pack 3 (session-auth-no-scene): graceful empty issueScenes degradation & multi-pack --pack <shortId> LRU isolation", async () => {
  const manifest = loadGoldenManifest();
  const pack1 = getPackEntry<SessionFormBugAnchors>(
    manifest,
    "session-form-bug"
  );
  const pack3 = getPackEntry<SessionAuthNoSceneAnchors>(
    manifest,
    "session-auth-no-scene"
  );
  const anchors3 = pack3.anchors;
  const zip1Path = getPackZipPath(pack1);
  const zip3Path = getPackZipPath(pack3);
  const binaryPath = await ensureNativeBinary();

  const tempRoot = mkdtempSync(join(tmpdir(), "bug-lens-golden-p3-"));
  const workspaceDir = join(tempRoot, "ws");

  try {
    // Part A: Pack 3 without issueScenes
    const open3Json = runCliJson<{
      kind: string;
      workspaceDir?: string;
      integrity: { valid: boolean };
      issueScenes: unknown[];
    }>(binaryPath, ["open_pack", zip3Path, "--format", "json"], workspaceDir);
    assert.equal(open3Json.kind, "session");
    assert.equal(open3Json.integrity.valid, true);
    assert.equal(open3Json.issueScenes.length, anchors3.expectedSceneCount);

    const scene3Text = runCliText(binaryPath, ["get_scene"], workspaceDir);
    assert.match(scene3Text, /No issueScenes were recorded/);

    const scene3Json = runCliJson<{
      kind: string;
      totalScenes: number;
      scenes: unknown[];
      message: string;
    }>(binaryPath, ["get_scene", "--format", "json"], workspaceDir);
    assert.equal(scene3Json.kind, "session");
    assert.equal(scene3Json.totalScenes, 0);
    assert.equal(scene3Json.scenes.length, 0);
    assert.ok(scene3Json.message.length > 0);

    const net3 = runCliJson<{
      items: Array<{ id: string; status: number; url: string }>;
    }>(
      binaryPath,
      ["query_network", "--status", "failed", "--format", "json"],
      workspaceDir
    );
    const authItem = net3.items.find((item) =>
      item.url.includes(anchors3.failedUrlSubstr)
    );
    assert.ok(
      authItem,
      `Expected failed auth request matching "${anchors3.failedUrlSubstr}"`
    );
    assert.equal(authItem.status, anchors3.expectedHttpStatus);

    const authReqJson = runCliJson<{
      entry?: { response?: { headers?: Record<string, string> } };
      details?: { responseHeaders?: Record<string, string> };
    }>(
      binaryPath,
      ["get_request", authItem.id, "--include", "headers", "--format", "json"],
      workspaceDir
    );
    const responseHeaders =
      authReqJson.details?.responseHeaders ??
      authReqJson.entry?.response?.headers ??
      {};
    assert.ok(
      JSON.stringify(responseHeaders)
        .toLowerCase()
        .includes(anchors3.headerKeyword.toLowerCase()),
      `Expected response headers to contain "${anchors3.headerKeyword}"`
    );

    const console3 = runCliJson<{
      matchedCount: number;
      items: Array<{ text: string; stack?: string }>;
    }>(
      binaryPath,
      ["query_console", "--level", "error", "--format", "json"],
      workspaceDir
    );
    assert.ok(console3.matchedCount >= 1);
    assert.ok(
      console3.items.some((item) =>
        `${item.text}\n${item.stack ?? ""}`.includes(
          anchors3.consoleErrorSubstr
        )
      ),
      `Expected error console entry containing "${anchors3.consoleErrorSubstr}"`
    );

    // Part B: Multi-pack --pack <shortId> LRU isolation in the same workspace
    const multiWorkspace = join(tempRoot, "ws-multi");
    const opened1 = runCliJson<{ workspaceDir: string }>(
      binaryPath,
      ["open_pack", zip1Path, "--format", "json"],
      multiWorkspace
    );
    const opened3 = runCliJson<{ workspaceDir: string }>(
      binaryPath,
      ["open_pack", zip3Path, "--format", "json"],
      multiWorkspace
    );

    const pack1Ref = basename(opened1.workspaceDir);
    const pack3Ref = basename(opened3.workspaceDir);
    assert.ok(
      pack1Ref.length > 0 && !pack1Ref.includes("/") && !pack1Ref.includes("\\")
    );
    assert.ok(
      pack3Ref.length > 0 && !pack3Ref.includes("/") && !pack3Ref.includes("\\")
    );
    assert.notEqual(pack1Ref, pack3Ref);

    const p1Hit = runCliJson<{ totalHits: number }>(
      binaryPath,
      [
        "search_pack",
        "--pack",
        pack1Ref,
        pack1.anchors.searchKeyword,
        "--format",
        "json",
      ],
      multiWorkspace
    );
    assert.ok(
      p1Hit.totalHits > 0,
      `Expected pack1 to match "${pack1.anchors.searchKeyword}"`
    );

    const p1Miss = runCliJson<{ totalHits: number }>(
      binaryPath,
      [
        "search_pack",
        "--pack",
        pack1Ref,
        anchors3.searchKeyword,
        "--format",
        "json",
      ],
      multiWorkspace
    );
    assert.equal(
      p1Miss.totalHits,
      0,
      `Expected pack1 NOT to match "${anchors3.searchKeyword}"`
    );

    const p3Hit = runCliJson<{ totalHits: number }>(
      binaryPath,
      [
        "search_pack",
        "--pack",
        pack3Ref,
        anchors3.searchKeyword,
        "--format",
        "json",
      ],
      multiWorkspace
    );
    assert.ok(
      p3Hit.totalHits > 0,
      `Expected pack3 to match "${anchors3.searchKeyword}"`
    );

    const p3Miss = runCliJson<{ totalHits: number }>(
      binaryPath,
      [
        "search_pack",
        "--pack",
        pack3Ref,
        pack1.anchors.searchKeyword,
        "--format",
        "json",
      ],
      multiWorkspace
    );
    assert.equal(
      p3Miss.totalHits,
      0,
      `Expected pack3 NOT to match "${pack1.anchors.searchKeyword}"`
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
