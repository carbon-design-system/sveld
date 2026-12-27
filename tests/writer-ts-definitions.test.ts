import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { asNormalizedPath } from "../src/brands";
import { generateBundle } from "../src/bundle";
import ComponentParser from "../src/ComponentParser";
import { setQuiet } from "../src/logger";
import { PARSED_COMPONENT_TYPE_SCRIPT_METADATA } from "../src/parsed-component-metadata";
import type { ComponentDocs } from "../src/plugin";
import type { TransformContext } from "../src/writer/writer-ts-definitions";
import writeTsDefinitions, {
  formatTsProps,
  generatedTextCacheKey,
  getContextDefs,
  getTypeDefs,
  writeTsDefinition,
} from "../src/writer/writer-ts-definitions";
import { makeProp, mockComponentDocApi, mockParsedExport } from "./test-brands";

const EMPTY_INTERSECTION_REGEX = / & \{\s*\};/;
const DEFAULT_SLOT_MEMBER_REGEX = /\n\s+children\?: \(this: void(?:, \.\.\.args: \[[^\]]*\])?\) => void;/g;
const EMPTY_INTERSECTION_GLOBAL_REGEX = / & \{\s*\};/g;

describe("writerTsDefinition", () => {
  test("writeTsDefinition", () => {
    expect(formatTsProps(undefined)).toEqual("any");
    expect(formatTsProps("{ a: null }")).toEqual("{ a: null }\n");
    expect(getTypeDefs({ typedefs: [] })).toEqual("");
    expect(
      getTypeDefs({
        typedefs: [
          {
            type: "{ [key: string]: boolean; }",
            name: "MyTypedef",
            ts: "interface MyTypedef { [key: string]: boolean; }",
          },
        ],
      }),
    ).toEqual("export interface MyTypedef { [key: string]: boolean; }");
    // A paragraph break's JSDoc line has no trailing space (Markdown prints this unformatted).
    expect(
      getTypeDefs({
        typedefs: [
          {
            type: "string",
            name: "Id",
            description: "First.\n\nSecond.",
            ts: "type Id = { /**\n   * A.\n   * \n   * B.\n   */\n  a: string };",
          },
        ],
      }),
    ).toEqual(
      "/**\n * First.\n *\n * Second.\n */\nexport type Id = { /**\n   * A.\n   *\n   * B.\n   */\n  a: string };",
    );
  });

  test('"default" module name', () => {
    expect(writeTsDefinition(mockComponentDocApi("default", "./src/ModuleName.svelte"))).toMatchSnapshot();
  });

  test("getContextDefs with multiple generics, only one referenced", () => {
    expect(
      getContextDefs({
        contexts: [
          {
            key: "demo:Wrapper",
            typeName: "DemoWrapperContext",
            properties: [
              {
                name: "selectedValue",
                type: 'import("svelte/store").Writable<Value | undefined>',
                optional: false,
              },
            ],
          },
        ],
        generics: ["Value,Icon", "Value extends string = string, Icon = any"],
      }),
    ).toEqual(
      'export type DemoWrapperContext<Value extends string = string> = {\n  selectedValue: import("svelte/store").Writable<Value | undefined>;\n};',
    );
  });

  test("getContextDefs splits constraints with nested commas", () => {
    expect(
      getContextDefs({
        contexts: [
          {
            key: "demo:Wrapper",
            typeName: "DemoWrapperContext",
            properties: [
              { name: "row", type: "Row", optional: false },
              { name: "icon", type: "Icon", optional: false },
            ],
          },
        ],
        generics: ["Row,Icon", "Row extends Record<string, any> = Record<string, any>, Icon = any"],
      }),
    ).toEqual(
      "export type DemoWrapperContext<Row extends Record<string, any> = Record<string, any>, Icon = any> = {\n  row: Row;\n  icon: Icon;\n};",
    );
  });

  test("getContextDefs without generics reference", () => {
    expect(
      getContextDefs({
        contexts: [
          {
            key: "simple-context",
            typeName: "SimpleContext",
            properties: [
              {
                name: "count",
                type: "number",
                optional: false,
              },
            ],
          },
        ],
        generics: ["Row", "Row extends DataTableRow = DataTableRow"],
      }),
    ).toEqual("export type SimpleContext = {\n  count: number;\n};");
  });

  test("getContextDefs with regex-metacharacter generic name", () => {
    // An unbalanced "(" once made the reference check's RegExp throw.
    expect(
      getContextDefs({
        contexts: [
          {
            key: "demo:Wrapper",
            typeName: "DemoWrapperContext",
            properties: [{ name: "value", type: "T(x)", optional: false }],
          },
        ],
        generics: ["T(", "T( extends string = string"],
      }),
    ).toEqual("export type DemoWrapperContext<T( extends string = string> = {\n  value: T(x);\n};");
  });

  test("a `() => any` function takes its signature from @param and @returns", () => {
    const id = { name: "id", type: "string", optional: false };
    const data = { name: "data", type: "Data", optional: true };
    const fn = { kind: "function", type: "() => any", isFunctionDeclaration: true } as const;
    const props = [
      makeProp("log", { ...fn, params: [id] }),
      makeProp("update", { ...fn, params: [id, data], returnType: "boolean" }),
    ];

    const output = writeTsDefinition(mockComponentDocApi("Test", "./Test.svelte", { props }));
    expect(output).toContain("log: (id: string) => any;");
    expect(output).toContain("update: (id: string, data?: Data) => boolean;");
  });

  test("declares a module-script class once when it's exported under several names", () => {
    const source = `
      <script context="module">
        /** Counts. */
        class Counter {
          /** Adds one. */
          increment() {}
        }
        export { Counter as Tally };
        export { Counter };
      </script>
    `;
    const parsed = new ComponentParser().parseSvelteComponent(source, {
      moduleName: "Test",
      filePath: "./Test.svelte",
    });
    const component = { ...parsed, moduleName: "Test", filePath: asNormalizedPath("./Test.svelte") };

    const output = writeTsDefinition(component);
    expect(output.match(/class Counter\b/g)).toHaveLength(1);
    expect(output).toContain("\ndeclare class Counter {");
    expect(output).toContain("export { Counter as Tally };");
    expect(output).toContain("export { Counter };");
    expect(output).toContain("Adds one.");
  });

  test("keeps a documented module-script function's TypeScript signature", () => {
    const parsed = new ComponentParser().parseSvelteComponent(
      `<script module lang="ts">
        /** @param {string} id - The id */
        export function find<T>(id: string, items?: T[]): T | undefined { return items?.[0]; }
      </script>`,
      { moduleName: "Test", filePath: "Test.svelte" },
    );
    const component = { ...parsed, moduleName: "Test", filePath: asNormalizedPath("./Test.svelte") };
    expect(writeTsDefinition(component)).toContain(
      "export declare function find<T>(id: string, items?: T[]): T | undefined;",
    );
  });

  test("imports the types a module-script class's heritage clauses pass as type arguments", () => {
    const source = `
      <script context="module" lang="ts">
        import type { Iface, Payload, Options } from "./types.js";
        import { Base } from "./base.js";
        export class Store extends Base<Payload> implements Iface<Options> {}
      </script>
    `;
    const parsed = new ComponentParser().parseSvelteComponent(source, {
      moduleName: "Test",
      filePath: "./Test.svelte",
    });
    const component = { ...parsed, moduleName: "Test", filePath: asNormalizedPath("./Test.svelte") };

    expect(writeTsDefinition(component)).toContain('import type { Iface, Options, Payload } from "./types.js";');
  });

  test("imports Snippet when prop types reference it directly", () => {
    const component_api = mockComponentDocApi("RunesTable", "./src/RunesTable.svelte", {
      props: [makeProp("row", { type: "Snippet<[item: string, index: number]>", isRequired: true })],
    });

    const output = writeTsDefinition(component_api);
    expect(output).toContain('import { SvelteComponentTyped, type Snippet } from "svelte";');
    expect(output).toContain("row: Snippet<[item: string, index: number]>;");
  });

  test("preserves canonical props types with local declarations and type-only imports", () => {
    const component_api = mockComponentDocApi("TypedButton", "./src/TypedButton.svelte", {
      props: [makeProp("disabled", { type: "boolean" })],
    });

    component_api[PARSED_COMPONENT_TYPE_SCRIPT_METADATA] = {
      canonicalPropsType: "HTMLButtonAttributes & Props",
      canonicalPropNames: ["disabled"],
      localTypeDeclarations: [
        `interface Props {
  disabled?: boolean;
}`,
      ],
      typeImportStatements: ['import type { HTMLButtonAttributes } from "svelte/elements";'],
    };

    const output = writeTsDefinition(component_api);
    expect(output).toContain('import type { HTMLButtonAttributes } from "svelte/elements";');
    expect(output).toContain("interface Props");
    expect(output).toContain("type $Props = HTMLButtonAttributes & Props;");
    expect(output).toContain("export type TypedButtonProps = $Props;");
  });
});

