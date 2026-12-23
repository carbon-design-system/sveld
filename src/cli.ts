import { existsSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { asSvelteEntryPoint } from "./brands";
import { resolveSvelteEntry } from "./get-svelte-entry";
import { LastRunStore } from "./last-run";
import { closestMatch } from "./levenshtein";
import {
  loadConfigOption,
  mergeConfig,
  type SveldConfig,
  type SveldRuntimeOptions,
  validateOptions,
} from "./load-config";
import { setQuiet } from "./logger";
import { normalizeSeparators } from "./path";
import { UnresolvedModuleError } from "./resolve-alias";
import { reportDiagnostics } from "./report-diagnostics";
import { type RecordedRun, recordRun } from "./tracked-fs";

// Used only when nothing configures an entry.
const FALLBACK_ENTRY = "src/index.js";

// invariant: 1 means the run finished and found problems; 2 means it
// couldn't do what it was asked, which wins over 1.
const EXIT_CODES = {
  SUCCESS: 0,
  PROBLEMS: 1,
  USAGE_OR_FAILURE: 2,
} as const;

// Named in `--format=json`'s `error.kind`, since exit 2 alone doesn't
// say which way the run was called wrong or failed.
type ErrorKind = "usage" | "config" | "entry" | "unresolved-module" | "failure";

const ERROR_SCHEMA_VERSION = 1;

// Only set by `--format=json`, so a usage error can be JSON before the
// options parse.
function argvWantsJson(argv: readonly string[]): boolean {
  return argv.some((arg, i) => arg === "--format=json" || (arg === "--format" && argv[i + 1] === "json"));
}

const HELP_TEXT = `Usage: sveld [options]

Generate TypeScript definitions and component documentation for a Svelte
library. With no flags, only TypeScript definitions are generated for the
entry resolved from package.json#svelte.

--entry, --config, --cache, --check, --types-format, --format, and
--check-level accept their value as --flag=value or as a separate --flag
value argument.

Options:
  --entry=<path>        Entry point to uncompiled Svelte source (default: package.json "svelte" field)
  --config=<path>       Load this config file (relative to the working directory) instead of discovering sveld.config.{js,mjs,ts}
  --glob                Analyze all *.svelte files instead of the entry barrel
  --types               Generate TypeScript definitions (default: true)
  --json                Generate component documentation in JSON format
  --markdown            Generate component documentation in Markdown format
  --fail-fast           Abort the run when a single component fails to parse
  -q, --quiet           Suppress progress logs (errors, the diagnostics summary, and the --check report are unaffected)
  --stdout              Print the document from exactly one of --json or --markdown to stdout and write nothing to disk (rejects --types and --check)
  --cache[=<path>]      Persist parsed output and skip re-parsing unchanged files (on by default, default path: node_modules/.cache/sveld/parse-cache.json; pass --cache=false to disable)
  --check-examples[=syntax]  Check @example blocks: TS/JS against the TypeScript program, svelte/html markup against svelte-ast; --check-examples=syntax runs only the markup path and never loads TypeScript
  --report-diagnostics  Print unresolved-type diagnostics to stderr
  --strict[=errors]     Exit with code 1 when diagnostics exist (implies --report-diagnostics); --strict=errors only fails on error-severity diagnostics
  --types-format=<format>  ".d.ts" output format: "class" (default) or "component" (Svelte 5 Component<...>)
  --types-index-types    Sets typesOptions.indexTypes; also re-exports generated types from index.d.ts (pass --types-index-types=false to disable)
  --check[=<path>]      Diff the parsed API against a committed snapshot; exit 1 on a breaking change (default path: COMPONENT_API.json)
  --check-level=<major|minor|patch>  Minimum bump --check fails the run on (default: major)
  --format=<text|json|github>  Output format for the --check report and the diagnostics summary (default: text); github also prints each diagnostic as a GitHub Actions annotation
  -h, --help            Print this help message and exit
  -v, --version         Print the installed sveld version and exit

Exit codes:
  0  done
  1  problems found: a component that failed to parse, a breaking API
     change under --check, diagnostics under --strict, or a --check
     snapshot from another schemaVersion
  2  called wrong, or couldn't finish: an unknown flag or bad value, a
     missing entry, config file or --check snapshot, an unresolvable
     re-export or path alias, or an unrecoverable error

For agents and scripts:
  Run with --format=json and read stdout. --check prints its report as
  one object ({ kind: "check-report", schemaVersion, bump, changes });
  --report-diagnostics and --strict print { kind: "diagnostics",
  schemaVersion, diagnostics } on stderr. An exit 2 prints
  { schemaVersion, ok: false, error: { kind, message } } on stdout, where
  kind is usage, config, entry, unresolved-module or failure.
`;

type CliFlagResult =
  | { kind: "option"; option: Partial<SveldRuntimeOptions> }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "unknown"; arg: string; suggestion?: string }
  | { kind: "usage-error"; message: string };

