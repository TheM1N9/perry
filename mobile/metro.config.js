// Metro, plus the code this app shares with the rest of the repository: Perry's
// backend client (../client, which imports ../lib), the typed function names
// (../convex/_generated) and the backend's plain helpers (../convex/lib).
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withUniwindConfig } = require("uniwind/metro");

const config = getDefaultConfig(__dirname);
const own = __dirname + path.sep;

config.watchFolders = ["client", "lib", "convex/_generated", "convex/lib"].map((folder) => path.resolve(__dirname, "..", folder));

// Shared files take their packages (react, convex) from this app, not from the
// root install: one copy of React, and CI bundles with this lockfile.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const shared = !context.originModulePath.startsWith(own);
  const bare = !moduleName.startsWith(".") && !path.isAbsolute(moduleName);
  return context.resolveRequest(shared && bare ? { ...context, originModulePath: path.join(__dirname, "package.json") } : context, moduleName, platform);
};

// The Tailwind classes T3 Code's kit (src/t3) is styled with, compiled to native styles from global.css.
module.exports = withUniwindConfig(config, { cssEntryFile: "./global.css", dtsFile: "./uniwind-types.d.ts", polyfills: { rem: 14 } });
