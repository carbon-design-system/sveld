import ComponentParser from "../src/ComponentParser";
import { buildComponentApiDocument } from "../src/writer/document-model";
import { writeMarkdownCore } from "../src/writer/writer-markdown-core";
import { writeTsDefinition } from "../src/writer/writer-ts-definitions-core";
import { definitionErrors, FIXTURE_FILE as FILE } from "./definitions";

type Api = ReturnType<ComponentParser["parseSvelteComponent"]>;

const NAMES = [
  "a-b",
  "a.b",
  "a:b",
  "a/b",
  "a b",
  "1a",
  "1",
  "class",
  "constructor",
  "$a",
  "é",
  "it's",
  "a|b",
  "a // b",
  "a /* b",
  "$&",
  "<style>",
  "default",
];
const TEXTS = [
  "Uses a | b.",
  "Uses <b>bold</b>.",
  "Uses `a | b`.",
  "Uses `</b>` & more.",
  "Ends * / here.",
  "Matches src/**\\/x.",
  "Costs $1 and $& too.",
  "Is a_b_c and *starred*.",
  "Takes { a: 1 }.",
  "One.\n\nTwo.",
];

const jsdoc = (text: string, ...tags: string[]) =>
  `/**\n${[text, ...tags]
    .join("\n")
    .split("\n")
    .map((line) => ` * ${line}`)
    .join("\n")}\n */`;
const instance = (code: string, markup = "") => `<script lang="ts">\n${code}\n</script>\n\n${markup}\n`;
const moduleScript = (code: string) => `<script context="module" lang="ts">\n${code}\n</script>\n`;
const DISPATCH = `import { createEventDispatcher } from "svelte";\nconst dispatch = createEventDispatcher();`;
const CONTEXT = `import { setContext } from "svelte";`;

/** Where a component takes any string as a name: how to write it, and where it's read back. */
const NAMED: Record<string, { write: (name: string) => string; read: (api: Api) => unknown }> = {
  "a dispatched event": {
    write: (name) => instance(`${DISPATCH}\ndispatch(${JSON.stringify(name)}, { id: "a" });`),
    read: (api) => api.events[0]?.name,
  },
  "an event detail member": {
    write: (name) => instance(`${DISPATCH}\ndispatch("save", { ${JSON.stringify(name)}: "a" });`),
    read: () => undefined,
  },
  "a slot": {
    write: (name) => instance("", `<slot name="${name}" id="a" />`),
    read: (api) => api.slots[0]?.name ?? "default",
  },
  "a context key": {
    write: (name) => instance(`${CONTEXT}\nsetContext(${JSON.stringify(name)}, { id: "a" });`),
    read: (api) => api.contexts?.[0]?.key,
  },
  "a context member": {
    write: (name) => instance(`${CONTEXT}\nsetContext("k", { ${JSON.stringify(name)}: "a" });`),
    read: (api) => api.contexts?.[0]?.properties[0]?.name,
  },
  "a module export": {
    write: (name) => moduleScript(`const local = 1;\nexport { local as ${JSON.stringify(name)} };`),
    read: (api) => api.moduleExports[0]?.name,
  },
  "a module namespace": {
    write: (name) => moduleScript(`export * as ${JSON.stringify(name)} from "svelte/store";`),
    read: () => undefined,
  },
  "a type's member": {
    write: (name) => instance(`export let x: { ${JSON.stringify(name)}: ${JSON.stringify(name)} };`),
    read: (api) => api.props[0]?.type?.split('"')[1],
  },
  "a function's text": {
    write: (name) => instance(`export let x = 1;\nconst html = \`<b>\${${JSON.stringify(name)}}</b>\`;`),
    read: (api) => (api.props[0]?.name === "x" ? undefined : "nothing"),
  },
  "a runes prop": {
    write: (name) =>
      instance(`let { ${JSON.stringify(name)}: local }: { ${JSON.stringify(name)}?: string } = $props();`),
    read: (api) => api.props[0]?.name,
  },
  "a tagged event": {
    write: (name) => instance(`/** @event {string} ${JSON.stringify(name)} */\n${DISPATCH}`),
    read: (api) => api.events[0]?.name,
  },
  "a default's string": {
    write: (name) => instance(`export let x = { a: ${JSON.stringify(name)} };`),
    read: (api) => api.props[0]?.value?.slice(`{ a: "`.length, -`" }`.length),
  },
  "a default's member": {
    write: (name) => instance(`export let x = { ${JSON.stringify(name)}: "a" };`),
    read: () => undefined,
  },
};

