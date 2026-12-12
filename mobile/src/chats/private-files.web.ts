/** private-files.ts for checking the app in a browser: localStorage. */
import { clearKept, readKeptNow, writeKept } from "./kept";

const PREFIX = "private.";
export const readPrivate = <T>(name: string): T | null => readKeptNow<T>(`${PREFIX}${name}`);
export const writePrivate = (name: string, value: unknown) => writeKept(`${PREFIX}${name}`, value);
export const removePrivate = (name: string) => clearKept(`${PREFIX}${name}`);

export function clearPrivate() {
  try {
    for (const key of Object.keys(globalThis.localStorage)) if (key.startsWith(`perry.${PREFIX}`)) globalThis.localStorage.removeItem(key);
  } catch { /* Storage blocked: there is nothing it could have kept. */ }
}
