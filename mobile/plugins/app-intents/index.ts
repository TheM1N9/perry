/**
 * Siri, Shortcuts, Spotlight and the Action button: App Intents written in plain Swift (./swift), added to the app's own
 * target at prebuild, so they run in the app's process without starting React Native. Nothing is committed under ios/.
 * The intents need no entitlement and no App Group: they share the Keychain item of the app itself
 * (src/intents/session.ts). Android has none yet.
 */
import { IOSConfig, withXcodeProject, type ConfigPlugin } from "expo/config-plugins";
import fs from "node:fs";
import path from "node:path";

// PerryIntentsPackage.swift hands the app the Live Activity's buttons (modules/perry-live-activity), which are in a library, not in this target.
const FILES = ["PerryClient.swift", "PerryIntents.swift", "PerryIntentsPackage.swift"];

const withAppIntents: ConfigPlugin = (config) => withXcodeProject(config, (config) => {
  const { platformProjectRoot, projectName } = config.modRequest;
  if (!projectName) throw new Error("app-intents: no iOS project name.");
  const target = path.join(platformProjectRoot, projectName, "PerryIntents");
  fs.mkdirSync(target, { recursive: true });
  for (const file of FILES) {
    fs.copyFileSync(path.join(__dirname, "swift", file), path.join(target, file));
    // Added once: a prebuild over an existing project finds the file in it already.
    IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath: `${projectName}/PerryIntents/${file}`, groupName: `${projectName}/PerryIntents`, project: config.modResults });
  }
  return config;
});

export default withAppIntents;
