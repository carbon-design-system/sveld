import type { ComponentDocApi } from "../src/bundle";
import { diffApiDocuments } from "../src/check";
import type { ComponentApiDocument } from "../src/writer/document-model";
import { makeProp, mockComponentDocApi } from "./test-brands";
import { typeErrors } from "./typescript";

const TYPES = [
  "string",
  "number",
  "null",
  "string | null",
  "string | number",
  "number | string",
  `"a"`,
  `"a" | "b"`,
  `("a" | "b")`,
  "string[]",
  "Array<string>",
  "readonly string[]",
  "(string | number)[]",
  "[string, number]",
  "{ a: string }",
  "{ a: string; }",
  "{\n  a: string;\n}",
  "{ a: string; b: number }",
  "{ a: string; b?: number }",
  "{ a?: string }",
  `{ a: "x" }`,
  "{ a: { b: string } }",
  "{ a: { b: string; c: number } }",
  "() => void",
  "() => string",
  "() => string | number",
  "(a: string) => void",
  "(value: string) => void",
  "(a: string | number) => void",
  "(a: string, b: number) => void",
  "(a: string, b?: number) => void",
  "Element",
  "HTMLElement",
  "HTMLDivElement",
  "HTMLElement | null",
  "HTMLDivElement | null",
  "SVGElement",
];

type Overrides = Partial<ComponentDocApi>;

/** Whether the library's user writes the type or reads it. */
const POSITIONS: Record<string, { reads: boolean; api: (type: string) => Overrides }> = {
  prop: { reads: false, api: (type) => ({ props: [makeProp("x", { type })] }) },
  "event detail": { reads: true, api: (detail) => ({ events: [{ type: "dispatched", name: "x", detail }] }) },
  "slot prop": {
    reads: true,
    api: (type) => ({ slots: [{ name: "x", default: false, slot_props: `{ x: ${type} }` }] }) as Overrides,
  },
};

const document = (overrides: Overrides): ComponentApiDocument => ({
  schemaVersion: 1,
  generator: { name: "sveld", version: "0", svelteVersion: "5" },
  total: 1,
  components: [mockComponentDocApi("Button", "Button.svelte", overrides)],
});

const pairs = TYPES.flatMap((before) => TYPES.filter((after) => after !== before).map((after) => [before, after]));
const flat = (type: string) => type.replaceAll("\n", " ");
// `errors` has line `n` when `pairs[n - 1]`'s first type can't be used as its second.
const errors = typeErrors({
  "pairs.ts": pairs.map(([from, to]) => `{ const value: ${flat(to)} = null! as ${flat(from)}; }`).join("\n"),
});
const isAssignable = (from: string, to: string) =>
  !errors.has(`pairs.ts:${pairs.findIndex((pair) => pair[0] === from && pair[1] === to) + 1}`);

const MEMBER_REGEX = /\w+(?=\??:)/g;
/** Dropping a member or a parameter counts as breaking, though assignability allows it; so does leaving a tuple. */
const dropsMember = (before: string, after: string) =>
  before.startsWith("[") ||
  after.startsWith("[") ||
  (before.match(MEMBER_REGEX) ?? []).some((name) => !after.match(MEMBER_REGEX)?.includes(name));
const LAYOUT_REGEX = /[\s;()]/g;
const layoutFree = (type: string) => type.replace(LAYOUT_REGEX, "").split("|").sort().join("|");

describe.each(Object.keys(POSITIONS))("--check on a changed %s", (position) => {
  const { reads, api } = POSITIONS[position];
  test.each(pairs)("%j to %j", (before, after) => {
    const bumps = diffApiDocuments(document(api(before)), document(api(after))).map(({ bump }) => bump);
    const accepted = reads ? isAssignable(after, before) : isAssignable(before, after);
    if (layoutFree(before) === layoutFree(after)) expect(bumps).toEqual([]);
    else if (!accepted) expect(bumps).toContain("major");
    else if (!dropsMember(before, after)) expect(bumps).not.toContain("major");
  });
});
