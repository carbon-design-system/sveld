import type { FunctionDeclaration, Program, VariableDeclaration } from "svelte-ast";
import { getPropByLocalOrPublic, type ParserContext } from "./context";
import { recordSveldIgnore } from "./diagnostics";
import {
  aliasType,
  findAdjacentJSDocComment,
  getCommentTags,
  isComponentLevelBlock,
  parseCommentText,
  typeTagDescription,
} from "./jsdoc";
import { processNodeJSDoc } from "./node-jsdoc";
import { functionDeclarationInScope, isBoundInNestedScope, variableDeclarationsInScope } from "./scopes";
import { trackAdditionalTypeDependencyNode } from "./type-resolution";

interface TopLevelDeclaration {
  name: string;
  /** The declaration, or its `export` statement, which holds its comments. */
  statement: Program["body"][number];
}

function collectTopLevelDeclarations(body: Program["body"], into: TopLevelDeclaration[]): void {
  for (const statement of body) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "FunctionDeclaration") {
      if (declaration.id?.name) into.push({ name: declaration.id.name, statement });
    } else if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier" && declarator.id.name)
          into.push({ name: declarator.id.name, statement });
      }
    }
  }
}

// A block without `@type` is still recorded, since a TS-annotated
// variable still uses its docs.
function buildVariableJsDocTable(ctx: ParserContext): NonNullable<ParserContext["variableInfoCache"]> {
  const table: NonNullable<ParserContext["variableInfoCache"]> = new Map();
  if (!ctx.source) return table;

  const allDeclarations: TopLevelDeclaration[] = [];
  for (const script of [ctx.parsed?.module, ctx.parsed?.instance]) {
    if (script) collectTopLevelDeclarations(script.content.body, allDeclarations);
  }

  for (const { name, statement } of allDeclarations) {
    const comment = findAdjacentJSDocComment(ctx, statement.leadingComments, statement.start);
    if (!comment) continue;

    const parsed = parseCommentText(ctx, ctx.source.slice(comment.start, comment.end));
    if (isComponentLevelBlock(parsed)) continue;
    const { type: typeTag, description, ignore: ignoreCodes, internal } = getCommentTags(parsed);
    if (ignoreCodes.length > 0) recordSveldIgnore(ctx, "context-any-type", name, ignoreCodes);
    if (!typeTag && !description && !internal) continue;

    table.set(name, {
      type: typeTag ? aliasType(typeTag.type) : undefined,
      description: description || (typeTag && typeTagDescription(typeTag)),
      internal: internal || undefined,
    });
  }

  return table;
}

function variableJsDocEntry(ctx: ParserContext, varName: string) {
  if (isBoundInNestedScope(ctx, varName)) return undefined;
  ctx.variableInfoCache ??= buildVariableJsDocTable(ctx);
  return ctx.variableInfoCache.get(varName);
}

export function findVariableTypeAndDescription(
  ctx: ParserContext,
  varName: string,
): { type: string; description?: string; internal?: boolean } | null {
  if (isBoundInNestedScope(ctx, varName)) return null;

  const prop = getPropByLocalOrPublic(ctx, varName);
  if (prop?.type) return { type: prop.type, description: prop.description, internal: prop.internal };

  const cached = variableJsDocEntry(ctx, varName);

  const explicitType = ctx.explicitVariableTypesByName.get(varName)?.type;
  if (explicitType) return { type: explicitType, description: cached?.description, internal: cached?.internal };

  // A JSDoc block without `@type` only types a TS-annotated
  // variable (above).
  if (!cached?.type) return null;
  return { type: cached.type, description: cached.description, internal: cached.internal };
}

// For a type that ends up in generated output (a context, an event
// detail), so its TS annotation's dependencies reach the `.d.ts`.
export function findTrackedVariableType(ctx: ParserContext, name: string) {
  const varInfo = findVariableTypeAndDescription(ctx, name);
  const explicit = ctx.explicitVariableTypesByName.get(name);
  if (explicit && varInfo?.type === explicit.type) trackAdditionalTypeDependencyNode(ctx, explicit.node);
  return varInfo;
}

export function findVariableJsDoc(ctx: ParserContext, varName: string): { description?: string; internal?: boolean } {
  const cached = variableJsDocEntry(ctx, varName);
  return {
    ...(cached?.description ? { description: cached.description } : {}),
    ...(cached?.internal ? { internal: true } : {}),
  };
}

export function resolveLocalVarJSDoc(ctx: ParserContext, name: string) {
  for (const decl of variableDeclarationsInScope(ctx, name)) {
    if (decl.declarations.some((declarator) => declarator.id.type === "Identifier" && declarator.id.name === name)) {
      return declarationJSDoc(ctx, decl);
    }
  }
  const funcDecl = functionDeclarationInScope(ctx, name);
  return funcDecl && declarationJSDoc(ctx, funcDecl);
}

// When exported, the JSDoc sits on the `export` statement instead of
// the declaration.
function declarationJSDoc(ctx: ParserContext, declaration: VariableDeclaration | FunctionDeclaration) {
  const own = processNodeJSDoc(ctx, declaration);
  if (own) return own;
  for (const script of [ctx.parsed?.instance, ctx.parsed?.module]) {
    for (const statement of script?.content.body ?? []) {
      if (statement.type === "ExportNamedDeclaration" && statement.declaration === declaration) {
        return processNodeJSDoc(ctx, statement);
      }
    }
  }
  return undefined;
}
