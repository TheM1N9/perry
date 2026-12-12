/**
 * Node's compile cache (Node 22.1 and later): what it compiles of Perry's own code is kept in a folder, so the next
 * start parses nothing it has parsed before. A start without it (an older Node, Bun) is the same, only slower.
 *
 * The folder holds an entry for every version of every file, so it is emptied when it passes a size (`trim`) rather
 * than growing with each update for as long as Perry is installed. Used by the dashboard's server
 * (instrumentation.ts), the app's entry (installer/entry.js), and set in the environment of what `perry run` starts.
 */
import module from "node:module";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** More than this and the cache starts again: a cold start costs about as much as it saved. */
export const COMPILE_CACHE_LIMIT = 256 * 1024 * 1024;

export const compileCacheDir = (home = process.env.PERRY_HOME ?? join(homedir(), ".perry")) => join(home, "compile-cache");

function sizeOf(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? sizeOf(path) : statSync(path).size;
  }
  return total;
}

/** Empty the folder if it has grown past the limit. Whatever cannot be read is left: it only costs a cold start. */
export function trimCompileCache(dir = compileCacheDir(), limit = COMPILE_CACHE_LIMIT) {
  try {
    if (sizeOf(dir) > limit) rmSync(dir, { recursive: true, force: true });
  } catch { /* not there yet, or in use */ }
}

/** Start caching in `dir`, if this Node can. Call it before the code to be cached is loaded. */
export function enableCompileCache(dir = compileCacheDir()) {
  if (typeof module.enableCompileCache !== "function") return false;
  try {
    trimCompileCache(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { status } = module.enableCompileCache(dir);
    return status === module.constants.compileCacheStatus.ENABLED || status === module.constants.compileCacheStatus.ALREADY_ENABLED;
  } catch {
    return false;
  }
}

/** Write what has been compiled so far, now rather than at exit: a process stopped by a signal exits without it. */
export function flushCompileCache() {
  try { module.flushCompileCache?.(); } catch { /* nothing to write */ }
}
