import type { AST, ObjectExpression, Property, SimpleCallExpression } from "svelte-ast";
import { getPropertyName, isIdentifier, isObjectExpression } from "../ast-guards";
import type { DeprecatedValue, JsDocPassthroughTag, SlotProps, SlotPropValue, SourceRange } from "../model";
import { resolveMemberExpressionType } from "./bindings";
import type { ParserContext } from "./context";
import { recordDiagnostic } from "./diagnostics";
import {
  componentDetailTypeSource,
  deriveLiteralDetailType,
  detailNamesBoundInNestedScope,
  literalTypeText,
} from "./events";
import { parseObjectTypeLiteralMembers } from "./object-type-literal";
import { castType, literalType, resolveConstInitializer } from "./props";
import { isBoundInNestedScope } from "./scopes";
import { sourceRangeFromNode } from "./source-position";
import { findVariableTypeAndDescription } from "./variable-jsdoc";

export const DEFAULT_SLOT_NAME = null;

// compat: `default` keys the default slot, as in Svelte.
export function slotKey(slot_name: string | undefined) {
  return !slot_name || slot_name === "default" ? DEFAULT_SLOT_NAME : slot_name;
}

export function slotPropValueFromExpression(ctx: ParserContext, expression: Property["value"]): SlotPropValue {
  const cast = castType(ctx, expression);
  if (cast) return { value: cast, replace: false };
  switch (expression.type) {
    case "Identifier":
      if (isBoundInNestedScope(ctx, expression.name)) return { value: undefined, replace: false };
      // Typed from the prop it names, if any, once props are known.
      return { value: expression.name, replace: true };
    case "Literal":
      return {
        value: literalTypeText(expression),
        replace: false,
      };
    case "MemberExpression":
      return { value: resolveMemberExpressionType(ctx, expression), replace: false };
    case "ObjectExpression":
    case "ArrayExpression": {
      const source = componentDetailTypeSource(ctx, detailNamesBoundInNestedScope(ctx, expression));
      return {
        value: literalType(expression, "literal", ctx) ?? deriveLiteralDetailType(source, expression),
        replace: false,
      };
    }
    case "TemplateLiteral":
      return { value: literalType(expression, "literal") ?? "string", replace: false };
    case "ArrayPattern":
    case "ArrowFunctionExpression":
    case "AssignmentExpression":
    case "AssignmentPattern":
    case "AwaitExpression":
    case "BinaryExpression":
    case "CallExpression":
    case "ChainExpression":
    case "ClassExpression":
    case "ConditionalExpression":
    case "FunctionExpression":
    case "ImportExpression":
    case "LogicalExpression":
    case "MetaProperty":
    case "NewExpression":
    case "ObjectPattern":
    case "RestElement":
    case "SequenceExpression":
    case "TaggedTemplateExpression":
    case "ThisExpression":
    case "TSAsExpression":
    case "TSInstantiationExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
    case "TSTypeCastExpression":
    case "UnaryExpression":
    case "UpdateExpression":
    case "YieldExpression":
      break;
  }
  return { value: undefined, replace: false };
}

// `null` when neither the object literal nor an object-type annotation
// resolves, so the caller widens to `Record<string, any>`.
function resolveSlotSpreadShape(ctx: ParserContext, argument: unknown, documented: boolean): SlotProps | null {
  if (!isIdentifier(argument)) return null;

  const initializer = resolveConstInitializer(ctx, argument.name);
  if (isObjectExpression(initializer)) {
    return buildSlotPropsFromObjectExpression(ctx, initializer, documented).slot_props;
  }

  const varInfo = findVariableTypeAndDescription(ctx, argument.name);
  if (!varInfo) return null;

  const members = parseObjectTypeLiteralMembers(varInfo.type);
  if (!members) return null;

  const slot_props: SlotProps = {};
  for (const member of members) {
    slot_props[member.name] = { value: member.type, replace: false, ...(member.optional ? { optional: true } : {}) };
  }
  return slot_props;
}

