/**
 * sveld's component and JSDoc parsers, loaded as one lazy chunk by
 * {@link loadParserStack}. Modules outside it reach these only through
 * `getParserStack()`, so a fully cached run never evaluates them.
 */
export { default as ComponentParser } from "./ComponentParser";
export { deriveLiteralDetailType, literalDetailToTypeText } from "./parser/events";
export { extractJsDocDeprecatedAndTags, extractJsDocReturnType, extractJsDocType } from "./parser/jsdoc";
export { parse as parseSvelte, parseScripts as parseSvelteScripts } from "./svelte-template-parse";
