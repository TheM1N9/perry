/**
 * What Siri and Shortcuts need to reach Perry without the app's JavaScript running (the App Intents in
 * plugins/app-intents/swift): the addresses, the key and the server id, in a Keychain item of their own. The intents are plain
 * Swift in the app's process, so a spoken "add a to-do" never starts React Native. Kept in step with the pairing (store.ts).
 * iPhone only; written again only when something in it changed.
 */
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/** Read by name in plugins/app-intents/swift/PerryClient.swift: change both together. The Keychain service gets ":no-auth" from expo-secure-store. */
const OPTIONS = { keychainService: "perry.intents", keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const NAME = "session";
let written: string | null = null;

/** `stored`: the pairing as store.ts keeps it. Only its addresses, key, id and name go. */
export async function keepForIntents(stored: string): Promise<void> {
  if (Platform.OS !== "ios") return;
  try {
    const { urls, key, serverId, name } = JSON.parse(stored) as { urls?: string[]; key?: string; serverId?: string; name?: string };
    if (!urls?.length || !key || !serverId) return;
    const value = JSON.stringify({ urls, key, serverId, name });
    if (value === written) return;
    await SecureStore.setItemAsync(NAME, value, OPTIONS);
    written = value;
  } catch { /* the intents then say Perry is not set up here */ }
}

/**
 * Unpairing takes the key out of the intents' reach. A delete the Keychain refuses is tried again, then the item is
 * overwritten with one the intents cannot read as a pairing (PerryClient.session); if even that fails the caller hears of it,
 * and the next launch tries again for an app that is not paired (store.ts).
 */
export async function forgetForIntents(): Promise<void> {
  written = null;
  if (Platform.OS !== "ios") return;
  try {
    await SecureStore.deleteItemAsync(NAME, OPTIONS);
  } catch {
    try {
      await SecureStore.deleteItemAsync(NAME, OPTIONS);
    } catch (error) {
      await SecureStore.setItemAsync(NAME, "{}", OPTIONS).catch(() => { throw error; });
    }
  }
}
