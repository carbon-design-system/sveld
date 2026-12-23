<script lang="ts">
  import type { Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();
</script>

<div class="tab-content-overlay">
  <h5>Parse error</h5>
  <p>{@render children()}</p>
</div>

<style>
  .tab-content-overlay {
    position: absolute;
    z-index: 1;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    padding: 1rem;
    background: var(--cds-overlay);
    outline: 2px solid var(--cds-support-error);
    outline-offset: -2px;
  }

  :global(.tab-content-overlay ~ [role="tabpanel"]),
  :global(.tab-content-overlay ~ :not(.tab-content-overlay)) {
    opacity: 0.4;
  }

  p {
    margin: var(--cds-spacing-05) 0;
  }
</style>
