import { readFile } from "node:fs/promises";
import path from "node:path";
import { isObject } from "./ast-guards";
import type { ComponentDocApi, ComponentDocs } from "./bundle";
import type { SveldRuntimeOptions } from "./load-config";
import type { EntryExports } from "./parse-entry-exports";
import { parseObjectTypeLiteralMembers } from "./parser/object-type-literal";
import { formatJsonOutput } from "./path";
import {
  indexOfClosingBracket,
  indexOfTopLevel,
  indexOfTopLevelArrow,
  isTupleType,
  normalizeTypeText,
  splitTopLevel,
  unwrapParens,
} from "./type-text";
import {
  buildComponentApiDocument,
  COMPONENT_API_SCHEMA_VERSION,
  type ComponentApiDocument,
} from "./writer/document-model";
import { computeEventTypeString, isAccessorProp } from "./writer/writer-ts-definitions-core";

const PARAM_NAME_SPLIT_REGEX = /[:=]/;
// `HTMLElementTagNameMap[Tag]` counts too, since that's how a generic
// tag's type is written.
const HTML_ELEMENT_SUBTYPE_REGEX = /^HTML\w+Element$|^HTMLElementTagNameMap\[[\w$]+\]$/;
const SVG_ELEMENT_SUBTYPE_REGEX = /^SVG\w+Element$/;
// Word runs, so a type splits on the same boundary a typedef name needs.
const IDENTIFIER_REGEX = /[\w$]+/g;

