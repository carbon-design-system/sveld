/**
 * Parse phase 3: one walk over the instance script and the template.
 * Records props, slots, forwarded events, contexts, bindings, and rest
 * props, and collects the calls that phase 4 ({@link finalizeComponent})
 * turns into dispatched events once the dispatcher's name is known.
 */
import type { AST, CallExpression, Expression, SimpleCallExpression, Super, TSNode } from "svelte-ast";
import { SKIP, type Visitor, walk as walkTree } from "svelte-ast/walk";
import {
  isCallExpressionNamed,
  isComponentLikeType,
  isElementLikeType,
  isIdentifier,
  isMemberExpression,
} from "../ast-guards";
import type { ElementNamespace } from "../element-tag-map";
import type { ComponentElement, ComponentInlineElement, SlotProps, SlotPropValue } from "../model";
import type { ParserContext } from "./context";
import { parseSetContextCall } from "./contexts";
import { detailNamesBoundInNestedScope, type HostDispatch, parseHostDispatchEventCall } from "./events";
import { addInstanceExports } from "./exports";
import { collectRestPropsObjectLocals, maybeSetRestProps } from "./rest-props";
import { parseRunesPropsDeclaration } from "./runes-props";
import {
  createScopeWalkState,
  enterNestedScopeDeclarationNode,
  initComponentScope,
  isBoundInNestedScope,
  isCalleeBoundInNestedScope,
  isScopeOwner,
  leaveNestedScopeDeclarationNode,
  markReactivePropsFromMutationTarget,
  resolveIdentifierToReactiveProp,
} from "./scopes";
import {
  addSlot,
  buildSlotPropsFromObjectExpression,
  extractRenderTagInfo,
  mergeSlotPropsSpread,
  renderTagCall,
  slotKey,
  slotPropValueFromExpression,
} from "./slots";
import { sourceAtPos, sourceRangeFromNode } from "./source-position";
import { importedBindingByName } from "./value-imports";
import { resolveLocalVarJSDoc } from "./variable-jsdoc";
import { isTypeOnlySubtree, nodeTypeGuard } from "./walk";

const COMPONENT_COMMENT_REGEX = /^@component/;
const CARRIAGE_RETURN_REGEX = /\r/g;

// The node types `walkComponent`'s `enter` acts on; its `switch` must
// handle each.
const isMainWalkNode = nodeTypeGuard([
  "AssignmentExpression",
  "UpdateExpression",
  "CallExpression",
  "SpreadAttribute",
  "VariableDeclaration",
  "ExportNamedDeclaration",
  "Comment",
  "SlotElement",
  "RenderTag",
  "OnDirective",
  "BindDirective",
]);

// Where a declaration isn't in a scope `enterNestedScopeDeclarationNode`
// builds: a script's top level, and a template tag.
const UNSCOPED_DECLARATION_PARENTS = new Set(["Program", "ExportNamedDeclaration", "ConstTag", "DeclarationTag"]);

/**
 * A call to a named function: a dispatch once the dispatcher's name
 * is known.
 */
interface NamedCall {
  name: string;
  arguments: CallExpression["arguments"];
  node: CallExpression;
  /** Event and detail names a nested scope binds here, read while the scopes are live. */
  nestedBoundDetailNames: Set<string> | undefined;
}

/** A `const dispatch = createEventDispatcher()`. */
interface Dispatcher {
  name: string;
  declaratorNode: unknown;
  typeArgument: TSNode | undefined;
  /** Read during the walk, while a dispatcher in a function is in scope. */
  jsdoc: ReturnType<typeof resolveLocalVarJSDoc>;
}

/**
 * What the component walk collects for {@link finalizeComponent}, beyond
 * what it writes to `ctx`.
 */