/** Where a component takes any text. */
const DESCRIBED: Record<string, (text: string) => string> = {
  "a prop": (text) => instance(`${jsdoc(text)}\nexport let x = 1;`),
  "a deprecated prop": (text) => instance(`${jsdoc("", `@deprecated ${text}`)}\nexport let x = 1;`),
  "a module export": (text) => moduleScript(`${jsdoc(text)}\nexport const x = 1;`),
  "an event": (text) => instance(`${jsdoc(text, "@event {string} save")}\n${DISPATCH}\ndispatch("save", "a");`),
  "a slot": (text) => instance(jsdoc(text, "@slot {{ id: string }} row"), `<slot name="row" id="a" />`),
  "a context member": (text) => instance(`${CONTEXT}\nsetContext("k", {\n  ${jsdoc(text)}\n  x: 1,\n});`),
  "the component": (text) => instance("export let x = 1;", `<!-- @component\n${text}\n-->`),
};

const NOT_IN_MARKDOWN = new Set(["a context member", "the component"]);

const parser = new ComponentParser();

const names = Object.keys(NAMED).flatMap((position) => NAMES.map((value) => ({ position, value })));
const texts = [
  ...Object.keys(DESCRIBED).flatMap((position) => TEXTS.map((value) => ({ position, value }))),
  { position: "the component", value: "Ends */ here." },
];
const sources = [
  ...names.map(({ position, value }) => NAMED[position].write(value)),
  ...texts.map(({ position, value }) => DESCRIBED[position](value)),
];

/** sveld shows a tag in prose as text. */
const HTML_REGEX = /<(?=\/?b>[^`])/g;
const LAYOUT_REGEX = /[\s*\\]+/g;
const TAG_REGEX = /<\/?[a-z][^<>]*>/g;
const ROW_REGEX = /<tr>.*?<\/tr>/gs;
const CELL_REGEX = /<t[hd]\b/g;
const TABLE_REGEX = /<table>.*?<\/table>/gs;
const layoutFree = (text: string) => text.replace(LAYOUT_REGEX, "");
const renderedText = (html: string) =>
  html
    .replace(TAG_REGEX, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

let errors: string[][];

beforeAll(() => {
  errors = definitionErrors(sources);
}, 60_000);

const render = (api: Api) => {
  const components = new Map([["Fixture", { ...api, ...FILE }]]);
  buildComponentApiDocument(components);
  return Bun.markdown.html(writeMarkdownCore(components), { headings: true, tables: true });
};

test.each(names.map((entry, i) => ({ ...entry, i })))("$position can be named $value", ({ position, value, i }) => {
  const api = parser.parseSvelteComponent(NAMED[position].write(value), FILE);
  const read = NAMED[position].read(api);
  // A component's own default export takes the name.
  const isTaken = position === "a module export" && value === "default";
  if (read !== undefined && !isTaken) expect(read).toBe(value);
  expect(errors[i]).toEqual([]);
  for (const [table] of render(api).matchAll(TABLE_REGEX)) {
    expect(new Set([...table.matchAll(ROW_REGEX)].map(([row]) => row.match(CELL_REGEX)?.length)).size).toBe(1);
  }
});

test.each(texts.map((entry, i) => ({ ...entry, i: names.length + i })))(
  "$position can say $value",
  ({ position, value, i }) => {
    const api = parser.parseSvelteComponent(DESCRIBED[position](value), FILE);
    expect(errors[i]).toEqual([]);
    const outputs = {
      class: writeTsDefinition({ ...api, ...FILE }, { format: "class" }),
      component: writeTsDefinition({ ...api, ...FILE }, { format: "component" }),
      ...(NOT_IN_MARKDOWN.has(position) ? {} : { markdown: renderedText(render(api)) }),
    };
    const lost = Object.entries(outputs).filter(([format, text]) => {
      const shown = format === "markdown" ? renderedText(Bun.markdown.html(value.replace(HTML_REGEX, "&lt;"))) : value;
      return !layoutFree(text).includes(layoutFree(shown));
    });
    expect(lost).toEqual([]);
  },
);
