#!/usr/bin/env node
import esbuild from "esbuild";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sfc3 = require("vue/compiler-sfc");

const workbenchDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(workbenchDir, "dist");

/**
 * Vue 3 SFC esbuild plugin (development mode with __file and external sourcemap support)
 */
function vue3Plugin({ isDev, appDir }) {
  return {
    name: "vue3-sfc",
    setup(build) {
      build.onLoad({ filter: /\.vue$/ }, async (args) => {
        const source = await fs.promises.readFile(args.path, "utf-8");
        const relativeFilename = path
          .relative(appDir, args.path)
          .replace(/\\/g, "/");
        const scopeId = `data-v-${Buffer.from(relativeFilename).toString("hex").slice(0, 8)}`;

        const { descriptor } = sfc3.parse(source, {
          filename: relativeFilename,
        });

        let scriptContent = "export default {};";
        let bindings;

        if (descriptor.script || descriptor.scriptSetup) {
          const scriptBlock = sfc3.compileScript(descriptor, {
            id: scopeId,
            isProd: !isDev,
          });
          scriptContent = scriptBlock.content;
          bindings = scriptBlock.bindings;
        }

        const rewrittenScript = sfc3.rewriteDefault(
          scriptContent,
          "__sfc_main"
        );

        let templateCode = "";
        if (descriptor.template) {
          const compiled = sfc3.compileTemplate({
            id: scopeId,
            filename: relativeFilename,
            source: descriptor.template.content,
            compilerOptions: {
              bindingMetadata: bindings,
            },
          });
          templateCode = `
${compiled.code}
__sfc_main.render = render;
`;
        }

        const fileAttachment = isDev
          ? `__sfc_main.__file = ${JSON.stringify(relativeFilename)};`
          : "";

        const code = `
${rewrittenScript}
${templateCode}
${fileAttachment}
export default __sfc_main;
`;

        return {
          contents: code,
          loader: "js",
          resolveDir: path.dirname(args.path),
        };
      });
    },
  };
}

async function build() {
  const startTime = performance.now();
  await fs.promises.mkdir(distDir, { recursive: true });

  await Promise.all([
    fs.promises.copyFile(
      path.resolve(workbenchDir, "index.html"),
      path.resolve(distDir, "index.html")
    ),
    fs.promises.copyFile(
      path.resolve(workbenchDir, "src/styles/base.css"),
      path.resolve(distDir, "base.css")
    ),
    fs.promises.copyFile(
      path.resolve(workbenchDir, "src/styles/table-override.css"),
      path.resolve(distDir, "table-override.css")
    ),
  ]);

  await esbuild.build({
    absWorkingDir: workbenchDir,
    entryPoints: ["src/main.js"],
    outfile: path.resolve(distDir, "bundle.js"),
    bundle: true,
    format: "iife",
    minify: false,
    sourcemap: true,
    tsconfigRaw: "{}",
    define: {
      "process.env.NODE_ENV": JSON.stringify("development"),
      __VUE_OPTIONS_API__: "true",
      __VUE_PROD_DEVTOOLS__: "true",
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    },
    plugins: [vue3Plugin({ isDev: true, appDir: workbenchDir })],
  });

  const durationMs = Math.round(performance.now() - startTime);
  console.log(
    `[triage-workbench] Built dist/{index.html,base.css,table-override.css,bundle.js,bundle.js.map} in ${durationMs}ms.`
  );
}

build().catch((err) => {
  console.error("[triage-workbench] Build failed:", err);
  process.exit(1);
});
