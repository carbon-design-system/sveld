# Troubleshooting

**A prop came out `any`.** Run with `--report-diagnostics` to see which props sveld couldn't infer, then add a `@type` tag or a TypeScript annotation. `--strict` fails CI on them. See [Diagnostics](ci.md#diagnostics).

**Consumers don't get the generated types.** Check that the types folder is in both `exports` and `files` in `package.json`. See [Publishing to npm](output.md#publishing-to-npm).

**Consumers on TypeScript 7.1 lose prop types, with no error.** This happens when your `.d.ts` files sit beside their components and the consumer's `tsconfig.json` lists a content mapper such as `@sveltejs/ts-content-mapper` without an `include`. TypeScript then reads `Button.svelte` instead of `Button.svelte.d.ts` ([by design](https://github.com/sveltejs/language-tools/issues/3324)). Regenerate the types with the latest sveld, which writes import paths that reach the `.d.ts`, or write them to a separate folder, as sveld does by default. For a published version you can't change, the consumer can limit the mapper to their own source:

```json
{
  "contentMappers": [{ "package": "@sveltejs/ts-content-mapper", "include": ["src/**/*"] }]
}
```

**Do I still need sveld with a content mapper?** For a JavaScript library, yes. A mapper type-checks `.svelte` source inside a TypeScript program. sveld writes `.d.ts` files that work without a mapper, types dispatched events and `$$restProps` from your JSDoc and markup, and generates the JSON and Markdown docs. A library written in `lang="ts"` can use `svelte-package` instead.

**`sveld: cannot resolve "..." from ...`.** An `export *` or named re-export points at a module or path alias that doesn't resolve to a file. Fix the specifier, or the `paths` entry it should match. This exits `2`.

**A path alias (`$lib`, `@components`, ...) isn't picked up.** sveld reads aliases only from `compilerOptions.paths` in the nearest `tsconfig.json` or `jsconfig.json`, walking up from the importing file. It doesn't read `vite.config.*` or `svelte.config.*`, so add the same aliases to `paths`. When a pattern has several targets, sveld uses the first that exists on disk (or the first, if none do). Among matching patterns, the longest prefix before the `*` wins, as in `tsc`.

**`require("sveld")` fails.** sveld is ESM-only. Use `import` or dynamic `import()`.

**`sveld.config.ts` fails to load.** It's loaded with a plain `import()`, so the runtime has to strip TypeScript: Bun, or Node 22.18+ / 23.6+. Use `sveld.config.js` or `.mjs` on older Node.

**`checkExamples` fails the run.** Checking TS/JS examples needs `typescript` 7+ and a `tsconfig.json`. Install them, or use `checkExamples: "syntax"` to check only `svelte`/`html` examples. See [Checking `@example` blocks](ci.md#checking-example-blocks).

**Does my Svelte version matter?** No. sveld parses `.svelte` files with [svelte-ast](https://github.com/metonym/svelte-ast), a standalone parser that produces `svelte/compiler`'s AST and is kept in parity with it by a differential test suite and a check against `svelte@latest`. Svelte 3, 4, and 5 components parse the same way regardless of the installed version.