const CUSTOM_EVENT_DETAIL_REGEX = /^CustomEvent<([\s\S]*)>$/;
const STRING_LITERAL_REGEX = /^(["'])(?:\\.|(?!\1).)*\1$/;
const NUMBER_LITERAL_REGEX = /^-?\d+(?:\.\d+)?$/;
const GENERIC_ARRAY_REGEX = /^(Readonly)?Array</;

type Prop = ComponentDocApi["props"][number];
type Event = ComponentDocApi["events"][number];
type Slot = ComponentDocApi["slots"][number];
type Context = NonNullable<ComponentDocApi["contexts"]>[number];

export type SemverBump = "major" | "minor" | "patch" | "none";

/** Minimum bump `--check-level` fails the run on. */
export type CheckLevel = "major" | "minor" | "patch";

/** One API diff between the committed snapshot and the current parse. */
export interface ApiChange {
  /**
   * Component `moduleName` this change belongs to, or `"*"` for the entry
   * barrel's own exports and document-wide notices.
   */
  component: string;
  kind:
    | "component"
    | "prop"
    | "moduleExport"
    | "event"
    | "slot"
    | "context"
    | "typedef"
    | "shape"
    | "entryExport"
    | "schema";
  /**
   * Prop, event, slot, context key, typedef, shape-field, or entry export
   * name, when applicable.
   */
  name?: string;
  /**
   * For `kind: "context"`, the context property the change is about. Absent
   * when it's the context as a whole.
   */
  property?: string;
  bump: SemverBump;
  message: string;
}

export interface CheckResult {
  /** `false` when there was nothing on disk to diff against (e.g. first run). */
  snapshotExists: boolean;
  snapshotFile: string;
  changes: ApiChange[];
  /** Highest bump across all changes. */
  bump: SemverBump;
}

const DEFAULT_SNAPSHOT_FILE = "COMPONENT_API.json";

const BUMP_RANK: Record<SemverBump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

function maxBump(a: SemverBump, b: SemverBump): SemverBump {
  return BUMP_RANK[b] > BUMP_RANK[a] ? b : a;
}

function highestBump(changes: ApiChange[]): SemverBump {
  return changes.reduce<SemverBump>((bump, change) => maxBump(bump, change.bump), "none");
}

export function bumpMeetsLevel(bump: SemverBump, level: CheckLevel): boolean {
  return BUMP_RANK[bump] >= BUMP_RANK[level];
}

function splitUnionMembers(type: string): Set<string> {
  const text = unwrapParens(normalizeTypeText(type));
  // In `() => A | B`, the `|` belongs to the return type.
  if (indexOfTopLevelArrow(text) !== -1) return new Set([text]);
  return new Set(
    splitTopLevel(text, "|")
      .map((member) => unwrapParens(member))
      .filter((member) => member.length > 0),
  );
}

// Only two function types, array types or object-type literals compare
// here; any other pair gives `undefined`, so the caller falls back to
// union members.
function classifyCoreChange(oldCore: string, newCore: string, readOnly: boolean): SemverBump | undefined {
  const oldFn = parseFunctionType(oldCore);
  const newFn = parseFunctionType(newCore);
  if (oldFn && newFn) return classifyFunctionTypeChange(oldFn, newFn, readOnly);
  const arrayBump = classifyArrayChange(parseArrayType(oldCore), parseArrayType(newCore), readOnly);
  if (arrayBump !== undefined) return arrayBump;
  return classifyObjectChange(oldCore, newCore, readOnly);
}

function isDomElementSubtype(narrower: string, wider: string): boolean {
  if (narrower === wider) return false;
  if (wider === "HTMLElement") return HTML_ELEMENT_SUBTYPE_REGEX.test(narrower);
  if (wider === "SVGElement") return SVG_ELEMENT_SUBTYPE_REGEX.test(narrower);
  if (wider === "Element") {
    return (
      narrower === "HTMLElement" ||
      narrower === "SVGElement" ||
      narrower === "MathMLElement" ||
      HTML_ELEMENT_SUBTYPE_REGEX.test(narrower) ||
      SVG_ELEMENT_SUBTYPE_REGEX.test(narrower)
    );
  }
  return false;
}

function isLiteralOf(member: string, primitive: string): boolean {
  if (primitive === "string") return STRING_LITERAL_REGEX.test(member);
  if (primitive === "number") return NUMBER_LITERAL_REGEX.test(member);
  return primitive === "boolean" && (member === "true" || member === "false");
}

// A member is covered when a supertype of it is in `members`, since that
// supertype already admits it.
function isCoveredBy(member: string, members: Iterable<string>): boolean {
  for (const other of members) {
    if (isDomElementSubtype(member, other) || isLiteralOf(member, other)) return true;
  }
  return false;
}

interface ParsedFunctionType {
  params: string[];
  returnType: string;
}

// Split textually, without a parser, so only a type shaped like
// `(a: string) => void` parses.
function parseFunctionType(type: string): ParsedFunctionType | undefined {
  const arrowIndex = indexOfTopLevelArrow(type);
  if (arrowIndex === -1) return undefined;

  const paramsPart = type.slice(0, arrowIndex).trim();
  const returnType = type.slice(arrowIndex + 2).trim();
  if (!paramsPart.startsWith("(") || !paramsPart.endsWith(")")) return undefined;

  const inner = paramsPart.slice(1, -1).trim();
  const params = inner.length === 0 ? [] : splitTopLevel(inner, ",").map((param) => param.trim());

  return { params, returnType };
}

function isOptionalParam(param: string): boolean {
  const name = param.split(PARAM_NAME_SPLIT_REGEX, 1)[0] ?? "";
  return name.trimEnd().endsWith("?");
}

// An optional param gains `| undefined`, so one that becomes optional
// compares like a union that gains `undefined`. A rest param or one
// without a type has none.
function paramType(param: string): string | undefined {
  if (param.startsWith("...")) return undefined;
  const colonIndex = indexOfTopLevel(param, ":");
  if (colonIndex === -1) return undefined;
  const type = param.slice(colonIndex + 1).trim();
  return isOptionalParam(param) ? `(${type}) | undefined` : type;
}

// Param names don't count. With `readOnly` the consumer calls the function
// (an export, a slot or event value), so it writes the params and reads
// the return; otherwise it writes the function (a callback prop), and the
// reverse holds. A removed param always breaks. A new one is additive for
// a callback, which can ignore it, and for a call only when it's optional.
function classifyFunctionTypeChange(
  oldFn: ParsedFunctionType,
  newFn: ParsedFunctionType,
  readOnly: boolean,
): SemverBump {
  if (newFn.params.length < oldFn.params.length) return "major";

  // A function typed to return `void` may return anything, so a callback's
  // new `void` return accepts what callers wrote, and code that got nothing
  // back from a function ignores what it now returns.
  let bump =
    (readOnly ? oldFn : newFn).returnType === "void"
      ? "none"
      : classifyTypeChange(oldFn.returnType, newFn.returnType, { readOnly });

  for (let i = 0; i < oldFn.params.length; i++) {
    const oldParam = paramType(oldFn.params[i]);
    const newParam = paramType(newFn.params[i]);
    if (oldParam === undefined || newParam === undefined) {
      if (normalizeTypeText(oldFn.params[i]) !== normalizeTypeText(newFn.params[i])) return "major";
      continue;
    }
    bump = maxBump(bump, classifyTypeChange(oldParam, newParam, { readOnly: !readOnly }));
  }

  const addedParams = newFn.params.slice(oldFn.params.length);
  if (addedParams.length > 0) {
    bump = maxBump(bump, !readOnly || addedParams.every(isOptionalParam) ? "minor" : "major");
  }
  return bump;
}

interface ParsedArrayType {
  readonly: boolean;
  /** The element type of `T[]`, or each element of a tuple. */
  elements: string[];
  tuple: boolean;
}

// A tuple with named, optional or rest elements isn't read, so it gets
// `undefined` like any non-array type.
function parseArrayType(type: string): ParsedArrayType | undefined {
  let text = normalizeTypeText(type);
  let isReadonly = false;
  if (text.startsWith("readonly ")) {
    isReadonly = true;
    text = text.slice("readonly ".length);
  }

  const generic = GENERIC_ARRAY_REGEX.exec(text);
  if (generic) {
    const openIndex = generic[0].length - 1;
    if (isReadonly || indexOfClosingBracket(text, openIndex) !== text.length - 1) return undefined;
    return { readonly: generic[1] !== undefined, elements: [text.slice(openIndex + 1, -1)], tuple: false };
  }

  if (isTupleType(text)) {
    const inner = text.slice(1, -1).trim();
    const elements = inner === "" ? [] : splitTopLevel(inner, ",").map((element) => element.trim());
    if (elements.some((element) => element.startsWith("...") || indexOfTopLevel(element, ":?") !== -1)) {
      return undefined;
    }
    return { readonly: isReadonly, elements, tuple: true };
  }

  // `A | B[]` is `A | (B[])`, so the element can't have a top-level space
  // or operator.
  if (!text.endsWith("[]")) return undefined;
  const element = text.slice(0, -2);
  if (element === "" || indexOfTopLevel(element, " |&") !== -1) return undefined;
  return { readonly: isReadonly, elements: [element], tuple: false };
}

// A readonly array accepts a mutable one, so gaining `readonly` widens the
// type: additive where the consumer writes it, breaking where it reads it.
// A tuple that changes length breaks. `undefined` unless both sides are
// arrays, or both are tuples.
function classifyArrayChange(
  oldArray: ParsedArrayType | undefined,
  newArray: ParsedArrayType | undefined,
  readOnly: boolean,
): SemverBump | undefined {
  if (!oldArray || !newArray || oldArray.tuple !== newArray.tuple) return undefined;
  if (oldArray.elements.length !== newArray.elements.length) return "major";

  let bump: SemverBump = "none";
  if (oldArray.readonly !== newArray.readonly) bump = newArray.readonly === readOnly ? "major" : "minor";
  for (let i = 0; i < oldArray.elements.length; i++) {
    bump = maxBump(bump, classifyTypeChange(oldArray.elements[i], newArray.elements[i], { readOnly }));
  }
  return bump;
}

// A removed member always breaks. Where the consumer writes the type (a
// prop), a member that's new and optional, or became optional, is
// additive, and a new required one breaks. With `readOnly`, any new member
// is additive, and one that became optional or `readonly` breaks.
// `undefined` unless both sides split into members.
function classifyObjectChange(oldType: string, newType: string, readOnly: boolean): SemverBump | undefined {
  const oldMembers = parseObjectTypeLiteralMembers(oldType, { withReadonly: true });
  const newMembers = parseObjectTypeLiteralMembers(newType, { withReadonly: true });
  if (!oldMembers || !newMembers) return undefined;

  const { added, removed, common } = matchByKey(oldMembers, newMembers, (member) => member.name);
  if (removed.length > 0) return "major";
  if (!readOnly && added.some(([, member]) => !member.optional)) return "major";

  let bump: SemverBump = added.length > 0 ? "minor" : "none";
  for (const [, oldMember, newMember] of common) {
    if (oldMember.optional !== newMember.optional) {
      bump = maxBump(bump, newMember.optional === readOnly ? "major" : "minor");
    }
    // Code that assigns to a member it read breaks when the member becomes
    // readonly. Assignability ignores `readonly`, so a written type
    // doesn't care.
    if (readOnly && oldMember.readonly !== newMember.readonly) {
      bump = maxBump(bump, newMember.readonly ? "major" : "minor");
    }
    bump = maxBump(bump, classifyTypeChange(oldMember.type, newMember.type, { readOnly }));
  }
  return bump;
}

// Layout and comments don't count. Function types and object-type literals
// compare by their parts, also as the one changed member of a union;
// otherwise only top-level union members count, and a DOM element type
// counts as covered by its supertype. Where the consumer writes the type
// (a prop), a gained member is additive and a lost one breaks. With
// `readOnly` (an event's `detail`, a slot's props) the rule flips, since
// code that handles every old member breaks on a new one; an object type
// gaining a member stays additive. Other structural changes break: when in
// doubt, call it major, as cargo-semver-checks does.
function classifyTypeChange(
  oldType: string | undefined,
  newType: string | undefined,
  { readOnly = false } = {},
): SemverBump {
  if (oldType === newType) return "none";
  if (oldType === undefined || newType === undefined) return "major";

  if (normalizeTypeText(oldType) === normalizeTypeText(newType)) return "none";

  const wholeBump = classifyCoreChange(unwrapParens(oldType), unwrapParens(newType), readOnly);
  if (wholeBump !== undefined) return wholeBump;

  // A DOM element subtype next to its supertype adds nothing, so dropping
  // `HTMLTableElement` from `HTMLElement | HTMLTableElement` isn't
  // a narrowing.
  return classifyMemberSetChange(splitUnionMembers(oldType), splitUnionMembers(newType), readOnly);
}

// A gained member breaks only where the consumer reads the type, and a
// lost one only where it writes it.
function classifyMemberSetChange(oldMembers: Set<string>, newMembers: Set<string>, readOnly: boolean): SemverBump {
  const gained = [...newMembers].filter((member) => !oldMembers.has(member) && !isCoveredBy(member, oldMembers));
  const lost = [...oldMembers].filter((member) => !newMembers.has(member) && !isCoveredBy(member, newMembers));

  // One member changed in place, such as the object
  // in `boolean | { a?: number }`.
  if (gained.length === 1 && lost.length === 1) {
    const pairBump = classifyCoreChange(lost[0], gained[0], readOnly);
    if (pairBump !== undefined) return pairBump;
  }

  const [narrowed, widened] = readOnly ? [gained, lost] : [lost, gained];
  if (narrowed.length > 0) return "major";
  return widened.length > 0 ? "minor" : "none";
}

function isReadOnlyMember(kind: "prop" | "moduleExport", prop: Prop): boolean {
  return kind === "moduleExport" || isAccessorProp(prop);
}

// `bind:` works only with runes `$bindable()` or
// legacy `@bindable writable`.
function isWritableBinding(prop: Prop): boolean {
  return prop.bindable === true || prop.binding === "writable";
}

// invariant: pairs come in `oldItems` order.
function matchByKey<T>(oldItems: T[], newItems: T[], key: (item: T) => string) {
  const oldByKey = new Map(oldItems.map((item) => [key(item), item]));
  const newByKey = new Map(newItems.map((item) => [key(item), item]));
  const added = [...newByKey].filter(([name]) => !oldByKey.has(name));
  const removed = [...oldByKey.keys()].filter((name) => !newByKey.has(name));
  const common: [name: string, oldItem: T, newItem: T][] = [];
  for (const [name, oldItem] of oldByKey) {
    const newItem = newByKey.get(name);
    if (newItem) common.push([name, oldItem, newItem]);
  }
  return { added, removed, common };
}

function changeRecorder(changes: ApiChange[], component: string, kind: ApiChange["kind"], label: string) {
  return (name: string, bump: SemverBump, change: string) =>
    changes.push({ component, kind, name, bump, message: `${label} "${name}" ${change}` });
}

function diffPropList(
  component: string,
  kind: "prop" | "moduleExport",
  oldProps: Prop[],
  newProps: Prop[],
): ApiChange[] {
  const changes: ApiChange[] = [];
  const push = changeRecorder(changes, component, kind, kind === "prop" ? "prop" : "export");
  const { added, removed, common } = matchByKey(oldProps, newProps, (prop) => prop.name);

  for (const [name, prop] of added) {
    push(name, prop.isRequired ? "major" : "minor", `added${prop.isRequired ? " (required)" : ""}`);
  }

  for (const name of removed) push(name, "major", "removed");

  for (const [name, oldProp, newProp] of common) {
    // An accessor is a class member, not a key of the props type, so moving
    // between the two breaks both `<X name={...} />` and `instance.name`.
    const newAccessor = isAccessorProp(newProp);
    if (kind === "prop" && isAccessorProp(oldProp) !== newAccessor) {
      push(name, "major", newAccessor ? "became a read-only accessor" : "stopped being a read-only accessor");
      continue;
    }

    if (oldProp.isRequired !== newProp.isRequired) {
      push(name, newProp.isRequired ? "major" : "minor", `became ${newProp.isRequired ? "required" : "optional"}`);
    }

    const readOnly = isReadOnlyMember(kind, oldProp) && isReadOnlyMember(kind, newProp);
    const typeBump = classifyTypeChange(oldProp.type, newProp.type, { readOnly });
    if (typeBump !== "none") {
      push(name, typeBump, `type changed from \`${oldProp.type ?? "unknown"}\` to \`${newProp.type ?? "unknown"}\``);
    }

    const newWritable = isWritableBinding(newProp);
    if (isWritableBinding(oldProp) !== newWritable) {
      push(
        name,
        newWritable ? "minor" : "major",
        newWritable ? "gained a writable binding" : "lost its writable binding",
      );
    }

    if (oldProp.value !== newProp.value && typeBump === "none") {
      push(name, "patch", `default changed from \`${oldProp.value ?? "none"}\` to \`${newProp.value ?? "none"}\``);
    }

    const newDeprecated = newProp.deprecated !== undefined;
    if ((oldProp.deprecated !== undefined) !== newDeprecated) {
      push(name, newDeprecated ? "minor" : "patch", newDeprecated ? "marked as deprecated" : "no longer deprecated");
    }

    // On a prop, `constant` is `kind === "const"`, so the accessor check above
    // covers a flip.
    if (kind === "moduleExport" && oldProp.constant !== newProp.constant) {
      push(name, "minor", newProp.constant ? "became constant" : "became mutable");
    }

    if (oldProp.reactive !== newProp.reactive) {
      push(name, "minor", newProp.reactive ? "became reactive" : "stopped being reactive");
    }
  }

  return changes;
}

// A union of events gets `undefined` too, since it isn't
// one `CustomEvent<T>`.
function customEventDetail(type: string): string | undefined {
  if (splitTopLevel(type, "|").length > 1) return undefined;
  return CUSTOM_EVENT_DETAIL_REGEX.exec(type)?.[1];
}

// Details compare only when both sides are `CustomEvent<…>`; else any
// change breaks.
function classifyEventTypeChange(oldType: string, newType: string): SemverBump {
  const oldDetail = customEventDetail(oldType);
  const newDetail = customEventDetail(newType);
  if (oldDetail === undefined || newDetail === undefined) return "major";
  return classifyTypeChange(oldDetail, newDetail, { readOnly: true });
}

function diffEvents(component: string, oldEvents: Event[], newEvents: Event[]): ApiChange[] {
  const changes: ApiChange[] = [];
  const push = changeRecorder(changes, component, "event", "event");
  const { added, removed, common } = matchByKey(oldEvents, newEvents, (event) => event.name);

  for (const [name] of added) push(name, "minor", "added");
  for (const name of removed) push(name, "major", "removed");

  for (const [name, oldEvent, newEvent] of common) {
    if (oldEvent.type !== newEvent.type) {
      push(name, "major", `changed from ${oldEvent.type} to ${newEvent.type}`);
      continue;
    }

    if (oldEvent.type === "forwarded" && newEvent.type === "forwarded") {
      const oldType = computeEventTypeString(oldEvent);
      const newType = computeEventTypeString(newEvent);
      const typeBump = oldType === newType ? "none" : classifyEventTypeChange(oldType, newType);
      if (typeBump !== "none") push(name, typeBump, `type changed from \`${oldType}\` to \`${newType}\``);
      continue;
    }

    const oldDetail = oldEvent.type === "dispatched" ? oldEvent.detail : undefined;
    const newDetail = newEvent.type === "dispatched" ? newEvent.detail : undefined;
    const detailBump = classifyTypeChange(oldDetail, newDetail, { readOnly: true });
    if (detailBump !== "none") {
      push(name, detailBump, `detail changed from \`${oldDetail ?? "unknown"}\` to \`${newDetail ?? "unknown"}\``);
    }
  }

  return changes;
}

function diffSlots(component: string, oldSlots: Slot[], newSlots: Slot[]): ApiChange[] {
  const changes: ApiChange[] = [];
  const push = changeRecorder(changes, component, "slot", "slot");
  const { added, removed, common } = matchByKey(oldSlots, newSlots, (slot) => slot.name ?? "default");

  for (const [name] of added) push(name, "minor", "added");
  for (const name of removed) push(name, "major", "removed");

  for (const [name, oldSlot, newSlot] of common) {
    const bump = classifyTypeChange(oldSlot.slot_props, newSlot.slot_props, { readOnly: true });
    if (bump !== "none") {
      push(name, bump, `props changed from \`${oldSlot.slot_props ?? "none"}\` to \`${newSlot.slot_props ?? "none"}\``);
    }
  }

  return changes;
}

function describeContextType(context: Context): string {
  return context.type === undefined ? "an object of properties" : `\`${context.type}\``;
}

// A context is read by `getContext`, so removing a property or changing
// its type breaks and adding one doesn't. A type change classifies like an
// event's `detail`: a union that gains a member breaks.
function diffContexts(component: string, oldContexts: Context[] = [], newContexts: Context[] = []): ApiChange[] {
  const changes: ApiChange[] = [];
  const record = changeRecorder(changes, component, "context", "context");
  const { added, removed, common } = matchByKey(oldContexts, newContexts, (context) => context.key);

  for (const [key] of added) record(key, "minor", "added");
  for (const key of removed) record(key, "major", "removed");

  for (const [key, oldContext, newContext] of common) {
    const push = (bump: SemverBump, change: string, property?: string) =>
      changes.push({
        component,
        kind: "context",
        name: key,
        ...(property === undefined ? {} : { property }),
        bump,
        message: `context "${key}" ${property === undefined ? "" : `property "${property}" `}${change}`,
      });

    if (oldContext.typeName !== newContext.typeName) {
      push("major", `type name changed from \`${oldContext.typeName}\` to \`${newContext.typeName}\``);
    }

    if (Boolean(oldContext.hasUnresolvedSpread) !== Boolean(newContext.hasUnresolvedSpread)) {
      push("major", `${newContext.hasUnresolvedSpread ? "gained" : "lost"} an unresolved spread`);
    }

    if (oldContext.type !== undefined || newContext.type !== undefined) {
      const bump = classifyTypeChange(oldContext.type, newContext.type, { readOnly: true });
      if (bump !== "none") {
        push(bump, `type changed from ${describeContextType(oldContext)} to ${describeContextType(newContext)}`);
      }
      continue;
    }

    const props = matchByKey(oldContext.properties, newContext.properties, (prop) => prop.name);

    for (const [name] of props.added) push("minor", "added", name);
    for (const name of props.removed) push("major", "removed", name);

    for (const [name, oldProp, newProp] of props.common) {
      if (oldProp.optional !== newProp.optional) {
        push(newProp.optional ? "major" : "minor", `became ${newProp.optional ? "optional" : "required"}`, name);
      }

      const typeBump = classifyTypeChange(oldProp.type, newProp.type, { readOnly: true });
      if (typeBump !== "none") {
        push(typeBump, `type changed from \`${oldProp.type}\` to \`${newProp.type}\``, name);
      }
    }
  }

  return changes;
}

// Ignored in a diff, since they hold JSDoc only.
const NON_SEMANTIC_KEYS = new Set(["description", "source", "componentCommentSource", "tags"]);

function dropNonSemantic(key: string, value: unknown): unknown {
  return NON_SEMANTIC_KEYS.has(key) ? undefined : value;
}

// Fields the other diffs don't cover. Any change breaks, unless it's new
// `rest_props` on a component that had none.
const SHAPE_FIELDS = ["generics", "rest_props", "extends"] as const;

function diffShape(component: string, oldComponent: ComponentDocApi, newComponent: ComponentDocApi): ApiChange[] {
  const changes: ApiChange[] = [];

  for (const field of SHAPE_FIELDS) {
    const oldJson = JSON.stringify(oldComponent[field], dropNonSemantic);
    const newJson = JSON.stringify(newComponent[field], dropNonSemantic);
    if (oldJson === newJson) continue;
    // Rest props only add attributes a caller may pass; own props keep
    // their types.
    if (field === "rest_props" && oldComponent.rest_props === undefined) {
      changes.push({ component, kind: "shape", name: field, bump: "minor", message: `"${field}" added` });
      continue;
    }
    changes.push({ component, kind: "shape", name: field, bump: "major", message: `"${field}" changed (breaking)` });
  }

  return changes;
}

type TypeDef = ComponentDocApi["typedefs"][number];

/**
 * Where a consumer meets a typedef: in values they pass in, values they
 * read, or both.
 */
interface TypedefUse {
  write: boolean;
  read: boolean;
}

function typedefBaseName(typedef: TypeDef): string {
  return typedef.name.split("<", 1)[0].trim();
}

function identifiers(type: string | undefined): Set<string> {
  return new Set(type?.match(IDENTIFIER_REGEX));
}

// Another component can reference a typedef through
// `import("./A.svelte").Name`, so uses span every component given. A prop
// is written, or both when it's bindable; events and slots are read;
// contexts, module exports, and typedefs nothing references count as both.
// A type that holds a callback counts as both wherever it sits, since the
// consumer reads what it writes and the reverse. A typedef inherits the
// uses of every typedef that mentions it.
function typedefUses(components: ComponentDocApi[], names: string[]): Map<string, TypedefUse> {
  const uses = new Map(names.map((name) => [name, { write: false, read: false }]));
  const mark = (type: string | undefined, use: TypedefUse) => {
    for (const name of identifiers(type)) {
      const current = uses.get(name);
      if (!current) continue;
      current.write ||= use.write;
      current.read ||= use.read;
    }
  };
  const both = { write: true, read: true };
  const write = { write: true, read: false };
  const read = { write: false, read: true };
  const markAt = (type: string | undefined, use: TypedefUse) => mark(type, type?.includes("=>") ? both : use);

  for (const component of components) {
    for (const prop of component.props) markAt(prop.type, isWritableBinding(prop) ? both : write);
    for (const prop of component.moduleExports) mark(prop.type, both);
    for (const event of component.events) markAt("detail" in event ? event.detail : undefined, read);
    for (const slot of component.slots) markAt(slot.slot_props, read);
    for (const context of component.contexts ?? []) {
      mark(context.type, both);
      for (const property of context.properties) mark(property.type, both);
    }
  }

  const typedefs = components.flatMap((component) =>
    component.typedefs.map((typedef) => ({
      name: typedefBaseName(typedef),
      callback: typedef.type.includes("=>"),
      mentioned: [...identifiers(typedef.type)].filter((name) => uses.has(name)),
    })),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const { name: outerName, callback, mentioned } of typedefs) {
      const outer = uses.get(outerName);
      if (!outer) continue;
      for (const name of mentioned) {
        const inner = uses.get(name);
        if (!inner || name === outerName) continue;
        const write = inner.write || outer.write || (callback && outer.read);
        const read = inner.read || outer.read || (callback && outer.write);
        if (write !== inner.write || read !== inner.read) {
          inner.write = write;
          inner.read = read;
          changed = true;
        }
      }
    }
  }

  for (const use of uses.values()) {
    if (!use.write && !use.read) Object.assign(use, both);
  }
  return uses;
}

// Only where the consumer meets a changed typedef matters (see
// `typedefUses`); met both ways, the stricter result wins. Doc comments
// and layout inside the type don't count.
function diffTypedefs(
  component: string,
  oldComponent: ComponentDocApi,
  newComponent: ComponentDocApi,
  uses: () => Map<string, TypedefUse>,
): ApiChange[] {
  const changes: ApiChange[] = [];
  const push = changeRecorder(changes, component, "typedef", "typedef");
  const { added, removed, common } = matchByKey(oldComponent.typedefs, newComponent.typedefs, typedefBaseName);

  for (const [name] of added) push(name, "minor", "added");
  for (const name of removed) push(name, "major", "removed");

  for (const [name, oldTypedef, newTypedef] of common) {
    if (oldTypedef.name !== newTypedef.name) {
      push(name, "major", `type parameters changed from \`${oldTypedef.name}\` to \`${newTypedef.name}\``);
      continue;
    }
    const oldType = normalizeTypeText(oldTypedef.type);
    const newType = normalizeTypeText(newTypedef.type);
    if (oldType === newType) continue;
    const use = uses().get(name) ?? { write: true, read: true };
    let bump: SemverBump = "none";
    if (use.write) bump = maxBump(bump, classifyTypeChange(oldType, newType));
    if (use.read) bump = maxBump(bump, classifyTypeChange(oldType, newType, { readOnly: true }));
    if (bump === "none") continue;
    push(name, bump, `type changed from \`${oldType}\` to \`${newType}\``);
  }

  return changes;
}

function diffComponent(
  oldComponent: ComponentDocApi,
  newComponent: ComponentDocApi,
  typedefUsesOnce: () => Map<string, TypedefUse>,
): ApiChange[] {
  const name = newComponent.moduleName;
  return [
    ...diffPropList(name, "prop", oldComponent.props, newComponent.props),
    ...diffPropList(name, "moduleExport", oldComponent.moduleExports, newComponent.moduleExports),
    ...diffEvents(name, oldComponent.events, newComponent.events),
    ...diffSlots(name, oldComponent.slots, newComponent.slots),
    ...diffContexts(name, oldComponent.contexts, newComponent.contexts),
    ...diffTypedefs(name, oldComponent, newComponent, typedefUsesOnce),
    ...diffShape(name, oldComponent, newComponent),
  ];
}

// `const`, `let` and `var` are the same to an importer.
const VARIABLE_KINDS = new Set(["const", "let", "var"]);

// An export is read, and a type may be written as well.
function diffEntryExports(oldExports: EntryExports, newExports: EntryExports): ApiChange[] {
  const changes: ApiChange[] = [];
  const push = changeRecorder(changes, "*", "entryExport", "entry export");
  const { added, removed, common } = matchByKey(oldExports, newExports, (entry) => entry.name);

  for (const [name] of added) push(name, "minor", "added");
  for (const name of removed) push(name, "major", "removed");

  for (const [name, oldExport, newExport] of common) {
    const bothVariables = VARIABLE_KINDS.has(oldExport.kind) && VARIABLE_KINDS.has(newExport.kind);
    if (oldExport.kind !== newExport.kind && !bothVariables) {
      push(name, "major", `changed from \`${oldExport.kind}\` to \`${newExport.kind}\``);
      continue;
    }
    if (oldExport.isTypeOnly !== newExport.isTypeOnly) {
      push(name, newExport.isTypeOnly ? "major" : "minor", `became ${newExport.isTypeOnly ? "type-only" : "a value"}`);
    }
    let bump = classifyTypeChange(oldExport.type, newExport.type, { readOnly: true });
    if (newExport.isTypeOnly) bump = maxBump(bump, classifyTypeChange(oldExport.type, newExport.type));
    if (bump === "none") continue;
    push(name, bump, `type changed from \`${oldExport.type ?? "unknown"}\` to \`${newExport.type ?? "unknown"}\``);
  }

  return changes;
}

/**
 * Diffs two `COMPONENT_API.json` documents and assigns a semver bump to
 * each change.
 */
export function diffApiDocuments(previous: ComponentApiDocument, next: ComponentApiDocument): ApiChange[] {
  const changes: ApiChange[] = [];
  const { added, removed, common } = matchByKey(
    previous.components,
    next.components,
    (component) => component.moduleName,
  );

  for (const [name] of added) {
    changes.push({ component: name, kind: "component", bump: "minor", message: `component "${name}" added` });
  }

  for (const name of removed) {
    changes.push({ component: name, kind: "component", bump: "major", message: `component "${name}" removed` });
  }

  // Built on first use: only a changed typedef needs it.
  const everyComponent = [...previous.components, ...next.components];
  let uses: Map<string, TypedefUse> | undefined;
  const typedefUsesOnce = () => {
    uses ??= typedefUses(everyComponent, [...new Set(everyComponent.flatMap((c) => c.typedefs.map(typedefBaseName)))]);
    return uses;
  };
  for (const [, oldComponent, newComponent] of common) {
    changes.push(...diffComponent(oldComponent, newComponent, typedefUsesOnce));
  }

  changes.push(...diffEntryExports(previous.exports ?? [], next.exports ?? []));
  return changes;
}

// A snapshot is trusted to have the document's shape once its
// `schemaVersion` matches, since `runCheck` checks no other field before
// it diffs.
function isCurrentSnapshot(value: unknown): value is ComponentApiDocument {
  return isObject(value) && value.schemaVersion === COMPONENT_API_SCHEMA_VERSION;
}

// `null` when there's no file, and also for a file holding JSON `null`, so
// both read as missing.
async function readSnapshot(snapshotFile: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await readFile(path.resolve(snapshotFile), "utf-8");
  } catch (error) {
    if (isObject(error) && error.code === "ENOENT") return null;
    throw error;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    throw new Error(`sveld: could not parse "${snapshotFile}" as JSON. Is it a sveld COMPONENT_API.json snapshot?`);
  }
}

