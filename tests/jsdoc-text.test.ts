import ComponentParser from "../src/ComponentParser";

/** Every kind of text a JSDoc comment holds, and how it's written. */
const TAGS: Record<string, (text: string) => string> = {
  "a description": (text) => `${text}\n@type {string}`,
  "@default": (text) => `@default ${text}`,
  "@deprecated": (text) => `@deprecated ${text}`,
  "@since": (text) => `@since ${text}`,
  "@example": (text) => `@example ${text}`,
  "@event": (text) => `@event {{ id: string }} save ${text}`,
  "@event without a type": (text) => `@event open - ${text}`,
  "@slot": (text) => `@slot {{ item: string }} row - ${text}`,
  "@snippet": (text) => `@snippet {{ item: string }} cell - ${text}`,
  "@typedef": (text) => `@typedef {{ a: string }} Item ${text}`,
  "@typedef with @property": (text) => `@typedef {object} Entry\n@property {string} id - ${text}`,
  "@callback": (text) => `${text}\n@callback OnPick\n@param {string} id`,
  "@event with @property": (text) => `@event {object} move\n@property {string} to - ${text}`,
};

/** Text that past bugs cut short, joined to the wrong tag, or dropped. */
const TEXTS: Record<string, string> = {
  plain: "Alpha beta omega",
  "with a dash": "Alpha well-known - beta omega",
  "with braces": "Alpha {beta} omega",
  "with an inline tag": "Alpha {@link https://a.b|beta} omega",
  "with quotes": `Alpha "beta" 'gamma' \`delta\` omega`,
  "with a pipe": "Alpha a | b omega",
  "on two lines": "Alpha beta\ngamma omega",
  "in two paragraphs": "Alpha beta\n\ngamma omega",
  "as a list": "Alpha beta:\n- gamma\n- omega",
  "in a code fence": "Alpha:\n```js\n// @ts-expect-error\nbeta(); // gamma\n```\nomega",
};

const WHITESPACE_REGEX = /\s+/;
const LAYOUT_REGEX = /[\s*]+/g;

const parser = new ComponentParser();

const block = (lines: string[]) => `/**\n${lines.join("\n").replace(/^/gm, " * ")}\n */`;

/** Every string in the component's API that holds part of `text`, keyed by where it is. */
function textsIn(comments: string[], text: string) {
  const source = `<script>\n${comments.join("\n")}\nexport let value = "a";\n</script>\n\n<slot name="row" item="a" />\n`;
  const api = parser.parseSvelteComponent(source, { moduleName: "X", filePath: "X.svelte" });
  const found: Record<string, string> = {};
  const words = text.split(WHITESPACE_REGEX);
  const visit = (value: unknown, at: string) => {
    if (typeof value === "string") {
      if (value.includes(words[0]) || value.includes(words.at(-1) ?? "")) found[at] = value;
    } else if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        const name = entry && typeof entry === "object" && "name" in entry ? `[${entry.name}]` : key;
        if (key !== "diagnostics") visit(entry, `${at}.${name}`);
      }
    }
  };
  visit(api, "");
  return found;
}

const squash = (text: string) => text.replace(LAYOUT_REGEX, " ");

describe.each(Object.keys(TAGS))("the text of %s", (tag) => {
  test.each(Object.keys(TEXTS))("is kept whole when it's %s", (kind) => {
    // Unindented text below an event's `@property` describes the event.
    const written = tag === "@event with @property" ? TEXTS[kind].replaceAll("\n", "\n  ") : TEXTS[kind];
    const texts = Object.values(textsIn([block([TAGS[tag](written)])], TEXTS[kind]));
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(squash(text)).toContain(squash(TEXTS[kind]));
  });

  test.each(Object.keys(TAGS).filter((other) => other !== tag))("isn't changed by a neighboring %s", (other) => {
    const text = "Alpha beta omega";
    const own = TAGS[tag](text);
    const neighbor = TAGS[other]("Neighbor");
    const alone = textsIn([block([own])], text);
    expect(textsIn([block([neighbor]), block([own])], text)).toEqual(alone);
    // In one block, a tag like `@since` moves to the item it now follows, but its text stays as written.
    if (tag !== "a description" && tag !== "@callback" && other !== "a description" && other !== "@callback") {
      expect(Object.values(textsIn([block([own, neighbor])], text))).toEqual(Object.values(alone));
      // Below a slot, `@deprecated` is dropped with a `jsdoc-tag-dropped` warning.
      const isDropped = tag === "@deprecated" && (other === "@slot" || other === "@snippet");
      const below = Object.values(textsIn([block([neighbor, own])], text));
      expect(below).toEqual(isDropped ? [] : Object.values(alone));
    }
  });
});
