/**
 * The installed desktop app keeping itself up to date, with electron-updater, from its version's channel
 * (version.js): pet/installer/build.mjs names the channel's address in the app's app-update.yml, beside the update
 * files it writes with the installers. An app built from a checkout, or without Perry, has none and never looks.
 *
 * Where the app can replace itself (Windows' installer, Linux's AppImage, a signed Mac app), a newer app downloads in the
 * background and goes in as the app quits, or at once from the menu; opened again, it carries a newer Perry, and moves
 * Perry onto it (setup.js). Where it can't (an unsigned Mac app: Squirrel takes only a signed one; a deb, which needs
 * an administrator), the menu offers the newer app's download page instead.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { app, shell } from "electron";
import electronUpdater from "electron-updater";
import { channelOf, RELEASES } from "./version.js";

/** The first look waits until the app has settled; then one every few hours, for an app left open for days. */
const FIRST_LOOK_MS = 60_000;
const LOOK_EVERY_MS = 6 * 60 * 60_000;

/**
 * Whether this app can put a newer one in its own place: Windows' installer, Linux's AppImage, and a Mac app that was
 * signed (pet/installer/build.mjs marks it so in its package.json).
 */
function replacesItself(platform = process.platform, env = process.env) {
  if (platform === "win32" || (platform === "linux" && Boolean(env.APPIMAGE))) return true;
  if (platform !== "darwin") return false;
  try {
    return JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")).perryUpdates?.replaces === true;
  } catch {
    return false;
  }
}

/**
 * Looks for a newer app, and says what it found through `onChange({ version, ready })`: `version` the newer one, or
 * null; `ready` once it has downloaded and goes in at the next quit. Null when this app has no update feed.
 */
export function appUpdates({ onChange, onError }) {
  if (!app.isPackaged || !existsSync(join(process.resourcesPath, "app-update.yml"))) return null;
  const { autoUpdater } = electronUpdater;
  const replaces = replacesItself();
  let found = { version: null, ready: false };
  const tell = (next) => {
    if (next.version === found.version && next.ready === found.ready) return;
    found = next;
    onChange(found);
  };
  // Its own log goes to the console, which an installed app has nowhere; what matters comes through `error`.
  autoUpdater.logger = null;
  autoUpdater.autoDownload = replaces;
  autoUpdater.autoInstallOnAppQuit = replaces;
  const listeners = {
    // A look after the download finds the same version again: it stays ready, rather than said ready once more.
    "update-available": (info) => tell({ version: info.version, ready: found.ready && found.version === info.version }),
    "update-downloaded": (info) => tell({ version: info.version, ready: true }),
    "update-not-available": () => tell({ version: null, ready: false }),
    error: (error) => onError("Could not update the Perry app", error),
  };
  for (const [event, listener] of Object.entries(listeners)) autoUpdater.on(event, listener);
  // A failed look (offline) is said by `error` too, and the next one tries again.
  const look = () => { autoUpdater.checkForUpdates().catch(() => { /* said by the error event */ }); };
  const first = setTimeout(look, FIRST_LOOK_MS);
  const every = setInterval(look, LOOK_EVERY_MS);

  return {
    state: () => found,
    /** The menu's item for what was found, or null. */
    menuItem() {
      if (found.ready) return { label: `Restart to update to Perry ${found.version}`, click: () => autoUpdater.quitAndInstall(true, true) };
      if (found.version && !replaces) {
        const page = channelOf(app.getVersion()) === "stable" ? `${RELEASES}/latest` : `${RELEASES}/tag/nightly`;
        return { label: `Download Perry ${found.version}…`, click: () => void shell.openExternal(page) };
      }
      return null;
    },
    dispose() {
      clearTimeout(first);
      clearInterval(every);
      for (const [event, listener] of Object.entries(listeners)) autoUpdater.off(event, listener);
    },
  };
}
