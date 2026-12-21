import { build, context, transform } from "esbuild";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
  cp,
  mkdir,
  rename,
  rm,
  readFile,
  symlink,
  writeFile,
  readdir,
} from "node:fs/promises";
import { existsSync, realpathSync, watch as watchFS } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const root = resolve(process.cwd());
const outdir = resolve(root, "dist");
const sunsetTokensCssPath = resolve(
  root,
  "src/shared/styles/themes/sunset-tokens.css"
);
const nekoTokensCssPath = resolve(
  root,
  "src/shared/styles/themes/neko-tokens.css"
);
export const REPORT_SHARED_PREVIEW_STYLE_NAMES = [
  "tokens",
  "base",
  "workspace",
  "interactions",
  "console",
  "network",
  "image-viewer",
  "issue-scenes",
  "stream",
];
const NEKO_ASSET_PLACEHOLDERS = [
  [
    "__NEKO_PEEK_DATA_URI__",
    resolve(root, "src/shared/assets/themes/neko/neko-peek.webp"),
  ],
  [
    "__NEKO_LOAF_DATA_URI__",
    resolve(root, "src/shared/assets/themes/neko/neko-loaf.webp"),
  ],
  [
    "__NEKO_SLEEP_DATA_URI__",
    resolve(root, "src/shared/assets/themes/neko/neko-sleep.webp"),
  ],
];
const isWatch = process.argv.includes("--watch");
const isE2e =
  process.argv.includes("--e2e") || process.env.E2E_BUILD === "true";

let wss = null;

function resolvePreviewStylePath(name) {
  return name === "tokens"
    ? resolve(root, "src/shared/styles/tokens.css")
    : resolve(root, `src/entrypoints/preview/styles/${name}.css`);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

function notifyReload() {
  if (!wss) return;
  wss.clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send("reload");
    }
  });
}

function minifyHtml(html) {
  if (isWatch) return html;
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\s+/gm, "")
    .replace(/\n+/g, "\n");
}

async function copyHtmlAsset(src, dest) {
  const content = await readFile(src, "utf-8");
  await writeFile(dest, minifyHtml(content));
}

const nekoAssetDataUriCache = new Map();

/** 将 Neko 皮肤的透明 WebP 贴纸占位符内联为 Base64 Data URI。 */
async function inlineNekoAssets(css) {
  if (!css.includes("__NEKO_")) return css;
  const needed = NEKO_ASSET_PLACEHOLDERS.filter(([placeholder]) =>
    css.includes(placeholder)
  );
  if (needed.length === 0) return css;
  const pairs = await Promise.all(
    needed.map(async ([placeholder, assetPath]) => {
      let dataUriPromise = nekoAssetDataUriCache.get(assetPath);
      if (!dataUriPromise || isWatch) {
        dataUriPromise = readFile(assetPath).then(
          (bytes) => `data:image/webp;base64,${bytes.toString("base64")}`
        );
        if (!isWatch) {
          nekoAssetDataUriCache.set(assetPath, dataUriPromise);
        }
      }
      return [placeholder, await dataUriPromise];
    })
  );
  let output = css;
  for (const [placeholder, dataUri] of pairs) {
    output = output.replaceAll(placeholder, dataUri);
  }
  return output;
}

async function buildMergedCss(srcPaths, dest) {
  const cssChunks = await Promise.all(
    srcPaths.map((p) => readFile(p, "utf-8"))
  );
  const merged = await inlineNekoAssets(cssChunks.join("\n"));
  const result = await transform(merged, {
    loader: "css",
    minify: !isWatch,
  });
  await writeFile(dest, result.code);
}

