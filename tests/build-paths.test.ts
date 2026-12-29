import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type GenerateBundleResult, generateBundle } from "../src/bundle";
import { diffApiDocuments } from "../src/check";
import { setQuiet } from "../src/logger";
import { writeOutput } from "../src/plugin";
import { createSveldBundle } from "../src/watch";
import { buildComponentApiDocument, type ComponentApiDocument } from "../src/writer/document-model";

/** A library where every kind of cross-file read happens at least once. */
const PROJECT: Record<string, string> = {
  "index.js": `export { default as Button } from "./Button.svelte";
export * from "./forms";
export { SIZE } from "./constants.js";
export { default as Panel } from "./Panel.svelte";
export { default as Plain } from "./Plain.svelte";
`,
  "constants.js": `export const SIZE = "md";
export const KEY = "theme";
export const SYMBOL = Symbol("panel");
export const LIMITS = { min: 1 };
`,
  "ids.js": `export function uniqueId() { return "id"; }\n`,
  "helpers.js": `export function emit(dispatch, value) { dispatch("pick", { value: 1 }); }\n`,
  "types.ts": "export interface Base { base: string }\n",
  "forms/index.js": `export { default as Field } from "./Field.svelte";
export { SIZE as FIELD_SIZE } from "../constants.js";
`,
  "forms/Field.svelte": `<script>
  /** @extendProps {"../Button.svelte"} ButtonProps */
  import { setContext } from "svelte";
  import Button from "../Button.svelte";
  import { KEY, LIMITS, SIZE } from "../constants.js";
  import { uniqueId } from "../ids.js";
  export let size = SIZE;
  export let limits = LIMITS;
  export let id = uniqueId();
  setContext(KEY, { size, id });
  setContext("local", { id });
</script>
<Button {...$$restProps} on:click><slot {size} /></Button>
`,
  "Button.svelte": `<script>
  /** @event pick */
  import { createEventDispatcher } from "svelte";
  import { emit } from "./helpers.js";
  const dispatch = createEventDispatcher();
  /** The label. */
  export let label = "";
</script>
<button on:click on:pick={() => emit(dispatch, label)} {...$$restProps}>{label}</button>
`,
  "Panel.svelte": `<script lang="ts">
  import { setContext } from "svelte";
  import { SYMBOL } from "./constants.js";
  import type { Base } from "./types";
  let { base, open = false }: { base: Base; open?: boolean } = $props();
  setContext(SYMBOL, { open });
</script>
`,
  "Plain.svelte": "<script>export let plain = 1;</script>\n",
  "Unlisted.svelte": "<script>export let unlisted = 1;</script>\n",
};

/** Edits that change what other files read from this one. */
const EDITS: Record<string, (text: string) => string | undefined> = {
  deleted: () => undefined,
  "left with a syntax error": (text) => `${text}<script>export const = ;`,
  "given other names": (text) =>
    text
      .replaceAll("SIZE", "SCALE")
      .replaceAll("label", "caption")
      .replaceAll("pick", "choose")
      .replaceAll("KEY", "NAME"),
  "given other values": (text) => text.replace(`"md"`, "12").replace(`"id"`, "7").replace(`"theme"`, `"skin"`),
  "exported under other names": (text) =>
    text.replace(/default as (\w+)/g, "default as New$1").replace("as FIELD", "as NEW"),
  "with its exports in another order": (text) =>
    text.includes("export {") ? `${text.trim().split("\n").reverse().join("\n")}\n` : text,
  emptied: () => "",
};

const POSITION_KEY_REGEX = /source/i;
const OUTPUT = { types: true, json: true, markdown: true, quiet: true } as const;

let root: string;
let count = 0;

