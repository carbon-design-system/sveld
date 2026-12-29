import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Identifier, Program, StringLiteral } from "svelte-ast";
import { asRelativeSourcePath, type RelativeSourcePath } from "./brands";
import { ModuleGraph } from "./module-graph";
import { normalizeSeparators, SVELTE_EXT_REGEX } from "./path";
import { UnresolvedModuleError } from "./resolve-alias";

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

type ParsedExport = ParsedExports[string];

interface ModuleExports {
  entries: Map<string, ParsedExport>;
  /**
   * Names only an `export default name` gives, so not names another module
   * can import, nor ones an `export *` passes on.
   */
  defaultOnly: Set<string>;
}

function moduleExportName(node: Identifier | StringLiteral): string {
  return node.type === "Identifier" ? node.name : node.value;
}

// `null` when the re-export resolves to no file, so callers warn. Empty,
// so callers record the literal specifier, on an import cycle or when the
// module isn't plain JS, e.g. TypeScript-only.
function resolveBarrelExports(
  graph: ModuleGraph,
  specifier: string,
  fromDir: string,
  resolving: Set<string>,
): { dir: string; entries: ModuleExports["entries"] } | null {
  const targetFile = graph.resolve(specifier, fromDir);
  if (!targetFile) return null;

  const dir = dirname(targetFile);
  if (resolving.has(targetFile)) return { dir, entries: new Map() };

  resolving.add(targetFile);
  try {
    const { entries } = collectExports(readFileSync(targetFile, "utf-8"), dir, graph, resolving, targetFile);
    return { dir, entries };
  } catch {
    return { dir, entries: new Map() };
  } finally {
    resolving.delete(targetFile);
  }
}

// By local name. Imports hoist, so an `export` above its import counts too.
function collectImports(body: Program["body"]): Map<string, { from: string; imported: string }> {
  const imports = new Map<string, { from: string; imported: string }>();
  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    for (const specifier of node.specifiers) {
      let imported = "*";
      if (specifier.type === "ImportSpecifier") imported = moduleExportName(specifier.imported);
      else if (specifier.type === "ImportDefaultSpecifier") imported = "default";
      imports.set(specifier.local.name, { from: node.source.value, imported });
    }
  }
  return imports;
}

// `resolving` holds the files on the current call stack, the entry
// included, so an `export *` cycle stops there. `fromFile` is named when
// an `export *` can't be resolved.
export function parseExports(
  source: string,
  dir: string,
  graph: ModuleGraph = new ModuleGraph(),
  resolving: Set<string> = new Set(),
  fromFile = dir,
): ParsedExports {
  return Object.fromEntries(collectExports(source, dir, graph, resolving, fromFile).entries);
}

