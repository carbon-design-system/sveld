import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateBundle } from "../src/bundle";
import ComponentParser from "../src/ComponentParser";
import { setQuiet } from "../src/logger";
import { typeErrors } from "./typescript";

/** Values a type can be read from, in any position. */
const VALUES = [
  `"text"`,
  "`text`",
  "`text ${1}`",
  "1",
  "-1",
  "+1",
  "1n",
  "-1n",
  "true",
  "!0",
  "undefined",
  "/a/g",
  "[1, 2]",
  "[-1]",
  `["a", 1]`,
  "[{ a: 1 }]",
  "{}",
  `{ a: 1, b: "c" }`,
  `{ "a-b": [1], c: { d: true } }`,
  "{ 1: true }",
  "{ a: 1, /* note */ b: 2 }",
  "{\n  // note\n  a: 1,\n}",
  `{ a: "x // y" }`,
  "{ a: null }",
  "{ a: () => {} }",
  "{ a() { return 1; } }",
  "new Date()",
  "new Map()",
  "new Map<string, number>()",
  "new Set([1])",
  `new RegExp("a")`,
  "new Error()",
  "new Array()",
  "new URL(import.meta.url)",
  "Symbol()",
  `Symbol("a")`,
  "Math.PI",
  "Number.MAX_VALUE",
  "Number(1)",
  "String(1)",
  "Boolean(1)",
  "BigInt(1)",
  "Date.now()",
  "Math.random()",
  "Math.max(1, 2)",
  `"a".toUpperCase()`,
  "toString()",
  "!Math.random()",
  "~0",
  "{ url: /https?:\\/\\// }",
  `{ a: "x  y", b: 'it"s' }`,
  "1 + 2",
  `"a" + 1`,
  "1 > 2",
  "1 * 2",
  "2 ** 3",
  "1n * 2n",
  "true ? 1 : 2",
  `true ? 1 : "a"`,
  `String(1) || "b"`,
  "void 0",
  "1 as number",
  `"a" as "a" | "b"`,
  `"a" satisfies string`,
  `{ a: "b" } as const`,
  "[1, 2] as const",
  "[] as string[]",
  "null as string | null",
  `{ a: 1 as number, b: "x" as const }`,
  "() => {}",
  "() => 1",
  "() => -1",
  "() => { return; }",
  "() => { if (Math.random() > 1) return 1; return Number(2); }",
  `() => { if (Math.random() > 1) return 1; return "a"; }`,
  `() => { [1].map(() => { return "inner"; }); }`,
  `() => "a"`,
  "() => ({ a: 1 })",
  "async () => 1",
  "async () => {}",
  "function () { return true; }",
  "function* () { yield 1; }",
  "(a = 1) => a",
  "(a: number) => a",
  "(a: number, b?: string): void => {}",
  "(...rest: string[]) => rest.length",
  "({ a }: { a: string }) => a",
  "<T,>(a: T): T => a",
];

/** `let` widens a literal inside an object or array; `const` keeps what was written. */
type Position = { keyword: "let" | "const"; types: () => Promise<Array<string | undefined>> };

type Api = ReturnType<ComponentParser["parseSvelteComponent"]>;

const parser = new ComponentParser();

const parsed = (
  keyword: Position["keyword"],
  source: (value: string) => string,
  type: (api: Api) => string | undefined,
): Position => ({
  keyword,
  types: async () =>
    VALUES.map((value) => type(parser.parseSvelteComponent(source(value), { moduleName: "X", filePath: "X.svelte" }))),
});

const script = (code: string) => `<script lang="ts">\n${code}\n</script>\n`;
const moduleScript = (code: string) => `<script context="module" lang="ts">\n${code}\n</script>\n`;
const SVELTE = `import { createEventDispatcher, setContext } from "svelte"; const dispatch = createEventDispatcher();`;

let dir: string;

const readFrom = async (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return generateBundle(path.join(dir, "index.js"), false, { cache: false, documentExports: true });
};
const list = (item: (value: string, i: number) => string) => VALUES.map(item).join("\n");
const names = VALUES.map((_, i) => `x${i}`).join(", ");

