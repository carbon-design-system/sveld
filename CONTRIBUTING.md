# Contributing

`sveld` statically analyzes Svelte components and generates TypeScript definitions (`.d.ts`), JSON (`COMPONENT_API.json`), and Markdown documentation. It parses each component once with [svelte-ast](https://github.com/metonym/svelte-ast), which produces svelte/compiler's modern AST, and walks the result; that single path powers output for Svelte 3, Svelte 4, Svelte 5 without runes, and Svelte 5 Runes. The public API surface is documented in [README.md](README.md) and [`docs/`](docs) ([options](docs/options.md), [JSDoc tags](docs/jsdoc-tags.md), [output](docs/output.md), [CI](docs/ci.md), [troubleshooting](docs/troubleshooting.md)); those files are the source of truth for _what_ sveld supports. This file covers _how the code is built and changed_.

If you're not sure what to build or how to approach a change, [file an issue](https://github.com/carbon-design-system/sveld/issues) before opening a PR.

## Prerequisites

- [Bun](https://bun.sh/docs/installation). The pinned version lives in [`.bun-version`](.bun-version); CI reads it.

Bun is the package manager, test runner, and bundler. There is no separate Node toolchain for development. Run package scripts with `bun <script>` and one-off binaries with `bunx <bin>`.

## Project set-up

Fork the repo and clone your fork:

```sh
git clone <YOUR_FORK>
cd sveld
```

Set the original repository as the upstream:

```sh
git remote add upstream git@github.com:carbon-design-system/sveld.git
# verify that the upstream is added
git remote -v
```

Install dependencies:

```sh
bun install
```

## Scripts

| Script                                | What it does                                                                                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun test`                            | Unit and fixture snapshot tests (`bun test --parallel`).                                                                                                                                                            |
| `bun run test:changed`                | Unit tests the working tree's changes since `main` can reach, picked by [bivium](https://github.com/metonym/bivium) from `bivium.config.ts`.                                                                        |
| `bun run test:update`                 | Rewrite the fixture outputs (`tests/fixtures/**`) to match the current parser and writers.                                                                                                                          |
| `bun run build`                       | Bundle `src/index.ts`, `src/cli-entry.ts`, and `src/browser.ts` to `dist/`, emit `.d.ts`, write a publish-ready `dist/package.json`. Add `-w` / `--watch` for watch mode.                                           |
| `bun run typecheck`                   | `bun check` over `src/`, `tests/` and `scripts/`, then over the e2e configs and entry-export fixtures (`tsconfig.excluded.json`).                                                                                   |
| `bun run test:fixtures-types`         | Type-check the generated fixture outputs (`tests/fixtures/**`).                                                                                                                                                     |
| `bun run test:types-matrix`           | Regenerate every fixture's `.d.ts` under a matrix of `typesOptions` combinations and type-check each set. Add `--keep` to keep the temp output.                                                                     |
| `bun run test:svelte-versions`        | Type-check every legacy fixture's `class`-format `.d.ts` against Svelte 3 and Svelte 4 (installed into a temp dir).                                                                                                 |
| `bun run test:e2e`                    | Link sveld into the downstream packages under `tests/e2e/`, run `sveld` (or `build` for Vite fixtures), and `typecheck` generated types where configured. Add `--only <name>` to run one project.                  |
| `bun run test:inferred-types`         | Write each inferred prop type back into its component and svelte-check it (run after `test:e2e`, which installs svelte-check).                                                                                      |
| `bun run bench`                       | Time the parse/write pipeline against the carbon e2e fixture. Flags: `--runs <n>`, `--cache`, `--entry <path>`, `--reuse-outdir`, `--stages`. Output goes to a temp dir; compare medians from one invocation, not absolute times across sessions. |
| `bun run bench:ostia` | Run the statistical benchmarks in `scripts/bench-ostia.ts` with [ostia](https://github.com/metonym/ostia). |
| `bun run lint:changed` | Format and lint the files changed vs `main`, with fixes (`bun fmt`, `bun lint` and `svelte-lint`, each with `--changed`). Use this while iterating. |
| `bun fmt --check` / `bun lint` | Format check and lint across the repo, same as CI. No writes. |
| `bun run lint:svelte` | Lint the playground's `.svelte` files with [svelte-lint](https://github.com/metonym/svelte-lint), same as CI. |
| `bun run lint:all` | Format and lint the whole repo, with fixes. |
| `bun run knip` | Find unused files, exports, and dependencies, same as CI. |

CI runs the same selection on pull requests (`bivium plan`): unit tests a change can reach, and the e2e and inferred-types checks only when a change can reach them. bivium follows imports; a file that reads one of this repository's files from disk (a fixture, the schema) names it with `// @reads <glob>`, or the plan misses it. `src/`, `tests/*.test.ts`, and the build helpers are listed as `hermetic` in `bivium.config.ts`: their other disk reads are their caller's paths or temp directories. `bunx bivium why <test>` shows why a test was picked, and `bunx bivium check` lists anything the plan can't read.

Scope test runs to what you touched. The full test suite surfaces unrelated noise.

## How sveld works

The pipeline, end to end:

1. **Resolve the entry point.** [`get-svelte-entry.ts`](src/get-svelte-entry.ts) takes an explicit entry or falls back to `package.json#svelte`.
2. **Parse exports.** [`parse-exports.ts`](src/parse-exports.ts) reads the barrel (for example `src/index.js`) to learn which components are public and under what names; [`create-exports.ts`](src/create-exports.ts) builds the export map. With `glob: true`, every `.svelte` file under the entry directory is discovered instead.
3. **Parse each component.** [`ComponentParser.ts`](src/ComponentParser.ts) is the entry point; a parse runs four phases over one `ParserContext` ([`parser/context.ts`](src/parser/context.ts)):
   - [`prepare.ts`](src/parser/prepare.ts) parses the component via [`svelte-template-parse.ts`](src/svelte-template-parse.ts), a thin wrapper over svelte-ast's `parse()`, reads type annotations and hoisted bindings, and reads component-level JSDoc tags (`@event`, `@slot`, `@typedef`, ...) in [`component-tags.ts`](src/parser/component-tags.ts) with sveld's own [`comment-parser.ts`](src/parser/comment-parser.ts).
   - [`module-script.ts`](src/parser/module-script.ts) walks `<script context="module">` for module exports, including the top-level snippets it exports by name.
   - [`component-walk.ts`](src/parser/component-walk.ts) walks the instance script and the template in one pass for props, slots, events, contexts, bindings, and rest props.
   - [`finalize.ts`](src/parser/finalize.ts) settles events, slot props, and generics, records whole-component diagnostics, and builds the `ParsedComponent`. Its types live in [`model.ts`](src/model.ts).
4. **Write output.** The `writer/` modules turn `ParsedComponent` into artifacts:
   - [`writer-ts-definitions.ts`](src/writer/writer-ts-definitions.ts) + [`writer-ts-definitions-core.ts`](src/writer/writer-ts-definitions-core.ts) → `.d.ts`: a class extending `SvelteComponentTyped` (`format: "class"`, the default) or a `Component` declaration (`format: "component"`).
   - [`writer-json.ts`](src/writer/writer-json.ts) → `COMPONENT_API.json` (carries a `schemaVersion`).
   - [`writer-markdown.ts`](src/writer/writer-markdown.ts) and the `markdown-document` / `markdown-*-utils` modules → Markdown.
   - [`Writer.ts`](src/writer/Writer.ts) handles file I/O for emitted output; [`format-generated-ts.ts`](src/writer/format-generated-ts.ts) reindents generated `.d.ts` source (no external formatter dependency).

Orchestration and entry surfaces:

- [`plugin.ts`](src/plugin.ts) is the Vite plugin and holds `PluginSveldOptions`, `generateBundle`, and `writeOutput`. The plugin, the programmatic [`sveld.ts`](src/sveld.ts), and the [`cli.ts`](src/cli.ts) all funnel into `generateBundle` → `writeOutput`.
- [`project.ts`](src/project.ts) runs steps 2 and 3 for a whole bundle: a `Project` collects components ([`collect-components.ts`](src/collect-components.ts)), parses each file once (reusing the parse cache), checks `@example` blocks, resolves values read from other files ([`cross-file.ts`](src/cross-file.ts) runs the `CrossFilePass` each `resolve-*.ts` exports), then runs the bundle-wide checks ([`bundle-validation.ts`](src/bundle-validation.ts)). `generateBundle` is `Project.build()`; watch mode ([`watch.ts`](src/watch.ts)) keeps one `Project` and calls `update(changed)`.
- [`module-graph.ts`](src/module-graph.ts) is how a `Project` reads files other than its components: a `ModuleGraph` resolves import specifiers (extensions, `index` files, `.js` → `.ts`, path aliases via [`resolve-alias.ts`](src/resolve-alias.ts)) and caches directory listings and module parses for one build or watch session. [`module-exports.ts`](src/module-exports.ts) reads a module's exports through it, for the cross-file passes and the entry barrel's docs ([`parse-entry-exports.ts`](src/parse-entry-exports.ts)).
- [`index.ts`](src/index.ts) is the public export barrel: the default Vite plugin, `sveld`, `cli`, and `ComponentParser`.

Supporting modules: [`ast-guards.ts`](src/ast-guards.ts) (ESTree node type guards), [`element-tag-map.ts`](src/element-tag-map.ts) (HTML element → attribute/event maps for forwarded events and `$$restProps`), [`brands.ts`](src/brands.ts) and [`path.ts`](src/path.ts) (path types and normalization), [`validate.ts`](src/validate.ts) (`package.json` parsing).

Most feature work and bug fixes land in [`src/parser/*.ts`](src/parser) (the phases above, plus props, runes-props, events, slots, contexts, exports, jsdoc, rest-props, generics, type-resolution, and more) or in a writer. Parser helpers are plain functions that take the `ParserContext` first. When a change spans both, the parser produces the metadata and the writer decides how it renders.

## Conventions

`bun lint` enforces most of this in CI; the rest is by convention across `src/`. Config: [`bunfig.toml`](bunfig.toml). `bun fmt` uses 120-column lines.

- **No `any`.** `@typescript-eslint/no-explicit-any` is an error. Prefer `unknown` and narrow with a guard from [`ast-guards.ts`](src/ast-guards.ts). Add a guard there rather than casting inline; the parser leans on these to keep AST handling type-safe.
- **Hoist regexes to module scope.** A regex literal inside a function fails lint, unless it has the `g` or `y` flag. Declare it as a named top-level `const`; add a one-line comment only when the name doesn't already say what it matches or why.
- **Normalize paths; never compare raw separators.** CI runs on Windows, macOS, and Linux. Route paths through [`normalizeSeparators`](src/path.ts) and the branded helpers in [`brands.ts`](src/brands.ts) (`asNormalizedPath`, `asRelativeSourcePath`, `asSvelteEntryPoint`). The brands are compile-time tags that keep a normalized path from being confused with a raw one — keep a value branded once it's normalized instead of re-deriving it. Tests that touch file paths normalize separators too (see [`fixtures.test.ts`](tests/fixtures.test.ts)).
- **Use `node:` import specifiers.** `unicorn/prefer-node-protocol` is an error: `import { join } from "node:path"`, not `"path"`.
- **No barrel re-exports, namespace imports, or import cycles.** `export *`, namespace imports and `import/no-cycle` are errors. Export named bindings explicitly (see [`index.ts`](src/index.ts)).
- **No `await` inside loops and no `Array#forEach`.** `no-await-in-loop` and `unicorn/no-array-for-each` are errors. Build the work and `await Promise.all(...)`, or use a `for...of` with the awaits hoisted; use `for...of` / `map` instead of `forEach`.
- **ESM only.** `require()` and `module.exports` are errors, in the published bin launcher ([`scripts/cli-launcher.js`](scripts/cli-launcher.js)) too.
- **No parameter reassignment, default params last.** `no-param-reassign`, `@typescript-eslint/default-param-last`.
- Document non-obvious parser and build logic with a short comment explaining _why_ (see the bundling notes in [`scripts/build.ts`](scripts/build.ts) and the regex docblocks in `src/parser/`). Skip comments that restate the code.

Format with `bun fmt` (`bun run lint:changed`). It skips Markdown, YAML, the fixtures and the e2e projects.

Fixtures (`tests/fixtures/**`) and the downstream e2e projects (`tests/e2e/**`) run under relaxed lint rules on purpose. They hold odd or invalid component code to exercise the parser, and the fixture outputs record their source text and line numbers. Don't reformat them or "fix" their lint warnings. `svelte-lint` skips their `.svelte` files.

## Testing

Tests use the Bun test runner. They live in `tests/`, mostly one `*.test.ts` per `src/` module, plus the fixture and e2e harnesses below.

```sh
bun test                    # everything
bun test ComponentParser    # filter by file-path substring
bun test tests/path.test.ts # a single file
```

### Fixture snapshot tests

This is the primary way parser and writer behavior is pinned. Each directory under `tests/fixtures/` is one case:

```
tests/fixtures/<case-name>/
  input.svelte           # the component to parse (you write this)
  output.json            # parsed metadata (generated)
  output-class.d.ts      # emitted TypeScript definition, "class" format (generated)
  output-component.d.ts  # emitted TypeScript definition, "component" format (generated)
```

[`fixtures.test.ts`](tests/fixtures.test.ts) globs every `input.svelte`, parses it, and compares the result with the committed `output.json`, `output-class.d.ts`, and `output-component.d.ts` next to the input. A changed or missing output fails. `bun run test:update` rewrites the outputs instead, so `git diff` shows behavior changes directly; there's no separate snapshot file. The directory name becomes the `moduleName` (kebab-case → PascalCase: `runes-props-basic` → `RunesPropsBasic`). Only the few fixtures in `SOURCE_RANGE_FIXTURES` keep `source` ranges in `output.json`, so a change that shifts positions doesn't rewrite every golden.

**To add a case:** create `tests/fixtures/<case-name>/input.svelte` and run `bun run test:update -t "<case-name>"` to write its outputs. Review the generated `output.json` / `output-class.d.ts` / `output-component.d.ts`, confirm the `.d.ts` is what a consumer should see, and commit them as part of the change.

**When you change the parser or a writer,** expect existing fixture outputs to move. Run `bun run test:update`, inspect every diff with `git diff`, and commit only the changes that are an intentional result of your change.

Name cases after the behavior under test, grouping by feature prefix to match the existing layout (`runes-*`, `context-*`, `typedef-*`, `slot-*`, `forwarded-events-*`, `dispatched-events-*`). Add a focused case per behavior rather than overloading one fixture. Cover the syntax modes a change touches — there are parallel `legacy-*` and `runes-*` families because the same feature must work in both.

### JSON schema

[`schema/component-api.schema.json`](schema/component-api.schema.json) is the published JSON Schema for `COMPONENT_API.json`, and [`component-api-schema.test.ts`](tests/component-api-schema.test.ts) asserts the schema and real output stay in lockstep. **When you add or rename a field on a prop/slot/event/typedef/context** (for example a new `typeSource` value or a prop metadata field), update the schema and that test in the same change.

### Checks against an independent answer

A fixture records what sveld printed, so it can't say whether that was right. These tests compare sveld with something that knows the answer instead, over a table of inputs:

| Test | Compares sveld with |
| --- | --- |
| [`inferred-types`](tests/inferred-types.test.ts) | TypeScript's type for the same value, in every place a type is read from one |
| [`named-types`](tests/named-types.test.ts) | TypeScript, on whether each type the `.d.ts` names is declared in it |
| [`consumer-types`](tests/consumer-types.test.ts) | TypeScript, on code that uses the generated component |
| [`check-types`](tests/check-types.test.ts) | TypeScript's assignability, for the bump `--check` reports |
| [`module-semantics`](tests/module-semantics.test.ts) | Bun's exports of the same barrel, and TypeScript's path resolution |
| [`imported-values`](tests/imported-values.test.ts) | The same value declared in the component, and TypeScript's type for each entry export |
| [`spellings`](tests/spellings.test.ts) | Other ways to write the same prop, event, slot or context, alone and beside each other |
| [`equivalent-source`](tests/equivalent-source.test.ts) | Every fixture rewritten in a way that changes nothing |
| [`jsdoc-text`](tests/jsdoc-text.test.ts), [`names-and-text`](tests/names-and-text.test.ts) | The text and names as written |
| [`incomplete-jsdoc`](tests/incomplete-jsdoc.test.ts) | TypeScript, on whether the `.d.ts` survives a malformed tag |
| [`output-agreement`](tests/output-agreement.test.ts) | The JSON, the `.d.ts` and the Markdown with each other |
| [`build-paths`](tests/build-paths.test.ts), [`entry-points`](tests/entry-points.test.ts) | A fresh build with a cached or watched one, and the CLI with the config file, the API and the plugin |

When you fix a bug, first add its input to one of these tables. If the row fails, that's the regression test, and it covers every other column too.

### Adding a diagnostic

A new diagnostic kind touches several places. Change them in one commit:

- [`src/diagnostics.ts`](src/diagnostics.ts): the `SveldDiagnosticKind` union, its doc comment, and its severity and summary label in `DIAGNOSTIC_KINDS`
- The `recordDiagnostic` call that raises it, with the symbol's source range when there is one
- `@sveld-ignore` support: a prop-keyed kind registers in `recordPropSveldIgnore` ([`src/parser/diagnostics.ts`](src/parser/diagnostics.ts))
- The codes table in [`docs/ci.md`](docs/ci.md#diagnostic-codes), with the fix, and a mention where [`docs/jsdoc-tags.md`](docs/jsdoc-tags.md) covers the feature
- Cases in [`diagnostics.test.ts`](tests/diagnostics.test.ts) for what it flags and what it skips
- Fixture `output.json` files, which record diagnostics, so existing ones may move. Review them with `bun run test:update`

Run it against the carbon e2e project or carbon-components-svelte, and put what it found in the commit message (how many, which components, any false positives). A warning fails consumers' `strict` builds, so see [Versioning](#versioning) before releasing it.

### Checking output against a real library

`bun run test:e2e` regenerates the committed outputs under `tests/e2e/`, so `git diff tests/e2e` shows what a parser or writer change does to the carbon fixture. To check a library's current source, use the base-branch recipe in [`docs/ci.md`](docs/ci.md#without-a-committed-snapshot) with the published sveld as the base:

```sh
npx sveld@<published> --glob --json --stdout > base.json
bun <path-to-sveld>/dist/cli.js --glob --types=false --check=base.json
```

`--check` lists each changed prop, event, slot, or context type with its semver bump, without hand-diffing `.d.ts` files.

### Type checks

- `bun run typecheck` — `bun check` over `src/`, `tests/` and `scripts/`, then over the files [`tsconfig.excluded.json`](tsconfig.excluded.json) lists.
- `bun run test:fixtures-types` — type-checks the generated fixture outputs through [`tsconfig.fixtures.json`](tsconfig.fixtures.json), so a `.d.ts` that compiles in isolation but is wrong as a type is caught.
- `bun run test:types-matrix` — the same check for non-default options. [`scripts/typecheck-option-matrix.ts`](scripts/typecheck-option-matrix.ts) regenerates every fixture's `.d.ts` under each set in `OPTION_MATRIX` (currently one per `format`) and runs one `bun check` per set. A writer path that only one option reaches, such as `format: "component"`, is covered here and nowhere else. **When you add an emit option to `WriteTsDefinitionOptions`,** add a set for it.
- `bun run test:svelte-versions` — the `class` format promises Svelte 3, 4, and 5 support; [`scripts/typecheck-svelte-versions.ts`](scripts/typecheck-svelte-versions.ts) checks every legacy fixture's output against Svelte 3 and 4 as well. It skips runes fixtures only, so a fixture whose output needs Svelte 5 (`{#snippet}`, a `Snippet` type) must be in runes mode: use `$props()`, or add `<svelte:options runes />` to a component that has no props.
- `bun run test:inferred-types` — checks that an inferred prop type holds for its own component. [`scripts/check-inferred-types.ts`](scripts/check-inferred-types.ts) writes each type sveld inferred from a default or a `bind:this` back into a copy of the fixture (and of the carbon e2e project) as `@type`, runs svelte-check, and reports any default, `bind:this`, or assignment the type rejects. A `.d.ts` can compile and still be wrong this way: `<svg bind:this>` typed `HTMLElement`, or `["a"]` typed as the tuple `["a"]`.

### End-to-end tests

[`tests/test-e2e.ts`](tests/test-e2e.ts) (`bun run test:e2e`) links the locally built sveld (`bun link`) into each project under `tests/e2e/`, installs, and runs that project's `sveld` script (CLI fixtures) or `build` (Vite-based fixtures). When a project defines `typecheck`, the harness also runs `tsc` against generated `types/`, and when it defines `svelte-check`, it checks the consumer components under `test/` against them. These are real downstream consumers — `single-export`, `multi-export`, `multi-export-typed`, `glob`, `path-aliases`, `sveltekit`, `svelte5-vite`, and a large `carbon` fixture mirroring carbon-components-svelte. A failure means generated types don't compile in a real project. Build sveld first (`bun run build`) so the link resolves the current code. The link registry and the linked bin live in this checkout (`node_modules/.cache/e2e-link`, unless `BUN_INSTALL_GLOBAL_DIR` or `BUN_INSTALL_BIN` is set), so parallel checkouts don't link each other's build or collide on the global `sveld` bin. Linking and installing run one project at a time; the checks then run side by side, and each project's output prints as one block when it finishes. CI runs the e2e suite (`bun run test:e2e`) on all three OSes; run it locally too when changing output shape or export resolution.

### Svelte version coverage

A change to props, events, slots, or context handling should be exercised across the modes it affects: legacy `export let` / `<slot>` / `$$restProps`, and runes `$props()` / `$bindable()` / `{@render}` / snippets / callback props. The fixture families and the `svelte5-vite` e2e project (legacy + runes via the Vite plugin, both `class` and `component` `.d.ts` formats) exist to keep both paths honest. `single-export` also runs a second pass for `export { default } from` entry barrels; `multi-export-typed` runs a minimal-config types-only pass.

## Auditing upstream Svelte changes

Parser parity with svelte is svelte-ast's job: its tests compare its output with svelte/compiler's, and its weekly canary runs them, plus svelte's own parser tests, against `svelte@latest`. sveld's analysis can still miss new syntax (a new tag or block it doesn't walk). Do this pass whenever a new Svelte version lands, ad hoc:

1. **Get the changelog.** [`sveltejs/svelte`'s `CHANGELOG.md`](https://github.com/sveltejs/svelte/blob/main/packages/svelte/CHANGELOG.md) on GitHub, or pasted release notes, covering every version since sveld's `svelte` peer/dev dependency was last bumped.
2. **Filter to what a static parser cares about.** Keep entries about template syntax, tag/expression parsing, or AST shape (for example: new tag types, declaration/`{@const}` parsing edge cases, element special-casing like `svelte:window`). Drop runtime/compiler-output concerns sveld never touches: SSR/hydration, transitions, effects/batches/signals, reactivity internals, and CSS (sveld parses with `css: false`).
3. **Check current coverage per candidate.** For a parser fix, parse the `input.svelte` its PR adds under `packages/svelte/tests/parser-modern/samples/` (or `parser-legacy`) with `new ComponentParser().parseSvelteComponent(source, { moduleName, filePath })`. If it throws, the fix belongs in svelte-ast first: port it there, release, then bump `svelte-ast` here. For sveld's analysis, `grep -rn "<keyword>" src/parser/` for the node type, and confirm the walk (`component-walk.ts`) and the prop/event/slot readers handle it.
4. **Note gaps, don't guess fixes blind.** For anything not covered, name the specific module that should change and add a `tests/fixtures/<case-name>/input.svelte` reproducing the new syntax first (see [Fixture snapshot tests](#fixture-snapshot-tests)) before touching analysis code.
5. **Report findings before implementing**, since some upstream changes affect Svelte's compiler output only and have no parser-visible surface at all. Confirm with the user which gaps, if any, are worth a fix.
6. **Bump `svelte`** in `package.json` and [`playground/package.json`](playground/package.json) together, with a fixture for each new syntax sveld now reads.

## Build

[`scripts/build.ts`](scripts/build.ts) (`bun run build`) removes `dist/` and makes it the package root, so the published tarball is flat (no `lib/` prefix). It copies `README.md`, `LICENSE`, `schema/`, and the bin launcher ([`scripts/cli-launcher.js`](scripts/cli-launcher.js) becomes `dist/cli.js`, executable) in first, so a failed build never leaves a manifest next to missing assets. It then bundles `src/index.ts` / `src/cli-entry.ts` / `src/browser.ts` with `Bun.build` (minified ESM), rolls public types into only `dist/index.d.ts` and `dist/browser.d.ts` via [`scripts/bundle-dts.ts`](scripts/bundle-dts.ts) (TypeScript 6 Compiler API from `@typescript/typescript6`; intermediate per-file `.d.ts` stay in memory), and writes `dist/package.json`: a copy of the root manifest without `devDependencies` and `scripts`, with `./dist/*` paths rewritten to `./*` (and `bin` to a bare `cli.js`, which is the form npm wants). `dist/` is gitignored and is never committed. `bun run build -w` rebuilds on changes under `src/`.

The published binary is `dist/cli.js`, which enables Node's compile cache, dynamically imports the built `cli-entry.js`, and calls `cli`.

## Playground

[`playground/`](playground) is a standalone Svelte app, served and bundled by Bun, that runs sveld in the browser to preview generated output. It has its own `package.json` and dependencies:

```sh
cd playground
bun install
bun dev
```

It imports the parser and writers from `../src` directly, so source edits show up without a build step. `bun dev` runs Bun's dev server, compiling Svelte with [svelte-bun](https://github.com/metonym/svelte-bun), plus a plugin for Carbon's stylesheet in [`playground/scripts/dev-plugins.ts`](playground/scripts/dev-plugins.ts); `bun run build` ([`playground/scripts/build.ts`](playground/scripts/build.ts)) bundles to `dist/` and prerenders the page, and `bun preview` serves that build.

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every PR across Ubuntu, Windows, and macOS. On a PR, `bivium plan` first picks the tests the change can reach (see [Scripts](#scripts)); a push to `main` runs everything. Ubuntu also runs the repo-wide checks:

- Format and lint: `bun fmt --check`, `bun lint` and `bun run lint:svelte`
- `bivium check`, so the test plan can read every test's inputs
- `bun run knip` for unused files, exports, and dependencies
- `bun run typecheck` and `bun run test:fixtures-types`
- `bun run test:svelte-versions`
- `bun run test:inferred-types`, when the plan includes the e2e tests

Every OS builds, then runs the planned unit tests, `bun run test:types-matrix`, and, when the plan includes it, `bun run test:e2e`. After the e2e run, CI fails on Ubuntu if the regenerated `tests/e2e` outputs differ from what's committed, so commit them with the change that moves them. The diff ignores the generator's `version` and `svelteVersion` lines, so leave those out of a commit when they're the only change.

Run the matching scripts locally before pushing. The cross-platform matrix is why path normalization is non-negotiable — a separator bug passes on macOS and fails on Windows.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <subject>
```

- Common types: `fix`, `feat`, `docs`, `chore`, `test`, `refactor`.
- Scope is the area touched: `writer`, `parser`, `playground`, `deps-dev`, or a feature like `template`.
- Use `chore(playground)` for playground changes, even bug fixes. The playground doesn't ship in the package, and `fix` and `feat` commits go in the [release notes](#release-note-curation).
- Append `!` after the scope for breaking changes.
- Imperative mood, one concise line; move detail to the body, referencing issues with `Fixes #N`.

Examples (from the log):

```
fix(writer): parameterize context type for multiple `@template`s
chore(playground): replace `code-mirror` with `HighlightEditable`
chore(deps-dev): replace @typescript/native-preview with typescript@rc
```

## Submit a pull request

Sync your fork with upstream first:

```sh
git fetch upstream
git checkout main
git merge upstream/main
```

Push your branch and open a PR against `main` in `carbon-design-system/sveld`. Keep PRs focused, and include the regenerated fixture outputs and any schema updates your change requires.

## Maintainer guide

The following applies only to maintainers.

### Release

[`release.yml`](.github/workflows/release.yml) publishes to NPM with [provenance](https://docs.npmjs.com/generating-provenance-statements) when a tag starting with `v` is pushed. It installs, runs `bun run build`, then `npm publish --provenance --access public` from `dist/`.

#### Versioning

| Bump                 | When                                                                                                                                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Patch** (`0.35.1`) | Fixes, features, and performance. The default before 1.0                                                                                                                                                                                |
| **Minor** (`0.35.0`) | A change that breaks a consumer's existing build or output: a new diagnostic that fails `strict`, a removed option, a changed output format. `^0.x` ranges don't cross a minor, so consumers opt in. List it under **Breaking Changes** |
| **Major**            | Reserved for 1.0                                                                                                                                                                                                                        |

#### Checklist

1. Confirm the last published tag (for example `v0.35.1`).
2. List commits since that tag:

   ```sh
   git log v0.35.1..HEAD --format="%h %s" --no-merges
   ```

3. Curate the release notes (see below).
4. Bump [`package.json`](package.json) — `"version": "X.Y.Z"`.
5. Run `bun run build && bun test` on the release commit.
6. Commit, tag, and push (see [Publish](#publish)).
7. Once the publish workflow passes, create the GitHub release (see [Release notes](#release-notes)).

The GitHub release is the only record of a release's changes. Releases before 0.41.0 are in [`docs/archive/CHANGELOG.md`](docs/archive/CHANGELOG.md), which isn't updated.

#### Release-note curation

**Include** user-facing commits:

- `feat`, `fix`, and `perf`
- Breaking changes (`!` in the commit subject) under **Breaking Changes**
- Attribution: `(shortHash, #N)` when the commit came from a PR; `(shortHash)` otherwise. A rebase-merged commit doesn't carry `(#N)` in its subject, so look it up with `gh pr list --state merged --search <sha>`

**Exclude** internal work:

- `test(...)`, `chore(...)`, and `refactor(...)` unless the behavior change is user-visible
- `docs(readme)` unless the release is docs-only
- Dev-only script or bench tweaks
- E2e fixture modernization and snapshot harness refactors

**Section order** in the release notes:

1. **Breaking Changes** (omit the section when none)
2. **Features** (performance items go here, not a separate section)
3. **Fixes**

**Bullet format** — lowercase lead-in, backtick code identifiers, one line per commit:

```markdown
**Features**

- add persistent cross-run parse cache (`cache` option) (c258eae, #320)
- add `sveld --check` API-drift gate and semver classifier (7b3c175, #323)

**Fixes**

- keep `@template` generic when a referencing prop shares its `@slot` block (3d3b715, #319)
```

Combine commits only when the same PR was split across multiple commits.

#### Release notes

Write the GitHub release body directly; there's no notes file in the repo. Start with the curated bullets, then a `---` divider and narrative `##` sections for notable themes (new diagnostics, breaking changes, performance, new surfaces). Leave the release title empty and mark it Latest: `gh release create vX.Y.Z --notes-file <file> --latest`, with no `--title`.

Group by theme rather than by commit. Call out breaking changes and performance gains with concrete numbers when the commits provide them. End with **Upgrade notes** (migration steps and `npm i -D sveld@X.Y.Z`). Keep prose short; use paragraphs and bullet lists; no emoji.

Example skeleton:

```markdown
**Features**

- ...

**Fixes**

- ...

---

## Performance

...

## Upgrade notes

...
```

#### Publish

```sh
git commit -am "vX.Y.Z"
git tag -s vX.Y.Z -m vX.Y.Z
git push origin main vX.Y.Z
```

The tag push runs the publish workflow. Confirm it passed with `gh run list --workflow=release.yml -L1`, then check `npm view sveld version`, which can take a minute to show the new version.
