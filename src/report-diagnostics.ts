import { realpathSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import {
  filterSpeculativeDiagnostics,
  formatDiagnosticsGithub,
  formatDiagnosticsSummary,
  formatDiagnosticsSummaryJson,
  type SveldDiagnostic,
} from "./diagnostics";
import type { SveldRuntimeOptions } from "./load-config";
import { normalizeSeparators } from "./path";

// Relative to the repository root, since that's where GitHub places an
// annotation. `GITHUB_WORKSPACE` is the root on a runner; elsewhere it's
// the working directory.
function githubFileResolver(input: string): (component: string) => string {
  // Resolved through symlinks on both sides, so a symlinked checkout (macOS
  // `/tmp`) can't turn the relative path into `../../...`.
  const rootDir = realpathSync(statSync(input).isFile() ? dirname(input) : input);
  const workspace = realpathSync(process.env.GITHUB_WORKSPACE || process.cwd());
  return (component) => normalizeSeparators(relative(workspace, resolve(rootDir, component)));
}

// Returns the diagnostics that count under `options`. `input` is the
// resolved entry, which `format: "github"` needs to place annotations.
export function reportDiagnostics(
  found: SveldDiagnostic[],
  options: SveldRuntimeOptions,
  input: string,
): SveldDiagnostic[] {
  const shouldReport = options.reportDiagnostics || options.strict;
  const diagnostics = filterSpeculativeDiagnostics(found, shouldReport);

  if (shouldReport && diagnostics.length > 0) {
    if (options.format === "json") {
      process.stderr.write(formatDiagnosticsSummaryJson(diagnostics));
    } else {
      // The annotations land on the diff; the grouped summary stays in the
      // log, where an annotation shows only its message, not its file.
      if (options.format === "github") {
        const annotations = formatDiagnosticsGithub(diagnostics, githubFileResolver(input));
        if (annotations) console.error(annotations);
      }
      console.error(formatDiagnosticsSummary(diagnostics));
    }
  }

  return diagnostics;
}
