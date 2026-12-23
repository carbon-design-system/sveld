import { type Identifier, parseModule, type StringLiteral } from "svelte-ast";
import { formatParseError } from "./parse-error";

/**
 * The module statements a component barrel is read for, in source order.
 * Plain data, unlike the AST they come from, so the parse cache can
 * store them.
 */
export type BarrelStatement =
  | { kind: "default"; id: string }
  | { kind: "star"; source: string }
  | { kind: "named"; source?: string; specifiers: Array<{ exported: string; local: string }> }
  | { kind: "import"; source: string; local: string; imported?: string };

function moduleExportName(node: Identifier | StringLiteral): string {
  return node.type === "Identifier" ? node.name : node.value;
}

/** Plain JavaScript; TypeScript syntax throws. */
export function parseBarrelStatements(source: string): BarrelStatement[] {
  let body: ReturnType<typeof parseModule>["body"];
  try {
    ({ body } = parseModule(source));
  } catch (error) {
    throw new Error(formatParseError(error), { cause: error });
  }

  const statements: BarrelStatement[] = [];
  for (const node of body) {
    if (node.type === "ExportDefaultDeclaration") {
      // `export default Button`; an anonymous default isn't a component.
      if (node.declaration.type === "Identifier") statements.push({ kind: "default", id: node.declaration.name });
    } else if (node.type === "ExportAllDeclaration") {
      statements.push({ kind: "star", source: node.source.value });
    } else if (node.type === "ExportNamedDeclaration") {
      const from = node.source?.value;
      const specifiers = node.specifiers.map((specifier) => ({
        exported: moduleExportName(specifier.exported),
        local: moduleExportName(specifier.local),
      }));
      if (from !== undefined) statements.push({ kind: "named", source: from, specifiers });
      else if (specifiers.length > 0) statements.push({ kind: "named", specifiers });
    } else if (node.type === "ImportDeclaration") {
      // Only the first specifier is read, since `import "./styles.css"`
      // binds nothing.
      const first = node.specifiers[0];
      if (!first) continue;
      statements.push({
        kind: "import",
        source: node.source.value,
        local: first.local.name,
        ...(first.type === "ImportSpecifier" ? { imported: moduleExportName(first.imported) } : {}),
      });
    }
  }
  return statements;
}
