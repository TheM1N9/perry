import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ConfigContext, ExpoConfig } from "expo/config";
import { withExpoPlist, type ConfigPlugin } from "expo/config-plugins";

/**
 * The phone's updates are kept under one name whichever of Perry's addresses they came from: without it
 * expo-updates files them by address, and the app on Wi-Fi would not find the one it took over Tailscale.
 */
const withUpdatesScope: ConfigPlugin = (config) => withExpoPlist(config, (plist) => { plist.modResults.EXUpdatesScopeKey = "perry"; return plist; });

/** The Firebase app config for the Android build, or null when there is none or it is turned off. */
function googleServicesFile(): string | null {
  const named = process.env.PERRY_ANDROID_GOOGLE_SERVICES?.trim();
  if (named?.toLowerCase() === "off") return null;
  const file = named ? resolve(named) : join(homedir(), ".perry-android", "google-services.json");
  return existsSync(file) ? file : null;
}

/**
 * app.json, and two switches: `PERRY_IOS_PUSH=off` builds the iPhone app without push, as an Apple account that
 * isn't paid needs (Xcode refuses to sign an app that asks for it). The app then says in Settings that
 * notifications are off and why, and asks for no permission (src/push/device.ts, E43). Android is unaffected.
 * `PERRY_IOS_SHARE=off` builds the iPhone app without the share sheet extension, which needs an App Group: one the same Apple account
 * cannot have (plugins/share). The share sheet then doesn't list Perry; Android's is unaffected.
 * A third is Android's: its push needs the Firebase app config, kept outside the repository. `PERRY_ANDROID_GOOGLE_SERVICES`
 * names its path (default ~/.perry-android/google-services.json); `off` builds without it. Without the file the Android app
 * still builds and works, says in Settings → Notifications that push is off, and asks for no permission.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const iosPush = process.env.PERRY_IOS_PUSH?.trim().toLowerCase() !== "off";
  const iosShare = process.env.PERRY_IOS_SHARE?.trim().toLowerCase() !== "off";
  const androidServices = googleServicesFile();
  const app = {
    ...config,
    android: { ...config.android, ...(androidServices ? { googleServicesFile: androidServices } : {}) },
    name: config.name ?? "Perry",
    slug: config.slug ?? "perry",
    plugins: (config.plugins ?? []).map((plugin) => Array.isArray(plugin) && plugin[0] === "expo-notifications" && !iosPush ? ["expo-notifications", { ...plugin[1], enableRemoteNotifications: false }] : plugin === "./plugins/share" && !iosShare ? ["./plugins/share", { ios: false }] : plugin),
    extra: { ...config.extra, iosPush, androidPush: androidServices !== null },
    // This build's native side, as a hash: an update made for another is never offered, nor taken.
    runtimeVersion: { policy: "fingerprint" },
    updates: {
      // Nowhere: each phone takes its updates from the Perry it is paired with (src/updates/app-update.ts).
      url: "https://perry.invalid/api/phone-app/manifest",
      // At each start, by the native side and without waiting: a fixed update arrives even when the JavaScript is stuck.
      checkAutomatically: "ON_LOAD",
      // One that failed stays among them, and must not push out the good one before it.
      maxUpdatesToKeep: 4,
      fallbackToCacheTimeout: 0,
      codeSigningCertificate: "./certs/phone-updates.crt",
      codeSigningMetadata: { keyid: "perry", alg: "rsa-v1_5-sha256" },
      // Lets the app say which of Perry's addresses to look at. What Expo drops with it, the built-in app to fall back on, is kept (patches/expo-updates).
      disableAntiBrickingMeasures: true,
      enableBsdiffPatchSupport: false,
    },
  } satisfies ExpoConfig;
  return withUpdatesScope(app);
};
