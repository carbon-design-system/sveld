import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isObject } from "./ast-guards";
import type { GenerateBundleResult } from "./bundle";
import type { SveldDiagnostic } from "./diagnostics";
import type { SveldRuntimeOptions } from "./load-config";
import { currentToolchainVersion, resolveCacheFilePath } from "./parse-cache";
import { type FileSignature, type RunRecording, statPath, toSignature } from "./tracked-fs";

const LAST_RUN_FILE = "last-run.json";

// A file written twice within one tick of the filesystem's clock can keep
// its signature, so a run that read a file this fresh isn't recorded. Two
// seconds is FAT's tick, the coarsest in use.
const FRESH_INPUT_MS = 2000;

/** What a run that would change nothing still has to report. */
interface LastRun {
  log: string[];
  diagnostics: SveldDiagnostic[];
  exitCode: 0 | 1 | 2;
}

interface LastRunFile extends LastRun {
  key: string;
  inputs: Array<[path: string, signature: FileSignature]>;
  outputs: Array<[path: string, signature: FileSignature]>;
}

function isLastRunFile(value: unknown, key: string): value is LastRunFile {
  return isObject(value) && value.key === key;
}

/** `null` when the options hold a function, whose behavior a key can't cover. */
function serializeOptions(options: SveldRuntimeOptions): string | null {
  let serializable = true;
  const text = JSON.stringify(options, (_key, value: unknown) => {
    if (typeof value === "function") serializable = false;
    return value;
  });
  return serializable ? text : null;
}

/**
 * The record of the last run in a project, which lets an identical run
 * finish after a `stat` per file: same sveld, options, inputs and outputs.
 */
export class LastRunStore {
  private readonly file: string;
  private readonly key: string;
  private readonly startedAt = Date.now();

  private constructor(file: string, key: string) {
    this.file = file;
    this.key = key;
  }

  /**
   * `undefined` for a run whose result can't be known from its files:
   * `check` compares against a snapshot the run may replace, `stdout` has no
   * output file, and `checkExamples` reads whatever TypeScript does. A custom
   * `cache` path opts out too, since this would leave a second file there.
   */
  static open(input: string, options: SveldRuntimeOptions): LastRunStore | undefined {
    if ((options.cache ?? true) !== true || options.check || options.stdout || options.checkExamples === true) {
      return undefined;
    }
    const serialized = serializeOptions(options);
    if (serialized === null) return undefined;
    const isFile = statPath(input)?.isFile() === true;
    const cacheDir = dirname(resolveCacheFilePath(isFile ? dirname(input) : input, true));
    const key = JSON.stringify([currentToolchainVersion(), process.cwd(), resolve(input), serialized]);
    return new LastRunStore(join(cacheDir, LAST_RUN_FILE), key);
  }

  /** The last run, if this one would do exactly the same. */
  load(): LastRun | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf-8"));
      if (!isLastRunFile(parsed, this.key)) return null;
      const isCurrent = ([path, signature]: [string, FileSignature]) => toSignature(statPath(path)) === signature;
      return parsed.inputs.every(isCurrent) && parsed.outputs.every(isCurrent) ? parsed : null;
    } catch {
      return null;
    }
  }

  save({ inputs, newestInputMs, outputs, log }: RunRecording, result: GenerateBundleResult, exitCode: 0 | 1 | 2): void {
    if (result.errors.length > 0 || newestInputMs > this.startedAt - FRESH_INPUT_MS) return;
    const contents: LastRunFile = {
      key: this.key,
      inputs: Array.from(inputs),
      outputs: Array.from(outputs, (path) => [path, toSignature(statPath(path))]),
      log,
      diagnostics: result.diagnostics,
      exitCode,
    };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(contents));
    } catch {}
  }
}
