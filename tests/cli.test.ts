import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { cli, parseCliOptions } from "../src/cli";
import type { SveldRuntimeOptions } from "../src/load-config";
import { setQuiet } from "../src/logger";

const EXIT_PAST_2_REGEX = /\b(?:code|exit) [3-9]\b/i;

const DIAGNOSTICS_SUMMARY_REGEX = /^sveld: \d+ diagnostics? \(/;

describe("parseCliOptions", () => {
  test.each<[string[], SveldRuntimeOptions]>([
    [["--fail-fast"], { failFast: true }],
    [["--quiet"], { quiet: true }],
    [["--quiet=false"], { quiet: false }],
    [["--glob", "--types"], { glob: true, types: true }],
    [["--fail-fast=false"], { failFast: false }],
    [["--cache"], { cache: true }],
    [["--cache=.cache/sveld.json"], { cache: ".cache/sveld.json" }],
    [["--cache=false"], { cache: false }],
    [["--check"], { check: true }],
    [["--check=api-snapshot.json"], { check: "api-snapshot.json" }],
    [["--check=false"], { check: false }],
    [["--check-level=minor"], { checkLevel: "minor" }],
    [["--check-examples"], { checkExamples: true }],
    [["--report-diagnostics"], { reportDiagnostics: true }],
    [["--report-diagnostics=false"], { reportDiagnostics: false }],
    [["--strict"], { strict: true }],
    [["--strict=errors"], { strict: "errors" }],
    [["--strict=false"], { strict: false }],
    [["--check-examples=syntax"], { checkExamples: "syntax" }],
    [["--stdout"], { stdout: true }],
    [["--stdout=false"], { stdout: false }],
    [["--types-format=component"], { typesOptions: { format: "component" } }],
    [["--types-index-types"], { typesOptions: { indexTypes: true } }],
    [["--types-index-types=false"], { typesOptions: { indexTypes: false } }],
    [["--format=json"], { format: "json" }],
    [["--format=text"], { format: "text" }],
    [["--format=github"], { format: "github" }],
    [["--entry", "src/index.js"], { entry: "src/index.js" }],
    [["--cache", ".cache/sveld.json"], { cache: ".cache/sveld.json" }],
    [["--check", "api-snapshot.json"], { check: "api-snapshot.json" }],
    [["--types-format", "component"], { typesOptions: { format: "component" } }],
    [
      ["--entry", "src/index.js", "--json", "--cache=.cache/sveld.json"],
      { entry: "src/index.js", json: true, cache: ".cache/sveld.json" },
    ],
    [["--types-format=component", "--types-index-types"], { typesOptions: { format: "component", indexTypes: true } }],
    [["--cache", "--json"], { cache: true, json: true }],
    [["--check", "--json"], { check: true, json: true }],
    [["--cache", "-q"], { cache: true, quiet: true }],
  ])("%j", (argv, options) => {
    expect(parseCliOptions(argv)).toEqual({ kind: "options", options });
  });

  test("a camelCase flag is rejected with the kebab-case spelling as the suggestion", () => {
    expect(parseCliOptions(["--checkExamples"])).toEqual({
      kind: "unknown",
      arg: "--checkExamples",
      suggestion: "check-examples",
    });
    expect(parseCliOptions(["--reportDiagnostics"])).toEqual({
      kind: "unknown",
      arg: "--reportDiagnostics",
      suggestion: "report-diagnostics",
    });
  });

  test("--stdout=<value> is a usage error", () => {
    expect(parseCliOptions(["--stdout=yaml"])).toEqual({
      kind: "usage-error",
      message: 'sveld: --stdout does not take a value; got "yaml".',
    });
  });

  test("a bare --format is a usage error, and --format takes its value either way", () => {
    expect(parseCliOptions(["--format"])).toMatchObject({ kind: "usage-error" });
    expect(parseCliOptions(["--format", "json"])).toEqual(parseCliOptions(["--format=json"]));
    expect(parseCliOptions(["--check-level", "minor"])).toEqual(parseCliOptions(["--check-level=minor"]));
  });

  test("unknown flag surfaces as an unknown result with a typo suggestion", () => {
    expect(parseCliOptions(["--markdwon"])).toEqual({ kind: "unknown", arg: "--markdwon", suggestion: "markdown" });
  });

  test("a close typo of a camelCase flag suggests the kebab-case spelling", () => {
    expect(parseCliOptions(["--checkExampls"])).toEqual({
      kind: "unknown",
      arg: "--checkExampls",
      suggestion: "check-examples",
    });
  });

  test("a distant unknown flag surfaces with no suggestion", () => {
    expect(parseCliOptions(["--xyz123garbage"])).toEqual({ kind: "unknown", arg: "--xyz123garbage" });
  });

  test("--failfast suggests --fail-fast", () => {
    expect(parseCliOptions(["--failfast"])).toEqual({ kind: "unknown", arg: "--failfast", suggestion: "fail-fast" });
  });

  test("a positional argument surfaces as an unknown result", () => {
    expect(parseCliOptions(["foo"])).toEqual({ kind: "unknown", arg: "foo" });
  });

  test("a positional argument after a boolean flag hints at the space-separated form", () => {
    expect(parseCliOptions(["--json", "true"])).toEqual({
      kind: "unknown",
      arg: "true",
      positionalHint: true,
    });
    expect(parseCliOptions(["--fail-fast", "foo"])).toEqual({ kind: "unknown", arg: "foo", positionalHint: true });
  });

  test("--entry followed by another flag falls back to a usage error naming the flag", () => {
    expect(parseCliOptions(["--entry", "--json"])).toEqual({
      kind: "usage-error",
      message: "sveld: --entry requires a value (pass --entry=<value> or --entry <value>).",
    });
  });

  test("--types-format followed by another flag falls back to a usage error naming the flag", () => {
    expect(parseCliOptions(["--types-format", "--json"])).toEqual({
      kind: "usage-error",
      message: "sveld: --types-format requires a value (pass --types-format=<value> or --types-format <value>).",
    });
  });

  test("--config takes its path as --config=<path> or --config <path>", () => {
    const expected = { kind: "options", options: { config: "configs/sveld.config.js" } } as const;
    expect(parseCliOptions(["--config=configs/sveld.config.js"])).toEqual(expected);
    expect(parseCliOptions(["--config", "configs/sveld.config.js"])).toEqual(expected);
  });

  test("--config followed by another flag falls back to a usage error naming the flag", () => {
    expect(parseCliOptions(["--config", "--json"])).toEqual({
      kind: "usage-error",
      message: "sveld: --config requires a value (pass --config=<value> or --config <value>).",
    });
  });

  test("--help short-circuits before later flags are parsed", () => {
    expect(parseCliOptions(["--help", "--markdwon"])).toEqual({ kind: "help" });
  });

  test("--version short-circuits before later flags are parsed", () => {
    expect(parseCliOptions(["--version", "--markdwon"])).toEqual({ kind: "version" });
  });

  test("-h, -v, and -q are short for --help, --version, and --quiet", () => {
    expect(parseCliOptions(["-h"])).toEqual({ kind: "help" });
    expect(parseCliOptions(["-v"])).toEqual({ kind: "version" });
    expect(parseCliOptions(["-q", "--json"])).toEqual({ kind: "options", options: { quiet: true, json: true } });
  });

  test("an unknown single-dash flag is rejected", () => {
    expect(parseCliOptions(["-x"])).toEqual({ kind: "unknown", arg: "-x" });
  });
});

const BUTTON_BARREL = 'export { default as Button } from "./Button.svelte";\n';
const PLAIN_BUTTON = "<script></script>\n<button>Click</button>\n";
const REQUIRED_LABEL_BUTTON = "<script>\n  export let label;\n</script>\n<button>{label}</button>\n";
const PHANTOM_SOURCE =
  "<script>\n  /** @event {CustomEvent<null>} phantom */\n  export let label;\n</script>\n<button>{label}</button>\n";

const PLAIN = { "src/Button.svelte": PLAIN_BUTTON, "src/index.js": BUTTON_BARREL };
const LABELLED = {
  "src/Button.svelte": '<script>\n  export let label = "";\n</script>\n<button>{label}</button>\n',
  "src/index.js": BUTTON_BARREL,
};
const PHANTOM = {
  "src/Phantom.svelte": PHANTOM_SOURCE,
  "src/index.js": 'export { default as Phantom } from "./Phantom.svelte";\n',
};

let dir: string;
let errorSpy: ReturnType<typeof jest.spyOn>;
let logSpy: ReturnType<typeof jest.spyOn>;
let stdoutSpy: ReturnType<typeof jest.spyOn>;

function writeFiles(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    // Resolved, since Windows throws EEXIST for `mkdir(".")`.
    mkdirSync(dirname(resolve(name)), { recursive: true });
    writeFileSync(name, text);
  }
}

