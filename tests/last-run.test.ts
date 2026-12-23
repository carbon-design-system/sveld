import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "../src/cli";
import { setQuiet } from "../src/logger";
import { Project } from "../src/project";

const BUTTON = `<script>
  import { SIZE } from "./sizes.js";
  export let label = "a";
  export let size = SIZE;
</script>
<button class={size}>{label}</button>
`;

describe("cli() with nothing changed since the last run", () => {
  let dir: string;
  let previousCwd: string;
  let previousArgv: string[];
  let errorSpy: ReturnType<typeof jest.spyOn>;
  let buildSpy: ReturnType<typeof jest.spyOn>;
  let nowSpy: ReturnType<typeof jest.spyOn>;

  const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
  const read = (file: string) => readFileSync(join(dir, file), "utf-8");

  /** Runs the CLI; returns what it printed and whether it built anything. */
  async function run(...flags: string[]) {
    errorSpy.mockClear();
    buildSpy.mockClear();
    process.exitCode = 0;
    process.argv = ["bun", "cli.js", "--glob", "--json", ...flags];
    await cli(process);
    return {
      built: buildSpy.mock.calls.length > 0,
      exitCode: process.exitCode,
      printed: errorSpy.mock.calls.map((call: unknown[]) => call.join(" ")),
    };
  }

  /** Leaves a recorded run behind, so a later build is due to the change. */
  async function runUntilSkipped() {
    await run();
    expect((await run()).built).toBe(false);
  }

  beforeEach(() => {
    previousCwd = process.cwd();
    previousArgv = process.argv;
    dir = mkdtempSync(join(tmpdir(), "sveld-last-run-"));
    process.chdir(dir);
    mkdirSync(join(dir, "src"));
    write("package.json", '{ "name": "lib", "svelte": "src/index.js" }');
    write("src/sizes.js", 'export const SIZE = "sm";\n');
    write("src/Button.svelte", BUTTON);
    write("src/index.js", 'export { default as Button } from "./Button.svelte";\n');
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    buildSpy = jest.spyOn(Project.prototype, "build");
    // The files above are too fresh for a run to be recorded.
    const realNow = Date.now.bind(Date);
    nowSpy = jest.spyOn(Date, "now").mockImplementation(() => realNow() + 60_000);
  });

  afterEach(() => {
    process.chdir(previousCwd);
    process.argv = previousArgv;
    process.exitCode = 0;
    setQuiet(false);
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  test("builds nothing and prints what a full run would", async () => {
    await run();
    const { built, printed } = await run();
    expect(built).toBe(false);
    expect(printed).toEqual(['unchanged 2 TypeScript definitions in "types".', 'unchanged "COMPONENT_API.json".']);
  });

  test("reports diagnostics and exits as the full run did", async () => {
    write("src/Button.svelte", "<script>\n  export let untyped;\n</script>\n{untyped}\n");
    const first = await run("--strict");
    const second = await run("--strict");
    expect(second.built).toBe(false);
    expect(first.exitCode).toBe(1);
    expect(second.exitCode).toBe(1);
    expect(second.printed.at(-1)).toContain("untyped");
    expect(second.printed.at(-1)).toBe(first.printed.at(-1));
  });

  const changes: Array<[name: string, change: () => void]> = [
    [
      "a component edited to the same size, with its mtime put back",
      () => {
        const { atime, mtime } = statSync(join(dir, "src/Button.svelte"));
        write("src/Button.svelte", BUTTON.replace('"a"', '"b"'));
        utimesSync(join(dir, "src/Button.svelte"), atime, mtime);
      },
    ],
    ["a module a default comes from", () => write("src/sizes.js", 'export const SIZE = "lg";\n')],
    ["the barrel", () => write("src/index.js", "export {};\n")],
    ["a new component", () => write("src/Card.svelte", "<slot />\n")],
    ["a renamed component", () => renameSync(join(dir, "src/Button.svelte"), join(dir, "src/Other.svelte"))],
    ["an edited output", () => write("types/Button.svelte.d.ts", "")],
    ["a deleted output", () => rmSync(join(dir, "COMPONENT_API.json"))],
  ];

  test.each(changes)("builds again after %s", async (_name, change) => {
    await runUntilSkipped();
    change();
    expect((await run()).built).toBe(true);
  });

  test("builds again after a tsconfig appears where one was looked for", async () => {
    write("src/index.js", 'import x from "lib";\nexport { default as Button } from "./Button.svelte";\n');
    await runUntilSkipped();
    write("src/tsconfig.json", "{}");
    expect((await run()).built).toBe(true);
  });

  test("builds again under different options", async () => {
    await runUntilSkipped();
    expect((await run("--types-format=component")).built).toBe(true);
    expect(read("types/Button.svelte.d.ts")).toContain("Component<");
  });

  test("builds every time when an option is a function", async () => {
    await runUntilSkipped();
    write("sveld.config.js", "export default { typesOptions: { transform: (text) => text } };\n");
    await run();
    expect((await run()).built).toBe(true);
  });

  test("builds every time under --check, --cache=false and a custom cache path", async () => {
    await runUntilSkipped();
    for (const flag of ["--check", "--cache=false", "--cache=.cache/sveld.json"]) {
      // eslint-disable-next-line no-await-in-loop -- each pair shares the project directory.
      await run(flag);
      // eslint-disable-next-line no-await-in-loop -- each pair shares the project directory.
      expect((await run(flag)).built).toBe(true);
    }
    expect(existsSync(join(dir, ".cache/last-run.json"))).toBe(false);
  });

  test("a run that read a file written moments before isn't recorded", async () => {
    await runUntilSkipped();
    nowSpy.mockRestore();
    write("src/sizes.js", 'export const SIZE = "lg";\n');
    await run();
    expect((await run()).built).toBe(true);
  });
});
