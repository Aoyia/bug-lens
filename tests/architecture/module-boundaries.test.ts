import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test, { describe } from "node:test";
import ts from "typescript";

/**
 * 架构边界只读守卫（Phase A4 + Phase B）：
 *
 * 扫描范围：`src/**\/*.{ts,tsx}`（排除 `.d.ts`）。
 * 语义约定：通过 TypeScript AST 解析所有相对模块引用（含静态 `import` / `export ... from`、
 * `import type` 与动态 `import("...")`），并按 `.ts` / `.tsx` / `.js(x)->.ts(x)` /
 * `/index.ts` / `/index.tsx` 顺序解析。
 *
 * 守卫原则（只减不增）：
 * 1. Phase B 合并原预览组件目录至 `preview` 后，其原有的跨模块环已消除；
 *    剩余存量环与跨层边精确固化为基线白名单，禁止新增。
 * 2. 禁止新增 `shared -> 上层模块` 或 `domain -> entrypoints|storage` 边。
 * 3. 禁止 `src/sourcemap/` 之外的模块绕过 `src/sourcemap/index.ts` 直接导入 `src/sourcemap/internal/*`。
 */

export type FileImportEdge = {
  fromFile: string;
  toFile: string;
  fromModule: string;
  toModule: string;
  specifier: string;
  isTypeOnly: boolean;
};

export type ModuleGraphAnalysis = {
  modules: string[];
  unresolvedImports: Array<{ fromFile: string; specifier: string }>;
  fileEdges: FileImportEdge[];
  sccs: string[][];
  twoCycles: string[];
  elementaryCycles: string[];
  sharedOutboundEdges: string[];
  domainBoundaryEdges: string[];
  sourcemapInternalBypasses: string[];
};

export type BaselinePolicy = {
  sccs: string[][];
  twoCycles: string[];
  elementaryCycles: string[];
  sharedOutboundEdges: string[];
  domainBoundaryEdges: string[];
};

export type BoundaryViolations = {
  unresolvedImports: Array<{ fromFile: string; specifier: string }>;
  unexpectedSccs: string[][];
  missingBaselineSccs: string[][];
  unexpectedTwoCycles: string[];
  missingBaselineTwoCycles: string[];
  unexpectedElementaryCycles: string[];
  missingBaselineElementaryCycles: string[];
  unexpectedSharedEdges: string[];
  unexpectedDomainEdges: string[];
  sourcemapInternalBypasses: string[];
};

const FROZEN_BASELINE: BaselinePolicy = {
  // Tarjan 强连通分量（将共享节点的环归并为极大分量）
  sccs: [
    [
      "diagnostics",
      "domain",
      "entrypoints/content",
      "export",
      "screenshot",
      "shared",
      "storage",
    ],
  ],
  // 存量直接双向互依赖（Phase B 合并旧预览组件目录至 preview 后由 4 组降为 3 组）
  twoCycles: [
    "domain <-> entrypoints/content",
    "domain <-> shared",
    "export <-> shared",
  ],
  // 20 模块有向图内全量存量基本有向环（防止在既有 7 模块极大分量内悄然引入新环边）
  elementaryCycles: [
    "diagnostics -> export -> shared -> domain -> diagnostics",
    "diagnostics -> export -> shared -> domain -> entrypoints/content -> diagnostics",
    "diagnostics -> export -> shared -> domain -> entrypoints/content -> screenshot -> diagnostics",
    "diagnostics -> export -> storage -> diagnostics",
    "diagnostics -> export -> storage -> domain -> diagnostics",
    "diagnostics -> export -> storage -> domain -> entrypoints/content -> diagnostics",
    "diagnostics -> export -> storage -> domain -> entrypoints/content -> screenshot -> diagnostics",
    "diagnostics -> export -> storage -> shared -> domain -> diagnostics",
    "diagnostics -> export -> storage -> shared -> domain -> entrypoints/content -> diagnostics",
    "diagnostics -> export -> storage -> shared -> domain -> entrypoints/content -> screenshot -> diagnostics",
    "diagnostics -> shared -> domain -> diagnostics",
    "diagnostics -> shared -> domain -> entrypoints/content -> diagnostics",
    "diagnostics -> shared -> domain -> entrypoints/content -> export -> storage -> diagnostics",
    "diagnostics -> shared -> domain -> entrypoints/content -> screenshot -> diagnostics",
    "diagnostics -> shared -> domain -> export -> storage -> diagnostics",
    "diagnostics -> shared -> export -> storage -> diagnostics",
    "diagnostics -> shared -> export -> storage -> domain -> diagnostics",
    "diagnostics -> shared -> export -> storage -> domain -> entrypoints/content -> diagnostics",
    "diagnostics -> shared -> export -> storage -> domain -> entrypoints/content -> screenshot -> diagnostics",
    "domain -> entrypoints/content -> domain",
    "domain -> entrypoints/content -> export -> shared -> domain",
    "domain -> entrypoints/content -> export -> storage -> domain",
    "domain -> entrypoints/content -> export -> storage -> shared -> domain",
    "domain -> entrypoints/content -> screenshot -> domain",
    "domain -> entrypoints/content -> screenshot -> shared -> domain",
    "domain -> entrypoints/content -> screenshot -> shared -> export -> storage -> domain",
    "domain -> entrypoints/content -> shared -> domain",
    "domain -> entrypoints/content -> shared -> export -> storage -> domain",
    "domain -> export -> shared -> domain",
    "domain -> export -> storage -> domain",
    "domain -> export -> storage -> shared -> domain",
    "domain -> shared -> domain",
    "domain -> shared -> export -> storage -> domain",
    "export -> shared -> export",
    "export -> storage -> shared -> export",
  ],
  // 存量 shared -> 上层业务模块文件级白名单（Phase C 待清零）
  sharedOutboundEdges: [
    "shared/dev-profiler.ts -> export/export-trace.ts",
    "shared/protocol.ts -> export/export-trace.ts",
    "shared/settings.ts -> domain/storage-policy.ts",
    "shared/ui/useSessionState.ts -> domain/evidence-clock.ts",
  ],
  // 存量 domain -> entrypoints|storage 文件级白名单（Phase C 待解耦）
  domainBoundaryEdges: [
    "domain/framework-state-capture.ts -> entrypoints/content/react-detector.ts",
    "domain/framework-state-capture.ts -> entrypoints/content/vue-detector.ts",
  ],
};

