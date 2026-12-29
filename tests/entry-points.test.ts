import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cli } from "../src/cli";
import { setQuiet } from "../src/logger";
import pluginSveld from "../src/plugin";
import { type SveldOptions, sveld } from "../src/sveld";

const BUTTON = "<script>\n  export let label;\n</script>\n<button>{label}</button>\n";
const BASE = {
  "package.json": `{ "svelte": "src/index.js" }`,
  "src/index.js": `export { default as Button } from "./Button.svelte";\n`,
  "src/Button.svelte": BUTTON.replace("label;", `label = "";`),
};
const SNAPSHOT = (props: unknown[]) =>
  JSON.stringify({
    schemaVersion: 1,
    generator: { name: "sveld", version: "0", svelteVersion: "5" },
    total: 1,
    components: [
      {
        moduleName: "Button",
        filePath: "./Button.svelte",
        props,
        moduleExports: [],
        slots: [],
        events: [],
        typedefs: [],
      },
    ],
  });

const PROJECTS: Record<string, Record<string, string>> = {
  clean: BASE,
  "with a warning": { ...BASE, "src/Button.svelte": BUTTON },
  "with a component that doesn't parse": {
    ...BASE,
    "src/index.js": `${BASE["src/index.js"]}export { default as Bad } from "./Bad.svelte";\n`,
    "src/Bad.svelte": "<script>export let = ;</script>",
  },
  "with a breaking change": {
    ...BASE,
    "COMPONENT_API.json": SNAPSHOT([{ name: "gone", kind: "let", type: "string" }]),
  },
  "with an added prop": { ...BASE, "COMPONENT_API.json": SNAPSHOT([]) },
  "whose entry is missing": { ...BASE, "package.json": `{ "svelte": "src/missing.js" }` },
  "whose package.json can't be read": { ...BASE, "package.json": "{" },
  "whose entry re-exports a missing module": { ...BASE, "src/index.js": `export * from "./missing.js";\n` },
};

const OPTIONS: Array<[flags: string[], options: SveldOptions]> = [
  [[], {}],
  [["--strict"], { strict: true }],
  [["--strict=errors"], { strict: "errors" }],
  [["--check"], { check: true }],
  [["--check", "--check-level=minor"], { check: true, checkLevel: "minor" }],
  [["--check", "--format=json"], { check: true, format: "json" }],
  [["--strict", "--format=github"], { strict: true, format: "github" }],
  [["--fail-fast"], { failFast: true }],
  [["--json", "--markdown"], { json: true, markdown: true }],
  [["--json", "--glob"], { json: true, glob: true }],
  [["--types-format=component"], { typesOptions: { format: "component" } }],
  [["--types-index-types"], { typesOptions: { indexTypes: true } }],
];

let root: string;
let home: string;
let count = 0;

function createProject(files: Record<string, string>) {
  const dir = path.join(root, `project-${count++}`);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

async function runIn(dir: string, run: () => Promise<number>) {
  process.chdir(dir);
  let exitCode: number;
  try {
    exitCode = await run();
  } catch {
    // The CLI turns every error into an exit code; the Node API throws it.
    exitCode = 2;
  } finally {
    process.chdir(home);
  }
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => path.extname(file) !== "" && !file.endsWith(".svelte") && !file.startsWith("node_modules"))
    .filter((file) => file !== "sveld.config.mjs")
    .sort()
    .map((file) => [file, readFileSync(path.join(dir, file), "utf8")]);
  return { exitCode, files: Object.fromEntries(files) };
}

const runCli = async (args: string[]) => {
  const fake = {
    argv: ["bun", "sveld", ...args],
    cwd: () => process.cwd(),
    exitCode: 0,
    stdout: { write: () => true },
  };
  await cli(fake as unknown as NodeJS.Process);
  return fake.exitCode;
};

beforeAll(() => {
  home = process.cwd();
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "sveld-entry-points-")));
  for (const method of ["log", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => {});
  jest.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterAll(() => {
  setQuiet(false);
  jest.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe.each(Object.keys(PROJECTS))("a project %s", (project) => {
  test.each(OPTIONS)("gives one result with %j, however it's run", async (flags, options) => {
    const files = PROJECTS[project];
    const config = { "sveld.config.mjs": `export default ${JSON.stringify(options)};\n` };
    const fromCli = await runIn(createProject(files), () => runCli(flags));

    expect(await runIn(createProject({ ...files, ...config }), () => runCli([]))).toEqual(fromCli);
    expect(await runIn(createProject(files), async () => (await sveld(options)).exitCode)).toEqual(fromCli);
  });
});

test("the Vite plugin writes what the CLI writes", async () => {
  const fromCli = await runIn(createProject(BASE), () => runCli(["--json", "--markdown"]));
  const fromPlugin = await runIn(createProject(BASE), async () => {
    const plugin = pluginSveld({ json: true, markdown: true });
    const context = { error: (message: string) => Promise.reject(new Error(message)) };
    await plugin.buildStart?.call(context as never);
    await plugin.generateBundle?.call(context as never);
    await plugin.writeBundle?.call(context as never);
    return 0;
  });
  expect(fromPlugin).toEqual(fromCli);
});

describe("every flag", async () => {
  let help = "";
  const log = jest.spyOn(console, "log").mockImplementation((text: string) => {
    help = text;
  });
  await runCli(["--help"]);
  log.mockRestore();
  const flags = [...help.matchAll(/^ {2}(?:-\w, )?--([\w-]+)(?:\[?=<?([^>\]\s]+)>?\]?)?/gm)].map(([, name, value]) => ({
    name,
    value,
  }));
  const docs = await Bun.file(path.join(import.meta.dir, "..", "docs", "options.md")).text();

  test.each(flags.map(({ name }) => name))("--%s is documented", (name) => {
    expect(docs).toContain(`--${name}`);
  });

  test.each(flags.map(({ name }) => name))("--%s is suggested for a typo", async (name) => {
    const typo = `--${name.slice(0, 2)}${name.slice(3)}`;
    const printed = jest.mocked(console.error).mock.calls.length;
    expect((await runIn(createProject(BASE), () => runCli([typo]))).exitCode).toBe(2);
    expect(String(jest.mocked(console.error).mock.calls.slice(printed))).toContain(`"--${name}"`);
  });

  test.each(flags.filter(({ value }) => value?.includes("|")).map(({ name }) => name))(
    "--%s rejects a value it doesn't list",
    async (name) => {
      expect((await runIn(createProject(BASE), () => runCli([`--${name}=bogus`]))).exitCode).toBe(2);
    },
  );

  test.each([...new Set([...docs.matchAll(/`--([a-z-]+)(?=[`=[ ])/g)].map(([, name]) => name))])(
    "--%s in the docs is a flag",
    (name) => {
      expect(help).toContain(`--${name}`);
    },
  );
});
