import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { asNormalizedPath } from "../src/brands";
import ComponentParser from "../src/ComponentParser";
import type { ComponentDocs } from "../src/plugin";
import { type AppendType, MarkdownDocument } from "../src/writer/markdown-document";
import { formatDescriptionWithTags } from "../src/writer/markdown-format-utils";
import writeMarkdown from "../src/writer/writer-markdown";
import { writeMarkdownCore } from "../src/writer/writer-markdown-core";
import { makeProp, mockComponentDocApi } from "./test-brands";

const render = (name: string, overrides: Parameters<typeof mockComponentDocApi>[2]) =>
  writeMarkdownCore(new Map([[name, mockComponentDocApi(name, `${name}.svelte`, overrides)]]));

describe("MarkdownDocument", () => {
  test("inserts table-of-contents headings verbatim, even ones that look like replacement patterns", () => {
    const document = new MarkdownDocument({});
    document.append("h1", "Index");
    document.append("h2", "Components").tableOfContents();
    document.append("h2", "Price $& Co");
    document.append("h2", "Say $' and $` and $1");

    const output = document.end();
    expect(output).toContain("- [Price $& Co](#price--co)");
    expect(output).toContain("- [Say $' and $` and $1](#say--and--and-1)");
    expect(output).not.toContain("__TOC__");
  });

  test("does not scan for a table of contents when none was requested", () => {
    const document = new MarkdownDocument({});
    document.append("h1", "Index");
    document.append("h2", "Components");
    expect(document.end()).toBe("# Index\n\n## Components\n\n");
  });

  test("basic functionality", () => {
    const types: AppendType[] = [];
    const document = new MarkdownDocument({
      onAppend: (type) => types.push(type),
    });

    document.append("h1", "Component Index");
    document.append("h2", "Components").tableOfContents();
    document.append("divider");

    expect(document.end()).toEqual("# Component Index\n\n## Components\n\n\n\n---\n\n");

    document.append("raw", "> Quote");
    document.append("p", "Text");

    expect(document.end()).toEqual("# Component Index\n\n## Components\n\n\n\n---\n\n> QuoteText\n\n");
    expect(types).toEqual(["h1", "h2", "divider", "raw", "p"]);
  });

  test("quote formatting", () => {
    const document = new MarkdownDocument({});

    document.append("quote", "This is a quote");
    document.append("p", "This is a paragraph");
    document.append("quote", "Multi\nline\nquote");

    const output = document.end();
    expect(output).toEqual("> This is a quote\n\nThis is a paragraph\n\n> Multi\nline\nquote\n\n");
  });

  test("onAppend callback receives correct arguments", () => {
    let lastType: AppendType | undefined;
    let lastDocument: MarkdownDocument | undefined;

    const document = new MarkdownDocument({
      onAppend: (type, doc) => {
        lastType = type;
        lastDocument = doc;
      },
    });

    document.append("h1", "Title");

    expect(lastType).toBe("h1");
    expect(lastDocument).toBe(document);
  });

  test("props table includes binding metadata", () => {
    const output = render("Example", {
      props: [
        makeProp("size", { description: "Current value.", binding: "readonly" }),
        makeProp("open", { description: "Shared state.", reactive: true, binding: "writable" }),
        makeProp("label", { description: "Label text." }),
      ],
    });

    expect(output).toMatchSnapshot();
  });

  test("module exports table shows a re-export's source", () => {
    const reExport = {
      kind: "re-export" as const,
      constant: false,
      isFunction: false,
      isFunctionDeclaration: false,
      isRequired: false,
      reactive: false,
    };
    const output = render("Tree", {
      moduleExports: [
        { ...reExport, name: "toHierarchy", reExport: { from: "./to-hierarchy.js", imported: "toHierarchy" } },
        { ...reExport, name: "Initials", reExport: { from: "./initials.js", imported: "default" } },
        { ...reExport, name: "*", reExport: { from: "./other.js", imported: "*" } },
      ],
    });

    expect(output).toContain(
      '| toHierarchy | <code>re-export</code> | <code>typeof import("./to-hierarchy.js").toHierarchy</code> | -- |',
    );
    expect(output).toContain(
      '| Initials | <code>re-export</code> | <code>typeof import("./initials.js").default</code> | -- |',
    );
    expect(output).toContain('| * | <code>re-export</code> | <code>typeof import("./other.js")</code> | -- |');
  });

  test("slots table renders descriptions and pass-through tags", () => {
    const output = render("Example", {
      slots: [
        {
          name: null,
          default: true,
          slot_props: "{ prop: number }",
          description: "Default content.\nSpans two lines.",
          tags: [
            { name: "deprecated", body: "Prefer the `body` slot." },
            { name: "since", body: "1.2.0" },
          ],
        },
        {
          name: "title",
          default: false,
          slot_props: "{}",
          description: "Heading content.",
          tags: [{ name: "example", body: "<Example>Hi</Example>" }],
        },
        {
          name: "footer",
          default: false,
          slot_props: "Record<string, never>",
        },
      ],
    });

    expect(output).toMatchSnapshot();
  });

  test("props and events tables render pass-through tags like slots do", () => {
    const output = render("Example", {
      props: [makeProp("size", { description: "Current value.", tags: [{ name: "since", body: "1.2.0" }] })],
      events: [
        {
          type: "dispatched",
          name: "change",
          description: "Fires on change.",
          tags: [{ name: "example", body: "on:change={handleChange}" }],
        },
        {
          type: "dispatched",
          name: "select",
          detail: "{\n  a: string;\n  b: number;\n}",
        },
      ],
    });

    expect(output).toContain("| size | No | <code>let</code> | No | -- | -- | -- | Current value.<br />@since 1.2.0 |");
    expect(output).toContain("| change | dispatched | -- | Fires on change.<br />@example on:change={handleChange} |");
    expect(output).toContain("| select | dispatched | <code>{ a: string; b: number; }</code> | -- |");
  });

  test("rewrites {@link} to a Markdown link in prop and slot descriptions", () => {
    const output = render("Example", {
      props: [
        makeProp("width", { description: "The width in pixels. See {@link https://example.com/width|width docs}." }),
        makeProp("height", { description: "See {@link https://example.com/height}." }),
      ],
    });

    expect(output).toContain("See [width docs](https://example.com/width).");
    expect(output).toContain("See [https://example.com/height](https://example.com/height).");
  });

  test("defines the component's type parameters for generic components", () => {
    const output = render("DataTable", {
      syntaxMode: "runes",
      props: [makeProp("rows", { type: "ReadonlyArray<Row>", isRequired: true })],
      generics: ["Row", "Row extends DataTableRow = DataTableRow"],
    });

    expect(output).toMatchSnapshot();
  });

  test("badges deprecated props, events, and slots", () => {
    const output = render("Example", {
      props: [
        makeProp("label", { description: "Label text.", deprecated: "Use `text` instead." }),
        makeProp("id", { deprecated: true }),
      ],
      slots: [
        {
          name: "badge",
          default: false,
          deprecated: "Render the badge inline instead.",
        },
      ],
      events: [
        {
          type: "dispatched",
          name: "change",
          description: "Fires on change.",
          deprecated: "Listen for `input` instead.",
        },
      ],
    });

    // Deprecated entries are struck through and badged with the message.
    expect(output).toContain(
      "| <s>label</s><br />**Deprecated**: Use `text` instead. | No | <code>let</code> | No | -- | -- | -- | Label text. |",
    );
    // A bare `@deprecated` (no message) still badges, without a trailing message.
    expect(output).toContain("| <s>id</s><br />**Deprecated** | No | <code>let</code> | No | -- | -- | -- | -- |");
    expect(output).toContain("| <s>badge</s><br />**Deprecated**: Render the badge inline instead. | No |");
    expect(output).toContain(
      "| <s>change</s><br />**Deprecated**: Listen for `input` instead. | dispatched | -- | Fires on change. |",
    );
  });

  test("escapes pipes in prop descriptions so they don't break the table", () => {
    const output = render("Example", {
      props: [makeProp("mode", { description: 'Use "a | b" syntax.' })],
    });

    expect(output).toContain('Use "a &#124; b" syntax.');
  });

  test("TOC anchors match GitHub's heading slugger, including duplicate suffixes", () => {
    const document = new MarkdownDocument({});
    document.tableOfContents();
    document.append("h2", "Button (legacy) v2");
    document.append("h2", "Button (legacy) v2");
    document.append("h2", "Button (legacy) v2");
    document.append("h2", "Größe & `Einheit`");

    const output = document.end();
    expect(output).toContain("(#größe--einheit)");
    expect(output).toContain("- [Button (legacy) v2](#button-legacy-v2)\n");
    expect(output).toContain("- [Button (legacy) v2](#button-legacy-v2-1)");
    expect(output).toContain("- [Button (legacy) v2](#button-legacy-v2-2)");
  });

  test("TOC anchors count the headings the TOC doesn't list", () => {
    const components: ComponentDocs = new Map(
      ["Alpha", "Slots"].map((name) => [name, mockComponentDocApi(name, `${name}.svelte`)]),
    );
    expect(writeMarkdownCore(components)).toContain("- [`Slots`](#slots-1)");
  });

  test("prop table keeps reactive props first, constants last, declaration order otherwise", () => {
    const output = render("Example", {
      props: [
        makeProp("constantOne", { constant: true }),
        makeProp("regularOne"),
        makeProp("reactiveOne", { reactive: true }),
        makeProp("regularTwo"),
        makeProp("reactiveTwo", { reactive: true }),
        makeProp("constantTwo", { constant: true }),
      ],
    });

    const names = ["reactiveOne", "reactiveTwo", "regularOne", "regularTwo", "constantOne", "constantTwo"];
    const positions = names.map((name) => output.indexOf(`| ${name} |`));
    expect(positions.every((position) => position !== -1)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  test("default value column shows the text of logical and conditional initializers", () => {
    const source = `
      <script>
        let defaultSize = "md";
        let compact = false;
        export let size = defaultSize ?? "md";
        export let label = compact
          ? "short"
          : "More";
      </script>
    `;
    const parsed = new ComponentParser().parseSvelteComponent(source, {
      moduleName: "Example",
      filePath: "Example.svelte",
    });
    const output = writeMarkdownCore(
      new Map([["Example", { filePath: asNormalizedPath("Example.svelte"), moduleName: "Example", ...parsed }]]),
    );

    expect(output).toContain(
      '| size | No | <code>let</code> | No | -- | <code>string</code> | <code>defaultSize ?? "md"</code> |',
    );
    expect(output).toContain(
      '| label | No | <code>let</code> | No | -- | <code>string</code> | <code>compact ? "short" : "More"</code> |',
    );
  });

  test("renders CSS Parts and CSS Custom Properties tables", () => {
    const output = render("Card", {
      cssParts: [{ name: "header", description: "Styles the header region." }],
      cssProperties: [
        { name: "--card-background", type: "Color", default: "white", description: "Card background." },
        { name: "--card-border-color", description: "Card border color." },
      ],
    });

    expect(output).toContain("### CSS Parts");
    expect(output).toContain("| Part name | Description |");
    expect(output).toContain("| header | Styles the header region. |");
    expect(output).toContain("### CSS Custom Properties");
    expect(output).toContain("| Property name | Type | Default value | Description |");
    expect(output).toContain("| --card-background | <code>Color</code> | <code>white</code> | Card background. |");
    expect(output).toContain("| --card-border-color | -- | -- | Card border color. |");
  });

  test('renders a Module exports table for `<script context="module">` exports', () => {
    const output = render("Example", {
      moduleExports: [
        makeProp("VERSION", { kind: "const", constant: true, type: "string", description: "Package version." }),
        makeProp("reset", {
          kind: "function",
          isFunction: true,
          isFunctionDeclaration: true,
          description: "Resets shared state.",
        }),
      ],
    });

    expect(output).toContain("### Module exports");
    expect(output).toContain("| Name | Kind | Type | Description |");
    expect(output).toContain("| VERSION | <code>const</code> | <code>string</code> | Package version. |");
    expect(output).toContain("| reset | <code>function</code> | -- | Resets shared state. |");
  });

  test("renders a members table for a class module export, once per class", () => {
    const store = {
      name: "Store",
      kind: "class" as const,
      constant: false,
      type: "typeof Store",
      typeParameters: "T",
      description: "Holds a value.",
      members: [
        { kind: "constructor" as const, name: "constructor", params: [{ name: "initial", type: "T" }] },
        { kind: "property" as const, name: "value", type: "T", description: "Current value." },
        {
          kind: "method" as const,
          name: "create",
          static: true as const,
          typeParameters: "U",
          params: [{ name: "value", type: "U" }],
          returnType: "Store<U>",
          deprecated: "Use `new Store` instead." as const,
        },
      ],
      isFunction: false,
      isFunctionDeclaration: false,
      isRequired: false,
      reactive: false,
    };
    const output = render("Example", {
      moduleExports: [store, { ...store, name: "Alias", localName: "Store" }],
    });

    expect(output).toContain("| Store | <code>class</code> | <code>typeof Store</code> | Holds a value. |");
    expect(output).toContain("| Alias | <code>class</code> | <code>typeof Store</code> | Holds a value. |");
    expect(output.match(/#### `Store` members/g)).toHaveLength(1);
    expect(output).toContain("| Member | Signature | Description |");
    expect(output).toContain("| constructor | <code>constructor(initial: T)</code> | -- |");
    expect(output).toContain("| value | <code>value: T</code> | Current value. |");
    expect(output).toContain(
      "| <s>create</s><br />**Deprecated**: Use `new Store` instead. | <code>static create&lt;U>(value: U): Store&lt;U></code> | -- |",
    );
  });

  test("lists a class's extends and implements clauses above its members", () => {
    const store = makeProp("Store", {
      kind: "class" as const,
      type: "typeof Store",
      extends: "Base<T>",
      implements: ["Disposable", "Named"],
      members: [{ kind: "method" as const, name: "dispose", params: [], returnType: "void" }],
    });
    const empty = { ...store, name: "Empty", type: "typeof Empty", implements: undefined, members: [] };
    const output = render("Example", {
      moduleExports: [store, empty],
    });

    expect(output).toContain(
      "#### `Store` members\n\nExtends <code>Base&lt;T></code>. Implements <code>Disposable</code>, <code>Named</code>.",
    );
    // A class with no members of its own still shows what it extends.
    expect(output).toContain("#### `Empty` members\n\nExtends <code>Base&lt;T></code>.");
  });

  test("marks const and function-declaration props as accessor kind in the props table", () => {
    const output = render("Example", {
      syntaxMode: "runes",
      props: [
        makeProp("count", { kind: "const", constant: true }),
        makeProp("focus", { kind: "function", isFunction: true, isFunctionDeclaration: true }),
        makeProp("label"),
      ],
    });

    expect(output).toContain("| count | No | <code>accessor</code> |");
    expect(output).toContain("| focus | No | <code>accessor</code> |");
    expect(output).toContain("| label | No | <code>let</code> |");
  });

  describe("markdownOptions.outDir", () => {
    test("writes one file per component plus an index README.md with links", async () => {
      const tempDir = await mkdtemp(path.join(process.cwd(), ".tmp-sveld-md-outdir-"));
      const components: ComponentDocs = new Map([
        ["Alert", mockComponentDocApi("Alert", "Alert.svelte")],
        ["Button", mockComponentDocApi("Button", "Button.svelte")],
      ]);

      try {
        await writeMarkdown(components, { outFile: "unused.md", outDir: tempDir });

        expect(existsSync(path.join(tempDir, "README.md"))).toBe(true);
        expect(existsSync(path.join(tempDir, "Alert.md"))).toBe(true);
        expect(existsSync(path.join(tempDir, "Button.md"))).toBe(true);

        const index = readFileSync(path.join(tempDir, "README.md"), "utf-8");
        expect(index).toContain("# Component Index");
        expect(index).toContain("- [Alert](./Alert.md)");
        expect(index).toContain("- [Button](./Button.md)");
        // Per-component sections live in their own files, not the index.
        expect(index).not.toContain("### Props");

        const alert = readFileSync(path.join(tempDir, "Alert.md"), "utf-8");
        expect(alert).toContain("## `Alert`");
        expect(alert).toContain("### Props");
        expect(alert).not.toContain("`Button`");
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    test("index README.md includes the Exports section when documentExports is on", async () => {
      const tempDir = await mkdtemp(path.join(process.cwd(), ".tmp-sveld-md-outdir-exports-"));
      const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

      try {
        await writeMarkdown(components, {
          outFile: "unused.md",
          outDir: tempDir,
          entryExports: [{ name: "VERSION", kind: "const", type: "string", isTypeOnly: false, value: '"1.0.0"' }],
        });

        const index = readFileSync(path.join(tempDir, "README.md"), "utf-8");
        expect(index).toContain("## Exports");
        expect(index).toContain("VERSION");
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    test("outFile is ignored and no combined file is written when outDir is set", async () => {
      const tempDir = await mkdtemp(path.join(process.cwd(), ".tmp-sveld-md-outdir-ignores-outfile-"));
      const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

      try {
        await writeMarkdown(components, { outFile: path.join(tempDir, "COMPONENT_INDEX.md"), outDir: tempDir });

        expect(existsSync(path.join(tempDir, "COMPONENT_INDEX.md"))).toBe(false);
        expect(existsSync(path.join(tempDir, "README.md"))).toBe(true);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});

describe("code fences in table cells", () => {
  test("prose-only text is unchanged", () => {
    expect(
      formatDescriptionWithTags("Uses `kind` | size.\n\nSecond <b>paragraph</b>.", [{ name: "since", body: "1.2.0" }]),
    ).toBe("Uses `kind` &#124; size.<br /><br />Second &lt;b&gt;paragraph&lt;/b&gt;.<br />@since 1.2.0");
    expect(formatDescriptionWithTags("Inline `code` and a\nline break.")).toBe("Inline `code` and a<br />line break.");
  });

  test("renders a fenced block in a description as <pre><code>", () => {
    expect(formatDescriptionWithTags("Renders an icon:\n```svelte\n<Icon />\n```\nThen more text.")).toBe(
      "Renders an icon:<pre><code>&lt;Icon /></code></pre>Then more text.",
    );
  });

  test("keeps the indentation of an @example fence, one <br /> per line", () => {
    const body = '```svelte\n<Button>\n  <Icon slot="icon" size={20} />\n</Button>\n```';
    expect(formatDescriptionWithTags("Specify the icon.", [{ name: "example", body }])).toBe(
      'Specify the icon.<br />@example <pre><code>&lt;Button><br />  &lt;Icon slot="icon" size={20} /><br />&lt;/Button></code></pre>',
    );
  });

  test("adds no <br /> between a closing fence and the next tag", () => {
    expect(formatDescriptionWithTags("Usage:\n```js\nrun();\n```", [{ name: "since", body: "2.0.0" }])).toBe(
      "Usage:<pre><code>run();</code></pre>@since 2.0.0",
    );
  });

  test("strips the opening fence's indentation from an indented fence", () => {
    expect(formatDescriptionWithTags("Call it:\n  ```ts\n  start();\n    step();\n  ```")).toBe(
      "Call it:<pre><code>start();<br />  step();</code></pre>",
    );
  });

  test("escapes Markdown syntax inside a fence and leaves {@link} alone", () => {
    expect(formatDescriptionWithTags("```ts\nconst a = b || c; // `x` *y* _z_ {@link Foo}\n```")).toBe(
      "<pre><code>const a = b &#124;&#124; c; // &#96;x&#96; &#42;y&#42; &#95;z&#95; {@link Foo}</code></pre>",
    );
  });

  test("supports tilde fences, longer fences and an unclosed fence", () => {
    expect(formatDescriptionWithTags("~~~\na\n~~~")).toBe("<pre><code>a</code></pre>");
    expect(formatDescriptionWithTags("````md\n```\ninner\n```\n````")).toBe(
      "<pre><code>&#96;&#96;&#96;<br />inner<br />&#96;&#96;&#96;</code></pre>",
    );
    expect(formatDescriptionWithTags("Open:\n```js\nleft();")).toBe("Open:<pre><code>left();</code></pre>");
  });

  test("renders an @example fence in the props table", () => {
    const output = writeMarkdownCore(
      new Map([
        [
          "Example",
          mockComponentDocApi("Example", "Example.svelte", {
            syntaxMode: "legacy",
            props: [
              makeProp("icon", {
                description: "The icon.",
                tags: [{ name: "example", body: "```svelte\n<Button>\n  <Icon />\n</Button>\n```" }],
              }),
            ],
          }),
        ],
      ]),
    );

    expect(output).toContain(
      "| The icon.<br />@example <pre><code>&lt;Button><br />  &lt;Icon /><br />&lt;/Button></code></pre> |\n",
    );
  });
});
