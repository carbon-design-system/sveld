import ComponentParser from "../src/ComponentParser";
import { diffApiDocuments } from "../src/check";
import { buildComponentApiDocument } from "../src/writer/document-model";
import { definitionErrors, FIXTURE_FILE as FILE } from "./definitions";

type Api = ReturnType<ComponentParser["parseSvelteComponent"]>;
/** `runes` and `legacy` can't share a component; the rest go with either. */
type Spelling = {
  before?: string;
  module?: string;
  script?: string;
  markup?: string;
  generics?: string;
  mode?: "runes" | "legacy";
};
type Fact = {
  read: (api: Api) => unknown;
  expected: unknown;
  spellings: Record<string, Spelling>;
};

const legacy = (script: string, rest: Spelling = {}): Spelling => ({ script, mode: "legacy", ...rest });
const runes = (script: string, rest: Spelling = {}): Spelling => ({ script, mode: "runes", ...rest });

const prop = (name: string) => (api: Api) => {
  const found = api.props.find((item) => item.name === name);
  return (
    found && {
      type: compact(found.type),
      description: found.description,
      deprecated: found.deprecated,
      isRequired: found.isRequired,
    }
  );
};
const moduleExport = (name: string) => (api: Api) => {
  const found = api.moduleExports.find((item) => item.name === name);
  return found && { type: found.type, description: found.description, kind: found.kind };
};
const event = (name: string) => (api: Api) => {
  const found = api.events.find((item) => item.name === name);
  return (
    found && {
      type: found.type,
      detail: compact("detail" in found ? found.detail : undefined),
      description: found.description,
    }
  );
};
const slot = (name: string | null) => (api: Api) => {
  const found = api.slots.find((item) => (item.name ?? null) === name);
  return found && { props: compact(found.slot_props), description: found.description };
};
const context = (key: string) => (api: Api) => {
  const found = api.contexts?.find((item) => item.key === key);
  return (
    found && Object.fromEntries(found.properties.map((item) => [item.name, [compact(item.type), item.description]]))
  );
};
const SPACING_REGEX = /[\s;,]+/g;
const compact = (type: string | undefined) => type?.replace(SPACING_REGEX, " ").replace(" }", "}").replace("{ ", "{");

