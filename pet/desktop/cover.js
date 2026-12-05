/**
 * The skeleton over the window while the dashboard loads. The window shows on
 * the dashboard's first paint, and that page is empty until it has traded the
 * key for a session and read its first data (a second, on a fresh Perry): a
 * white window, then the dashboard. Laid over it, the dashboard's shape stays
 * until the page has drawn something of its own, then goes.
 *
 * A view of its own (screen.html with no bridge shows only the skeleton), not
 * the window's page, so the dashboard loads underneath as it would.
 */

import { WebContentsView } from "electron";

/** Looked at this often while the dashboard loads, and never longer than this. */
const LOOK_MS = 100;
const LONGEST_MS = 10_000;
/** Something of the dashboard's own on screen: its sidebar, a page, the welcome page, the lock screen. */
const PAINTED = `Boolean(document.querySelector('[data-sidebar="sidebar"], main, h1, h2, form'))`;

/** Covers `window` with the skeleton of `file` until its page has drawn. Returns the way to take it off now. */
export function coverWhileLoading(window, file, background) {
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
  view.setBackgroundColor(background);
  const fit = () => {
    const [width, height] = window.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  fit();
  window.contentView.addChildView(view);
  void view.webContents.loadFile(file).catch(() => {});

  let timer = null;
  let off = false;
  const page = window.webContents;
  const look = () => {
    timer = null;
    if (off) return;
    void page.executeJavaScript(PAINTED, true).then((drawn) => {
      if (off) return;
      if (drawn) remove();
      else timer = setTimeout(look, LOOK_MS);
    }, () => { if (!off) timer = setTimeout(look, LOOK_MS); });
  };
  const onLoad = () => { clearTimeout(timer); look(); };
  // A page that did not load shows the app's own screen (window.js): nothing to wait for. Not a navigation given
  // up for a newer one (-3, as a second load does), nor a frame inside the page.
  const onFail = (_event, code, _description, _url, mainFrame) => { if (code !== -3 && mainFrame) remove(); };
  const longest = setTimeout(() => remove(), LONGEST_MS);

  function remove() {
    if (off) return;
    off = true;
    clearTimeout(timer);
    clearTimeout(longest);
    if (!window.isDestroyed()) {
      window.off("resize", fit);
      window.off("closed", remove);
      page.off("dom-ready", onLoad);
      page.off("did-fail-load", onFail);
      window.contentView.removeChildView(view);
    }
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  window.on("resize", fit);
  window.once("closed", remove);
  page.on("dom-ready", onLoad);
  page.on("did-fail-load", onFail);
  return remove;
}
