import { hash as cryptoHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { version as sveldVersion } from "../package.json";
import { isObject } from "./ast-guards";
import type { BarrelStatement } from "./barrel-statements";
import { findUp } from "./fs-listing";
import type {
  ComponentParseResult,
  ParsedComponent,
  ParsedComponentTypeScriptMetadata,
  PendingCrossFileCandidates,
} from "./model";
import { PARSED_COMPONENT_PROP_IGNORES, PARSED_COMPONENT_TYPE_SCRIPT_METADATA } from "./parsed-component-metadata";
import { VERSION as svelteVersion } from "./svelte-version";

// Bump whenever the on-disk cache shape changes in a way old caches
// can't read.
const CACHE_FORMAT_VERSION = 12;

// invariant: relative to the project root.
export const DEFAULT_CACHE_FILE = join("node_modules", ".cache", "sveld", "parse-cache.json");

interface ParseCacheEntry {
  /** sha256 of the source. */
  hash: string;
  component: ParsedComponent;
  /**
   * `component[PARSED_COMPONENT_TYPE_SCRIPT_METADATA]`: JSON drops
   * symbol keys.
   */
  typeScriptMetadata?: ParsedComponentTypeScriptMetadata;
  /** `component[PARSED_COMPONENT_PROP_IGNORES]`, for the same reason. */
  propIgnores?: Record<string, string[]>;
  pending?: PendingCrossFileCandidates;
  /** Generated `.d.ts` text, keyed by the serialized emit options. */
  generatedText?: { key: string; text: string };
}

interface ParseCacheFile {
  formatVersion: number;
  toolchainVersion: string;
  entries: Record<string, ParseCacheEntry>;
  barrels: Record<string, CachedBarrel>;
}

interface CachedBarrel {
  /** sha256 of the source. */
  hash: string;
  statements: BarrelStatement[];
}

// Replaced at build time (`scripts/build.ts`) with a fingerprint of
// `src/`, so a rebuilt sveld doesn't read an old cache.
declare const __SVELD_BUILD_ID__: string | undefined;

// Unset when running from source, which needs no ID since tests use fresh
// caches anyway.
const BUILD_ID = typeof __SVELD_BUILD_ID__ === "string" ? __SVELD_BUILD_ID__ : "source";

export function currentToolchainVersion(): string {
  return `${sveldVersion}+${BUILD_ID}+svelte@${svelteVersion}`;
}

// Needed since the input is often `src/`, and the cache belongs in the
// project's `node_modules`. Falls back to `dir` without a `package.json`.
function findProjectRoot(dir: string): string {
  const packageJson = findUp(dir, ["package.json"]);
  return packageJson === null ? resolve(dir) : dirname(packageJson);
}

export function resolveCacheFilePath(rootDir: string, cache: boolean | string): string {
  const projectRoot = findProjectRoot(rootDir);
  if (typeof cache === "string") {
    return isAbsolute(cache) ? cache : resolve(projectRoot, cache);
  }
  return resolve(projectRoot, DEFAULT_CACHE_FILE);
}

export function hashSource(source: string): string {
  return cryptoHash("sha256", source, "hex");
}

function emptyCacheFile(): ParseCacheFile {
  return { formatVersion: CACHE_FORMAT_VERSION, toolchainVersion: currentToolchainVersion(), entries: {}, barrels: {} };
}

// Entries are trusted once the versions match, since this sveld
// wrote them.
function isCurrentCacheFile(value: unknown): value is ParseCacheFile {
  return (
    isObject(value) &&
    value.formatVersion === CACHE_FORMAT_VERSION &&
    value.toolchainVersion === currentToolchainVersion() &&
    isObject(value.entries) &&
    isObject(value.barrels)
  );
}

function readCacheFile(cacheFilePath: string): ParseCacheFile {
  try {
    const parsed: unknown = JSON.parse(readFileSync(cacheFilePath, "utf-8"));
    return isCurrentCacheFile(parsed) ? parsed : emptyCacheFile();
  } catch {
    return emptyCacheFile();
  }
}

/** Cross-run parse cache, matching entries on file path and source hash. */
export class ParseCache {
  private readonly cacheFilePath: string;
  private readonly file: ParseCacheFile;
  private readonly next = new Map<string, ParseCacheEntry>();
  private readonly nextBarrels = new Map<string, CachedBarrel>();
  /**
   * An entry was added or its generated text changed. Dropped entries show
   * up as `entryCount < savedEntryCount` instead: without a `set()`, every
   * entry in `next` came from the file. Barrels work the same way.
   */
  private dirty = false;
  private savedEntryCount: number;

  constructor(cacheFilePath: string) {
    this.cacheFilePath = cacheFilePath;
    this.file = readCacheFile(cacheFilePath);
    this.savedEntryCount = Object.keys(this.file.entries).length + Object.keys(this.file.barrels).length;
  }

  private get entryCount(): number {
    return this.next.size + this.nextBarrels.size;
  }

  /** Reads through `parse` when `source` isn't the one cached for the file. */
  barrelStatements(filePath: string, source: string, parse: (source: string) => BarrelStatement[]): BarrelStatement[] {
    const hash = hashSource(source);
    let barrel = this.nextBarrels.get(filePath) ?? this.file.barrels[filePath];
    if (barrel?.hash !== hash) {
      barrel = { hash, statements: parse(source) };
      this.dirty = true;
    }
    this.nextBarrels.set(filePath, barrel);
    return barrel.statements;
  }

  has(resolvedPath: string, hash: string): boolean {
    return this.lookup(resolvedPath, hash) !== undefined;
  }

  /**
   * This run's entry first, so a long-lived cache (watch mode) sees files
   * parsed this session.
   */
  private lookup(resolvedPath: string, hash: string): ParseCacheEntry | undefined {
    const current = this.next.get(resolvedPath);
    if (current?.hash === hash) return current;
    const saved = this.file.entries[resolvedPath];
    return saved?.hash === hash ? saved : undefined;
  }

  get(resolvedPath: string, hash: string): ComponentParseResult | null {
    const entry = this.lookup(resolvedPath, hash);
    if (entry === undefined) return null;

    // Keep the entry for save() even if nothing else touches it this run.
    this.next.set(resolvedPath, entry);

    // A copy: the cross-file passes mutate props and diagnostics in place, and
    // those results must not be saved as if they came from this source alone.
    const { component, typeScriptMetadata, propIgnores, pending } = structuredClone({
      component: entry.component,
      typeScriptMetadata: entry.typeScriptMetadata,
      propIgnores: entry.propIgnores,
      pending: entry.pending,
    });
    if (typeScriptMetadata !== undefined) {
      component[PARSED_COMPONENT_TYPE_SCRIPT_METADATA] = typeScriptMetadata;
    }
    if (propIgnores !== undefined) component[PARSED_COMPONENT_PROP_IGNORES] = propIgnores;
    return pending === undefined ? { component } : { component, pending };
  }

  /** Stores a copy, for the same reason `get()` returns one. */
  set(resolvedPath: string, hash: string, { component, pending }: ComponentParseResult): void {
    this.dirty = true;
    this.next.set(resolvedPath, {
      hash,
      ...structuredClone({
        component,
        typeScriptMetadata: component[PARSED_COMPONENT_TYPE_SCRIPT_METADATA],
        propIgnores: component[PARSED_COMPONENT_PROP_IGNORES],
        pending,
      }),
    });
  }

  /**
   * Reads this run's entry only, so the text is for the hash
   * `get()`/`set()` verified.
   */
  getGeneratedText(resolvedPath: string, key: string): string | undefined {
    const entry = this.next.get(resolvedPath);
    if (entry?.generatedText === undefined || entry.generatedText.key !== key) return undefined;
    return entry.generatedText.text;
  }

  /** No-op without this run's entry, which the write phase always has. */
  setGeneratedText(resolvedPath: string, key: string, text: string): void {
    const entry = this.next.get(resolvedPath);
    if (entry === undefined) return;
    if (entry.generatedText?.key === key && entry.generatedText.text === text) return;
    entry.generatedText = { key, text };
    this.dirty = true;
  }

  /**
   * Writes a pid-suffixed temp file and renames it over the target, so
   * concurrent processes can't interleave a truncated file. A failed rename
   * falls back to a direct write; a failed write is dropped rather than
   * failing generation. Skipped when nothing changed since the last save.
   */
  save(): void {
    if (!this.dirty && this.entryCount === this.savedEntryCount) return;
    this.dirty = false;
    this.savedEntryCount = this.entryCount;

    mkdirSync(dirname(this.cacheFilePath), { recursive: true });
    const file: ParseCacheFile = {
      ...emptyCacheFile(),
      entries: Object.fromEntries(this.next),
      barrels: Object.fromEntries(this.nextBarrels),
    };
    const contents = JSON.stringify(file);
    const tmpPath = `${this.cacheFilePath}.${process.pid}.tmp`;
    try {
      writeFileSync(tmpPath, contents);
      renameSync(tmpPath, this.cacheFilePath);
    } catch {
      try {
        writeFileSync(this.cacheFilePath, contents);
      } catch {}
    }
  }
}
