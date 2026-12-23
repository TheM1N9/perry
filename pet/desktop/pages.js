/**
 * What the dashboard in the main window opens of its own: windows for Perry's
 * files and previews (a link with a target, `window.open`), and downloads.
 *
 * A window it opens is held to the same rules as the main one (window.js):
 * Perry's own pages stay in the app, anything else opens in the browser, so a
 * link inside a preview never loads another site with the dashboard's cookies
 * (E56). Those windows close with the main window, and with the app.
 *
 * A download goes to the Downloads folder, as a browser's does, and says so
 * with a notification that opens the file (E57). A window opened only to
 * fetch it closes once it has.
 */

import { app, BrowserWindow, Notification, shell } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { extname, join } from "node:path";
import { contextMenu } from "./context-menu.js";
import { historyGestures, openedWindowOptions } from "./window.js";

/** Download notifications kept clickable; the oldest is taken down for a newer one. */
const NOTES_KEPT = 5;

const origin = (url) => { try { return new URL(url).origin; } catch { return null; } };
const blank = (url) => !url || url === "about:blank";

/** `name` in `folder`, numbered as browsers do when one of that name is already there. */
export function freePath(folder, name, taken = new Set()) {
  const safe = name.replace(/[/\\]/g, "_").replace(/^\.+/, "") || "download";
  const ext = extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let path = join(folder, safe);
  for (let n = 1; existsSync(path) || taken.has(path); n++) path = join(folder, `${stem} (${n})${ext}`);
  return path;
}

/** `base()` is the Perry whose pages may stay in the app. `dispose()` takes everything down. */
export function dashboardPages({ base, icon, onError }) {
  /** The windows the dashboard opened, still open. */
  const children = new Set();
  /** Where downloads still in progress are being saved, so two of the same name never share one. */
  const saving = new Set();
  const notes = new Set();
  let watched = null;
  let disposed = false;

  const external = (url) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url).catch((error) => onError("Could not open link", error));
  };

  function adopt(child) {
    if (disposed) return void child.destroy();
    children.add(child);
    child.once("closed", () => children.delete(child));
    historyGestures(child);
    const contents = child.webContents;
    contextMenu(contents);
    contents.setWindowOpenHandler(({ url }) => {
      if (origin(url) === origin(base())) return { action: "allow", overrideBrowserWindowOptions: openedWindowOptions(icon) };
      external(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      if (origin(url) === origin(base())) return;
      event.preventDefault();
      external(url);
    });
    contents.on("did-create-window", adopt);
  }

  const note = (title, body, click) => {
    if (disposed || !Notification.isSupported()) return;
    const notification = new Notification({ title, body, icon: process.platform === "darwin" ? undefined : icon });
    if (click) notification.on("click", click);
    notification.on("close", () => notes.delete(notification));
    notes.add(notification);
    while (notes.size > NOTES_KEPT) {
      const oldest = notes.values().next().value;
      notes.delete(oldest);
      oldest.close();
    }
    notification.show();
  };

  function onDownload(_event, item, contents) {
    const folder = app.getPath("downloads");
    try {
      mkdirSync(folder, { recursive: true });
    } catch (error) {
      // Left to the save dialog Electron shows when no path is set.
      return onError("Could not make the Downloads folder", error);
    }
    const path = freePath(folder, item.getFilename(), saving);
    saving.add(path);
    item.setSavePath(path);
    const owner = BrowserWindow.fromWebContents(contents);
    item.once("done", (_done, state) => {
      saving.delete(path);
      // A window of its own that only fetched the file has nothing left to show.
      if (owner && !owner.isDestroyed() && children.has(owner) && blank(owner.webContents.getURL())) owner.close();
      const name = item.getFilename();
      if (state === "completed") {
        note("Downloaded", name, () => void shell.openPath(path).then((failed) => { if (failed) onError("Could not open the download", new Error(failed)); }));
      } else if (state === "interrupted") note("Download failed", `${name} didn't finish downloading.`);
    });
  }

  return {
    /** The main window, as it is made: what it opens, and the downloads of its pages. */
    watch(window) {
      window.webContents.on("did-create-window", adopt);
      if (!watched) {
        watched = window.webContents.session;
        watched.on("will-download", onDownload);
      }
    },
    /** The main window closed: the windows it opened go with it. */
    closeAll() {
      for (const child of [...children]) if (!child.isDestroyed()) child.close();
    },
    /** For the end-to-end check (artifacts/apps-integration/desktop-gaps.ts). */
    children: () => [...children].filter((child) => !child.isDestroyed()),
    dispose() {
      disposed = true;
      watched?.off("will-download", onDownload);
      watched = null;
      for (const child of [...children]) if (!child.isDestroyed()) child.destroy();
      children.clear();
      saving.clear();
      for (const notification of notes) notification.close();
      notes.clear();
    },
  };
}
