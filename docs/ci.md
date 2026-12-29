# CI

sveld has two CI gates: `--check` fails on API changes against a committed snapshot, and `--strict` fails on diagnostics (types that fell back to `any`, tags with nothing to attach to, broken `@example` code). They're independent and can run together.

- [Exit codes](#exit-codes)
- [API drift checks (`--check`)](#api-drift-checks---check)
- [Diagnostics](#diagnostics)
- [Diagnostic codes](#diagnostic-codes)
- [Ignoring diagnostics](#ignoring-diagnostics)
- [Checking `@example` blocks](#checking-example-blocks)
- [Machine-readable output](#machine-readable-output)
- [GitHub Actions annotations](#github-actions-annotations)

## Exit codes

| Code | Meaning |
| ---- | ------- |
| `0`  | Done. |
| `1`  | Problems found: a component failed to parse (without `--fail-fast`, the other components' output is still written), a breaking API change under `--check`, diagnostics under `--strict`, or a `--check` snapshot from another `schemaVersion`. |
| `2`  | Called wrong, or the run couldn't finish: an unknown flag or bad flag value, a missing entry, config file or `--check` snapshot, an unresolvable re-export or path alias, or an unrecoverable error. |

Every failure that applies is reported, and `2` wins over `1`. `sveld()` returns the same code as `exitCode`, and each reason that applied as `failures` (`"parse-error"`, `"breaking-change"`, `"diagnostics"`, `"outdated-snapshot"`, `"missing-snapshot"`), without setting `process.exitCode`.

With `--format=json`, an exit `2` prints one object on stdout instead of a message on stderr:

```json
{ "schemaVersion": 1, "ok": false, "error": { "kind": "usage", "message": "sveld: unknown flag \"--markdwon\". Did you mean \"--markdown\"? Run sveld --help for a list of available flags." } }
```

`kind` is `usage`, `config`, `entry`, `unresolved-module` or `failure`.

Before 0.41.0, sveld exited `1` for a usage error, `2` for a generation failure, `3` for a breaking change and `4` for `--strict` diagnostics.

## API drift checks (`--check`)

`--check` diffs the parsed API against a committed `COMPONENT_API.json`, assigns a semver bump to each change, and exits `1` on a breaking one.

1. Generate and commit the snapshot: `npx sveld --json`, then commit `COMPONENT_API.json`.
2. Run `npx sveld --check` in CI.

```
sveld --check: 2 API changes detected against "COMPONENT_API.json".
Suggested semver bump: major.

  Button
    [BREAKING] prop "target" added (required)
    [BREAKING] prop "href" removed
```

| Change                                                          | Bump                             |
| --------------------------------------------------------------- | -------------------------------- |
| Component added                                                 | `minor`                          |
| Component removed                                               | `major`                          |
| Prop/export added (optional)                                    | `minor`                          |
| Prop/export added (required)                                    | `major`                          |
| Prop/export removed                                             | `major`                          |
| Prop/export became required                                     | `major`                          |
| Prop/export became optional                                     | `minor`                          |
| Prop type widened (union gained a member)                       | `minor`                          |
| Prop type narrowed (union lost a member)                        | `major`                          |
| Export or `const`/`function` prop type widened                  | `major`                          |
| Export or `const`/`function` prop type narrowed                 | `minor`                          |
| Prop object gained an optional field                            | `minor`                          |
| Prop object field became optional                               | `minor`                          |
| Prop object gained a required field, or lost a field            | `major`                          |
| Prop object field became required                               | `major`                          |
| Prop/export type changed (anything else)                        | `major`                          |
| Callback prop gained a trailing param                           | `minor`                          |
| Callback prop param widened, or became optional                 | `major`                          |
| Callback prop param narrowed, or return type widened            | `minor`                          |
| Function type lost a param                                      | `major`                          |
| Prop array became `readonly`                                    | `minor`                          |
| Tuple changed length                                            | `major`                          |
| Prop gained a writable binding (`bind:`-able)                   | `minor`                          |
| Prop lost a writable binding                                    | `major`                          |
| Prop/export default value changed (type unchanged)              | `patch`                          |
| `@deprecated` added                                             | `minor`                          |
| `@deprecated` removed                                           | `patch`                          |
| Prop moved to or from an `export const`/`export function`       | `major`                          |
| Export `constant` or prop `reactive` flag flipped               | `minor`                          |
| Event/slot added                                                | `minor`                          |
| Event/slot removed                                              | `major`                          |
| Event detail / slot props type widened (union gained a member)  | `major`                          |
| Forwarded event type changed (compared as the listener sees it) | as for an event detail           |
| Event detail / slot props object gained a field                 | `minor`                          |
| Event detail / slot props object lost a field                   | `major`                          |
| Event detail / slot props field or array became `readonly`      | `major`                          |
| Event detail / slot props type narrowed (union lost a member)   | `minor`                          |
| Event detail / slot props type otherwise changed                | `major`                          |
| Context added                                                   | `minor`                          |
| Context removed                                                 | `major`                          |
| Context property added                                          | `minor`                          |
| Context property removed                                        | `major`                          |
| Context property became optional                                | `major`                          |
| Context property became required                                | `minor`                          |
| Context property type or whole-context type changed             | as for an event detail           |
| `@restProps` added to a component that had none                 | `minor`                          |
| `@typedef` added                                                | `minor`                          |
| `@typedef` removed, or its type parameters changed              | `major`                          |
| `@typedef` type changed                                         | by where it's used (below)       |
| `generics`, `@restProps`, or `@extends` changed                 | `major` (not classified further) |
| Entry export removed, or its kind changed                       | `major`                          |
| Entry export added                                              | `minor`                          |
| Entry export type changed                                       | as for a module export           |
| Description-only change                                         | not reported                     |

A consumer writes a `let` prop and reads everything else: an export, a `const` or `function` accessor, an event detail, slot props, and a context. Widening a type is safe where the consumer writes it, and breaking where the consumer reads it, since code that handles every old member breaks on a new one. Narrowing is the reverse.

Types are compared after comments are dropped and whitespace is collapsed, so a change in layout or doc comments isn't reported. A function type or object-type literal is compared by its parts, also when it's one member of a union. So `() => void` to `(() => void) | undefined` on a prop is `minor`: the union gained `undefined`, and the function itself is the same.

A function's params run the other way from the function. A callback prop is written by the consumer and called by the component, so the consumer's callback reads each param and writes the return value. A function in slot props or an export is called by the consumer, so the consumer writes each param and reads the return. Param names don't count, and a callback typed to return `void` may return anything.

`T[]` and `Array<T>` are the same type, as are `readonly T[]` and `ReadonlyArray<T>`. Arrays and tuples are compared element by element. A `readonly` array accepts a mutable one, so gaining `readonly` widens the type.

Other union members are compared as text, except DOM element types: a member covered by its supertype in the other union, like `HTMLTableElement` next to `HTMLElement`, doesn't count as gained or lost. So `null | HTMLElement | HTMLTableElement` to `null | HTMLElement` isn't reported, and `HTMLDivElement` to `HTMLElement` is a widening (`minor` for a prop, `major` for an event detail).

A changed `@typedef` is judged by where the consumer meets it, in any component, including through `import("./A.svelte").Name`. In a `let` prop, the consumer writes it, and the prop rules apply. In an event detail or slot props, the consumer reads it, and the event detail rules apply. Some uses count both ways: a bindable prop, a module export, a context, any type that holds a callback, and a typedef nothing uses. These take the stricter result. A typedef inherits the uses of every typedef that mentions it. Doc comments and layout inside the type don't count as a change.

Entry exports are the constants, functions and types the entry barrel exports besides components. They're compared when [`documentExports`](options.md) is on, and listed under `*`.

A context change names the context key and the property, one line per property:

```
  Modal
    [BREAKING] context "carbon:Modal" property "isInitialFocus" removed
    [additive] context "carbon:Modal" property "open" added
```

Marking a public member [`@internal`](jsdoc-tags.md#ignore--internal) counts as removing it. A context that is an implementation detail, like one only the library's own components read, should be tagged `@internal` on its [`setContext` call](jsdoc-tags.md#ignore--internal) so `--check` never sees it.

- `--check` never writes the snapshot. To update it, run `sveld --json` (or `sveld --json --check`) and commit the file.
- A missing snapshot exits `2`, so a mistyped path can't pass CI. The exception is `sveld --json --check`, which writes it in the same run, prints a notice, and exits `0`.
- `--check=<path>` diffs against another file. The default is `jsonOptions.outFile`, or `COMPONENT_API.json`.
- Only `major` changes fail by default. `--check-level=minor` or `--check-level=patch` lowers the threshold; lower changes are always reported.
- A snapshot with a different `schemaVersion` isn't diffed. `--check` reports a `kind: "schema"` change and exits `1`; regenerate the snapshot with `sveld --json`.

### Without a committed snapshot

A library that doesn't commit `COMPONENT_API.json` can diff against its base branch instead. Build the snapshot from the base branch with `--stdout`, which writes nothing else, then check the pull request against it:

```yaml
- uses: actions/checkout@v7
  with:
    ref: ${{ github.base_ref }}
- run: npm ci
- run: npx sveld --json --stdout > "$RUNNER_TEMP/base-api.json"
- uses: actions/checkout@v7
- run: npm ci
- run: npx sveld --types=false --check="$RUNNER_TEMP/base-api.json"
```

Each side installs its own sveld, so a pull request that only bumps sveld reports what the new version changes in the generated API, like a `bind:this` prop's type. Pass the same flags (`--glob`, `--entry`) to both runs. If the two sveld versions write a different `schemaVersion`, the check exits `1` instead of diffing.

From Node, pass `check: true` (or a path). The result is on `SveldResult.check`, and `formatCheckReport(check)` renders the text above. See [Node API](options.md#node-api).

## Diagnostics

sveld collects diagnostics on every run: props that fall back to `any`, context values typed `any`, `@event` tags with nothing dispatching them, syntax sveld can't model, and more. They're always in `SveldResult.diagnostics`, each with a `code`, `severity`, `component`, `message`, and a `source` range when sveld has a stable position.

Nothing is printed by default. `--report-diagnostics` (`reportDiagnostics: true`) prints a grouped summary to `stderr`:

```
sveld: 2 diagnostics (0 errors, 2 warnings).

Props without inferred types (1):
  ./Button.svelte
    - Prop "title" type could not be inferred; falling back to "any". (./Button.svelte:22:2) [sveld/prop-unknown-type]

@event tags with no dispatch or callback (1):
  ./Button.svelte
    - @event "save" has no matching dispatch or callback prop. (./Button.svelte:9:5) [sveld/event-no-source]
```

`--strict` (`strict: true`) prints the same summary and exits `1` when any diagnostic remains. `--strict=errors` (`strict: "errors"`) fails only on `error`-severity diagnostics and lets warnings through.

```sh
npx sveld --json --strict
npx sveld --json --strict=errors
```

Severities: `error` means sveld emitted broken or incomplete output (a syntax it skipped, a type that didn't parse, a missing `@extendProps` target). `warning` means a type fell back to `any` or something was left out of the docs.

## Diagnostic codes

Codes are stable, so use them (not `message`) in config and scripts.

| Code                                | Severity  | Fix                                                                                                                                                                                                                                                                                                           |
| ----------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sveld/prop-unknown-type`           | `warning` | Add a TypeScript annotation, a `@type` tag, or an initializer sveld can infer a type from.                                                                                                                                                                                                                    |
| `sveld/context-any-type`            | `warning` | Annotate the `setContext` value (or the variable it reads) with `@type` or a TypeScript type.                                                                                                                                                                                                                 |
| `sveld/bind-this-type-mismatch`     | `warning` | Declare the element type `bind:this` binds (the message suggests it), or remove the `HTMLElement` or element type the prop is never bound to. The declared type ships as written.                                                                                                                             |
| `sveld/slot-missing-type`           | `warning` | Add the `{Type}` to the `@slot`/`@snippet` tag (e.g. `@slot {{}} name`). Until then it's `Record<string, never>`.                                                                                                                                                                                             |
| `sveld/slot-not-rendered`           | `warning` | Render the slot (`<slot name>` or `{@render}`), or remove the stale `@slot`/`@snippet` tag. If the name is the first word of a default slot's description, write `@slot {{}} - description`.                                                                                                                  |
| `sveld/event-no-source`             | `warning` | Dispatch the event, forward it (`on:name`), or add a matching `on<name>` callback prop. Otherwise remove the stale `@event` tag.                                                                                                                                                                              |
| `sveld/dispatch-escapes`            | `warning` | The dispatcher is passed somewhere sveld can't follow (a package import, a local function, a computed event name, or passed on again). Document its events with `@event`, then add `@sveld-ignore sveld/dispatch-escapes` to the dispatcher's JSDoc.                                                          |
| `sveld/example-compile-error`       | `error`   | Fix the `@example` TS/JS block so it type-checks, or remove it.                                                                                                                                                                                                                                               |
| `sveld/example-syntax-error`        | `error`   | Fix the `@example` `svelte`/`html` markup so it parses, or remove it.                                                                                                                                                                                                                                         |
| `sveld/syntax-skipped`              | `error`   | Rewrite the flagged syntax in a form sveld can model. The message says what was skipped.                                                                                                                                                                                                                      |
| `sveld/type-syntax-error`           | `error`   | Fix the JSDoc `{type}` so it parses as TypeScript: close the bracket, drop the trailing `\|`, turn a `//` comment into `/* */` (it would comment out the rest of the `.d.ts` line), or rewrite closure syntax (`{?string}` as `{string \| null}`, `{Array.<string>}` as `{string[]}`). Until then it's `any`. Also raised when a `@param`, `@typedef`, `@callback`, `@template`, `@generics` or `@restProps` has a missing or malformed name or type; sveld reads the tag without its type, or skips it when the name is the problem. |
| `sveld/rest-props-unresolved`       | `warning` | Spread rest props onto a plain element (or `svelte:element`), or add `@restProps`.                                                                                                                                                                                                                            |
| `sveld/context-duplicate-key`       | `warning` | Remove the duplicate `setContext` call or give it a distinct key. Only the first call's shape is used.                                                                                                                                                                                                        |
| `sveld/context-key-unresolved`      | `warning` | Use a string literal, a `const` string, `Symbol()`, or an `export const` from a relative module as the key. Otherwise the context is left out.                                                                                                                                                                |
| `sveld/context-value-unresolved`    | `warning` | Pass an object literal, a typed variable, or a `svelte/store` store as the value. Otherwise the context is left out.                                                                                                                                                                                          |
| `sveld/spread-unresolved`           | `warning` | Spread a local object literal or a variable with a resolvable type. Otherwise the type widens to `Record<string, any>`.                                                                                                                                                                                       |
| `sveld/export-unresolved`           | `warning` | Export a local declaration directly. Move re-exports and classes into `<script context="module">`, where sveld writes them to the `.d.ts`.                                                                                                                                                                    |
| `sveld/module-export-conflict`      | `warning` | Rename the module-script export. `default` always collides with the component, and a name matching `<Name>Props`/`<Name>Exports` breaks the `.d.ts`.                                                                                                                                                          |
| `sveld/extend-props-target-missing` | `error`   | Point `@extendProps` at a file that exists, and for a `.svelte` target, name its `<Name>Props` type exactly.                                                                                                                                                                                                  |
| `sveld/extend-props-duplicate`      | `warning` | Remove the extra `@extendProps` tag. Only the last one is used.                                                                                                                                                                                                                                               |
| `sveld/extend-props-override`       | `warning` | Rename the prop, or accept that it overrides the target's prop of the same name.                                                                                                                                                                                                                              |
| `sveld/jsdoc-unknown-tag`           | `warning` | Fix the tag name if it's a typo (`@depreacted`). Otherwise no action needed; the tag passes through.                                                                                                                                                                                                          |
| `sveld/typedef-duplicate`           | `warning` | Rename one of the `@typedef`/`@callback` declarations. Only the later one is kept.                                                                                                                                                                                                                            |
| `sveld/property-duplicate`          | `warning` | Remove the duplicate `@property`. Only the later one is kept.                                                                                                                                                                                                                                                 |
| `sveld/generics-conflict`           | `warning` | Give each `@generics`/`@template` declaration a distinct name.                                                                                                                                                                                                                                                |
| `sveld/event-description-ambiguous` | `warning` | Put the description above its `@event` tag, indent it as a continuation, or give each event its own comment block.                                                                                                                                                                                            |
| `sveld/jsdoc-tag-dropped`           | `warning` | Move the tag next to a `@slot`/`@snippet`/`@event`/`@typedef`/`@callback` in the same block so it has something to attach to.                                                                                                                                                                                 |
| `sveld/internal-typedef-referenced` | `error`   | Remove `@internal` from the typedef, or stop referencing it from public types.                                                                                                                                                                                                                                |
| `sveld/cross-file-unresolved`       | `warning` | Only from [`sveld/browser`](options.md#browser)'s standalone parse: an imported value needs the imported file. Run the full build, or inline the value.                                                                                                                                                       |
| `sveld/export-ambiguous`            | `warning` | Two `export *` statements in the entry barrel bring in the same name, so it's not exported. Export it explicitly from the barrel. Only with `documentExports`.                                                                                                                                                |

The list is also exported as `DIAGNOSTIC_CODES`.

## Ignoring diagnostics

An ignored diagnostic never fails `--strict`. It stays in `SveldResult.diagnostics` with `ignored: true`, is left out of the printed summary, and is tallied in its header: `sveld: 1 diagnostic (0 errors, 1 warning) (1 ignored).`

**Config matchers.** `diagnostics.ignore` takes `{ code?, component?, name? }` objects. Every field you set must match; an omitted field matches anything. `component` is a glob (`*` within a path segment, `**` across segments).

```js
// sveld.config.js
export default defineConfig({
  diagnostics: {
    ignore: [
      // Every prop-unknown-type diagnostic under legacy/.
      { code: "sveld/prop-unknown-type", component: "./legacy/**" },
      // One named symbol, anywhere.
      { name: "internalOnly" },
    ],
  },
});
```

**Inline.** `@sveld-ignore <code>` in the JSDoc of the prop, `@event` tag, context variable, or event dispatcher it applies to. A bare `@sveld-ignore` suppresses every diagnostic for that symbol.

```svelte
<script>
  /**
   * @sveld-ignore sveld/prop-unknown-type
   */
  export let value;
</script>
```

## Checking `@example` blocks

`@example` blocks are plain text, so a renamed prop can leave them broken unnoticed. `checkExamples: true` (`--check-examples`) checks them:

- `js`/`ts`/`jsx`/`tsx` fences, untagged fences, and unfenced code run through the TypeScript program and report `sveld/example-compile-error`. This catches renamed or removed symbols and wrong argument counts. It's not a full type check.
- `svelte`/`html` fences are parsed with sveld's template parser ([svelte-ast](https://github.com/metonym/svelte-ast)) and report `sveld/example-syntax-error` for malformed markup (a mismatched closing tag, an unterminated attribute). Props and expression types aren't checked; use `svelte-check` in your own tests for that.
- Unfenced markup (a body starting with `<`) and other fence languages are skipped.

```
@example blocks that failed to compile (1):
  ./Component.svelte
    - Line 1: Cannot find name 'formatValue'. [sveld/example-compile-error]
```

The TS/JS check needs `typescript` 7+ (for its async API: `typescript/async`, or `typescript/unstable/async` in 7.0) and a `tsconfig.json`. If either is missing, the run fails instead of skipping examples: `sveld()` throws and the CLI exits `2`. With TypeScript 7.1, the check runs the content mappers your `tsconfig.json` lists, as `tsc --runExternalCode` does, so an example can import a `.svelte` file. `checkExamples: "syntax"` (`--check-examples=syntax`) runs only the markup check and never loads TypeScript.

Both are `error` severity, so `--strict` or `--strict=errors` fails CI on a broken example.

## Machine-readable output

`--format=json` switches the `--check` report (on `stdout`) and the diagnostics summary (on `stderr`) to JSON:

```sh
sveld --check --format=json | jq '.bump'
sveld --check --format=json | jq '.changes[] | select(.bump == "major")'
```

```json
{
  "kind": "check-report",
  "schemaVersion": 1,
  "snapshotExists": true,
  "snapshotFile": "COMPONENT_API.json",
  "changes": [
    { "component": "Button", "kind": "prop", "name": "target", "bump": "major", "message": "prop \"target\" added (required)" },
    { "component": "Modal", "kind": "context", "name": "carbon:Modal", "property": "isInitialFocus", "bump": "major", "message": "context \"carbon:Modal\" property \"isInitialFocus\" removed" }
  ],
  "bump": "major"
}
```

A `context` change carries the context key in `name` and, when it is about one property, that property in `property`.

The diagnostics envelope is `{ "kind": "diagnostics", "schemaVersion": 1, "diagnostics": [...] }` and includes ignored diagnostics with `ignored: true`. Each envelope has its own `schemaVersion`, separate from `COMPONENT_API.json`'s.

## GitHub Actions annotations

In a workflow, `--format=github` (`format: "github"`) prints each diagnostic as an [annotation](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#setting-a-warning-message) before the usual summary. GitHub places it on the line in the pull request's diff and lists it in the run's summary, so a finding doesn't hide in the job log.

```yaml
- run: npx sveld --json --strict --format=github
```

```
::warning file=src/Card/Card.svelte,line=90,col=5,endLine=90,endColumn=35,title=sveld/context-any-type::Context "carbon:Card" property "part" has no type annotation; defaulted to "any".
sveld: 1 diagnostic (0 errors, 1 warning).
...
```

- `error` diagnostics become `::error`, `warning` ones `::warning`. The title is the [diagnostic code](#diagnostic-codes).
- Paths are relative to `GITHUB_WORKSPACE` (the repository root on a runner), or to the working directory when it isn't set. Run sveld from the repository root, or set `GITHUB_WORKSPACE`, so they match the checkout.
- A diagnostic without a `source` range annotates its file without a line. An `ignored` one is left out.
- GitHub shows only the first 10 errors and 10 warnings per step, so sveld prints errors first.
- Annotations go to `stderr` with the summary, so `--stdout` still has `stdout` to itself. The `--check` report is unchanged.
- Nothing switches this on by itself, not even `GITHUB_ACTIONS`: `--format` is the only way, so a local run and CI print the same thing.