export interface ComponentWalkResult {
  dispatchers: Dispatcher[];
  /** Locals bound to `$host()`. */
  hostLocalNames: Set<string>;
  hostDispatches: HostDispatch[];
  /** Source ranges resolve lazily: most calls aren't dispatches. */
  callees: NamedCall[];
  /**
   * Every call with arguments, any callee: checked for the dispatcher
   * escaping once its name is known.
   */
  callsWithArguments: CallExpression[];
  /**
   * Those whose callee a function parameter or nested declaration binds, so
   * it isn't an import.
   */
  locallyBoundCalls: Set<CallExpression>;
}

function parentIdName(parent: AST.SvelteNode | null): string | undefined {
  return parent && "id" in parent && parent.id && "name" in parent.id ? parent.id.name : undefined;
}

/** What an identifier callee is called in Svelte, for `import { setContext as set } from "svelte"`. */
function svelteCalleeName(ctx: ParserContext, name: string | undefined): string | undefined {
  const binding = name === undefined ? undefined : ctx.valueImportBindingsByLocalName.get(name);
  return binding?.source === "svelte" ? binding.importedName : name;
}

function enterCallExpression(
  ctx: ParserContext,
  walk: ComponentWalkResult,
  callExpr: SimpleCallExpression,
  parent: AST.SvelteNode | null,
) {
  const calleeName = callExpr.callee.type === "Identifier" ? callExpr.callee.name : undefined;

  const svelteName = svelteCalleeName(ctx, calleeName);
  if (svelteName === "createEventDispatcher") {
    const name = parentIdName(parent);
    if (name !== undefined) {
      walk.dispatchers.push({
        name,
        declaratorNode: parent,
        typeArgument: callExpr.typeArguments?.params?.[0],
        jsdoc: resolveLocalVarJSDoc(ctx, name),
      });
    }
  }

  if (calleeName === "$host") {
    const name = parentIdName(parent);
    if (name !== undefined) walk.hostLocalNames.add(name);
  }

  if (svelteName === "setContext") {
    parseSetContextCall(ctx, callExpr, parent?.type === "ExpressionStatement" ? parent : null);
  }

  if (callExpr.arguments.length > 0) {
    walk.callsWithArguments.push(callExpr);
    if (isCalleeBoundInNestedScope(ctx, callExpr.callee)) walk.locallyBoundCalls.add(callExpr);
  }

  if (calleeName) {
    walk.callees.push({
      name: calleeName,
      arguments: callExpr.arguments,
      node: callExpr,
      nestedBoundDetailNames: detailNamesBoundInNestedScope(
        ctx,
        callExpr.arguments[0],
        detailNamesBoundInNestedScope(ctx, callExpr.arguments[1]),
      ),
    });
  }

  if (
    isMemberExpression(callExpr.callee) &&
    isIdentifier(callExpr.callee.property) &&
    callExpr.callee.property.name === "dispatchEvent" &&
    (isCallExpressionNamed(callExpr.callee.object, "$host") ||
      (isIdentifier(callExpr.callee.object) && walk.hostLocalNames.has(callExpr.callee.object.name)))
  ) {
    const hostDispatch = parseHostDispatchEventCall(ctx, callExpr);
    if (hostDispatch) {
      walk.hostDispatches.push(hostDispatch);
    }
  }
}

function slotPropValueFromAttribute(ctx: ParserContext, value: Exclude<AST.Attribute["value"], true>): SlotPropValue {
  // Only quoted or multi-chunk values are an array; `name={expr}` and
  // `{name}` are a bare tag.
  const first = Array.isArray(value) ? value[0] : value;
  if (first?.type === "Text") return { value: JSON.stringify(first.raw), replace: false };
  if (first?.type === "ExpressionTag") return slotPropValueFromExpression(ctx, first.expression);
  return { value: undefined, replace: false };
}