async function buildMergedPreviewCss() {
  const previewStyleNames = [
    "tokens",
    "base",
    "theme-shared",
    "workspace",
    "interactions",
    "entrance-motion",
    "console",
    "network",
    "image-viewer",
    "issue-scenes",
    "stream",
    "playwright",
    "ticket-modal",
  ];

  const cssChunks = await Promise.all([
    ...previewStyleNames.map((name) =>
      readFile(resolvePreviewStylePath(name), "utf-8")
    ),
    readFile(sunsetTokensCssPath, "utf-8"),
    readFile(
      resolve(root, "src/entrypoints/preview/styles/theme-sunset.css"),
      "utf-8"
    ),
    readFile(nekoTokensCssPath, "utf-8"),
    readFile(
      resolve(root, "src/entrypoints/preview/styles/theme-neko.css"),
      "utf-8"
    ),
  ]);

  const merged = await inlineNekoAssets(cssChunks.join("\n"));
  const result = await transform(merged, {
    loader: "css",
    minify: !isWatch,
  });
  await writeFile(resolve(outdir, "preview.css"), result.code);
}

export async function compileReportStaticCss({ minify = !isWatch } = {}) {
  const cssChunks = await Promise.all([
    ...REPORT_SHARED_PREVIEW_STYLE_NAMES.map((name) =>
      readFile(resolvePreviewStylePath(name), "utf-8")
    ),
    readFile(resolve(root, "src/entrypoints/report/static.css"), "utf-8"),
  ]);
  const result = await transform(cssChunks.join("\n"), {
    loader: "css",
    minify,
  });
  return result.code;
}

async function buildMergedReportCss() {
  await writeFile(
    resolve(outdir, "report-static.css"),
    await compileReportStaticCss()
  );
}

async function copyLocales() {
  const localesDir = resolve(root, "src/_locales");
  const outLocalesDir = resolve(outdir, "_locales");
  const list = await readdir(localesDir, { withFileTypes: true });

  await Promise.all(
    list
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const locale = entry.name;
        const srcFile = resolve(localesDir, locale, "messages.json");
        const destFolder = resolve(outLocalesDir, locale);
        await mkdir(destFolder, { recursive: true });

        const raw = await readFile(srcFile, "utf-8");
        const json = JSON.parse(raw);
        const stripped = {};
        for (const [key, val] of Object.entries(json)) {
          if (typeof val === "object" && val !== null && "message" in val) {
            const item = { message: val.message };
            if (val.placeholders) {
              item.placeholders = val.placeholders;
            }
            stripped[key] = item;
          } else {
            stripped[key] = val;
          }
        }
        await writeFile(
          resolve(destFolder, "messages.json"),
          isWatch ? JSON.stringify(stripped, null, 2) : JSON.stringify(stripped)
        );
      })
  );
}

const entries = {
  background: "src/entrypoints/background/index.ts",
  popup: "src/entrypoints/popup/index.tsx",
  permission: "src/entrypoints/permission/index.ts",
  offscreen: "src/entrypoints/offscreen/index.ts",
  content: "src/entrypoints/content/interaction-collector.ts",
  "screenshot-overlay": "src/entrypoints/screenshot/index.ts",
  "vue-devtools-hook-inject":
    "src/entrypoints/content/vue-devtools-hook-inject.ts",
  preview: "src/entrypoints/preview/index.ts",
  options: "src/entrypoints/options/index.tsx",
  "report-template": "src/entrypoints/report/index.ts",
  "sourcemap.worker": "src/sourcemap/internal/sourcemap.worker.ts",
  "video-crop.worker": "src/entrypoints/offscreen/video-crop.worker.ts",
};

