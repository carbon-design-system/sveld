import type { SvelteComponent, ComponentConstructorOptions, ComponentInternals } from "svelte";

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

export type JsdocConstCastExports = {
  translationIds: { readonly close: "close" };
};

type $Events = { select: CustomEvent<{ readonly id: 1 }> };

interface JsdocConstCastComponent {
  new (
    options: ComponentConstructorOptions<JsdocConstCastProps>
  ): SvelteComponent<JsdocConstCastProps, $Events> & JsdocConstCastExports;
  (
    this: void,
    internals: ComponentInternals,
    props: JsdocConstCastProps
  ): {
    $on?<K extends keyof $Events & string>(type: K, callback: (e: $Events[K]) => void): () => void;
    $set?(props: Partial<JsdocConstCastProps>): void;
  } & JsdocConstCastExports;
  element?: typeof HTMLElement;
  z_$$bindings?: "";
}
declare const JsdocConstCast: JsdocConstCastComponent;
export default JsdocConstCast;