function collectTsFiles(rootDir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const absPath = resolve(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(absPath));
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".d.ts")
    ) {
      results.push(absPath);
    }
  }
  return results.sort();
}

function getModuleId(srcRoot: string, absFile: string): string {
  const rel = relative(srcRoot, absFile).replaceAll("\\", "/");
  const parts = rel.split("/");
  if (parts[0] === "entrypoints" && parts.length >= 2) {
    return `entrypoints/${parts[1]}`;
  }
  return parts[0];
}

function resolveRelativeSpecifier(
  fromFile: string,
  specifier: string,
  knownFiles: Set<string>
): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base,
    base.replace(/\.jsx?$/, ".ts"),
    base.replace(/\.jsx?$/, ".tsx"),
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, "index.ts"),
    resolve(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function extractRelativeSpecifiers(
  absFile: string,
  sourceText: string
): Array<{ specifier: string; isTypeOnly: boolean }> {
  const scriptKind = absFile.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    absFile,
    sourceText,
    ts.ScriptTarget.ESNext,
    true,
    scriptKind
  );
  const refs: Array<{ specifier: string; isTypeOnly: boolean }> = [];

  function visit(node: ts.Node): void {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      let isTypeOnly = false;
      if (clause) {
        if (clause.isTypeOnly) {
          isTypeOnly = true;
        } else if (
          !clause.name &&
          clause.namedBindings &&
          ts.isNamedImports(clause.namedBindings)
        ) {
          isTypeOnly =
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((el) => el.isTypeOnly);
        }
      }
      refs.push({ specifier: node.moduleSpecifier.text, isTypeOnly });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      let isTypeOnly = node.isTypeOnly;
      if (
        !isTypeOnly &&
        node.exportClause &&
        ts.isNamedExports(node.exportClause)
      ) {
        isTypeOnly =
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((el) => el.isTypeOnly);
      }
      refs.push({ specifier: node.moduleSpecifier.text, isTypeOnly });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      refs.push({ specifier: node.arguments[0].text, isTypeOnly: false });
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return refs;
}

function computeTarjanSccs(
  modules: string[],
  adj: Map<string, Set<string>>
): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  function strongConnect(v: string): void {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of [...(adj.get(v) ?? [])].sort()) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1) {
        sccs.push(component.sort());
      }
    }
  }

  for (const mod of [...modules].sort()) {
    if (!indices.has(mod)) {
      strongConnect(mod);
    }
  }

  return sccs.sort((a, b) => a.join(",").localeCompare(b.join(",")));
}