test("declares the type parameters a referenced one's constraint names", () => {
  const def = getContextDefs({
    generics: ["T, U, K", "T extends object, U, K extends keyof T"],
    contexts: [{ key: "k", typeName: "KContext", properties: [{ name: "key", type: "K", optional: false }] }],
  });
  expect(def).toContain("export type KContext<T extends object, K extends keyof T> = {");
});

describe("a documented function's signature", () => {
  test.each([
    ["@type", "@type {(id: string) => number}\n * @param id - The id", "(id: string)", "number"],
    ["@param and what the body returns", "@param {string} id", "(id: string)", "string"],
    ["@param and @returns", "@param {string} id\n * @returns {boolean}", "(id: string)", "boolean"],
  ])("comes from its %s", (_, tags, params, returnType) => {
    const define = (script: string) => {
      const source = `${script}\n/**\n * ${tags}\n */\nexport const find = (id) => "x";\n</script>`;
      const parsed = new ComponentParser().parseSvelteComponent(source, { moduleName: "Test", filePath: "T.svelte" });
      return writeTsDefinition(mockComponentDocApi("Test", "T.svelte", parsed));
    };
    expect(define("<script module>")).toContain(`export declare function find${params}: ${returnType};`);
    expect(define("<script>")).toContain(`find: ${params} => ${returnType};`);
  });
});

