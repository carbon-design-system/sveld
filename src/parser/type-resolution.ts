import {
  type BaseFunction,
  type EntityName,
  parseModule,
  type TSDeclareMethod,
  type TSEnumDeclaration,
  type TSNode,
  type TypeNode,
} from "svelte-ast";
import { SKIP, walk } from "svelte-ast/walk";
import type {
  LocalTypeDeclaration,
  ParsedComponentTypeScriptMetadata,
  PendingCrossFileCandidates,
  TypeImportBinding,
} from "../model";
import type { ParserContext } from "./context";
import { extractJsDocType } from "./jsdoc";
import { sourceAtPos } from "./source-position";
import { compareText } from "./utils";
import { nodeTypeGuard } from "./walk";

const IDENTIFIER_REGEX = /[A-Za-z_$][\w$]*/g;

// Only these type nodes have names `collectReferencedTypeDependencies`
// reads off directly; it walks into any other node.
const isTypeDependencyNode = nodeTypeGuard(["TSInterfaceDeclaration", "TSTypeQuery", "TSTypeReference"]);

export function getTypeReferenceName(typeName: EntityName): string {
  return typeName.type === "Identifier" ? typeName.name : typeName.right.name;
}

// Only the leftmost name (`ns` in `ns.Type`) is imported or declared.
function getTypeDependencyName(typeName: EntityName): string {
  return typeName.type === "Identifier" ? typeName.name : getTypeDependencyName(typeName.left);
}

function getSpanText(ctx: ParserContext, span: { start?: number; end?: number } | undefined, startOffset: number) {
  const start = span?.start;
  const end = span?.end;
  if (start === undefined || end === undefined) return undefined;
  return sourceAtPos(ctx, start + startOffset, end)?.trim();
}

export function getTypeAnnotationText(
  ctx: ParserContext,
  typeAnnotation: { start?: number; end?: number } | undefined,
) {
  return getSpanText(ctx, typeAnnotation, 1);
}

export function getTypeNodeText(ctx: ParserContext, typeNode: { start?: number; end?: number } | undefined) {
  return getSpanText(ctx, typeNode, 0);
}

export function collectReferencedTypeDependencies(
  ctx: ParserContext,
  typeNode: TSNode | undefined,
  referencedImportedTypes: Set<string>,
  referencedLocalTypes: Set<string>,
  visitedLocalTypes: Set<string> = new Set(),
) {
  if (!typeNode) return;

  const collectReference = (typeName: EntityName, typeArguments: TypeNode[] | undefined) =>
    collectTypeReferenceDependencies(
      ctx,
      typeName,
      typeArguments,
      referencedImportedTypes,
      referencedLocalTypes,
      visitedLocalTypes,
    );

  walk(typeNode, {
    enter(node) {
      if (!isTypeDependencyNode(node)) return;
      switch (node.type) {
        case "TSInterfaceDeclaration":
          // Each `extends B<C>` clause names a type like a reference does.
          for (const { expression } of node.extends ?? []) collectReference(expression, undefined);
          return;
        case "TSTypeQuery":
          if (node.exprName.type === "TSImportType") return;
          ctx.typeQueryNames.add(getTypeDependencyName(node.exprName));
          collectReference(node.exprName, undefined);
          return;
        case "TSTypeReference":
          collectReference(node.typeName, node.typeArguments?.params);
          return SKIP;
      }
    },
  });
}

