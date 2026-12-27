import { formatGeneratedTypeScript } from "../src/writer/format-generated-ts";

/**
 * The formatter has no unit coverage of its own otherwise: every fixture
 * `output*.d.ts` goes through it, but those exercise the generator's usual
 * shapes. These pin the scanner rules a rewrite can silently break: string
 * and comment skipping, empty blocks, the collapse budget, interface bodies,
 * blank-line normalization, and bracket-depth indentation.
 */
describe("formatGeneratedTypeScript", () => {
  test("never treats `;`, `{`, or `}` inside string or template literals as structure", () => {
    const raw = "type A = { a: \"x;y{z}\"; b: ';{'; c: `t;{` };";
    expect(formatGeneratedTypeScript(raw)).toBe("type A = {\n  a: \"x;y{z}\";\n  b: ';{';\n  c: `t;{`\n};\n");
  });

  test("ignores braces and semicolons inside block comments", () => {
    const raw = "/** {@link Foo} ; see */\ntype A = { a: string; b: number };";
    expect(formatGeneratedTypeScript(raw)).toBe(
      "/** {@link Foo} ; see */\ntype A = {\n  a: string;\n  b: number\n};\n",
    );
  });

  test("keeps a `//` comment whole, whatever it holds", () => {
    const raw =
      "interface Item {\n  id: string; // the key; must be unique\n  n: { c: number }; // don't {\n  m: 1;\n}\ntype U = 1 // one\n;\ntype B = { x: 1; y: 2 };";
    expect(formatGeneratedTypeScript(raw)).toBe(
      "interface Item {\n  id: string; // the key; must be unique\n  n: { c: number }; // don't {\n  m: 1;\n}\ntype U = 1 // one\n;\ntype B = {\n  x: 1;\n  y: 2\n};\n",
    );
  });

  test("never collapses a block onto the line of its `//` comment", () => {
    expect(formatGeneratedTypeScript("type A = { a: string, // closes } here\n};")).toBe(
      "type A = {\n  a: string, // closes } here\n};\n",
    );
    expect(formatGeneratedTypeScript('type B = { href: "https://x" };')).toBe('type B = { href: "https://x" };\n');
  });

  test("copies an unterminated string literal through untouched", () => {
    const raw = 'type A = { a: "oops; b: string };';
    expect(formatGeneratedTypeScript(raw)).toBe(`${raw}\n`);
  });

  test("trims the same characters as String#trim, including non-breaking spaces", () => {
    const raw = "  type A = string;\n export type B = number; ";
    expect(formatGeneratedTypeScript(raw)).toBe("type A = string;\nexport type B = number;\n");
  });

  test("keeps the braces of an empty block together", () => {
    expect(formatGeneratedTypeScript("interface Empty {   }\ntype T = {\n};")).toBe(
      "interface Empty {}\ntype T = {};\n",
    );
  });

  test("always expands an interface body, even a one-member one", () => {
    expect(formatGeneratedTypeScript("interface Props { a: string }")).toBe("interface Props {\n  a: string\n}\n");
  });

  test("keeps a single-member type literal that already spans lines expanded", () => {
    expect(formatGeneratedTypeScript("type P = {\n  a: string\n};")).toBe("type P = {\n  a: string\n};\n");
  });

  test("collapses short nested single-member blocks while expanding the multi-member outer block", () => {
    const raw = "type P = { a: { b: string }; c: Array<{ id: string }> };";
    expect(formatGeneratedTypeScript(raw)).toBe("type P = {\n  a: { b: string };\n  c: Array<{ id: string }>\n};\n");
  });

  test("expands a single-member block whose collapsed form exceeds the width budget", () => {
    const name = "a".repeat(130);
    expect(formatGeneratedTypeScript(`type L = { ${name}: string };`)).toBe(`type L = {\n  ${name}: string\n};\n`);
  });

  test("collapses blank-line runs, drops blanks after an opener, and trims trailing blanks", () => {
    const raw = "type A = string;\n\n\n\ntype B = {\n\n  a: string;\n\n\n  b: number;\n\n};\n\n\n";
    expect(formatGeneratedTypeScript(raw)).toBe("type A = string;\n\ntype B = {\n  a: string;\n\n  b: number;\n};\n");
  });

  test("indents by bracket depth, counting `<`/`>` but not the `>` of `=>`, and outdents closer lines", () => {
    const raw =
      "export default class C<T extends {\n  id: string;\n}> extends Base<\n  Props\n> {}\ntype F = (a: string) => {\nb: number;\n};";
    expect(formatGeneratedTypeScript(raw)).toBe(
      "export default class C<T extends {\n    id: string;\n  }> extends Base<\n  Props\n> {}\ntype F = (a: string) => {\n  b: number;\n};\n",
    );
  });

  test("closes a string literal that ends in an escaped backslash", () => {
    const raw = 'type A = {\n  a: "\\\\" | {\n  b: string\n}\n};';
    expect(formatGeneratedTypeScript(raw)).toBe('type A = {\n  a: "\\\\" | {\n    b: string\n  }\n};\n');
  });

  test("reads the strings after one that ends in an escaped backslash", () => {
    const raw = String.raw`type Sep = "/" | "\\";
type Item = { a: "x;y"; b: "{" };
type Pad = { a: "\\"; b: "x  y" };
`;
    expect(formatGeneratedTypeScript(raw)).toBe(
      String.raw`type Sep = "/" | "\\";
type Item = {
  a: "x;y";
  b: "{"
};
type Pad = {
  a: "\\";
  b: "x  y"
};
`,
    );
  });

  test("indents a wrapped union member or member access one level past the line it continues", () => {
    const raw =
      'type Size = "sm"\n| "lg";\ntype A = import("svelte/elements")\n.SvelteHTMLElements["a"];\ntype P = {\ndir?: "ascending"\n| "none";\n};\ntype F = (\n...args: any[]\n) => void;';
    expect(formatGeneratedTypeScript(raw)).toBe(
      'type Size = "sm"\n  | "lg";\ntype A = import("svelte/elements")\n  .SvelteHTMLElements["a"];\ntype P = {\n  dir?: "ascending"\n    | "none";\n};\ntype F = (\n  ...args: any[]\n) => void;\n',
    );
  });

  test("is stable: formatting its own output again changes nothing", () => {
    const raw =
      // eslint-disable-next-line no-template-curly-in-string -- a template-literal index signature is exactly what generated .d.ts contains
      'import { SvelteComponentTyped } from "svelte";\n\n    type $Props = {\n      \n      /**\n* Doc {@link X}\n* @default false\n*/\n      checked?: boolean;\n\n      items?: Array<{ id: string; value: number | string; meta?: Record<string, unknown> }>;\n\n      [key: `data-${string}`]: unknown;\n    };\n\nexport default class Checkbox extends SvelteComponentTyped<\n      $Props,\n      { change: CustomEvent<{ checked: boolean }> },\n      {}\n    > {}\n';
    const once = formatGeneratedTypeScript(raw);
    expect(formatGeneratedTypeScript(once)).toBe(once);
  });
});
