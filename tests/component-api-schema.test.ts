// @reads schema/component-api.schema.json tests/fixtures/** tests/fixtures-entry-exports/** tests/e2e/svelte5-vite/COMPONENT_API.json tests/e2e/carbon/COMPONENT_API.json
import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { Glob } from "bun";
import { asNormalizedPath, buildComponentApiDocument, type ComponentDocs, ComponentParser } from "../src/browser";
import { parseEntryExports } from "../src/parse-entry-exports";
import { renderJsonDocument } from "../src/writer/writer-json";

type JsonObject = Record<string, unknown>;

const root = process.cwd();

function readJson(relativePath: string): JsonObject {
  return JSON.parse(readFileSync(path.join(root, relativePath), "utf-8")) as JsonObject;
}

function objectProperty(object: JsonObject, property: string): JsonObject {
  const value = object[property];
  expect(value).toBeDefined();
  expect(value).not.toBeNull();
  expect(Array.isArray(value)).toBe(false);
  expect(typeof value).toBe("object");
  return value as JsonObject;
}

function arrayProperty(object: JsonObject, property: string): unknown[] {
  const value = object[property];
  expect(Array.isArray(value)).toBe(true);
  return value as unknown[];
}

function stringArrayProperty(object: JsonObject, property: string): string[] {
  return arrayProperty(object, property) as string[];
}

describe("component API JSON schema", () => {
  test("documents the combined COMPONENT_API.json root shape", () => {
    const schema = readJson("schema/component-api.schema.json");
    const properties = objectProperty(schema, "properties");

    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(stringArrayProperty(schema, "required")).toEqual(["schemaVersion", "generator", "total", "components"]);
    expect(Object.keys(properties)).toEqual(
      expect.arrayContaining(["schemaVersion", "generator", "total", "components"]),
    );
    expect(objectProperty(properties, "components")).toMatchObject({
      type: "array",
      items: { $ref: "#/$defs/component" },
    });
  });

  test("defines reusable component metadata definitions", () => {
    const schema = readJson("schema/component-api.schema.json");
    const defs = objectProperty(schema, "$defs");

    expect(Object.keys(defs)).toEqual(
      expect.arrayContaining(["component", "prop", "slot", "event", "typedef", "context", "restProp", "sourceRange"]),
    );

    const componentProperties = objectProperty(objectProperty(defs, "component"), "properties");
    expect(Object.keys(componentProperties)).toEqual(
      expect.arrayContaining([
        "moduleName",
        "filePath",
        "source",
        "syntaxMode",
        "scriptLanguage",
        "props",
        "moduleExports",
        "slots",
        "events",
        "typedefs",
        "generics",
        "rest_props",
        "extends",
        "componentComment",
        "componentCommentSource",
        "contexts",
        "customElementTag",
        "customElement",
        "cssParts",
        "cssProperties",
      ]),
    );
  });

  test("documents the object-form customElement config and CSS parts/properties", () => {
    const schema = readJson("schema/component-api.schema.json");
    const defs = objectProperty(schema, "$defs");

    const customElementProperties = objectProperty(objectProperty(defs, "customElement"), "properties");
    expect(Object.keys(customElementProperties)).toEqual(expect.arrayContaining(["tag", "shadow", "props", "extend"]));

    const propConfigProperties = objectProperty(objectProperty(defs, "customElementPropConfig"), "properties");
    expect(Object.keys(propConfigProperties)).toEqual(expect.arrayContaining(["attribute", "reflect", "type"]));

    expect(stringArrayProperty(objectProperty(defs, "cssPart"), "required")).toEqual(["name"]);
    expect(stringArrayProperty(objectProperty(defs, "cssProperty"), "required")).toEqual(["name"]);
  });

  test("documents the optional entry exports collection", () => {
    const schema = readJson("schema/component-api.schema.json");
    const properties = objectProperty(schema, "properties");
    const defs = objectProperty(schema, "$defs");

    // Optional: not part of the required root keys so default output is unchanged.
    expect(stringArrayProperty(schema, "required")).not.toContain("exports");
    expect(Object.keys(properties)).toEqual(expect.arrayContaining(["totalExports", "exports"]));
    expect(objectProperty(properties, "exports")).toMatchObject({
      type: "array",
      items: { $ref: "#/$defs/entryExport" },
    });

    const entryExportProperties = objectProperty(objectProperty(defs, "entryExport"), "properties");
    expect(Object.keys(entryExportProperties)).toEqual(
      expect.arrayContaining([
        "name",
        "kind",
        "type",
        "value",
        "description",
        "deprecated",
        "tags",
        "source",
        "isTypeOnly",
      ]),
    );
    expect(objectProperty(entryExportProperties, "deprecated")).toMatchObject({ $ref: "#/$defs/deprecated" });
    expect(objectProperty(entryExportProperties, "tags")).toMatchObject({ items: { $ref: "#/$defs/jsdocTag" } });
    expect(objectProperty(entryExportProperties, "kind")).toMatchObject({
      enum: ["const", "let", "var", "function", "class", "type", "interface", "enum"],
    });
    expect(stringArrayProperty(objectProperty(defs, "entryExport"), "required")).toEqual([
      "name",
      "kind",
      "isTypeOnly",
    ]);
  });

  test("typedefs and contexts carry a source range like other component metadata", () => {
    const schema = readJson("schema/component-api.schema.json");
    const defs = objectProperty(schema, "$defs");

    for (const def of ["typedef", "context"]) {
      const properties = objectProperty(objectProperty(defs, def), "properties");
      expect(objectProperty(properties, "source")).toMatchObject({ $ref: "#/$defs/sourceRange" });
    }
  });

  test("covers recent prop metadata fields", () => {
    const schema = readJson("schema/component-api.schema.json");
    const defs = objectProperty(schema, "$defs");
    const propProperties = objectProperty(objectProperty(defs, "prop"), "properties");

    expect(Object.keys(propProperties)).toEqual(
      expect.arrayContaining(["typeSource", "localName", "bindable", "defaultValue", "tags", "source"]),
    );
    expect(objectProperty(propProperties, "typeSource")).toMatchObject({
      enum: ["typescript", "jsdoc", "default", "inferred", "unknown"],
    });
    expect(objectProperty(propProperties, "bindable")).toMatchObject({ const: true });
    expect(objectProperty(propProperties, "defaultValue")).toMatchObject({ $ref: "#/$defs/defaultValue" });
    expect(objectProperty(propProperties, "tags")).toMatchObject({ items: { $ref: "#/$defs/jsdocTag" } });
  });

  test("surfaces IDE-facing tags on props and both event variants", () => {
    const schema = readJson("schema/component-api.schema.json");
    const defs = objectProperty(schema, "$defs");

    for (const def of ["prop", "dispatchedEvent", "forwardedEvent"]) {
      const properties = objectProperty(objectProperty(defs, def), "properties");
      expect(objectProperty(properties, "tags")).toMatchObject({
        type: "array",
        items: { $ref: "#/$defs/jsdocTag" },
      });
    }

    expect(objectProperty(defs, "jsdocTag")).toMatchObject({
      required: ["name", "body"],
    });
  });

  test("documents @deprecated across props, slots, and events", () => {
    const schema = readJson("schema/component-api.schema.json");
    const defs = objectProperty(schema, "$defs");

    expect(objectProperty(defs, "deprecated")).toMatchObject({
      oneOf: [{ type: "string" }, { const: true }],
    });

    for (const def of ["prop", "slot", "dispatchedEvent", "forwardedEvent"]) {
      const properties = objectProperty(objectProperty(defs, def), "properties");
      expect(objectProperty(properties, "deprecated")).toMatchObject({ $ref: "#/$defs/deprecated" });
    }
  });
});