export interface RunCheckOptions {
  /**
   * Entry-barrel exports when `documentExports` is on. When absent, the
   * snapshot's aren't compared.
   */
  entryExports?: EntryExports;
}

export function resolveCheckSnapshotFile(options: Pick<SveldRuntimeOptions, "check" | "jsonOptions">): string {
  if (typeof options.check === "string") return options.check;
  return options.jsonOptions?.outFile ?? DEFAULT_SNAPSHOT_FILE;
}

// Only then is a missing snapshot the first run rather than a
// misconfigured path, as with `sveld --json --check`.
export function writesCheckSnapshot(
  options: Pick<SveldRuntimeOptions, "json" | "jsonOptions" | "stdout">,
  snapshotFile: string,
): boolean {
  if (!options.json || options.stdout || options.jsonOptions?.outDir) return false;
  return path.resolve(options.jsonOptions?.outFile ?? DEFAULT_SNAPSHOT_FILE) === path.resolve(snapshotFile);
}

/**
 * Diffs the current component set against a committed `COMPONENT_API.json`
 * snapshot and assigns a semver bump to each change. Returns
 * `snapshotExists: false` when no snapshot file exists yet.
 */
export async function runCheck(
  components: ComponentDocs,
  snapshotFile: string,
  options: RunCheckOptions = {},
): Promise<CheckResult> {
  const previous = await readSnapshot(snapshotFile);
  if (previous === null) {
    return { snapshotExists: false, snapshotFile, changes: [], bump: "none" };
  }

  if (!isCurrentSnapshot(previous)) {
    const found = isObject(previous) ? previous.schemaVersion : undefined;
    return {
      snapshotExists: true,
      snapshotFile,
      changes: [
        {
          component: "*",
          kind: "schema",
          bump: "none",
          message: `snapshot schemaVersion ${String(found)} differs from ${COMPONENT_API_SCHEMA_VERSION}; regenerate the snapshot`,
        },
      ],
      bump: "none",
    };
  }

  const next = buildComponentApiDocument(components, { entryExports: options.entryExports });
  const changes = diffApiDocuments(options.entryExports ? previous : { ...previous, exports: undefined }, next);

  return { snapshotExists: true, snapshotFile, changes, bump: highestBump(changes) };
}

