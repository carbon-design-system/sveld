/**
 * Parse phase 4: settle what the walks left open (dispatched vs forwarded
 * events, slot prop types, generics), record the diagnostics that need
 * the whole component, and build the {@link ParsedComponent}.
 */
import { type CallExpression, isValidType as isOneType } from "svelte-ast";
import { isIdentifier } from "../ast-guards";
import { getElementByTag } from "../element-tag-map";
import type {
  ComponentContext,
  ComponentGenerics,
  ComponentParseResult,
  ComponentProp,
  ComponentPropBindings,
  ComponentSlot,
  ForwardedEvent,
  ParsedComponent,
  SerializedComponentEvent,
  SourceRange,
  TypeDef,
} from "../model";
import { PARSED_COMPONENT_PROP_IGNORES, PARSED_COMPONENT_TYPE_SCRIPT_METADATA } from "../parsed-component-metadata";
import { splitTopLevel } from "../type-text";
import { isValidTypeText } from "../type-text-validity";
import type { ComponentWalkResult } from "./component-walk";
import { getPropTypeByLocalOrPublic, type ParserContext, resolvePublicPropName } from "./context";
import { buildDiagnostic, isSveldIgnored, recordDiagnostic, recordSveldIgnore } from "./diagnostics";
import { compareSerializedEvents } from "./event-order";
import {
  addDispatchedEvent,
  addHostDispatchedEvent,
  componentDetailTypeSource,
  dispatchDetailText,
  findDispatcherArgument,
} from "./events";
import { castType, literalType, resolveConstInitializer } from "./props";
import { accumulateGeneric, parseGenericsAttribute } from "./generics";
import { normalizeRunesCallbackProps, registerTypedDispatcherEvents } from "./runes-props";
import { DEFAULT_SLOT_NAME } from "./slots";
import { sourceForExpression, sourceRangeFromNode, sourceRangeFromOffsets } from "./source-position";
import { buildPendingCrossFileCandidates, buildTypeScriptMetadata, trackTypeText } from "./type-resolution";
import { containsWord, escapeRegExp } from "./utils";
import { importedBindingByName, importedCalleeBinding } from "./value-imports";

const SURROUNDING_QUOTES_REGEX = /^["']|["']$/g;
const CONSTRAINED_TYPE_PARAMETER_REGEX = /^([\w$]+)\s+extends\s/;

const EMPTY_OBJECT_TYPE_REGEX = /^\{\s*\}$/;

/** What a dispatcher call's event-name argument can evaluate to. */
interface DispatchEventNames {
  /**
   * Names read off string literals, including each branch
   * of `open ? "open" : "close"`.
   */
  names: string[];
  /** Names built from a template, like `${name}:trigger`. */
  patterns: RegExp[];
  /** Some branch is a value sveld can't read, so it could be any name. */
  dynamic: boolean;
}

function collectDispatchEventNames(node: CallExpression["arguments"][number] | undefined, out: DispatchEventNames) {
  if (!node) {
    out.dynamic = true;
    return;
  }
  if (node.type === "Literal") {
    const { value } = node;
    if (typeof value === "string" || typeof value === "number") out.names.push(String(value));
    else out.dynamic = true;
  } else if (node.type === "ConditionalExpression") {
    collectDispatchEventNames(node.consequent, out);
    collectDispatchEventNames(node.alternate, out);
  } else if (node.type === "TemplateLiteral") {
    const quasis = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw);
    if (quasis.length === 1) out.names.push(quasis[0]);
    else out.patterns.push(new RegExp(`^${quasis.map(escapeRegExp).join("[^]*")}$`));
  } else {
    out.dynamic = true;
  }
}

/**
 * The events a component dispatches, by name or by a pattern its
 * dispatcher calls can match.
 */
interface DispatchedEventNames {
  names: Set<string>;
  /**
   * Whether a dispatch may emit `name` without naming it: a template or an
   * unreadable value.
   */
  mayDispatch(name: string): boolean;
}