function enumerateElementaryCycles(
  modules: string[],
  adj: Map<string, Set<string>>
): string[] {
  const sortedModules = [...modules].sort();
  const cycles: string[] = [];

  for (let i = 0; i < sortedModules.length; i++) {
    const start = sortedModules[i];
    const allowed = new Set(sortedModules.slice(i));
    const path = [start];
    const inPath = new Set([start]);

    function dfs(current: string): void {
      for (const next of [...(adj.get(current) ?? [])].sort()) {
        if (next === start) {
          cycles.push(`${path.join(" -> ")} -> ${start}`);
        } else if (allowed.has(next) && !inPath.has(next)) {
          inPath.add(next);
          path.push(next);
          dfs(next);
          path.pop();
          inPath.delete(next);
        }
      }
    }

    dfs(start);
  }

  return cycles.sort();
}

export function scanModuleBoundaries(srcRoot: string): ModuleGraphAnalysis {
  const files = collectTsFiles(srcRoot);
  const knownFiles = new Set(files);
  const moduleSet = new Set<string>();
  const adj = new Map<string, Set<string>>();
  const unresolvedImports: Array<{ fromFile: string; specifier: string }> = [];
  const fileEdges: FileImportEdge[] = [];

  for (const absFile of files) {
    const fromModule = getModuleId(srcRoot, absFile);
    moduleSet.add(fromModule);
    const fromFile = relative(srcRoot, absFile).replaceAll("\\", "/");
    const sourceText = readFileSync(absFile, "utf8");

    for (const ref of extractRelativeSpecifiers(absFile, sourceText)) {
      if (!ref.specifier.startsWith(".")) continue;
      const targetAbs = resolveRelativeSpecifier(
        absFile,
        ref.specifier,
        knownFiles
      );
      if (!targetAbs) {
        unresolvedImports.push({ fromFile, specifier: ref.specifier });
        continue;
      }

      const toFile = relative(srcRoot, targetAbs).replaceAll("\\", "/");
      const toModule = getModuleId(srcRoot, targetAbs);
      moduleSet.add(toModule);

      if (fromModule !== toModule) {
        if (!adj.has(fromModule)) adj.set(fromModule, new Set());
        adj.get(fromModule)!.add(toModule);
      }

      fileEdges.push({
        fromFile,
        toFile,
        fromModule,
        toModule,
        specifier: ref.specifier,
        isTypeOnly: ref.isTypeOnly,
      });
    }
  }

  const modules = [...moduleSet].sort();
  const sccs = computeTarjanSccs(modules, adj);

  const twoCycles: string[] = [];
  for (const [a, targets] of [...adj.entries()].sort((x, y) =>
    x[0].localeCompare(y[0])
  )) {
    for (const b of [...targets].sort()) {
      if (a < b && adj.get(b)?.has(a)) {
        twoCycles.push(`${a} <-> ${b}`);
      }
    }
  }

  const elementaryCycles = enumerateElementaryCycles(modules, adj);

  const sharedOutboundEdges = Array.from(
    new Set(
      fileEdges
        .filter((e) => e.fromModule === "shared" && e.toModule !== "shared")
        .map((e) => `${e.fromFile} -> ${e.toFile}`)
    )
  ).sort();

  const domainBoundaryEdges = Array.from(
    new Set(
      fileEdges
        .filter(
          (e) =>
            e.fromModule === "domain" &&
            (e.toModule === "storage" || e.toModule.startsWith("entrypoints/"))
        )
        .map((e) => `${e.fromFile} -> ${e.toFile}`)
    )
  ).sort();

  const sourcemapInternalBypasses = Array.from(
    new Set(
      fileEdges
        .filter(
          (e) =>
            e.fromModule !== "sourcemap" &&
            e.toFile.startsWith("sourcemap/internal/")
        )
        .map((e) => `${e.fromFile} -> ${e.toFile}`)
    )
  ).sort();

  return {
    modules,
    unresolvedImports,
    fileEdges,
    sccs,
    twoCycles,
    elementaryCycles,
    sharedOutboundEdges,
    domainBoundaryEdges,
    sourcemapInternalBypasses,
  };
}

