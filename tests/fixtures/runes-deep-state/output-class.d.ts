import { SvelteComponentTyped } from "svelte";
import type { SvelteHTMLElements } from "svelte/elements";

interface Item {
  id: string;
}

export type ListContext = {
  count: number;
  doubled: number;
  items: Item[];
};

type $RestProps = SvelteHTMLElements["ul"];

type $Props = {
  /**
   * @default 0
   */
  total?: number;

  /**
   * @default $state.deep(false)
   */
  open?: boolean;

  [key: `data-${string}`]: unknown;
};

export type RunesDeepStateProps = Omit<$RestProps, keyof $Props> & $Props;

export default class RunesDeepState extends SvelteComponentTyped<
  RunesDeepStateProps,
  Record<string, any>,
  Record<string, never>
> {}
