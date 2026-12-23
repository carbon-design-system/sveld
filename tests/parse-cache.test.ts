import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { ComponentDocApi, ComponentDocs } from "../src/bundle";
import { generateBundle } from "../src/bundle";
import ComponentParser from "../src/ComponentParser";
import { DEFAULT_CACHE_FILE, ParseCache } from "../src/parse-cache";
import writeTsDefinitions, { generatedTextCacheKey } from "../src/writer/writer-ts-definitions";
import { writeTsDefinition } from "../src/writer/writer-ts-definitions-core";

/** Look up `allComponentsForTypes` by filePath; moduleName is not unique. */
function byModuleName(components: ComponentDocs, moduleName: string): ComponentDocApi | undefined {
  return Array.from(components.values()).find((component) => component.moduleName === moduleName);
}

const BUTTON = `<script>
  /** @restProps {button} */
  export let primary = false;
</script>

<button {...$$restProps}><slot /></button>`;

const SECONDARY_BUTTON = `<script>
  /** @extendProps {"./Button.svelte"} ButtonProps */
  export let secondary = true;

  import Button from "./Button.svelte";
</script>

<Button {...$$restProps}><slot /></Button>`;

const STANDALONE = `<script>
  export let label = "standalone";
</script>

<span>{label}</span>`;