function buildTypeImportStatements(ctx: ParserContext, referencedImportedTypes: Set<string>) {
  const groupedImports = new Map<
    string,
    { default: string[]; named: Array<{ imported?: string; local: string }>; namespace: string[] }
  >();

  for (const importedType of Array.from(referencedImportedTypes).sort()) {
    const namedBinding =
      ctx.valueImportBindingsByLocalName.get(importedType) ?? ctx.additionalImportedTypes.get(importedType);
    const binding: TypeImportBinding | undefined = namedBinding
      ? { ...namedBinding, specifierType: "named" }
      : ctx.typeImportBindingsByLocalName.get(importedType);
    if (!binding) continue;

    const group = groupedImports.get(binding.source) ?? { default: [], named: [], namespace: [] };

    if (binding.specifierType === "default") {
      group.default.push(binding.localName);
    } else if (binding.specifierType === "namespace") {
      group.namespace.push(binding.localName);
    } else {
      group.named.push({
        imported: binding.importedName,
        local: binding.localName,
      });
    }

    groupedImports.set(binding.source, group);
  }

  return Array.from(groupedImports.entries())
    .sort(([sourceA], [sourceB]) => compareText(sourceA, sourceB))
    .flatMap(([source, group]) => {
      const namedParts = group.named.map(({ imported, local }) => {
        if (!imported || imported === local) return local;
        return `${imported} as ${local}`;
      });
      // `import type A, { B }` is an error, so each form gets its own
      // statement.
      return [
        ...group.namespace.map((localName) => `* as ${localName}`),
        ...group.default,
        ...(namedParts.length > 0 ? [`{ ${namedParts.join(", ")} }`] : []),
      ].map((clause) => `import type ${clause} from "${source}";`);
    });
}

function collectTypeReferenceDependencies(
  ctx: ParserContext,
  typeName: EntityName,
  typeArguments: TypeNode[] | undefined,
  referencedImportedTypes: Set<string>,
  referencedLocalTypes: Set<string>,
  visitedLocalTypes: Set<string>,
) {
  const dependencyName = getTypeDependencyName(typeName);
  // A value import used only as a type (no `type` modifier) still needs an
  // `import type` line in the standalone `.d.ts`.
  if (ctx.typeImportBindingsByLocalName.has(dependencyName) || ctx.valueImportBindingsByLocalName.has(dependencyName)) {
    referencedImportedTypes.add(dependencyName);
  }

  const localDeclaration = ctx.localTypeDeclarationsByName.get(dependencyName);
  if (localDeclaration && !visitedLocalTypes.has(dependencyName)) {
    referencedLocalTypes.add(dependencyName);
    visitedLocalTypes.add(dependencyName);
    collectReferencedTypeDependencies(
      ctx,
      localDeclaration.node,
      referencedImportedTypes,
      referencedLocalTypes,
      visitedLocalTypes,
    );
    visitedLocalTypes.delete(dependencyName);
  }

  for (const param of typeArguments ?? []) {
    collectReferencedTypeDependencies(ctx, param, referencedImportedTypes, referencedLocalTypes, visitedLocalTypes);
  }
}

// Type nodes outside the whole-object `$props()` path (legacy and
// per-prop annotations, accessor signatures) need this, so
// `buildTypeScriptMetadata` pulls their dependencies into the `.d.ts`.
export function trackAdditionalTypeDependencyNode(ctx: ParserContext, typeNode: TSNode | undefined) {
  if (typeNode) ctx.additionalTypeDependencyNodes.push(typeNode);
}

// A JSDoc type is only text, so it's parsed to find the names it uses.
export function trackTypeText(ctx: ParserContext, type: string | undefined) {
  if (!type) return;
  const isInScope = ([name]: RegExpExecArray) =>
    !ctx.typedefs.has(name) &&
    (ctx.localTypeDeclarationsByName.has(name) ||
      ctx.typeImportBindingsByLocalName.has(name) ||
      ctx.valueImportBindingsByLocalName.has(name));
  if (!type.matchAll(IDENTIFIER_REGEX).some(isInScope)) return;

  const [statement] = parseModule(`type T = ${type};`, { typescript: true }).body;
  if (statement?.type === "TSTypeAliasDeclaration") trackAdditionalTypeDependencyNode(ctx, statement.typeAnnotation);
}

// Many bundlers reject `const enum` under `isolatedModules`, so one
// whose members all have literal initializers becomes a literal union.
function buildConstEnumUnionTypeCode(enumStatement: TSEnumDeclaration): string | undefined {
  if (!enumStatement.const) return undefined;
  const name = enumStatement.id.name;

  const literalTexts: string[] = [];
  for (const member of enumStatement.members) {
    const initializer = member.initializer;
    if (initializer?.type !== "Literal") return undefined;
    const value = initializer.value;
    if (typeof value === "string") literalTexts.push(JSON.stringify(value));
    else if (typeof value === "number") literalTexts.push(String(value));
    else return undefined;
  }
  if (literalTexts.length === 0) return undefined;

  return `type ${name} = ${literalTexts.join(" | ")};`;
}