// Only for suggesting a fix for a typo'd flag.
const KNOWN_FLAGS = [
  "help",
  "version",
  "glob",
  "types",
  "json",
  "markdown",
  "quiet",
  "stdout",
  "strict",
  "report-diagnostics",
  "check-examples",
  "fail-fast",
  "entry",
  "config",
  "cache",
  "check",
  "check-level",
  "types-format",
  "types-index-types",
  "format",
];

const SHORT_FLAGS = new Map([
  ["-h", "--help"],
  ["-v", "--version"],
  ["-q", "--quiet"],
]);

const UPPERCASE_RE = /[A-Z]/g;

// These never consume the next argument as a value.
const BOOLEAN_FLAGS = new Set([
  "glob",
  "types",
  "json",
  "markdown",
  "quiet",
  "stdout",
  "strict",
  "report-diagnostics",
  "check-examples",
  "fail-fast",
  "types-index-types",
]);

// Only these also take their value as the next argument.
const SPACE_SEPARATED_VALUE_FLAGS = new Set([
  "entry",
  "config",
  "cache",
  "check",
  "types-format",
  "format",
  "check-level",
]);

// These error without a value, instead of using a bare default.
const REQUIRES_VALUE_FLAGS = new Set(["entry", "config", "types-format", "format", "check-level"]);

// camelCase is kebab-cased first, so `--failFast` suggests `--fail-fast`.
function suggestFlag(rawFlag: string): string | undefined {
  const kebab = rawFlag.replace(UPPERCASE_RE, (letter) => `-${letter.toLowerCase()}`);
  return closestMatch(kebab, KNOWN_FLAGS);
}

function parseCliFlag(
  arg: string,
  rawNextArg: string | undefined,
): { result: CliFlagResult; consumedNext: boolean; flag: string } {
  const eqIndex = arg.indexOf("=");
  const flag = eqIndex === -1 ? arg.slice(2) : arg.slice(2, eqIndex);
  let value: string | boolean = eqIndex === -1 ? true : arg.slice(eqIndex + 1);
  let consumedNext = false;

  if (eqIndex === -1 && SPACE_SEPARATED_VALUE_FLAGS.has(flag)) {
    if (rawNextArg !== undefined && !rawNextArg.startsWith("--") && !SHORT_FLAGS.has(rawNextArg)) {
      value = rawNextArg;
      consumedNext = true;
    } else if (REQUIRES_VALUE_FLAGS.has(flag)) {
      return {
        result: {
          kind: "usage-error",
          message: `sveld: --${flag} requires a value (pass --${flag}=<value> or --${flag} <value>).`,
        },
        consumedNext: false,
        flag,
      };
    }
  }

  return { result: parseCliFlagValue(flag, value, arg), consumedNext, flag };
}

// Enum-valued flags pass through unchecked here, since `cli()` checks them
// once the config file is merged in, and reports a bad value as a
// usage error.
function unchecked<T extends string>(value: string | boolean): T {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- `cli()` validates the value after merging the config file.
  return value as T;
}

