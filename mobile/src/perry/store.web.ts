/**
 * For checking the app in a browser (Expo's web target) only: expo-secure-store
 * has no web version, and localStorage is not a safe place for a key. The app
 * ships to iOS and Android, which use store.ts.
 */
const NAME = "perry.server";

export const readStored = async () => globalThis.localStorage.getItem(NAME);
export const writeStored = async (value: string) => globalThis.localStorage.setItem(NAME, value);
export const clearStored = async () => globalThis.localStorage.removeItem(NAME);
