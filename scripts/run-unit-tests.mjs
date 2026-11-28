#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");
const testsDir = resolve(repoRoot, "tests");
const extraArgs = process.argv.slice(2);

const hasExplicitTestTarget = extraArgs.some(
  (arg) =>
    !arg.startsWith("-") &&
    (arg.endsWith(".test.ts") || arg.endsWith(".test.tsx"))
);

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