// A JSDoc `@event` only forwarded with `on:` becomes a forwarded
// event. Returns the names actually dispatched.
function resolveDispatchedEvents(ctx: ParserContext, walk: ComponentWalkResult): DispatchedEventNames {
  const actuallyDispatchedEvents = new Set(walk.hostDispatches.map(({ name }) => name));
  // Dispatches whose name isn't a plain string: templates, and values sveld
  // can't read.
  const namePatterns: RegExp[] = [];
  let dynamicName = false;

  for (const hostDispatch of walk.hostDispatches) addHostDispatchedEvent(ctx, hostDispatch);

  for (const { typeArgument, jsdoc, declaratorNode } of walk.dispatchers) {
    registerTypedDispatcherEvents(ctx, typeArgument, jsdoc?.type, sourceRangeFromNode(ctx, declaratorNode));
  }

  const dispatcherNames = new Set(walk.dispatchers.map(({ name }) => name));
  for (const callee of walk.callees) {
    if (!dispatcherNames.has(callee.name) || callee.arguments.length === 0) continue;
    const eventNames: DispatchEventNames = { names: [], patterns: [], dynamic: false };
    const [nameArgument] = callee.arguments;
    const constant =
      nameArgument?.type === "Identifier" && !callee.nestedBoundDetailNames?.has(nameArgument.name)
        ? resolveConstInitializer(ctx, nameArgument.name)
        : undefined;
    collectDispatchEventNames(constant ?? nameArgument, eventNames);
    namePatterns.push(...eventNames.patterns);
    dynamicName ||= eventNames.dynamic;
    if (eventNames.names.length === 0) continue;

    const detailArgument = callee.arguments[1];
    const detail = dispatchDetailText(componentDetailTypeSource(ctx, callee.nestedBoundDetailNames), detailArgument);

    for (const name of eventNames.names) {
      addDispatchedEvent(ctx, {
        name,
        detail,
        has_argument: Boolean(detailArgument),
        source: sourceRangeFromNode(ctx, callee.node),
      });
      actuallyDispatchedEvents.add(name);
    }
  }

  for (const [eventName, element] of ctx.forwardedEvents) {
    const event = ctx.events.get(eventName);
    if (event && event.type === "dispatched" && !actuallyDispatchedEvents.has(eventName)) {
      const forwardedEvent: ForwardedEvent = {
        type: "forwarded",
        name: eventName,
        element,
        description: event.description,
        deprecated: event.deprecated,
        tags: event.tags,
        source: event.source,
      };
      if (event.internal) forwardedEvent.internal = true;
      // Keep explicit `@event` detail types, including `null`.
      if (event.detail !== undefined && event.detail !== "undefined") forwardedEvent.detail = event.detail;
      ctx.events.set(eventName, forwardedEvent);
    }
  }

  return {
    names: actuallyDispatchedEvents,
    mayDispatch: (name) => dynamicName || namePatterns.some((pattern) => pattern.test(name)),
  };
}

// Must cover both a class component (Svelte 4, or a `class`-format
// `.d.ts`) and the exports a Svelte 5 `Component` returns.
function componentInstanceType(name: string): string {
  return `(typeof ${name} extends abstract new (...args: any) => infer I ? I : typeof ${name} extends (...args: any) => infer R ? R : never)`;
}

function boundPropType(binding: ComponentPropBindings, tagTypes?: Map<string, string>): string {
  const boundTypes = [
    ...boundElementTypes(binding, tagTypes),
    ...binding.components.sort().map(componentInstanceType),
  ].join(" | ");
  return binding.target === "indexed" ? `(null | ${boundTypes})[]` : `null | ${boundTypes}`;
}

function boundElementTypes(binding: ComponentPropBindings, tagTypes?: Map<string, string>): string[] {
  return binding.elements
    .sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
    .map(({ tag, namespace, tagLocal }) => {
      const tagType = tagLocal && tagTypes?.get(tagLocal);
      return tagType ? `HTMLElementTagNameMap[${tagType}]` : getElementByTag(tag, namespace);
    });
}

