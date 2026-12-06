/** Small JSON values the app keeps on the phone between launches: the chat list as last seen, drafts, messages not yet sent. */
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
