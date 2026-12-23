import type {
  CallExpression,
  Expression,
  Identifier,
  Literal,
  MemberExpression,
  NewExpression,
  ObjectExpression,
  Property,
  TypeNode,
} from "svelte-ast";

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isLiteral(node: unknown): node is Literal {
  return isObject(node) && node.type === "Literal";
}

export function isIdentifier(node: unknown): node is Identifier {
  return isObject(node) && node.type === "Identifier" && typeof node.name === "string";
}

export function isMemberExpression(node: unknown): node is MemberExpression {
  return isObject(node) && node.type === "MemberExpression";
}

export function isObjectExpression(node: unknown): node is ObjectExpression {
  return isObject(node) && node.type === "ObjectExpression" && Array.isArray(node.properties);
}

function isCallExpression(node: unknown): node is CallExpression {
  return isObject(node) && node.type === "CallExpression";
}

/** `$state` or `$state.deep`, for a callee written either way. */
export function getRuneName(callee: unknown): string | undefined {
  if (isIdentifier(callee)) return callee.name;
  if (!isMemberExpression(callee) || callee.computed) return undefined;
  if (!isIdentifier(callee.object) || !isIdentifier(callee.property)) return undefined;
  return `${callee.object.name}.${callee.property.name}`;
}

export function isCallExpressionNamed(node: unknown, calleeName: string): node is CallExpression {
  return isCallExpression(node) && isIdentifier(node.callee) && node.callee.name === calleeName;
}

export function unwrapTypeCastExpression<T extends Expression | null | undefined>(node: T): T | Expression {
  return node?.type === "TSAsExpression" || node?.type === "TSSatisfiesExpression"
    ? unwrapTypeCastExpression(node.expression)
    : node;
}

export function getTypeCastAnnotation(node: Expression | null | undefined): TypeNode | undefined {
  return node?.type === "TSAsExpression" || node?.type === "TSSatisfiesExpression" ? node.typeAnnotation : undefined;
}

function isNewExpression(node: unknown): node is NewExpression {
  return isObject(node) && node.type === "NewExpression";
}

export function isNewExpressionNamed(node: unknown, calleeName: string): node is NewExpression {
  return isNewExpression(node) && isIdentifier(node.callee) && node.callee.name === calleeName;
}

// Only a literal or a template without interpolation has a value; a number
// is stringified (`1` gives `"1"`), but a `null` literal isn't.
export function resolveStaticStringLiteral(node: unknown): string | null {
  if (isLiteral(node)) return node.value == null ? null : String(node.value);
  if (!isObject(node) || node.type !== "TemplateLiteral" || !Array.isArray(node.quasis)) return null;
  if (node.quasis.length !== 1) return null;
  const quasi: unknown = node.quasis[0];
  if (!isObject(quasi) || !isObject(quasi.value)) return null;
  return typeof quasi.value.cooked === "string" ? quasi.value.cooked : null;
}

export function getPropertyName(node: Property["key"]): string | undefined {
  if (isIdentifier(node)) return node.name;
  if (isLiteral(node)) return node.value == null ? undefined : String(node.value);
  return undefined;
}

// compat: Svelte 5 node types sveld treats as the legacy `InlineComponent`
// and `Element`.
const COMPONENT_LIKE_TYPES = new Set(["Component", "SvelteComponent", "SvelteSelf"]);
const ELEMENT_LIKE_TYPES = new Set(["RegularElement", "SvelteElement"]);

export function isComponentLikeType(type: string): boolean {
  return COMPONENT_LIKE_TYPES.has(type);
}

export function isElementLikeType(type: string): boolean {
  return ELEMENT_LIKE_TYPES.has(type);
}
