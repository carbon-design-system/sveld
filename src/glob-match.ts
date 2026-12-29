const REGEXP_SPECIAL_CHARS = ".+^$()[]{}|\\";

// `*` matches within a path segment, `**` across segments, `?` one
// character. Hand-rolled since sveld ships no runtime dependencies.
function globToRegExpSource(pattern: string): string {
  let source = "";

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];

    if (ch === "*" && pattern[i + 1] === "*") {
      i++;
      // `**/` matches zero or more whole segments, so `**/Button.svelte` doesn't
      // match `MyButton.svelte`.
      if (pattern[i + 1] === "/") {
        source += "(?:.*/)?";
        i++;
      } else {
        source += ".*";
      }
      continue;
    }

    if (ch === "*") {
      source += "[^/]*";
      continue;
    }

    if (ch === "?") {
      source += "[^/]";
      continue;
    }

    source += REGEXP_SPECIAL_CHARS.includes(ch) ? `\\${ch}` : ch;
  }

  return source;
}

const regexByPattern = new Map<string, RegExp>();

export function matchesGlob(pattern: string, value: string): boolean {
  let regex = regexByPattern.get(pattern);
  if (!regex) {
    regex = new RegExp(`^${globToRegExpSource(pattern)}$`);
    regexByPattern.set(pattern, regex);
  }
  return regex.test(value);
}
