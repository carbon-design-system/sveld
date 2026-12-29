import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "@typescript/typescript6";
import { plugin } from "bun";
import { createExports } from "../src/create-exports";
import { parseExports } from "../src/parse-exports";
import { PathAliases } from "../src/resolve-alias";

const FILES: Record<string, string> = {
  "A.svelte": "",
  "B.svelte": "",
  "utils.js": "export const add = {}; export const sub = {}; export default {}; export { add as plus };",
  "more-utils.js": `export const add = {}; export * from "./utils.js";`,
  "nested/index.js": `export { default as C } from "./C.svelte"; export * from "./deep.js"; export { default } from "./C.svelte";`,
  "nested/C.svelte": "",
  "nested/deep.js": `import D from "../A.svelte"; export { D }; export { D as Renamed }; export * from "./cycle.js"; export default D;`,
  "nested/cycle.js": `export * from "./deep.js"; export { default as E } from "../B.svelte";`,
};

/** Every form of statement a barrel is made of. */
const STATEMENTS = [
  `export { default } from "./A.svelte";`,
  `export { default as A } from "./A.svelte";`,
  `export { default as A, default as Again } from "./A.svelte";`,
  `export { default as "a-b" } from "./A.svelte";`,
  `import Local from "./A.svelte"; export { Local };`,
  `import Local from "./A.svelte"; export { Local as Other };`,
  `import Local from "./A.svelte"; export { Local as default };`,
  `import { default as Named } from "./B.svelte"; export { Named };`,
  `export { Late }; import Late from "./B.svelte";`,
  `import "./utils.js";`,
  `export { add } from "./utils.js";`,
  `export { add as addTab, sub } from "./utils.js";`,
  `export { default as utils } from "./utils.js";`,
  `import { sub as minus } from "./utils.js"; export { minus };`,
  `import * as ns from "./utils.js"; export { ns };`,
  `export * as all from "./utils.js";`,
  `export * from "./utils.js";`,
  `export * from "./more-utils.js";`,
  `export * from "./nested";`,
  `export * from "./nested/index.js";`,
  `export { C, D as Deep } from "./nested/index.js";`,
  `export { E } from "./nested/deep.js";`,
  `export { default as Nested } from "./nested/index.js";`,
];

const SVELTE_REGEX = /\.svelte$/;
const LAST_BRACE_REGEX = /\n\}$/;

let dir: string;

function write(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sveld-modules-")));
  plugin({
    name: "svelte-stub",
    setup(build) {
      build.onLoad({ filter: SVELTE_REGEX }, () => ({ contents: "export default {};", loader: "js" }));
    },
  });
  write(FILES);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// `export default Local` isn't here: sveld names that export after the component on purpose.
describe("the generated barrel exports what the entry does at run time", () => {
  const entries = STATEMENTS.flatMap((first, i) => [
    first,
    ...STATEMENTS.slice(i + 1).map((second) => `${first}\n${second}`),
  ]);

  test.each(entries.map((source, i) => ({ source, i })))("$source", async ({ source, i }) => {
    write({ [`entry${i}.js`]: source });
    const actual = await import(path.join(dir, `entry${i}.js`)).catch(() => undefined);
    // Two statements that export or declare one name aren't a module.
    if (!actual) return;
    const generated = createExports(parseExports(source, dir));
    write({ [`generated${i}.js`]: generated });
    const expected = await import(path.join(dir, `generated${i}.js`));
    const lost = Object.keys(actual).filter((name) => expected[name] !== actual[name]);
    expect({ generated, lost }).toEqual({ generated, lost: [] });
  });
});

describe("path aliases resolve as they do in TypeScript", () => {
  const configs: Record<string, Record<string, unknown>> = {
    paths: {
      "tsconfig.json": { compilerOptions: { paths: { "$lib/*": ["./src/lib/*"], $lib: ["./src/lib/index.ts"] } } },
    },
    baseUrl: { "tsconfig.json": { compilerOptions: { baseUrl: "./src", paths: { "$lib/*": ["lib/*"] } } } },
    "two mappings": { "tsconfig.json": { compilerOptions: { paths: { "$lib/*": ["./missing/*", "./src/lib/*"] } } } },
    "overlapping patterns": {
      "tsconfig.json": {
        compilerOptions: {
          paths: { "*": ["./src/lib/ui/*"], "$lib/*": ["./src/lib/*"], "$lib/ui/*": ["./src/lib/ui/*"] },
        },
      },
    },
    "a suffix pattern": { "tsconfig.json": { compilerOptions: { paths: { "$lib/*.ts": ["./src/lib/*.ts"] } } } },
    "an inherited config": {
      ".svelte-kit/tsconfig.json": { compilerOptions: { paths: { "$lib/*": ["../src/lib/*"] } } },
      "tsconfig.json": { extends: "./.svelte-kit/tsconfig.json" },
    },
    "an inherited config without its extension": {
      "config/base.json": { compilerOptions: { paths: { "$lib/*": ["../src/lib/*"] } } },
      "tsconfig.json": { extends: "./config/base" },
    },
    "an inherited baseUrl": {
      "config/base.json": { compilerOptions: { baseUrl: "../src", paths: { "$lib/*": ["lib/*"] } } },
      "tsconfig.json": { extends: "./config/base.json" },
    },
    "two inherited configs": {
      "a.json": { compilerOptions: { paths: { "$lib/*": ["./missing/*"] } } },
      "b.json": { compilerOptions: { paths: { "$lib/*": ["./src/lib/*"] } } },
      "tsconfig.json": { extends: ["./a.json", "./b.json"] },
    },
    jsconfig: { "jsconfig.json": { compilerOptions: { paths: { "$lib/*": ["./src/lib/*"] } } } },
  };
  const specifiers = ["$lib/Button.ts", "$lib/ui/Tab.ts"];

  test.each(Object.keys(configs))("%s", (name) => {
    const root = path.join(dir, name.replaceAll(" ", "-"));
    const prefixed = (files: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(files).map(([file, text]) => [path.relative(dir, path.join(root, file)), text]),
      );
    write(prefixed({ "src/lib/Button.ts": "", "src/lib/ui/Tab.ts": "", "src/lib/index.ts": "" }));
    // A comment and a trailing comma, which TypeScript's own config files allow.
    write(
      prefixed(
        Object.fromEntries(
          Object.entries(configs[name]).map(([file, config]) => [
            file,
            `// "paths": {}\n${JSON.stringify(config, null, 2).replace(LAST_BRACE_REGEX, ",\n}")}`,
          ]),
        ),
      ),
    );

    const configFile = ["tsconfig.json", "jsconfig.json"]
      .map((file) => path.join(root, file))
      .find((file) => ts.sys.fileExists(file));
    const { options } = ts.parseJsonConfigFileContent(
      ts.readConfigFile(configFile ?? "", ts.sys.readFile).config,
      ts.sys,
      root,
      {
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        module: ts.ModuleKind.ESNext,
        allowImportingTsExtensions: true,
      },
      configFile,
    );
    for (const specifier of specifiers) {
      const { resolvedModule } = ts.resolveModuleName(specifier, path.join(root, "src/entry.ts"), options, ts.sys);
      expect([specifier, new PathAliases().absolute(specifier, path.join(root, "src"))]).toEqual([
        specifier,
        resolvedModule ? path.normalize(resolvedModule.resolvedFileName) : specifier,
      ]);
    }
  });
});