/** One thing a component's API can hold, and the ways to write it. */
const FACTS: Record<string, Fact> = {
  "a documented prop": {
    read: prop("size"),
    expected: { type: `"a" | "b"`, description: "How big.", deprecated: undefined, isRequired: false },
    spellings: {
      "JSDoc type after the text": legacy(`/**\n * How big.\n * @type {"a" | "b"}\n */\nexport let size = "a";`),
      "JSDoc type on two lines": legacy(`/**\n * How big.\n * @type {"a" |\n *   "b"}\n */\nexport let size = "a";`),
      "TypeScript annotation": legacy(`/** How big. */\nexport let size: "a" | "b" = "a";`),
      "a cast": legacy(`/** How big. */\nexport let size = "a" as "a" | "b";`),
      "a JSDoc cast": legacy(`/** How big. */\nexport let size = /** @type {"a" | "b"} */ ("a");`),
      "an export specifier": legacy(`/**\n * How big.\n * @type {"a" | "b"}\n */\nlet size = "a";\nexport { size };`),
      "an export specifier before it": legacy(`export { size };\n/** How big. */\nlet size: "a" | "b" = "a";`),
      "a renamed export": legacy(
        `/**\n * How big.\n * @type {"a" | "b"}\n */\nlet other = "a";\nexport { other as size };`,
      ),
      "a default from a constant": legacy(`const A = "a";\n/** How big. */\nexport let size: "a" | "b" = A;`),
      "a default from a later constant": legacy(`/** How big. */\nexport let size: "a" | "b" = A;\nconst A = "a";`),
      "a comment before it": legacy(
        `/**\n * How big.\n * @type {"a" | "b"}\n */\n// eslint-disable-next-line\nexport let size = "a";`,
      ),
      "an inline props type": runes(`let { size = "a" }: {\n  /** How big. */\n  size?: "a" | "b";\n} = $props();`),
      "a props interface": runes(
        `interface Props {\n  /** How big. */\n  size?: "a" | "b";\n}\nlet { size = "a" }: Props = $props();`,
      ),
      "a props type alias": runes(
        `type Props = {\n  /** How big. */\n  size?: "a" | "b";\n};\nlet { size = "a" }: Props = $props();`,
      ),
      "an inherited props interface": runes(
        `interface Base {\n  /** How big. */\n  size?: "a" | "b";\n}\ninterface Props extends Base { own?: number }\nlet { size = "a", own }: Props = $props();`,
      ),
      "an intersection": runes(
        `type Base = {\n  /** How big. */\n  size?: "a" | "b";\n};\nlet { size = "a", own }: Base & { own?: number } = $props();`,
      ),
      "a generic props type": runes(
        `interface Props<T> {\n  /** How big. */\n  size?: T;\n}\nlet { size = "a" }: Props<"a" | "b"> = $props();`,
      ),
      "a props type in the module script": runes(`let { size = "a" }: Props = $props();`, {
        module: `interface Props {\n  /** How big. */\n  size?: "a" | "b";\n}`,
      }),
      "a cast $props()": runes(`let { size = "a" } = $props() as {\n  /** How big. */\n  size?: "a" | "b";\n};`),
      "a renamed binding": runes(`let { size: local = "a" }: {\n  /** How big. */\n  size?: "a" | "b";\n} = $props();`),
      $bindable: runes(`let { size = $bindable("a") }: {\n  /** How big. */\n  size?: "a" | "b";\n} = $props();`),
      "a whole props object": runes(`let props: {\n  /** How big. */\n  size?: "a" | "b";\n} = $props();`),
      "a JSDoc comment on the binding": runes(
        `let {\n  /**\n   * How big.\n   * @type {"a" | "b"}\n   */\n  size = "a",\n} = $props();`,
      ),
      "a JSDoc typedef on $props()": runes(
        `/**\n * @typedef {object} Props\n * @property {"a" | "b"} [size] How big.\n */\n/** @type {Props} */\nlet { size = "a" } = $props();`,
      ),
    },
  },
  "a required prop": {
    read: prop("must"),
    expected: { type: "string", description: "Needed.", deprecated: "Use `x`.", isRequired: true },
    spellings: {
      JSDoc: legacy(`/**\n * Needed.\n * @deprecated Use \`x\`.\n * @type {string}\n */\nexport let must;`),
      TypeScript: legacy(`/**\n * Needed.\n * @deprecated Use \`x\`.\n */\nexport let must: string;`),
      "a definite assignment": legacy(`/**\n * Needed.\n * @deprecated Use \`x\`.\n */\nexport let must!: string;`),
      "a renamed export": legacy(
        `/**\n * Needed.\n * @deprecated Use \`x\`.\n */\nlet raw: string;\nexport { raw as must };`,
      ),
      interface: runes(
        `interface Props {\n  /**\n   * Needed.\n   * @deprecated Use \`x\`.\n   */\n  must: string;\n}\nlet { must }: Props = $props();`,
      ),
      binding: runes(
        `let {\n  /**\n   * Needed.\n   * @deprecated Use \`x\`.\n   * @type {string}\n   */\n  must,\n} = $props();`,
      ),
    },
  },
  "a callback prop": {
    read: (api) => compact(api.props.find((item) => item.name === "format")?.type),
    expected: "(value: string count?: number) => string",
    spellings: {
      "a JSDoc type": legacy(
        `/** @type {(value: string, count?: number) => string} */\nexport let format = (value) => value;`,
      ),
      "JSDoc params": legacy(
        `/**\n * @param {string} value\n * @param {number} [count]\n * @returns {string}\n */\nexport let format = (value, count) => value;`,
      ),
      "a TypeScript type": legacy(`export let format: (value: string, count?: number) => string = (value) => value;`),
      "a TypeScript function": legacy(`export let format = (value: string, count?: number): string => value;`),
      "a TypeScript function expression": legacy(
        `export let format = function (value: string, count?: number): string { return value; };`,
      ),
      "a default declared below": legacy(
        `export let format = toText;\n/**\n * @param {string} value\n * @param {number} [count]\n * @returns {string}\n */\nfunction toText(value, count) { return value; }`,
      ),
      "a typed default declared below": legacy(
        `export let format = toText;\nfunction toText(value: string, count?: number): string { return value; }`,
      ),
      "a property": runes(`let { format }: { format?: (value: string, count?: number) => string } = $props();`),
      "a method": runes(`let { format }: { format?(value: string, count?: number): string } = $props();`),
    },
  },
  "an instance function": {
    read: (api) => {
      const found = api.props.find((item) => item.name === "focus");
      return found && { type: compact(found.type), description: found.description };
    },
    expected: { type: "(delay: number) => boolean", description: "Focuses it." },
    spellings: {
      JSDoc: legacy(
        `/**\n * Focuses it.\n * @param {number} delay\n * @returns {boolean}\n */\nexport function focus(delay) { return !delay; }`,
      ),
      "a JSDoc function type": legacy(
        `/**\n * Focuses it.\n * @type {(delay: number) => boolean}\n */\nexport function focus(delay) { return !delay; }`,
      ),
      TypeScript: legacy(`/** Focuses it. */\nexport function focus(delay: number): boolean { return !delay; }`),
      "a constant arrow": legacy(`/** Focuses it. */\nexport const focus = (delay: number): boolean => !delay;`),
      "a constant function": legacy(
        `/** Focuses it. */\nexport const focus = function (delay: number): boolean { return !delay; };`,
      ),
      "a specifier": legacy(
        `/** Focuses it. */\nfunction focus(delay: number): boolean { return !delay; }\nexport { focus };`,
      ),
      "a renamed specifier": legacy(
        `/** Focuses it. */\nfunction run(delay: number): boolean { return !delay; }\nexport { run as focus };`,
      ),
      runes: runes(
        `let {} = $props();\n/** Focuses it. */\nexport function focus(delay: number): boolean { return !delay; }`,
      ),
    },
  },
  "a module function": {
    read: (api) => {
      const found = api.moduleExports.find((item) => item.name === "add");
      return found && { type: compact(found.type), description: found.description };
    },
    expected: { type: "(a: number b?: string) => number", description: "Adds." },
    spellings: {
      JSDoc: {
        module: `/**\n * Adds.\n * @param {number} a\n * @param {string} [b]\n * @returns {number}\n */\nexport function add(a, b) { return a; }`,
      },
      TypeScript: { module: `/** Adds. */\nexport function add(a: number, b?: string): number { return a; }` },
      "a constant": { module: `/** Adds. */\nexport const add = (a: number, b?: string): number => a;` },
      "a specifier": {
        module: `/** Adds. */\nfunction add(a: number, b?: string): number { return a; }\nexport { add };`,
      },
      "a renamed specifier": {
        module: `/** Adds. */\nfunction sum(a: number, b?: string): number { return a; }\nexport { sum as add };`,
      },
    },
  },
  "a module constant": {
    read: moduleExport("SIZES"),
    expected: { type: `readonly ["a", "b"]`, description: "Sizes.", kind: "const" },
    spellings: {
      "as const": { module: `/** Sizes. */\nexport const SIZES = ["a", "b"] as const;` },
      "a specifier": { module: `/** Sizes. */\nconst SIZES = ["a", "b"] as const;\nexport { SIZES };` },
      TypeScript: { module: `/** Sizes. */\nexport const SIZES: readonly ["a", "b"] = ["a", "b"];` },
      JSDoc: { module: `/**\n * Sizes.\n * @type {readonly ["a", "b"]}\n */\nexport const SIZES = ["a", "b"];` },
    },
  },
  "a dispatched event": {
    read: event("save"),
    expected: { type: "dispatched", detail: "{id: string}", description: "Saved it." },
    spellings: Object.fromEntries(
      Object.entries({
        "an @event tag": [
          `/**\n * Saved it.\n * @event {{ id: string }} save\n */\nconst dispatch = createEventDispatcher();`,
          `dispatch("save", { id });`,
        ],
        "an @event tag with its text after a dash": [
          `/** @event {{ id: string }} save - Saved it. */\nconst dispatch = createEventDispatcher();`,
          `dispatch("save", { id });`,
        ],
        "an @event tag with properties": [
          `/**\n * Saved it.\n * @event save\n * @type {object}\n * @property {string} id\n */\nconst dispatch = createEventDispatcher();`,
          `dispatch("save", { id });`,
        ],
        "an @event tag typed by its dispatch": [
          `/**\n * Saved it.\n * @event save\n */\nconst dispatch = createEventDispatcher();`,
          `dispatch("save", { id: "a" });`,
        ],
        "a constant name": [
          `/**\n * Saved it.\n * @event {{ id: string }} save\n */\nconst NAME = "save";\nconst dispatch = createEventDispatcher();`,
          `dispatch(NAME, { id });`,
        ],
        "one of two names": [
          `/**\n * Saved it.\n * @event {{ id: string }} save\n */\nconst dispatch = createEventDispatcher();`,
          `dispatch(id ? "save" : "other", { id });`,
        ],
        "a template name": [
          `/**\n * Saved it.\n * @event {{ id: string }} save\n */\nconst dispatch = createEventDispatcher();`,
          "dispatch(`save`, { id });",
        ],
        "a dispatcher with another name": [
          `/**\n * Saved it.\n * @event {{ id: string }} save\n */\nconst fire = createEventDispatcher();`,
          `fire("save", { id });`,
        ],
      }).map(([name, [before, call]]) => [
        name,
        legacy(`import { createEventDispatcher } from "svelte";\n${before}\nfunction onSave(id: string) { ${call} }`),
      ]),
    ),
  },
  "an event with no detail": {
    read: (api) => {
      const found = api.events.find((item) => item.name === "close");
      return found && { type: found.type, detail: "detail" in found ? found.detail : undefined };
    },
    expected: { type: "dispatched", detail: "null" },
    spellings: Object.fromEntries(
      Object.entries({
        "no argument": `const dispatch2 = create();\ndispatch2("close");`,
        "a null argument": `const dispatch2 = create();\ndispatch2("close", null);`,
        "one of two names": `const dispatch2 = create();\ndispatch2(Math.random() > 1 ? "close" : "other2");`,
        "a template name": "const dispatch2 = create();\ndispatch2(`close`);",
        "a constant name": `const CLOSE = "close";\nconst dispatch2 = create();\ndispatch2(CLOSE);`,
        "an @event tag": `/** @event {null} close */\nconst dispatch2 = create();\ndispatch2("close");`,
        "a typed dispatcher": `const dispatch2 = create<{ close: null }>();\ndispatch2("close");`,
      }).map(([name, code]) => [name, legacy(`import { createEventDispatcher as create } from "svelte";\n${code}`)]),
    ),
  },
  "a forwarded event": {
    read: (api) =>
      api.events
        .filter((item) => item.name === "keydown")
        .map(({ type, ...item }) => [type, "element" in item && item.element]),
    expected: [["forwarded", "input"]],
    spellings: {
      "a directive": { markup: `<input on:keydown />`, mode: "legacy" },
      "inside a block": { markup: `{#if true}<input on:keydown />{/if}`, mode: "legacy" },
      "beside a handler": { markup: `<input on:keydown={() => {}} on:keydown />`, mode: "legacy" },
    },
  },
  "a named slot": {
    read: slot("row"),
    expected: { props: "{id: number}", description: "One row." },
    spellings: {
      "a @slot tag with its type on several lines": legacy(
        `/**\n * @slot {{\n *   id: number;\n * }} row One row.\n */`,
        {
          markup: `<slot name="row" id={1} />`,
        },
      ),
      "a @slot tag": legacy(`/**\n * One row.\n * @slot {{ id: number }} row\n */`, {
        markup: `<slot name="row" id={1} />`,
      }),
      "a @slot tag with its text after it": legacy(`/** @slot {{ id: number }} row One row. */`, {
        markup: `<slot name="row" id={1} />`,
      }),
      "a @slot tag with its text after a dash": legacy(`/** @slot {{ id: number }} row - One row. */`, {
        markup: `<slot name="row" id={1} />`,
      }),
      "a @snippet tag": legacy(`/**\n * One row.\n * @snippet {{ id: number }} row\n */`, {
        markup: `<slot name="row" id={1} />`,
      }),
      "a rendered snippet": runes(`/**\n * One row.\n * @snippet {{ id: number }} row\n */\nlet { row } = $props();`, {
        markup: `{@render row({ id: 1 })}`,
      }),
      "an optionally rendered snippet": runes(
        `/**\n * One row.\n * @snippet {{ id: number }} row\n */\nlet { row } = $props();`,
        {
          markup: `{@render row?.({ id: 1 })}`,
        },
      ),
      "a snippet read off props": runes(
        `/**\n * One row.\n * @snippet {{ id: number }} row\n */\nlet props = $props();`,
        {
          markup: `{@render props.row({ id: 1 })}`,
        },
      ),
    },
  },
  "slot props": {
    read: (api) => compact(api.slots.find((item) => item.name === "cell")?.slot_props),
    expected: "{total: number text: string}",
    spellings: {
      "from typed variables": legacy(`let total: number = 1;\nlet text: string = "";`, {
        markup: `<slot name="cell" {total} {text} />`,
      }),
      "from JSDoc variables": legacy(`/** @type {number} */\nlet total = 1;\n/** @type {string} */\nlet text = "";`, {
        markup: `<slot name="cell" {total} {text} />`,
      }),
      "from initializers": legacy(`let total = 1;\nlet text = "";`, { markup: `<slot name="cell" {total} {text} />` }),
      "from an object's members": legacy(`/** @type {{ total: number; text: string }} */\nlet data;`, {
        markup: `<slot name="cell" total={data.total} text={data.text} />`,
      }),
      "from a spread": legacy(`/** @type {{ total: number; text: string }} */\nlet data;`, {
        markup: `<slot name="cell" {...data} />`,
      }),
      "from a snippet's argument": runes(`let { cell } = $props();\nlet total: number = 1;\nlet text: string = "";`, {
        markup: `{@render cell({ total, text })}`,
      }),
    },
  },
  "a context": {
    read: context("tabs"),
    expected: { count: ["number", "How many."], push: ["(id: string) => void", "Adds one."] },
    spellings: Object.fromEntries(
      Object.entries({
        "JSDoc on the variables": `/**\n * How many.\n * @type {number}\n */\nlet count = 1;\n/**\n * Adds one.\n * @type {(id: string) => void}\n */\nconst push = (id) => {};\nsetContext("tabs", { count, push });`,
        "TypeScript variables": `/** How many. */\nlet count: number = 1;\n/** Adds one. */\nconst push = (id: string): void => {};\nsetContext("tabs", { count, push });`,
        "JSDoc types with their text on one line": `/** @type {number} How many. */\nlet count = 1;\n/** @type {(id: string) => void} Adds one. */\nconst push = (id) => {};\nsetContext("tabs", { count, push });`,
        "a spread": `/** How many. */\nlet count = 1;\nconst more = {\n  /** Adds one. */\n  push: (id: string): void => {},\n};\nsetContext("tabs", { count, ...more });`,
        "a variable's object": `const value = {\n  /** How many. */\n  count: 1,\n  /** Adds one. */\n  push: (id: string): void => {},\n};\nsetContext("tabs", value);`,
        "a trailing comment on its variable": `/** How many. */\nlet count = 1; /** Trailing. */\n/** Adds one. */\nconst push = (id: string): void => {}; /** Trailing. */\nsetContext("tabs", { count, push });`,
        "a function declaration": `/** How many. */\nlet count = 1;\n/** Adds one. */\nfunction push(id: string): void {}\nsetContext("tabs", { count, push });`,
        "a function with JSDoc params": `/** How many. */\nlet count = 1;\n/**\n * Adds one.\n * @param {string} id\n * @returns {void}\n */\nfunction push(id) {}\nsetContext("tabs", { count, push });`,
        "JSDoc on the members": `setContext("tabs", {\n  /** How many. */\n  count: 1,\n  /** Adds one. */\n  push: (id: string): void => {},\n});`,
        "a method and a getter": `let n = 1;\nsetContext("tabs", {\n  /** How many. */\n  get count(): number { return n; },\n  /** Adds one. */\n  push(id: string): void {},\n});`,
        "a constant key": `const KEY = "tabs";\nsetContext(KEY, {\n  /** How many. */\n  count: 1,\n  /** Adds one. */\n  push: (id: string): void => {},\n});`,
      }).map(([name, code]) => [name, { script: `import { setContext } from "svelte";\n${code}` }]),
    ),
  },
  "a typedef": {
    read: (api) => {
      const found = api.typedefs.find((item) => item.name === "Item");
      return found && compact(found.ts)?.replace("type Item = ", "").replace("interface Item ", "").includes("{");
    },
    expected: true,
    spellings: {
      "an inline typedef": { script: `/** @typedef {{ id: string }} Item */` },
      "a typedef with properties": { script: `/**\n * @typedef {object} Item\n * @property {string} id The id.\n */` },
      "a typedef named first": { script: `/**\n * @typedef Item\n * @type {object}\n * @property {string} id\n */` },
    },
  },
  "a prop that uses a local type": {
    read: (api) => api.props.find((item) => item.name === "local")?.type,
    expected: "Local[]",
    spellings: {
      "a typedef above": legacy(
        `/** @typedef {{ id: string }} Local */\n/** @type {Local[]} */\nexport let local = [];`,
      ),
      "a typedef below": legacy(
        `/** @type {Local[]} */\nexport let local = [];\n/** @typedef {{ id: string }} Local */`,
      ),
      "an interface": legacy(`interface Local { id: string }\nexport let local: Local[] = [];`),
      "an interface below": legacy(`export let local: Local[] = [];\ninterface Local { id: string }`),
      "a type alias": legacy(`type Local = { id: string };\nexport let local: Local[] = [];`),
      "a nested type": legacy(`type Id = string;\ninterface Local { id: Id }\nexport let local: Local[] = [];`),
      "an enum": legacy(`enum Local { A, B }\nexport let local: Local[] = [];`),
      "a module script's type": legacy(`export let local: Local[] = [];`, {
        module: `export interface Local { id: string }`,
      }),
      "a type import": legacy(
        `import type { SvelteComponent as Local } from "svelte";\nexport let local: Local[] = [];`,
      ),
      "an inline type import": legacy(
        `import { type SvelteComponent as Local } from "svelte";\nexport let local: Local[] = [];`,
      ),
      "a value import": legacy(`import { SvelteComponent as Local } from "svelte";\nexport let local: Local[] = [];`),
      "a props member": runes(`interface Local { id: string }\nlet { local = [] }: { local?: Local[] } = $props();`),
      "a JSDoc props member": runes(
        `/** @typedef {{ id: string }} Local */\n/** @type {{ local?: Local[] }} */\nlet { local = [] } = $props();`,
      ),
    },
  },
  "a generic prop": {
    read: (api) => [api.generics?.[0], api.props.find((item) => item.name === "rows")?.type],
    expected: ["Row", "Row[]"],
    spellings: {
      "@template beside an unrelated typedef": legacy(
        `/**\n * @template {{ id: string }} Row\n * @typedef {{ own: number }} Unrelated\n */\n/** @type {Row[]} */\nexport let rows = [];`,
      ),
      "the generics attribute": {
        generics: `Row extends { id: string }`,
        script: `export let rows: Row[] = [];`,
        mode: "legacy",
      },
      "@template": legacy(`/** @template {{ id: string }} Row */\n/** @type {Row[]} */\nexport let rows = [];`),
      "@template with a default": legacy(
        `/** @template {{ id: string }} [Row={ id: string }] */\n/** @type {Row[]} */\nexport let rows = [];`,
      ),
      "@template beside the type": legacy(
        `/**\n * @template {{ id: string }} Row\n * @type {Row[]}\n */\nexport let rows = [];`,
      ),
      "@generics": legacy(
        `/** @generics {Row extends { id: string }} Row */\n/** @type {Row[]} */\nexport let rows = [];`,
      ),
      runes: {
        generics: `Row extends { id: string }`,
        script: `let { rows = [] }: { rows?: Row[] } = $props();`,
        mode: "runes",
      },
    },
  },
  "rest props on an element": {
    read: (api) => api.rest_props,
    expected: { type: "Element", name: "button" },
    spellings: {
      $$restProps: { markup: `<button {...$$restProps}></button>`, mode: "legacy" },
      "$$restProps before other attributes": { markup: `<button {...$$restProps} class="a"></button>`, mode: "legacy" },
      "$$restProps inside a block": { markup: `{#if true}<button {...$$restProps}></button>{/if}`, mode: "legacy" },
      "a rest binding": runes(`let { ...rest } = $props();`, { markup: `<button {...rest}></button>` }),
    },
  },
  "an extended interface": {
    read: (api) => api.extends,
    expected: { interface: "ButtonProps", import: `"./types"` },
    spellings: {
      "@extends": { script: `/** @extends {"./types"} ButtonProps */` },
      "@extendProps": { script: `/** @extendProps {"./types"} ButtonProps */` },
      "@extends without quotes": { script: `/** @extends {./types} ButtonProps */` },
      "@extends on two lines": { script: `/**\n * @extends {"./types"}\n * ButtonProps\n */` },
    },
  },
  "an element binding": {
    read: (api) => api.props.find((item) => item.name === "ref")?.type,
    expected: "null | HTMLInputElement",
    spellings: {
      "with a declared type": legacy(`/** @type {null | HTMLInputElement} */\nexport let ref = null;`, {
        markup: `<input bind:this={ref} />`,
      }),
      "with an annotation": legacy(`export let ref: null | HTMLInputElement = null;`, {
        markup: `<input bind:this={ref} />`,
      }),
      legacy: legacy(`export let ref = null;`, { markup: `<input bind:this={ref} />` }),
      "inside a block": legacy(`export let ref = null;`, { markup: `{#if true}<input bind:this={ref} />{/if}` }),
      runes: runes(`let { ref = $bindable(null) } = $props();`, { markup: `<input bind:this={ref} />` }),
    },
  },
  "a prop the component changes": {
    read: (api) => api.props.find((item) => item.name === "open")?.reactive,
    expected: true,
    spellings: {
      "a bound member": legacy(`export let open = { a: 1 };`, { markup: `<input bind:value={open.a} />` }),
      "an assignment in an each block": legacy(`export let open = false;`, {
        markup: `{#each [1] as item}<button on:click={() => (open = item)}></button>{/each}`,
      }),
      "an assignment": legacy(`export let open = false;\nfunction toggle() { open = !open; }`),
      "an assignment in markup": legacy(`export let open = false;`, {
        markup: `<button on:click={() => (open = true)}></button>`,
      }),
      "a binding": legacy(`export let open = false;`, { markup: `<input type="checkbox" bind:checked={open} />` }),
      "a specifier": legacy(`let open = false;\nfunction toggle() { open = !open; }\nexport { open };`),
      $bindable: runes(`let { open = $bindable(false) } = $props();`),
    },
  },
  "an event both dispatched and forwarded": {
    read: (api) =>
      api.events.filter((item) => item.name === "click").map((item) => [item.type, "detail" in item && item.detail]),
    expected: [["dispatched", "number"]],
    spellings: Object.fromEntries(
      Object.entries({
        "a tag": [`/** @event {number} click */\nconst dispatch3 = both();\ndispatch3("click", 1);`, ""],
        "a dispatch below": [
          `const dispatch3 = both<{ click: number }>();\ndispatch3("click", 1);`,
          `<button on:click></button>`,
        ],
        "a dispatch from the host": [
          `/** @event {number} click */\nconst dispatch3 = both();\nfunction fire() { $host().dispatchEvent(new CustomEvent("click", { detail: 1 })); }`,
          `<svelte:options customElement="x-y" /><button on:click></button>`,
        ],
        "a dispatch in markup": [
          `/** @event {number} click */\nconst dispatch3 = both();`,
          `<button on:click></button><button on:blur={() => dispatch3("click", 1)}></button>`,
        ],
      }).map(([name, [code, markup]]) => [
        name,
        legacy(`import { createEventDispatcher as both } from "svelte";\n${code}`, { markup }),
      ]),
    ),
  },
  "optional slot props": {
    read: (api) => compact(api.slots.find((item) => item.name === "opt")?.slot_props),
    expected: "{must: string may?: number}",
    spellings: {
      "a @slot tag": legacy(`/** @slot {{ must: string; may?: number }} opt */`, { markup: `<slot name="opt" />` }),
      "a spread": legacy(`/** @type {{ must: string; may?: number }} */\nlet opts;`, {
        markup: `<slot name="opt" {...opts} />`,
      }),
      "a typed spread": legacy(`let opts: { must: string; may?: number };`, {
        markup: `<slot name="opt" {...opts} />`,
      }),
      "a spread argument": runes(`let { opt } = $props();\nlet opts: { must: string; may?: number };`, {
        markup: `{@render opt({ ...opts })}`,
      }),
    },
  },
  "literal slot props": {
    read: (api) => compact(api.slots.find((item) => item.name === "lit")?.slot_props),
    expected: `{kind: "a" n: 1}`,
    spellings: {
      attributes: { markup: `<slot name="lit" kind="a" n={1} />`, mode: "legacy" },
      expressions: { markup: `<slot name="lit" kind={"a"} n={1} />`, mode: "legacy" },
      "a snippet's argument": runes(`let { lit } = $props();`, { markup: `{@render lit({ kind: "a", n: 1 })}` }),
    },
  },
  "the default slot": {
    read: (api) => api.slots.filter((item) => item.default).map((item) => [compact(item.slot_props), item.description]),
    expected: [["Record<string never>", "The body."]],
    spellings: {
      "a @slot tag": legacy(`/**\n * The body.\n * @slot {{}}\n */`, { markup: `<slot />` }),
      "a dash": legacy(`/** @slot {{}} - The body. */`, { markup: `<slot />` }),
      "the name default": legacy(`/** @slot {{}} default - The body. */`, { markup: `<slot />` }),
      "a self-named slot": legacy(`/** @slot {{}} - The body. */`, { markup: `<slot name="default" />` }),
      children: runes(`/** @snippet {{}} children - The body. */\nlet { children } = $props();`, {
        markup: `{@render children?.()}`,
      }),
    },
  },
  "a snippet with positional arguments": {
    read: (api) => api.props.some((item) => item.name === "pair") || api.slots.some((item) => item.name === "pair"),
    expected: true,
    spellings: {
      typed: runes(
        `import type { Snippet } from "svelte";\nlet { pair }: { pair?: Snippet<[number, string]> } = $props();`,
        { markup: `{@render pair?.(1, "a")}` },
      ),
    },
  },
  "a component comment": {
    read: (api) => api.componentComment?.trim(),
    expected: "About it.",
    spellings: {
      "before the script": { before: `<!-- @component\nAbout it.\n-->` },
      "after the script": { markup: `<!-- @component\nAbout it.\n-->` },
      "on one line": { markup: `<!-- @component About it. -->` },
    },
  },
  "a typedef's members": {
    read: (api) => {
      const members = api.typedefs.find((item) => item.name === "Row2")?.ts ?? "";
      return ["id: string", "own?: number"].map((member) => members.includes(member));
    },
    expected: [true, true],
    spellings: {
      "with a union": {
        script: `/** @typedef {{ kind: "a"; id: string; own?: number } | { kind: "b"; id: string; own?: number }} Row2 */`,
      },
      inline: { script: `/** @typedef {{ id: string; own?: number }} Row2 */` },
      "with properties": {
        script: `/**\n * @typedef {object} Row2\n * @property {string} id\n * @property {number} [own]\n */`,
      },
      "with a default": {
        script: `/**\n * @typedef {object} Row2\n * @property {string} id\n * @property {number} [own=1]\n */`,
      },
      "with property text": {
        script: `/**\n * @typedef {object} Row2 A row.\n * @property {string} id - The id.\n * @property {number} [own] - Its own.\n */`,
      },
    },
  },
  "an element binding declared wider": {
    read: (api) => api.props.find((item) => item.name === "wide")?.type,
    expected: "null | HTMLElement",
    spellings: {
      JSDoc: legacy(`/** @type {null | HTMLElement} */\nexport let wide = null;`, {
        markup: `<input bind:this={wide} />`,
      }),
      TypeScript: legacy(`export let wide: null | HTMLElement = null;`, { markup: `<input bind:this={wide} />` }),
      runes: runes(`let { wide = $bindable(null) }: { wide?: null | HTMLElement } = $props();`, {
        markup: `<input bind:this={wide} />`,
      }),
    },
  },
  "an unannotated function": {
    read: (api) => compact([...api.props, ...api.moduleExports].find((item) => item.name === "go")?.type),
    expected: "(a: any b?: any) => string",
    spellings: {
      "a declaration": legacy(`export function go(a, b = 1) { return "a"; }`),
      "a specifier": legacy(`function go(a, b = 1) { return "a"; }\nexport { go };`),
      "a constant arrow": legacy(`export const go = (a, b = 1) => "a";`),
      "a module function": { module: `export function go(a, b = 1) { return "a"; }` },
      "a module arrow": { module: `export const go = (a, b = 1) => "a";` },
    },
  },
  "a default through constants": {
    read: (api) => {
      const found = api.props.find((item) => item.name === "via");
      return found && [found.type, found.value];
    },
    expected: ["string", `"a"`],
    spellings: {
      "a literal": legacy(`export let via = "a";`),
      "one constant": legacy(`const V1 = "a";\nexport let via = V1;`),
      "three constants": legacy(`const V1 = "a";\nconst V2 = V1;\nconst V3 = V2;\nexport let via = V3;`),
      "a module constant": legacy(`export let via = V1;`, { module: `const V1 = "a";` }),
      "a specifier": legacy(`let near = "a";\nexport { near as via };`),
      runes: runes(`const V1 = "a";\nlet { via = V1 } = $props();`),
      "a bindable constant": runes(`const V1 = "a";\nlet { via = $bindable(V1) } = $props();`),
      "a function's local of the same name": legacy(
        `function unrelated() { const via = 1; const V1 = 2; return via + V1; }\nconst V1 = "a";\nexport let via = V1;`,
      ),
    },
  },
  "a module variable": {
    read: moduleExport("mode"),
    expected: { type: "string", description: "Its mode.", kind: "let" },
    spellings: {
      "an inferred type": { module: `/** Its mode. */\nexport let mode = "a";` },
      TypeScript: { module: `/** Its mode. */\nexport let mode: string = "a";` },
      JSDoc: { module: `/**\n * Its mode.\n * @type {string}\n */\nexport let mode = "a";` },
      "a specifier": { module: `/** Its mode. */\nlet mode = "a";\nexport { mode };` },
    },
  },
  "a hidden context member": {
    read: (api) =>
      buildComponentApiDocument(new Map([["Fixture", { ...api, ...FILE }]]))
        .components[0].contexts?.filter((item) => item.key === "seen")
        .map((item) => [item.key, item.properties.filter((property) => !property.internal).map(({ name }) => name)]),
    expected: [["seen", ["shown"]]],
    spellings: {
      "a member": {
        script: `import { setContext as setHidden } from "svelte";\nsetHidden("seen", {\n  /** @internal */\n  secret: 1,\n  shown: 1,\n});`,
      },
      "a variable": {
        script: `import { setContext as setHidden } from "svelte";\n/** @internal */\nconst secret = 1;\nconst shown = 1;\nsetHidden("seen", { secret, shown });`,
      },
      "a typed variable": {
        script: `import { setContext as setHidden } from "svelte";\n/**\n * @type {number}\n * @internal\n */\nconst secret = 1;\nconst shown = 1;\nsetHidden("seen", { secret, shown });`,
      },
    },
  },
  "a hidden context": {
    read: (api) => api.contexts?.filter((item) => item.key === "veiled").map((item) => item.internal),
    expected: [true],
    spellings: {
      "above the call": {
        script: `import { setContext as setVeiled } from "svelte";\n/** @internal */\nsetVeiled("veiled", { a: 1 });`,
      },
      "on a constant": {
        script: `import { setContext as setVeiled } from "svelte";\n/** @internal */\nconst veil = { a: 1 };\nsetVeiled("veiled", veil);`,
      },
      "on a typed variable": {
        script: `import { setContext as setVeiled } from "svelte";\n/**\n * @type {{ a: number }}\n * @internal\n */\nlet veil = { a: 1 };\nsetVeiled("veiled", veil);`,
      },
    },
  },
  "props named like a type parameter": {
    read: (api) => ["kind", "map"].map((name) => compact(api.props.find((item) => item.name === name)?.type)),
    expected: [`"T" | "U"`, "{T: number}"],
    spellings: {
      inline: runes(`let { kind, map }: { kind: "T" | "U"; map: { T: number } } = $props();`),
      "a generic interface": runes(
        `interface Named<T> { kind: "T" | "U"; map: { T: T } }\nlet { kind, map }: Named<number> = $props();`,
      ),
      "a generic type": runes(
        `type Named<T> = { kind: "T" | "U"; map: { T: T } };\nlet { kind, map }: Named<number> = $props();`,
      ),
    },
  },
  "an untyped prop": {
    read: (api) => {
      const found = api.props.find((item) => item.name === "bare");
      return found && [found.type ?? "any", found.value, found.isRequired];
    },
    expected: ["any", undefined, true],
    spellings: {
      "an export": legacy(`export let bare;`),
      "a specifier": legacy(`let bare;\nexport { bare };`),
      runes: runes(`let { bare } = $props();`),
      "a renamed binding": runes(`let { bare: local } = $props();`),
    },
  },
  "a hidden prop": {
    read: (api) => api.props.find((item) => item.name === "hidden")?.internal,
    expected: true,
    spellings: {
      "@internal below the type": legacy(`/**\n * @type {number}\n * @internal\n */\nexport let hidden = 1;`),
      "@internal": legacy(`/** @internal */\nexport let hidden = 1;`),
      "@ignore": legacy(`/** @ignore */\nexport let hidden = 1;`),
      "@internal above a specifier": legacy(`/** @internal */\nlet hidden = 1;\nexport { hidden };`),
      "@internal in an interface": runes(`let { hidden }: {\n  /** @internal */\n  hidden?: number;\n} = $props();`),
      "@internal on a binding": runes(`let {\n  /** @internal */\n  hidden = 1,\n} = $props();`),
    },
  },
};

