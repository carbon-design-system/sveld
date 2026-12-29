import { definitionErrors } from "./definitions";

const script = (code: string, attributes = "") => `<script lang="ts"${attributes}>\n${code}\n</script>\n`;
const DISPATCH = `import { createEventDispatcher } from "svelte";\nconst dispatch = createEventDispatcher();\n`;

type Usage = { source: string; accepts: string[]; rejects?: string[] };

/**
 * Code a library's user writes against a component `C`, which its `.d.ts`
 * accepts or rejects. `props` checks an object, `made` is an instance.
 */
const USAGES: Record<string, Usage> = {
  "a prop": {
    source: script(`export let size: "a" | "b" = "a";`),
    accepts: [`props({})`, `props({ size: "a" })`],
    rejects: [`props({ size: "c" })`, `props({ other: 1 })`],
  },
  "a required prop": {
    source: script(`export let id: string;`),
    accepts: [`props({ id: "a" })`],
    rejects: [`props({})`],
  },
  "a name with a dash": {
    source: script(`let { "aria-label": label }: { "aria-label"?: string } = $props();`),
    accepts: [`props({ "aria-label": "a" })`],
    rejects: [`props({ "aria-label": 1 })`],
  },
  "rest props": {
    source: `${script("export let own = 1;")}<button {...$$restProps}></button>`,
    accepts: [
      `props({ own: 1, disabled: true, "data-id": "a", "data-count": 1 })`,
      `props({ type: "submit", class: "a", "aria-label": "b" })`,
    ],
    rejects: [`props({ disabled: "sometimes" })`],
  },
  "rest props of an SVG element": {
    source: `<svg {...$$restProps}></svg>`,
    accepts: [`props({ viewBox: "0 0 1 1", "data-id": "a" })`],
  },
  "rest props of a dynamic element": {
    source: `${script(`export let tag = "div";`)}<svelte:element this={tag} {...$$restProps} />`,
    accepts: [`props({ tag: "p", class: "a", id: "b" })`],
  },
  "rest props of a named element": {
    source: `<svelte:element this="input" {...$$restProps} />`,
    accepts: [`props({ type: "text", value: "a" })`],
  },
  "a constant": {
    source: script(`export const LIMIT = 1;\nexport let own = 1;`),
    accepts: [`{ const limit: number = made.LIMIT; }`, `props({ own: 1 })`],
  },
  "props that use their type parameter's name": {
    source: script(
      `interface Props<T> { kind: "T" | "U"; map: { T: T }; of: T }\nlet { kind, map, of }: Props<number> = $props();`,
    ),
    accepts: [`props({ kind: "T", map: { T: 1 }, of: 1 })`],
    rejects: [`props({ kind: "V", map: { T: 1 }, of: 1 })`],
  },
  "a dispatched event": {
    source: script(`${DISPATCH}/** @event {{ id: string }} save */\ndispatch("save", { id: "a" });`),
    accepts: [`made.$on!("save", (event) => { event.detail.id.toUpperCase(); })`],
    rejects: [`made.$on!("save", (event) => { event.detail.other; })`],
  },
  "an event typed as a CustomEvent": {
    source: script(`${DISPATCH}/** @event {CustomEvent<{ id: string }>} save */\ndispatch("save", { id: "a" });`),
    accepts: [`made.$on!("save", (event) => { event.detail.id.toUpperCase(); })`],
  },
  "forwarded events": {
    source: `<button on:click on:copy on:keydown></button><input on:input />`,
    accepts: [
      `made.$on!("click", (event) => { event.clientX; })`,
      `made.$on!("copy", (event) => { event.clipboardData; })`,
      `made.$on!("keydown", (event) => { event.key; })`,
      `made.$on!("input", (event) => { event.target; })`,
    ],
    rejects: [`made.$on!("click", (event) => { event.other; })`],
  },
  "events forwarded from the window": {
    source: `<svelte:window on:resize on:keydown /><svelte:document on:visibilitychange />`,
    accepts: [
      `made.$on!("resize", (event) => { event.view; })`,
      `made.$on!("keydown", (event) => { event.key; })`,
      `made.$on!("visibilitychange", (event) => { event.type; })`,
    ],
  },
  "a function": {
    source: script(`export function focus(delay: number): boolean { return !delay; }\nexport const LIMIT = 1;`),
    accepts: [`{ const done: boolean = made.focus(1); }`, `{ const limit: number = made.LIMIT; }`],
    rejects: [`made.focus("a")`],
  },
  "a slot": {
    source: `<slot /><slot name="row" id={1} />`,
    accepts: [`props({ children: body, row: anySnippet })`],
    rejects: [`props({ row: 1 })`],
  },
  "a snippet": {
    source: `${script(`import type { Snippet } from "svelte";\nlet { row }: { row?: Snippet<[{ id: number }]> } = $props();`)}{@render row?.({ id: 1 })}`,
    accepts: [`props({ row: anySnippet })`, `props({})`],
    rejects: [`props({ row: 1 })`],
  },
  "a module export": {
    source: `<script context="module" lang="ts">\nexport const SIZES = ["a", "b"] as const;\nexport function add(a: number, b = 1): number { return a + b; }\nexport class Store { value = 1; set(value: number): void {} }\nexport let changing = "a";\n</script>\n`,
    accepts: [
      `{ const size: "a" | "b" = module.SIZES[0]; }`,
      `{ const sum: number = module.add(1); }`,
      `new module.Store().set(new module.Store().value)`,
      `{ const text: string = module.changing; }`,
    ],
    rejects: [`module.add("a")`],
  },
  "a context": {
    source: script(
      `import { setContext } from "svelte";\nlet count: number = 1;\nconst add = (id: string): void => {};\nsetContext("my-tabs", { count, add });`,
    ),
    accepts: [`{ const context: module.MyTabsContext = { count: 1, add: (id) => { id.toUpperCase(); } }; }`],
    rejects: [`{ const context: module.MyTabsContext = { count: "a", add: () => {} }; }`],
  },
  "a typedef": {
    source: script(`/** @typedef {{ id: string }} Item */\n/** @type {Item[]} */\nexport let items = [];`),
    accepts: [`{ const item: module.Item = { id: "a" }; props({ items: [item] }); }`],
    rejects: [`props({ items: [{ id: 1 }] })`],
  },
  "a type parameter": {
    source: script(
      `export let rows: Row[] = [];\nexport let key: K;`,
      ` generics="Row extends { id: string }, K extends keyof Row = keyof Row"`,
    ),
    accepts: [`{ const all: module.FixtureProps<{ id: string; own: number }> = { rows: [], key: "own" }; }`],
    rejects: [`{ const all: module.FixtureProps<{ id: string }> = { rows: [], key: "own" }; }`],
  },
};

