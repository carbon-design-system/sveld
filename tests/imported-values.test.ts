import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ComponentDocApi, generateBundle } from "../src/bundle";
import { setQuiet } from "../src/logger";
import { parseEntryExports } from "../src/parse-entry-exports";
import { typeErrors } from "./typescript";

/** Declares `V`, and how a component's API can depend on it. */
const VALUES: Record<
  string,
  { declared: string; used: string; markup?: string; read: (api: ComponentDocApi) => unknown }
> = {
  "a string default": {
    declared: `const V = "a";`,
    used: `export let x = V;`,
    read: (api) => [api.props[0]?.type, api.props[0]?.value],
  },
  "a number default": {
    declared: `const V = -1;`,
    used: `export let x = V;`,
    read: (api) => [api.props[0]?.type, api.props[0]?.value],
  },
  "a typed default": {
    declared: `const V: "a" | "b" = "a";`,
    used: `export let x = V;`,
    read: (api) => [api.props[0]?.type, api.props[0]?.value],
  },
  "a call's default": {
    declared: `function V(): number { return 1; }`,
    used: `export let x = V();`,
    read: (api) => api.props[0]?.type,
  },
  "a call of an arrow": {
    declared: `const V = (prefix = "a"): string => prefix;`,
    used: `export let x = V();`,
    read: (api) => api.props[0]?.type,
  },
  "a runes default": {
    declared: `const V = "a";`,
    used: `let { x = V } = $props();`,
    read: (api) => [api.props[0]?.type, api.props[0]?.value],
  },
  "a context key": {
    declared: `const V = "tabs";`,
    used: `import { setContext } from "svelte";\nsetContext(V, { id: "a" });`,
    read: (api) => api.contexts,
  },
  "a context key among others": {
    declared: `const V = "tabs";`,
    used: `import { setContext } from "svelte";\nsetContext("first", { id: "a" });\nsetContext(V, { id: "a" });\nsetContext("last", { id: "a" });`,
    read: (api) => api.contexts?.map(({ key }) => key),
  },
  "a numbered symbol context key": {
    declared: `const V = Symbol(1);`,
    used: `import { setContext } from "svelte";\nsetContext(V, { id: "a" });`,
    read: (api) => api.contexts?.map(({ key }) => key),
  },
  "a dispatch helper for a forwarded event": {
    declared: `function V(dispatch) { dispatch("click", { id: "a" }); }`,
    used: `import { createEventDispatcher } from "svelte";\nconst dispatch = createEventDispatcher();\nfunction onSave() { V(dispatch); }`,
    markup: "<button on:click></button>",
    read: (api) => api.events.map((event) => [event.type, event.name, "detail" in event && event.detail]),
  },
  "a symbol context key": {
    declared: `const V = Symbol("tabs");`,
    used: `import { setContext } from "svelte";\nsetContext(V, { id: "a" });`,
    read: (api) => api.contexts?.map(({ key, properties }) => ({ key, properties })),
  },
  "a dispatch helper": {
    declared: `function V(dispatch) { dispatch("save", { id: "a" }); }`,
    used: `import { createEventDispatcher } from "svelte";\nconst dispatch = createEventDispatcher();\nfunction onSave() { V(dispatch); }`,
    read: (api) => api.events.map((event) => [event.type, event.name, "detail" in event && event.detail]),
  },
};

/** Ways to import `V`, declared as `declared`; `name` is what the component calls it. */
type Import = { files: (declared: string) => Record<string, string>; code: string; name?: string };
const exported = (declared: string) => ({ "values.ts": `export ${declared}\n` });
const IMPORTS: Record<string, Import> = {
  "a named import": { files: exported, code: `import { V } from "./values";` },
  "a named import with an extension": { files: exported, code: `import { V } from "./values.ts";` },
  "a named import of the .js output": { files: exported, code: `import { V } from "./values.js";` },
  "a renamed import": { files: exported, code: `import { V as Local } from "./values";`, name: "Local" },
  "a renamed export": {
    files: (declared) => ({ "values.ts": `${declared}\nexport { V as Other };\n` }),
    code: `import { Other as V } from "./values";`,
  },
  "a default import": {
    files: (declared) => ({ "values.ts": `${declared}\nexport default V;\n` }),
    code: `import V from "./values";`,
  },
  "a namespace import": { files: exported, code: `import * as ns from "./values";`, name: "ns.V" },
  "a star barrel": {
    files: (declared) => ({ ...exported(declared), "index.ts": `export * from "./values";\n` }),
    code: `import { V } from ".";`,
  },
  "a named barrel": {
    files: (declared) => ({ ...exported(declared), "barrel.ts": `export { V } from "./values";\n` }),
    code: `import { V } from "./barrel";`,
  },
  "a renaming barrel": {
    files: (declared) => ({ ...exported(declared), "barrel.ts": `export { V as Other } from "./values";\n` }),
    code: `import { Other as V } from "./barrel";`,
  },
  "a barrel of a default export": {
    files: (declared) => ({
      "values.ts": `${declared}\nexport default V;\n`,
      "barrel.ts": `export { default as V } from "./values";\n`,
    }),
    code: `import { V } from "./barrel";`,
  },
  "a barrel that imports it first": {
    files: (declared) => ({ ...exported(declared), "barrel.ts": `import { V } from "./values";\nexport { V };\n` }),
    code: `import { V } from "./barrel";`,
  },
  "a nested barrel": {
    files: (declared) => ({
      "lib/deep/values.ts": `export ${declared}\n`,
      "lib/deep/index.ts": `export * from "./values";\n`,
      "lib/index.ts": `export * from "./deep";\n`,
    }),
    code: `import { V } from "./lib";`,
  },
  "a barrel with a cycle": {
    files: (declared) => ({
      ...exported(declared),
      "barrel.ts": `export * from "./cycle";\nexport * from "./values";\n`,
      "cycle.ts": `export * from "./barrel";\n`,
    }),
    code: `import { V } from "./barrel";`,
  },
  "a barrel whose own export wins": {
    files: (declared) => ({
      "barrel.ts": `export * from "./other";\nexport ${declared}\n`,
      "other.ts": `export const V = 0 as unknown as Date;\n`,
    }),
    code: `import { V } from "./barrel";`,
  },
  "an index.js beside an index.ts": {
    files: (declared) => ({ "values.js": `export * from "./real";\n`, "real.ts": `export ${declared}\n` }),
    code: `import { V } from "./values.js";`,
  },
};

