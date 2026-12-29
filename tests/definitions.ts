import { asNormalizedPath } from "../src/brands";
import ComponentParser from "../src/ComponentParser";
import { writeTsDefinition } from "../src/writer/writer-ts-definitions-core";
import { typeErrors } from "./typescript";

export const FIXTURE_FILE = { moduleName: "Fixture", filePath: asNormalizedPath("./Fixture.svelte") };

const FORMATS = ["class", "component"] as const;

/** Type errors in each component's generated `.d.ts`, in both formats. `files` are modules they import. */
export function definitionErrors(sources: string[], files: Record<string, string> = {}): string[][] {
  const parser = new ComponentParser();
  const results: string[][] = sources.map(() => []);
  const modules = { ...files };
  for (const [i, source] of sources.entries()) {
    try {
      const component = { ...parser.parseSvelteComponent(source, FIXTURE_FILE), ...FIXTURE_FILE };
      for (const format of FORMATS) modules[`${format}${i}.d.ts`] = writeTsDefinition(component, { format });
    } catch (error) {
      results[i].push(String(error));
    }
  }
  for (const [key, message] of typeErrors(modules)) {
    const [, i] = key.match(MODULE_INDEX_REGEX) ?? [];
    if (i !== undefined) results[Number(i)].push(`${key} ${message}`);
  }
  return results;
}

const MODULE_INDEX_REGEX = /^[a-z-]+(\d+)(?:\.d)?\.ts:/;