describe(`writeTsDefinition with format: "component"`, () => {
  test("generic Exports type is parameterized only when it references the generic", () => {
    const component_api = mockComponentDocApi("GenericTree", "./src/GenericTree.svelte", {
      props: [
        makeProp("getSelected", {
          kind: "function",
          type: "() => any",
          isFunction: true,
          isFunctionDeclaration: true,
          returnType: "Row[]",
        }),
      ],
      generics: ["Row", "Row extends { id: string } = { id: string }"],
    });

    const output = writeTsDefinition(component_api, { format: "component" });
    expect(output).toContain("export type GenericTreeExports<Row extends { id: string } = { id: string }> = {");
    expect(output).toContain("getSelected: () => Row[];");
    expect(output).toContain("props: GenericTreeProps<Row>");
    expect(output).toContain("} & GenericTreeExports<Row>;");
  });
});

let outDir: string;

beforeEach(() => {
  outDir = mkdtempSync(path.join(tmpdir(), "sveld-ts-defs-"));
});

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true });
});

describe("writeTsDefinitions", () => {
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

  test("prints the progress line to stderr, with how many files changed", async () => {
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: {},
    });

    expect(errorSpy).toHaveBeenCalledWith(`created 2 of 2 TypeScript definitions in "${outDir}".`);

    errorSpy.mockClear();
    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: {},
    });
    expect(errorSpy).toHaveBeenCalledWith(`unchanged 2 TypeScript definitions in "${outDir}".`);
  });

  test("suppresses the progress line when quiet mode is on", async () => {
    setQuiet(true);
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: {},
    });

    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe("typesOptions.transform", () => {
  test("transforms both the component file and index.d.ts, recording each context", async () => {
    const component = mockComponentDocApi("Button", "Button.svelte");
    const components: ComponentDocs = new Map([["Button", component]]);
    const seenContexts: TransformContext[] = [];

    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: {},
      transform: async (text, context) => {
        seenContexts.push(context);
        return `// x\n${text}`;
      },
    });

    const componentDts = readFileSync(path.join(outDir, "Button.svelte.d.ts"), "utf-8");
    const indexDts = readFileSync(path.join(outDir, "index.d.ts"), "utf-8");

    expect(componentDts.startsWith("// x\n")).toBe(true);
    expect(indexDts.startsWith("// x\n")).toBe(true);

    expect(seenContexts).toHaveLength(2);
    const componentContext = seenContexts.find((context) => context.kind === "component");
    const indexContext = seenContexts.find((context) => context.kind === "index");

    expect(componentContext).toEqual({ kind: "component", component, filePath: "Button.svelte.d.ts" });
    expect(indexContext).toEqual({ kind: "index", filePath: "index.d.ts" });
  });

  // These error-path tests fail the transform for every file, the index
  // included, so the write phase never touches disk: `Promise.all` settles as
  // soon as the first write promise rejects, and a resolving index transform
  // would keep writing in the background after the test finished. The
  // component's transform runs first, so its failure is the one reported.
  test("a throwing transform rejects with a message naming the failing file", async () => {
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

    await expect(
      writeTsDefinitions(components, {
        outDir: "types",
        inputDir: "src",
        preamble: "",
        exports: {},
        transform: () => {
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow('sveld: typesOptions.transform failed for "Button.svelte.d.ts": boom');
  });

  test("a transform returning a non-string rejects with a message naming the failing file", async () => {
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

    await expect(
      writeTsDefinitions(components, {
        outDir: "types",
        inputDir: "src",
        preamble: "",
        exports: {},
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- intentionally violating the return type to test the guard
        transform: () => undefined as any,
      }),
    ).rejects.toThrow('sveld: typesOptions.transform failed for "Button.svelte.d.ts"');
  });

  test("second run's output reflects the second transform even on a generated-text cache hit", async () => {
    const dir = await mkdtemp(path.join(process.cwd(), ".tmp-sveld-ts-defs-transform-cache-src-"));
    const outDirAbs = await mkdtemp(path.join(process.cwd(), ".tmp-sveld-ts-defs-transform-cache-out-"));
    const outDir = path.relative(process.cwd(), outDirAbs);
    const cacheFile = path.join(dir, ".cache", "parse-cache.json");
    writeFileSync(
      path.join(dir, "Button.svelte"),
      `<script>\n  export let label = "";\n</script>\n\n<button>{label}</button>`,
    );

    try {
      const first = await generateBundle(dir, true, { cache: cacheFile });
      await writeTsDefinitions(first.allComponentsForTypes, {
        outDir,
        inputDir: dir,
        preamble: "",
        exports: first.exports,
        cache: first.cache,
        resolvedPathByFilePath: first.resolvedPathByFilePath,
        transform: (text) => `// first\n${text}`,
      });
      first.cache?.save();

      const firstOutput = readFileSync(path.join(outDirAbs, "Button.svelte.d.ts"), "utf-8");
      expect(firstOutput.startsWith("// first\n")).toBe(true);

      // The cache stores the untransformed text, not the transformed output.
      const buttonPath = path.resolve(dir, "Button.svelte");
      const cacheKey = generatedTextCacheKey("Button", {});
      expect(first.cache?.getGeneratedText(buttonPath, cacheKey)).toBeDefined();
      expect(first.cache?.getGeneratedText(buttonPath, cacheKey)).not.toContain("// first");

      const second = await generateBundle(dir, true, { cache: cacheFile });
      await writeTsDefinitions(second.allComponentsForTypes, {
        outDir,
        inputDir: dir,
        preamble: "",
        exports: second.exports,
        cache: second.cache,
        resolvedPathByFilePath: second.resolvedPathByFilePath,
        transform: (text) => `// second\n${text}`,
      });

      const secondOutput = readFileSync(path.join(outDirAbs, "Button.svelte.d.ts"), "utf-8");
      expect(secondOutput.startsWith("// second\n")).toBe(true);
      // The underlying generated text (below the prefix) is unchanged, proving
      // the second run served the cached text and only the transform differed.
      expect(secondOutput.slice("// second\n".length)).toEqual(firstOutput.slice("// first\n".length));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outDirAbs, { recursive: true, force: true });
    }
  });

  test("a transform can replace sveld's default-slot member and clean up the resulting empty intersection", async () => {
    const component = mockComponentDocApi("Button", "Button.svelte", { slots: [{ default: true, name: null }] });
    component[PARSED_COMPONENT_TYPE_SCRIPT_METADATA] = {
      canonicalPropsType: "SharedProps",
      canonicalPropNames: [],
      localTypeDeclarations: [],
      typeImportStatements: ['import type { SharedProps } from "./shared-props";'],
    };
    const components: ComponentDocs = new Map([["Button", component]]);

    const stripDefaultSlotMember = (text: string) =>
      text.replace(DEFAULT_SLOT_MEMBER_REGEX, "").replace(EMPTY_INTERSECTION_GLOBAL_REGEX, ";");

    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: {},
      transform: (text, context) => (context.kind === "component" ? stripDefaultSlotMember(text) : text),
    });

    const output = readFileSync(path.join(outDir, "Button.svelte.d.ts"), "utf-8");

    expect(output).not.toContain("children?:");
    expect(output).not.toContain("(this: void)");
    expect(output).not.toMatch(EMPTY_INTERSECTION_REGEX);
    expect(output).toContain("type $Props = SharedProps;");
  });
});

