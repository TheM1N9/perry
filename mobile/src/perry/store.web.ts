/**
 * For checking the app in a browser (Expo's web target) only: expo-secure-store
 * has no web version, and localStorage is not a safe place for a key. The app
 * ships to iOS and Android, which use store.ts.
 */
const NAME = "perry.server";
const INSTALL = "perry.install";

export const readStored = () => globalThis.localStorage.getItem(NAME);
export const writeStored = async (value: string) => globalThis.localStorage.setItem(NAME, value);
export const clearStored = async () => globalThis.localStorage.removeItem(NAME);
/** A browser has no port of its own to reach Perry by. */
export const readAnywhere = () => null;
export const writeAnywhere = async (_value: string) => {};
export const readInstallId = async () => globalThis.localStorage.getItem(INSTALL);
export const writeInstallId = async (value: string) => globalThis.localStorage.setItem(INSTALL, value);