// Snippet props are left out, since their slots describe them.
function buildProps(ctx: ParserContext): ComponentProp[] {
  const snippetPropNames =
    ctx.syntaxMode === "runes"
      ? new Set(Array.from(ctx.snippetPropLocals, (localName) => resolvePublicPropName(ctx, localName)))
      : new Set<string>();

  // A snippet prop is emitted from its slot, unless its render call took
  // positional arguments and left no slot to stand in for it.
  return Array.from(ctx.props.values())
    .filter(
      (prop) =>
        !(snippetPropNames.has(prop.name) && ctx.slots.has(prop.name === "children" ? DEFAULT_SLOT_NAME : prop.name)),
    )
    .map((prop) => {
      const reactive = prop.reactive || ctx.reactive_vars.has(prop.name);
      const binding = ctx.bindings.get(prop.name);
      // `refs[key]` into an object map (`= {}`) isn't an array.
      const isObjectMap = binding?.target === "indexed" && prop.type !== undefined && !prop.type.endsWith("[]");
      // Only a prop without an explicit TypeScript or JSDoc type takes the bound
      // element's type.
      const isDeclared = prop.typeSource === "typescript" || prop.typeSource === "jsdoc";
      if (!binding || binding.target === "mixed" || isObjectMap || isDeclared) return { ...prop, reactive };
      return { ...prop, type: boundPropType(binding), typeSource: "inferred" as const, reactive };
    });
}

function buildSlots(ctx: ParserContext): ComponentSlot[] {
  return Array.from(ctx.slots.values())
    .map((slot) => {
      const { slot_props_unresolved_spread, ...publicSlot } = slot;
      const { slot_props } = slot;

      // JSDoc `@slot`/`@snippet` tags are already TS type text; template parsing
      // yields a SlotProps map.
      if (typeof slot_props === "string") {
        return {
          ...publicSlot,
          slot_props: EMPTY_OBJECT_TYPE_REGEX.test(slot_props) ? "Record<string, never>" : slot_props,
        };
      }

      const new_props: string[] = [];
      for (const [key, slotProp] of Object.entries(slot_props)) {
        if (slotProp.replace && slotProp.value !== undefined) {
          slotProp.value =
            getPropTypeByLocalOrPublic(ctx, slotProp.value) ??
            componentDetailTypeSource(ctx).variableType(slotProp.value);
        }
        slotProp.value ??= "any";
        new_props.push(`${key}${slotProp.optional ? "?" : ""}: ${slotProp.value}`);
      }

      const widenSuffix = slot_props_unresolved_spread ? " & Record<string, any>" : "";

      // Multiline only when there's more than one prop, so it matches an
      // interface body's formatting.
      const formatted_slot_props =
        new_props.length === 0
          ? slot_props_unresolved_spread
            ? "Record<string, any>"
            : "Record<string, never>"
          : new_props.length === 1
            ? `{ ${new_props[0]} }${widenSuffix}`
            : `{\n  ${new_props.join(";\n  ")};\n}${widenSuffix}`;

      return { ...publicSlot, slot_props: formatted_slot_props };
    })
    .sort((a, b) => {
      const aName = a.name ?? "";
      const bName = b.name ?? "";
      if (aName < bName) return -1;
      if (aName > bName) return 1;
      return 0;
    });
}

// The `generics` script attribute, if any, replaces every `@template`
// generic instead of adding to them.
function resolveGenerics(ctx: ParserContext, props: ComponentProp[], slots: ComponentSlot[]) {
  if (ctx.deferredSlotBlockGenerics.length > 0) {
    const referencedTypeText = [
      ...props.map((prop) => prop.type ?? ""),
      ...slots.map((slot) => slot.slot_props ?? ""),
    ].join("\n");
    for (const { name, constraint } of ctx.deferredSlotBlockGenerics) {
      if (!containsWord(referencedTypeText, name)) continue;
      accumulateGeneric(ctx, name, constraint);
    }
  }

  // The compiler-checked `generics` attribute wins over
  // `@generics`/`@template` tags.
  if (ctx.scriptGenericsAttribute) {
    if (ctx.generics) {
      recordDiagnostic(
        ctx,
        "syntax-skipped",
        "generics",
        `Both the "generics" script attribute and @generics/@template JSDoc tags declare component generics; the script attribute takes precedence and the JSDoc declaration was ignored.`,
        ctx.scriptGenericsAttribute.source,
      );
    }
    ctx.generics = parseGenericsAttribute(ctx.scriptGenericsAttribute.value);
  }
}

function serializeEvents(ctx: ParserContext): SerializedComponentEvent[] {
  return Array.from(ctx.events.values())
    .map((event): SerializedComponentEvent =>
      event.type === "forwarded" ? { ...event, element: event.element.name } : event,
    )
    .sort(compareSerializedEvents);
}

