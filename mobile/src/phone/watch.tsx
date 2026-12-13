import { useEffect } from "react";
import { Alert, AppState, Linking, Platform } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { usePerry } from "~/perry/provider";
import { unencrypted } from "~/perry/server";
import { android, localAccess } from "./access";

/** The foreground subscription and the native FCM wake both go through the same one-shot claim. */
export function PhoneWatch() {
  const { session, connection } = usePerry();
  const { client, server: { key, url } } = session!;
  const online = connection.status === "online" && !unencrypted(url);
  const { value } = useOptionalQuery(api.phoneUse.pending, online && Platform.OS !== "web" ? { key } : "skip", { missingOk: true });
  const id = value?.id;
  const shortcut = value?.shortcut;
  useEffect(() => {
    if (!id || !online) return;
    if (android) {
      if (localAccess()) void android.phoneWake().catch(() => {});
      return;
    }
    if (!shortcut || Platform.OS !== "ios") return;
    let alive = true;
    const decide = async (allow: boolean) => {
      if (!alive || !localAccess() || AppState.currentState !== "active") return;
      const job = await client.mutation(api.phoneUse.claim, { key, id });
      if (!job || job.input.action !== "shortcut" || job.input.name !== shortcut) return;
      let opened = false;
      if (allow && alive && AppState.currentState === "active" && localAccess()) {
        try {
          await Linking.openURL(`shortcuts://run-shortcut?name=${encodeURIComponent(shortcut)}`);
          opened = true;
        } catch { /* Shortcuts may be uninstalled. */ }
      }
      await client.mutation(api.phoneUse.complete, {
        key, id, text: opened ? "Opened Shortcuts. Completion is unknown." : allow ? "Unavailable" : "Declined", failed: !opened,
      });
    };
    // The request can arrive while iOS is bringing Perry to the foreground.
    let shown = false;
    const show = () => {
      if (!alive || shown || AppState.currentState !== "active" || !localAccess()) return;
      shown = true;
      Alert.alert("Run this Shortcut?", `“${shortcut}” can act in other apps with the permissions you gave it. Check its steps in Shortcuts first.`, [
        { text: "Cancel", style: "cancel", onPress: () => { void decide(false).catch(() => {}); } },
        { text: "Run Shortcut", onPress: () => { void decide(true).catch(() => {}); } },
      ]);
    };
    const listener = AppState.addEventListener("change", show);
    show();
    return () => { alive = false; listener.remove(); };
  }, [client, id, key, online, shortcut]);
  return null;
}