let dir: string;

function write(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
}

const inFolder = (folder: string, files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([name, text]) => [`${folder}/${name}`, text]));
const V_REGEX = /\bV\b/g;
const component = (code: string, markup = "") => `<script lang="ts">\n${code}\n</script>\n${markup}\n`;

const imported = Object.keys(VALUES).flatMap((value) => Object.keys(IMPORTS).map((form) => ({ value, form })));

describe("an imported value reads like a local one", () => {
  let components: Map<string, ComponentDocApi>;

  beforeAll(async () => {
    setQuiet(true);
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sveld-imported-")));
    const entry: string[] = [];
    for (const [i, { declared, used, markup }] of Object.values(VALUES).entries()) {
      write({ [`Local${i}.svelte`]: component(`${declared}\n${used}`, markup) });
      entry.push(`export { default as Local${i} } from "./Local${i}.svelte";`);
    }
    for (const [i, { value, form }] of imported.entries()) {
      const { declared, used, markup } = VALUES[value];
      const { files, code, name = "V" } = IMPORTS[form];
      write(
        inFolder(`c${i}`, {
          ...files(declared),
          "C.svelte": component(`${code}\n${used.replace(V_REGEX, name)}`, markup),
        }),
      );
      entry.push(`export { default as C${i} } from "./c${i}/C.svelte";`);
    }
    write({ "index.js": `${entry.join("\n")}\n` });
    ({ components } = await generateBundle(path.join(dir, "index.js"), false, { cache: false }));
  }, 60_000);

  afterAll(() => {
    setQuiet(false);
    rmSync(dir, { recursive: true, force: true });
  });

  test.each(imported.map((entry, i) => ({ ...entry, i })))("$value through $form", ({ value, i }) => {
    const { read } = VALUES[value];
    const find = (name: string) => {
      const found = components.get(name);
      if (!found) throw new Error(`${name} is missing`);
      return JSON.parse(JSON.stringify(read(found), (key, item) => (key === "source" ? undefined : item)));
    };
    expect(find(`C${i}`)).toEqual(find(`Local${Object.keys(VALUES).indexOf(value)}`));
  });
});

/** A specifier, and the file it names. */
const SPECIFIERS = [
  ["./types", "types.ts"],
  ["./types", "types.js"],
  ["./types", "types.d.ts"],
  ["./types", "types/index.ts"],
  ["./types", "types/index.js"],
  ["./types.ts", "types.ts"],
  ["./types.js", "types.ts"],
  ["./types.js", "types.js"],
  ["./types.mjs", "types.mjs"],
  ["./types.mjs", "types.mts"],
  ["./Base.svelte", "Base.svelte"],
];