async function copyStaticAssets() {
  const manifestPath = resolve(root, "src/manifest.json");
  const tokensCssPath = resolve(root, "src/shared/styles/tokens.css");
  const htmlFiles = [
    ["src/entrypoints/popup/index.html", "popup.html"],
    ["src/entrypoints/options/index.html", "options.html"],
    ["src/entrypoints/permission/index.html", "permission.html"],
    ["src/entrypoints/offscreen/index.html", "offscreen.html"],
    ["src/entrypoints/preview/index.html", "preview.html"],
    ["src/entrypoints/report/index.html", "report-template.html"],
  ];

  const copyManifestTask = isE2e
    ? readFile(manifestPath, "utf-8").then((raw) => {
        const json = JSON.parse(raw);
        json.host_permissions = ["http://*/*", "https://*/*"];
        return writeFile(
          resolve(outdir, "manifest.json"),
          JSON.stringify(json, null, 2)
        );
      })
    : cp(manifestPath, resolve(outdir, "manifest.json"));

  await Promise.all([
    copyManifestTask,
    cp(resolve(root, "src/icons"), resolve(outdir, "icons"), {
      recursive: true,
    }),
    copyLocales(),
    ...htmlFiles.map(([srcRel, destName]) =>
      copyHtmlAsset(resolve(root, srcRel), resolve(outdir, destName))
    ),
    buildMergedCss(
      [
        tokensCssPath,
        resolve(root, "src/entrypoints/popup/styles/popup.css"),
        sunsetTokensCssPath,
        resolve(root, "src/entrypoints/popup/styles/theme-sunset.css"),
        nekoTokensCssPath,
        resolve(root, "src/entrypoints/popup/styles/theme-neko.css"),
      ],
      resolve(outdir, "popup.css")
    ),
    buildMergedCss(
      [
        tokensCssPath,
        resolve(root, "src/entrypoints/options/styles/options.css"),
        sunsetTokensCssPath,
        resolve(root, "src/entrypoints/options/styles/theme-sunset.css"),
        nekoTokensCssPath,
        resolve(root, "src/entrypoints/options/styles/theme-neko.css"),
      ],
      resolve(outdir, "options.css")
    ),
    buildMergedReportCss(),
    buildMergedPreviewCss(),
  ]);
}

export function getTriageCliBinaryName() {
  return process.platform === "win32" ? "bug-lens-cli.exe" : "bug-lens-cli";
}

export function getTriageCliBinaryPath() {
  return resolve(
    root,
    ".agents/skills/bug-lens-triage/bin",
    getTriageCliBinaryName()
  );
}

/** 解析本机 Cargo 可执行路径（自动兼容默认 PATH 与 ~/.cargo/bin）。 */
function resolveCargoExecutable() {
  const cargoBinDir = join(homedir(), ".cargo", "bin");
  const candidate = join(
    cargoBinDir,
    process.platform === "win32" ? "cargo.exe" : "cargo"
  );
  if (existsSync(candidate)) {
    return {
      cargoCmd: candidate,
      env: {
        ...process.env,
        PATH: `${cargoBinDir}${delimiter}${process.env.PATH ?? ""}`,
      },
    };
  }
  return { cargoCmd: "cargo", env: process.env };
}

/** 编译原生 Rust CLI（release 模式）并输出到 Skill bin 目录。 */
export async function buildTriageSkillCli(customOutfile) {
  const binName = getTriageCliBinaryName();
  const skillCliOut = customOutfile ?? getTriageCliBinaryPath();
  const manifestPath = resolve(root, "crates/bug-lens-cli/Cargo.toml");
  const builtBinaryPath = resolve(
    root,
    "crates/bug-lens-cli/target/release",
    binName
  );
  const { cargoCmd, env } = resolveCargoExecutable();

  try {
    execFileSync(
      cargoCmd,
      ["build", "--release", "--manifest-path", manifestPath],
      {
        cwd: root,
        env,
        stdio: "inherit",
      }
    );
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      err.code === "ENOENT"
    ) {
      throw new Error(
        `Rust toolchain (cargo) not found while building crates/bug-lens-cli. Install Rust via https://rustup.rs and ensure "$HOME/.cargo/bin" is available in PATH.`
      );
    }
    throw err;
  }

  await mkdir(dirname(skillCliOut), { recursive: true });
  const tempOut = join(
    dirname(skillCliOut),
    `.${binName}.${process.pid}.${randomUUID()}.tmp`
  );
  try {
    await cp(builtBinaryPath, tempOut, { force: true });
    if (process.platform !== "win32") {
      await chmod(tempOut, 0o755);
    }
    await rename(tempOut, skillCliOut);
  } catch (err) {
    await rm(tempOut, { force: true }).catch(() => undefined);
    throw err;
  }
  if (process.platform !== "win32") {
    // 本地构建（非 CI 且未指定自定义路径）best-effort 维护 ~/.local/bin 软链，便于跨 AI 工具通过 PATH 发现
    if (!process.env.CI && !customOutfile) {
      try {
        const localBinDir = join(homedir(), ".local", "bin");
        const localLink = join(localBinDir, binName);
        await mkdir(localBinDir, { recursive: true });
        await rm(localLink, { force: true });
        await symlink(skillCliOut, localLink);
      } catch {}
    }
  }
  return skillCliOut;
}