// The `.d.ts` declares an unknown prop type `any`, so each is reported.
function recordUnknownPropTypes(ctx: ParserContext, props: ComponentProp[]) {
  const pendingCallDefaults = new Map(
    ctx.pendingCallDefaultCandidates.filter((c) => c.location === "props").map((c) => [c.propName, c]),
  );

  for (const prop of props) {
    if (prop.typeSource === "unknown") {
      const callDefault = pendingCallDefaults.get(prop.name);

      const message = callDefault
        ? callDefault.importSource
          ? `Prop "${prop.name}" default calls "${callDefault.calleeName}()" imported from "${callDefault.importSource}"; falling back to "any" pending cross-file resolution.`
          : `Prop "${prop.name}" default calls "${callDefault.calleeName}()", but its return type could not be inferred; falling back to "any".`
        : `Prop "${prop.name}" type could not be inferred; falling back to "any".`;

      recordDiagnostic(ctx, "prop-unknown-type", prop.name, message, prop.source);
    }
  }
}

function isValidType(ctx: ParserContext, type: string | undefined, name: string, source?: SourceRange): boolean {
  if (type === undefined || isValidTypeText(type)) return true;
  // Valid when not inline, so what failed is the check for a `//` comment.
  const problem = isOneType(type)
    ? "has a `//` comment, which would comment out the code after it in the .d.ts"
    : "is not valid TypeScript";
  recordDiagnostic(
    ctx,
    "type-syntax-error",
    name,
    `Type \`${type}\` of "${name}" ${problem}; falling back to "any".`,
    source,
  );
  return false;
}

// One diagnostic per declaration, since its type often repeats the
// invalid type of a parameter.
function replaceInvalidSignature(
  ctx: ParserContext,
  signature: Pick<ComponentProp, "type" | "params" | "returnType" | "source">,
  name: string,
  { checkType = true } = {},
) {
  let reported = false;
  const isInvalid = (type: string | undefined) => {
    if (type === undefined || isValidTypeText(type)) return false;
    reported ||= !isValidType(ctx, type, name, signature.source);
    return true;
  };
  if (checkType && isInvalid(signature.type)) signature.type = "any";
  if (isInvalid(signature.returnType)) signature.returnType = "any";
  if (signature.params?.some(({ type }) => isInvalid(type))) {
    signature.params = signature.params.map((param) =>
      isValidTypeText(param.type) ? param : { ...param, type: "any" },
    );
  }
}

function replaceInvalidExportTypes(ctx: ParserContext, exported: ComponentProp) {
  if (exported.typeSource !== "typescript") {
    replaceInvalidSignature(ctx, exported, exported.name, { checkType: exported.typeSource === "jsdoc" });
  }
  for (const member of exported.members ?? []) {
    replaceInvalidSignature(ctx, member, `${exported.name}.${member.name}`);
  }
}

// A JSDoc `{type}` is copied into the `.d.ts` as written, so one that
// doesn't parse (`{"a" | }`, closure-style `{?string}`) would break
// the whole file; it's typed `any` instead, with an error.
function replaceInvalidTypes(
  ctx: ParserContext,
  {
    props,
    moduleExports,
    events,
    slots,
    typedefs,
    contexts,
  }: {
    props: ComponentProp[];
    moduleExports: ComponentProp[];
    events: SerializedComponentEvent[];
    slots: ComponentSlot[];
    typedefs: TypeDef[];
    contexts: ComponentContext[];
  },
) {
  for (const exported of [...props, ...moduleExports]) replaceInvalidExportTypes(ctx, exported);
  for (const context of [...contexts, ...ctx.pendingContextKeyCandidates]) {
    const key = "key" in context ? context.key : context.importedName;
    const { source } = context;
    if (!isValidType(ctx, context.type, key, source)) context.type = "any";
    for (const property of context.properties) {
      if (!isValidType(ctx, property.type, `${key}.${property.name}`, source)) property.type = "any";
    }
  }
  for (const event of events) {
    if (event.type === "dispatched" && !isValidType(ctx, event.detail, event.name, event.source)) event.detail = "any";
  }
  for (const slot of slots) {
    if (!isValidType(ctx, slot.slot_props, slot.name ?? "default", slot.source)) slot.slot_props = "any";
  }
  for (const typedef of typedefs) {
    if (!isValidType(ctx, typedef.type, typedef.name, typedef.source)) {
      typedef.type = "any";
      typedef.ts = `type ${typedef.name} = any;`;
    }
  }
}

