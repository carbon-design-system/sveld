import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateBundle } from "../src/bundle";
import { byModuleName } from "./test-brands";

describe("cross-file setContext key resolution", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sveld-context-keys-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Writes `script` as the barrel's one component, with `files` beside it, and bundles them. */
  async function bundle(script: string, files: Record<string, string> = {}) {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    writeFileSync(
      path.join(dir, "Modal.svelte"),
      `<script>\n  import { setContext } from "svelte";\n${script}</script>\n`,
    );
    writeFileSync(path.join(dir, "index.js"), `export { default as Modal } from "./Modal.svelte";\n`);
    const result = await generateBundle(path.join(dir, "index.js"), true);
    return { result, component: result.components.get("Modal") };
  }

  test("resolves a setContext key imported from a plain .js module", async () => {
    const { result, component } = await bundle(
      `  import { HIGHLIGHT_CURSOR_KEY } from "./highlightCursor.js";

  /** @type {number} */
  let highlightCursor = 0;

  setContext(HIGHLIGHT_CURSOR_KEY, { highlightCursor });
`,
      { "highlightCursor.js": `export const HIGHLIGHT_CURSOR_KEY = "carbon:ListBoxHighlight";\n` },
    );

    expect(component?.contexts).toHaveLength(1);
    expect(component?.contexts?.[0]).toMatchObject({
      key: "carbon:ListBoxHighlight",
      typeName: "CarbonListBoxHighlightContext",
    });
    expect(component?.contexts?.[0].properties).toMatchObject([
      { name: "highlightCursor", type: "number", optional: false },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  test("exported components carry the resolved context for JSON and Markdown", async () => {
    mkdirSync(path.join(dir, "constants"));
    mkdirSync(path.join(dir, "FluidForm"));
    writeFileSync(path.join(dir, "constants", "context-keys.ts"), `export const FORM_CONTEXT_KEY = "carbon:Form";\n`);
    writeFileSync(
      path.join(dir, "FluidForm", "FluidForm.svelte"),
      `<script>
  import { setContext } from "svelte";
  import { FORM_CONTEXT_KEY } from "../constants/context-keys";

  setContext(FORM_CONTEXT_KEY, { isFluid: true });
</script>
<form><slot /></form>
`,
    );
    writeFileSync(path.join(dir, "index.js"), `export { default as FluidForm } from "./FluidForm/FluidForm.svelte";\n`);

    const result = await generateBundle(path.join(dir, "index.js"), true);

    for (const components of [result.components, result.allComponentsForTypes]) {
      const component = byModuleName(components, "FluidForm");
      expect(component?.contexts).toMatchObject([
        { key: "carbon:Form", typeName: "CarbonFormContext", properties: [{ name: "isFluid", type: "boolean" }] },
      ]);
    }
  });

  test("an imported key keeps a variable value's whole type", async () => {
    const { component } = await bundle(
      `  import { MODAL_KEY } from "./keys.js";

  /**
   * Modal controls
   * @type {AbortController}
   */
  const controller = new AbortController();

  setContext(MODAL_KEY, controller);
`,
      { "keys.js": `export const MODAL_KEY = "carbon:Modal";\n` },
    );

    expect(component?.contexts).toMatchObject([
      {
        key: "carbon:Modal",
        typeName: "CarbonModalContext",
        type: "AbortController",
        description: "Modal controls",
        properties: [],
      },
    ]);
  });

  test("an imported key keeps an unresolved spread's widening and @internal", async () => {
    const { component } = await bundle(
      `  import { KEY, HIDDEN } from "./keys.js";
  import { extra } from "./extra.js";

  /**
   * @type {{ token: string }}
   * @internal
   */
  const secret = { token: "" };

  setContext(KEY, { ...extra, open: true });
  setContext(HIDDEN, secret);
`,
      {
        "keys.js": `export const KEY = "carbon:Menu";\nexport const HIDDEN = "carbon:Hidden";\n`,
        "extra.js": "export const extra = {};\n",
      },
    );

    expect(component?.contexts).toMatchObject([
      { key: "carbon:Menu", hasUnresolvedSpread: true },
      { key: "carbon:Hidden", internal: true },
    ]);
  });

  test("an imported key is hidden by @internal on its setContext call", async () => {
    const { component } = await bundle(
      `  import { MODAL_KEY } from "./keys.js";

  /** @internal */
  setContext(MODAL_KEY, { open: true });
`,
      { "keys.js": `export const MODAL_KEY = "carbon:Modal";\n` },
    );

    expect(component?.contexts).toMatchObject([{ key: "carbon:Modal", internal: true }]);
  });

  test("keeps an imported key in source order among same-file keys", async () => {
    const { component } = await bundle(
      `  import { MODAL_KEY } from "./keys.js";

  setContext(MODAL_KEY, {});
  setContext("carbon:ComposedModal", { open: true });
`,
      { "keys.js": `export const MODAL_KEY = "carbon:Modal";\n` },
    );

    expect(component?.contexts?.map((context) => context.key)).toEqual(["carbon:Modal", "carbon:ComposedModal"]);
  });

  test.each([
    ["K", '"tabs"'],
    ["K, K2", "K2"],
  ])("a later key equal to an imported one keeps the first call's shape and is flagged", async (imports, later) => {
    const { component } = await bundle(
      `  import { ${imports} } from "./keys.js";

  /** @type {number} */
  let a = 0;
  /** @type {string} */
  let b = "";

  setContext(K, { a });
  setContext(${later}, { b });
`,
      { "keys.js": `export const K = "tabs";\nexport const K2 = "tabs";\n` },
    );

    expect(component?.contexts?.map((context) => context.properties.map((property) => property.name))).toEqual([["a"]]);
    const duplicates = component?.diagnostics?.filter((diagnostic) => diagnostic.kind === "context-duplicate-key");
    expect(duplicates?.map((diagnostic) => [diagnostic.name, diagnostic.source?.start.line])).toEqual([["tabs", 11]]);
  });

  test("resolves through a re-export barrel", async () => {
    const { component } = await bundle(
      `  import { MODAL_KEY } from "./reexport.js";

  const close = () => {};

  setContext(MODAL_KEY, { close });
`,
      {
        "key.js": `export const MODAL_KEY = "simple-modal";\n`,
        "reexport.js": `export { MODAL_KEY } from "./key.js";\n`,
      },
    );

    expect(component?.contexts).toHaveLength(1);
    expect(component?.contexts?.[0].key).toBe("simple-modal");
  });

  test("export let stays unresolved and records a diagnostic", async () => {
    const { result, component } = await bundle(
      `  import { MODAL_KEY } from "./key.js";

  const close = makeClose();

  setContext(MODAL_KEY, { close });
`,
      { "key.js": `export let MODAL_KEY = "simple-modal";\n` },
    );

    expect(component?.contexts ?? []).toHaveLength(0);
    expect(result.diagnostics.filter((d) => d.kind === "context-key-unresolved")).toMatchObject([
      { code: "sveld/context-key-unresolved", name: "MODAL_KEY", source: { start: { line: 7 } } },
    ]);
    expect(result.diagnostics.find((d) => d.kind === "context-any-type")?.message).toBe(
      'Context "MODAL_KEY" property "close" has no type annotation; defaulted to "any".',
    );
  });

  test.each(["./key.js", "./does-not-exist.js"])(
    "a key %s doesn't export records a diagnostic and skips the context",
    async (source) => {
      const { result, component } = await bundle(
        `  import { MODAL_KEY } from "${source}";

  setContext(MODAL_KEY, { open: true });
`,
        { "key.js": `export const OTHER_KEY = "other";\n` },
      );

      expect(component?.contexts ?? []).toHaveLength(0);
      expect(result.diagnostics).toMatchObject([{ kind: "context-key-unresolved", name: "MODAL_KEY" }]);
    },
  );

  test("renamed import uses importedName", async () => {
    const { component } = await bundle(
      `  import { MODAL_KEY as KEY } from "./key.js";

  const close = () => {};

  setContext(KEY, { close });
`,
      { "key.js": `export const MODAL_KEY = "simple-modal";\n` },
    );

    expect(component?.contexts?.[0]?.key).toBe("simple-modal");
  });

  test("resolves imported Symbol(), `as const`, and `satisfies` keys like local ones", async () => {
    const { component } = await bundle(
      `  import { THEME, REGISTRY, UNNAMED, NUMBERED, TABS, FORM } from "./keys";

  setContext(THEME, { a: 1 });
  setContext(REGISTRY, { a: 1 });
  setContext(UNNAMED, { a: 1 });
  setContext(NUMBERED, { a: 1 });
  setContext(TABS, { a: 1 });
  setContext(FORM, { a: 1 });
`,
      {
        "keys.ts": [
          'export const THEME = Symbol("theme");',
          'export const REGISTRY = Symbol.for("registry");',
          "export const UNNAMED = Symbol();",
          "export const NUMBERED = Symbol(1);",
          'export const TABS = "tabs" as const;',
          'export const FORM = "form" satisfies string;',
          "",
        ].join("\n"),
      },
    );

    expect(component?.contexts?.map((context) => context.key)).toEqual([
      "theme",
      "registry",
      "UNNAMED",
      "NUMBERED",
      "tabs",
      "form",
    ]);
    expect(component?.diagnostics ?? []).toEqual([]);
  });

  test("a parameter that shadows an imported key isn't read as the import", async () => {
    const { result, component } = await bundle(
      `  import { KEY } from "./keys.js";

  function register(KEY) {
    setContext(KEY, { a: 1 });
  }
  register("runtime");
  setContext(KEY, { b: 1 });
`,
      { "keys.js": `export const KEY = "imported-key";\n` },
    );

    expect(component?.contexts).toMatchObject([{ key: "imported-key", properties: [{ name: "b" }] }]);
    expect(result.diagnostics).toMatchObject([{ kind: "context-key-unresolved", name: "KEY" }]);
  });

  test("resolves a key read off a namespace import, through `export * as` chains", async () => {
    const { result, component } = await bundle(
      `  import * as keys from "./keys.js";
  import * as barrel from "./barrel.js";
  import { inner } from "./outer.js";

  setContext(keys.THEME, { a: 1 });
  setContext(barrel.keys.TABS, { b: 1 });
  setContext(inner.keys.MISSING, { c: 1 });

  function register(keys) {
    setContext(keys.THEME, { d: 1 });
  }
  register({ THEME: "runtime" });
`,
      {
        "keys.js": 'export const THEME = "theme";\nexport const TABS = Symbol("tabs");\n',
        "barrel.js": 'export * as keys from "./keys.js";\n',
        "outer.js": 'import * as inner from "./barrel.js";\nexport { inner };\n',
      },
    );

    expect(component?.contexts).toMatchObject([
      { key: "theme", properties: [{ name: "a" }] },
      { key: "tabs", properties: [{ name: "b" }] },
    ]);
    const diagnostics = result.diagnostics.toSorted(
      (a, b) => (a.source?.start.line ?? 0) - (b.source?.start.line ?? 0),
    );
    expect(diagnostics.map((d) => [d.kind, d.name, d.source?.start.line])).toEqual([
      ["context-key-unresolved", "inner.keys.MISSING", 9],
      ["context-key-unresolved", "keys.THEME", 12],
    ]);
    expect(diagnostics[0].message).toBe(
      'setContext key `inner.keys.MISSING` from "./outer.js" isn\'t an `export const` string or Symbol() sveld can read; the context is skipped.',
    );
  });
});
