import ComponentParser from "../src/ComponentParser";
import { writeTsDefinition } from "../src/writer/writer-ts-definitions-core";
import { definitionErrors, FIXTURE_FILE as FILE } from "./definitions";

/** Every way a component can bring a type `T` into scope. */
const DECLARATIONS: Record<string, string> = {
  "an interface": `interface T { id: string }`,
  "an exported interface": `export interface T { id: string }`,
  "a type alias": `type T = { id: string };`,
  "an enum": `enum T { A, B }`,
  "a const enum": `const enum T { A, B }`,
  "a type that names another": `type Id = string;\ninterface T { id: Id }`,
  "an interface that extends another": `interface Base { id: string }\ninterface T extends Base { own: number }`,
  "an interface that extends an import": `import type { Base } from "./types";\ninterface T extends Base { own: number }`,
  "a type with a default argument": `type Id = string;\ntype T<K = Id> = { id: K };`,
  "a type with a constraint": `type Id = string;\ntype T<K extends Id = "a"> = { id: K };`,
  "a type of a constant": `const all = { a: 1 };\ntype T = keyof typeof all;`,
  "a typedef": `/** @typedef {{ id: string }} T */`,
  "a typedef that names another": `/** @typedef {string} Id */\n/** @typedef {{ id: Id }} T */`,
  "a callback": `/**\n * @callback T\n * @param {string} id\n * @returns {void}\n */`,
  "a type import": `import type { T } from "./types";`,
  "a renamed type import": `import type { Base as T } from "./types";`,
  "an inline type import": `import { value, type T } from "./types";`,
  "a value import": `import { T } from "./types";`,
  "a default import": `import T from "./types";`,
  "a default type import": `import type T from "./types";`,
  "a default beside named imports": `import T, { value } from "./types";`,
  "a default beside a named type": `import T, { type Base } from "./types";\nexport const other: Base = undefined!;`,
  "a named type beside a namespace": `import type { T } from "./types";\nimport * as ns from "./types";\nexport const other: ns.Base = undefined!;`,
  "a union of object types": `type T = { a: string } | { b: number };`,
  "a typedef of a union": `/** @typedef {{ a: string } | { b: number }} T */`,
  "a typedef of an intersection": `/** @typedef {{ a: string } & { b: number }} T */`,
  "a typedef of an array": `/** @typedef {{ a: string }[]} T */`,
  "an interface with members named like it": `interface T { T: "T"; other: { T: string } }`,
};

/** Every place a component's API can name it. */
const USES: Record<string, string> = {
  "a prop": `export let x: T;`,
  "a JSDoc prop": `/** @type {T} */\nexport let x;`,
  "a type argument": `export let x: Map<string, T[]>;`,
  "a cast default": `export let x = undefined as unknown as T;`,
  "a runes prop": `let { x }: { x: T } = $props();`,
  "a runes props interface": `interface Props { x: T }\nlet { x }: Props = $props();`,
  "a JSDoc runes prop": `/** @type {{ x: T }} */\nlet { x } = $props();`,
  "a function's parameter": `export function run(x: T): void {}`,
  "a function's return type": `export function run(): T { throw new Error(); }`,
  "a JSDoc parameter": `/**\n * @param {T} x\n * @returns {void}\n */\nexport function run(x) {}`,
  "an event's detail": `import { createEventDispatcher } from "svelte";\n/** @event {T} save */\nconst dispatch = createEventDispatcher();`,
  "a typed dispatcher": `import { createEventDispatcher } from "svelte";\nconst dispatch = createEventDispatcher<{ save: T }>();`,
  "a dispatched variable": `import { createEventDispatcher } from "svelte";\nconst dispatch = createEventDispatcher();\nlet item: T;\ndispatch("save", item);`,
  "a dispatched cast": `import { createEventDispatcher } from "svelte";\nconst dispatch = createEventDispatcher();\ndispatch("save", {} as unknown as T);`,
  "a slot's props": `/** @slot {{ x: T }} row */`,
  "a context variable": `import { setContext } from "svelte";\nlet x: T;\nsetContext("k", { x });`,
  "a context member": `import { setContext } from "svelte";\nsetContext("k", { x: {} as unknown as T });`,
  "a context function": `import { setContext } from "svelte";\nconst run = (x: T): void => {};\nsetContext("k", { run });`,
  "a context getter": `import { setContext } from "svelte";\nsetContext("k", { get x(): T { throw new Error(); } });`,
  "a typedef's member": `/** @typedef {{ x: T }} Item */\n/** @type {Item} */\nexport let x;`,
  "a local type's member": `interface Item { x: T }\nexport let x: Item;`,
};

