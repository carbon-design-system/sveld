import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { asRelativeSourcePath } from "./brands";
import { findUp } from "./fs-listing";
import { escapeRegExp } from "./parser/utils";
import { MODULE_EXTENSIONS, normalizeSeparators } from "./path";
import { parseTsConfig } from "./validate";

const CONFIG_FILE_NAMES = ["tsconfig.json", "jsconfig.json"];

const pathPatternRegexCache = new Map<string, RegExp>();

// A tsconfig/jsconfig allows comments and trailing commas. Strings match
// first, since `"$lib/*"` and `"https://..."` only look like comments.
const COMMENT_PATTERN = /("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/.*/g;
const TRAILING_COMMA_PATTERN = /("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g;

const ALIAS_CANDIDATE_EXTENSIONS = [".svelte", ...MODULE_EXTENSIONS];

/** A re-export source or path alias that doesn't resolve to a file on disk. */
export class UnresolvedModuleError extends Error {
  constructor(specifier: string, fromFile: string, searched: string) {
    super(`cannot resolve "${specifier}" from ${fromFile || "."} (${searched})`);
    this.name = "UnresolvedModuleError";
  }
}

function pathAliasTargetExists(fullPath: string): boolean {
  if (existsSync(fullPath)) return true;
  return ALIAS_CANDIDATE_EXTENSIONS.some((ext) => existsSync(fullPath + ext));
}

function patternPrefixLength(pattern: string): number {
  const wildcardIndex = pattern.indexOf("*");
  return wildcardIndex === -1 ? pattern.length : wildcardIndex;
}

interface PathConfig {
  /** Absolute, from the config that sets it. */
  baseUrl?: string;
  /** Mappings resolve from `baseUrl`, else from the `dir` of the config that lists them. */
  paths: Record<string, { dir: string; mappings: string[] }>;
}

// `extends` names a file, or a config in a package
// (`@tsconfig/svelte`, `@acme/config/tsconfig.base`).
function resolveBaseConfig(base: string, configPath: string): string | undefined {
  if (base.startsWith(".") || isAbsolute(base)) {
    const file = resolve(dirname(configPath), base);
    return [file, `${file}.json`].find((path) => path.endsWith(".json") && existsSync(path));
  }
  const require = createRequire(configPath);
  for (const candidate of [base, `${base}.json`, `${base}/tsconfig.json`]) {
    try {
      const file = require.resolve(candidate);
      if (file.endsWith(".json")) return file;
    } catch {}
  }
  return undefined;
}

function parseConfig(configPath: string, configCache: Map<string, PathConfig | null>): PathConfig | null {
  if (configCache.has(configPath)) {
    return configCache.get(configPath) ?? null;
  }

  try {
    const content = readFileSync(configPath, "utf-8");
    const json = content.replace(COMMENT_PATTERN, "$1").replace(TRAILING_COMMA_PATTERN, "$1");
    const { extends: bases, compilerOptions } = parseTsConfig(JSON.parse(json));
    const dir = dirname(configPath);
    const config: PathConfig = { paths: {} };

    // A later base wins over an earlier one.
    for (const base of bases) {
      const baseConfigPath = resolveBaseConfig(base, configPath);
      const baseConfig = baseConfigPath && parseConfig(baseConfigPath, configCache);
      if (!baseConfig) continue;
      config.baseUrl = baseConfig.baseUrl ?? config.baseUrl;
      Object.assign(config.paths, baseConfig.paths);
    }
    if (compilerOptions?.baseUrl !== undefined) config.baseUrl = resolve(dir, compilerOptions.baseUrl);
    for (const [pattern, mappings] of Object.entries(compilerOptions?.paths ?? {})) {
      config.paths[pattern] = { dir, mappings };
    }

    configCache.set(configPath, config);
    return config;
  } catch {
    configCache.set(configPath, null);
    return null;
  }
}

interface AliasLookup {
  /**
   * Absolute path when resolved via an alias mapping; `importPath`
   * unchanged otherwise.
   */
  resolved: string;
  /**
   * True when `importPath` is a non-relative specifier that no `paths`
   * entry matched.
   */
  unresolved: boolean;
  /** What was searched, for error messages. */
  searched: string;
}

function getPatternRegex(pattern: string): RegExp {
  let regex = pathPatternRegexCache.get(pattern);
  if (!regex) {
    const escapedPattern = pattern.split("*").map(escapeRegExp).join("(.*)");

    regex = new RegExp(`^${escapedPattern}$`);
    pathPatternRegexCache.set(pattern, regex);
  }
  return regex;
}

/**
 * Resolves tsconfig/jsconfig `paths` aliases, reading each config file
 * once per instance.
 */
export class PathAliases {
  private readonly configs = new Map<string, PathConfig | null>();
  /** Each config's `paths`, longest literal prefix first. */
  private readonly sortedPaths = new WeakMap<PathConfig, Array<[string, PathConfig["paths"][string]]>>();

  /**
   * Patterns are tried longest literal prefix first (like `tsc`), not in
   * JSON key order. Within the matched pattern the first mapping that exists
   * on disk wins; if none does, the first mapping is a best-effort guess.
   */
  lookup(importPath: string, fromDir: string): AliasLookup {
    if (importPath.startsWith(".") || isAbsolute(importPath)) {
      return { resolved: importPath, unresolved: false, searched: "" };
    }

    const configPath = findUp(fromDir, CONFIG_FILE_NAMES);
    const config = configPath && parseConfig(configPath, this.configs);
    if (!config || Object.keys(config.paths).length === 0) {
      return { resolved: importPath, unresolved: true, searched: "no tsconfig/jsconfig paths found" };
    }

    for (const [pattern, { dir, mappings }] of this.patternsOf(config)) {
      const match = importPath.match(getPatternRegex(pattern));
      if (!match) continue;

      let firstCandidate: string | undefined;
      for (const mapping of mappings) {
        let resolvedPath = mapping;
        for (let i = 1; i < match.length; i++) {
          resolvedPath = resolvedPath.replace("*", match[i]);
        }

        const fullPath = resolve(config.baseUrl ?? dir, resolvedPath);
        firstCandidate ??= fullPath;
        if (pathAliasTargetExists(fullPath)) {
          return { resolved: fullPath, unresolved: false, searched: configPath };
        }
      }

      return { resolved: firstCandidate ?? importPath, unresolved: false, searched: configPath };
    }

    return { resolved: importPath, unresolved: true, searched: `tsconfig paths (${configPath})` };
  }

  private patternsOf(config: PathConfig) {
    let patterns = this.sortedPaths.get(config);
    if (!patterns) {
      patterns = Object.entries(config.paths).sort(([a], [b]) => patternPrefixLength(b) - patternPrefixLength(a));
      this.sortedPaths.set(config, patterns);
    }
    return patterns;
  }

  /** `$lib/utils` -> `/abs/src/lib/utils`; a non-alias comes back unchanged. */
  absolute(importPath: string, fromDir: string): string {
    return this.lookup(importPath, fromDir).resolved;
  }

  /**
   * Like {@link absolute}, but relative to `fromDir` (`./lib/utils`), for
   * generated exports.
   */
  relative(importPath: string, fromDir: string): string {
    const absolutePath = this.absolute(importPath, fromDir);
    if (absolutePath === importPath) return importPath;
    return asRelativeSourcePath(normalizeSeparators(relative(fromDir, absolutePath)));
  }
}
