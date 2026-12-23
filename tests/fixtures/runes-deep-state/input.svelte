<script lang="ts">
  import { setContext } from "svelte";

  interface Item {
    id: string;
  }

  let count = $state.deep(0);
  let doubled = $derived.deep(count * 2);
  let items = $state.deep<Item[]>([]);

  setContext("list", { count, doubled, items });

  let { total = count, open = $state.deep(false), ...rest } = $props();

  const attributes = $derived.deep({ ...rest, class: "list" });
</script>

<ul {...attributes} data-open={open}>{total}</ul>