function write(spellings: Spelling[]) {
  const generics = spellings.find((spelling) => spelling.generics)?.generics;
  const part = (key: "before" | "module" | "script" | "markup") =>
    spellings.flatMap((spelling) => spelling[key] ?? []).join("\n");
  return `${part("before")}\n<script context="module" lang="ts">\n${part("module")}\n</script>\n\n<script lang="ts"${generics ? ` generics="${generics}"` : ""}>\n${part("script")}\n</script>\n\n${part("markup")}\n`;
}

const parser = new ComponentParser();
const parse = (...spellings: Spelling[]) => parser.parseSvelteComponent(write(spellings), FILE);

const cases = Object.entries(FACTS).flatMap(([fact, { spellings }]) =>
  Object.entries(spellings).map(([name, spelling]) => ({ fact, name, spelling })),
);

test.each(cases)("$fact, written as $name", ({ fact, spelling }) => {
  expect(FACTS[fact].read(parse(spelling))).toEqual(FACTS[fact].expected);
});

const DIAGNOSED = new Set(["an element binding declared wider", "an untyped prop"]);

test.each(cases.filter(({ fact }) => !DIAGNOSED.has(fact)))(
  "$fact, written as $name, gives no diagnostics",
  ({ spelling }) => {
    expect((parse(spelling).diagnostics ?? []).map(({ code, message }) => `${code}: ${message}`)).toEqual([]);
  },
);