function parseCliFlagValue(flag: string, value: string | boolean, arg: string): CliFlagResult {
  const option = (partial: Partial<SveldRuntimeOptions>): CliFlagResult => ({ kind: "option", option: partial });
  const isTrue = value === true || value === "true";
  const stringValue = typeof value === "string" ? value : undefined;

  switch (flag) {
    case "help":
      return { kind: "help" };
    case "version":
      return { kind: "version" };
    case "glob":
    case "types":
    case "json":
    case "markdown":
    case "quiet":
      return option({ [flag]: isTrue });
    case "stdout":
      if (isTrue) return option({ stdout: true });
      if (value === "false") return option({ stdout: false });
      return { kind: "usage-error", message: `sveld: --stdout does not take a value; got "${value}".` };
    case "strict":
      if (isTrue) return option({ strict: true });
      if (value === "false") return option({ strict: false });
      return option({ strict: unchecked<"errors">(value) });
    case "report-diagnostics":
      return option({ reportDiagnostics: isTrue });
    case "check-examples":
      if (isTrue) return option({ checkExamples: true });
      if (value === "false") return option({ checkExamples: false });
      return option({ checkExamples: unchecked<"syntax">(value) });
    case "fail-fast":
      return option({ failFast: isTrue });
    case "entry":
      return option(stringValue === undefined ? {} : { entry: stringValue });
    case "config":
      return option(stringValue === undefined ? {} : { config: stringValue });
    case "cache":
      if (value === "false") return option({ cache: false });
      return option({ cache: stringValue ?? true });
    case "check":
      if (value === "false") return option({ check: false });
      return option({ check: stringValue ?? true });
    case "types-format":
      return option(
        stringValue === undefined ? {} : { typesOptions: { format: unchecked<"class" | "component">(stringValue) } },
      );
    case "types-index-types":
      return option({ typesOptions: { indexTypes: isTrue } });
    case "format":
      return option(stringValue === undefined ? {} : { format: unchecked<"text" | "json" | "github">(stringValue) });
    case "check-level":
      return option(
        stringValue === undefined ? {} : { checkLevel: unchecked<"major" | "minor" | "patch">(stringValue) },
      );
    default:
      return { kind: "unknown", arg, suggestion: suggestFlag(flag) };
  }
}

export type CliParseResult =
  | { kind: "options"; options: SveldRuntimeOptions }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "unknown"; arg: string; suggestion?: string; positionalHint?: boolean }
  | { kind: "usage-error"; message: string };

export function parseCliOptions(argv: string[]): CliParseResult {
  let options: SveldRuntimeOptions = {};
  let previousFlagWasBoolean = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = SHORT_FLAGS.get(argv[i]) ?? argv[i];

    if (!arg.startsWith("--")) {
      return { kind: "unknown", arg, positionalHint: previousFlagWasBoolean ? true : undefined };
    }

    const { result, consumedNext, flag } = parseCliFlag(arg, argv[i + 1]);

    if (result.kind !== "option") return result;

    // Not `Object.assign`: `--types-format` and `--types-index-types` each set
    // a `typesOptions` key and mustn't clobber each other.
    options = mergeConfig<SveldRuntimeOptions>(options, result.option);
    previousFlagWasBoolean = BOOLEAN_FLAGS.has(flag);
    if (consumedNext) i++;
  }

  return { kind: "options", options };
}

function isInvalid(value: unknown, allowed: readonly unknown[]): boolean {
  return value !== undefined && !allowed.includes(value);
}

