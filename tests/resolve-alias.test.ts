import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PathAliases } from "../src/resolve-alias";

const TEST_DIR = join(import.meta.dir, ".tmp-alias-test");

const config = (paths: Record<string, string[]>, baseUrl = ".") => ({ compilerOptions: { baseUrl, paths } });

function setupTestDir(structure: Record<string, string | Record<string, unknown>>) {
  mkdirSync(TEST_DIR, { recursive: true });

  for (const [path, content] of Object.entries(structure)) {
    const fullPath = join(TEST_DIR, path);
    mkdirSync(dirname(fullPath), { recursive: true });
    if (typeof content === "string") {
      writeFileSync(fullPath, content);
    } else {
      writeFileSync(fullPath, JSON.stringify(content, null, 2));
    }
  }
}

describe("PathAliases", () => {
  let aliases: PathAliases;

  beforeEach(() => {
    // A fresh instance per test: `TEST_DIR` is reused, and an instance reads each config once.
    aliases = new PathAliases();
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  test("returns relative paths unchanged", () => {
    setupTestDir({ "tsconfig.json": config({ "$lib/*": ["./src/lib/*"] }) });

    expect(aliases.relative("./components/Button.svelte", TEST_DIR)).toBe("./components/Button.svelte");
    expect(aliases.relative("../utils/helper.ts", TEST_DIR)).toBe("../utils/helper.ts");
  });

  test("resolves $lib/* alias pattern to relative path", () => {
    setupTestDir({ "tsconfig.json": config({ "$lib/*": ["./src/lib/*"] }) });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("./src/lib/components/Button.svelte");
  });

  test("resolves $lib/* alias pattern to absolute path", () => {
    setupTestDir({ "tsconfig.json": config({ "$lib/*": ["./src/lib/*"] }) });

    const result = aliases.absolute("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe(join(TEST_DIR, "src/lib/components/Button.svelte"));
  });

  test("resolves exact alias match without wildcard", () => {
    setupTestDir({ "tsconfig.json": config({ $lib: ["./src/lib"] }) });

    const result = aliases.relative("$lib", TEST_DIR);
    expect(result).toBe("./src/lib");
  });

  test("returns original path when no tsconfig found", () => {
    mkdirSync(TEST_DIR, { recursive: true });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("$lib/components/Button.svelte");
  });

  test("returns original path when no paths configured", () => {
    setupTestDir({
      "tsconfig.json": {
        compilerOptions: {
          baseUrl: ".",
          // No paths configured
        },
      },
    });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("$lib/components/Button.svelte");
  });

  test("handles jsconfig.json instead of tsconfig.json", () => {
    setupTestDir({ "jsconfig.json": config({ "$lib/*": ["./src/lib/*"] }) });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("./src/lib/components/Button.svelte");
  });

  test("resolves aliases with custom baseUrl", () => {
    setupTestDir({ "tsconfig.json": config({ "~/*": ["./*"] }, "./src") });

    const result = aliases.relative("~/components/Button.svelte", TEST_DIR);
    expect(result).toBe("./src/components/Button.svelte");
  });

  test("handles extends in tsconfig", () => {
    setupTestDir({
      "tsconfig.base.json": config({ "$lib/*": ["./src/lib/*"] }),
      "tsconfig.json": {
        extends: "./tsconfig.base.json",
        compilerOptions: {
          paths: {
            "@components/*": ["./src/components/*"],
          },
        },
      },
    });

    const libResult = aliases.relative("$lib/utils/helper.ts", TEST_DIR);
    expect(libResult).toBe("./src/lib/utils/helper.ts");

    const componentResult = aliases.relative("@components/Button.svelte", TEST_DIR);
    expect(componentResult).toBe("./src/components/Button.svelte");
  });

  test("resolves inherited paths from the config that lists them", () => {
    setupTestDir({
      ".svelte-kit/tsconfig.json": { compilerOptions: { paths: { "$lib/*": ["../src/lib/*"] } } },
      "tsconfig.json": {
        extends: "./.svelte-kit/tsconfig.json",
        compilerOptions: { paths: { "@ui/*": ["./src/ui/*"] } },
      },
    });

    expect(aliases.relative("$lib/Button.svelte", TEST_DIR)).toBe("./src/lib/Button.svelte");
    expect(aliases.relative("@ui/Button.svelte", TEST_DIR)).toBe("./src/ui/Button.svelte");
  });

  test("resolves inherited paths from `baseUrl`, wherever it's set", () => {
    setupTestDir({
      "config/base.json": config({ "$lib/*": ["lib/*"] }, "../src"),
      "tsconfig.json": { extends: "./config/base.json" },
      "app/tsconfig.json": { extends: "../config/base.json", compilerOptions: { baseUrl: "." } },
    });

    expect(aliases.absolute("$lib/Button.svelte", TEST_DIR)).toBe(join(TEST_DIR, "src/lib/Button.svelte"));
    expect(aliases.absolute("$lib/Button.svelte", join(TEST_DIR, "app"))).toBe(join(TEST_DIR, "app/lib/Button.svelte"));
  });

  test.each([
    ["an array, whose later configs win", ["./a.json", "./b"]],
    ["a config in a package", "@acme/config"],
    ["a file in a package", "@acme/config/b"],
  ])("reads `extends` as %s", (_title, base) => {
    const inPackage = "node_modules/@acme/config";
    setupTestDir({
      "a.json": config({ "$lib/*": ["./a/*"], "$a/*": ["./a/*"] }),
      "b.json": config({ "$lib/*": ["./lib/*"] }),
      [`${inPackage}/package.json`]: { name: "@acme/config" },
      [`${inPackage}/tsconfig.json`]: config({ "$lib/*": ["./lib/*"] }, "../../.."),
      [`${inPackage}/b.json`]: config({ "$lib/*": ["./lib/*"] }, "../../.."),
      "tsconfig.json": { extends: base },
    });

    expect(aliases.relative("$lib/Button.svelte", TEST_DIR)).toBe("./lib/Button.svelte");
  });

  test("finds tsconfig in parent directory", () => {
    setupTestDir({ "tsconfig.json": config({ "$lib/*": ["./src/lib/*"] }) });

    const subDir = join(TEST_DIR, "src/components");
    mkdirSync(subDir, { recursive: true });

    const result = aliases.relative("$lib/utils/helper.ts", subDir);
    expect(result).toBe("../lib/utils/helper.ts");
  });

  test("handles invalid JSON gracefully", () => {
    setupTestDir({
      "tsconfig.json": "{ invalid json }",
    });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("$lib/components/Button.svelte");
  });

  test("handles tsconfig with comments", () => {
    setupTestDir({
      "tsconfig.json": `{
        "$schema": "https://json.schemastore.org/tsconfig",
        // This is a comment, with a "quote
        "compilerOptions": {
          "baseUrl": ".",
          /* Block comment */
          "paths": {
            "$lib/*": ["./src/lib/*"], // Trailing comment
          },
        }
      }`,
    });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("./src/lib/components/Button.svelte");
  });

  test("parses valid tsconfig without stripping /* inside strings", () => {
    setupTestDir({
      "tsconfig.json": `{
  "compilerOptions": {
    "baseUrl": ".",
    "paths": {
      "$lib": ["./src/lib"],
      "$lib/*": ["./src/lib/*"]
    }
  },
  "include": ["src/**/*", "test/**/*", "types/**/*"]
}`,
    });

    const subDir = join(TEST_DIR, "src");
    mkdirSync(subDir, { recursive: true });

    const result = aliases.relative("$lib/components/Button.svelte", subDir);
    expect(result).toBe("./lib/components/Button.svelte");
  });

  test("uses first mapping when multiple are defined and neither exists on disk", () => {
    setupTestDir({ "tsconfig.json": config({ "$lib/*": ["./src/lib/*", "./lib/*"] }) });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("./src/lib/components/Button.svelte");
  });

  test("falls back to a later mapping whose target exists on disk", () => {
    setupTestDir({
      "tsconfig.json": config({ "$lib/*": ["./src/lib/*", "./lib/*"] }),
      "lib/Button.svelte": "<div />",
    });

    const result = aliases.relative("$lib/Button.svelte", TEST_DIR);
    expect(result).toBe("./lib/Button.svelte");
  });

  test("prefers the longest non-wildcard prefix over declaration order", () => {
    setupTestDir({ "tsconfig.json": config({ "$lib/*": ["./generic/*"], "$lib/components/*": ["./special/*"] }) });

    const result = aliases.relative("$lib/components/Button.svelte", TEST_DIR);
    expect(result).toBe("./special/Button.svelte");
  });

  test("reports an unresolved alias when no tsconfig/jsconfig exists", () => {
    const result = aliases.lookup("$lib/Button.svelte", TEST_DIR);
    expect(result.unresolved).toBe(true);
    expect(result.resolved).toBe("$lib/Button.svelte");
    expect(result.searched).toBe("no tsconfig/jsconfig paths found");
  });

  test("reports an unresolved alias when no paths pattern matches the specifier", () => {
    setupTestDir({ "tsconfig.json": config({ "$lib/*": ["./src/lib/*"] }) });

    const result = aliases.lookup("$missing/Button.svelte", TEST_DIR);
    expect(result.unresolved).toBe(true);
    expect(result.resolved).toBe("$missing/Button.svelte");
  });

  test("does not report a relative specifier as unresolved", () => {
    const result = aliases.lookup("./Button.svelte", TEST_DIR);
    expect(result.unresolved).toBe(false);
  });

  test("passes an absolute path through, on any platform", () => {
    const absolutePath = join(TEST_DIR, "Button.svelte");
    expect(aliases.lookup(absolutePath, TEST_DIR)).toEqual({ resolved: absolutePath, unresolved: false, searched: "" });
    expect(aliases.relative(absolutePath, TEST_DIR)).toBe(absolutePath);
  });
});