function collectExports(
  source: string,
  dir: string,
  graph: ModuleGraph,
  resolving: Set<string>,
  fromFile: string,
): ModuleExports {
  const { body } = graph.parseJavaScript(fromFile, source);
  const imports = collectImports(body);

  const entries: ModuleExports["entries"] = new Map();
  const defaultOnly = new Set<string>();
  // Names an `export *` brought in, which an explicit export replaces.
  const starred = new Set<string>();

  const chains = new Map<string, ReturnType<typeof resolveBarrelExports>>();
  const resolveChain = (from: string) => {
    let chain = chains.get(from);
    if (chain === undefined) {
      chain = resolveBarrelExports(graph, from, dir, resolving);
      chains.set(from, chain);
    }
    return chain;
  };

  // The entry for `export { imported as name } from "from"`.
  const reExport = (name: string, from: string, importedName: string): ParsedExport => {
    const chain = SVELTE_EXT_REGEX.test(from) ? null : resolveChain(from);
    const chained = chain?.entries.get(importedName);
    const isDefault = chained ? chained.default : importedName === "default";
    const imported = chained?.imported ?? importedName;
    return {
      source:
        chain && chained
          ? asRelativeSourcePath(normalizeSeparators(`./${relative(dir, resolve(chain.dir, chained.source))}`))
          : asRelativeSourcePath(graph.aliases.relative(from, dir)),
      default: isDefault,
      ...(!isDefault && imported !== name ? { imported } : {}),
    };
  };

  const addExplicit = (name: string, entry: ParsedExport) => {
    entries.set(name, entry);
    starred.delete(name);
  };

  for (const node of body) {
    if (node.type === "ExportDefaultDeclaration") {
      // `export default Button`; an anonymous default isn't a component, and
      // neither is one declared here.
      if (node.declaration.type !== "Identifier") continue;
      const id = node.declaration.name;
      const binding = imports.get(id);
      if (!binding) continue;

      const existing = starred.has(id) ? undefined : entries.get(id);
      if (existing) {
        existing.default = true;
        existing.mixed = true;
      } else {
        addExplicit(id, { source: reExport(id, binding.from, binding.imported).source, default: true });
        defaultOnly.add(id);
      }
    } else if (node.type === "ExportAllDeclaration") {
      const specifier = node.source.value;

      const file_path = graph.resolve(specifier, dir);

      if (!file_path) {
        const lookup = graph.aliases.lookup(specifier, dir);
        throw new UnresolvedModuleError(
          specifier,
          fromFile,
          lookup.unresolved ? lookup.searched : "no matching file or index found",
        );
      }

      // `export * as ns` is one export, the same as re-exporting `import * as ns`.
      if (node.exported) {
        const name = moduleExportName(node.exported);
        addExplicit(name, reExport(name, specifier, "*"));
        continue;
      }

      if (resolving.has(file_path)) continue;
      resolving.add(file_path);

      const target = collectExports(readFileSync(file_path, "utf-8"), dirname(file_path), graph, resolving, file_path);

      resolving.delete(file_path);

      // Nothing sveld reads came through: a types-only module, declared in a
      // `.d.ts` beside an empty `.js`. The `.d.ts` barrel keeps the statement
      // as written, so TypeScript re-exports the types. A module of only such
      // statements may declare exports of its own, so it's kept whole too.
      if ([...target.entries.values()].every(({ star }) => star) && !SVELTE_EXT_REGEX.test(specifier)) {
        const source = asRelativeSourcePath(normalizeSeparators(specifier));
        entries.set(`*:${specifier}`, { source, default: false, star: true });
        continue;
      }
      for (const [key, { mixed: _mixed, ...value }] of target.entries) {
        // As in ES modules, `export *` never passes on a default export, and
        // an explicit export wins over it.
        if (key === "default" || target.defaultOnly.has(key)) continue;
        if (entries.has(key) && !starred.has(key)) continue;
        // A relative source is relative to the re-exported file's directory,
        // which is the specifier itself only when it names a directory.
        const source = asRelativeSourcePath(
          normalizeSeparators(
            value.source.startsWith(".")
              ? `./${relative(dir, resolve(dirname(file_path), value.source))}`
              : `./${join(specifier, value.source)}`,
          ),
        );
        entries.set(key, { ...value, source });
        starred.add(key);
      }
    } else if (node.type === "ExportNamedDeclaration") {
      const sourceValue = node.source?.value;

      if (sourceValue !== undefined && SVELTE_EXT_REGEX.test(sourceValue)) {
        const lookup = graph.aliases.lookup(sourceValue, dir);
        if (lookup.unresolved) {
          throw new UnresolvedModuleError(sourceValue, fromFile, lookup.searched);
        }
      } else if (sourceValue !== undefined && resolveChain(sourceValue) === null) {
        console.warn(
          `sveld: could not resolve re-exported module "${sourceValue}" from barrel "${dir || "."}"; skipping.`,
        );
        continue;
      }

      for (const specifier of node.specifiers) {
        const local_name = moduleExportName(specifier.local);
        const id = moduleExportName(specifier.exported) || local_name;
        const binding =
          sourceValue === undefined ? imports.get(local_name) : { from: sourceValue, imported: local_name };
        // Declared here, so there's no module to re-export it from.
        if (!binding) continue;

        const existing = entries.get(id);
        if (existing && defaultOnly.delete(id)) existing.mixed = true;
        else addExplicit(id, reExport(id, binding.from, binding.imported));
      }
    }
  }

  return { entries, defaultOnly };
}
