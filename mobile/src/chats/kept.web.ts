/** kept.ts for checking the app in a browser: localStorage. */
export const readKept = async <T>(name: string): Promise<T | null> => readKeptNow<T>(name);

export function readKeptNow<T>(name: string): T | null {
  try {
    return JSON.parse(globalThis.localStorage.getItem(`perry.${name}`) ?? "null") as T | null;
  } catch {
    // Unreadable or blocked: as if nothing was kept.
    return null;
  }
}

export function writeKept(name: string, value: unknown) {
  try { globalThis.localStorage.setItem(`perry.${name}`, JSON.stringify(value)); } catch { /* Storage full or blocked: the next launch starts without it. */ }
}

export function clearKept(name: string) {
  try { globalThis.localStorage.removeItem(`perry.${name}`); } catch { /* Storage blocked: there is nothing it could have kept. */ }
}
