/**
 * Perry's folder is only for the person he runs for: on macOS and Linux no
 * other user of the computer can open it, so nothing inside has to be walked,
 * however much there is. Windows keeps a user's folder to them by itself.
 *
 * A folder or file that can't be changed is left as it is, and Perry starts
 * all the same. Plain JavaScript and no Electron, as the server and the runner
 * use it too (runner/home.ts).
 */

import { chmodSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Keep other users out of `path`, or of what it links to, if it is this user's. Whether they are out; what isn't there is. */
export function keepPrivate(path) {
  if (process.platform === "win32") return true;
  try {
    const { mode, uid } = statSync(/*turbopackIgnore: true*/ path);
    if (!(mode & 0o077)) return true;
    // Another user's is theirs to change, even for root.
    if (uid !== process.getuid()) return false;
    chmodSync(/*turbopackIgnore: true*/ path, mode & 0o7700);
    // Some disks (exFAT, a network share) take the change and keep no modes.
    return !(statSync(/*turbopackIgnore: true*/ path).mode & 0o077);
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

/**
 * Keep other users out of Perry's folder. One that can't be closed (another
 * user's, say) has each thing directly in it closed instead. Whether the
 * folder itself is closed.
 */
export function keepHomePrivate(home) {
  if (keepPrivate(home)) return true;
  try {
    for (const entry of readdirSync(/*turbopackIgnore: true*/ home, { withFileTypes: true })) {
      // A link leads to something kept elsewhere, which may be shared on purpose.
      if (!entry.isSymbolicLink()) keepPrivate(join(/*turbopackIgnore: true*/ home, entry.name));
    }
  } catch { /* can't be listed: nothing more to do */ }
  return false;
}