function addSlotElement(ctx: ParserContext, node: AST.SlotElement) {
  const nameAttribute = node.attributes.find((attr) => "name" in attr && attr.name === "name");
  const nameValue = nameAttribute && "value" in nameAttribute ? nameAttribute.value : undefined;
  const firstNameChunk = Array.isArray(nameValue) ? nameValue[0] : undefined;
  const slot_name = firstNameChunk?.type === "Text" ? firstNameChunk.data : undefined;
  const key = slotKey(slot_name);

  const slot_props: SlotProps = {};
  let slot_props_unresolved_spread = false;
  for (const attr of node.attributes) {
    if (attr.type === "SpreadAttribute") {
      const documented = ctx.jsDocSlots.has(key);
      if (!mergeSlotPropsSpread(ctx, slot_props, attr.expression, attr, documented)) {
        slot_props_unresolved_spread = true;
      }
      continue;
    }
    // Only attributes and `style:` directives have a `value`.
    if (!("value" in attr) || attr.name === "name" || attr.value === true) continue;
    slot_props[attr.name] = slotPropValueFromAttribute(ctx, attr.value);
  }

  const fallback = node.fragment.nodes
    .map(({ start, end }) => sourceAtPos(ctx, start, end) ?? "")
    .join("")
    .trim();

  ctx.renderedSlots.add(key);
  addSlot(ctx, {
    slot_name,
    slot_props,
    slot_props_unresolved_spread: slot_props_unresolved_spread || undefined,
    slot_fallback: fallback,
    source: sourceRangeFromNode(ctx, node),
  });
}

function addRenderTagSlot(ctx: ParserContext, node: AST.RenderTag) {
  const renderInfo = extractRenderTagInfo(ctx, node.expression);
  if (!renderInfo) {
    // Read so `{@render props[name]()}` counts, since it may render any
    // snippet prop.
    const { callee } = renderTagCall(node.expression);
    if (isMemberExpression(callee) && isIdentifier(callee.object) && ctx.wholePropsLocals.has(callee.object.name)) {
      ctx.slotsUntracked = true;
    }
    return;
  }

  // Positional arguments (`{@render row(item, index)}`) aren't slot props,
  // since the snippet prop's own `Snippet<[...]>` type describes them.
  const slot_name = renderInfo.publicName === "children" ? undefined : renderInfo.publicName;
  const key = slotKey(slot_name);
  const [first, ...rest] = renderInfo.arguments;
  let slot_props: SlotProps | undefined;
  let slot_props_unresolved_spread = false;
  if (first === undefined) {
    slot_props = {};
  } else if (rest.length === 0 && first.type === "ObjectExpression") {
    const built = buildSlotPropsFromObjectExpression(ctx, first, ctx.jsDocSlots.has(key));
    slot_props = built.slot_props;
    slot_props_unresolved_spread = built.hasUnresolvedSpread;
  }

  ctx.renderedSlots.add(key);

  if (slot_props !== undefined) {
    addSlot(ctx, {
      slot_name,
      slot_props,
      slot_props_unresolved_spread: slot_props_unresolved_spread || undefined,
      source: sourceRangeFromNode(ctx, node),
    });
  }

  if (slot_props !== undefined || ctx.slots.has(key)) {
    ctx.snippetPropLocals.add(renderInfo.trackingName);
  }
}

// A bare `on:event` (no handler) forwards the event. Dispatched events
// win, but only after the walk reconciles them.
function addForwardedEvent(ctx: ParserContext, node: AST.OnDirective, parent: AST.SvelteNode | null) {
  const eventName = node.name;
  if (node.expression != null || !eventName) return;
  if (parent == null || !("name" in parent) || typeof parent.name !== "string" || !parent.name) return;

  const element: ComponentInlineElement | ComponentElement = isComponentLikeType(parent.type)
    ? { type: "InlineComponent", name: parent.name }
    : { type: "Element", name: parent.name };

  ctx.forwardedEvents.set(eventName, element);

  if (ctx.events.has(eventName)) return;
  ctx.events.set(eventName, { type: "forwarded", name: eventName, element, source: sourceRangeFromNode(ctx, node) });
}

