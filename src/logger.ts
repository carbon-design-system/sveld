import { trackLog } from "./tracked-fs";

// A module-level toggle, set once per run by `cli()`, `sveld()`, or the
// plugin, because writers don't receive runtime options.
let quiet = false;

export function setQuiet(value: boolean): void {
  quiet = value;
}

/** `whenUnchanged` is what the same run prints when it has nothing to write. */
export function info(message: string, whenUnchanged = message): void {
  if (quiet) return;
  console.error(message);
  trackLog(whenUnchanged);
}

export function warn(message: string): void {
  if (quiet) return;
  console.error(message);
  trackLog(message);
}

/** Printed even when quiet. */
export function warnAlways(message: string): void {
  console.warn(message);
  trackLog(message);
}