/** Runs each test of the describe from a temp folder holding `files`, with the output streams silenced. */
function inProject(files: Record<string, string> = {}) {
  let previousCwd: string;
  let previousArgv: string[];

  beforeEach(() => {
    previousCwd = process.cwd();
    previousArgv = process.argv;
    // `process.exitCode = undefined` does not clear a previously-set numeric
    // exit code (Node/Bun ignore the assignment), so `0` is used as the
    // neutral baseline instead of relying on the initial `undefined` state.
    process.exitCode = 0;
    dir = mkdtempSync(join(tmpdir(), "sveld-cli-"));
    process.chdir(dir);
    writeFiles(files);
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = jest.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    process.chdir(previousCwd);
    process.argv = previousArgv;
    process.exitCode = 0;
    setQuiet(false);
    rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });
}

async function run(...args: string[]) {
  process.argv = ["bun", "cli.js", ...args];
  await cli(process);
}

describe("cli() entry resolution failures", () => {
  inProject();

  test("sets exitCode 2 and writes nothing when no entry and no src/index.js fallback exist", async () => {
    await run();

    expect(process.exitCode).toBe(2);
    expect(existsSync(join(dir, "types"))).toBe(false);
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
  });

  test("falls back to src/index.js with a stderr note when resolution fails but the fallback exists", async () => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.js"), "export {};\n");

    await run();

    expect(process.exitCode).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('using "src/index.js"'));
  });

  test("a mistyped --entry exits 2 instead of falling back to src/index.js", async () => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.js"), "export {};\n");
    await run("--entry=src/indx.js");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Invalid entry point"));
    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('using "src/index.js"'));
  });

  test("a package.json#svelte path that doesn't exist exits 2 and names the field", async () => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.js"), "export {};\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ svelte: "./src/missing.js" }));

    await run();

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('The "svelte" field in package.json points to "./src/missing.js"'),
    );
  });
});

