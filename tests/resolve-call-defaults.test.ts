import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateBundle } from "../src/bundle";
import { writeTsDefinition } from "../src/writer/writer-ts-definitions";

const UNIQUE_ID_WITH_JSDOC = `/**
 * @param {string} [prefix]
 * @returns {string}
 */
export function uniqueId(prefix = "ccs") {
  return \`\${prefix}-\${Math.random().toString(36).slice(2)}\`;
}
`;

const UNIQUE_ID_NO_JSDOC = `export function uniqueId(prefix = "ccs") {
  return \`\${prefix}-\${Math.random().toString(36).slice(2)}\`;
}
`;

const UNIQUE_ID_DTS = `export function uniqueId(prefix?: string): string;
`;

const REEXPORT_BARREL = `export { uniqueId } from "./uniqueId.js";
`;

describe("cross-file CallExpression prop-default resolution", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sveld-call-defaults-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Writes `source` as the barrel's one component, with `files` beside it, and bundles them. */
  async function parseComponent(source: string, files: Record<string, string> = {}, cache?: string) {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    writeFileSync(path.join(dir, "Input.svelte"), source);
    writeFileSync(path.join(dir, "index.js"), `export { default as Input } from "./Input.svelte";\n`);
    const { allComponentsForTypes } = await generateBundle(path.join(dir, "index.js"), true, { cache });
    const [component] = allComponentsForTypes.values();
    return {
      component,
      prop: component.props.find((prop) => prop.name === "id"),
      diagnostic: component.diagnostics?.find((diagnostic) => diagnostic.name === "id"),
    };
  }

  test.each<[string, string, Record<string, string>]>([
    [
      "a local .js export's JSDoc @returns",
      `<script>
  import { uniqueId } from "./utils.js";
  export let id = uniqueId();
</script>
`,
      { "utils.js": UNIQUE_ID_WITH_JSDOC },
    ],
    [
      "a sibling .d.ts when the .js has no JSDoc",
      `<script>
  import { uniqueId } from "./utils.js";
  export let id = uniqueId();
</script>
`,
      { "utils.js": "export function uniqueId() {}\n", "utils.d.ts": UNIQUE_ID_DTS },
    ],
    [
      "a re-export barrel",
      `<script>
  import { uniqueId } from "./reexport.js";
  export let id = uniqueId();
</script>
`,
      { "uniqueId.js": UNIQUE_ID_WITH_JSDOC, "reexport.js": REEXPORT_BARREL },
    ],
    [
      "a primitive conversion in the imported function",
      `<script>
  import { uniqueId } from "./utils.js";
  export let id = uniqueId();
</script>
`,
      { "utils.js": "export const uniqueId = () => String(42);\n" },
    ],
    [
      "an import after the export let, as carbon-components-svelte writes it",
      `<script>
  export let id = uniqueId();
  import { uniqueId } from "./utils.js";
</script>
`,
      { "utils.js": UNIQUE_ID_WITH_JSDOC },
    ],
    [
      "an import in the module script",
      `<script context="module">
  import { uniqueId } from "./utils.js";
</script>
<script>
  export let id = uniqueId();
</script>
`,
      { "utils.js": UNIQUE_ID_WITH_JSDOC },
    ],
    [
      "a renamed import",
      `<script>
  import { uniqueId as makeId } from "./utils.js";
  export let id = makeId();
</script>
`,
      { "utils.js": UNIQUE_ID_WITH_JSDOC },
    ],
    [
      "a template literal the imported function returns",
      `<script>
  import { uniqueId } from "./utils.js";
  export let id = uniqueId();
</script>
`,
      { "utils.js": UNIQUE_ID_NO_JSDOC },
    ],
    [
      "the function's own return, not a nested callback's",
      `<script>
  import { uniqueId } from "./utils.js";
  export let id = uniqueId();
</script>
`,
      {
        "utils.js": `export function uniqueId(items = []) {
  const count = items.filter(function (item) {
    return 1;
  }).length;
  return \`\${count} items\`;
}
`,
      },
    ],
    [
      "an exported const's annotated type",
      `<script lang="ts">
  import { uniqueId } from "./utils";
  export let id = uniqueId();
</script>
`,
      { "utils.ts": `export const uniqueId: () => string = () => "x";\n` },
    ],
  ])("types an imported call from %s", async (_title, source, files) => {
    const { prop, diagnostic } = await parseComponent(source, files);

    expect(prop).toMatchObject({ type: "string", typeSource: "typescript" });
    expect(diagnostic).toBeUndefined();
  });

  test.each([
    ["function", `function uniqueId() {\n    return "x";\n  }`],
    ["const arrow", `const uniqueId = () => "x";`],
  ])("a same-file %s's literal return types the prop without any import", async (_kind, declaration) => {
    const { prop } = await parseComponent(`<script>
  ${declaration}
  export let id = uniqueId();
</script>
`);

    expect(prop?.type).toBe("string");
    expect(prop?.returnType).toBeUndefined();
  });

  test("an explicit JSDoc @type on the prop wins over cross-file resolution", async () => {
    const { prop } = await parseComponent(
      `<script>
  import { uniqueId } from "./utils.js";

  /** @type {"a" | "b"} */
  export let id = uniqueId();
</script>
`,
      { "utils.js": UNIQUE_ID_WITH_JSDOC },
    );

    expect(prop?.type).toBe('"a" | "b"');
    expect(prop?.typeSource).toBe("jsdoc");
  });

  test.each<[string, string, Record<string, string>]>([
    ["an unresolvable import", "could not be resolved", {}],
    ["an import that doesn't export the callee", "is not exported from", { "utils.js": "export const other = 1;\n" }],
    [
      "an export with no resolvable return type",
      "return type could not be resolved",
      { "utils.js": "export function uniqueId() {\n  return Math.random();\n}\n" },
    ],
    [
      "literal returns that disagree, one inside a try block",
      "return type could not be resolved",
      {
        "utils.js": `export function uniqueId(kind) {
  if (kind) return "a";
  try {
    return 1;
  } catch {
    return 2;
  }
}
`,
      },
    ],
  ])("%s falls back to any, never the literal string undefined", async (_title, message, files) => {
    const { component, prop, diagnostic } = await parseComponent(
      `<script>
  import { uniqueId } from "./utils.js";
  export let id = uniqueId();
</script>
`,
      files,
    );

    expect(prop?.type).toBeUndefined();
    expect(prop?.typeSource).toBe("unknown");
    expect(writeTsDefinition(component)).toContain("id?: any;");
    expect(diagnostic?.message).toContain(message);
  });

  test("fully cached second run still resolves import call defaults", async () => {
    const run = () =>
      parseComponent(
        `<script>
  import { uniqueId } from "./utils.js";
  export let id = uniqueId();
</script>
`,
        { "utils.js": UNIQUE_ID_WITH_JSDOC },
        path.join(dir, "parse-cache.json"),
      );
    expect((await run()).prop?.type).toBe("string");

    // Warm cache: still need the parser stack for the call-default pass.
    expect((await run()).prop?.type).toBe("string");
  });
});