describe("parse cache", () => {
  let dir: string;
  let cacheFile: string;
  let parseSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sveld-parse-cache-"));
    cacheFile = join(dir, ".cache", "parse-cache.json");
    writeFileSync(join(dir, "Button.svelte"), BUTTON);
    writeFileSync(join(dir, "SecondaryButton.svelte"), SECONDARY_BUTTON);
    writeFileSync(join(dir, "Standalone.svelte"), STANDALONE);
    parseSpy = jest.spyOn(ComponentParser.prototype, "parse");
  });

  afterEach(() => {
    parseSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  test("persists a cache file to disk after a run", async () => {
    await generateBundle(dir, true, { cache: cacheFile });

    const cache = JSON.parse(readFileSync(cacheFile, "utf-8"));
    expect(Object.keys(cache.entries).sort()).toEqual(
      [resolve(dir, "Button.svelte"), resolve(dir, "SecondaryButton.svelte"), resolve(dir, "Standalone.svelte")].sort(),
    );
  });

  test("a second run with unchanged sources re-parses nothing", async () => {
    const first = await generateBundle(dir, true, { cache: cacheFile });
    parseSpy.mockClear();

    const second = await generateBundle(dir, true, { cache: cacheFile });

    expect(parseSpy).not.toHaveBeenCalled();
    expect(Array.from(second.allComponentsForTypes.keys()).sort()).toEqual(
      Array.from(first.allComponentsForTypes.keys()).sort(),
    );
    expect(byModuleName(second.allComponentsForTypes, "Button")?.props.map((p) => p.name)).toEqual(
      byModuleName(first.allComponentsForTypes, "Button")?.props.map((p) => p.name),
    );
  });

  test("a barrel's cached statements are used until its source changes", async () => {
    const entry = join(dir, "index.js");
    writeFileSync(entry, 'export { default as Button } from "./Button.svelte";\n');
    await generateBundle(entry, false, { cache: cacheFile });

    // Renamed only in the cache, so a run that reads the cache shows it.
    writeFileSync(cacheFile, readFileSync(cacheFile, "utf-8").replace('"exported":"Button"', '"exported":"Cached"'));
    const warm = await generateBundle(entry, false, { cache: cacheFile });
    expect(Object.keys(warm.exports)).toEqual(["Cached"]);

    writeFileSync(entry, 'export { default as Edited } from "./Button.svelte";\n');
    const edited = await generateBundle(entry, false, { cache: cacheFile });
    expect(Object.keys(edited.exports)).toEqual(["Edited"]);
  });

  test("editing one component only re-parses that component on the next run", async () => {
    await generateBundle(dir, true, { cache: cacheFile });
    parseSpy.mockClear();

    writeFileSync(join(dir, "Standalone.svelte"), STANDALONE.replace('"standalone"', '"changed"'));
    const result = await generateBundle(dir, true, { cache: cacheFile });

    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(byModuleName(result.allComponentsForTypes, "Standalone")?.props.find((p) => p.name === "label")?.value).toBe(
      '"changed"',
    );
  });

  test("editing an @extendProps target re-parses only the target, not its dependent", async () => {
    await generateBundle(dir, true, { cache: cacheFile });
    parseSpy.mockClear();

    writeFileSync(join(dir, "Button.svelte"), BUTTON.replace("primary = false", "primary = true"));
    await generateBundle(dir, true, { cache: cacheFile });

    const calls = parseSpy.mock.calls as unknown as Array<[string, { filePath: string }]>;
    expect(calls.map(([, diagnostics]) => diagnostics.filePath)).toEqual(["./Button.svelte"]);
  });

  test("editing an @extendProps target keeps the cached parse of a dependent that's both exported and globbed", async () => {
    const entry = join(dir, "entry.js");
    writeFileSync(entry, 'export { default as SecondaryButton } from "./SecondaryButton.svelte";\n');

    // SecondaryButton is now both exported (via the barrel) and glob-discovered,
    // so it lands in both the exported and all-components passes.
    await generateBundle(entry, true, { cache: cacheFile });
    parseSpy.mockClear();

    writeFileSync(join(dir, "Button.svelte"), BUTTON.replace("primary = false", "primary = true"));
    const result = await generateBundle(entry, true, { cache: cacheFile });

    const calls = parseSpy.mock.calls as unknown as Array<[string, { filePath: string }]>;
    expect(calls.map(([, diagnostics]) => diagnostics.filePath)).toEqual(["./Button.svelte"]);
    expect(result.components.has("SecondaryButton")).toBe(true);
    expect(byModuleName(result.allComponentsForTypes, "SecondaryButton")).toBeDefined();
  });

  test("a warm run after an @extendProps target changes matches a cold run", async () => {
    // A parse reads only its own file, so a dependent's cached parse stays
    // valid when its target changes; only the `@extends` checks, which run on
    // every build, look at the target.
    const variantButton = (type: string) =>
      BUTTON.replace(
        "export let primary = false;",
        `export let primary = false;\n  /** @type {${type}} */\n  export let variant;`,
      );
    writeFileSync(join(dir, "Button.svelte"), variantButton("string"));
    writeFileSync(
      join(dir, "SecondaryButton.svelte"),
      SECONDARY_BUTTON.replace(
        "export let secondary = true;",
        "export let secondary = true;\n  /** @type {string} */\n  export let variant;",
      ),
    );
    const outputOf = (result: Awaited<ReturnType<typeof generateBundle>>) =>
      JSON.stringify({
        components: Array.from(result.allComponentsForTypes, ([key, component]) => [
          key,
          component,
          writeTsDefinition(component),
        ]),
        diagnostics: result.diagnostics,
      });

    await generateBundle(dir, true, { cache: cacheFile });
    writeFileSync(join(dir, "Button.svelte"), variantButton("number"));
    const warm = await generateBundle(dir, true, { cache: cacheFile });
    const cold = await generateBundle(dir, true, { cache: false });

    expect(outputOf(warm)).toBe(outputOf(cold));
    expect(warm.diagnostics).toContainEqual(
      expect.objectContaining({
        component: "./SecondaryButton.svelte",
        kind: "extend-props-override",
        name: "variant",
      }),
    );
  });

  test("a warm run keeps a prop's `@sveld-ignore` for an override", async () => {
    writeFileSync(
      join(dir, "Button.svelte"),
      BUTTON.replace(
        "export let primary = false;",
        "export let primary = false;\n  /** @type {string} */\n  export let variant;",
      ),
    );
    writeFileSync(
      join(dir, "SecondaryButton.svelte"),
      SECONDARY_BUTTON.replace(
        "export let secondary = true;",
        "export let secondary = true;\n  /**\n   * @type {number}\n   * @sveld-ignore sveld/extend-props-override\n   */\n  export let variant;",
      ),
    );
    const override = (result: Awaited<ReturnType<typeof generateBundle>>) =>
      result.diagnostics.find((diagnostic) => diagnostic.kind === "extend-props-override");

    expect(override(await generateBundle(dir, true, { cache: cacheFile }))?.ignored).toBe(true);
    expect(override(await generateBundle(dir, true, { cache: cacheFile }))?.ignored).toBe(true);
  });

  test("values resolved from an imported module aren't saved as part of the cached parse", async () => {
    const entry = join(dir, "entry.js");
    writeFileSync(entry, 'export { default as Tip } from "./Tip.svelte";\n');
    writeFileSync(join(dir, "constants.js"), "export const DELAY = 100;\n");
    writeFileSync(
      join(dir, "Tip.svelte"),
      `<script>\n  import { DELAY } from "./constants.js";\n  export let delay = DELAY;\n</script>`,
    );

    const first = await generateBundle(entry, false, { cache: cacheFile });
    // sveld() saves again after the write phase; that save must not persist the resolved default.
    first.cache?.save();
    expect(readFileSync(cacheFile, "utf-8")).not.toContain('"value":"100"');

    writeFileSync(join(dir, "constants.js"), 'export const DELAY = "slow";\n');
    parseSpy.mockClear();
    const second = await generateBundle(entry, false, { cache: cacheFile });

    expect(parseSpy).not.toHaveBeenCalled();
    for (const components of [second.components, second.allComponentsForTypes]) {
      const delay = byModuleName(components, "Tip")?.props.find((prop) => prop.name === "delay");
      expect(delay).toMatchObject({ value: '"slow"', type: "string", typeSource: "default" });
    }
  });

  test("a cache file with an old formatVersion is discarded, not misread", async () => {
    await generateBundle(dir, true, { cache: cacheFile });

    const stored = JSON.parse(readFileSync(cacheFile, "utf-8"));
    writeFileSync(cacheFile, JSON.stringify({ ...stored, formatVersion: 2 }));
    parseSpy.mockClear();

    await generateBundle(dir, true, { cache: cacheFile });

    expect(parseSpy).toHaveBeenCalledTimes(3);
  });

  test("a stale cache from an unrelated project root doesn't leak into a new one", async () => {
    const otherDir = mkdtempSync(join(tmpdir(), "sveld-parse-cache-other-"));
    writeFileSync(join(otherDir, "Standalone.svelte"), STANDALONE);

    try {
      await generateBundle(dir, true, { cache: cacheFile });
      parseSpy.mockClear();

      const result = await generateBundle(otherDir, true, { cache: cacheFile });

      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(byModuleName(result.allComponentsForTypes, "Standalone")).toBeDefined();
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });
});

test("a prop typed from an imported value keeps its key order on a warm-cache run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sveld-cache-key-order-"));
  try {
    writeFileSync(join(dir, "constants.js"), "export const DELAY = 100;\n");
    writeFileSync(join(dir, "id.js"), '/** @returns {string} */\nexport function uniqueId() { return "id"; }\n');
    writeFileSync(
      join(dir, "Tip.svelte"),
      `<script>
  import { DELAY } from "./constants.js";
  import { uniqueId } from "./id.js";
  export let delay = DELAY;
  export let id = uniqueId();
</script>`,
    );
    const cache = join(dir, ".cache", "parse-cache.json");
    const propsJson = async () => {
      const result = await generateBundle(dir, true, { cache });
      result.cache?.save();
      return JSON.stringify(byModuleName(result.allComponentsForTypes, "Tip")?.props);
    };

    const cold = await propsJson();
    expect(cold).toContain('"type":"number"');
    expect(cold).toContain('"type":"string"');
    expect(await propsJson()).toBe(cold);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("generated .d.ts text cache", () => {
  const classKey = (moduleName: string) => generatedTextCacheKey(moduleName, { format: "class" });
  const componentKey = (moduleName: string) => generatedTextCacheKey(moduleName, { format: "component" });

  let dir: string;
  let outDirAbs: string;
  let outDir: string;
  let cacheFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sveld-text-cache-"));
    // writeTsDefinitions joins its index.d.ts path onto process.cwd() regardless
    // of whether outDir is already absolute, so (as elsewhere in this test suite)
    // outDir must be relative to cwd or writes land under a bogus cwd-nested path.
    outDirAbs = mkdtempSync(join(process.cwd(), ".tmp-sveld-text-cache-out-"));
    outDir = relative(process.cwd(), outDirAbs);
    cacheFile = join(dir, ".cache", "parse-cache.json");
    writeFileSync(join(dir, "Button.svelte"), BUTTON);
    writeFileSync(join(dir, "SecondaryButton.svelte"), SECONDARY_BUTTON);
    writeFileSync(join(dir, "Standalone.svelte"), STANDALONE);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDirAbs, { recursive: true, force: true });
  });

  test("a component whose @extendProps target changed reuses its cached text, which doesn't depend on the target", async () => {
    const secondaryButtonPath = resolve(dir, "SecondaryButton.svelte");
    const standalonePath = resolve(dir, "Standalone.svelte");

    const first = await generateBundle(dir, true, { cache: cacheFile });
    await writeTsDefinitions(first.allComponentsForTypes, {
      outDir,
      inputDir: dir,
      preamble: "",
      exports: first.exports,
      cache: first.cache,
      resolvedPathByFilePath: first.resolvedPathByFilePath,
    });
    first.cache?.save();

    // Both components' generated text is now cached against the first run's parse.
    expect(first.cache?.getGeneratedText(secondaryButtonPath, classKey("SecondaryButton"))).toBeDefined();
    expect(first.cache?.getGeneratedText(standalonePath, classKey("Standalone"))).toBeDefined();

    writeFileSync(join(dir, "Button.svelte"), BUTTON.replace("primary = false", "primary = true"));
    const second = await generateBundle(dir, true, { cache: cacheFile });

    // SecondaryButton's `.d.ts` only names `ButtonProps`, so Button's edit
    // leaves it, like its parse, as it was.
    const secondaryButton = byModuleName(second.allComponentsForTypes, "SecondaryButton");
    expect(secondaryButton).toBeDefined();
    expect(second.cache?.getGeneratedText(secondaryButtonPath, classKey("SecondaryButton"))).toBe(
      writeTsDefinition(secondaryButton as ComponentDocApi),
    );
    expect(second.cache?.getGeneratedText(standalonePath, classKey("Standalone"))).toBeDefined();
  });

  test("a component with a default, context key, or event read from another module is regenerated when that module changes", async () => {
    writeFileSync(join(dir, "constants.js"), 'export const DELAY = 100;\nexport const KEY = "one";\n');
    writeFileSync(join(dir, "helper.js"), 'export function wire(dispatch) { dispatch("alpha"); }\n');
    writeFileSync(
      join(dir, "Tip.svelte"),
      `<script>
  import { setContext, createEventDispatcher } from "svelte";
  import { DELAY, KEY } from "./constants.js";
  import { wire } from "./helper.js";
  export let delay = DELAY;
  setContext(KEY, { delay });
  const dispatch = createEventDispatcher();
  wire(dispatch);
</script>`,
    );
    const tipDts = join(outDirAbs, "Tip.svelte.d.ts");
    const write = async (result: Awaited<ReturnType<typeof generateBundle>>) => {
      await writeTsDefinitions(result.allComponentsForTypes, {
        outDir,
        inputDir: dir,
        preamble: "",
        exports: result.exports,
        cache: result.cache,
        resolvedPathByFilePath: result.resolvedPathByFilePath,
        crossFileResolvedPathByFilePath: result.crossFileResolvedPathByFilePath,
      });
      result.cache?.save();
    };

    await write(await generateBundle(dir, true, { cache: cacheFile }));
    expect(readFileSync(tipDts, "utf-8")).toContain("@default 100");

    // Nothing changed, so Tip's cached text is reused rather than regenerated.
    const getGeneratedText = jest.spyOn(ParseCache.prototype, "getGeneratedText");
    try {
      await write(await generateBundle(dir, true, { cache: cacheFile }));
      const tipLookups = getGeneratedText.mock.calls.flatMap(([path], index) =>
        path === resolve(dir, "Tip.svelte") ? [getGeneratedText.mock.results[index]?.value] : [],
      );
      expect(tipLookups).toEqual([expect.stringContaining("@default 100")]);
    } finally {
      getGeneratedText.mockRestore();
    }

    writeFileSync(join(dir, "constants.js"), 'export const DELAY = 999;\nexport const KEY = "two";\n');
    writeFileSync(join(dir, "helper.js"), 'export function wire(dispatch) { dispatch("beta"); }\n');
    const second = await generateBundle(dir, true, { cache: cacheFile });
    await write(second);

    const text = readFileSync(tipDts, "utf-8");
    expect(text).toContain("@default 999");
    expect(text).toContain("TwoContext");
    expect(text).toContain("beta: CustomEvent<null>");
    // Standalone reads nothing from other files, so it still reuses its cached text.
    expect(second.cache?.getGeneratedText(resolve(dir, "Standalone.svelte"), classKey("Standalone"))).toBeDefined();
  });

  test("renaming a barrel export regenerates the component's text under its new name", async () => {
    const entry = join(dir, "index.js");
    const write = async (result: Awaited<ReturnType<typeof generateBundle>>) => {
      await writeTsDefinitions(result.allComponentsForTypes, {
        outDir,
        inputDir: dir,
        preamble: "",
        exports: result.exports,
        cache: result.cache,
        resolvedPathByFilePath: result.resolvedPathByFilePath,
      });
      result.cache?.save();
    };

    writeFileSync(entry, 'export { default as Foo } from "./Standalone.svelte";\n');
    await write(await generateBundle(entry, false, { cache: cacheFile }));
    writeFileSync(entry, 'export { default as Bar } from "./Standalone.svelte";\n');
    await write(await generateBundle(entry, false, { cache: cacheFile }));

    const text = readFileSync(join(outDir, "Standalone.svelte.d.ts"), "utf8");
    expect(text).toContain("class Bar extends");
    expect(text).not.toContain("Foo");
  });

  test("--types-format switch doesn't serve a component's other-format cached text", async () => {
    const buttonPath = resolve(dir, "Button.svelte");

    const first = await generateBundle(dir, true, { cache: cacheFile });
    await writeTsDefinitions(first.allComponentsForTypes, {
      outDir,
      inputDir: dir,
      preamble: "",
      exports: first.exports,
      format: "class",
      cache: first.cache,
      resolvedPathByFilePath: first.resolvedPathByFilePath,
    });
    first.cache?.save();

    const second = await generateBundle(dir, true, { cache: cacheFile });
    expect(second.cache?.getGeneratedText(buttonPath, classKey("Button"))).toBeDefined();
    expect(second.cache?.getGeneratedText(buttonPath, componentKey("Button"))).toBeUndefined();
  });
});

