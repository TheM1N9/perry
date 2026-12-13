/**
 * The share sheet: a share extension (plain SwiftUI, added to the Xcode project at prebuild) that queues a link, photo, PDF,
 * file or text in an App Group folder, which the app (modules/perry-share, src/share/) sends through its outbox or as a to-do.
 * Android gets an ACTION_SEND filter on the main activity, taken by the same module.
 *
 * The App Group is `group.<the app's bundle id>`: Xcode registers it with the team that signs the app and the extension (a paid
 * Apple account; `PERRY_IOS_SHARE=off` builds without the extension for one that is not).
 */
import { withAndroidManifest, withEntitlementsPlist, withInfoPlist, type ConfigPlugin } from "expo/config-plugins";
import path from "node:path";
import { withIosExtension } from "../ios-extension";

const groupOf = (bundleId: string | undefined) => `group.${bundleId ?? "app.perry.mobile"}`;

const FILTERS = [
  { action: "android.intent.action.SEND", mime: "text/plain" },
  { action: "android.intent.action.SEND", mime: "image/*" },
  { action: "android.intent.action.SEND", mime: "application/pdf" },
  { action: "android.intent.action.SEND_MULTIPLE", mime: "image/*" },
  // Videos and any other file: the share menu lists Perry for all of them, as the iPhone's does (the extension takes any file).
  { action: "android.intent.action.SEND", mime: "*/*" },
  { action: "android.intent.action.SEND_MULTIPLE", mime: "*/*" },
];

/** `{ ios: false }`: Android only (PERRY_IOS_SHARE=off). */
const withShare: ConfigPlugin<{ ios?: boolean } | undefined> = (config, options) => {
  const group = groupOf(config.ios?.bundleIdentifier);
  const ios = options?.ios !== false;
  if (ios) config = withEntitlementsPlist(config, (config) => {
    config.modResults["com.apple.security.application-groups"] = [group];
    return config;
  });
  // The module reads the group's name from here.
  if (ios) config = withInfoPlist(config, (config) => { config.modResults.PerryAppGroup = group; return config; });
  config = withAndroidManifest(config, (config) => {
    const main = config.modResults.manifest.application?.[0]?.activity?.find((activity) => activity.$["android:name"] === ".MainActivity");
    if (!main) throw new Error("share: no .MainActivity in the Android manifest.");
    const filters = (main["intent-filter"] ??= []);
    for (const { action, mime } of FILTERS) {
      if (filters.some((filter) => filter.action?.some((entry) => entry.$["android:name"] === action) && filter.data?.some((entry) => entry.$["android:mimeType"] === mime))) continue;
      filters.push({ action: [{ $: { "android:name": action } }], category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }], data: [{ $: { "android:mimeType": mime } }] });
    }
    return config;
  });
  if (!ios) return config;
  config = withIosExtension(config, {
    name: "PerryBroadcast",
    bundleSuffix: "broadcast",
    sources: [path.join(__dirname, "SampleHandler.swift"), path.join(__dirname, "../app-intents/swift/PerryClient.swift")],
    info: {
      CFBundleDisplayName: "Share screen with Perry",
      PerryAppGroup: group,
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      NSExtension: {
        NSExtensionPointIdentifier: "com.apple.broadcast-services-upload",
        NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).SampleHandler",
        NSExtensionAttributes: { RPBroadcastProcessMode: "RPBroadcastProcessModeSampleBuffer" },
      },
    },
    frameworks: ["ReplayKit", "CoreImage", "Security"],
    entitlements: { "com.apple.security.application-groups": [group] },
  });
  return withIosExtension(config, {
    name: "PerryShareExtension",
    bundleSuffix: "share",
    sources: [path.join(__dirname, "ShareViewController.swift")],
    info: {
      PerryAppGroup: group,
      NSExtension: {
        NSExtensionPointIdentifier: "com.apple.share-services",
        NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).ShareViewController",
        NSExtensionAttributes: {
          NSExtensionActivationRule: {
            NSExtensionActivationSupportsWebURLWithMaxCount: 1,
            NSExtensionActivationSupportsWebPageWithMaxCount: 1,
            NSExtensionActivationSupportsText: true,
            NSExtensionActivationSupportsImageWithMaxCount: 10,
            NSExtensionActivationSupportsMovieWithMaxCount: 10,
            NSExtensionActivationSupportsFileWithMaxCount: 10,
          },
        },
      },
    },
    frameworks: ["SwiftUI", "UniformTypeIdentifiers", "UserNotifications"],
    entitlements: { "com.apple.security.application-groups": [group] },
  });
};

export default withShare;
