import type { Node } from "svelte-ast";
import type { NodeJsDoc } from "../model";
import type { ParserContext } from "./context";
import { readNodeJSDoc } from "./jsdoc";
import { type FunctionDeclarationLike, readFunctionDeclarationParts } from "./type-resolution";

// A `@param` with no `{type}` takes the type and optionality its function
// declares, else `any`.
export function processNodeJSDoc(ctx: ParserContext, node: Node | null | undefined): NodeJsDoc | undefined {
  const jsdoc = readNodeJSDoc(ctx, node);
  if (!jsdoc?.params?.some((param) => param.type === "")) return jsdoc;

  const fn = documentedFunction(node);
  const declared = new Map(
    (fn ? readFunctionDeclarationParts(ctx, fn).params : []).map((param) => [param.name, param]),
  );
  const params = jsdoc.params.map((param) => {
    if (param.type !== "") return param;
    const own = declared.get(param.name);
    if (own?.rest) return { ...param, name: `...${param.name}`, type: own.type ?? "any[]" };
    return { ...param, type: own?.type ?? "any", optional: param.optional || own?.optional === true };
  });
  return { ...jsdoc, params };
}

// The function a declaration, export or object property holds.
function documentedFunction(node: Node | null | undefined): FunctionDeclarationLike | undefined {
  if (
    node?.type === "FunctionDeclaration" ||
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression"
  ) {
    return node;
  }
  if (node?.type === "ExportNamedDeclaration") return documentedFunction(node.declaration);
  if (node?.type === "VariableDeclaration") return documentedFunction(node.declarations[0].init);
  if (node?.type === "Property") return documentedFunction(node.value);
  return undefined;
}
