/**
 * Small JSON values the app keeps on the phone between launches: the chat list as last seen, drafts, messages not yet sent.
 *
 * Only ever add to what is kept, never rename it, remove it or change what it means: an update that doesn't work is taken
 * back (src/updates), and the version before it then reads what the newer one wrote. The same goes for every file
 * written here, and for the pairing (src/perry/store.ts).
 */
import { File, Paths } from "expo-file-system";

const file = (name: string) => new File(Paths.document, `perry-${name}.json`);

export async function readKept<T>(name: string): Promise<T | null> {
  try {
    const target = file(name);
    return target.exists ? JSON.parse(await target.text()) as T : null;
  } catch {
    // Unreadable or half written: as if nothing was kept.
    return null;
  }
}

/** The same, at once, for what the first frame needs: a draft, the models last offered, where the app was. */
export function readKeptNow<T>(name: string): T | null {
  try {
    const target = file(name);
    return target.exists ? JSON.parse(target.textSync()) as T : null;
  } catch {
    // Unreadable or half written: as if nothing was kept.
    return null;
  }
}

export function writeKept(name: string, value: unknown) {
  try {
    const target = file(name);
    if (!target.exists) target.create();
    target.write(JSON.stringify(value));
  } catch {
    // Without a saved copy the next launch starts without it, as before.
  }
}

export function clearKept(name: string) {
  try { const target = file(name); if (target.exists) target.delete(); } catch { /* Nothing saved, or already gone: either way nothing is kept. */ }
}
