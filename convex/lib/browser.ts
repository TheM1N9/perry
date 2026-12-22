/**
 * Perry's own browser (issue #105): a Chrome (or Edge, or Chromium) with a
 * profile of its own in Perry's home by default, driven over the
 * DevTools protocol the way OpenClaw drives one. It runs without a window and
 * the dashboard's browser panel shows it; a local owner can open a desktop
 * window instead. PERRY_BROWSER_HEADED=1 makes the window the default.
 * Cookies and sign-ins stay in that profile. A local owner can instead
 * explicitly connect running Chrome through its native debugging bridge.
 *
 * Chat-scoped tabs, kept between calls and turns so a task can go step by step. It
 * starts when first used; Perry-managed browsers close after IDLE_MS unused.
 * Explicit Chrome connections remain until disconnected. What a page shows
 * is described with numbered elements (links, buttons, boxes) to act on by
 * number.
 */


export { connectChrome } from "./browser-chrome";
export { type Element, type Snapshot } from "./browser-frames";
export { findBrowser, closeBrowser } from "./browser-launch";
export { verification, snapshot, open, describe, click, type, choose, back, signIn, screenshot, preview, onSite } from "./browser-page";
export { type Guard, type Rendered, render } from "./browser-reader";
export { retainBrowserView, browserProfileId, profileDirectory, browserProfiles, createBrowserProfile, saveBrowserProfile, useBrowserProfile, identity, checkIdentity, withAgentBrowser, withOwnerBrowser, withBrowserView, browserControl, saveBrowserControl, assertBrowserLease, importedSites, needsSessionApproval, approveSessionUse } from "./browser-state";
export { browserViewport, resizeBrowser, releaseOwnerInput, hostCommand, hostWatch, retainBrowserFocus, hostTargets, selectHostTab } from "./browser-tabs";
