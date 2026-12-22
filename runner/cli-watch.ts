import { realpathSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { EngineKind } from "../convex/lib/engines";
import { onPath } from "./versions";

/**
 * Notices an engine's CLI changing on disk, outside Perry (updated in a terminal, by Homebrew, by its own
 * updater), so Settings shows the new version within seconds instead of at the runner's next, backing-off
 * look (runner/index.ts, engineLookEvery). It watches the folder the CLI is found in, for its own name there
 * (a link or shim replaced), and the folder that link resolves into, for the file itself (a binary replaced
 * in place). One entry per installed engine, replaced when the CLI moves and closed with the runner. A change
 * is acted on a moment after its last event, since an install writes many files; the watchers are then set
 * up afresh at the look it causes, as a reinstall can delete and recreate the folders they were on.
 */
const SETTLE_MS = 2_000;

/** `stale`: set up again at the next look that finds the CLI, the folders having changed under it. */
type Watched = { key: string; watchers: FSWatcher[]; timer?: ReturnType<typeof setTimeout>; stale?: boolean };

/** A CLI's name, as its shims are named too on Windows (name.cmd, name.ps1, name.exe). */
const nameOf = (file: string) => basename(file).replace(/\.(cmd|ps1|exe|bat)$/i, "").toLowerCase();

export function cliWatcher(changed: (kind: EngineKind) => void) {
  const watched = new Map<EngineKind, Watched>();
  const stop = (kind: EngineKind) => {
    const entry = watched.get(kind);
    if (!entry) return;
    clearTimeout(entry.timer);
    for (const watcher of entry.watchers) watcher.close();
    watched.delete(kind);
  };
  /** Acted on once it settles. These watchers stay until a look finds the CLI again, which watches it afresh. */
  const settle = (kind: EngineKind, entry: Watched) => {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      entry.stale = true;
      changed(kind);
    }, SETTLE_MS);
    entry.timer.unref?.();
  };
  return {
    /** No CLI to follow for this engine: not installed, or run through another program. */
    stop,
    /** Watch where `command` (a path, or a name on PATH) is now. Unchanged, or not found, the watchers stay. */
    follow(kind: EngineKind, command: string) {
      const file = onPath(command);
      // Not found now, mid-install (npm replaces the link, and the look can land in between): its folders stay
      // watched, so the new one appearing there is seen.
      if (!file) return;
      let real = file;
      try { real = realpathSync(file); } catch { /* a broken link: only its folder is watched */ }
      const targets = new Map<string, Set<string>>();
      for (const path of [file, real]) targets.set(dirname(path), (targets.get(dirname(path)) ?? new Set()).add(nameOf(path)));
      const key = JSON.stringify([...targets].map(([dir, names]) => [dir, [...names]]));
      const before = watched.get(kind);
      if (before?.key === key && !before.stale) return;
      stop(kind);
      const entry: Watched = { key, watchers: [] };
      watched.set(kind, entry);
      // It moved, unseen: looked at again once it settles, as a change in place is.
      if (before && !before.stale) settle(kind, entry);
      for (const [dir, names] of targets) {
        try {
          const watcher = watch(dir, { persistent: false }, (_event, name) => {
            // Without a name (some platforms), any change in the folder counts.
            if (!name || names.has(nameOf(String(name)))) settle(kind, entry);
          });
          // A folder that went away, or a watch the system ran out of: looked at again, and watched afresh then.
          watcher.on("error", () => settle(kind, entry));
          entry.watchers.push(watcher);
        } catch { /* a folder that can't be watched: the timed look still sees the change */ }
      }
    },
    close() {
      for (const kind of [...watched.keys()]) stop(kind);
    },
  };
}