describe("cli() config file errors", () => {
  inProject();

  test("a config file with a syntax error exits 2 with its message, not a stack trace", async () => {
    writeFileSync(join(dir, "sveld.config.js"), "export default { json: true,, };\n");

    await run();

    expect(process.exitCode).toBe(2);
    // Other test files log concurrently under --parallel, so find this call by content.
    const printed = errorSpy.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .find((message: string) => message.startsWith("sveld: failed to load config file"));
    expect(printed).toBeDefined();
    expect(printed).not.toContain("    at ");
  });
});

describe("cli() --config", () => {
  inProject({
    "src/Button.svelte": PLAIN_BUTTON,
    "src/index.js": BUTTON_BARREL,
    "sveld.config.js": 'export default { json: true, jsonOptions: { outFile: "root.json" } };\n',
    "configs/custom.config.js": "export default { markdown: true };\n",
  });

  test("loads the given file instead of the discovered sveld.config.js", async () => {
    await run("--entry=src/index.js", "--config", "configs/custom.config.js", "--quiet");

    expect(process.exitCode).toBe(0);
    expect(existsSync(join(dir, "COMPONENT_INDEX.md"))).toBe(true);
    expect(existsSync(join(dir, "root.json"))).toBe(false);
  });

  test("a path that does not exist exits 2 without generating anything", async () => {
    await run("--entry=src/index.js", "--config=configs/missing.config.js");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith('sveld: config file "configs/missing.config.js" does not exist.');
    expect(existsSync(join(dir, "types"))).toBe(false);
  });
});

describe("cli() unknown flag", () => {
  inProject();

  test("sets exitCode 2 and writes no output files for an unknown flag", async () => {
    await run("--markdwon");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith('sveld: unknown flag "--markdwon". Did you mean "--markdown"?');
    expect(existsSync(join(dir, "types"))).toBe(false);
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
  });
});

