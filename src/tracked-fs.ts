/**
 * Every filesystem read a build makes goes through here, so a finished run
 * knows what its output depended on (see `./last-run`). `bun lint` rejects
 * `node:fs` elsewhere in the build.
 */

import {
  type Dirent,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

/** What `stat` says about a path, or `null` when nothing is there. */
export type FileSignature = string | null;

export interface RunRecording {
  /** Absolute path -> its signature from just before it was first read. */
  inputs: Map<string, FileSignature>;
  /** The latest `ctime` among `inputs`. */
  newestInputMs: number;
  /** Absolute paths. */
  outputs: Set<string>;
  /** What an identical run would print, in order. */
  log: string[];
}

export interface RecordedRun<T> {
  value: T;
  recording: RunRecording;
}

let recording: RunRecording | null = null;

export async function recordRun<T>(run: () => Promise<T>): Promise<RecordedRun<T>> {
  const current: RunRecording = { inputs: new Map(), newestInputMs: 0, outputs: new Set(), log: [] };
  recording = current;
  try {
    return { value: await run(), recording: current };
  } finally {
    recording = null;
  }
}

export function statPath(path: string): Stats | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

// `ctime` too, since a tool can set `mtime` back (`cp -p`, `tar`, `touch -r`).
export function toSignature(stats: Stats | undefined): FileSignature {
  return stats === undefined ? null : `${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}:${stats.ino}`;
}

// invariant: called before the read, so an edit during the run leaves a
// signature that no longer matches the file.
function trackInput(path: string): void {
  if (recording === null) return;
  const absolute = resolve(path);
  if (recording.inputs.has(absolute)) return;
  const stats = statPath(absolute);
  recording.inputs.set(absolute, toSignature(stats));
  if (stats !== undefined) recording.newestInputMs = Math.max(recording.newestInputMs, stats.ctimeMs);
}

export function trackOutput(path: string): void {
  recording?.outputs.add(resolve(path));
}

export function trackLog(line: string): void {
  recording?.log.push(line);
}

export function pathExists(path: string): boolean {
  trackInput(path);
  return existsSync(path);
}

export function statTracked(path: string): Stats | undefined {
  trackInput(path);
  return statSync(path, { throwIfNoEntry: false });
}

export function isRegularFile(path: string): boolean {
  trackInput(path);
  return lstatSync(path).isFile();
}

export function realPath(path: string): string {
  trackInput(path);
  return realpathSync(path);
}

export function readDirectory(path: string): Dirent[] {
  trackInput(path);
  return readdirSync(path, { withFileTypes: true });
}

export function readText(path: string): string {
  trackInput(path);
  return readFileSync(path, "utf-8");
}

export function readTextAsync(path: string): Promise<string> {
  trackInput(path);
  return readFile(path, "utf-8");
}
