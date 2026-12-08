import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import type { SourceMappedLocation } from "../../shared/protocol.js";
import {
  normalizeSourcePath,
  extractSnippetFromLines,
} from "./source-snippet-slicer.js";

export interface QueryLocation {
  line: number; // 1-indexed line
  column?: number; // 1-indexed column (optional)
}

export class TraceMappingEngine {
  private tracer: TraceMap;
  private sourceIndexByName = new Map<string, number>();
  private sourceLinesCache = new Map<number, string[]>();

  constructor(sourceMapJsonOrString: any) {
    this.tracer = new TraceMap(
      typeof sourceMapJsonOrString === "string"
        ? JSON.parse(sourceMapJsonOrString)
        : sourceMapJsonOrString
    );
    if (this.tracer.sources) {
      for (let i = 0; i < this.tracer.sources.length; i++) {
        const src = this.tracer.sources[i];
        if (src && !this.sourceIndexByName.has(src)) {
          this.sourceIndexByName.set(src, i);
        }
      }
    }
  }

  public resolve(
    compiledLine: number,
    compiledColumn = 1,
    snippetLinesBefore = 5,
    snippetLinesAfter = 5
  ): SourceMappedLocation {
    try {
      if (compiledLine < 1) {
        return { resolved: false, failureReason: "NO_MAPPING" };
      }

      // @jridgewell/trace-mapping accepts 1-indexed line, 0-indexed column
      const pos = originalPositionFor(this.tracer, {
        line: compiledLine,
        column: Math.max(0, compiledColumn - 1),
      });

      if (!pos || !pos.source || pos.line == null) {
        return { resolved: false, failureReason: "NO_MAPPING" };
      }

      const cleanFile = normalizeSourcePath(pos.source);
      const originalLine = pos.line;
      const originalColumn = pos.column != null ? pos.column + 1 : undefined;
      const originalFunctionName = pos.name || undefined;

      let sourceLines: string[] | undefined;
      if (this.tracer.sourcesContent) {
        const sourceIndex = this.sourceIndexByName.get(pos.source);
        if (sourceIndex !== undefined) {
          sourceLines = this.sourceLinesCache.get(sourceIndex);
          if (!sourceLines) {
            const raw = this.tracer.sourcesContent[sourceIndex];
            if (raw) {
              sourceLines = raw.split(/\r?\n/);
              this.sourceLinesCache.set(sourceIndex, sourceLines);
            }
          }
        }
      }

      const sourceSnippet = sourceLines
        ? extractSnippetFromLines(
            sourceLines,
            originalLine,
            cleanFile,
            originalColumn,
            snippetLinesBefore,
            snippetLinesAfter
          )
        : undefined;

      return {
        resolved: true,
        originalFile: cleanFile,
        originalLine,
        originalColumn,
        originalFunctionName,
        sourceSnippet,
      };
    } catch {
      return { resolved: false, failureReason: "INVALID_MAP" };
    }
  }
}