const BUMP_LABELS: Record<SemverBump, string> = {
  major: "BREAKING",
  minor: "additive",
  patch: "patch",
  none: "no change",
};

/** Groups changes by component for CLI output. */
export function formatCheckReport(result: CheckResult): string {
  if (!result.snapshotExists) {
    const generate =
      result.snapshotFile === DEFAULT_SNAPSHOT_FILE
        ? "`sveld --json`"
        : `\`sveld --json\` with \`jsonOptions.outFile: "${result.snapshotFile}"\``;
    return `sveld --check: no snapshot found at "${result.snapshotFile}". Generate it with ${generate} and commit it.`;
  }

  if (result.changes.length === 0) {
    return `sveld --check: no API changes detected against "${result.snapshotFile}".`;
  }

  const total = result.changes.length;
  const lines = [
    `sveld --check: ${total} API change${total === 1 ? "" : "s"} detected against "${result.snapshotFile}".`,
    `Suggested semver bump: ${result.bump}.`,
  ];

  for (const [component, changes] of Map.groupBy(result.changes, (change) => change.component)) {
    lines.push("", `  ${component}`);
    for (const change of changes) {
      const label = change.kind === "schema" ? "schema" : BUMP_LABELS[change.bump];
      lines.push(`    [${label}] ${change.message}`);
    }
  }

  return lines.join("\n");
}

/**
 * Envelope schema version for {@link CheckReportJson}. Bump when the shape
 * of `CheckResult` changes incompatibly.
 */
export const CHECK_REPORT_SCHEMA_VERSION = 1;

/**
 * `CheckResult`, serialized for stream consumers with a
 * `kind` discriminator.
 */
export type CheckReportJson = CheckResult & { kind: "check-report"; schemaVersion: typeof CHECK_REPORT_SCHEMA_VERSION };

/** Serializes a `CheckResult` as JSON, for `--format=json --check`. */
export function formatCheckReportJson(result: CheckResult): string {
  const document: CheckReportJson = { kind: "check-report", schemaVersion: CHECK_REPORT_SCHEMA_VERSION, ...result };
  return formatJsonOutput(document);
}
