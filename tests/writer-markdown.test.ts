import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setQuiet } from "../src/logger";
import type { ComponentDocs } from "../src/plugin";
import writeMarkdown, { renderMarkdownDocument } from "../src/writer/writer-markdown";
import { mockComponentDocApi } from "./test-brands";

describe("writeMarkdown", () => {
  let dir: string;
  let outFile: string;
  let errorSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    // Another test file's run can leave the logger quiet.
    setQuiet(false);
    dir = mkdtempSync(path.join(tmpdir(), "sveld-md-"));
    outFile = path.join(dir, "COMPONENT_INDEX.md");
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    setQuiet(false);
    rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test("prints the progress line to stderr", async () => {
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

    await writeMarkdown(components, { outFile });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`created "${outFile}".`));
  });

  test("logs unchanged on a second identical write", async () => {
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

    await writeMarkdown(components, { outFile });
    errorSpy.mockClear();
    await writeMarkdown(components, { outFile });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`unchanged "${outFile}".`));
  });

  test("suppresses the progress line when quiet mode is on", async () => {
    setQuiet(true);
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);

    await writeMarkdown(components, { outFile });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("renderMarkdownDocument matches the document writeMarkdown writes to disk", async () => {
    const components: ComponentDocs = new Map([["Button", mockComponentDocApi("Button", "Button.svelte")]]);
    const rendered = renderMarkdownDocument(components, {});

    await writeMarkdown(components, { outFile });
    const written = readFileSync(outFile, "utf-8");

    expect(rendered).toBe(written);
  });
});

describe("renderMarkdownDocument events", () => {
  test("shows the @event detail of a forwarded event", () => {
    const button = mockComponentDocApi("Button", "Button.svelte", {
      events: [{ type: "forwarded", name: "click", element: "button", detail: "MouseEvent", description: "Clicked." }],
    });

    const rendered = renderMarkdownDocument(new Map([["Button", button]]), {});

    expect(rendered).toContain("| click | forwarded | <code>MouseEvent</code> | Clicked. |");
  });
});