describe("cache default", () => {
  let dir: string;
  let parseSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sveld-parse-cache-default-"));
    writeFileSync(join(dir, "Standalone.svelte"), STANDALONE);
    parseSpy = jest.spyOn(ComponentParser.prototype, "parse");
  });

  afterEach(() => {
    parseSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  test("with no cache option, writes to the default path and hits it on the next run", async () => {
    await generateBundle(dir, true);

    expect(existsSync(join(dir, DEFAULT_CACHE_FILE))).toBe(true);

    parseSpy.mockClear();
    const second = await generateBundle(dir, true);

    expect(parseSpy).not.toHaveBeenCalled();
    expect(byModuleName(second.allComponentsForTypes, "Standalone")).toBeDefined();
  });

  test("writes under the project root (nearest package.json), not inside the input directory", async () => {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "project" }));
    writeFileSync(join(dir, "src", "Standalone.svelte"), STANDALONE);

    await generateBundle(join(dir, "src"), true);
    await generateBundle(join(dir, "src"), true, { cache: ".cache/sveld.json" });

    expect(existsSync(join(dir, DEFAULT_CACHE_FILE))).toBe(true);
    expect(existsSync(join(dir, ".cache", "sveld.json"))).toBe(true);
    expect(existsSync(join(dir, "src", "node_modules"))).toBe(false);
    expect(existsSync(join(dir, "src", ".cache"))).toBe(false);
  });

  test("cache: false disables the cache entirely", async () => {
    await generateBundle(dir, true, { cache: false });

    expect(existsSync(join(dir, DEFAULT_CACHE_FILE))).toBe(false);
  });
});