async function buildFixtureComponents(): Promise<ComponentDocs> {
  const fixturesRoot = path.join(root, "tests", "fixtures");
  const parser = new ComponentParser();
  const components: ComponentDocs = new Map();

  for await (const file of new Glob("**/input.svelte").scan(fixturesRoot)) {
    const normalizedFile = file.replace(/\\/g, "/");
    const dir = normalizedFile.slice(0, normalizedFile.length - "/input.svelte".length);

    const filePath = path.join(fixturesRoot, normalizedFile);
    const source = readFileSync(filePath, "utf-8");
    const parsed = parser.parseSvelteComponent(source, { filePath, moduleName: dir });
    components.set(dir, { ...parsed, moduleName: dir, filePath: asNormalizedPath(filePath) });
  }

  return components;
}

describe("component API JSON schema validates real emitted output", () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  const schema = readJson("schema/component-api.schema.json");
  const validate = ajv.compile(schema);

  function expectValid(document: unknown) {
    if (!validate(document)) {
      throw new Error(`Schema validation failed:\n${ajv.errorsText(validate.errors, { separator: "\n" })}`);
    }
  }

  test("validates the combined document for every fixture", async () => {
    const components = await buildFixtureComponents();
    expect(components.size).toBeGreaterThan(0);

    const document = buildComponentApiDocument(components);
    expectValid(document);
  });

  test("validates the document when entry-barrel exports are included", async () => {
    const components = await buildFixtureComponents();
    const entryExports = await parseEntryExports(path.join(root, "tests", "fixtures-entry-exports", "index.ts"));

    const document = buildComponentApiDocument(components, { entryExports });
    expect(document.exports).toBeDefined();
    expectValid(document);
  });

  test("validates the committed svelte5-vite e2e COMPONENT_API.json", () => {
    const api = readJson("tests/e2e/svelte5-vite/COMPONENT_API.json");
    expectValid(api);
  });

  test("validates the document with jsonOptions.source: false, and strips every source range", async () => {
    const components = await buildFixtureComponents();

    const rendered = renderJsonDocument(components, { inputDir: root, source: false });
    const document = JSON.parse(rendered) as JsonObject;
    expectValid(document);

    for (const component of arrayProperty(document, "components")) {
      expect(JSON.stringify(component)).not.toContain('"source"');
      expect(JSON.stringify(component)).not.toContain('"componentCommentSource"');
    }
  });

  test("validates the committed carbon e2e COMPONENT_API.json", () => {
    expectValid(readJson("tests/e2e/carbon/COMPONENT_API.json"));
  });
});
