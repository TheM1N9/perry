/**
 * Android only: the live notifications (the recording's and a chat reply's, modules/perry-live-activity) need the phone's
 * notification permission, which a build without push never asks for (src/push/push.tsx). Asked once, when one is about to be
 * wanted and the app is in front: a permission dialog cannot be shown from the background.
 */
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

let asked: Promise<boolean> | null = null;

/** Whether notifications are allowed; asks if they were never asked about and the app is in front. Never throws. */
export async function ensureNotifications(explicit = false): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  if (explicit && asked && await asked) return true;
  asked ??= (async () => {
    try {
      const now = await Notifications.getPermissionsAsync();
      if (now.granted) return true;
      // Expo can report "denied" before the first Android 13+ prompt when notifications are off.
      // Only an explicit setup request should ask again in that state.
      if (!now.canAskAgain || (!explicit && now.status !== "undetermined") || AppState.currentState !== "active") return false;
      return (await Notifications.requestPermissionsAsync()).granted;
    } catch {
      return false;
    }
  })().then((granted) => {
    // Looked at again next time unless it was granted: a not-now (the app was in the background) may become a yes, and a no is answered at once.
    if (!granted) asked = null;
    return granted;
  });
  return asked;
}
