import { isValidType } from "svelte-ast";

const typeTextValidity = new Map<string, boolean>();

// Parsed `inline` because sveld embeds types mid-line
// (`CustomEvent<${type}>`), where a trailing `//` comment would swallow
// the rest of the line.
export function isValidTypeText(typeText: string): boolean {
  const cached = typeTextValidity.get(typeText);
  if (cached !== undefined) return cached;

  const valid = isValidType(typeText, { inline: true });
  typeTextValidity.set(typeText, valid);
  return valid;
}

const DECLARED_NAME_REGEX = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

export function isDeclaredName(name: string): boolean {
  return DECLARED_NAME_REGEX.test(name);
}

/** Whether `text` can go between `<` and `>` in a declaration: `T extends object, K = T`. */
export function isTypeParameterList(text: string): boolean {
  return isValidTypeText(`<${text}>() => void`);
}

/** Whether `type ${name} = ...` parses: `Item`, or `Item<T>`. */
export function isTypeDeclarationName(name: string): boolean {
  const open = name.indexOf("<");
  if (open === -1) return isDeclaredName(name);
  return isDeclaredName(name.slice(0, open)) && name.endsWith(">") && isTypeParameterList(name.slice(open + 1, -1));
}
