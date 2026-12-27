import { resolvePropTypeAndDocs } from "../src/parser/prop-shared";

const base = { initializerIsFunction: false, isFunctionDeclaration: false };
const functionDeclaration = { initializerIsFunction: true, isFunctionDeclaration: true, typeSeed: "() => any" };

describe("resolvePropTypeAndDocs: type precedence", () => {
  test.each<[string, Parameters<typeof resolvePropTypeAndDocs>[0], string, string]>([
    [
      "explicit TypeScript type beats JSDoc, resolved, and inferred types",
      { ...base, explicitType: "string", jsdocType: "number", resolvedType: "boolean", typeSeed: "object" },
      "string",
      "typescript",
    ],
    [
      "JSDoc type beats resolved and inferred types when there is no explicit type",
      { ...base, jsdocType: "number", resolvedType: "boolean", typeSeed: "object" },
      "number",
      "jsdoc",
    ],
    [
      "a resolved (identifier default JSDoc) type beats a bare inferred type",
      { ...base, resolvedType: "boolean", typeSeed: "object", inferredTypeForSource: "object" },
      "boolean",
      "jsdoc",
    ],
    [
      "falls back to the inferred initializer type when nothing else applies",
      { ...base, typeSeed: "object", inferredTypeForSource: "object" },
      "object",
      "default",
    ],
    [
      "a bare `export function` with no JSDoc @type keeps its () => any placeholder",
      functionDeclaration,
      "() => any",
      "inferred",
    ],
    [
      "a bare `export function` builds its signature from @param/@returns when there is no @type",
      { ...functionDeclaration, jsdocParams: [{ name: "x", type: "number" }], jsdocReturnType: "string" },
      "(x: number) => string",
      "jsdoc",
    ],
    [
      "a bare `export function` with @returns but no @param becomes a zero-arg signature",
      { ...functionDeclaration, jsdocReturnType: "string" },
      "() => string",
      "jsdoc",
    ],
    [
      "an explicit @type on a function declaration overrides the () => any placeholder outright",
      { ...functionDeclaration, jsdocType: "(x: number) => void", jsdocReturnType: "string" },
      "(x: number) => void",
      "jsdoc",
    ],
  ])("%s", (_title, input, type, typeSource) => {
    expect(resolvePropTypeAndDocs(input)).toMatchObject({ type, typeSource });
  });
});

describe("resolvePropTypeAndDocs: description/params/returnType merging", () => {
  test("JSDoc description wins over the resolved (identifier default) description", () => {
    const result = resolvePropTypeAndDocs({
      ...base,
      jsdocDescription: "from jsdoc",
      resolvedDescription: "from resolved",
    });
    expect(result.description).toBe("from jsdoc");
  });

  test("falls back to the resolved description when there is no JSDoc description", () => {
    const result = resolvePropTypeAndDocs({
      ...base,
      resolvedDescription: "from resolved",
    });
    expect(result.description).toBe("from resolved");
  });

  test("falls back to a matching @typedef's own description when typedefs are provided", () => {
    const result = resolvePropTypeAndDocs({
      ...base,
      explicitType: "MyCallback",
      typedefs: new Map([["MyCallback", { description: "typedef description" }]]),
    });
    expect(result.description).toBe("typedef description");
  });

  test("JSDoc params/returnType win over resolved params/returnType", () => {
    const result = resolvePropTypeAndDocs({
      ...base,
      jsdocParams: [{ name: "a", type: "string" }],
      jsdocReturnType: "void",
      resolvedParams: [{ name: "b", type: "number" }],
      resolvedReturnType: "boolean",
    });
    expect(result.params).toEqual([{ name: "a", type: "string" }]);
    expect(result.returnType).toBe("void");
  });
});

describe("resolvePropTypeAndDocs: isFunction", () => {
  test.each<[string, Partial<Parameters<typeof resolvePropTypeAndDocs>[0]>, boolean]>([
    ["an arrow/function-expression initializer", { initializerIsFunction: true }, true],
    ["a bare `export function` declaration", { isFunctionDeclaration: true }, true],
    ["an explicit function-shaped type", { explicitType: "() => void" }, true],
    ["JSDoc @param without a function-shaped type", { jsdocParams: [{ name: "x", type: "number" }] }, true],
    ["JSDoc @returns without a function-shaped type", { jsdocReturnType: "void" }, true],
    ["a non-function type", { explicitType: "string" }, false],
  ])("%s", (_title, input, isFunction) => {
    expect(resolvePropTypeAndDocs({ ...base, ...input }).isFunction).toBe(isFunction);
  });
});
