/**
 * A small read-only window of text: what Perry's logs say, or what checking
 * Perry found (the tray's Show logs and Check Perry for problems), in place of
 * a terminal. One window per kind, shown again with the newer text. The text
 * is put in as text, never as markup, and the page runs no script.
 */

import { BrowserWindow } from "electron";

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const page = (title, text) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(title)}</title>
<style>
  :root { color-scheme: light dark; font: 13px system-ui, sans-serif; }
  body { margin: 0; padding: 16px 20px; }
  h1 { font-size: 15px; margin: 0 0 12px; }
  pre { margin: 0; white-space: pre-wrap; word-break: break-word; font: 12px ui-monospace, Menlo, Consolas, monospace; }
</style></head><body><h1>${escape(title)}</h1><pre id="text">${escape(text || "Nothing to show.")}</pre></body></html>`;

export function reports({ icon }) {
  const windows = new Map();

  function show(kind, title, text) {
    let win = windows.get(kind);
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({
        width: 760, height: 560, title, icon, show: false, autoHideMenuBar: true,
        webPreferences: { sandbox: true, contextIsolation: true, javascript: false, nodeIntegration: false },
      });
      win.setMenu(null);
      // Nothing in it is a link to follow, or a page to open.
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (event) => event.preventDefault());
      win.once("ready-to-show", () => win.show());
      win.once("closed", () => { if (windows.get(kind) === win) windows.delete(kind); });
      windows.set(kind, win);
    } else win.show();
    win.setTitle(title);
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(title, text))}`).catch(() => {
      // A newer text was put in meanwhile: that one shows.
    });
    return win;
  }

  function dispose() {
    for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
    windows.clear();
  }

  return { show, dispose, windows: () => windows };
}