// `false` when the spread can't be resolved, reported unless a
// `@slot`/`@snippet` tag documents the slot, whose type is used instead.
export function mergeSlotPropsSpread(
  ctx: ParserContext,
  slot_props: SlotProps,
  argument: unknown,
  node: { start: number; end: number },
  documented: boolean,
): boolean {
  const merged = resolveSlotSpreadShape(ctx, argument, documented);
  if (merged) {
    for (const [name, { optional, ...value }] of Object.entries(merged)) {
      slot_props[name] = optional && !(name in slot_props) ? { ...value, optional } : value;
    }
    return true;
  }
  if (documented) return false;
  recordDiagnostic(
    ctx,
    "spread-unresolved",
    "slot_props",
    'Slot props spread a value sveld can\'t resolve; its shape is widened to "Record<string, any>".',
    sourceRangeFromNode(ctx, node),
  );
  return false;
}

export function buildSlotPropsFromObjectExpression(
  ctx: ParserContext,
  expression: ObjectExpression,
  documented: boolean,
): { slot_props: SlotProps; hasUnresolvedSpread: boolean } {
  const slot_props: SlotProps = {};
  let hasUnresolvedSpread = false;

  for (const property of expression.properties) {
    if (property.type === "SpreadElement") {
      if (!mergeSlotPropsSpread(ctx, slot_props, property.argument, property, documented)) {
        hasUnresolvedSpread = true;
      }
      continue;
    }

    if (property.type !== "Property" || property.computed) continue;

    const propName = getPropertyName(property.key);
    if (!propName) continue;
    slot_props[propName] = slotPropValueFromExpression(ctx, property.value);
  }

  return { slot_props, hasUnresolvedSpread };
}

function resolveRenderTagPropReference(
  ctx: ParserContext,
  callee: SimpleCallExpression["callee"],
): { publicName: string; trackingName: string } | null {
  if (callee.type === "Identifier") {
    const publicName = ctx.propLocalToPublicName.get(callee.name);
    return publicName ? { publicName, trackingName: callee.name } : null;
  }

  if (callee.type !== "MemberExpression") return null;
  if (callee.object.type !== "Identifier" || !ctx.wholePropsLocals.has(callee.object.name)) return null;

  const { property } = callee;
  let publicName: string | undefined;
  if (!callee.computed && property.type === "Identifier") {
    publicName = property.name;
  } else if (property.type === "Literal" && property.value != null) {
    publicName = String(property.value);
  }

  return publicName ? { publicName, trackingName: publicName } : null;
}

export function renderTagCall(expression: AST.RenderTag["expression"]) {
  return expression.type === "ChainExpression" ? expression.expression : expression;
}

export function extractRenderTagInfo(ctx: ParserContext, expression: AST.RenderTag["expression"]) {
  const call = renderTagCall(expression);
  const propReference = resolveRenderTagPropReference(ctx, call.callee);
  return propReference && { ...propReference, arguments: call.arguments };
}

export function addSlot(
  ctx: ParserContext,
  {
    slot_name,
    slot_props,
    slot_props_unresolved_spread,
    slot_fallback,
    slot_description,
    slot_deprecated,
    slot_tags,
    slot_internal,
    source,
  }: {
    slot_name?: string;
    slot_props: string | SlotProps;
    slot_props_unresolved_spread?: boolean;
    slot_fallback?: string;
    slot_description?: string;
    slot_deprecated?: DeprecatedValue;
    slot_tags?: JsDocPassthroughTag[];
    slot_internal?: boolean;
    source?: SourceRange;
  },
) {
  const name = slotKey(slot_name);
  const existing = ctx.slots.get(name);
  // What an earlier `addSlot` for this slot recorded wins, except the
  // fallback and source.
  ctx.slots.set(name, {
    name,
    default: existing?.default ?? name === DEFAULT_SLOT_NAME,
    fallback: slot_fallback || undefined,
    slot_props: existing?.slot_props ?? slot_props,
    slot_props_unresolved_spread: existing?.slot_props_unresolved_spread || slot_props_unresolved_spread,
    description: existing?.description || slot_description?.trim() || undefined,
    deprecated: existing?.deprecated ?? slot_deprecated,
    tags: existing?.tags || slot_tags,
    ...(existing?.internal || slot_internal ? { internal: true as const } : {}),
    source: source || existing?.source,
  });
}
