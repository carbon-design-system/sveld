import { dirname, join, relative, resolve } from "node:path";
import { asRelativeSourcePath, type RelativeSourcePath } from "./brands";
import { warnAlways } from "./logger";
import { ModuleGraph } from "./module-graph";
import { normalizeSeparators, SVELTE_EXT_REGEX } from "./path";
import { UnresolvedModuleError } from "./resolve-alias";
import { readText } from "./tracked-fs";

export type ParsedExports = Record<
  string,
  {
    source: RelativeSourcePath;
    default: boolean;
    mixed?: boolean;
    /**
     * The export's name in `source` when it differs from its key, as in
     * `export { add as addTab } from "./model.js"`. Absent for a
     * default export.
     */
    imported?: string;
    /**
     * An `export * from` the barrel keeps as written: its target brought no
     * exports sveld reads, so it is a types-only module, a `.d.ts` next to an
     * empty `.js`, that TypeScript resolves on its own. Keyed `*:<source>`.
     */
    star?: true;
  }
>;

// `null` when the re-export resolves to no file, so callers warn. Empty,
// so callers record the literal specifier, on an import cycle or when the
// module isn't plain JS, e.g. TypeScript-only.
function resolveBarrelExports(
  graph: ModuleGraph,
  specifier: string,
  fromDir: string,
  resolving: Set<string>,
): { dir: string; exports: ParsedExports } | null {
  const targetFile = graph.resolve(specifier, fromDir);
  if (!targetFile) return null;

  const dir = dirname(targetFile);
  if (resolving.has(targetFile)) return { dir, exports: {} };

  resolving.add(targetFile);
  try {
    return { dir, exports: readExports(graph, readText(targetFile), dir, resolving, targetFile) };
  } catch {
    return { dir, exports: {} };
  } finally {
    resolving.delete(targetFile);
  }
}

// `resolving` holds absolute paths not to follow `export *` into, such as
// the entry itself, so a self-re-exporting barrel stops there. `fromFile`
// is named when an `export *` can't be resolved.
export function parseExports(
  source: string,
  dir: string,
  graph: ModuleGraph = new ModuleGraph(),
  resolving: Set<string> = new Set(),
  fromFile = dir,
): ParsedExports {
  return readExports(graph, source, dir, resolving, fromFile);
}

// `resolving` is the paths on the current call stack, so `export *` cycles
// break. `fromFile` is only named in a thrown `UnresolvedModuleError`.
function readExports(
  graph: ModuleGraph,
  source: string,
  dir: string,
  resolving: Set<string>,
  fromFile: string,
): ParsedExports {
  const exports_by_identifier: ParsedExports = {};

  for (const statement of graph.barrelStatements(fromFile, source)) {
    if (statement.kind === "default") {
      const { id } = statement;

      if (id in exports_by_identifier) {
        exports_by_identifier[id].default = true;
      } else {
        exports_by_identifier[id] = { source: asRelativeSourcePath(""), default: true };
      }
    } else if (statement.kind === "star") {
      const specifier = statement.source;

      const file_path = graph.resolve(specifier, dir);

      if (!file_path) {
        const lookup = graph.aliases.lookup(specifier, dir);
        throw new UnresolvedModuleError(
          specifier,
          fromFile,
          lookup.unresolved ? lookup.searched : "no matching file or index found",
        );
      }

      if (resolving.has(file_path)) continue;
      resolving.add(file_path);

      const export_file = readText(file_path);
      const exports = readExports(graph, export_file, dirname(file_path), resolving, file_path);

      resolving.delete(file_path);

      const entries = Object.entries(exports);
      // Nothing sveld reads came through: a types-only module, declared in a
      // `.d.ts` beside an empty `.js`. The `.d.ts` barrel keeps the statement
      // as written, so TypeScript re-exports the types.
      if (entries.length === 0 && !SVELTE_EXT_REGEX.test(specifier)) {
        const source = asRelativeSourcePath(normalizeSeparators(specifier));
        exports_by_identifier[`*:${specifier}`] = { source, default: false, star: true };
      }
      for (const [key, value] of entries) {
        // A relative source is relative to the re-exported file's directory,
        // which is the specifier itself only when it names a directory.
        const source = asRelativeSourcePath(
          normalizeSeparators(
            value.source.startsWith(".")
              ? `./${relative(dir, resolve(dirname(file_path), value.source))}`
              : `./${join(specifier, value.source)}`,
          ),
        );
        exports_by_identifier[key] = { ...value, source };
      }
    } else if (statement.kind === "named") {
      const sourceValue = statement.source;
      const isSvelteSource = sourceValue !== undefined && SVELTE_EXT_REGEX.test(sourceValue);

      if (isSvelteSource) {
        const lookup = graph.aliases.lookup(sourceValue, dir);
        if (lookup.unresolved) {
          throw new UnresolvedModuleError(sourceValue, fromFile, lookup.searched);
        }
      }

      const isBarrelChain = sourceValue !== undefined && !isSvelteSource;
      const chain = isBarrelChain ? resolveBarrelExports(graph, sourceValue, dir, resolving) : undefined;

      if (chain === null) {
        warnAlways(
          `sveld: could not resolve re-exported module "${sourceValue}" from barrel "${dir || "."}"; skipping.`,
        );
        continue;
      }

      for (const { exported: exported_name, local: local_name } of statement.specifiers) {
        const id = exported_name || local_name;
        const chained = chain?.exports[local_name];
        const source: RelativeSourcePath = chained
          ? asRelativeSourcePath(normalizeSeparators(`./${relative(dir, resolve(chain.dir, chained.source))}`))
          : asRelativeSourcePath(graph.aliases.relative(sourceValue ?? "", dir));
        const isDefault = chained ? chained.default : local_name === "default";
        const imported = chained ? (chained.imported ?? local_name) : local_name;

        if (id in exports_by_identifier) {
          exports_by_identifier[id].mixed = true;

          if (!exports_by_identifier[id].source) {
            exports_by_identifier[id].source = source;
          }
        } else {
          exports_by_identifier[id] = {
            source,
            default: isDefault,
            ...(!isDefault && sourceValue !== undefined && imported !== id ? { imported } : {}),
          };
        }
      }
    } else {
      const id = statement.local;
      const source = asRelativeSourcePath(graph.aliases.relative(statement.source, dir));
      const imported = statement.imported ?? id;

      if (id in exports_by_identifier) {
        if (!exports_by_identifier[id].source) exports_by_identifier[id].source = source;
      } else {
        exports_by_identifier[id] = { source, default: id === "default", ...(imported === id ? {} : { imported }) };
      }
    }
  }

  return exports_by_identifier;
}