async function runMain() {
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });

  if (isWatch) {
    wss = new WebSocketServer({ port: 8899 });
    console.log(
      "[dev-reloader] WebSocket server listening on ws://localhost:8899"
    );

    console.log("Starting esbuild watch mode...");
    await Promise.all([
      copyStaticAssets(),
      ...Object.entries(entries).map(async ([name, entry]) => {
        const ctx = await context({
          entryPoints: [resolve(root, entry)],
          bundle: true,
          format: "iife",
          platform: "browser",
          target: ["chrome125"],
          outfile: resolve(outdir, `${name}.js`),
          sourcemap: true,
          minify: false,
          jsx: "automatic",
          jsxImportSource: "preact",
          define: {
            "process.env.NODE_ENV": '"development"',
            "process.env.BUG_LENS_IS_E2E": JSON.stringify(isE2e),
          },
          plugins: [
            {
              name: "rebuild-notify",
              setup(build) {
                build.onEnd((result) => {
                  const time = new Date().toLocaleTimeString();
                  if (result.errors.length > 0) {
                    console.error(
                      `[${time}] [watch] ${name}.js rebuild failed with errors.`
                    );
                  } else {
                    console.log(
                      `[${time}] [watch] ${name}.js rebuild complete.`
                    );
                    notifyReload();
                  }
                });
              },
            },
          ],
        });
        await ctx.watch();
      }),
    ]);

    watchFS(
      resolve(root, "src"),
      { recursive: true },
      async (eventType, filename) => {
        if (
          filename &&
          !filename.endsWith(".ts") &&
          !filename.endsWith(".tsx") &&
          !filename.endsWith(".js")
        ) {
          try {
            await copyStaticAssets();
            const time = new Date().toLocaleTimeString();
            console.log(
              `[${time}] [watch] Static assets updated (${filename}).`
            );
            notifyReload();
          } catch (e) {
            console.error("[watch] Error updating static assets:", e);
          }
        }
      }
    );

    console.log("Watch mode ready. Watching for file changes...");
  } else {
    await Promise.all([
      ...Object.entries(entries).map(([name, entry]) =>
        build({
          entryPoints: [resolve(root, entry)],
          bundle: true,
          format: "iife",
          platform: "browser",
          target: ["chrome125"],
          outfile: resolve(outdir, `${name}.js`),
          sourcemap: false,
          minify: true,
          jsx: "automatic",
          jsxImportSource: "preact",
          define: {
            "process.env.NODE_ENV": '"production"',
            "process.env.BUG_LENS_IS_E2E": JSON.stringify(isE2e),
          },
        })
      ),
      copyStaticAssets(),
    ]);
    const cliOut = await buildTriageSkillCli();
    console.log(
      `Built extension to ${outdir}${isE2e ? " (with E2E pre-granted host permissions)" : ""} and native Rust triage CLI to ${cliOut}`
    );
  }
}

if (isMainModule()) {
  await runMain();
}
