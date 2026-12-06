/** The paired server and this phone's key, in the Keychain or Keystore. Only ever add to it: an older version of the app may read it (src/chats/kept.ts). */
import * as SecureStore from "expo-secure-store";

const NAME = "perry.server";
/** Kept when unpairing, so pairing again replaces this phone's old device. */
const INSTALL = "perry.install";

/** At once, so the app opens on its first screen, not on a wait for it. */
export const readStored = () => SecureStore.getItem(NAME);
export const writeStored = (value: string) => SecureStore.setItemAsync(NAME, value);
export const clearStored = () => SecureStore.deleteItemAsync(NAME);
export const readInstallId = () => SecureStore.getItemAsync(INSTALL);
export const writeInstallId = (value: string) => SecureStore.setItemAsync(INSTALL, value);
