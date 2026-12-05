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

import { randomUUID } from "node:crypto";
import { WebContentsView } from "electron";

/** Past this, anything at all the page shows (an error's text, say) takes the skeleton off; only an empty page stays covered. */
const PATIENT_MS = 10_000;

/**
 * Run in the page: settles once it has drawn something of the dashboard's own (its sidebar, a page, the welcome
 * page, the lock screen), or anything at all PATIENT_MS after the skeleton went up (`since`). A MutationObserver,
 * no polling, and one timer for the patient check. One watch per document, held under its skeleton's `token`
 * (window.__perryCover): asked again by the same skeleton, the same promise; by another, the old watch ends first.
 */
const waitForDrawn = (since, token) => `(() => {
  const own = () => Boolean(document.querySelector('[data-sidebar="sidebar"], main, h1, h2, form'));
  // Drawn already: settled now, and nothing kept, so a later skeleton over this document looks afresh.
  if (own()) return true;
  const held = window.__perryCover;
  if (held?.token === ${JSON.stringify(token)}) return held.promise;
  held?.stop(false);
  const mine = { token: ${JSON.stringify(token)} };
  mine.promise = new Promise((resolve) => {
    const any = () => Boolean(document.querySelector('img, svg, video, canvas') || document.body?.innerText.trim());
    const drawn = () => own() || (Date.now() - ${since} >= ${PATIENT_MS} && any());
    const watch = new MutationObserver(() => { if (drawn()) mine.stop(true); });
    let patient = null;
    mine.stop = (value) => {
      watch.disconnect();
      clearTimeout(patient);
      if (window.__perryCover === mine) window.__perryCover = undefined;
      resolve(value);
    };
    watch.observe(document, { childList: true, subtree: true, characterData: true });
    // Past it, text a class or style shows counts too, so attribute changes are watched from then on.
    patient = setTimeout(() => {
      if (drawn()) return mine.stop(true);
      watch.observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
    }, Math.max(0, ${since + PATIENT_MS} - Date.now()));
  });
  window.__perryCover = mine;
  return mine.promise;
})()`;
/**
 * Run in the page: ends the watch of the skeleton `token` only. Electron runs it once the page stops loading, so it
 * can land in the next document, under a newer skeleton's watch, which it leaves alone.
 */
const stopWatch = (token) => `(() => { const held = window.__perryCover; if (held?.token === ${JSON.stringify(token)}) held.stop(false); })()`;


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
  const since = Date.now();
  /** This skeleton's, so its watch and its stop are told apart from another skeleton's over the same page. */
  const token = randomUUID();
  const page = window.webContents;
  // Each new document (dom-ready), or the same one moved to an anchor (no dom-ready follows), is asked once; a
  // document that goes away mid-watch rejects, and the next one's dom-ready asks again.
  const watch = () => {
    if (off) return;
    void page.executeJavaScript(waitForDrawn(since, token), true).then((drawn) => { if (drawn) remove(); }, () => {});
  };
  const onInPage = (_event, _url, mainFrame) => { if (mainFrame) watch(); };
  // A page that did not load shows the app's own screen (window.js): nothing to wait for. Not a navigation given
  // up for a newer one (-3, as a second load does), nor a frame inside the page.
  const onFail = (_event, code, _description, _url, mainFrame) => { if (code !== -3 && mainFrame) remove(); };
  // A page whose HTML stalls before dom-ready is asked anyway, once, when patience runs out.
  const patient = setTimeout(watch, PATIENT_MS);

  function remove() {
    if (off) return;
    off = true;
    clearTimeout(patient);
    if (!window.isDestroyed()) {
      window.off("resize", fit);
      window.off("closed", remove);
      page.off("dom-ready", watch);
      page.off("did-navigate-in-page", onInPage);
      page.off("did-fail-load", onFail);
      page.off("render-process-gone", remove);
      window.contentView.removeChildView(view);
      // Off for another reason (a failed load, the caller): its own watch in the page ends too, no other's.
      if (!page.isDestroyed()) void page.executeJavaScript(stopWatch(token), true).catch(() => {});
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