describe("cli() --cache", () => {
  inProject(LABELLED);

  test("is on by default: a plain run creates the default cache file", async () => {
    await run("--entry=src/index.js");

    expect(existsSync(join(dir, "src", "node_modules", ".cache", "sveld", "parse-cache.json"))).toBe(true);
  });

  test("--cache=false reaches generateBundle as false and creates no cache file", async () => {
    await run("--entry=src/index.js", "--cache=false");

    expect(existsSync(join(dir, "src", "node_modules", ".cache"))).toBe(false);
  });
});

describe("cli() generation errors", () => {
  inProject(LABELLED);

  test("without --fail-fast, a parse error still exits 1 after writing the other components", async () => {
    writeFileSync(
      join(dir, "src", "Broken.svelte"),
      "<script>\n  export let label = ;\n</script>\n<button>{label}</button>\n",
    );
    writeFileSync(
      join(dir, "src", "index.js"),
      'export { default as Button } from "./Button.svelte";\nexport { default as Broken } from "./Broken.svelte";\n',
    );
    await run("--entry=src/index.js", "--types=false", "--json");

    expect(process.exitCode).toBe(1);
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(true);
  });

  test("an unresolved re-export alias prints one clear line and exits 2, not a raw stack trace", async () => {
    writeFileSync(join(dir, "src", "index.js"), 'export { default as Button } from "$components/Button.svelte";\n');
    await run("--entry=src/index.js", "--types=false", "--json");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('cannot resolve "$components/Button.svelte"'));
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
  });
});

describe("cli() --quiet", () => {
  inProject(LABELLED);

  test("a plain run prints writer progress lines to stderr", async () => {
    await run("--entry=src/index.js", "--json", "--markdown");

    expect(errorSpy).toHaveBeenCalledWith('created 2 of 2 TypeScript definitions in "types".');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('created "COMPONENT_API.json".'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('created "COMPONENT_INDEX.md".'));
  });

  test("--quiet suppresses writer progress lines but still writes output files", async () => {
    await run("--entry=src/index.js", "--json", "--markdown", "--quiet");

    expect(errorSpy).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "types", "Button.svelte.d.ts"))).toBe(true);
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(true);
    expect(existsSync(join(dir, "COMPONENT_INDEX.md"))).toBe(true);
  });

  test("quiet: true in the config file suppresses progress lines", async () => {
    writeFileSync(join(dir, "sveld.config.js"), "export default { quiet: true };\n");
    await run("--entry=src/index.js", "--json");

    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("--quiet does not suppress the fallback-entry warning", async () => {
    await run("--quiet");

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('using "src/index.js"'));
  });
});

describe("cli() --types-format merges with config file typesOptions", () => {
  inProject({
    ...LABELLED,
    "sveld.config.js": 'export default { typesOptions: { outDir: "custom-types" } };\n',
  });

  test("--types-format=component keeps the config file's typesOptions.outDir", async () => {
    await run("--entry=src/index.js", "--types-format=component");

    const outputPath = join(dir, "custom-types", "Button.svelte.d.ts");
    expect(existsSync(outputPath)).toBe(true);
    expect(readFileSync(outputPath, "utf-8")).toContain("declare const Button: Component<");
  });
});

describe("cli() --types-* usage errors", () => {
  inProject(PLAIN);

  test("--types-format=oops errors and generates nothing", async () => {
    await run("--entry=src/index.js", "--types-format=oops");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('--types-format must be "class" or "component"; got "oops"'),
    );
    expect(existsSync(join(dir, "types"))).toBe(false);
  });
});