/** The same, in the module script. */
const MODULE_USES: Record<string, string> = {
  "a module constant": `export const x: T = undefined!;`,
  "a module function": `export function run(x: T): T { return x; }`,
  "a module arrow": `export const run = (x: T): T => x;`,
  "a module class": `export class Item { x: T = undefined!; run(x: T): T { return x; } }`,
};

/** Type parameters of a component, where the last one is `T`. */
const PARAMETERS: Record<string, string> = {
  bare: "T",
  constrained: "T extends { id: string }",
  "with a default": `T extends string = "a"`,
  "that depend on each other": "Row extends object, T extends keyof Row",
  "with a function constraint": "F extends (x: string) => void, T",
  "with a union constraint": "Row extends { a: 1 } | { b: 2 }, T extends Row = Row",
  "that use a local type": "T extends Local",
};

const PARAMETER_SEPARATOR_REGEX = /, (?=[A-Z])/;
const PARAMETER_REGEX = /^(\w+)(?: extends (.*?))?(?: = .*)?$/;
const NAMES_T_REGEX = /\bT\b/;
const TYPES = `export interface Base { id: string }\nexport interface T { id: string }\ndeclare class Own { id: string }\nexport default Own;\nexport declare const value: number;\n`;

const script = (code: string, attributes = "") => `<script lang="ts"${attributes}>\n${code}\n</script>\n`;
const moduleScript = (code: string) => `<script context="module" lang="ts">\n${code}\n</script>\n`;

const parser = new ComponentParser();

const cases = Object.entries(DECLARATIONS).flatMap(([declaration, declared]) => [
  ...Object.entries(USES).flatMap(([use, code]) => [
    { declaration, use, source: script(`${declared}\n${code}`) },
    { declaration, use: `${use}, declared in the module script`, source: moduleScript(declared) + script(code) },
  ]),
  ...Object.entries(MODULE_USES).map(([use, code]) => ({
    declaration,
    use,
    source: moduleScript(`${declared}\n${code}`),
  })),
]);
for (const [kind, parameters] of Object.entries(PARAMETERS)) {
  const names = parameters.split(PARAMETER_SEPARATOR_REGEX).map((parameter) => parameter.split(" ", 1)[0]);
  const tag = `/**\n${parameters
    .split(PARAMETER_SEPARATOR_REGEX)
    .map((parameter) => {
      const [, name, constraint] = parameter.match(PARAMETER_REGEX) ?? [];
      return ` * @template ${constraint ? `{${constraint}} ` : ""}${name}\n`;
    })
    .join("")} */`;
  for (const [use, code] of Object.entries(USES)) {
    // A typedef and a local type can't name the component's type parameters.
    if (use === "a typedef's member" || use === "a local type's member" || use === "a runes props interface") continue;
    const local = parameters.includes("Local") ? "interface Local { id: string }" : "const own = 1;";
    const declaration = `a type parameter ${kind}`;
    cases.push(
      { declaration, use, source: script(`${local}\n${code}`, ` generics='${parameters}'`) },
      {
        declaration: `${declaration}, in @generics`,
        use,
        source: script(`/** @generics {${parameters}} ${names.join(", ")} */\n\n${local}\n${code}`),
      },
      { declaration: `${declaration}, in JSDoc`, use, source: script(`${tag}\n\n${local}\n${code}`) },
    );
  }
}

describe("a type the component names is declared in its .d.ts", () => {
  let errors: string[][];

  beforeAll(() => {
    const sources = cases.map(({ source }) => source);
    errors = definitionErrors(sources, { "types.d.ts": TYPES });
  }, 60_000);

  test.each(cases.map((entry, i) => ({ ...entry, i })))("$declaration in $use", ({ source, i }) => {
    expect(errors[i]).toEqual([]);
    expect(writeTsDefinition({ ...parser.parseSvelteComponent(source, FILE), ...FILE })).toMatch(NAMES_T_REGEX);
  });
});
