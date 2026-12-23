<script lang="ts">
  import markdownLang from "svelte-highlight/languages/markdown";
  import { writeMarkdownCore as writeMarkdown } from "../../src/writer/writer-markdown-core";
  import CodeHighlighter from "./CodeHighlighter.svelte";

  let { parsed_component = {}, moduleName = "" }: { parsed_component?: Record<string, unknown>; moduleName?: string } =
    $props();

  const code = $derived.by(() => {
    try {
      return writeMarkdown(new Map([[moduleName, { ...parsed_component, moduleName }]]));
    } catch (error) {
      console.log(error);
      return "";
    }
  });
</script>

<CodeHighlighter noWrap language={markdownLang} {code} />