export function buildEnumLocalTypeDeclarationCode(
  ctx: ParserContext,
  enumStatement: TSEnumDeclaration,
): string | undefined {
  const unionCode = buildConstEnumUnionTypeCode(enumStatement);
  if (unionCode) return unionCode;

  const verbatim = sourceAtPos(ctx, enumStatement.start, enumStatement.end)?.trim();
  // A bare `enum` in a module `.d.ts` is TS1046: it emits a value, so it
  // needs `declare`.
  return verbatim ? `declare ${verbatim}` : undefined;
}

export type FunctionDeclarationLike = Pick<BaseFunction | TSDeclareMethod, "params" | "returnType" | "typeParameters">;

interface FunctionDeclarationParam {
  name: string;
  type?: string;
  optional: boolean;
  rest: boolean;
}

/**
 * A function's own TS annotations, as text; unset fields had
 * no annotation.
 */
export interface FunctionDeclarationParts {
  params: FunctionDeclarationParam[];
  returnType?: string;
  /** `<V extends Item = Item>`, with the angle brackets. */
  typeParameters?: string;
}

const INLINE_JSDOC_REGEX = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/;

function inlineJsDocType(ctx: ParserContext, from: number | undefined, to: number): string | undefined {
  if (from === undefined) return undefined;
  const between = sourceAtPos(ctx, from, to);
  const comment = between && INLINE_JSDOC_REGEX.exec(between);
  return comment ? extractJsDocType(comment[0]) : undefined;
}

// Also records each annotation so the `.d.ts` pulls in its types.
export function readFunctionDeclarationParts(
  ctx: ParserContext,
  funcDecl: FunctionDeclarationLike,
): FunctionDeclarationParts {
  const params: FunctionDeclarationParam[] = [];
  let previousEnd = "start" in funcDecl && typeof funcDecl.start === "number" ? funcDecl.start : undefined;

  // A destructured param has no name of its own; numbered when there are
  // others, so no two share one.
  const unnamed = (index: number) => (funcDecl.params.length === 1 ? "arg" : `arg${index}`);

  for (const [index, rawParam] of funcDecl.params.entries()) {
    const inlineType = inlineJsDocType(ctx, previousEnd, rawParam.start);
    previousEnd = rawParam.end;
    // Unwrapped, since in `constructor(public x: T)` the parameter is wrapped.
    const param = rawParam.type === "TSParameterProperty" ? rawParam.parameter : rawParam;
    if (param.type === "RestElement") {
      trackAdditionalTypeDependencyNode(ctx, param.typeAnnotation?.typeAnnotation);
      params.push({
        name: param.argument.type === "Identifier" ? param.argument.name : "rest",
        type: getTypeAnnotationText(ctx, param.typeAnnotation) ?? inlineType,
        optional: false,
        rest: true,
      });
      continue;
    }

    const hasDefault = param.type === "AssignmentPattern";
    const target = hasDefault ? param.left : param;
    const annotation = "typeAnnotation" in target ? target.typeAnnotation : undefined;
    trackAdditionalTypeDependencyNode(ctx, annotation?.typeAnnotation);
    params.push({
      name: target.type === "Identifier" ? target.name : unnamed(index),
      type: getTypeAnnotationText(ctx, annotation) ?? inlineType,
      optional: hasDefault || ("optional" in param && param.optional === true),
      rest: false,
    });
  }

  trackAdditionalTypeDependencyNode(ctx, funcDecl.returnType?.typeAnnotation);
  for (const typeParameter of funcDecl.typeParameters?.params ?? []) {
    trackAdditionalTypeDependencyNode(ctx, typeParameter.constraint);
    trackAdditionalTypeDependencyNode(ctx, typeParameter.default);
  }

  return {
    params,
    returnType: getTypeAnnotationText(ctx, funcDecl.returnType),
    // Verbatim, so the parameter and return types that name `V` still resolve.
    typeParameters: getTypeNodeText(ctx, funcDecl.typeParameters) || undefined,
  };
}