function trackJsDocTypes(
  ctx: ParserContext,
  {
    props,
    moduleExports,
    events,
    slots,
    typedefs,
    contexts,
  }: Pick<ParsedComponent, "props" | "moduleExports" | "events" | "slots" | "typedefs"> & {
    contexts: ComponentContext[];
  },
) {
  for (const { type } of [...props, ...moduleExports, ...typedefs]) trackTypeText(ctx, type);
  for (const event of events) if (event.type === "dispatched") trackTypeText(ctx, event.detail);
  for (const { slot_props } of slots) trackTypeText(ctx, slot_props);
  for (const { type, properties } of [...contexts, ...ctx.pendingContextKeyCandidates]) {
    trackTypeText(ctx, type);
    for (const property of properties) trackTypeText(ctx, property.type);
  }
}

// The type of a variable or function in the component's scripts, as
// `typeof` reads it; undefined for any other name.
function localValueType(ctx: ParserContext, name: string): string | undefined {
  const scalar = resolveConstInitializer(ctx, name);
  if (scalar && SCALAR_NODE_TYPES.has(scalar.type) && !ctx.explicitVariableTypesByName.has(name)) {
    return castType(ctx, scalar) ?? literalType(scalar, "literal") ?? "any";
  }
  const isLocal =
    ctx.funcDecls.has(name) ||
    ctx.vars.values().some(({ declarations }) => declarations.some(({ id }) => isIdentifier(id) && id.name === name));
  return isLocal ? (componentDetailTypeSource(ctx).variableType(name) ?? "any") : undefined;
}

const SCALAR_NODE_TYPES = new Set(["Literal", "TemplateLiteral", "UnaryExpression"]);

/** A call that passes a dispatcher to a function sveld can't read. */
interface UnfollowableEscape {
  call: CallExpression;
  dispatcherName: string;
}

// Only an imported callee is queued, since `generateBundle` can read
// its events (`resolve-dispatch-escapes.ts`); calls to any other callee
// can't be followed, so they're returned.
function queueDispatcherEscapes(ctx: ParserContext, walk: ComponentWalkResult): UnfollowableEscape[] {
  const unfollowableEscapes: UnfollowableEscape[] = [];
  const jsdocByName = new Map(walk.dispatchers.map(({ name, jsdoc }) => [name, jsdoc]));
  for (const [dispatcherName, jsdoc] of jsdocByName) {
    unfollowableEscapes.push(...queueEscapesOf(ctx, walk, dispatcherName, jsdoc?.sveldIgnore));
  }
  return unfollowableEscapes;
}

function queueEscapesOf(
  ctx: ParserContext,
  walk: ComponentWalkResult,
  dispatcherName: string,
  sveldIgnore: string[] | undefined,
): UnfollowableEscape[] {
  const unfollowableEscapes: UnfollowableEscape[] = [];
  const escapes: Array<{ call: CallExpression; argumentIndex: number; property?: string }> = [];
  for (const call of walk.callsWithArguments) {
    const passed = findDispatcherArgument(call, dispatcherName);
    if (passed) escapes.push({ call, ...passed });
  }
  if (escapes.length > 0) {
    recordSveldIgnore(ctx, "dispatch-escapes", dispatcherName, sveldIgnore);
  }
  const ignored = isSveldIgnored(ctx, "dispatch-escapes", dispatcherName);
  for (const { call, argumentIndex, property } of escapes) {
    const importBinding = walk.locallyBoundCalls.has(call) ? undefined : importedCalleeBinding(ctx, call.callee);
    if (!importBinding) {
      unfollowableEscapes.push({ call, dispatcherName });
      continue;
    }
    const source = sourceRangeFromNode(ctx, call);
    ctx.pendingDispatchEscapeCandidates.push({
      importSource: importBinding.source,
      importedName: importBinding.importedName,
      ...(importBinding.members ? { members: importBinding.members } : {}),
      calleeText: sourceForExpression(ctx, call.callee) ?? importBinding.importedName,
      dispatcherName,
      argumentIndex,
      ...(property === undefined ? {} : { property }),
      ...(source ? { source } : {}),
      ...(ignored ? { ignored } : {}),
    });
  }
  return unfollowableEscapes;
}

