import { asRelativeSourcePath } from "../src/brands";
import { MODULE_EXTENSIONS, normalizeSeparators, WATCH_RELEVANT_EXT_REGEX } from "../src/path";

describe("normalizeSeparators", () => {
  test("handles Unix-style paths (no change needed)", () => {
    expect<string>(normalizeSeparators("./src/components/Button.svelte")).toBe("./src/components/Button.svelte");
    expect<string>(normalizeSeparators("/usr/local/bin")).toBe("/usr/local/bin");
    expect<string>(normalizeSeparators("relative/path/to/file.js")).toBe("relative/path/to/file.js");
  });

  test("converts Windows-style backslashes to forward slashes", () => {
    vi.mock("path", () => ({ sep: "\\" }));

    expect<string>(normalizeSeparators(".\\src\\components\\Button.svelte")).toBe("./src/components/Button.svelte");
    expect<string>(normalizeSeparators("C:\\Users\\test\\project")).toBe("C:/Users/test/project");
  });
});

describe("WATCH_RELEVANT_EXT_REGEX", () => {
  test("matches every kind of module a component can read values from", () => {
    for (const extension of [".svelte", ...MODULE_EXTENSIONS]) {
      expect(WATCH_RELEVANT_EXT_REGEX.test(`a${extension}`)).toBe(true);
    }
    expect(WATCH_RELEVANT_EXT_REGEX.test("a.json")).toBe(false);
    expect(WATCH_RELEVANT_EXT_REGEX.test("a.css")).toBe(false);
  });
});

describe("asRelativeSourcePath", () => {
  test("prefixes `./` unless the path is already relative", () => {
    expect<string>(asRelativeSourcePath("Button.svelte")).toBe("./Button.svelte");
    expect<string>(asRelativeSourcePath(".hidden/Button.svelte")).toBe("./.hidden/Button.svelte");
    expect<string>(asRelativeSourcePath("./Button.svelte")).toBe("./Button.svelte");
    expect<string>(asRelativeSourcePath("../Button.svelte")).toBe("../Button.svelte");
    expect<string>(asRelativeSourcePath("")).toBe("");
  });
});