describe("cli() --stdout", () => {
  inProject(LABELLED);

  test("--json --stdout prints the combined JSON document to stdout and writes nothing to disk", async () => {
    await run("--entry=src/index.js", "--json", "--stdout");

    expect(process.exitCode).toBe(0);
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const printed = JSON.parse(stdoutSpy.mock.calls[0][0] as string);
    expect(printed).toMatchObject({ schemaVersion: 1, total: 1 });
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
    expect(existsSync(join(dir, "types"))).toBe(false);
  });

  test("--markdown --stdout prints the Markdown document to stdout and writes nothing to disk", async () => {
    await run("--entry=src/index.js", "--markdown", "--stdout");

    expect(process.exitCode).toBe(0);
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    expect(stdoutSpy.mock.calls[0][0]).toContain("Button");
    expect(existsSync(join(dir, "COMPONENT_INDEX.md"))).toBe(false);
    expect(existsSync(join(dir, "types"))).toBe(false);
  });

  test("--stdout with no document-producing output errors and generates nothing", async () => {
    await run("--entry=src/index.js", "--stdout");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--stdout requires exactly one of"));
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "types"))).toBe(false);
  });

  test("--json --markdown --stdout errors and generates nothing", async () => {
    await run("--entry=src/index.js", "--json", "--markdown", "--stdout");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--stdout requires exactly one of"));
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
    expect(existsSync(join(dir, "COMPONENT_INDEX.md"))).toBe(false);
  });

  test("--json --types --stdout errors and generates nothing", async () => {
    await run("--entry=src/index.js", "--json", "--types", "--stdout");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--stdout cannot be combined with --types"));
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "types"))).toBe(false);
  });

  test("--json --check --stdout errors and generates nothing", async () => {
    await run("--entry=src/index.js", "--json", "--check", "--stdout");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--stdout cannot be combined with --check"));
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
  });

  test("--stdout=yaml errors and generates nothing", async () => {
    await run("--entry=src/index.js", "--json", "--stdout=yaml");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--stdout does not take a value"));
    expect(stdoutSpy).not.toHaveBeenCalled();
  });
});

describe("cli() --format usage error", () => {
  inProject(PLAIN);

  test("--format=yaml errors and generates nothing", async () => {
    await run("--entry=src/index.js", "--types=false", "--format=yaml");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('--format must be "text", "json", or "github"; got "yaml"'),
    );
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
    expect(existsSync(join(dir, "types"))).toBe(false);
  });
});

describe("cli() errors under --format=json", () => {
  inProject();

  const printed = () => JSON.parse(stdoutSpy.mock.calls.map((call: unknown[]) => call[0]).join("")) as unknown;

  test("an unknown flag prints one error object on stdout and exits 2", async () => {
    await run("--format", "json", "--markdwon");

    expect(process.exitCode).toBe(2);
    expect(printed()).toEqual({
      schemaVersion: 1,
      ok: false,
      error: { kind: "usage", message: expect.stringContaining('unknown flag "--markdwon"') },
    });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("a missing entry is kind entry", async () => {
    await run("--format=json", "--entry=src/missing.js");

    expect(process.exitCode).toBe(2);
    expect(printed()).toMatchObject({ ok: false, error: { kind: "entry" } });
  });
});

describe("cli() --format with --check", () => {
  inProject(PLAIN);

  beforeEach(async () => {
    // Snapshot a prop-less Button, then add a required prop so `--check` has a breaking change to report.
    await run("--entry=src/index.js", "--types=false", "--json");
    stdoutSpy.mockClear();
    logSpy.mockClear();
    writeFileSync("src/Button.svelte", REQUIRED_LABEL_BUTTON);
  });

  test("--format=json prints the CheckResult as JSON to stdout", async () => {
    await run("--entry=src/index.js", "--types=false", "--check", "--format=json");

    expect(process.exitCode).toBe(1);
    expect(logSpy).not.toHaveBeenCalled();
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const printed = JSON.parse(stdoutSpy.mock.calls[0][0] as string);
    expect(printed.kind).toBe("check-report");
    expect(printed.bump).toBe("major");
    expect(printed.changes).toContainEqual(
      expect.objectContaining({ component: "Button", kind: "prop", name: "label", bump: "major" }),
    );
  });

  test("--format=text keeps the text report on stdout (default behavior unchanged)", async () => {
    await run("--entry=src/index.js", "--types=false", "--check", "--format=text");

    expect(process.exitCode).toBe(1);
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[BREAKING] prop "label" added (required)'));
  });

  test("omitting --format keeps the text report on stdout", async () => {
    await run("--entry=src/index.js", "--types=false", "--check");

    expect(process.exitCode).toBe(1);
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Suggested semver bump: major."));
  });
});

describe("cli() --check with no snapshot", () => {
  inProject(PLAIN);

  test("exits 2 when the snapshot is missing, so a mistyped path can't pass CI", async () => {
    await run("--entry=src/index.js", "--types=false", "--check=snapshots/api.json");

    expect(process.exitCode).toBe(2);
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('Generate it with `sveld --json` with `jsonOptions.outFile: "snapshots/api.json"`'),
    );
  });

  test("exits 0 when this run writes the snapshot (`--json --check`)", async () => {
    await run("--entry=src/index.js", "--types=false", "--json", "--check");

    expect(process.exitCode).toBe(0);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("no snapshot found"));
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(true);
  });
});