// While the dispatcher escapes, the event may come from the function it
// escapes to, so an imported one is checked only once its events are
// known; anything else gets the benefit of the doubt.
function recordOrphanJsDocEvents(
  ctx: ParserContext,
  dispatchedEvents: DispatchedEventNames,
  unfollowableEscapes: UnfollowableEscape[],
) {
  for (const [eventName, source] of ctx.jsDocEventSources) {
    if (dispatchedEvents.names.has(eventName) || dispatchedEvents.mayDispatch(eventName)) continue;
    if (ctx.forwardedEvents.has(eventName) || ctx.typedDispatcherEventNames.has(eventName)) continue;
    if (ctx.props.has(`on${eventName}`)) continue;
    if (unfollowableEscapes.length > 0) continue;
    const diagnostic = buildDiagnostic(
      ctx,
      "event-no-source",
      eventName,
      `@event "${eventName}" has no matching dispatch or callback prop.`,
      source,
    );
    if (ctx.pendingDispatchEscapeCandidates.length > 0) {
      ctx.deferredEventNoSourceDiagnostics.push(diagnostic);
    } else {
      ctx.diagnosticRecords.push(diagnostic);
    }
  }
}

// Often a description's first word read as the slot name. A declared
// snippet prop counts, since it may be passed on to a child.
function recordUnrenderedJsDocSlots(ctx: ParserContext) {
  if (ctx.slotsUntracked) return;
  const runes = ctx.syntaxMode === "runes";
  for (const [key, { tag, source }] of ctx.jsDocSlots) {
    const prop = key ?? "children";
    if (ctx.renderedSlots.has(key) || (runes && ctx.props.has(prop))) continue;
    const slotElement = key === DEFAULT_SLOT_NAME ? "default <slot>" : `<slot name="${key}">`;
    const expected = runes ? `{@render ${prop}()} or "${prop}" prop` : slotElement;
    const message =
      key === DEFAULT_SLOT_NAME
        ? `@${tag} documents the default slot, but the component has no ${expected}.`
        : `@${tag} "${key}" has no matching ${expected} in the component.`;
    recordDiagnostic(ctx, "slot-not-rendered", key ?? "default", message, source);
  }
}

// Rest props spread only onto a component can't be typed, since its
// rest-prop shape is unknowable, unless `@restProps` or `@extendProps`
// naming that component types them.
function recordUnresolvedRestProps(ctx: ParserContext) {
  const restProps = ctx.rest_props;
  if (restProps?.type !== "InlineComponent") return;
  const spreadTarget = importedBindingByName(ctx, restProps.name);
  // Unquoted, since `extends.import` keeps the
  // tag's quotes: `"./Link.svelte"`.
  const extendsSource = ctx.extends?.import.replace(SURROUNDING_QUOTES_REGEX, "");
  if (spreadTarget?.importedName === "default" && spreadTarget.source === extendsSource) return;
  recordDiagnostic(
    ctx,
    "rest-props-unresolved",
    "$$restProps",
    `$$restProps is only spread onto component "${restProps.name}"; sveld cannot infer its rest-prop type. Spread onto a plain element or add an @restProps tag.`,
    ctx.restPropsSource,
  );
}

// A public type that still names an excluded `@internal` typedef would
// leave a dangling reference in the `.d.ts`. perf: most components
// declare no `@internal` typedefs, so this exits early.
function recordInternalTypedefReferences(
  ctx: ParserContext,
  output: {
    props: ComponentProp[];
    moduleExports: ComponentProp[];
    typedefs: TypeDef[];
    events: SerializedComponentEvent[];
    slots: ComponentSlot[];
    contexts: ComponentContext[];
  },
) {
  const internalNames = output.typedefs.filter(({ internal }) => internal).map(({ name }) => name.split("<")[0]);
  if (internalNames.length === 0) return;

  const scanForInternalReference = (referencingName: string, typeText: string | undefined, source?: SourceRange) => {
    if (!typeText) return;
    for (const internalName of internalNames) {
      if (!containsWord(typeText, internalName)) continue;
      recordDiagnostic(
        ctx,
        "internal-typedef-referenced",
        referencingName,
        `"${referencingName}" references "${internalName}", which is @internal and excluded from output; the generated .d.ts will contain a dangling reference to it.`,
        source,
      );
    }
  };

  for (const prop of [...output.props, ...output.moduleExports]) {
    if (prop.internal) continue;
    scanForInternalReference(prop.name, prop.type, prop.source);
  }

  for (const typedef of output.typedefs) {
    if (typedef.internal) continue;
    scanForInternalReference(typedef.name, typedef.ts);
  }

  for (const event of output.events) {
    if (event.internal || event.type !== "dispatched") continue;
    scanForInternalReference(event.name, event.detail, event.source);
  }

  for (const slot of output.slots) {
    if (slot.internal) continue;
    scanForInternalReference(slot.name ?? "default", slot.slot_props, slot.source);
  }

  for (const context of output.contexts) {
    if (context.internal) continue;
    if (context.type !== undefined) scanForInternalReference(context.typeName, context.type, context.source);
    for (const property of context.properties) {
      scanForInternalReference(property.name, property.type);
    }
  }
}

