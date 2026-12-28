/**
 * The main window: the dashboard (or the screen that stands in for it,
 * screen.html), where it was left last time. Closing it destroys it, so a
 * dashboard nobody can see is not left re-rendering; it is made again when
 * asked for. Window state as T3 Code's desktop app keeps it (apps/desktop,
 * DesktopWindow): normal bounds even while maximized, saved a moment after
 * the last move, nothing read from a minimized window.
 */

import { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen, session, shell, systemPreferences } from "electron";
import { chooseBrowserPages } from "./browser-pages.js";
import { contextMenu } from "./context-menu.js";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const SCREEN_FILE = join(HERE, "screen.html");
const PRELOAD = join(HERE, "preload.cjs");
const SCREEN_URL = pathToFileURL(SCREEN_FILE).href;
/** The dashboard's cookies and storage, apart from the pet page's. */
const PARTITION = "persist:perry-desktop";
const DEFAULT_SIZE = { width: 1280, height: 840 };
const MIN_SIZE = { width: 480, height: 400 };
const SAVE_AFTER_MS = 500;
/** What the dashboard may use: the microphone, camera and clipboard. */
const PERMISSIONS = new Set(["media", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "notifications"]);

/**
 * The window's own title bar, as T3 Code's desktop app has it (apps/desktop, DesktopWindow): none on top of the
 * page, which draws its own top bars and is dragged by them. macOS keeps its traffic lights, inside the
 * sidebar's top row; Windows and Linux draw their caption buttons over the page's top right. Only for a
 * dashboard that makes room for them (`desktopFrame` in /api/version), which the app's preload marks for it.
 * Whether a window has one is fixed when it is made.
 */
/** The height of the dashboard's top bars (TopBar in components/dashboard/common.tsx), which the buttons sit in. */
const BAR_HEIGHT = 48;
/** macOS's buttons are 14 points across at any zoom: their top, to centre them in the bar. */
const MAC_BUTTON = { x: 16, radius: 7 };
/** Perry's colours (app/globals.css): the window's own until the page paints, and the caption buttons' on it. */
const LOOK = { light: { background: "#ffffff", symbols: "#1d1d1f" }, dark: { background: "#0c0c0e", symbols: "#f2f2f4" } };
/** The window's background in the theme now: what shows before a page draws. */
export const windowBackground = () => LOOK[nativeTheme.shouldUseDarkColors ? "dark" : "light"].background;
/** How the preload names the platform to the page, as `<html data-desktop>`. */
export const FRAME_NAMES = { darwin: "mac", win32: "windows", linux: "linux" };

const overlay = (dark) => ({
  // Transparent, so the page shows behind the buttons; #00000000 is drawn wrongly on Linux (T3 Code).
  color: "#01000000",
  symbolColor: LOOK[dark ? "dark" : "light"].symbols,
  height: BAR_HEIGHT,
});
const macButtons = (zoom) => ({ x: MAC_BUTTON.x, y: Math.round((BAR_HEIGHT * zoom) / 2 - MAC_BUTTON.radius) });

/** The BrowserWindow options for a window with no title bar of its own, on `platform`. */
export function frameOptions(platform, dark) {
  if (platform === "darwin") return { titleBarStyle: "hiddenInset", trafficLightPosition: macButtons(1) };
  return { titleBarStyle: "hidden", titleBarOverlay: overlay(dark) };
}

/**
 * Back and forward from the mouse, in a window showing Perry's pages: its side buttons on Windows and Linux, which
 * come as `app-command`, and on a Mac the swipe a trackpad (set to swipe between pages with three fingers) or some
 * mice send, as T3 Code's app hears it (the two-finger swipe has no event: preload.cjs reads it from the page's wheel). The
 * page goes as far as its own history lets it (preload.cjs). The
 * listeners are the window's, and go with it.
 */
export function historyGestures(window) {
  const go = (direction) => { if (!window.isDestroyed()) window.webContents.send("desktop:history", direction); };
  if (process.platform === "darwin") {
    window.on("swipe", (_event, direction) => {
      if (direction === "left") go("back");
      else if (direction === "right") go("forward");
    });
  } else {
    window.on("app-command", (_event, command) => {
      if (command === "browser-backward") go("back");
      else if (command === "browser-forward") go("forward");
    });
  }
}

