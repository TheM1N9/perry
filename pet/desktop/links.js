/**
 * The perry:// links the system hands to the desktop app: how a sign-in finished in the browser (Composio's
 * connectors, from the page /connected) brings the owner back to the app, on the Connectors screen.
 *
 * Only what is known is accepted: the host must be one of KNOWN, and what a link carries is checked to the shape
 * it has. The route the window goes to is built here, never taken from the link, so no link can send the window
 * anywhere but a page of Perry's dashboard. (perry://pair stays for pasting into the app's own screen, server.js.)
 */

import { app } from "electron";
import { resolve } from "node:path";

export const PROTOCOL = "perry";

/** Composio's toolkit slugs and account ids, as app/connected/page.tsx checks them. */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The dashboard route a perry:// link means, or null for anything the app doesn't act on. perry://connected?slug=&status=&account=:
 * the Connectors screen, which shows what the sign-in came to (components/dashboard/screens/connectors.tsx).
 * A status that is not "success" is a failed sign-in, whatever it says.
 */
export function routeOfLink(text) {
  let url;
  try { url = new URL(String(text ?? "").trim()); } catch { return null; }
  if (url.protocol !== `${PROTOCOL}:` || url.username || url.password || url.hostname.toLowerCase() !== "connected") return null;
  const slug = (url.searchParams.get("slug") ?? "").toLowerCase();
  if (!SLUG.test(slug)) return null;
  const account = url.searchParams.get("account");
  if (account !== null && !ACCOUNT.test(account)) return null;
  const status = url.searchParams.get("status");
  const query = new URLSearchParams({ connected: slug });
  if (status !== null) query.set("status", status.toLowerCase() === "success" ? "success" : "failed");
  if (account) query.set("account", account);
  return `/apps/connectors?${query}`;
}

/** The perry:// link among a command line's arguments (Windows and Linux hand it over that way), or null. */
export const linkIn = (argv) => (argv ?? []).find((arg) => typeof arg === "string" && /^perry:\/\//i.test(arg)) ?? null;

/**
 * Makes this app the one the system opens perry:// links with. A packaged app is registered as it is (and by the
 * installer: protocols in installer/build.mjs). Run from a checkout, Windows and Linux register Electron with the
 * app's folder as its argument; a Mac can only register what Info.plist says, which an unpackaged Electron has not.
 * Best effort: false when the system would not.
 */
export function registerLinks() {
  try {
    if (app.isPackaged) return app.setAsDefaultProtocolClient(PROTOCOL);
    if (process.defaultApp && process.platform !== "darwin" && process.argv[1]) {
      return app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [resolve(process.argv[1]), "--desktop"]);
    }
  } catch { /* an app that can't be a protocol client still runs */ }
  return false;
}