// `bind:this={refs[i]}` is the only member form that also types the
// prop, so it's flagged `indexed`.
function bindTarget(node: AST.BindDirective): { name: string; indexed: boolean } | undefined {
  const { expression } = node;
  if (expression.type === "Identifier") return { name: expression.name, indexed: false };
  if (expression.type !== "MemberExpression") return undefined;

  let root: Expression | Super = expression;
  while (root.type === "MemberExpression") root = root.object;
  if (root.type !== "Identifier") return undefined;
  const indexed = node.name === "this" && expression.computed && expression.object.type === "Identifier";
  return { name: root.name, indexed };
}

function recordBindDirective(
  ctx: ParserContext,
  node: AST.BindDirective,
  parent: AST.SvelteNode | null,
  namespace: ElementNamespace,
) {
  if (!parent || !(isElementLikeType(parent.type) || isComponentLikeType(parent.type))) return;
  const bound = bindTarget(node);
  if (!bound) return;

  const prop_name = resolveIdentifierToReactiveProp(ctx, bound.name);
  if (!prop_name) return;
  ctx.reactive_vars.add(prop_name);

  // `bind:this={refs.foo}` or `{obj.a[i]}` mutates the prop but says nothing
  // about its type, so it doesn't type it.
  const isMember = node.expression.type === "MemberExpression";
  if (node.name !== "this" || (isMember && !bound.indexed)) return;
  if (!("name" in parent) || typeof parent.name !== "string") return;
  const target = bound.indexed ? "indexed" : "direct";
  const binding = ctx.bindings.get(prop_name) ?? { elements: [], components: [], target };
  if (binding.target !== target) binding.target = "mixed";

  if (isElementLikeType(parent.type)) {
    const tag = parent.name;
    const tagLocal = "tag" in parent && isIdentifier(parent.tag) ? parent.tag.name : undefined;
    const isRecorded = binding.elements.some(
      (other) => other.tag === tag && other.namespace === namespace && other.tagLocal === tagLocal,
    );
    if (!isRecorded) binding.elements.push({ tag, namespace, ...(tagLocal ? { tagLocal } : {}) });
  } else {
    // Only an imported component can be named in the `.d.ts`: not `UI.Modal`,
    // `<svelte:self>`, or a local.
    const imported = parent.type === "Component" ? importedBindingByName(ctx, parent.name) : undefined;
    if (!imported) return;
    if (!binding.components.includes(parent.name)) binding.components.push(parent.name);
    ctx.additionalImportedTypes.set(parent.name, { localName: parent.name, ...imported });
  }
  ctx.bindings.set(prop_name, binding);
}