export async function cli(process: NodeJS.Process) {
  const argv = process.argv.slice(2);
  let json = argvWantsJson(argv);
  const usageError = (message: string, kind: ErrorKind = "usage") => {
    if (json) {
      const error = { schemaVersion: ERROR_SCHEMA_VERSION, ok: false, error: { kind, message } };
      process.stdout.write(`${JSON.stringify(error, null, 2)}\n`);
    } else console.error(message);
    process.exitCode = EXIT_CODES.USAGE_OR_FAILURE;
  };

  const parsed = parseCliOptions(argv);

  if (parsed.kind === "help") {
    console.log(HELP_TEXT);
    return;
  }

  if (parsed.kind === "version") {
    console.log(pkg.version);
    return;
  }

  if (parsed.kind === "usage-error") return usageError(parsed.message);

  if (parsed.kind === "unknown") {
    let message = `sveld: unknown flag "${parsed.arg}".`;
    if (parsed.suggestion) message += ` Did you mean "--${parsed.suggestion}"?`;
    if (parsed.positionalHint) message += " Values are passed as --flag=value or --flag value.";
    const hint = "Run sveld --help for a list of available flags.";
    if (json) return usageError(`${message} ${hint}`);
    console.error(message);
    return usageError(hint);
  }

  const cliOptions = parsed.options;
  let fileConfig: SveldConfig;
  try {
    fileConfig = await loadConfigOption(cliOptions.config, process.cwd(), true);
  } catch (error) {
    // The user's to fix, not a crash: print the reason, not sveld's
    // (minified) stack.
    return usageError(error instanceof Error ? error.message : String(error), "config");
  }
  const options = mergeConfig<SveldRuntimeOptions>(fileConfig, cliOptions);
  json = options.format === "json";
  validateOptions(options);

  if (options.stdout) {
    if ([options.json, options.markdown].filter(Boolean).length !== 1) {
      return usageError("sveld: --stdout requires exactly one of --json or --markdown.");
    }
    if (options.types === true) {
      return usageError("sveld: --stdout cannot be combined with --types; type definitions span multiple files.");
    }
    if (options.check) {
      return usageError("sveld: --stdout cannot be combined with --check; both write their document to stdout.");
    }
  }

  if (isInvalid(options.format, ["text", "json", "github"])) {
    return usageError(`sveld: --format must be "text", "json", or "github"; got "${options.format}".`);
  }
  if (isInvalid(options.strict, [true, false, "errors"])) {
    return usageError(`sveld: --strict must be "errors" when given a value; got "${options.strict}".`);
  }
  if (isInvalid(options.checkLevel, ["major", "minor", "patch"])) {
    return usageError(`sveld: --check-level must be "major", "minor", or "patch"; got "${options.checkLevel}".`);
  }
  if (isInvalid(options.checkExamples, [true, false, "syntax"])) {
    return usageError(`sveld: --check-examples must be "syntax" when given a value; got "${options.checkExamples}".`);
  }
  const typesFormat = options.typesOptions?.format;
  if (isInvalid(typesFormat, ["class", "component"])) {
    return usageError(`sveld: --types-format must be "class" or "component"; got "${typesFormat}".`);
  }

  setQuiet(options.quiet === true);

  const resolution = resolveSvelteEntry(options.entry);
  let input: string;

  if (resolution.entry !== null) {
    input = resolution.entry;
  } else if (!resolution.configured && existsSync(join(process.cwd(), FALLBACK_ENTRY))) {
    // Only when nothing named an entry: a mistyped --entry or
    // package.json#svelte must fail rather than quietly document a
    // different file.
    console.error(
      `sveld: no entry point configured; using "${FALLBACK_ENTRY}". Set package.json#svelte (or pass --entry) to silence this.`,
    );
    input = asSvelteEntryPoint(normalizeSeparators(FALLBACK_ENTRY));
  } else {
    return usageError(`sveld: ${resolution.message}`, "entry");
  }

  const lastRunStore = LastRunStore.open(input, options);
  const lastRun = lastRunStore?.load();
  if (lastRun) {
    for (const line of lastRun.log) console.error(line);
    reportDiagnostics(lastRun.diagnostics, options, input);
    if (lastRun.exitCode !== EXIT_CODES.SUCCESS) process.exitCode = lastRun.exitCode;
    return;
  }

  // Loaded only now, so an unchanged run never evaluates the pipeline.
  const { buildAndWrite, reportRun } = await import("./sveld");
  let recorded: RecordedRun<Awaited<ReturnType<typeof buildAndWrite>>>;
  try {
    recorded = await recordRun(() => buildAndWrite(input, options, options.stdout === true));
  } catch (error) {
    if (error instanceof UnresolvedModuleError) return usageError(`sveld: ${error.message}`, "unresolved-module");
    return usageError(error instanceof Error ? error.message : String(error), "failure");
  }

  const { result, check } = recorded.value;
  const { exitCode } = reportRun(result, check, options, input);
  lastRunStore?.save(recorded.recording, result, exitCode);

  if (check) {
    const { formatCheckReport, formatCheckReportJson } = await import("./check");
    if (options.format === "json") {
      process.stdout.write(formatCheckReportJson(check));
    } else {
      console.log(formatCheckReport(check));
    }
  }

  // Every failure is reported above.
  if (exitCode !== EXIT_CODES.SUCCESS) process.exitCode = exitCode;
}
