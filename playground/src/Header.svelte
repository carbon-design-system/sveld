<script lang="ts">
  import {
    Content,
    Header,
    HeaderActionLink,
    HeaderGlobalAction,
    HeaderUtilities,
    SkipToContent,
  } from "carbon-components-svelte";
  import type { Snippet } from "svelte";
  import { name, version } from "../../package.json";
  import LogoGithub20 from "./LogoGithub20.svelte";
  import { toggleTheme } from "./theme";
  import ThemeIcon from "./ThemeIcon.svelte";

  let { children }: { children: Snippet } = $props();
</script>

<svelte:head><title>{name}</title></svelte:head>

<Header aria-label="Navigation" href="/">
  {#snippet skipToContent()}
    <SkipToContent />
  {/snippet}
  {#snippet platform()}
    <span>
      {name}
      <code title="Version {version}">v{version}</code>
    </span>
  {/snippet}
  <HeaderUtilities>
    <HeaderGlobalAction icon={ThemeIcon} iconDescription="Toggle theme" onclick={toggleTheme} />
    <HeaderActionLink
      icon={LogoGithub20}
      aria-label="sveld on GitHub"
      href="https://github.com/carbon-design-system/sveld"
      target="_blank"
    />
  </HeaderUtilities>
</Header>

<Content>{@render children()}</Content>

<style>
  :global(.bx--content) {
    padding-top: 1rem;
    background: none;
  }

  span {
    display: flex;
    align-items: baseline;
  }

  span code {
    margin-left: var(--cds-spacing-02);
    font-size: var(--cds-code-01-font-size);
    font-weight: var(--cds-code-01-font-weight);
    letter-spacing: var(--cds-code-01-letter-spacing);
    line-height: var(--cds-code-01-line-height);
  }
</style>