describe("cli() --check-level", () => {
  inProject(PLAIN);

  beforeEach(async () => {
    // Snapshot a prop-less Button, then add a new optional prop so `--check`
    // has a minor (additive) change to report, not a breaking one.
    await run("--entry=src/index.js", "--types=false", "--json");
    logSpy.mockClear();
    writeFileSync("src/Button.svelte", '<script>\n  export let icon = "";\n</script>\n<button>{icon}</button>\n');
  });

  test("defaults to major: a minor change does not fail the run", async () => {
    await run("--entry=src/index.js", "--types=false", "--check");

    expect(process.exitCode).toBe(0);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Suggested semver bump: minor."));
  });

  test("--check-level=minor fails the run on a minor change", async () => {
    await run("--entry=src/index.js", "--types=false", "--check", "--check-level=minor");

    expect(process.exitCode).toBe(1);
  });

  test("--check-level=patch fails the run on a minor change", async () => {
    await run("--entry=src/index.js", "--types=false", "--check", "--check-level=patch");

    expect(process.exitCode).toBe(1);
  });

  test("rejects an invalid --check-level value", async () => {
    await run("--entry=src/index.js", "--types=false", "--check", "--check-level=oops");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('--check-level must be "major", "minor", or "patch"'),
    );
  });

  test("a schema mismatch exits 1 regardless of --check-level", async () => {
    const snapshotPath = join(dir, "COMPONENT_API.json");
    const snapshot = JSON.parse(readFileSync(snapshotPath, "utf-8"));
    writeFileSync(snapshotPath, JSON.stringify({ ...snapshot, schemaVersion: 99 }));

    await run("--entry=src/index.js", "--types=false", "--check", "--check-level=patch");

    expect(process.exitCode).toBe(1);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("[schema] snapshot schemaVersion 99 differs from"));
  });
});

