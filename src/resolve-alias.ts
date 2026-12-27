import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { asRelativeSourcePath } from "./brands";
import { findUp } from "./fs-listing";
import { escapeRegExp } from "./parser/utils";
import { MODULE_EXTENSIONS, normalizeSeparators } from "./path";
import { parseTsConfig } from "./validate";

const CONFIG_FILE_NAMES = ["tsconfig.json", "jsconfig.json"];

const pathPatternRegexCache = new Map<string, RegExp>();

// Stripped before parsing a tsconfig/jsconfig as JSON, since those
// allow comments.
const COMMENT_PATTERN = /\/\*[\s\S]*?\*\/|\/\/.*/g;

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

function parseConfig(configPath: string, configCache: Map<string, PathConfig | null>): PathConfig | null {
  if (configCache.has(configPath)) {
    return configCache.get(configPath) ?? null;
  }

  try {
    const content = readFileSync(configPath, "utf-8");
    // Parse raw JSON first, since naive comment stripping treats `/*` inside
    // strings (e.g. tsconfig `"$lib/*"`) as a block comment and corrupts
    // the file.
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      const jsonContent = content.replace(COMMENT_PATTERN, "");
      parsed = JSON.parse(jsonContent);
    }
    const { extends: base, compilerOptions } = parseTsConfig(parsed);
    const dir = dirname(configPath);
    const config: PathConfig = { paths: {} };

    if (base) {
      const baseConfigPath = resolve(dir, base);
      const fullBaseConfigPath = baseConfigPath.endsWith(".json") ? baseConfigPath : `${baseConfigPath}.json`;

      if (existsSync(fullBaseConfigPath)) {
        const baseConfig = parseConfig(fullBaseConfigPath, configCache);
        config.baseUrl = baseConfig?.baseUrl;
        Object.assign(config.paths, baseConfig?.paths);
      }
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

    const patterns = Object.entries(config.paths).sort(([a], [b]) => patternPrefixLength(b) - patternPrefixLength(a));

    for (const [pattern, { dir, mappings }] of patterns) {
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
