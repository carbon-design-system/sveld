import type { GenerateBundleOptions } from "./bundle";
import { Project } from "./project";

export type SveldBundle = Awaited<ReturnType<typeof createSveldBundle>>;

// Never `failFast`: a component that fails to parse is reported and
// skipped, so fixing it in a later edit picks it back up.
export async function createSveldBundle(
  input: string,
  glob: boolean,
  options: Omit<GenerateBundleOptions, "failFast"> = {},
) {
  const project = new Project(input, glob, { ...options, failFast: false });
  const result = await project.build();
  return { result, update: (changed: string[]) => project.update(changed) };
}
