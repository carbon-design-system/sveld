<script lang="ts">
  import typescript from "svelte-highlight/languages/typescript";
  import { writeTsDefinition } from "../../src/writer/writer-ts-definitions-core";
  import CodeHighlighter from "./CodeHighlighter.svelte";

  let { parsed_component = {}, moduleName = "" }: { parsed_component?: Record<string, unknown>; moduleName?: string } =
    $props();

  const code = $derived(writeTsDefinition({ ...parsed_component, moduleName }));
</script>

<CodeHighlighter language={typescript} {code} />