// `hasAnnotations: false` when nothing was annotated, so the caller can
// prefer a JSDoc-derived signature.
export function buildFunctionDeclarationSignature(
  ctx: ParserContext,
  funcDecl: FunctionDeclarationLike,
  fallbackReturnType = "any",
): { signature: string; hasAnnotations: boolean } {
  const { params, returnType, typeParameters } = readFunctionDeclarationParts(ctx, funcDecl);
  const paramTexts = params.map(({ name, type, optional, rest }) =>
    rest ? `...${name}: ${type ?? "any[]"}` : `${name}${optional ? "?" : ""}: ${type ?? "any"}`,
  );
  const hasAnnotations =
    returnType !== undefined || typeParameters !== undefined || params.some((param) => param.type !== undefined);

  return {
    signature: `${typeParameters ?? ""}(${paramTexts.join(", ")}) => ${returnType ?? fallbackReturnType}`,
    hasAnnotations,
  };
}

function copyIfAny<T>(items: T[]): T[] | undefined {
  return items.length > 0 ? items.slice() : undefined;
}

export function buildPendingCrossFileCandidates(ctx: ParserContext): PendingCrossFileCandidates | undefined {
  const pendingCallDefaultCandidates = copyIfAny(ctx.pendingCallDefaultCandidates);
  const pendingConstDefaultCandidates = copyIfAny(
    ctx.pendingConstDefaultCandidates.filter(
      (candidate) => candidate.location !== "props" || !ctx.explicitDefaultPropNames.has(candidate.propName),
    ),
  );
  const pendingContextKeyCandidates = copyIfAny(ctx.pendingContextKeyCandidates);
  const pendingDispatchEscapeCandidates = copyIfAny(ctx.pendingDispatchEscapeCandidates);
  if (
    !pendingCallDefaultCandidates &&
    !pendingConstDefaultCandidates &&
    !pendingContextKeyCandidates &&
    !pendingDispatchEscapeCandidates
  ) {
    return undefined;
  }

  // Both only matter to an escaped dispatcher's helpers.
  const deferredEventNoSourceDiagnostics = copyIfAny(ctx.deferredEventNoSourceDiagnostics);
  const untypedJsDocEventNames =
    pendingDispatchEscapeCandidates && ctx.untypedJsDocEventNames.size > 0
      ? Array.from(ctx.untypedJsDocEventNames)
      : undefined;
  return {
    ...(pendingCallDefaultCandidates ? { pendingCallDefaultCandidates } : {}),
    ...(pendingConstDefaultCandidates ? { pendingConstDefaultCandidates } : {}),
    ...(pendingContextKeyCandidates ? { pendingContextKeyCandidates } : {}),
    ...(pendingDispatchEscapeCandidates ? { pendingDispatchEscapeCandidates } : {}),
    ...(deferredEventNoSourceDiagnostics ? { deferredEventNoSourceDiagnostics } : {}),
    ...(untypedJsDocEventNames ? { untypedJsDocEventNames } : {}),
  };
}

// Type names in the component's generics exist only as raw text, not
// in any AST `collectReferencedTypeDependencies` walks, so they're
// matched here.
function collectGenericsTypeDependencies(
  ctx: ParserContext,
  referencedImportedTypes: Set<string>,
  referencedLocalTypes: Set<string>,
) {
  const value = ctx.generics?.[1];
  if (!value) return;

  for (const [name] of value.matchAll(IDENTIFIER_REGEX)) {
    if (ctx.typeImportBindingsByLocalName.has(name) || ctx.valueImportBindingsByLocalName.has(name)) {
      referencedImportedTypes.add(name);
    }

    if (referencedLocalTypes.has(name)) continue;
    const localDeclaration = ctx.localTypeDeclarationsByName.get(name);
    if (!localDeclaration) continue;

    referencedLocalTypes.add(name);
    collectReferencedTypeDependencies(ctx, localDeclaration.node, referencedImportedTypes, referencedLocalTypes);
  }
}