const head = (
  format: "class" | "component",
  i: number,
) => `import { mount, type ComponentProps, type Snippet } from "svelte";
import * as module from "./${format}${i}";
import C from "./${format}${i}";
type Props = ComponentProps<${format === "class" ? "C" : "typeof C"}>;
declare const anySnippet: Snippet<[any]>;
declare const body: Snippet;
declare const made: ${format === "class" ? "C" : "ReturnType<typeof C>"};
const props = (value: Props) => value;
mount(C, { target: document.body, props: {} as Props });
`;
const HEAD_LINES = head("class", 0).split("\n").length;

const usages = Object.values(USAGES);
const names = Object.keys(USAGES);
const FORMATS = ["class", "component"] as const;
const lines = usages.flatMap(({ accepts, rejects = [] }, i) =>
  FORMATS.flatMap((format) => [
    ...accepts.map((code) => ({ name: names[i], i, format, code, verb: "accepts" })),
    ...rejects.map((code) => ({ name: names[i], i, format, code, verb: "rejects" })),
  ]),
);

describe("a generated .d.ts", () => {
  let errors: string[][];

  beforeAll(() => {
    const files: Record<string, string> = {};
    for (const [i] of usages.entries()) {
      for (const format of FORMATS) {
        const code = lines.filter((line) => line.i === i && line.format === format).map((line) => line.code);
        files[`use-${format}${i}.ts`] = `${head(format, i)}${code.join(";\n")};\n`;
      }
    }
    errors = definitionErrors(
      usages.map(({ source }) => source),
      files,
    );
  }, 60_000);

  test.each(lines)("with $name in $format format $verb $code", ({ i, format, code, verb }) => {
    const own = lines.filter((line) => line.i === i && line.format === format);
    const line = HEAD_LINES + own.findIndex((entry) => entry.code === code);
    const found = errors[i].filter((error) => error.startsWith(`use-${format}${i}.ts:${line} `));
    if (verb === "accepts") expect(found).toEqual([]);
    else expect(found).not.toEqual([]);
  });

  test.each(names.map((name, i) => ({ name, i })))("type-checks with $name", ({ i }) => {
    expect(errors[i].filter((error) => !error.startsWith("use-"))).toEqual([]);
  });
});
