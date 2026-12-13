import { requireOptionalNativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

type Android = {
  addListener(event: "onPhoneStatus", listener: () => void): { remove(): void };
  phoneStatus(): { enabled: boolean; accessibility: boolean; sharing: boolean; notifications: boolean };
  enablePhone(generation: string): void;
  stopPhone(): void;
  phoneWake(): Promise<void>;
  openAccessibility(): void;
  shareScreen(): void;
};
export const android = Platform.OS === "android" ? requireOptionalNativeModule<Android>("PerryIntents") : null;
const share = Platform.OS === "ios" ? requireOptionalNativeModule<{ container(): string | null; appGroup?(): string | null }>("PerryShare") : null;
const accessGroup = share?.appGroup?.() ?? undefined;
export const broadcast = !!accessGroup && !!share?.container();
const options = { keychainService: "perry.broadcast", accessGroup, keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const enabled = "perry.phone.generation";

export function localAccess() {
  if (Platform.OS === "android") return !!android?.phoneStatus().enabled;
  try { return Platform.OS === "ios" && !!SecureStore.getItem(enabled); }
  catch { return false; } // The keychain is unavailable while locked.
}

export function allowPhone(generation: string, frame: string | undefined, device: string, serverId: string, urls: string[]) {
  if (android) android.enablePhone(generation);
  else if (Platform.OS === "ios") {
    SecureStore.setItem(enabled, generation, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    if (broadcast && frame) SecureStore.setItem("frame", JSON.stringify({ key: frame, device, serverId, urls }), options);
  }
}

/** Revoke locally first, including when unpairing without a connection. */
export function stopPhone() {
  if (android) android.stopPhone();
  else if (Platform.OS === "ios") {
    try { if (broadcast) SecureStore.setItem("frame", "{}", options); }
    finally { SecureStore.setItem(enabled, ""); }
  }
}
