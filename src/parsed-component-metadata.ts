/**
 * Split out of `./ComponentParser` so readers of this field don't import
 * the parser stack.
 */

export const PARSED_COMPONENT_TYPE_SCRIPT_METADATA = Symbol("sveld.parsedComponentTypeScriptMetadata");

// Kept since diagnostics reported after parsing, like
// `extend-props-override`, read each prop's `@sveld-ignore` codes here.
export const PARSED_COMPONENT_PROP_IGNORES = Symbol("sveld.parsedComponentPropIgnores");