export function evaluateModuleBoundaries(
  analysis: ModuleGraphAnalysis,
  baseline: BaselinePolicy
): BoundaryViolations {
  const sccKey = (scc: string[]) => scc.join(",");
  const baselineSccKeys = new Set(baseline.sccs.map(sccKey));
  const actualSccKeys = new Set(analysis.sccs.map(sccKey));

  const baselineTwoSet = new Set(baseline.twoCycles);
  const actualTwoSet = new Set(analysis.twoCycles);

  const baselineCycleSet = new Set(baseline.elementaryCycles);
  const actualCycleSet = new Set(analysis.elementaryCycles);

  const baselineSharedSet = new Set(baseline.sharedOutboundEdges);
  const baselineDomainSet = new Set(baseline.domainBoundaryEdges);

  return {
    unresolvedImports: analysis.unresolvedImports,
    unexpectedSccs: analysis.sccs.filter(
      (scc) => !baselineSccKeys.has(sccKey(scc))
    ),
    missingBaselineSccs: baseline.sccs.filter(
      (scc) => !actualSccKeys.has(sccKey(scc))
    ),
    unexpectedTwoCycles: analysis.twoCycles.filter(
      (c) => !baselineTwoSet.has(c)
    ),
    missingBaselineTwoCycles: baseline.twoCycles.filter(
      (c) => !actualTwoSet.has(c)
    ),
    unexpectedElementaryCycles: analysis.elementaryCycles.filter(
      (c) => !baselineCycleSet.has(c)
    ),
    missingBaselineElementaryCycles: baseline.elementaryCycles.filter(
      (c) => !actualCycleSet.has(c)
    ),
    unexpectedSharedEdges: analysis.sharedOutboundEdges.filter(
      (e) => !baselineSharedSet.has(e)
    ),
    unexpectedDomainEdges: analysis.domainBoundaryEdges.filter(
      (e) => !baselineDomainSet.has(e)
    ),
    sourcemapInternalBypasses: analysis.sourcemapInternalBypasses,
  };
}

