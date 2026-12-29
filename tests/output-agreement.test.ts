// @reads tests/fixtures/**
import path from "node:path";
import { Glob } from "bun";
import { asNormalizedPath } from "../src/brands";
import ComponentParser from "../src/ComponentParser";
import { buildComponentApiDocument } from "../src/writer/document-model";
import { writeMarkdownCore } from "../src/writer/writer-markdown-core";
import { writeTsDefinition } from "../src/writer/writer-ts-definitions-core";

const FIXTURES = path.join(import.meta.dir, "fixtures");
const TAG_REGEX = /<\/?[a-z][^<>]*>/g;
const HREF_REGEX = /href="#([^"]*)"/g;
const ID_REGEX = /\sid="([^"]*)"/g;
const ROW_REGEX = /<tr>.*?<\/tr>/gs;
const CELL_REGEX = /<t[hd]\b/g;
const TABLE_REGEX = /<table>.*?<\/table>/gs;
/** Each writer picks its own line breaks, comment gutters, separators and parentheses. */
const LAYOUT_REGEX = /[\s*;,()`\\]+/g;
/** Shown as no props, as no detail, and as a class declaration. */
const IMPLIED_TYPE_REGEX = /^Record<string, never>$|^null$|^typeof /;
const CODE_FENCE_REGEX = /```\w*/g;

/** A function type and a function's declaration (`(a: T) => R`, `f(a: T): R`) read the same. */
const layoutFree = (text: string) => text.replace(CODE_FENCE_REGEX, "").replaceAll("=>", ":").replace(LAYOUT_REGEX, "");
const renderedText = (html: string) =>
  html
    .replace(TAG_REGEX, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

const parser = new ComponentParser();

async function readFixture(fixture: string) {
  const source = await Bun.file(path.join(FIXTURES, fixture, "input.svelte")).text();
  const filePath = asNormalizedPath(`./${fixture}.svelte`);
  const parsed = parser.parseSvelteComponent(source, { moduleName: "Fixture", filePath });
  const components = new Map([["Fixture", { ...parsed, moduleName: "Fixture", filePath }]]);
  const [component] = buildComponentApiDocument(components).components;
  return { component, html: Bun.markdown.html(writeMarkdownCore(components), { headings: true, tables: true }) };
}

const fixtures = [...new Glob("*/input.svelte").scanSync(FIXTURES)].map((file) => path.dirname(file)).sort();

/** The `.d.ts` refers to the generic interface; the JSON writes out its type arguments. */
const GENERIC_INTERFACES = /^runes-generic-interface-type-args/;

describe.each(fixtures)("%s", (fixture) => {
  test.skipIf(GENERIC_INTERFACES.test(fixture))("every output says what the JSON says", async () => {
    const { component, html } = await readFixture(fixture);
    const outputs = {
      class: layoutFree(writeTsDefinition(component, { format: "class" })),
      component: layoutFree(writeTsDefinition(component, { format: "component" })),
      markdown: layoutFree(renderedText(html)),
    };
    // The component format types a slot as a snippet prop, which a prop of the same name replaces.
    const slots = component.slots.filter((slot) => component.props.every((prop) => prop.name !== slot.name));
    const items = [...component.props, ...component.moduleExports, ...slots, ...component.events];
    const facts = items.flatMap((item) => [
      item.name,
      item.description,
      typeof item.deprecated === "string" ? item.deprecated : undefined,
      "type" in item && "kind" in item ? item.type : undefined,
      "slot_props" in item ? item.slot_props : undefined,
      "detail" in item ? item.detail : undefined,
      ...(item.tags ?? []).map((tag) => tag.body),
    ]);
    const missing = Object.entries(outputs).flatMap(([output, text]) =>
      facts
        .filter((fact) => fact && !IMPLIED_TYPE_REGEX.test(fact) && !text.includes(layoutFree(fact)))
        .map((fact) => `${output}: ${fact}`),
    );
    expect(missing).toEqual([]);
  });

  test("Markdown tables and links hold together", async () => {
    const { html } = await readFixture(fixture);
    for (const [table] of html.matchAll(TABLE_REGEX)) {
      const cells = [...table.matchAll(ROW_REGEX)].map(([row]) => row.match(CELL_REGEX)?.length);
      expect(new Set(cells).size).toBe(1);
    }
    const ids = [...html.matchAll(ID_REGEX)].map(([, id]) => id);
    for (const [, target] of html.matchAll(HREF_REGEX)) expect(ids).toContain(target);
  });
});
