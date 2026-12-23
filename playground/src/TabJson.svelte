<script lang="ts">
  import json from "svelte-highlight/languages/json";
  import CodeHighlighter from "./CodeHighlighter.svelte";

  let { parsed_component = {} }: { parsed_component?: Record<string, unknown> } = $props();
</script>

<CodeHighlighter language={json} code={JSON.stringify(parsed_component, null, 2)} />
