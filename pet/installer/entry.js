/**
 * The installed app's entry: build.mjs copies this into the package as
 * packaged.js. Running from source (`perry pet`) never loads it. It makes up
 * for what differs once installed, then starts pet/main.js.
 */

import { spawn } from "node:child_process";
import { app } from "electron";
import { enableCompileCache } from "./compile-cache.js";

// The service asks this app to copy browser files it may not read itself (browser-copy.js). Before anything
// else: no compile cache, lock, window or tray, and no Dock icon; then quit.
const copyRequest = process.argv.indexOf("--perry-copy-browser-data");
if (copyRequest > 0) {
  app.dock?.hide();
  const { copyBrowserData } = await import("./browser-copy.js");
  await copyBrowserData(process.argv[copyRequest + 1], app.isPackaged);
  app.exit(0);
  await new Promise(() => {});
}

// Before main.js and everything it loads: what Electron's Node compiles of them is kept for the next start.
enableCompileCache();

// Opened from the Start menu, Finder or an app launcher, which pass nothing: it is the desktop app, not only the pet.
if (!process.argv.includes("--desktop")) process.argv.push("--desktop");

// Windows shows notifications for the id on the installed shortcut (appId in build.mjs), not the name main.js sets.
if (process.platform === "win32") {
  const setId = app.setAppUserModelId.bind(app);
  app.setAppUserModelId = () => setId("app.perry.desktop");
}

// An AppImage runs from a mount that goes when it quits, and app.relaunch starts its helper from there, so
// nothing comes back (Restart, an update taking over). The file itself is started instead, at once; main.js
// waits, with --takeover, for the one quitting to let go of its lock. Through bash (AppRun needs it too), which
// first closes what this one inherited: the AppImage runtime keeps the old mount while anything holds those.
if (process.env.APPIMAGE) {
  const afresh = 'for fd in /proc/$$/fd/*; do fd=${fd##*/}; [ "$fd" -gt 2 ] && exec {fd}>&-; done; exec "$0" "$@"';
  app.relaunch = ({ args = process.argv.slice(1) } = {}) => {
    spawn("bash", ["-c", afresh, process.env.APPIMAGE, ...args], { detached: true, stdio: "ignore" }).unref();
  };
}

await import("./main.js");