export function walkComponent(ctx: ParserContext): ComponentWalkResult {
  const walk: ComponentWalkResult = {
    dispatchers: [],
    hostLocalNames: new Set(),
    hostDispatches: [],
    callees: [],
    callsWithArguments: [],
    locallyBoundCalls: new Set(),
  };

  initComponentScope(ctx);
  ctx.activeScopes.push(ctx.componentScope);
  const scopeWalkState = createScopeWalkState(ctx);

  // An element's namespace, and its children's, since `<svg>` and `<math>`
  // switch to SVG and MathML, and `<foreignObject>` switches back to HTML
  // for its children.
  const elementNamespaces = new WeakMap<AST.SvelteNode, ElementNamespace>();
  const optionsNamespace = ctx.parsed?.options?.namespace;
  const childNamespaces: ElementNamespace[] = [
    optionsNamespace === "svg" || optionsNamespace === "mathml" ? optionsNamespace : "html",
  ];

  // Read by template spreads, so it's filled only once the script walk has
  // found the runes rest locals.
  let restPropsObjectLocals = new Map<string, string>();

  const visitor: Visitor = {
    enter(node, parent) {
      // Everything this walk acts on is value-level, and type-level TS
      // subtrees own no scopes.
      if (isTypeOnlySubtree(node.type)) return SKIP;

      // Scopes are declared in this walk, so the template needs no second pass.
      const nodeScope = enterNestedScopeDeclarationNode(scopeWalkState, node);
      if (nodeScope) ctx.activeScopes.push(nodeScope);

      if (isElementLikeType(node.type)) {
        const name = "name" in node ? node.name : undefined;
        const namespace =
          name === "svg" ? "svg" : name === "math" ? "mathml" : childNamespaces[childNamespaces.length - 1];
        elementNamespaces.set(node, namespace);
        childNamespaces.push(name === "foreignObject" ? "html" : namespace);
      }

      if (!isMainWalkNode(node)) return;

      switch (node.type) {
        case "AssignmentExpression":
          markReactivePropsFromMutationTarget(ctx, node.left);
          break;
        case "UpdateExpression":
          markReactivePropsFromMutationTarget(ctx, node.argument);
          break;
        case "CallExpression":
          enterCallExpression(ctx, walk, node, parent);
          break;
        case "SpreadAttribute": {
          const spreadName = node.expression.type === "Identifier" ? node.expression.name : undefined;
          // Followed through locals, since `{...props}` where
          // `props = { ...$$restProps, class }` spreads rest props too.
          const name =
            (spreadName !== undefined && !isBoundInNestedScope(ctx, spreadName)
              ? restPropsObjectLocals.get(spreadName)
              : undefined) ?? spreadName;
          const isRestLocal = ctx.restPropLocals.has(name ?? "");
          if (name === "$$restProps" || isRestLocal) {
            maybeSetRestProps(ctx, parent, node);
          }
          // `$$props` carries legacy slots, and a runes rest object carries
          // snippet props.
          if ((name === "$$props" || isRestLocal) && parent && isComponentLikeType(parent.type)) {
            ctx.slotsUntracked = true;
          }
          break;
        }
        case "VariableDeclaration":
          if (parent && UNSCOPED_DECLARATION_PARENTS.has(parent.type)) ctx.vars.add(node);
          if (
            parent?.type === "Program" &&
            node.declarations.some((declarator) => isCallExpressionNamed(declarator.init, "$props"))
          ) {
            parseRunesPropsDeclaration(ctx, node);
          }
          break;
        case "ExportNamedDeclaration":
          addInstanceExports(ctx, node, parent?.type === "Program" ? parent : null);
          break;
        case "Comment": {
          const data = node.data.trim();
          if (COMPONENT_COMMENT_REGEX.test(data)) {
            ctx.componentComment = data.replace(COMPONENT_COMMENT_REGEX, "").replace(CARRIAGE_RETURN_REGEX, "");
            ctx.componentCommentSource = sourceRangeFromNode(ctx, node);
          }
          break;
        }
        case "SlotElement":
          addSlotElement(ctx, node);
          break;
        case "RenderTag":
          addRenderTagSlot(ctx, node);
          break;
        case "OnDirective":
          addForwardedEvent(ctx, node, parent);
          break;
        case "BindDirective":
          recordBindDirective(ctx, node, parent, (parent && elementNamespaces.get(parent)) ?? "html");
          break;
      }
    },
    leave(node) {
      if (isElementLikeType(node.type)) childNamespaces.pop();
      // `enter` pushes a scope for exactly the scope-owner nodes.
      if (isScopeOwner(node)) {
        ctx.activeScopes.pop();
        leaveNestedScopeDeclarationNode(scopeWalkState, node);
      }
    },
  };
  // One pass: the script's scopes stay live while the template is walked.
  if (ctx.parsed?.instance) walkTree(ctx.parsed.instance, visitor);
  restPropsObjectLocals = collectRestPropsObjectLocals(ctx, ctx.parsed?.instance);
  if (ctx.parsed?.fragment) walkTree(ctx.parsed.fragment, visitor);

  return walk;
}