describe("cli() --format with --report-diagnostics", () => {
  inProject(PHANTOM);

  let stderrSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    stderrSpy = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  test("--format=json prints the diagnostics as JSON to stderr", async () => {
    await run("--entry=src/index.js", "--types=false", "--report-diagnostics", "--format=json");

    expect(process.exitCode).toBe(0);
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const printed = JSON.parse(stderrSpy.mock.calls[0][0] as string);
    expect(printed.kind).toBe("diagnostics");
    expect(printed.diagnostics).toContainEqual(expect.objectContaining({ kind: "event-no-source", name: "phantom" }));
  });

  test("--format=text keeps the text summary on stderr (default behavior unchanged)", async () => {
    await run("--entry=src/index.js", "--types=false", "--report-diagnostics", "--format=text");

    expect(stderrSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(DIAGNOSTICS_SUMMARY_REGEX));
  });

  test("--format=json with no diagnostics prints nothing, same as text", async () => {
    writeFileSync(join(dir, "src", "Phantom.svelte"), PLAIN_BUTTON);
    await run("--entry=src/index.js", "--types=false", "--report-diagnostics", "--format=json");

    expect(stderrSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe("cli() exit codes", () => {
  inProject({ "src/index.js": BUTTON_BARREL });

  test("sets exitCode 2 and prints the error to stderr when --fail-fast rethrows a parse failure", async () => {
    writeFileSync(
      join(dir, "src", "Broken.svelte"),
      "<script>\n  export let label = ;\n</script>\n<button>{label}</button>\n",
    );
    writeFileSync(join(dir, "src", "index.js"), 'export { default as Broken } from "./Broken.svelte";\n');
    await run("--entry=src/index.js", "--types=false", "--json", "--fail-fast");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalled();
    expect(existsSync(join(dir, "COMPONENT_API.json"))).toBe(false);
  });

  test("sets exitCode 1 when diagnostics exist under --strict without --check", async () => {
    writeFileSync(join(dir, "src", "Phantom.svelte"), PHANTOM_SOURCE);
    writeFileSync(join(dir, "src", "index.js"), 'export { default as Phantom } from "./Phantom.svelte";\n');
    await run("--entry=src/index.js", "--types=false", "--json", "--strict");

    expect(process.exitCode).toBe(1);
  });

  test("--strict=errors keeps exitCode 0 when only warning-severity diagnostics exist", async () => {
    writeFileSync(join(dir, "src", "Phantom.svelte"), PHANTOM_SOURCE);
    writeFileSync(join(dir, "src", "index.js"), 'export { default as Phantom } from "./Phantom.svelte";\n');
    await run("--entry=src/index.js", "--types=false", "--json", "--strict=errors");

    expect(process.exitCode).toBe(0);
  });

  test("--strict=errors sets exitCode 1 when an error-severity diagnostic exists", async () => {
    writeFileSync(
      join(dir, "src", "Broken.svelte"),
      '<script>\n  /**\n   * @internal\n   * @typedef {{ id: string }} Secret\n   */\n  /** @type {Secret} */\n  export let value = { id: "a" };\n</script>\n',
    );
    writeFileSync(join(dir, "src", "index.js"), 'export { default as Broken } from "./Broken.svelte";\n');
    await run("--entry=src/index.js", "--types=false", "--json", "--strict=errors");

    expect(process.exitCode).toBe(1);
  });

  test("--strict=oops is a usage error", async () => {
    await run("--entry=src/index.js", "--types=false", "--strict=oops");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('--strict must be "errors"'));
  });

  test("exits 1 when a --check breaking change and --strict diagnostics both apply in one run", async () => {
    writeFileSync(join(dir, "src", "Button.svelte"), PLAIN_BUTTON);
    writeFileSync(join(dir, "src", "Phantom.svelte"), PHANTOM_SOURCE);
    writeFileSync(
      join(dir, "src", "index.js"),
      'export { default as Button } from "./Button.svelte";\nexport { default as Phantom } from "./Phantom.svelte";\n',
    );
    await run("--entry=src/index.js", "--types=false", "--json");
    stdoutSpy.mockClear();
    logSpy.mockClear();
    errorSpy.mockClear();

    // Add a required prop to Button so `--check` has a breaking change to report,
    // alongside Phantom's pre-existing diagnostic.
    writeFileSync(join(dir, "src", "Button.svelte"), REQUIRED_LABEL_BUTTON);
    await run("--entry=src/index.js", "--types=false", "--check", "--strict");

    expect(process.exitCode).toBe(1);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Suggested semver bump: major."));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(DIAGNOSTICS_SUMMARY_REGEX));
  });

  test("sets exitCode 2 and names the requirement when --check-examples finds an incompatible typescript", async () => {
    // Shadows the real `typescript` package for this project with a fake,
    // pre-7 install so `TypeResolver.create`'s version check fails without
    // touching the real dependency the rest of the suite relies on.
    mkdirSync(join(dir, "node_modules", "typescript"), { recursive: true });
    writeFileSync(
      join(dir, "node_modules", "typescript", "package.json"),
      JSON.stringify({ name: "typescript", version: "5.9.0" }),
    );
    writeFileSync(
      join(dir, "src", "Documented.svelte"),
      [
        "<script>",
        "  /**",
        "   * @example",
        "   * ```js",
        '   * formatValue("ok");',
        "   * ```",
        "   */",
        "  export function formatValue(value) {",
        "    return value;",
        "  }",
        "</script>",
      ].join("\n"),
    );
    writeFileSync(join(dir, "src", "index.js"), 'export { default as Documented } from "./Documented.svelte";\n');
    await run("--entry=src/index.js", "--types=false", "--json", "--check-examples");

    expect(process.exitCode).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("TypeScript 7"));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("5.9.0"));
  });
});

describe("cli() --help", () => {
  let previousArgv: string[];
  let logSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    previousArgv = process.argv;
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    process.argv = previousArgv;
    jest.restoreAllMocks();
  });

  test("documents the exit codes for --strict and --check as 1, and no code past 2", async () => {
    await run("--help");

    const help = logSpy.mock.calls.map((call: unknown[]) => call[0]).join("\n");
    expect(help).toContain("Exit with code 1 when diagnostics exist");
    expect(help).toContain("exit 1 on a breaking change");
    expect(help).not.toMatch(EXIT_PAST_2_REGEX);
  });
});
