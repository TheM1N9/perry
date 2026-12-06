// The native app's hash, which names the builds an update is for (scripts/app-update.mjs). Left out: what cannot change
// the native app, so that the same code gives the same hash on the Mac the app was built on and where its updates are
// made. The bundle id is among them: a free Apple ID needs one of its own (README.md).
/** @type {import('expo/fingerprint').Config} */
module.exports = { sourceSkips: ["ExpoConfigVersions", "ExpoConfigRuntimeVersionIfString", "ExpoConfigIosBundleIdentifier", "ExpoConfigAndroidPackage", "PackageJsonScriptsAll", "GitIgnore"] };
