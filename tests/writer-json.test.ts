import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { version as svelteVersion } from "svelte/package.json";
import { name as packageName, version as packageVersion } from "../package.json";
import { setQuiet } from "../src/logger";
import type { EntryExports } from "../src/parse-entry-exports";
import type { ComponentDocApi, ComponentDocs } from "../src/plugin";
import writeJson, { renderJsonDocument } from "../src/writer/writer-json";
import { mockComponentDocApi } from "./test-brands";

let dir: string;
let outFile: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "sveld-json-"));
  outFile = path.join(dir, "COMPONENT_API.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("writeJson", () => {
  let errorSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    // Another test file's run can leave the logger quiet.
    setQuiet(false);
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    setQuiet(false);
    jest.restoreAllMocks();
  });

  test("writes schema and generator metadata to combined JSON output", async () => {
    const components: ComponentDocs = new Map([
      ["Zeta", mockComponentDocApi("Zeta", "Zeta.svelte")],
      ["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")],
    ]);

    await writeJson(components, {
      inputDir: "src",
      outFile,
    });

    const output = JSON.parse(readFileSync(outFile, "utf-8"));

    expect(output).toMatchObject({
      schemaVersion: 1,
      generator: {
        name: packageName,
        version: packageVersion,
        svelteVersion,
      },
      total: 2,
    });
    expect(output.components.map((component: ComponentDocApi) => component.moduleName)).toEqual(["Alpha", "Zeta"]);
  });

  test("omits entry exports collection when documentExports is off", async () => {
    const components: ComponentDocs = new Map([["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")]]);

    await writeJson(components, { inputDir: "src", outFile });

    const output = JSON.parse(readFileSync(outFile, "utf-8"));
    expect(output.exports).toBeUndefined();
    expect(output.totalExports).toBeUndefined();
  });

  test("writes the entry exports collection when provided", async () => {
    const components: ComponentDocs = new Map([["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")]]);

    await writeJson(components, {
      inputDir: "src",
      outFile,
      entryExports: [
        {
          name: "VERSION",
          kind: "const",
          type: "string",
          value: '"1.0.0"',
          isTypeOnly: false,
          source: "./constants.ts",
        },
        { name: "Theme", kind: "type", type: '"light" | "dark"', isTypeOnly: true, source: "./types.ts" },
      ],
    });

    const output = JSON.parse(readFileSync(outFile, "utf-8"));
    expect(output.totalExports).toBe(2);
    expect(output.exports).toEqual([
      {
        name: "VERSION",
        kind: "const",
        type: "string",
        value: '"1.0.0"',
        isTypeOnly: false,
        source: "./constants.ts",
      },
      { name: "Theme", kind: "type", type: '"light" | "dark"', isTypeOnly: true, source: "./types.ts" },
    ]);
  });

  test("prints the progress line to stderr", async () => {
    await writeJson(new Map([["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")]]), {
      inputDir: "src",
      outFile,
    });

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`created "${outFile}".`));
  });

  test("logs unchanged on a second identical write", async () => {
    const components = new Map([["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")]]);

    await writeJson(components, { inputDir: "src", outFile });
    errorSpy.mockClear();
    await writeJson(components, { inputDir: "src", outFile });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`unchanged "${outFile}".`));
  });

  test("suppresses the progress line when quiet mode is on", async () => {
    setQuiet(true);

    await writeJson(new Map([["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")]]), {
      inputDir: "src",
      outFile,
    });

    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe("writeJson (outDir mode, one file per component)", () => {
  let warnSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  test("names each file after moduleName when names are unique", async () => {
    const components: ComponentDocs = new Map([
      ["Zeta", mockComponentDocApi("Zeta", "Zeta.svelte")],
      ["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")],
    ]);

    await writeJson(components, { inputDir: "src", outFile: "COMPONENT_API.json", outDir: dir });

    expect(JSON.parse(readFileSync(path.join(dir, "Zeta.api.json"), "utf-8")).moduleName).toBe("Zeta");
    expect(JSON.parse(readFileSync(path.join(dir, "Alpha.api.json"), "utf-8")).moduleName).toBe("Alpha");
    expect(warnSpy).not.toHaveBeenCalled();
    expect(existsSync(path.join(dir, "exports.json"))).toBe(false);
  });

  test("writes the entry exports to exports.json", async () => {
    const components: ComponentDocs = new Map([["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")]]);
    const entryExports: EntryExports = [{ name: "VERSION", kind: "const", isTypeOnly: false }];

    await writeJson(components, { inputDir: "src", outFile: "COMPONENT_API.json", outDir: dir, entryExports });

    const written = JSON.parse(readFileSync(path.join(dir, "exports.json"), "utf-8"));
    expect(written).toMatchObject({ schemaVersion: 1, totalExports: 1, exports: entryExports });
    expect(written).not.toHaveProperty("components");
  });
});

describe("renderJsonDocument", () => {
  test("matches the document writeJson writes to disk, without touching disk", async () => {
    const components: ComponentDocs = new Map([
      ["Zeta", mockComponentDocApi("Zeta", "Zeta.svelte")],
      ["Alpha", mockComponentDocApi("Alpha", "Alpha.svelte")],
    ]);

    const rendered = renderJsonDocument(components, { inputDir: "src" });

    await writeJson(components, { inputDir: "src", outFile });
    const written = readFileSync(outFile, "utf-8");

    expect(rendered).toBe(written);
  });
});
