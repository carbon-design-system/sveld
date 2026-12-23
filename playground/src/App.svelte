<script lang="ts">
  import {
    Column,
    Dropdown,
    FormLabel,
    Grid,
    InlineLoading,
    Row,
    Tab,
    TabContent,
    Tabs,
  } from "carbon-components-svelte";
  import { type Component, onMount } from "svelte";
  import { HighlightStyle } from "svelte-highlight";
  import github from "svelte-highlight/styles/github";
  import zenburn from "svelte-highlight/styles/zenburn";
  import defaultParsed from "./default-parsed";
  import Code16 from "./Code16.svelte";
  import CodeEditor from "./CodeEditor.svelte";
  import data from "./data";
  import Header from "./Header.svelte";
  import Json16 from "./Json16.svelte";
  import TabContentOverlay from "./TabContentOverlay.svelte";
  import TabTypeScript from "./TabTypeScript.svelte";
  import TextCreation16 from "./TextCreation16.svelte";

  // The build inlines the default example's parse, so the parser loads
  // once the code changes, or when the pointer or focus moves into the
  // code column, a few hundred ms before an edit or a new example.
  let sveld = $state.raw<typeof import("./parser")>();
  let parser: import("./parser").ComponentParser;
  let parserRequested = false;

  function loadParser() {
    if (parserRequested) return;
    parserRequested = true;
    import("./parser").then((module) => {
      parser = new module.ComponentParser();
      sveld = module;
    });
  }

  type TabProps = {
    parsed_component?: Record<string, unknown>;
    moduleName?: string;
  };

  let selectedId = $state(data[0].moduleName);
  let selectedTab = $state(0);
  let TabJson = $state.raw<Component<TabProps>>();
  let TabMarkdown = $state.raw<Component<TabProps>>();

  async function loadJson() {
    TabJson = (await import("./TabJson.svelte")).default;
  }

  async function loadMarkdown() {
    TabMarkdown = (await import("./TabMarkdown.svelte")).default;
  }

  // Import the other tabs once the page is idle, so a tab switch renders the
  // tab at once rather than a loading state for a frame or more.
  onMount(() => {
    const load = () => {
      loadJson();
      loadMarkdown();
    };
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(load);
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(load);
    return () => clearTimeout(id);
  });

  $effect(() => {
    if (selectedTab === 1) loadJson();
    if (selectedTab === 2) loadMarkdown();
  });

  const selected = $derived(data.find((datum) => datum.moduleName === selectedId));
  const moduleName = $derived(selected?.moduleName ?? "Component");
  // Edits overwrite it until another example is selected.
  let value = $derived(selected?.code);

  const isDefault = $derived(defaultParsed !== null && value === data[0].code && moduleName === data[0].moduleName);

  $effect(() => {
    if (!isDefault) loadParser();
  });

  // Stays on screen under a parse error.
  let lastParsed: Record<string, unknown> = {};

  const output = $derived.by(() => {
    if (isDefault && defaultParsed) {
      lastParsed = defaultParsed;
    } else if (sveld && value) {
      const diagnostics = { moduleName, filePath: "VIRTUAL" };
      try {
        lastParsed = sveld.finalizeWithoutCrossFileResolution(
          parser.parseSvelteComponent(value, diagnostics),
          diagnostics,
        );
      } catch (error) {
        return { parsed: lastParsed, ready: true, error: String(error) };
      }
    } else {
      return { parsed: lastParsed, ready: false, error: null };
    }
    return { parsed: lastParsed, ready: true, error: null };
  });
</script>

{#snippet tabOutput(Output: Component<TabProps> | undefined)}
  {#if output.ready && Output}
    <Output parsed_component={output.parsed} {moduleName} />
  {:else}
    <InlineLoading style="margin: var(--cds-spacing-05)" />
  {/if}
{/snippet}

<Header>
  <HighlightStyle light={github} dark={zenburn} mode={'[theme="g100"]'}>
    <Grid noGutter padding>
      <Row>
        <Column xlg={7} lg={6} sm={8}>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="code-column" onpointerenter={loadParser} onfocusin={loadParser}>
            <Dropdown
              size="xl"
              virtualize={false}
              labelText="Svelte code"
              bind:selectedId
              items={data.map((datum) => ({
                id: datum.moduleName,
                text: datum.name,
              }))}
            />
            <CodeEditor bind:code={value} />
          </div>
        </Column>
        <Column xlg={9} lg={10} sm={8}>
          <FormLabel id="output">Sveld output</FormLabel>
          <Tabs type="container" id="output" bind:selected={selectedTab}>
            <Tab label="TypeScript" icon={Code16} />
            <Tab label="JSON" icon={Json16} />
            <Tab label="Markdown" icon={TextCreation16} />
            {#snippet content()}
              <div class="tab-content-slot">
                {#if output.error}
                  <TabContentOverlay>{output.error}</TabContentOverlay>
                {/if}
                <TabContent>
                  {#if selectedTab === 0}{@render tabOutput(TabTypeScript)}{/if}
                </TabContent>
                <TabContent>
                  {#if selectedTab === 1}{@render tabOutput(TabJson)}{/if}
                </TabContent>
                <TabContent>
                  {#if selectedTab === 2}{@render tabOutput(TabMarkdown)}{/if}
                </TabContent>
              </div>
            {/snippet}
          </Tabs>
        </Column>
      </Row>
    </Grid>
  </HighlightStyle>
</Header>

<style>
  :global(.bx--inline-loading) {
    justify-content: center;
  }

  .code-column {
    display: contents;
  }

  :global(.tab-content-slot) {
    position: relative;
    height: calc(100vh - 13rem);
  }

  @media (max-width: 1056px) {
    :global(.tab-content-slot) {
      height: auto;
    }
  }

  :global(.bx--tab-content) {
    padding: 0;
    position: relative;
  }

  :global(.bx--tab-content[aria-hidden="false"]) {
    display: flex;
    height: 100%;
    overflow-y: auto;
  }

  :global(pre) {
    display: flex;
    flex: 1;
    overflow-y: auto;
  }

  :global(textarea.bx--text-area) {
    height: calc(100vh - 3rem - 11rem);
  }

  :global(pre code) {
    flex: 1;
  }
</style>
