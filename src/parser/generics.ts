import type { ComponentGenerics } from "../model";
import { splitTopLevel } from "../type-text";
import type { ParserContext } from "./context";

const LEADING_IDENTIFIER_REGEX = /^[A-Za-z_$][\w$]*/;
const LEADING_TYPE_PARAM_MODIFIERS_REGEX = /^(?:(?:const|in|out)\s+)+/;

// Must give the same `[names, constraints]` tuple the
// `@generics`/`@template` tags produce.
export function parseGenericsAttribute(value: string): ComponentGenerics {
  const constraints = splitTopLevel(value, ",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (constraints.length === 0) return null;

  const names = constraints.map(
    (constraint) =>
      constraint.replace(LEADING_TYPE_PARAM_MODIFIERS_REGEX, "").match(LEADING_IDENTIFIER_REGEX)?.[0] ?? constraint,
  );

  return [names.join(", "), constraints.join(", ")];
}

export function accumulateGeneric(ctx: ParserContext, name: string, constraint: string): void {
  if (ctx.generics) {
    ctx.generics = [`${ctx.generics[0]}, ${name}`, `${ctx.generics[1]}, ${constraint}`];
  } else {
    ctx.generics = [name, constraint];
  }
}
