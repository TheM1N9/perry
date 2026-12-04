import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * app.json, and one switch: `PERRY_IOS_PUSH=off` builds the iPhone app without push, as an Apple account that
 * isn't paid needs (Xcode refuses to sign an app that asks for it). The app then says in Settings that
 * notifications are off and why, and asks for no permission (src/push/device.ts, E43). Android is unaffected.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const iosPush = process.env.PERRY_IOS_PUSH?.trim().toLowerCase() !== "off";
  return {
    ...config,
    name: config.name ?? "Perry",
    slug: config.slug ?? "perry",
    plugins: (config.plugins ?? []).map((plugin) => plugin === "expo-notifications" && !iosPush ? ["expo-notifications", { enableRemoteNotifications: false }] : plugin),
    extra: { ...config.extra, iosPush },
  };
};
