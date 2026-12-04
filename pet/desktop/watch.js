/**
 * Told when a file changes, without polling it. fs.watchFile stats the file on
 * a timer (every 1–2 s here, for days); this asks the system to say when its
 * folder changes instead (inotify, FSEvents, ReadDirectoryChangesW), so an
 * idle app does not wake at all.
 *
 * The folder is watched, not the file: a file saved by renaming a new one over
 * it (as desktop.json and pet.json are) is a new file each time, and a watch of
 * the old one would hear nothing more. A folder that does not exist yet (Perry
 * not set up) is waited for from the nearest one that does. Where the system
 * can't watch at all, it falls back to a slow poll.
 */

import { existsSync, unwatchFile, watch, watchFile } from "node:fs";
import { basename, dirname } from "node:path";

/** Saves come as a burst of events (write, rename, chmod): one call for them. */
const SETTLE_MS = 150;
/** Only where watching is not possible. */
const FALLBACK_POLL_MS = 10_000;

/** `onChange()` after `file` (or the way to it) changes. `close()` ends it. */
export function watchPath(file, onChange) {
  let watcher = null;
  let polling = false;
  let timer = null;
  let closed = false;

  const fire = () => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (closed) return;
      // Watched again each time: the folder may have just been made, or replaced.
      arm();
      onChange();
    }, SETTLE_MS);
  };

  const stop = () => {
    watcher?.close();
    watcher = null;
    if (polling) unwatchFile(file, fire);
    polling = false;
  };

  function arm() {
    stop();
    // The nearest folder there is, and the name in it on the way to the file.
    let dir = dirname(file);
    let name = basename(file);
    while (!existsSync(dir) && dirname(dir) !== dir) {
      name = basename(dir);
      dir = dirname(dir);
    }
    try {
      watcher = watch(dir, { persistent: false }, (_event, changed) => {
        // No name: the system could not say which, so it may be this one.
        if (!changed || String(changed) === name) fire();
      });
      // The folder went (deleted, unmounted): looked for again.
      watcher.on("error", () => fire());
    } catch {
      // Out of watches, or a file system that can't: a slow poll rather than nothing.
      watcher = null;
      polling = true;
      watchFile(file, { interval: FALLBACK_POLL_MS, persistent: false }, fire);
    }
  }

  arm();
  return {
    close() {
      closed = true;
      clearTimeout(timer);
      timer = null;
      stop();
    },
  };
}
