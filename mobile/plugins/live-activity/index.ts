/**
 * The recording's and a running chat reply's Live Activities (lock screen and Dynamic Island): a widget extension of plain SwiftUI, drawn by the system,
 * plus the app's own module that starts and changes it (modules/perry-live-activity). The shared types and the buttons (Pause, Continue
 * and Stop on the recording, Stop on a chat) are one file each, compiled into both. No App Group and no entitlement: the app drives the activity itself,
 * and the buttons run in the app's process. The app's Info.plist says it uses Live Activities.
 */
import { withInfoPlist, type ConfigPlugin } from "expo/config-plugins";
import path from "node:path";
import { withIosExtension } from "../ios-extension";

const withLiveActivity: ConfigPlugin = (config) => {
  config = withInfoPlist(config, (config) => { config.modResults.NSSupportsLiveActivities = true; return config; });
  return withIosExtension(config, {
    name: "PerryRecordingActivity",
    bundleSuffix: "recording",
    sources: [
      path.join(__dirname, "RecordingWidget.swift"), path.join(__dirname, "ChatWidget.swift"),
      path.join(__dirname, "../../modules/perry-live-activity/ios/RecordingShared.swift"), path.join(__dirname, "../../modules/perry-live-activity/ios/ChatShared.swift"),
    ],
    resources: [path.join(__dirname, "PerryAvatar.png")],
    info: { NSExtension: { NSExtensionPointIdentifier: "com.apple.widgetkit-extension" } },
    frameworks: ["SwiftUI", "WidgetKit", "ActivityKit", "AppIntents"],
  });
};

export default withLiveActivity;
