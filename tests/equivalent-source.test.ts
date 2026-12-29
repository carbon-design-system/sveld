// @reads tests/fixtures/**
import path from "node:path";
import { Glob } from "bun";
import ComponentParser from "../src/ComponentParser";

const FIXTURES = path.join(import.meta.dir, "fixtures");
const INSTANCE_SCRIPT_REGEX = /(<script(?![^>]*(?:\bmodule\b))[^>]*>)([\s\S]*?)(<\/script>)/;
const JS_SCRIPT_REGEX = /<script(?![^>]*\blang=)/g;
const LINE_BREAK_REGEX = /\r?\n/g;
const ONE_LINE_VARIABLE_REGEX = /^\s{0,2}(?:export )?(?:let|const) [\w$]+(?:: [\w$]+)?(?: = [\w$."]+)?;$/gm;
/** A type keeps its line breaks. */
const WRAPPED_UNION_REGEX = /\\n\s*\|/g;
const JSDOC_UNION_REGEX = /^(\s*\*\s*@(?:type|param|property|typedef|event) \{[^|{}\n]*[^|{}\n ]) \| (?=[^{}\n]*\})/gm;
const JSDOC_END_REGEX = /\*\/\n/g;
const TOP_LEVEL_NAME_REGEX = /^\s*(?:export\s+)?(?:let|const(?!\s+enum)|var|function|class)\s+([\w$]+)/gm;
const EXPORTED_VARIABLE_REGEX = /^(\s*)export (let|const) ([\w$]+)(?=\s*(?:[=;:]|$))/gm;
const POSITION_KEY_REGEX = /source/i;

const inInstanceScript = (source: string, edit: (code: string) => string) =>
  source.replace(INSTANCE_SCRIPT_REGEX, (_match, open, code, close) => open + edit(code) + close);

/** Rewrites of a component that change nothing about its API. */
const REWRITES: Record<string, (source: string) => string> = {
  "CRLF line endings": (source) => source.replace(LINE_BREAK_REGEX, "\r\n"),
  "a TypeScript script": (source) => source.replace(JS_SCRIPT_REGEX, '<script lang="ts"'),
  "a comment above the script": (source) => `<!-- note -->\n${source}`,
  "a JSDoc block after each variable": (source) =>
    inInstanceScript(source, (code) => code.replace(ONE_LINE_VARIABLE_REGEX, "$& /** note */")),
  "each union in a JSDoc type on two lines": (source) => source.replace(JSDOC_UNION_REGEX, "$1\n *   | "),
  "a comment after each JSDoc block": (source) => source.replace(JSDOC_END_REGEX, "*/\n// note\n"),
  "a function whose locals shadow every top-level name": (source) =>
    inInstanceScript(source, (code) => {
      const names = new Set([...code.matchAll(TOP_LEVEL_NAME_REGEX)].map(([, name]) => name));
      const locals = [...names].map((name) => `let ${name} = "shadow"; ${name} = "changed";`).join(" ");
      return `${code}\nfunction unrelated() { ${locals} }\n`;
    }),
  "each exported variable exported at the end": (source) =>
    inInstanceScript(source, (code) => {
      const names = [...code.matchAll(EXPORTED_VARIABLE_REGEX)].map(([, , , name]) => name);
      return names.length === 0
        ? code
        : `${code.replace(EXPORTED_VARIABLE_REGEX, "$1$2 $3")}\nexport { ${names.join(", ")} };\n`;
    }),
  "an unrelated documented variable at the end": (source) =>
    inInstanceScript(source, (code) => `${code}\n/** @type {"unrelated"} Unrelated. */\nlet unrelated;\n`),
};

/** Fixtures a rewrite does change: TypeScript doesn't declare fields from `this.x =`, nor split a declarator list. */
const EXCEPTIONS: Record<string, string[]> = {
  "a TypeScript script": ["module-class-jsdoc", "module-class-specifier"],
  "each exported variable exported at the end": ["legacy-multi-declarator"],
};

const parser = new ComponentParser();

/** The component's API, without source positions or the script's language. */
function read(source: string) {
  const api = parser.parseSvelteComponent(source, { moduleName: "Fixture", filePath: "Fixture.svelte" });
  // An export's place in the file sets its place in the list.
  api.props.sort((a, b) => (a.name < b.name ? -1 : 1));
  return JSON.parse(
    JSON.stringify(api, (key, value) =>
      key === "scriptLanguage" || (POSITION_KEY_REGEX.test(key) && typeof value === "object") ? undefined : value,
    )
      .replaceAll("\\r\\n", "\\n")
      .replace(WRAPPED_UNION_REGEX, " |"),
  );
}

const fixtures = [...new Glob("*/input.svelte").scanSync(FIXTURES)].map((file) => path.dirname(file)).sort();

describe.each(Object.keys(REWRITES))("reads the same API with %s", (rewrite) => {
  test.each(fixtures.filter((fixture) => !EXCEPTIONS[rewrite]?.includes(fixture)))("%s", async (fixture) => {
    const source = (await Bun.file(path.join(FIXTURES, fixture, "input.svelte")).text()).replaceAll("\r\n", "\n");
    expect(read(REWRITES[rewrite](source))).toEqual(read(source));
  });
});
