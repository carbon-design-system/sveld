import type { MemberExpression } from "svelte-ast";
import { isObjectTypeLiteral, splitTopLevel } from "../type-text";
import type { ParserContext } from "./context";
import { getPropTypeByLocalOrPublic } from "./context";
import { isBoundInNestedScope } from "./scopes";
import { findVariableTypeAndDescription } from "./variable-jsdoc";

const WORD_CHAR_REGEX = /\w/;
const READONLY_MODIFIER_REGEX = /^readonly\s+/;

export function extractPropertyType(typeStr: string, propName: string): string | undefined {
  if (!isObjectTypeLiteral(typeStr)) return undefined;

  const segments = splitTopLevel(typeStr.trim().slice(1, -1), ";,").map((segment) =>
    segment.trim().replace(READONLY_MODIFIER_REGEX, ""),
  );

  for (const segment of segments) {
    if (!segment.startsWith(propName)) continue;
    const afterName = segment.slice(propName.length);
    // `propName` is only a prefix of this member's name.
    if (WORD_CHAR_REGEX.test(afterName.charAt(0))) continue;
    let rest = afterName.trimStart();
    const optional = rest.startsWith("?");
    if (optional) rest = rest.slice(1).trimStart();
    if (!rest.startsWith(":")) continue;
    // Reading an optional member can give `undefined`, so its type says so.
    const type = rest.slice(1).trim();
    return optional ? `${type} | undefined` : type;
  }

  return undefined;
}

export function resolveMemberExpressionType(ctx: ParserContext, expr: MemberExpression): string | undefined {
  if (expr.computed || expr.object.type !== "Identifier" || expr.property.type !== "Identifier") return undefined;

  const objName = expr.object.name;
  const propName = expr.property.name;
  if (isBoundInNestedScope(ctx, objName)) return undefined;

  if (ctx.wholePropsLocals.has(objName)) {
    return getPropTypeByLocalOrPublic(ctx, propName);
  }

  const objType = getPropTypeByLocalOrPublic(ctx, objName) ?? findVariableTypeAndDescription(ctx, objName)?.type;
  if (!objType) return undefined;

  return extractPropertyType(objType, propName);
}