describe("@extendProps finds the file an import would", () => {
  test.each(SPECIFIERS)("%s names %s", async (specifier, file) => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sveld-extends-")));
    write({
      "index.js": `export { default as C } from "./C.svelte";\nexport { default as D } from "./D.svelte";\n`,
      "C.svelte": component(`/** @extendProps {"${specifier}"} BaseProps */\nexport let own = 1;`),
      "D.svelte": component(`/** @extendProps {"./missing"} MissingProps */\nexport let own = 1;`),
      [file]: file.endsWith(".svelte") ? component("export let a = 1;") : "export {};\n",
    });
    setQuiet(true);
    try {
      const { diagnostics } = await generateBundle(path.join(dir, "index.js"), false, { cache: false });
      expect(diagnostics.filter(({ message }) => message.includes("not found")).map(({ name }) => name)).toEqual([
        "MissingProps",
      ]);
    } finally {
      setQuiet(false);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Declares an entry export `x`, or a type `x`. */
const EXPORTS: Record<string, { declared: string; kind: string }> = {
  "a constant": { declared: `const x = 1;`, kind: "const" },
  "a typed constant": { declared: `const x: string | undefined = "a";`, kind: "const" },
  "an object": { declared: `const x = { a: 1 };`, kind: "const" },
  "a variable": { declared: `let x = "a";`, kind: "let" },
  "a function": { declared: `function x(a: number, b = "c"): boolean { return !a; }`, kind: "function" },
  "an unannotated function": { declared: `function x(a) { return "a"; }`, kind: "function" },
  "an arrow": { declared: `const x = (a: number): string => String(a);`, kind: "const" },
  "an async function": { declared: `async function x() { return 1; }`, kind: "function" },
  "an overloaded function": {
    declared: `function x(a: string): string;\nexport function x(a: number): number;\nexport function x(a: any) { return a; }`,
    kind: "function",
  },
  "a class": { declared: `class x { id = "a"; }`, kind: "class" },
  "a built-in function": { declared: `const x = String;`, kind: "const" },
  "an instance": { declared: `const x = new Map<string, number>();`, kind: "const" },
  "a symbol": { declared: `const x = Symbol("a");`, kind: "const" },
  "a documented constant": { declared: `const x = /** @type {number} */ (1);`, kind: "const" },
  "an enum": { declared: `enum x { A = 1, B }`, kind: "enum" },
  "a type": { declared: `type x = { id: string };`, kind: "type" },
  "an interface": { declared: `interface x { id: string }`, kind: "interface" },
};

/** Has an `export default` form, and isn't overloaded. */
const DEFAULT_EXPORTABLE_REGEX = /^(?:(?:async )?function|class|interface) (?!.*\n)/;

/** Ways an entry can export what `./values` declares as `x`. */
const REEXPORTS: Record<string, { files?: (declared: string) => Record<string, string>; code: string }> = {
  "a named re-export": { code: `export { x } from "./values";` },
  "a star re-export": { code: `export * from "./values";` },
  "an import, then an export": { code: `import { x } from "./values";\nexport { x };` },
  "an export, then an import": { code: `export { x };\nimport { x } from "./values";` },
  "a renamed round trip": {
    files: () => ({ "barrel.ts": `export { x as y } from "./values";\n` }),
    code: `export { y as x } from "./barrel";`,
  },
  "a default round trip": {
    files: () => ({ "barrel.ts": `export { x as default } from "./values";\n` }),
    code: `export { default as x } from "./barrel";`,
  },
  "its default export": {
    files: (declared) => ({
      "own.ts": DEFAULT_EXPORTABLE_REGEX.test(declared)
        ? `export default ${declared}\n`
        : `import { x } from "./values";\nexport default x;\n`,
    }),
    code: `export { default as x } from "./own";`,
  },
  "a nested barrel": {
    files: () => ({ "lib/index.ts": `export * from "./deep";\n`, "lib/deep.ts": `export * from "../values";\n` }),
    code: `export * from "./lib";`,
  },
};

const entries = Object.keys(EXPORTS).flatMap((name) => Object.keys(REEXPORTS).map((form) => ({ name, form })));

describe("the entry's docs say what TypeScript says it exports", () => {
  const results: Array<{ kind?: string; names: string[]; messages: string[] }> = [];

  beforeAll(async () => {
    setQuiet(true);
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sveld-reexports-")));
    const sources: Record<string, string> = {};
    const checks: string[] = [];
    for (const [i, { name, form }] of entries.entries()) {
      const files = inFolder(`e${i}`, {
        ...REEXPORTS[form].files?.(EXPORTS[name].declared),
        "values.ts": `export ${EXPORTS[name].declared}\n`,
        "index.ts": `${REEXPORTS[form].code}\n`,
      });
      write(files);
      Object.assign(sources, files);
      // eslint-disable-next-line no-await-in-loop -- one parse at a time keeps the results in order
      const found = await parseEntryExports(path.join(dir, `e${i}/index.ts`));
      const [first] = found;
      results.push({ kind: first?.kind, names: found.map((item) => item.name), messages: [] });
      const isValue = !["class", "type", "interface", "enum"].includes(EXPORTS[name].kind);
      const type = first?.type?.replaceAll("\n", " ") ?? "any";
      checks.push(isValue ? `{ const documented: ${type} = (await import("./e${i}/index")).x; }` : "");
    }
    const errors = typeErrors(
      { ...sources, "checks.ts": `${checks.join("\n")}\nexport {};` },
      { noImplicitAny: false },
    );
    for (const [i, result] of results.entries()) {
      const message = errors.get(`checks.ts:${i + 1}`);
      if (message) result.messages.push(message);
    }
  }, 60_000);

  afterAll(() => {
    setQuiet(false);
    rmSync(dir, { recursive: true, force: true });
  });

  test.each(entries.map((entry, i) => ({ ...entry, i })))("$name through $form", ({ name, i }) => {
    expect(results[i]).toEqual({ kind: EXPORTS[name].kind, names: ["x"], messages: [] });
  });
});
