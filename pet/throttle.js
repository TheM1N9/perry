/**
 * A window's page is throttled while the window is hidden (its timers and animation frames slow to one a second, then
 * one a minute), which is right for a page nobody is watching and wrong for one that is working, such as the one that
 * listens to a call. Each window turns throttling off for a named reason and back on when the last reason is let go,
 * so nothing keeps a page at full speed for good. Reasons are kept by window, and go with it when it closes.
 */
const holds = new WeakMap();

export function throttle(window) {
  let reasons = holds.get(window);
  if (!reasons) {
    reasons = new Set();
    holds.set(window, reasons);
    window.once("closed", () => reasons.clear());
  }
  const apply = () => {
    if (!window.isDestroyed()) window.webContents.setBackgroundThrottling(reasons.size === 0);
  };
  return {
    /** Keep the page at full speed until `release(reason)`. */
    hold(reason) {
      if (reasons.has(reason)) return;
      reasons.add(reason);
      apply();
    },
    release(reason) {
      if (reasons.delete(reason)) apply();
    },
    held: () => [...reasons],
  };
}
