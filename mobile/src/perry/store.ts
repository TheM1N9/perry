/** The paired server and this phone's key, in the Keychain or Keystore. Only ever add to it: an older version of the app may read it (src/chats/kept.ts). */
import { stopPhone } from "~/phone/access";
import * as SecureStore from "expo-secure-store";
import { forgetForIntents, keepForIntents } from "~/intents/session";

const NAME = "perry.server";
/** Kept when unpairing, so pairing again replaces this phone's old device. */
const INSTALL = "perry.install";
/** This phone's iroh key and Perry's (anywhere.ts): never in a backup, so a phone set up from one is no second owner of it. */
const ANYWHERE = "perry.anywhere";

/** At once, so the app opens on its first screen, not on a wait for it. */
export const readStored = () => SecureStore.getItem(NAME);
export const writeStored = async (value: string) => { await SecureStore.setItemAsync(NAME, value); await keepForIntents(value); };
export const clearStored = async () => {
  try { stopPhone(); }
  finally { await Promise.all([SecureStore.deleteItemAsync(NAME), SecureStore.deleteItemAsync(ANYWHERE), forgetForIntents()]); }
};
export const readAnywhere = () => SecureStore.getItem(ANYWHERE);
export const writeAnywhere = (value: string) => SecureStore.setItemAsync(ANYWHERE, value, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
export const readInstallId = () => SecureStore.getItemAsync(INSTALL);
export const writeInstallId = (value: string) => SecureStore.setItemAsync(INSTALL, value);

/** A pairing made before the intents existed has no copy for them yet: once at launch, not only when it next changes. */
/** Storage that cannot be read now is left to the provider, which reads it again and retries. A phone not paired has nothing for them to keep: a copy a failed unpairing left is removed. */
{
  try {
    const paired = readStored();
    if (paired) void keepForIntents(paired);
    else void forgetForIntents().catch(() => {});
  } catch { /* Unreadable now (not unpaired): left alone; the provider's own read says so. */ }
}
