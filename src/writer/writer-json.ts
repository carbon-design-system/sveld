import path from "node:path";
import { isObject } from "../ast-guards";
import { info } from "../logger";
import type { EntryExports } from "../parse-entry-exports";
import { formatJsonOutput, normalizeComponentFilePath } from "../path";
import type { ComponentDocs } from "../plugin";
import { buildComponentApiDocument, type ComponentApiDocument } from "./document-model";
import Writer from "./Writer";

/** User-settable `jsonOptions`. */
export interface JsonOptions {
  /**
   * Path (relative to the project root) for the single combined JSON
   * document. Ignored when `outDir` is set.
   * @default "COMPONENT_API.json"
   */
  outFile?: string;
  /**
   * Emit one `<ComponentName>.api.json` file per component into this
   * directory instead of the single combined `outFile`, plus an
   * `exports.json` with the entry exports when `documentExports` is on.
   */
  outDir?: string;
  /**
   * Include `source`/`componentCommentSource` position ranges in the
   * output. These are the bulk of a large component library's
   * `COMPONENT_API.json` (roughly a quarter of the file for a 150+
   * component library); set to `false` to omit them and shrink the file
   * when consumers don't need exact source positions.
   * @default true
   */
  source?: boolean;
}

/** `JsonOptions` plus the fields the caller (`plugin.ts`) always injects. */
export interface WriteJsonOptions extends JsonOptions {
  outFile: string;
  /** Resolved from `entry`. */
  inputDir: string;
  /** Entry-barrel exports when `documentExports` is on. */
  entryExports?: EntryExports;
}

// `EntryExport.source` is a module path string, not a range, so it
// fails this check.
function isSourceRange(value: unknown): value is { start: unknown; end: unknown } {
  return isObject(value) && !Array.isArray(value) && "start" in value && "end" in value;
}

function stripSourceRanges(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripSourceRanges(item));
  }
  if (isObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if ((key === "source" || key === "componentCommentSource") && isSourceRange(item)) continue;
      result[key] = stripSourceRanges(item);
    }
    return result;
  }
  return value;
}

async function writeJsonComponents(components: ComponentDocs, options: WriteJsonOptions, outDir: string) {
  const { components: output, total: _total, ...entry } = buildJsonDocument(components, options);
  const writer = new Writer();
  const write = async (name: string, content: unknown) => {
    const outFile = path.resolve(path.join(outDir, name));
    const wasWritten = await writer.write(outFile, formatJsonOutput(content));
    info(`${wasWritten ? "created" : "unchanged"} "${outFile}".`);
  };

  await Promise.all([
    ...output.map((component) => write(`${component.moduleName}.api.json`, component)),
    ...(entry.exports ? [write("exports.json", entry)] : []),
  ]);
}

// Shared by the file writer, the CLI's `--stdout` mode, and `sveld()`'s
// `document`, so they can't drift.
export function buildJsonDocument(
  components: ComponentDocs,
  options: Pick<WriteJsonOptions, "inputDir" | "entryExports" | "source">,
): ComponentApiDocument {
  const document = buildComponentApiDocument(components, { entryExports: options.entryExports });
  const output: ComponentApiDocument = {
    ...document,
    // Resolvable from `cwd`. JSON-only: the other writers need the
    // relative `filePath`.
    components: document.components.map((component) => ({
      ...component,
      filePath: normalizeComponentFilePath(component.filePath, options.inputDir),
    })),
  };
  if (options.source !== false) return output;
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the copy drops only optional source-range fields, so it keeps the document shape
  return stripSourceRanges(output) as ComponentApiDocument;
}

export function renderJsonDocument(
  components: ComponentDocs,
  options: Pick<WriteJsonOptions, "inputDir" | "entryExports" | "source">,
): string {
  return formatJsonOutput(buildJsonDocument(components, options));
}

export default async function writeJson(components: ComponentDocs, options: WriteJsonOptions) {
  if (options.outDir) {
    await writeJsonComponents(components, options, options.outDir);
    return;
  }

  const wasWritten = await new Writer().write(path.resolve(options.outFile), renderJsonDocument(components, options));
  info(`${wasWritten ? "created" : "unchanged"} "${options.outFile}".`);
}