describe("types written beside their components", () => {
  let dir: string;

  beforeEach(async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    dir = await mkdtemp(path.join(process.cwd(), ".tmp-sveld-ts-defs-colocated-"));
    writeFileSync(path.join(dir, "index.js"), `export { default as Link } from "./Link.svelte";\n`);
    writeFileSync(path.join(dir, "Button.svelte"), "<script>\n  export let kind = 1;\n</script>\n");
    writeFileSync(
      path.join(dir, "Link.svelte"),
      `<script>
  /** @extends {"./Button.svelte"} ButtonProps */
  /**
   * @example
   * \`\`\`js
   * import Button from "./Button.svelte";
   * \`\`\`
   */
  export let href = "";
  /** @type {typeof import("./Internal.svelte")} */
  export let internal;
</script>
`,
    );
    // Has no `.d.ts`: not exported, so not generated without `glob`.
    writeFileSync(path.join(dir, "Internal.svelte"), "<p />\n");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test("name the `.d.ts` through `.svelte.js`, so a content mapper doesn't resolve the source", async () => {
    writeFileSync(path.join(dir, "Button.svelte.d.ts"), "export {};\n");
    const result = await generateBundle(path.join(dir, "index.js"), false);
    await writeTsDefinitions(result.allComponentsForTypes, {
      outDir: path.relative(process.cwd(), dir),
      inputDir: dir,
      preamble: "",
      exports: result.exports,
      indexTypes: true,
    });
    const index = readFileSync(path.join(dir, "index.d.ts"), "utf-8");
    const link = readFileSync(path.join(dir, "Link.svelte.d.ts"), "utf-8");

    expect(index).toContain('export { default as Link } from "./Link.svelte.js";');
    expect(index).toContain('export type { LinkProps } from "./Link.svelte.js";');
    expect(link).toContain('import type { ButtonProps } from "./Button.svelte.js";');
    expect(link).toContain('import Button from "./Button.svelte";');
    expect(link).toContain('typeof import("./Internal.svelte")');
  });
});

describe("typesOptions.indexTypes", () => {
  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const componentA = mockComponentDocApi("A", "./A.svelte");
  const componentB = mockComponentDocApi("B", "./B.svelte");

  const indexTypesExports = {
    A: mockParsedExport("./A.svelte", { default: true }),
    B: mockParsedExport("./B.svelte", { default: true }),
  };

  test('indexTypes: true with format: "component" emits Props and Exports', async () => {
    const components: ComponentDocs = new Map([
      ["A", componentA],
      ["B", componentB],
    ]);

    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: indexTypesExports,
      format: "component",
      indexTypes: true,
    });

    const indexDts = readFileSync(path.join(outDir, "index.d.ts"), "utf-8");

    expect(indexDts).toContain('export type { AProps, AExports } from "./A.svelte";');
    expect(indexDts).toContain('export type { BProps, BExports } from "./B.svelte";');
  });

  test('indexTypes: true with format: "class" emits only Props', async () => {
    const components: ComponentDocs = new Map([
      ["A", componentA],
      ["B", componentB],
    ]);

    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: indexTypesExports,
      indexTypes: true,
    });

    const indexDts = readFileSync(path.join(outDir, "index.d.ts"), "utf-8");

    expect(indexDts).toContain('export type { AProps } from "./A.svelte";');
    expect(indexDts).toContain('export type { BProps } from "./B.svelte";');
    expect(indexDts).not.toContain("AExports");
    expect(indexDts).not.toContain("BExports");
  });

  test('re-exports types for a bare "export { default } from" barrel entry', async () => {
    const components: ComponentDocs = new Map([["A", componentA]]);
    const bareDefaultExports = {
      default: mockParsedExport("./A.svelte", { default: true }),
    };

    await writeTsDefinitions(components, {
      outDir,
      inputDir: "src",
      preamble: "",
      exports: bareDefaultExports,
      format: "component",
      indexTypes: true,
    });

    const indexDts = readFileSync(path.join(outDir, "index.d.ts"), "utf-8");

    expect(indexDts).toContain('export type { AProps, AExports } from "./A.svelte";');
  });
});