function constrainedTypeParameters(generics: ComponentGenerics): Set<string> {
  const names = new Set<string>();
  for (const declaration of splitTopLevel(generics?.[1] ?? "", ",")) {
    const name = declaration.trim().match(CONSTRAINED_TYPE_PARAMETER_REGEX)?.[1];
    if (name) names.add(name);
  }
  return names;
}

// Only locals typed by a constrained type parameter, which can name an
// element (`tag` to `Tag`).
function tagTypeParameters(ctx: ParserContext, props: ComponentProp[]): Map<string, string> {
  const constrained = constrainedTypeParameters(ctx.generics);
  const tagTypes = new Map<string, string>();
  for (const prop of props) {
    const type = prop.type?.trim();
    if (type && constrained.has(type)) tagTypes.set(prop.localName ?? prop.name, type);
  }
  return tagTypes;
}

// `<svelte:element this={tag}>` follows `tag`'s type only when it's a
// constrained type parameter (so `tag="a"` allows `href`); an
// unconstrained one might not be a tag name.
function typeFromTagTypeParameters(ctx: ParserContext, props: ComponentProp[], tagTypes: Map<string, string>) {
  if (tagTypes.size === 0) return;

  const restProps = ctx.rest_props;
  const restTagType = ctx.restPropsTagLocal === undefined ? undefined : tagTypes.get(ctx.restPropsTagLocal);
  if (restProps?.type === "Element" && restProps.name === "svelte:element" && !restProps.thisValue && restTagType) {
    ctx.rest_props = { ...restProps, thisType: restTagType };
  }

  for (const [index, prop] of props.entries()) {
    const binding = ctx.bindings.get(prop.name);
    if (
      prop.typeSource !== "inferred" ||
      !binding?.elements.some(({ tagLocal }) => tagLocal && tagTypes.has(tagLocal))
    ) {
      continue;
    }
    props[index] = { ...prop, type: boundPropType(binding, tagTypes) };
  }
}

const DOM_ELEMENT_TYPE_REGEX = /^(?:(?:HTML|SVG|MathML)\w*)?Element$|^HTMLElementTagNameMap\[[\w$]+\]$/;

// The declared type wins in the output, so a too-wide or wrong one
// ships as written. Only checks refs bound directly, to elements
// whose type sveld knows, and declared as a union of DOM element types.
function recordBindThisTypeMismatches(ctx: ParserContext, props: ComponentProp[], tagTypes: Map<string, string>) {
  for (const prop of props) {
    if (prop.typeSource !== "typescript" && prop.typeSource !== "jsdoc") continue;
    const binding = ctx.bindings.get(prop.name);
    if (binding?.target !== "direct" || binding.components.length > 0 || prop.type === undefined) continue;
    // `<svelte:element this={href ? "a" : "button"}>` could be any element, so
    // `HTMLElement` is only an upper bound.
    const isOpenTag = ({ tag, tagLocal }: ComponentPropBindings["elements"][number]) =>
      tag === "svelte:element" && !(tagLocal && tagTypes.has(tagLocal));
    if (binding.elements.some(isOpenTag)) continue;

    const isNullish = (member: string) => member === "null" || member === "undefined";
    const declared = splitTopLevel(prop.type, "|")
      .map((member) => member.trim())
      .filter(Boolean);
    const nullish = declared.filter(isNullish);
    const elementTypes = declared.filter((member) => !isNullish(member));
    if (!elementTypes.every((member) => DOM_ELEMENT_TYPE_REGEX.test(member))) continue;

    const bound = [...new Set(boundElementTypes(binding, tagTypes))];
    if (elementTypes.every((member) => bound.includes(member))) continue;

    const elements = binding.elements.map(({ tag, tagLocal }) =>
      tag === "svelte:element" ? `<svelte:element this={${tagLocal}}>` : `<${tag}>`,
    );
    // `null` and `undefined` stay where the declaration put them, so the
    // suggestion reads like it.
    const suggested = (isNullish(declared[0] ?? "") ? [...nullish, ...bound] : [...bound, ...nullish]).join(" | ");
    recordDiagnostic(
      ctx,
      "bind-this-type-mismatch",
      prop.name,
      `Prop "${prop.name}" is declared as "${prop.type}", but \`bind:this\` only binds it to ${formatList(elements)}. Declare "${suggested}" instead.`,
      prop.source,
    );
  }
}

