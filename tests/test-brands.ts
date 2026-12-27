import { asNormalizedPath, asRelativeSourcePath } from "../src/brands";
import type { ParsedExports } from "../src/parse-exports";
import type { ComponentDocApi, ComponentDocs } from "../src/plugin";

export function mockParsedExport(
  source: string,
  options?: { default?: boolean; mixed?: boolean; star?: boolean; imported?: string },
) {
  return {
    source: asRelativeSourcePath(source),
    default: options?.default ?? false,
    ...(options?.mixed ? { mixed: true } : {}),
    ...(options?.star ? { star: true as const } : {}),
    ...(options?.imported === undefined ? {} : { imported: options.imported }),
  } satisfies ParsedExports[string];
}

export function mockComponentDocApi(
  moduleName: string,
  filePath: string,
  overrides?: Partial<ComponentDocApi>,
): ComponentDocApi {
  return {
    moduleName,
    filePath: asNormalizedPath(filePath),
    syntaxMode: "legacy",
    props: [],
    moduleExports: [],
    slots: [],
    events: [],
    typedefs: [],
    generics: null,
    rest_props: undefined,
    ...overrides,
  };
}

export function makeProp(
  name: string,
  overrides?: Partial<ComponentDocApi["props"][number]>,
): ComponentDocApi["props"][number] {
  return {
    name,
    kind: "let",
    constant: false,
    isFunction: false,
    isFunctionDeclaration: false,
    isRequired: false,
    reactive: false,
    ...overrides,
  };
}

export function byModuleName(components: ComponentDocs, moduleName: string): ComponentDocApi | undefined {
  return Array.from(components.values()).find((component) => component.moduleName === moduleName);
}