const POSITIONS: Record<string, Position> = {
  "a prop": parsed(
    "let",
    (value) => script(`export let x = ${value};`),
    (api) => api.props[0]?.type,
  ),
  "a runes prop": parsed(
    "let",
    (value) => script(`let { x = ${value} } = $props();`),
    (api) => api.props[0]?.type,
  ),
  "a const": parsed(
    "const",
    (value) => script(`export const x = ${value};`),
    (api) => api.props[0]?.type,
  ),
  "an export specifier": parsed(
    "const",
    (value) => script(`const x = ${value};\nexport { x };`),
    (api) => api.props[0]?.type,
  ),
  "a module export": parsed(
    "const",
    (value) => moduleScript(`export const x = ${value};`),
    (api) => api.moduleExports[0]?.type,
  ),
  "a context variable": parsed(
    "let",
    (value) => script(`${SVELTE}\nlet x = ${value};\nsetContext("k", { x });`),
    (api) => api.contexts?.[0]?.properties[0]?.type,
  ),
  "a context member": parsed(
    "let",
    (value) => script(`${SVELTE}\nsetContext("k", { x: ${value} });`),
    (api) => api.contexts?.[0]?.properties[0]?.type,
  ),
  "an imported default": {
    keyword: "const",
    types: async () => {
      const { components } = await readFrom({
        "values.ts": list((value, i) => `export const x${i} = ${value};`),
        "X.svelte": script(`import { ${names} } from "./values";\n${list((_, i) => `export let p${i} = x${i};`)}`),
        "index.js": `export { default as X } from "./X.svelte";\n`,
      });
      const props = components.get("X")?.props ?? [];
      return VALUES.map((_, i) => props.find(({ name }) => name === `p${i}`)?.type);
    },
  },
  "an entry export": {
    keyword: "const",
    types: async () => {
      const { entryExports } = await readFrom({
        "values.ts": list((value, i) => `export const x${i} = ${value};`),
        "index.js": `export { ${names} } from "./values";\n`,
      });
      return VALUES.map((_, i) => entryExports.find(({ name }) => name === `x${i}`)?.type);
    },
  },
  "a class field": parsed(
    "let",
    (value) => moduleScript(`export class C {\n  x = ${value};\n}`),
    (api) => api.moduleExports[0]?.members?.[0]?.type,
  ),
  "a static class field": parsed(
    "let",
    (value) => moduleScript(`export class C {\n  static x = ${value};\n}`),
    (api) => api.moduleExports[0]?.members?.[0]?.type,
  ),
  "a constructor's parameter": parsed(
    "let",
    (value) => moduleScript(`export class C {\n  constructor(public x = ${value}) {}\n}`),
    (api) => api.moduleExports[0]?.members?.find(({ name }) => name === "x")?.type,
  ),
  "an event detail": parsed(
    "const",
    (value) => script(`${SVELTE}\ndispatch("e", ${value});`),
    (api) => api.events[0]?.detail,
  ),
  "an event detail member": parsed(
    "let",
    (value) => script(`${SVELTE}\ndispatch("e", { x: ${value} });`),
    (api) => api.events[0]?.detail && `(${api.events[0].detail})["x"]`,
  ),
  "a slot prop": parsed(
    "const",
    (value) => `${script("")}<slot x={${value}} />`,
    (api) => api.slots[0] && `(${api.slots[0].slot_props})["x"]`,
  ),
  "a snippet prop": parsed(
    "const",
    (value) => `${script("let { children } = $props();")}{@render children({ x: ${value} })}`,
    (api) => api.slots[0] && `(${api.slots[0].slot_props})["x"]`,
  ),
};

/** These read every value a declaration can hold; the rest only read some of them. */
const DECLARATIONS = Object.keys(POSITIONS).slice(0, 7);

const isUnknown = (type: string | undefined) => type === undefined || type === "any";
const oneLine = (text: string) => text.replaceAll("// note", "").replaceAll("\n", " ");

describe("the type sveld reads from a value", () => {
  const cases: Array<{ position: string; value: string; type?: string; messages: string[] }> = [];

  beforeAll(async () => {
    setQuiet(true);
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sveld-values-")));
    const lines: string[] = [];
    for (const [position, { keyword, types }] of Object.entries(POSITIONS)) {
      // eslint-disable-next-line no-await-in-loop -- the cross-file positions write to one directory
      for (const [i, type] of (await types()).entries()) {
        const value = oneLine(VALUES[i]);
        cases.push({ position, value: VALUES[i], type, messages: [] });
        lines.push(
          keyword === "let"
            ? `{ let value = ${value}; const accepts: ${oneLine(type ?? "any")} = value; }`
            : `{ const accepts: ${oneLine(type ?? "any")} = ${value}; }`,
          `{ let value = ${value}; value = null! as ${oneLine(type ?? "any")}; }`,
        );
      }
    }
    // Two lines per case, so one program answers every case at once.
    const errors = typeErrors({ "cases.ts": lines.join("\n") }, { noImplicitAny: false });
    for (const [i, entry] of cases.entries()) {
      entry.messages = [1, 2].flatMap((line) => errors.get(`cases.ts:${i * 2 + line}`) ?? []);
    }
  }, 60_000);

  afterAll(() => {
    setQuiet(false);
    rmSync(dir, { recursive: true, force: true });
  });

  const find = (position: string, value: string) =>
    cases.find((entry) => entry.position === position && entry.value === value);

  describe.each(Object.keys(POSITIONS))("in %s", (position) => {
    test.each(VALUES)("accepts the value and nothing wider: %s", (value) => {
      const entry = find(position, value);
      expect({ type: entry?.type, messages: entry?.messages }).toEqual({ type: entry?.type, messages: [] });
    });
  });

  test.each(VALUES)("is known for every declaration or for none: %s", (value) => {
    const unknown = DECLARATIONS.filter((position) => isUnknown(find(position, value)?.type));
    expect(unknown.length === DECLARATIONS.length ? [] : unknown).toEqual([]);
  });
});

/** JSON has no regular expressions or bigints. */
const NOT_JSON_REGEX = /^\/|^-?\dn$/;

describe("the default sveld records is the value", () => {
  const transpiler = new Bun.Transpiler({ loader: "ts", minifyWhitespace: true });
  const normalized = (value: string) => transpiler.transformSync(`export let x = ${value};`);

  // sveld writes a function expression as an arrow.
  test.each(VALUES.filter((value) => !value.startsWith("function")))("%s", (value) => {
    const [prop] = parser.parseSvelteComponent(script(`export let x = ${value};`), {
      moduleName: "X",
      filePath: "X.svelte",
    }).props;
    if (prop.value !== undefined) expect(normalized(prop.value)).toBe(normalized(value));
    const { defaultValue } = prop;
    if (defaultValue?.raw !== undefined) expect(normalized(defaultValue.raw)).toBe(normalized(value));
    if (defaultValue?.kind === "literal" && !NOT_JSON_REGEX.test(value)) expect(defaultValue).toHaveProperty("value");
  });
});
