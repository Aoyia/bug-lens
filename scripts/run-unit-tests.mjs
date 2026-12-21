#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { buildTriageSkillCli, getTriageCliBinaryPath } from "./build.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const testsDir = resolve(repoRoot, "tests");
const extraArgs = process.argv.slice(2);

const explicitTestTargets = extraArgs.filter(
  (arg) =>
    !arg.startsWith("-") &&
    (arg.endsWith(".test.ts") || arg.endsWith(".test.tsx"))
);
const hasExplicitTestTarget = explicitTestTargets.length > 0;

const discoveredTests = hasExplicitTestTarget
  ? []
  : readdirSync(testsDir, { recursive: true })
      .map((entry) => String(entry).replaceAll("\\", "/"))
      .filter((entry) => entry.endsWith(".test.ts"))
      .sort((a, b) => a.localeCompare(b))
      .map((entry) => `tests/${entry}`);

if (!hasExplicitTestTarget && discoveredTests.length === 0) {
  console.error(`[run-unit-tests] No *.test.ts files found under ${testsDir}`);
  process.exit(1);
}

const targetTests = hasExplicitTestTarget
  ? explicitTestTargets.map((entry) => entry.replaceAll("\\", "/"))
  : discoveredTests;
const requiresNativeCli = targetTests.some(
  (entry) =>
    entry.includes("tests/triage-cli/") ||
    entry.endsWith("tests/export/export-filename.test.ts")
);
if (requiresNativeCli && !existsSync(getTriageCliBinaryPath())) {
  await buildTriageSkillCli();
}

const require = createRequire(import.meta.url);
const tsxCliPath = require.resolve("tsx/cli");

const result = spawnSync(
  process.execPath,
  [tsxCliPath, "--test", ...extraArgs, ...discoveredTests],
  {
    cwd: repoRoot,
    stdio: "inherit",
  }
);

if (result.error) {
  console.error("[run-unit-tests] Failed to invoke tsx:", result.error);
  process.exit(1);
}

process.exit(result.status ?? (result.signal ? 1 : 0));
