<script>
  import { createEventDispatcher, setContext } from "svelte";

  const dispatch = createEventDispatcher();
  const MODES = /** @type {const} */ ({ light: "light" });

  export let kind = /** @type {const} */ ("primary");
  export let sizes = /** @type {const} */ ({ sm: 1 });
  export const translationIds = /** @type {const} */ ({ close: "close" });

  setContext("theme", { modes: MODES });
</script>

<button on:click={() => dispatch("select", /** @type {const} */ ({ id: 1 }))}>
  <slot modes={MODES} />
</button>