describe("ParseCache.save() atomicity", () => {
  let dir: string;
  let cacheFile: string;
  let parseSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sveld-parse-cache-atomic-"));
    cacheFile = join(dir, ".cache", "parse-cache.json");
    writeFileSync(join(dir, "Standalone.svelte"), STANDALONE);
    parseSpy = jest.spyOn(ComponentParser.prototype, "parse");
  });

  afterEach(() => {
    parseSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  test("leaves no .tmp file behind and the cache loads on the next run", async () => {
    await generateBundle(dir, true, { cache: cacheFile });

    const entries = readdirSync(join(dir, ".cache"));
    expect(entries.some((entry) => entry.endsWith(".tmp"))).toBe(false);

    parseSpy.mockClear();
    await generateBundle(dir, true, { cache: cacheFile });

    expect(parseSpy).not.toHaveBeenCalled();
  });

  test("a rename failure (target occupied by a directory) falls back without failing generation", async () => {
    mkdirSync(cacheFile, { recursive: true });

    await expect(generateBundle(dir, true, { cache: cacheFile })).resolves.toBeDefined();
  });
});

describe("ParseCache.save() skips an unchanged cache", () => {
  let dir: string;
  let cacheFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sveld-parse-cache-dirty-"));
    cacheFile = join(dir, ".cache", "parse-cache.json");
    writeFileSync(join(dir, "Standalone.svelte"), STANDALONE);
    writeFileSync(join(dir, "Button.svelte"), BUTTON);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Replaces the cache file with a marker so a later write is detectable. */
  const markCacheFile = () => {
    const contents = readFileSync(cacheFile, "utf8");
    writeFileSync(cacheFile, `${contents.slice(0, -1)}, "marker": true}`);
  };

  test("a fully cached run doesn't rewrite the file", async () => {
    await generateBundle(dir, true, { cache: cacheFile });
    markCacheFile();

    const result = await generateBundle(dir, true, { cache: cacheFile });
    result.cache?.save();

    expect(readFileSync(cacheFile, "utf8")).toContain('"marker": true');
  });

  test("a removed component rewrites the file without its entry", async () => {
    await generateBundle(dir, true, { cache: cacheFile });
    markCacheFile();
    rmSync(join(dir, "Button.svelte"));

    await generateBundle(dir, true, { cache: cacheFile });

    const saved = readFileSync(cacheFile, "utf8");
    expect(saved).not.toContain('"marker": true');
    expect(saved).not.toContain("Button.svelte");
  });

  test("new generated text rewrites the file", async () => {
    await generateBundle(dir, true, { cache: cacheFile });
    markCacheFile();

    const result = await generateBundle(dir, true, { cache: cacheFile });
    const [resolvedPath] = Object.keys(JSON.parse(readFileSync(cacheFile, "utf8")).entries);
    result.cache?.setGeneratedText(resolvedPath, "key", "declare const x: 1;");
    result.cache?.save();

    expect(readFileSync(cacheFile, "utf8")).not.toContain('"marker": true');
  });
});
