/**
 * Told when a file changes, without polling it. fs.watchFile stats the file on
 * a timer (every 1–2 s here, for days); this asks the system to say when the
 * file changes instead (inotify, kqueue, ReadDirectoryChangesW), so an idle
 * app does not wake at all.
 *
 * The file is watched, not its folder: Perry's home is busy (logs, the
 * database), and a folder watch wakes on every write in it. A file saved by
 * renaming a new one over it (as desktop.json and pet.json are) is a new file
 * each time, so any event re-arms the watch on whatever is at the path now.
 * A file that is not there yet (Perry not set up) is looked for now and then,
 * since the only way to hear it appear would be to watch that busy folder.
 */

import { existsSync, watch } from "node:fs";

/** Saves come as a burst of events (write, rename, chmod): one call for them. */
const SETTLE_MS = 150;
/** How often a file that does not exist yet is looked for. */
const MISSING_POLL_MS = 30_000;

/** `onChange()` after `file` changes, appears or goes. `close()` ends it. */
export function watchPath(file, onChange) {
  let watcher = null;
  let timer = null;
  let closed = false;

  const fire = () => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (closed) return;
      // Watched again each time: the file may have just been made, replaced or deleted.
      arm();
      onChange();
    }, SETTLE_MS);
  };

  const stop = () => {
    watcher?.close();
    watcher = null;
    clearTimeout(timer);
    timer = null;
  };

  const waitFor = () => {
    timer = setTimeout(() => {
      timer = null;
      if (closed) return;
      if (existsSync(file)) fire();
      else waitFor();
    }, MISSING_POLL_MS);
    timer.unref?.();
  };

  function arm() {
    stop();
    if (!existsSync(file)) return waitFor();
    try {
      watcher = watch(file, { persistent: false }, () => fire());
      // Deleted, unmounted, or the watch went stale: looked at again.
      watcher.on("error", () => fire());
    } catch {
      // Gone between the check and the watch, out of watches, or a file system that can't: looked for later.
      watcher = null;
      waitFor();
    }
  }

  arm();
  return {
    close() {
      closed = true;
      stop();
    },
  };
}