const callsProps = (spelling: Spelling) => spelling.script?.includes("$props()") ?? false;
const fits = (a: Spelling, b: Spelling) =>
  (!a.mode || !b.mode || a.mode === b.mode) && !(callsProps(a) && callsProps(b));

describe("reads the same beside", () => {
  test.each(cases.flatMap((entry, i) => Object.keys(FACTS).map((other) => ({ ...entry, other, i }))))(
    "$other: $fact, written as $name",
    ({ fact, spelling, other, i }) => {
      const neighbors = Object.values(FACTS[other].spellings).filter((item) => fits(spelling, item));
      if (fact === other || neighbors.length === 0) return;
      const neighbor = neighbors[i % neighbors.length];
      const pair = i % 2 === 0 ? [spelling, neighbor] : [neighbor, spelling];
      expect({ source: write(pair), actual: FACTS[fact].read(parse(...pair)) }).toEqual({
        source: write(pair),
        actual: FACTS[fact].expected,
      });
    },
  );
});

describe("--check", () => {
  /** `--check` treats any new type parameter or base interface as breaking. */
  const BREAKS_WHEN_ADDED = new Set([
    "a required prop",
    "props named like a type parameter",
    "an untyped prop",
    "a generic prop",
    "an extended interface",
  ]);
  /** Neither changes what a consumer can write. */
  const UNSEEN = new Set(["a hidden prop", "a hidden context", "a component comment"]);
  /** Written another way, these say something else: a typedef is exported and an interface isn't. */
  const CHANGES_WHEN_REWRITTEN = new Set([
    "a prop that uses a local type",
    "a generic prop",
    "a prop the component changes",
    "a typedef's members",
    "an unannotated function",
  ]);
  const document = (...spellings: Spelling[]) =>
    buildComponentApiDocument(new Map([["Fixture", { ...parse(...spellings), ...FILE }]]));
  const bumps = (before: Spelling[], after: Spelling[]) =>
    diffApiDocuments(document(...before), document(...after)).map(({ bump, message }) => `${bump}: ${message}`);
  const isMajor = (change: string) => change.startsWith("major");

  test.each(cases)("$fact, written as $name, is additive to add and breaking to remove", ({ fact, spelling }) => {
    const empty: Spelling = { script: "" };
    if (UNSEEN.has(fact)) return expect(bumps([empty], [spelling])).toEqual([]);
    if (!BREAKS_WHEN_ADDED.has(fact)) expect(bumps([empty], [spelling]).filter(isMajor)).toEqual([]);
    expect(bumps([spelling], [empty]).filter(isMajor)).not.toEqual([]);
  });

  test.each(cases.filter(({ fact }) => !CHANGES_WHEN_REWRITTEN.has(fact)))(
    "$fact, written as $name, changes nothing when rewritten",
    ({ fact, spelling }) => {
      const [first] = Object.values(FACTS[fact].spellings);
      expect(bumps([first], [spelling]).filter(isMajor)).toEqual([]);
    },
  );
});

describe("the .d.ts type-checks", () => {
  let errors: string[][];
  beforeAll(() => {
    const sources = cases.map(({ spelling }) => write([spelling]));
    errors = definitionErrors(sources, { "types.d.ts": "export interface ButtonProps { own?: boolean }" });
  }, 60_000);

  test.each(cases.map((entry, i) => ({ ...entry, i })))("$fact, written as $name", ({ i }) => {
    expect(errors[i]).toEqual([]);
  });
});