const write = (dir: string, file: string, text: string | undefined) => {
  const target = path.join(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  if (text === undefined) rmSync(target, { force: true });
  else writeFileSync(target, text);
};

function createProject(edited?: string, text?: string) {
  const dir = path.join(root, `project-${count++}`);
  for (const [file, original] of Object.entries(PROJECT)) write(dir, file, file === edited ? text : original);
  return dir;
}

/** Everything a build writes and reports, with its own paths left out. */
async function outputs(dir: string, result: GenerateBundleResult) {
  const outDir = path.join(root, `out-${count++}`);
  await writeOutput(
    result,
    {
      ...OUTPUT,
      typesOptions: { outDir },
      jsonOptions: { outFile: path.join(outDir, "api.json") },
      markdownOptions: { outFile: path.join(outDir, "index.md") },
    },
    path.join(dir, "index.js"),
  );
  const files = Object.fromEntries(
    readdirSync(outDir, { recursive: true, encoding: "utf8" })
      .filter((file) => path.extname(file) !== "" && !file.endsWith(".svelte"))
      .sort()
      .map((file) => [file, readFileSync(path.join(outDir, file), "utf8")]),
  );
  const report = JSON.stringify({
    diagnostics: result.diagnostics,
    errors: result.errors.map((error) => error.filePath),
  });
  return { files, report: report.replaceAll(path.basename(dir), "project") };
}

/** What `run` produces, or the error it fails with. */
async function attempt<T>(run: () => Promise<T>): Promise<T | { failed: true }> {
  try {
    return await run();
  } catch {
    return { failed: true };
  }
}

const freshBuild = (dir: string, cache: boolean | string = false) =>
  attempt(async () =>
    outputs(dir, await generateBundle(path.join(dir, "index.js"), true, { cache, documentExports: true })),
  );

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "sveld-build-paths-")));
  setQuiet(true);
});

afterAll(() => {
  setQuiet(false);
  rmSync(root, { recursive: true, force: true });
});

const cases = Object.keys(PROJECT).flatMap((file) =>
  Object.keys(EDITS)
    .filter((edit) => EDITS[edit](PROJECT[file]) !== PROJECT[file])
    .map((edit) => [file, edit] as const),
);

describe.each(cases)("%s %s", (file, edit) => {
  const edited = EDITS[edit](PROJECT[file]);

  test.each([
    ["editing", PROJECT[file], edited],
    ["undoing the edit", edited, PROJECT[file]],
  ])("%s it in watch mode writes what a fresh build writes", async (_name, before, after) => {
    const dir = createProject(file, before);
    const bundle = await attempt(() =>
      createSveldBundle(path.join(dir, "index.js"), true, { cache: false, documentExports: true }),
    );
    // Writing reads whatever the bundle caches for its first output.
    if (!("failed" in bundle)) await attempt(() => outputs(dir, bundle.result));
    write(dir, file, after);
    if ("failed" in bundle) return;

    const updated = await attempt(async () => outputs(dir, (await bundle.update([path.join(dir, file)])).result));
    expect(updated).toEqual(await freshBuild(dir));
  });

  test("--check reports it when it changes the docs", async () => {
    const read = async (dir: string) => {
      const { components, entryExports } = await generateBundle(path.join(dir, "index.js"), true, {
        cache: false,
        documentExports: true,
      });
      return buildComponentApiDocument(components, { entryExports });
    };
    const before = await read(createProject());
    const after = await attempt(() => read(createProject(file, edited)));
    if ("failed" in after) return;
    const published = (api: ComponentApiDocument) =>
      JSON.stringify(api, (key, value) => (POSITION_KEY_REGEX.test(key) || key === "diagnostics" ? undefined : value));
    expect(diffApiDocuments(before, after).length > 0).toBe(published(before) !== published(after));
  });

  test("a cached build writes what a fresh build writes", async () => {
    const dir = createProject();
    const cache = path.join(root, `cache-${count++}.json`);
    await freshBuild(dir, cache);
    expect(await freshBuild(dir, cache)).toEqual(await freshBuild(dir));
    write(dir, file, edited);
    expect(await freshBuild(dir, cache)).toEqual(await freshBuild(dir));
  });
});

test("the JSON and the `.d.ts` read the same components", async () => {
  const { components, allComponentsForTypes } = await generateBundle(path.join(createProject(), "index.js"), true, {
    cache: false,
  });
  for (const component of components.values()) {
    const { moduleName: _name, ...forTypes } = allComponentsForTypes.get(component.filePath) ?? {};
    const { moduleName: _exported, ...forJson } = component;
    expect(forTypes).toEqual(forJson);
  }
});
