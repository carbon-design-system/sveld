import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createExports } from "../src/create-exports";
import { ModuleGraph } from "../src/module-graph";
import { parseExports } from "../src/parse-exports";

const UNRESOLVED_RELATIVE_PATH_REGEX = /cannot resolve "\.\/sveld-test-does-not-exist"/;
const UNRESOLVED_ALIAS_REGEX = /cannot resolve "\$components\/Button\.svelte"/;
/** The error names the entry file, not its directory. */
const UNRESOLVED_FROM_ENTRY_FILE_REGEX = /from src\/index\.js \(/;

describe("parseExports", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sveld-parse-exports-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("circular `export *` between two barrel files does not overflow the stack", () => {
    writeFileSync(path.join(dir, "A.js"), `export * from "./B.js";\nexport { helper } from "./helper.js";\n`);
    writeFileSync(path.join(dir, "B.js"), `export * from "./A.js";\nexport { other } from "./other.js";\n`);
    writeFileSync(path.join(dir, "helper.js"), "export const helper = 1;\n");
    writeFileSync(path.join(dir, "other.js"), "export const other = 2;\n");

    const source = `export * from "./B.js";\nexport { helper } from "./helper.js";\n`;

    const result = parseExports(source, dir);
    expect(Object.keys(result).sort()).toEqual(["helper", "other"]);
  });

  test("keeps an `export *` of a types-only module, a `.d.ts` beside an empty `.js`", () => {
    writeFileSync(path.join(dir, "types.js"), "export {};\n");
    writeFileSync(path.join(dir, "types.d.ts"), 'export type Theme = "light" | "dark";\n');
    mkdirSync(path.join(dir, "Button"));
    writeFileSync(path.join(dir, "Button", "index.js"), 'export { default as Button } from "./Button.svelte";\n');
    writeFileSync(path.join(dir, "Button", "Button.svelte"), "<button />\n");

    const source = 'export * from "./types.js";\nexport * from "./Button/index.js";\n';

    const result = parseExports(source, dir);
    expect<unknown>(result["*:./types.js"]).toEqual({ source: "./types.js", default: false, star: true });
    // A barrel that brings components is flattened, not kept as a star.
    expect(Object.keys(result).sort()).toEqual(["*:./types.js", "Button"]);
  });

  test("multiple named exports with a default export", () => {
    const source = `
    export { default as Component } from "./Component.svelte";
    export { default as Component2 } from "./Component2.svelte";
    export { default } from "./Component2.svelte";`;

    expect<unknown>(parseExports(source, "")).toEqual({
      Component: { source: "./Component.svelte", default: true },
      Component2: { source: "./Component2.svelte", default: true },
      default: { source: "./Component2.svelte", default: true },
    });
  });

  test("multiple named exports with a default export (declaration)", () => {
    const source = `
    export { default as Component } from "./Component.svelte";
    export { default as Component2 } from "./Component2.svelte";

    import Component3 from "./Component3.svelte";
    export default Component3;`;

    expect<unknown>(parseExports(source, "")).toEqual({
      Component: { source: "./Component.svelte", default: true },
      Component2: { source: "./Component2.svelte", default: true },
      Component3: { source: "./Component3.svelte", default: true },
    });
  });

  test("mixed exports", () => {
    const source = `
    import Component from "./Component.svelte";

    export { Component };
    export default Component;`;

    expect<unknown>(parseExports(source, "")).toEqual({
      Component: {
        source: "./Component.svelte",
        default: true,
        mixed: true,
      },
    });
  });

  test("multiple, non-default exports (target has no matching re-exports, falls back to literal source)", () => {
    writeFileSync(path.join(dir, "component.js"), "export const Component = 1;\nexport const Component2 = 2;\n");

    const source = `export { Component, Component2 } from "./component";`;

    expect<unknown>(parseExports(source, dir)).toEqual({
      Component: { source: "./component", default: false },
      Component2: { source: "./component", default: false },
    });
  });

  test("target that is not parseable as plain JS (e.g. TypeScript syntax) falls back to literal source", () => {
    writeFileSync(path.join(dir, "constants.ts"), "export const MAX_RETRIES: number = 5;\n");

    const source = `export { MAX_RETRIES } from "./constants";`;

    expect<unknown>(parseExports(source, dir)).toEqual({
      MAX_RETRIES: { source: "./constants", default: false },
    });
  });

  test.each([
    ["two-level named chain through a directory barrel", `export { A } from "./cat";`, "A"],
    ["rename through a named chain", `export { A as B } from "./cat";`, "B"],
    ["named chain by filename instead of directory", `export { A } from "./cat/index.js";`, "A"],
  ])("%s", (_title, source, name) => {
    mkdirSync(path.join(dir, "cat"));
    writeFileSync(path.join(dir, "cat", "index.js"), `export { default as A } from "./A.svelte";\n`);

    expect<unknown>(parseExports(source, dir)).toEqual({ [name]: { source: "./cat/A.svelte", default: true } });
  });

  test("`export *` by filename resolves sources against the file's directory", () => {
    const tipDir = path.join(dir, "tip");
    mkdirSync(tipDir);
    writeFileSync(path.join(tipDir, "index.js"), `export { default as Tip } from "./Tip.svelte";\n`);

    for (const specifier of ["./tip", "./tip/index", "./tip/index.js"]) {
      expect<unknown>(parseExports(`export * from "${specifier}";`, dir)).toEqual({
        Tip: { source: "./tip/Tip.svelte", default: true },
      });
    }
  });

  test("three-level named chain", () => {
    const catDir = path.join(dir, "cat");
    const dogDir = path.join(catDir, "dog");
    mkdirSync(catDir);
    mkdirSync(dogDir);
    writeFileSync(path.join(dogDir, "index.js"), `export { default as A } from "./A.svelte";\n`);
    writeFileSync(path.join(catDir, "index.js"), `export { A } from "./dog";\n`);

    const source = `export { A } from "./cat";`;

    expect<unknown>(parseExports(source, dir)).toEqual({
      A: { source: "./cat/dog/A.svelte", default: true },
    });
  });

  test("cycle between two named-chain barrels terminates", () => {
    const catDir = path.join(dir, "cat");
    const dogDir = path.join(dir, "dog");
    mkdirSync(catDir);
    mkdirSync(dogDir);
    writeFileSync(path.join(catDir, "index.js"), `export { A } from "../dog";\n`);
    writeFileSync(path.join(dogDir, "index.js"), `export { A } from "../cat";\n`);

    const source = `export { A } from "./cat";`;

    const graph = new ModuleGraph();
    const parse = jest.spyOn(graph, "parseJavaScript");

    expect<unknown>(parseExports(source, dir, graph)).toEqual({ A: { source: "./cat", default: false } });
    // The entry, then each barrel once.
    expect(parse).toHaveBeenCalledTimes(3);
  });

  test("unresolvable specifier warns and omits the entry", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const source = `export { A } from "./does-not-exist";`;

      expect<unknown>(parseExports(source, "")).toEqual({});
      expect(warn).toHaveBeenCalledWith(
        'sveld: could not resolve re-exported module "./does-not-exist" from barrel "."; skipping.',
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("mixed default and named export from same source", () => {
    const source = `export { default as Theme, themes } from "./Theme/Theme.svelte";`;

    expect<unknown>(parseExports(source, "")).toEqual({
      Theme: { source: "./Theme/Theme.svelte", default: true },
      themes: { source: "./Theme/Theme.svelte", default: false },
    });
  });

  test("an aliased re-export keeps the name it has in its source module", () => {
    writeFileSync(path.join(dir, "model.js"), "export function add() {}\n");

    const source = `export { add as addTab } from "./model.js";`;

    expect<unknown>(parseExports(source, dir)).toEqual({
      addTab: { source: "./model.js", default: false, imported: "add" },
    });
  });

  test("an aliased import that's re-exported keeps the name it has in its source module", () => {
    const source = `import { add as addTab } from "./model.js";\nexport { addTab };`;

    expect<unknown>(parseExports(source, "")).toEqual({
      addTab: { source: "./model.js", default: false, imported: "add" },
    });
  });

  test("an alias through a named chain resolves to the name in the final module", () => {
    const libDir = path.join(dir, "lib");
    mkdirSync(libDir);
    writeFileSync(path.join(dir, "model.js"), "export function add() {}\n");
    writeFileSync(path.join(libDir, "index.js"), `export { add as plus } from "../model.js";\n`);

    const source = `export { plus as sum, plus } from "./lib";`;

    expect<unknown>(parseExports(source, dir)).toEqual({
      sum: { source: "./model.js", default: false, imported: "add" },
      plus: { source: "./model.js", default: false, imported: "add" },
    });
  });

  test("`export *` to a missing relative path throws a structured error instead of crashing raw", () => {
    const source = `export * from "./sveld-test-does-not-exist";`;

    expect(() => parseExports(source, "")).toThrow(UNRESOLVED_RELATIVE_PATH_REGEX);
    expect(() => parseExports(source, "", undefined, undefined, "src/index.js")).toThrow(
      UNRESOLVED_FROM_ENTRY_FILE_REGEX,
    );
  });

  test("a side-effect import binds nothing and doesn't throw", () => {
    const source = `import "./styles.css";\nexport { default as Button } from "./Button.svelte";`;

    expect<unknown>(parseExports(source, "")).toEqual({
      Button: { source: "./Button.svelte", default: true },
    });
  });

  test("only exported imports count, each from its own specifier", () => {
    writeFileSync(path.join(dir, "lib.js"), 'export { default as A } from "./A.svelte";\nexport const b = 1;\n');

    const source = `
      export { A, b as c, ns, Card };
      import { A, b } from "./lib.js";
      import * as ns from "./utils.js";
      import Card, { tones } from "./Card.svelte";
      const local = 1;
      export { local };`;

    const result = parseExports(source, dir);
    expect<unknown>(result).toEqual({
      A: { source: "./A.svelte", default: true },
      c: { source: "./lib.js", default: false, imported: "b" },
      ns: { source: "./utils.js", default: false, imported: "*" },
      Card: { source: "./Card.svelte", default: true },
    });
    expect(createExports(result)).toBe(
      [
        'export { default as A } from "./A.svelte";',
        'export { b as c } from "./lib.js";',
        'export * as ns from "./utils.js";',
        'export { default as Card } from "./Card.svelte";',
      ].join("\n"),
    );
  });

  test("an export named like an Object.prototype member is an ordinary export", () => {
    writeFileSync(path.join(dir, "utils.js"), "export const hasOwnProperty = 1;\n");

    const source = 'export { toString, constructor as make } from "./utils.js";';

    expect<unknown>(parseExports(source, dir)).toEqual({
      toString: { source: "./utils.js", default: false },
      make: { source: "./utils.js", default: false, imported: "constructor" },
    });
  });

  test("`export *` passes on no default export, and gives way to an explicit one", () => {
    writeFileSync(
      path.join(dir, "lib.js"),
      `import Card from "./Card.svelte";
      export default Card;
      export { default as Tip } from "./Tip.svelte";
      export { default as Tab } from "./Tab.svelte";`,
    );
    writeFileSync(path.join(dir, "button.js"), 'export { default } from "./Button.svelte";\n');

    const source =
      'export { default as Tip } from "./NewTip.svelte"; export * from "./lib.js"; export * from "./button.js"';

    expect<unknown>(parseExports(source, dir)).toEqual({
      Tip: { source: "./NewTip.svelte", default: true },
      Tab: { source: "./Tab.svelte", default: true },
    });
  });

  test("an anonymous default export isn't recorded as a component", () => {
    const source = `export { default as Button } from "./Button.svelte";\nexport default { version: 1 };`;

    expect<unknown>(parseExports(source, "")).toEqual({
      Button: { source: "./Button.svelte", default: true },
    });
  });

  test("named re-export with an unresolved alias throws a structured error", () => {
    const source = `export { default as Button } from "$components/Button.svelte";`;

    expect(() => parseExports(source, "")).toThrow(UNRESOLVED_ALIAS_REGEX);
  });
});
