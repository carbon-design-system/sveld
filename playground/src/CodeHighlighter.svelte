<script lang="ts">
  import { CopyButton } from "carbon-components-svelte";
  import Highlight from "svelte-highlight";
  import type { LanguageType } from "svelte-highlight";

  type Props = { code?: string; language: LanguageType; noWrap?: boolean };

  let { code = "", language, noWrap = false }: Props = $props();
</script>

<div class={["code-highlighter", { noWrap }]}>
  <div><CopyButton text={code} /></div>
  <Highlight {language} {code} />
</div>

<style>
  .code-highlighter {
    position: relative;
    display: flex;
    flex: 1;
    width: 100%;
  }

  .code-highlighter div {
    position: absolute;
    top: 0.5rem;
    right: 1.5rem;
  }

  :global(code.hljs),
  :global(.code-highlighter code.hljs),
  :global([theme="g100"] .code-highlighter code.hljs) {
    background: var(--cds-layer);
    font-family: var(--cds-code-02-font-family);
    font-size: var(--cds-code-02-font-size);
    font-weight: var(--cds-code-02-font-weight);
    letter-spacing: var(--cds-code-02-letter-spacing);
    line-height: var(--cds-code-02-line-height);
    cursor: text;
  }

  :global(.code-highlighter:not(.noWrap) code.hljs) {
    white-space: pre-wrap;
  }

  :global(pre code.hljs) {
    padding: 1rem;
  }
</style>