// `typeof SIZES` needs `SIZES` declared, unless it's imported or a
// module export, which already is.
function buildTypeQueryDeclarations(
  ctx: ParserContext,
  localValueType: (name: string) => string | undefined,
  referencedImportedTypes: Set<string>,
  referencedLocalTypes: Set<string>,
): string[] {
  const declarations: string[] = [];
  // A declared type can itself use `typeof`, which adds to the set.
  for (const name of ctx.typeQueryNames) {
    if (referencedImportedTypes.has(name) || referencedLocalTypes.has(name) || ctx.moduleExports.has(name)) continue;
    const firstNewNode = ctx.additionalTypeDependencyNodes.length;
    const type = localValueType(name);
    if (type === undefined) continue;
    for (const node of ctx.additionalTypeDependencyNodes.slice(firstNewNode)) {
      collectReferencedTypeDependencies(ctx, node, referencedImportedTypes, referencedLocalTypes);
    }
    declarations.push(`declare const ${name}: ${type};`);
  }
  return declarations;
}

export function buildTypeScriptMetadata(
  ctx: ParserContext,
  localValueType: (name: string) => string | undefined,
): ParsedComponentTypeScriptMetadata | undefined {
  const referencedImportedTypes = new Set<string>();
  const referencedLocalTypes = new Set<string>();
  for (const typeNode of ctx.additionalTypeDependencyNodes) {
    collectReferencedTypeDependencies(ctx, typeNode, referencedImportedTypes, referencedLocalTypes);
  }
  for (const name of ctx.additionalImportedTypes.keys()) referencedImportedTypes.add(name);
  collectGenericsTypeDependencies(ctx, referencedImportedTypes, referencedLocalTypes);

  // A type the module script exports is part of the component's module API,
  // so it's emitted (exported) whether or not a prop references it.
  const exportedModuleTypes = Array.from(ctx.localTypeDeclarationsByName.values())
    .filter((declaration) => declaration.exported)
    .sort((a, b) => a.start - b.start);
  for (const declaration of exportedModuleTypes) {
    collectReferencedTypeDependencies(ctx, declaration.node, referencedImportedTypes, referencedLocalTypes);
  }
  const moduleTypeDeclarations = exportedModuleTypes.map((declaration) => `export ${declaration.code}`);

  const typedDeclaration =
    ctx.typedRunesPropsDeclarations.length === 1 ? ctx.typedRunesPropsDeclarations[0] : undefined;
  const canonicalType = typedDeclaration?.canonicalType;
  if (typedDeclaration && canonicalType) {
    for (const name of typedDeclaration.referencedImportedTypes) referencedImportedTypes.add(name);
    for (const name of typedDeclaration.referencedLocalTypes) referencedLocalTypes.add(name);
  }

  const typeQueryDeclarations = buildTypeQueryDeclarations(
    ctx,
    localValueType,
    referencedImportedTypes,
    referencedLocalTypes,
  );

  if (
    !canonicalType &&
    referencedImportedTypes.size === 0 &&
    referencedLocalTypes.size === 0 &&
    typeQueryDeclarations.length === 0 &&
    moduleTypeDeclarations.length === 0
  ) {
    return undefined;
  }

  const localTypeDeclarations = Array.from(referencedLocalTypes)
    .map((typeName) => ctx.localTypeDeclarationsByName.get(typeName))
    .filter((declaration): declaration is LocalTypeDeclaration => declaration !== undefined && !declaration.exported)
    .sort((a, b) => a.start - b.start)
    .map((declaration) => declaration.code);

  return {
    ...(canonicalType ? { canonicalPropsType: canonicalType } : {}),
    canonicalPropNames: typedDeclaration && canonicalType ? Array.from(typedDeclaration.props.keys()).sort() : [],
    localTypeDeclarations: [...typeQueryDeclarations, ...localTypeDeclarations],
    ...(moduleTypeDeclarations.length > 0 ? { moduleTypeDeclarations } : {}),
    typeImportStatements: buildTypeImportStatements(ctx, referencedImportedTypes),
  };
}
