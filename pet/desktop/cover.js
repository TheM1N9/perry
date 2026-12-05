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

/**
 * Run in the page, constant text: settles once it has drawn something of the dashboard's own (its sidebar, a page,
 * the welcome page, the lock screen), or, 10 s after its navigation began (performance.timeOrigin, the load the
 * skeleton went up for), anything at all (an error's text, say): only an empty page stays covered. A MutationObserver, no polling, and one timer for the
 * patient check; one watch per document (a second ask gets the same promise). It only ever settles true, and ends
 * with it or with its document: every other way the skeleton comes off replaces the document (a new load, the
 * app's own screen after a failed load, a crash, the window closing), so nothing in the page needs stopping.
 */
const WAIT_FOR_DRAWN = `(() => {
  const own = () => Boolean(document.querySelector('[data-sidebar="sidebar"], main, h1, h2, form'));
  // Drawn already: settled now, and nothing kept, so a later skeleton over this document looks afresh.
  if (own()) return true;
  return window.__perryCoverWait ??= new Promise((resolve) => {
    const patientAt = performance.timeOrigin + 10000;
    const any = () => Boolean(document.querySelector('img, svg, video, canvas') || document.body?.innerText.trim());
    const drawn = () => own() || (Date.now() >= patientAt && any());
    let patient = null;
    const watch = new MutationObserver(() => { if (drawn()) done(); });
    const done = () => { watch.disconnect(); clearTimeout(patient); window.__perryCoverWait = undefined; resolve(true); };
    watch.observe(document, { childList: true, subtree: true, characterData: true });
    // Past it, text a class or style shows counts too, so attribute changes are watched from then on.
    patient = setTimeout(() => {
      if (drawn()) return done();
      watch.observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
    }, Math.max(0, patientAt - Date.now()));
  });
})()`;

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

  let off = false;
  const page = window.webContents;
  // Each new document (dom-ready), or the same one moved to an anchor (no dom-ready follows), is asked once; a
  // document that goes away mid-watch rejects, and the next one's dom-ready asks again. (Electron runs it once the
  // page stops loading, so there is no asking a page that is still loading any sooner.)
  const watch = () => {
    if (off) return;
    void page.executeJavaScript(WAIT_FOR_DRAWN, true).then((drawn) => { if (drawn) remove(); }, () => {});
  };
  const onInPage = (_event, _url, mainFrame) => { if (mainFrame) watch(); };
  // A page that did not load shows the app's own screen (window.js): nothing to wait for. Not a navigation given
  // up for a newer one (-3, as a second load does), nor a frame inside the page.
  const onFail = (_event, code, _description, _url, mainFrame) => { if (code !== -3 && mainFrame) remove(); };

  function remove() {
    if (off) return;
    off = true;
    if (!window.isDestroyed()) {
      window.off("resize", fit);
      window.off("closed", remove);
      page.off("dom-ready", watch);
      page.off("did-navigate-in-page", onInPage);
      page.off("did-fail-load", onFail);
      page.off("render-process-gone", remove);
      window.contentView.removeChildView(view);
    }
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  window.on("resize", fit);
  window.once("closed", remove);
  page.on("dom-ready", watch);
  page.on("did-navigate-in-page", onInPage);
  page.on("did-fail-load", onFail);
  // A page that crashed shows the app's own screen too (window.js).
  page.on("render-process-gone", remove);
  return remove;
}
