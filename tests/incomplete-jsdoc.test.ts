import { definitionErrors } from "./definitions";

const TAGS = [
  "type",
  "param",
  "returns",
  "typedef",
  "callback",
  "property",
  "event",
  "slot",
  "snippet",
  "template",
  "generics",
  "restProps",
  "default",
  "deprecated",
  "cssprop",
  "csspart",
];
const TYPES = ["", "{string}", "{}", "{", "{string", "{?string}", "{*}", `{"a" | }`, "{Array<string>=}", "{{ a: 1 }}"];
const NAMES = ["", "save", "[save]", "[save=any]", "[save", "save(", "save.a", `"sa-ve"`, "save - Text."];

const cases = TAGS.flatMap((tag) =>
  TYPES.flatMap((type) => NAMES.map((name) => ({ tag, text: [`@${tag}`, type, name].filter(Boolean).join(" ") }))),
);
const component = (comment: string) => `<script lang="ts">
import { createEventDispatcher } from "svelte";
const dispatch = createEventDispatcher();
/** ${comment} */

/** ${comment} */
export let x = 1;
/** ${comment} */
export function run(a) { dispatch("save", a); }
</script>
<slot name="save" id={x} />
`;

describe("a JSDoc tag with a part missing or malformed leaves the .d.ts valid", () => {
  let errors: string[][];

  beforeAll(() => {
    errors = definitionErrors(cases.map(({ text }) => component(text)));
  }, 60_000);

  test.each(cases.map((entry, i) => ({ ...entry, i })))("$text", ({ i }) => {
    expect(errors[i]).toEqual([]);
  });
});
