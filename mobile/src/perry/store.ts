/** The paired server and this phone's key, in the Keychain or Keystore. */
import * as SecureStore from "expo-secure-store";

const NAME = "perry.server";

export const readStored = () => SecureStore.getItemAsync(NAME);
export const writeStored = (value: string) => SecureStore.setItemAsync(NAME, value);
export const clearStored = () => SecureStore.deleteItemAsync(NAME);
