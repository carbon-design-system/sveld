import { convertSvelteExt, createExports, createTypeExports } from "../src/create-exports";
import { mockParsedExport } from "./test-brands";

describe("createExports", () => {
  test("passes a types-only `export *` through as written", () => {
    const source = {
      Component: mockParsedExport("./Component.svelte", { default: true }),
      "*:./types.js": mockParsedExport("./types.js", { star: true }),
    };

    expect(createExports(source)).toEqual(
      'export * from "./types.js";\nexport { default as Component } from "./Component.svelte";',
    );
  });

  test("multiple named exports with a default export", () => {
    const source = {
      Component: mockParsedExport("./Component.svelte"),
      Component2: mockParsedExport("./Component2.svelte"),
      default: mockParsedExport("./Component2.svelte", { default: true }),
    };

    expect(createExports(source)).toEqual(`export { default as Component } from "./Component.svelte";
export { default as Component2 } from "./Component2.svelte";
export { default } from "./Component2.svelte";`);
  });

  test("multiple named exports with a default export (declaration)", () => {
    const source = {
      Component: mockParsedExport("./Component.svelte"),
      Component2: mockParsedExport("./Component2.svelte"),
      Component3: mockParsedExport("./Component3.svelte", { default: true }),
    };

    expect(createExports(source)).toEqual(`export { default as Component } from "./Component.svelte";
export { default as Component2 } from "./Component2.svelte";
export { default as Component3 } from "./Component3.svelte";`);
  });

  test("mixed exports", () => {
    const source = {
      Component: mockParsedExport("./Component.svelte", { default: true, mixed: true }),
    };

    expect(createExports(source)).toEqual(`export { default as Component } from "./Component.svelte";
export { default } from "./Component.svelte";`);
  });

  test("grouped named exports with multiple sources", () => {
    const source = {
      filterTreeNodes: mockParsedExport("./utils/filterTreeNodes"),
      filterTreeById: mockParsedExport("./utils/filterTreeNodes"),
      sortTree: mockParsedExport("./utils/sortTree"),
      normalizeTree: mockParsedExport("./utils/normalizeTree"),
    };

    expect(createExports(source)).toEqual(`export { filterTreeNodes, filterTreeById } from "./utils/filterTreeNodes";
export { sortTree } from "./utils/sortTree";
export { normalizeTree } from "./utils/normalizeTree";`);
  });

  test("grouped named exports with mixed default and named from same source", () => {
    const source = {
      Component: mockParsedExport("./Component.svelte", { default: true }),
      helperA: mockParsedExport("./utils/helpers"),
      helperB: mockParsedExport("./utils/helpers"),
      helperC: mockParsedExport("./utils/helpers"),
    };

    expect(createExports(source)).toEqual(`export { default as Component } from "./Component.svelte";
export { helperA, helperB, helperC } from "./utils/helpers";`);
  });

  test("an aliased named export keeps its source name", () => {
    const source = {
      Widget: mockParsedExport("./Widget.svelte", { default: true }),
      addTab: mockParsedExport("./model.js", { imported: "add" }),
      removeTab: mockParsedExport("./model.js"),
    };

    expect(createExports(source)).toEqual(`export { default as Widget } from "./Widget.svelte";
export { add as addTab, removeTab } from "./model.js";`);
  });

  test("default and named export from same Svelte file (module context)", () => {
    const source = {
      Theme: mockParsedExport("./Theme/Theme.svelte", { default: true }),
      themes: mockParsedExport("./Theme/Theme.svelte"),
    };

    expect(createExports(source)).toEqual('export { default as Theme, themes } from "./Theme/Theme.svelte";');
  });

  test("convertSvelteExt", () => {
    expect(convertSvelteExt("input.svelte")).toEqual("input.svelte.d.ts");
    expect(convertSvelteExt("ComponentName.svelte")).toEqual("ComponentName.svelte.d.ts");
  });

  test("createTypeExports with two sources", () => {
    expect(
      createTypeExports([
        { source: "./Button.svelte", names: ["ButtonProps"] },
        { source: "./Link.svelte", names: ["LinkProps", "LinkExports"] },
      ]),
    ).toEqual(
      `export type { ButtonProps } from "./Button.svelte";
export type { LinkProps, LinkExports } from "./Link.svelte";`,
    );
  });

  test("createTypeExports with an empty list", () => {
    expect(createTypeExports([])).toEqual("");
  });
});
