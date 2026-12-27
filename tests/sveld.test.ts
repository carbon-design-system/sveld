// @reads package.json
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sveld } from "../src/sveld";
import { buildComponentApiDocument } from "../src/writer/document-model";
import { mockComponentDocApi } from "./test-brands";

const ENTRY_ERROR = /entry/i;
const INPUT_RENAMED_ERROR = /renamed to `entry`/;
const CONFIG_PATH_ERROR = /`config` takes `true` or `false`/;

function writeSnapshot(file: string, name: string) {
  const component = mockComponentDocApi(name, `${name}.svelte`);
  writeFileSync(file, JSON.stringify(buildComponentApiDocument(new Map([[name, component]]))));
}

describe("sveld() entry resolution failures", () => {
  let dir: string;
  let previousCwd: string;

  beforeEach(() => {
    previousCwd = process.cwd();
    dir = mkdtempSync(join(tmpdir(), "sveld-entry-"));
    process.chdir(dir);
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(previousCwd);
    rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test("throws when the given entry does not resolve", async () => {
    await expect(sveld({ entry: "does-not-exist/" })).rejects.toThrow(ENTRY_ERROR);
  });

  test("throws when no entry is given and package.json#svelte is absent", async () => {
    await expect(sveld()).rejects.toThrow(ENTRY_ERROR);
  });

  test("rejects a `config` path, which only the CLI and plugin take", async () => {
    const pathOpts = { config: "sveld.config.js" } as unknown as Parameters<typeof sveld>[0];
    await expect(sveld(pathOpts)).rejects.toThrow(CONFIG_PATH_ERROR);
  });

  test("throws when the removed `input` option is passed", async () => {
    const legacyOpts = { input: "./src" } as unknown as Parameters<typeof sveld>[0];
    await expect(sveld(legacyOpts)).rejects.toThrow(INPUT_RENAMED_ERROR);
  });
});

describe("sveld() check", () => {
  let dir: string;
  let entry: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sveld-check-"));
    entry = join(dir, "index.js");
    writeFileSync(join(dir, "Button.svelte"), "<script>\n  export let label;\n</script>\n<button>{label}</button>\n");
    writeFileSync(
      join(dir, "index.js"),
      'import Button from "./Button.svelte";\n\nexport { Button };\nexport default Button;\n',
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("populates result.check when a snapshot exists", async () => {
    const snapshotFile = join(dir, "COMPONENT_API.json");
    writeSnapshot(snapshotFile, "Button");

    const result = await sveld({ entry, types: false, check: snapshotFile });

    expect(result.check).toBeDefined();
    expect(result.check?.snapshotExists).toBe(true);
    expect(result.check?.changes).toContainEqual(
      expect.objectContaining({ component: "Button", kind: "prop", name: "label" }),
    );
  });

  test("does not run check when the option is omitted", async () => {
    const result = await sveld({ entry, types: false });

    expect(result.check).toBeUndefined();
  });

  test("returns the component API document without writing JSON", async () => {
    const result = await sveld({ entry, types: false });

    expect(result.document.schemaVersion).toBe(1);
    expect(result.document.total).toBe(1);
    expect(result.document.components.map((component) => component.moduleName)).toEqual(["Button"]);
    expect(result.document.components[0].props.map((prop) => prop.name)).toEqual(["label"]);
  });

  test("returns exactly the document the json writer writes", async () => {
    const outFile = join(dir, "api.json");
    const result = await sveld({ entry, types: false, json: true, jsonOptions: { outFile } });

    expect(result.document).toEqual(JSON.parse(readFileSync(outFile, "utf8")));
  });
});

describe("sveld() exitCode and errors", () => {
  let dir: string;
  let entry: string;
  let previousExitCode: number | string | null | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sveld-exitcode-"));
    entry = join(dir, "index.js");
    previousExitCode = process.exitCode;
    process.exitCode = 0;
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = previousExitCode;
    rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test("never mutates process.exitCode, even with strict diagnostics", async () => {
    writeFileSync(
      join(dir, "Phantom.svelte"),
      "<script>\n  /** @event {CustomEvent<null>} phantom */\n  export let label;\n</script>\n<button>{label}</button>\n",
    );
    writeFileSync(join(dir, "index.js"), 'export { default as Phantom } from "./Phantom.svelte";\n');

    const result = await sveld({ entry, types: false, strict: true });

    expect(process.exitCode).toBe(0);
    expect(result.exitCode).toBe(1);
  });

  test("result.exitCode is 1 when a component fails to parse", async () => {
    writeFileSync(join(dir, "Broken.svelte"), "<script>\n  export let label = ;\n</script>\n");
    writeFileSync(join(dir, "index.js"), 'export { default as Broken } from "./Broken.svelte";\n');

    const result = await sveld({ entry, types: false });

    expect(result.errors.map((error) => error.filePath)).toEqual([expect.stringContaining("Broken.svelte")]);
    expect(result.exitCode).toBe(1);
    expect(result.failures).toEqual(["parse-error"]);
  });

  test("result.exitCode is 1 when --check finds a breaking change", async () => {
    writeFileSync(join(dir, "index.js"), 'export { default as Button } from "./Button.svelte";\n');
    const snapshotFile = join(dir, "COMPONENT_API.json");
    writeSnapshot(snapshotFile, "Button");
    writeFileSync(join(dir, "Button.svelte"), "<script>\n  export let label;\n</script>\n<button>{label}</button>\n");

    const result = await sveld({ entry, types: false, check: snapshotFile });

    expect(result.exitCode).toBe(1);
    expect(result.failures).toEqual(["breaking-change"]);
  });

  test("result.exitCode honors checkLevel, like the CLI", async () => {
    writeFileSync(join(dir, "Button.svelte"), "<script>\n  export let label = 'a';\n</script>\n");
    writeFileSync(join(dir, "index.js"), 'export { default as Button } from "./Button.svelte";\n');
    const snapshotFile = join(dir, "COMPONENT_API.json");
    writeSnapshot(snapshotFile, "Button");

    // An optional prop added is a minor bump: passes by default, fails at checkLevel "minor".
    expect((await sveld({ entry, types: false, check: snapshotFile })).exitCode).toBe(0);
    expect((await sveld({ entry, types: false, check: snapshotFile, checkLevel: "minor" })).exitCode).toBe(1);
  });

  test("result.exitCode is 1, with both failures, when a breaking check and strict diagnostics both apply", async () => {
    writeFileSync(
      join(dir, "Phantom.svelte"),
      "<script>\n  /** @event {CustomEvent<null>} phantom */\n  export let label;\n</script>\n<button>{label}</button>\n",
    );
    writeFileSync(join(dir, "index.js"), 'export { default as Phantom } from "./Phantom.svelte";\n');
    const snapshotFile = join(dir, "COMPONENT_API.json");
    writeSnapshot(snapshotFile, "Phantom");

    const result = await sveld({ entry, types: false, check: snapshotFile, strict: true });

    expect(result.check?.bump).toBe("major");
    expect(result.exitCode).toBe(1);
    expect(result.failures).toEqual(["breaking-change", "diagnostics"]);
  });
});