function writeSyntheticFixture(files: Record<string, string>): {
  root: string;
  cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), "bug-lens-arch-guard-"));
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = resolve(root, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("Architecture Guard: src/ 模块边界与只减不增基线守卫", () => {
  test("真实 src/ 目录精确命中冻结基线环路与跨层白名单，0 新增违例且 0 sourcemap/internal 穿透", () => {
    const srcRoot = resolve(import.meta.dirname, "../../src");
    const analysis = scanModuleBoundaries(srcRoot);
    const report = evaluateModuleBoundaries(analysis, FROZEN_BASELINE);

    assert.deepEqual(
      report.unresolvedImports,
      [],
      "所有 src/ 相对导入均应成功解析到实际文件"
    );

    // Phase B 已合并旧预览组件目录至 preview，验证 preview 不再参与任何跨模块环
    assert.ok(
      analysis.modules.includes("preview") &&
        analysis.modules.includes("options") &&
        analysis.modules.includes("popup"),
      "Phase B 目标模块目录必须存在"
    );
    assert.equal(
      analysis.sccs.some((scc) => scc.includes("preview")),
      false,
      "Phase B 合并后 preview 不得再出现在任何模块级循环中"
    );

    // 精确命中基线（防解析器失效导致的假绿）
    assert.deepEqual(report.missingBaselineSccs, []);
    assert.deepEqual(report.missingBaselineTwoCycles, []);
    assert.deepEqual(report.missingBaselineElementaryCycles, []);

    // 严格阻断新增环、新增跨层边与 sourcemap/internal 穿透
    assert.deepEqual(report.unexpectedSccs, []);
    assert.deepEqual(report.unexpectedTwoCycles, []);
    assert.deepEqual(report.unexpectedElementaryCycles, []);
    assert.deepEqual(report.unexpectedSharedEdges, []);
    assert.deepEqual(report.unexpectedDomainEdges, []);
    assert.deepEqual(report.sourcemapInternalBypasses, []);
  });

  test("反证自测 1：干净分层合成图应 0 违例通过，且允许经由 sourcemap/index.ts 导入", () => {
    const fixture = writeSyntheticFixture({
      "shared/protocol.ts": "export type Id = string;\n",
      "domain/session.ts":
        'import type { Id } from "../shared/protocol";\nexport type S = Id;\n',
      "sourcemap/internal/engine.ts": "export const engine = 1;\n",
      "sourcemap/index.ts": 'export { engine } from "./internal/engine.js";\n',
      "preview/view.tsx":
        'import { engine } from "../sourcemap";\nimport type { S } from "../domain/session";\nexport const v = engine;\nexport type V = S;\n',
    });
    try {
      const emptyBaseline: BaselinePolicy = {
        sccs: [],
        twoCycles: [],
        elementaryCycles: [],
        sharedOutboundEdges: [],
        domainBoundaryEdges: [],
      };
      const analysis = scanModuleBoundaries(fixture.root);
      const report = evaluateModuleBoundaries(analysis, emptyBaseline);
      assert.deepEqual(report.unresolvedImports, []);
      assert.deepEqual(report.unexpectedSccs, []);
      assert.deepEqual(report.unexpectedSharedEdges, []);
      assert.deepEqual(report.unexpectedDomainEdges, []);
      assert.deepEqual(report.sourcemapInternalBypasses, []);
    } finally {
      fixture.cleanup();
    }
  });

  test("反证自测 2：能够真实捕获模拟新增的模块级循环依赖（含存量 SCC 内新增环边）", () => {
    const fixture = writeSyntheticFixture({
      "popup/a.ts": 'import { b } from "../options/b";\nexport const a = b;\n',
      "options/b.ts":
        'import { a } from "../popup/a";\nexport const b = 1;\nexport const ref = a;\n',
      "shared/s.ts": 'import { d } from "../domain/d";\nexport const s = d;\n',
      "domain/d.ts":
        'import { s } from "../shared/s";\nexport const d = 1;\nexport const ref = s;\n',
      "export/e.ts":
        'import { st } from "../storage/st";\nexport const e = st;\n',
      "storage/st.ts":
        'import { e } from "../export/e";\nexport const st = 1;\nexport const ref = e;\n',
    });
    try {
      const partialBaseline: BaselinePolicy = {
        sccs: [["domain", "shared"]],
        twoCycles: ["domain <-> shared"],
        elementaryCycles: ["domain -> shared -> domain"],
        sharedOutboundEdges: ["shared/s.ts -> domain/d.ts"],
        domainBoundaryEdges: [],
      };
      const analysis = scanModuleBoundaries(fixture.root);
      const report = evaluateModuleBoundaries(analysis, partialBaseline);

      assert.deepEqual(report.unexpectedSccs, [
        ["export", "storage"],
        ["options", "popup"],
      ]);
      assert.deepEqual(report.unexpectedTwoCycles, [
        "export <-> storage",
        "options <-> popup",
      ]);
      assert.deepEqual(report.unexpectedElementaryCycles, [
        "export -> storage -> export",
        "options -> popup -> options",
      ]);
    } finally {
      fixture.cleanup();
    }
  });

  test("反证自测 3：能够真实捕获模拟的 shared -> popup 向上引用与 domain -> storage 越层违例", () => {
    const fixture = writeSyntheticFixture({
      "popup/PopupApp.tsx": "export const PopupApp = () => null;\n",
      "shared/bad-helper.ts":
        'import { PopupApp } from "../popup/PopupApp";\nexport const bad = PopupApp;\n',
      "storage/db.ts": "export const db = {};\n",
      "domain/bad-domain.ts":
        'import { db } from "../storage/db";\nexport const badDb = db;\n',
    });
    try {
      const analysis = scanModuleBoundaries(fixture.root);
      const report = evaluateModuleBoundaries(analysis, {
        sccs: [],
        twoCycles: [],
        elementaryCycles: [],
        sharedOutboundEdges: [],
        domainBoundaryEdges: [],
      });

      assert.deepEqual(report.unexpectedSharedEdges, [
        "shared/bad-helper.ts -> popup/PopupApp.tsx",
      ]);
      assert.deepEqual(report.unexpectedDomainEdges, [
        "domain/bad-domain.ts -> storage/db.ts",
      ]);
    } finally {
      fixture.cleanup();
    }
  });

  test("反证自测 4：能够真实捕获模拟的 sourcemap/internal/* 绕过导入（含 .js 映射与 import type）", () => {
    const fixture = writeSyntheticFixture({
      "sourcemap/internal/trace-mapping-engine.ts":
        "export type Mapped = { line: number };\nexport const map = 1;\n",
      "sourcemap/index.ts":
        'export { map } from "./internal/trace-mapping-engine.js";\n',
      "preview/bypass-value.ts":
        'import { map } from "../sourcemap/internal/trace-mapping-engine.js";\nexport const x = map;\n',
      "export/bypass-type.ts":
        'import type { Mapped } from "../sourcemap/internal/trace-mapping-engine";\nexport type Y = Mapped;\n',
    });
    try {
      const analysis = scanModuleBoundaries(fixture.root);
      const report = evaluateModuleBoundaries(analysis, {
        sccs: [],
        twoCycles: [],
        elementaryCycles: [],
        sharedOutboundEdges: [],
        domainBoundaryEdges: [],
      });

      assert.deepEqual(report.sourcemapInternalBypasses, [
        "export/bypass-type.ts -> sourcemap/internal/trace-mapping-engine.ts",
        "preview/bypass-value.ts -> sourcemap/internal/trace-mapping-engine.ts",
      ]);
    } finally {
      fixture.cleanup();
    }
  });
});
