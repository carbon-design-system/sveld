import { SvelteComponentTyped } from "svelte";

export type ThemeContext = {
  modes: { readonly light: "light" };
};

export type JsdocConstCastProps = {
  /**
   * @default "primary"
   */
  kind?: "primary";

  /**
   * @default { sm: 1 }
   */
  sizes?: { readonly sm: 1 };

  children?: (this: void, ...args: [{ modes: { readonly light: "light" } }]) => void;
};

export default class JsdocConstCast extends SvelteComponentTyped<
  JsdocConstCastProps,
  { select: CustomEvent<{ readonly id: 1 }> },
  { default: { modes: { readonly light: "light" } } }
> {
  translationIds: { readonly close: "close" };
}
