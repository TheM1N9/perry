/**
 * The main window: the dashboard (or the screen that stands in for it,
 * screen.html), where it was left last time. Closing it destroys it, so a
 * dashboard nobody can see is not left re-rendering; it is made again when
 * asked for. Window state as T3 Code's desktop app keeps it (apps/desktop,
 * DesktopWindow): normal bounds even while maximized, saved a moment after
 * the last move, nothing read from a minimized window.
 */

import { BrowserWindow, screen, session, shell } from "electron";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const SCREEN_FILE = join(HERE, "screen.html");
const SCREEN_URL = pathToFileURL(SCREEN_FILE).href;
/** The dashboard's cookies and storage, apart from the pet page's. */
const PARTITION = "persist:perry-desktop";
const DEFAULT_SIZE = { width: 1280, height: 840 };
const MIN_SIZE = { width: 480, height: 400 };
const SAVE_AFTER_MS = 500;
/** What the dashboard may use: the microphone for voice, and the clipboard. */
const PERMISSIONS = new Set(["media", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "notifications"]);

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/**
 * Saved bounds, kept when enough of the title bar is on a screen to grab;
 * otherwise (that screen was unplugged) centred on the primary one.
 */
export function fitBounds(saved, areas, primary) {
  const valid = saved && ["x", "y", "width", "height"].every((side) => Number.isFinite(saved[side]));
  const home = valid ? areas.find((area) => {
    // The width it will have there: a wider one is shrunk to the screen, keeping its left edge.
    const across = Math.min(saved.x + Math.min(saved.width, area.width), area.x + area.width) - Math.max(saved.x, area.x);
    return across >= 100 && saved.y >= area.y - 8 && saved.y <= area.y + area.height - 40;
  }) : null;
  const area = home ?? primary;
  const width = Math.round(clamp((valid ? saved.width : DEFAULT_SIZE.width), Math.min(MIN_SIZE.width, area.width), area.width));
  const height = Math.round(clamp((valid ? saved.height : DEFAULT_SIZE.height), Math.min(MIN_SIZE.height, area.height), area.height));
  if (home) return { x: Math.round(saved.x), y: Math.round(saved.y), width, height };
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
}

const areas = () => screen.getAllDisplays().map((display) => display.workArea);
const origin = (url) => { try { return new URL(url).origin; } catch { return null; } };
const isScreen = (url) => String(url).split(/[?#]/)[0] === SCREEN_URL;

/**
 * `base()` is the Perry whose pages the window may show and use permissions
 * for. `onClosed` runs once it is gone. `dispose()` takes it all down.
 */
export function mainWindow({ state, base, icon, onError, onClosed, onLoadFailed, onCrashed }) {
  let win = null;
  let saveTimer = null;

  const partition = session.fromPartition(PARTITION);
  const allowed = (permission, url) => PERMISSIONS.has(permission) && origin(url) === origin(base());
  partition.setPermissionRequestHandler((_contents, permission, callback, details) => callback(allowed(permission, details.requestingUrl)));
  partition.setPermissionCheckHandler((_contents, permission, requestingOrigin) => allowed(permission, requestingOrigin));

  const external = (url) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url).catch((error) => onError("Could not open link", error));
  };

  const live = () => win && !win.isDestroyed() ? win : null;

  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    const window = live();
    if (!window || window.isMinimized()) return;
    const maximized = window.isMaximized();
    try {
      state.save({ bounds: maximized || window.isFullScreen() ? window.getNormalBounds() : window.getBounds(), maximized });
    } catch (error) {
      // A full or read-only disk must not stop the app, or the rest of dispose().
      onError("Could not save where the window was", error);
    }
  };
  const saveLater = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_AFTER_MS);
  };

  /** A screen unplugged or resized may leave the window out of reach. */
  const refit = () => {
    const window = live();
    if (!window || window.isMaximized() || window.isFullScreen() || window.isMinimized()) return;
    const now = window.getBounds();
    const fitted = fitBounds(now, areas(), screen.getPrimaryDisplay().workArea);
    if (fitted.x !== now.x || fitted.y !== now.y || fitted.width !== now.width || fitted.height !== now.height) window.setBounds(fitted);
  };
  screen.on("display-removed", refit);
  screen.on("display-metrics-changed", refit);

  function make() {
    const saved = state.read();
    const bounds = fitBounds(saved.bounds, areas(), screen.getPrimaryDisplay().workArea);
    const window = new BrowserWindow({
      ...bounds,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      title: "Perry",
      icon,
      show: false,
      autoHideMenuBar: true,
      webPreferences: { preload: join(HERE, "preload.cjs"), partition: PARTITION, contextIsolation: true, sandbox: true },
    });
    win = window;
    if (saved.maximized) window.maximize();
    window.once("ready-to-show", () => { if (!window.isDestroyed()) window.show(); });
    for (const event of ["resize", "move", "maximize", "unmaximize"]) window.on(event, saveLater);
    window.on("close", save);
    window.on("closed", () => {
      clearTimeout(saveTimer);
      saveTimer = null;
      if (win !== window) return;
      win = null;
      onClosed();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      // Perry's own files and previews open in a window of the app's, signed in like this one.
      if (origin(url) === origin(base())) return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, icon } };
      external(url);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
      if (origin(url) === origin(base()) || isScreen(url)) return;
      event.preventDefault();
      external(url);
    });
    window.webContents.on("did-fail-load", (_event, code, _description, url, mainFrame) => {
      // -3: given up for a newer navigation.
      if (code !== -3 && mainFrame && !isScreen(url) && live() === window) onLoadFailed();
    });
    window.webContents.on("render-process-gone", (_event, { reason }) => {
      if (live() === window && reason !== "clean-exit") onCrashed(reason);
    });
    return window;
  }

  return {
    window: live,
    ensure: () => live() ?? make(),
    reveal() {
      const window = live();
      if (!window) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.moveTop();
      window.focus();
    },
    dispose() {
      save();
      screen.off("display-removed", refit);
      screen.off("display-metrics-changed", refit);
      partition.setPermissionRequestHandler(null);
      partition.setPermissionCheckHandler(null);
      const window = live();
      win = null;
      window?.destroy();
    },
  };
}
