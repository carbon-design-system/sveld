import type { ParsedExports } from "./parse-exports";
import { SVELTE_EXT_REGEX } from "./path";

const IDENTIFIER_REGEX = /^[A-Za-z_$][\w$]*$/;

/** `export { x as "a-b" }` keeps its quotes. */
const exportName = (name: string) => (IDENTIFIER_REGEX.test(name) ? name : JSON.stringify(name));

export function createExports(parsed_exports: ParsedExports): string {
  const groupedBySource = new Map<string, Array<{ id: string; exportee: ParsedExports[string] }>>();
  const exportStatements: string[] = [];

  for (const [id, exportee] of Object.entries(parsed_exports)) {
    // A types-only module passes through as the `export *` it was.
    if (exportee.star) {
      exportStatements.push(`export * from "${exportee.source}";`);
      continue;
    }
    const existing = groupedBySource.get(exportee.source) ?? [];
    existing.push({ id, exportee });
    groupedBySource.set(exportee.source, existing);
  }

  for (const [source, exports] of groupedBySource) {
    const isSvelteFile = SVELTE_EXT_REGEX.test(source);

    // `<script context="module">` exports plus the default component export.
    // Id "default" doesn't count here, since that is an explicit
    // default re-export.
    const hasDefaultExport = exports.some(({ id, exportee }) => id !== "default" && exportee.default);
    const hasNonDefaultExport = exports.some(({ exportee }) => !exportee.default);
    const hasMixedExports = isSvelteFile && hasDefaultExport && hasNonDefaultExport;

    const namedExports: string[] = [];
    const ownStatements: string[] = [];
    const defaultAsExports: string[] = [];

    for (const { id, exportee } of exports) {
      if (id === "default") {
        ownStatements.push(`export { default } from "${source}";`);
        continue;
      }

      if (exportee.imported === "*") {
        ownStatements.push(`export * as ${exportName(id)} from "${source}";`);
      } else if (exportee.default) {
        if (exportee.mixed) {
          ownStatements.push(`export { default as ${exportName(id)} } from "${source}";`);
          ownStatements.push(`export { default } from "${source}";`);
        } else {
          defaultAsExports.push(`default as ${exportName(id)}`);
        }
      } else if (isSvelteFile && !hasMixedExports) {
        defaultAsExports.push(`default as ${exportName(id)}`);
      } else {
        namedExports.push(
          exportee.imported === undefined ? exportName(id) : `${exportName(exportee.imported)} as ${exportName(id)}`,
        );
      }
    }

    const names = [...defaultAsExports, ...namedExports];
    if (names.length > 0) exportStatements.push(`export { ${names.join(", ")} } from "${source}";`);

    // Default and namespace exports can't share a statement with named exports.
    exportStatements.push(...ownStatements);
  }

  return exportStatements.join("\n");
}

export interface TypeExportEntry {
  source: string;
  names: string[];
}

export function createTypeExports(entries: TypeExportEntry[]): string {
  return entries
    .filter((entry) => entry.names.length > 0)
    .map((entry) => `export type { ${entry.names.join(", ")} } from "${entry.source}";`)
    .join("\n");
}

export function convertSvelteExt(filePath: string): string {
  return filePath.replace(SVELTE_EXT_REGEX, ".svelte.d.ts");
}
