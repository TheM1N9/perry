/**
 * Adds an app extension target (a widget for a Live Activity, a share extension) to the generated Xcode project, from plain
 * Swift files, and embeds it in the app. Nothing is committed under ios/: `expo prebuild` makes it again each time. The
 * extension's bundle id is the app's plus a suffix; the signing team is whatever the app's target has, and left to Xcode's
 * own choice when it has none (the owner's Apple ID, as for the app: mobile/README.md).
 */
const { withXcodeProject } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

/**
 * Plain JavaScript: Expo only transpiles a plugin's entry file, so what it requires cannot be TypeScript.
 * @typedef {object} ExtensionOptions
 * @property {string} name The target and its folder under ios/.
 * @property {string} bundleSuffix Appended to the app's bundle id, with a dot.
 * @property {string[]} sources Absolute paths of the Swift files to compile into it.
 * @property {string[]} [resources] Absolute paths of files (an image) to bundle with it.
 * @property {Record<string, unknown>} info The extension's Info.plist, besides the usual keys.
 * @property {string[]} frameworks
 * @property {Record<string, unknown>} [entitlements] Written as `<name>.entitlements` when given.
 * @property {string} [deploymentTarget] The system's floor for it (the app's own is 17.5).
 */

const xml = (value, pad = "") => {
  if (typeof value === "boolean") return `${pad}<${value}/>`;
  if (typeof value === "number") return `${pad}<integer>${value}</integer>`;
  if (typeof value === "string") return `${pad}<string>${value.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`;
  if (Array.isArray(value)) return `${pad}<array>\n${value.map((item) => xml(item, `${pad}  `)).join("\n")}\n${pad}</array>`;
  const entries = Object.entries(value );
  return `${pad}<dict>\n${entries.map(([key, item]) => `${pad}  <key>${key}</key>\n${xml(item, `${pad}  `)}`).join("\n")}\n${pad}</dict>`;
};
const plist = (value) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${xml(value)}\n</plist>\n`;

/** @type {(config: any, options: ExtensionOptions) => any} */
const withIosExtension = (config, options) => withXcodeProject(config, (config) => {
  const { platformProjectRoot } = config.modRequest;
  const project = config.modResults;
  const { name } = options;
  const bundleId = `${config.ios?.bundleIdentifier ?? "app.perry.mobile"}.${options.bundleSuffix}`;
  const folder = path.join(platformProjectRoot, name);
  fs.mkdirSync(folder, { recursive: true });
  const files = options.sources.map((source) => {
    fs.copyFileSync(source, path.join(folder, path.basename(source)));
    return path.basename(source);
  });
  const resources = (options.resources ?? []).map((source) => {
    fs.copyFileSync(source, path.join(folder, path.basename(source)));
    return path.basename(source);
  });
  const entitlements = options.entitlements ? `${name}.entitlements` : undefined;
  if (entitlements) fs.writeFileSync(path.join(folder, entitlements), plist(options.entitlements));
  fs.writeFileSync(path.join(folder, "Info.plist"), plist({
    CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
    CFBundleDisplayName: config.name,
    CFBundleExecutable: "$(EXECUTABLE_NAME)",
    CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: "$(PRODUCT_NAME)",
    CFBundlePackageType: "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
    CFBundleShortVersionString: config.version ?? "1.0.0",
    CFBundleVersion: config.ios?.buildNumber ?? "1",
    ...options.info,
  }));

  // A prebuild over an existing ios/ has the target already: its files are the new ones, and that is all.
  if (project.pbxTargetByName(name)) return config;

  const mainTarget = project.getFirstTarget();
  // Also embeds it in the app and makes the app depend on it, which the library only does where these sections exist (a
  // project with no dependency yet has none).
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const target = project.addTarget(name, "app_extension", name, bundleId);
  const group = project.addPbxGroup([...files, ...resources, "Info.plist", ...(entitlements ? [entitlements] : [])], name, name);
  const mainGroup = project.getFirstProject().firstProject.mainGroup;
  project.addToPbxGroup(group.uuid, mainGroup);
  project.addBuildPhase(files.filter((file) => file.endsWith(".swift")), "PBXSourcesBuildPhase", "Sources", target.uuid);
  project.addBuildPhase(resources, "PBXResourcesBuildPhase", "Resources", target.uuid);
  project.addBuildPhase(options.frameworks.map((framework) => `${framework}.framework`), "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

  // Build settings, on both configurations.
  const lists = project.pbxXCConfigurationList();
  const configs = project.pbxXCBuildConfigurationSection();
  const teamOf = (uuid) => lists[project.pbxNativeTargetSection()[uuid].buildConfigurationList].buildConfigurations
    .map(({ value }) => configs[value].buildSettings.DEVELOPMENT_TEAM).find(Boolean);
  const team = teamOf(mainTarget.uuid);
  const list = lists[project.pbxNativeTargetSection()[target.uuid].buildConfigurationList];
  for (const { value } of list.buildConfigurations) {
    const settings = configs[value].buildSettings;
    Object.assign(settings, {
      INFOPLIST_FILE: `"${name}/Info.plist"`,
      SWIFT_VERSION: "5.0",
      IPHONEOS_DEPLOYMENT_TARGET: options.deploymentTarget ?? "17.5",
      TARGETED_DEVICE_FAMILY: '"1"',
      CODE_SIGN_STYLE: "Automatic",
      CURRENT_PROJECT_VERSION: config.ios?.buildNumber ?? "1",
      MARKETING_VERSION: config.version ?? "1.0.0",
      ...(entitlements ? { CODE_SIGN_ENTITLEMENTS: `"${name}/${entitlements}"` } : {}),
      ...(team ? { DEVELOPMENT_TEAM: team } : {}),
    });
  }
  return config;
});

module.exports = { withIosExtension };