function formatList(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function finalizeComponent(ctx: ParserContext, walk: ComponentWalkResult): ComponentParseResult {
  const dispatchedEvents = resolveDispatchedEvents(ctx, walk);

  normalizeRunesCallbackProps(ctx, dispatchedEvents.names);

  const props = buildProps(ctx);

  const slots = buildSlots(ctx);

  resolveGenerics(ctx, props, slots);
  const tagTypes = tagTypeParameters(ctx, props);
  typeFromTagTypeParameters(ctx, props, tagTypes);

  const moduleExports = Array.from(ctx.moduleExports.values());
  const events = serializeEvents(ctx);
  const typedefs = Array.from(ctx.typedefs.values());
  const contexts = Array.from(ctx.contexts.values());

  recordUnknownPropTypes(ctx, props);
  recordBindThisTypeMismatches(ctx, props, tagTypes);
  replaceInvalidTypes(ctx, { props, moduleExports, events, slots, typedefs, contexts });
  trackJsDocTypes(ctx, { props, moduleExports, events, slots, typedefs, contexts });

  const unfollowableEscapes = queueDispatcherEscapes(ctx, walk);
  recordOrphanJsDocEvents(ctx, dispatchedEvents, unfollowableEscapes);
  recordUnrenderedJsDocSlots(ctx);

  for (const { call, dispatcherName } of unfollowableEscapes) {
    const callee = sourceForExpression(ctx, call.callee) ?? "";
    recordDiagnostic(
      ctx,
      "dispatch-escapes",
      dispatcherName,
      `\`${dispatcherName}\` is passed to \`${callee}\`, which sveld can't follow: it only reads a function imported from another module, by name, as its default export, or through a namespace import. Document the events dispatched there with @event tags.`,
      sourceRangeFromNode(ctx, call),
    );
  }

  recordUnresolvedRestProps(ctx);
  recordInternalTypedefReferences(ctx, { props, moduleExports, typedefs, events, slots, contexts });

  const parsedComponent: ParsedComponent = {
    source: sourceRangeFromOffsets(ctx, 0, ctx.source?.length),
    syntaxMode: ctx.syntaxMode,
    ...(ctx.scriptLanguage ? { scriptLanguage: ctx.scriptLanguage } : {}),
    props,
    moduleExports,
    slots,
    events,
    typedefs,
    generics: ctx.generics,
    rest_props: ctx.rest_props,
    extends: ctx.extends,
    componentComment: ctx.componentComment,
    componentCommentSource: ctx.componentCommentSource,
    contexts,
    customElementTag: ctx.customElementTag,
    customElement: ctx.customElement,
    ...(ctx.cssParts.length > 0 ? { cssParts: ctx.cssParts.slice() } : {}),
    ...(ctx.cssProperties.length > 0 ? { cssProperties: ctx.cssProperties.slice() } : {}),
    diagnostics: ctx.diagnosticRecords.slice(),
  };

  const typeScriptMetadata = buildTypeScriptMetadata(ctx, (name) => localValueType(ctx, name));
  if (typeScriptMetadata) parsedComponent[PARSED_COMPONENT_TYPE_SCRIPT_METADATA] = typeScriptMetadata;
  if (ctx.propIgnoreCodes.size > 0) {
    parsedComponent[PARSED_COMPONENT_PROP_IGNORES] = Object.fromEntries(ctx.propIgnoreCodes);
  }

  const pending = buildPendingCrossFileCandidates(ctx);
  return pending ? { component: parsedComponent, pending } : { component: parsedComponent };
}