/**
 * A window the dashboard opens of Perry's own (a file, a preview): the app's preload too, which Electron does not
 * pass on to a window a page opens, so it has back and forward as the main one does. Its session is the opener's.
 */
export const openedWindowOptions = (icon) => ({ autoHideMenuBar: true, icon, webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true } });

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
export function mainWindow({ state, base, local = () => false, icon, onError, onClosed, onLoadFailed, onCrashed, mayDrop = () => true }) {
  let win = null;
  /** The window hidden or minimised for this long is let go (a renderer and its page's memory); the next Open Perry makes it again, where it was. */
  let dropTimer = null;
  const DROP_AFTER_MS = 5 * 60_000;
  /** Whether `win` was made without a title bar of its own. */
  let framed = false;
  let saveTimer = null;

  const partition = session.fromPartition(PARTITION);
  const allowed = (permission, url) => PERMISSIONS.has(permission) && origin(url) === origin(base());
  partition.setPermissionRequestHandler((_contents, permission, callback, details) => {
    if (!allowed(permission, details.requestingUrl)) { callback(false); return; }
    // Ask macOS only for the devices requested by this page. Perry Live opens the camera separately.
    if (permission === "media" && process.platform === "darwin") {
      const devices = (details.mediaTypes ?? []).flatMap(type => type === "audio" ? ["microphone"] : type === "video" ? ["camera"] : []);
      Promise.all(devices.map(device => systemPreferences.getMediaAccessStatus(device) === "not-determined"
        ? systemPreferences.askForMediaAccess(device) : systemPreferences.getMediaAccessStatus(device) === "granted"))
        .then(results => callback(results.every(Boolean)), () => callback(false));
      return;
    }
    callback(true);
  });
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

  /** The page of the main window itself (not a window it opened, nor a frame in it), asking the preload's questions. */
  const fromPage = (event) => {
    const window = live();
    return window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame ? window : null;
  };
  const placeButtons = (window) => {
    if (framed && process.platform === "darwin" && !window.isFullScreen()) window.setWindowButtonPosition(macButtons(window.webContents.getZoomFactor()));
  };
  /** Asked as each page starts: what to mark on it. Nothing for a window with its own title bar. */
  const onFrame = (event) => {
    const window = fromPage(event);
    event.returnValue = window && framed ? { name: FRAME_NAMES[process.platform] ?? "linux", fullscreen: window.isFullScreen() } : null;
  };
  /** Asked as each page starts: this app's version for Settings, or "development" when run from a checkout. */
  const onVersion = (event) => {
    event.returnValue = fromPage(event) ? (app.isPackaged ? app.getVersion() : "development") : null;
  };
  /** Told by the page whether it is dark, and when its zoom changes: the buttons follow it. */
  const onLook = (event, dark) => {
    const window = fromPage(event);
    if (!window) return;
    window.setBackgroundColor(LOOK[dark === true ? "dark" : "light"].background);
    if (framed && process.platform !== "darwin") window.setTitleBarOverlay(overlay(dark === true));
    placeButtons(window);
  };
  // A visible file chooser in the local main dashboard. Paired desktops, embedded
  // frames, popup windows and pages that navigate away cannot receive a selection.
  let choosing = false;
  if (process.platform === "darwin") ipcMain.handle("desktop:choose-browser-pages", async (event, browser) => {
    const window = fromPage(event);
    const frame = event.senderFrame;
    const page = frame?.url;
    const allowed = () => {
      if (!window || !frame || fromPage(event) !== window || window.webContents.mainFrame !== frame || !local()) return false;
      if (frame.url !== page) return false;
      const url = new URL(page);
      return /^\/chat(?:\/[^/]+)?\/?$/.test(url.pathname) && ["http:", "https:"].includes(url.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.origin === origin(base());
    };
    if (choosing || !allowed() || !window.isFocused()) return null;
    choosing = true;
    try {
      const result = await chooseBrowserPages(browser, async options => {
        if (!allowed() || !window.isFocused()) return { canceled: true };
        const selection = await dialog.showOpenDialog(window, options);
        return allowed() ? selection : { canceled: true };
      });
      return allowed() ? result : null;
    } finally { choosing = false; }
  });
  ipcMain.on("desktop:frame", onFrame);
  ipcMain.on("desktop:version", onVersion);
  ipcMain.on("desktop:look", onLook);

  function make() {
    const saved = state.read();
    const bounds = fitBounds(saved.bounds, areas(), screen.getPrimaryDisplay().workArea);
    const own = saved.ownFrame === true;
    const window = new BrowserWindow({
      ...bounds,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      title: "Perry",
      icon,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: LOOK[nativeTheme.shouldUseDarkColors ? "dark" : "light"].background,
      ...(own ? frameOptions(process.platform, nativeTheme.shouldUseDarkColors) : {}),
      webPreferences: { preload: PRELOAD, partition: PARTITION, contextIsolation: true, sandbox: true },
    });
    win = window;
    framed = own;
    if (saved.maximized) window.maximize();
    window.once("ready-to-show", () => { if (!window.isDestroyed()) window.show(); });
    for (const event of ["resize", "move", "maximize", "unmaximize"]) window.on(event, saveLater);
    window.on("close", save);
    // Hidden or minimised for good (not just behind another window): let go after a while, never while something is going on in it.
    const watchHidden = () => {
      clearTimeout(dropTimer);
      dropTimer = null;
      if (window.isDestroyed() || (window.isVisible() && !window.isMinimized())) return;
      dropTimer = setTimeout(() => {
        dropTimer = null;
        if (window.isDestroyed() || win !== window || (window.isVisible() && !window.isMinimized()) || !mayDrop()) return;
        save();
        window.destroy();
      }, DROP_AFTER_MS);
    };
    for (const event of ["hide", "minimize", "show", "restore", "focus"]) window.on(event, watchHidden);
    // A display can disappear while the window is minimized. restore() may only start the animation.
    window.on("restore", refit);
    historyGestures(window);
    contextMenu(window.webContents);
    // macOS hides the traffic lights in full screen, so the page stops making room for them.
    window.on("enter-full-screen", () => window.webContents.send("desktop:fullscreen", true));
    window.on("leave-full-screen", () => {
      placeButtons(window);
      window.webContents.send("desktop:fullscreen", false);
    });
    window.on("closed", () => {
      window.off("restore", refit);
      clearTimeout(saveTimer);
      saveTimer = null;
      if (win === window) { clearTimeout(dropTimer); dropTimer = null; }
      if (win !== window) return;
      win = null;
      onClosed();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      // Perry's own files and previews open in a window of the app's, signed in like this one.
      if (origin(url) === origin(base())) return { action: "allow", overrideBrowserWindowOptions: openedWindowOptions(icon) };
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
    /**
     * The window, with no title bar of its own or with one, as the dashboard about to be loaded can take; made
     * again in its place when it has the other (a title bar can't be added or taken away). Remembered for the
     * next window, so a dashboard that has not changed opens in the right one straight away.
     */
    frame(own) {
      if (state.read().ownFrame !== own) {
        try {
          state.save({ ownFrame: own });
        } catch (error) {
          onError("Could not save the window's title bar", error);
        }
      }
      const window = live();
      if (!window || framed === own) return window;
      save();
      const shown = window.isVisible();
      const next = make();
      // Its "closed" sees another window in `win`: not the window closing, as far as the app is concerned.
      window.destroy();
      if (!shown) return next;
      next.once("ready-to-show", () => { if (!next.isDestroyed()) next.focus(); });
      return next;
    },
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
      if (process.platform === "darwin") ipcMain.removeHandler("desktop:choose-browser-pages");
      ipcMain.off("desktop:frame", onFrame);
      ipcMain.off("desktop:version", onVersion);
      ipcMain.off("desktop:look", onLook);
      partition.setPermissionRequestHandler(null);
      partition.setPermissionCheckHandler(null);
      clearTimeout(dropTimer);
      dropTimer = null;
      const window = live();
      win = null;
      window?.destroy();
    },
  };
}
