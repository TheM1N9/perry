import { createHmac, timingSafeEqual } from "node:crypto";
import { AuthenticationError } from "../convex/lib/auth";
import { SESSION_KEY } from "../lib/session-key";
import { requestOriginAllowed } from "./request-limits";

/**
 * The dashboard's browser session (issue #404). The dashboard key is given to
 * the server once, by `perry open`'s link or the unlock form, and the server
 * answers with an HttpOnly, SameSite=Strict cookie, so no script on the
 * origin ever holds the key. Calls from the browser pass SESSION_KEY where a
 * function takes the key, and a valid session puts the real one in its place.
 *
 * The cookie is a signed issue time, `v1.<seconds>.<HMAC>`, under a key
 * derived from DASHBOARD_KEY: rotating the key ends every session, and a
 * sign-out clears this browser's cookie. Nothing is stored server-side.
 *
 * Non-browser clients (the runner, the pet, the CLI, scripts and evals) carry
 * their key in the call's arguments or headers as before.
 *
 * A paired phone or desktop app (convex/devices.ts) gives its own key instead,
 * for a device session (C4): `d1.<device>.<seconds>.<HMAC>`, naming the
 * device, so its dashboard view runs with that device's scope
 * (server/devices.ts). It is signed under a key derived from Perry's
 * credential key, which rotating the dashboard key leaves alone (E7), and is
 * good only while the device is paired: every call looks the device up, so
 * removing it ends its sessions at once. It is never the owner's session:
 * key rotation, /admin and the browser controls, which ask for that, refuse
 * it (E70).
 */
export const SESSION_COOKIE = "perry_session";
/** Chrome caps a cookie's life at 400 days; the dashboard stays unlocked about as long as it did with localStorage. */
const MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
/** Every authenticated route is under /api, so the cookie goes nowhere else. */
const COOKIE_PATH = "/api";
/** The cookie the dashboard used to set from script for /api/media, with the key itself in it. */
const LEGACY_MEDIA_COOKIE = "perry_media";

/**
 * On every request a phone makes from anywhere (server/anywhere-worker.mjs), which reaches Perry from this computer's
 * own address: the worker's mark and the phone's device id. With it, whatever its value, a request is never the
 * owner's nor a session's, so nothing that trusts the dashboard or this computer opens to it. Its key is held to that
 * phone's by server/devices.ts (keyIsTheirs).
 */
export const ANYWHERE_HEADER = "x-perry-anywhere";
export const cameFromAnywhere = (request: Request): boolean => request.headers.has(ANYWHERE_HEADER);

/** A key derived from `source` once, and again only when the source changes (a rotated key): not an HMAC per call. */
function derived(label: string) {
  let last: { source: string; secret: Buffer } | null = null;
  return (source: string | undefined): Buffer | null => {
    if (!source) return null;
    if (last?.source !== source) last = { source, secret: createHmac("sha256", source).update(label).digest() };
    return last.secret;
  };
}
const dashboardSecret = derived("perry dashboard session v1");
const deviceSessionSecret = derived("perry device session v1");

function sessionSecret(): Buffer | null {
  return dashboardSecret(process.env.DASHBOARD_KEY);
}

const sign = (secret: Buffer, issued: number) => createHmac("sha256", secret).update(`session\n${issued}`).digest("base64url");

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function cookieValue(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** Device sessions' key: the credential key stays put when the dashboard key is rotated. The backend sets it as it opens. */
function deviceSecret(): Buffer | null {
  return deviceSessionSecret(process.env.PERRY_CREDENTIAL_KEY ?? process.env.DASHBOARD_KEY);
}

const signDevice = (secret: Buffer, device: string, issued: number) => createHmac("sha256", secret).update(`device\n${device}\n${issued}`).digest("base64url");

/** What a device session's cookie starts with; a call's key that does is one (server/devices.ts). */
export const DEVICE_SESSION_PREFIX = "d1.";

/** The device a device session names, if its signature holds and it has not run out; whether the device is still paired is for the caller to look up. */
export function deviceOfSession(token: string | null | undefined, now = Date.now()): string | null {
  const secret = deviceSecret();
  const match = token?.match(/^d1\.([A-Za-z0-9_-]{1,64})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/);
  if (!secret || !match) return null;
  const issued = Number(match[2]);
  const seconds = Math.floor(now / 1000);
  if (issued > seconds + 60 || seconds - issued > MAX_AGE_SECONDS) return null;
  return sameText(match[3], signDevice(secret, match[1], issued)) ? match[1] : null;
}

/** The device session this request carries, from a place allowed to use it: its token, still to be checked against the device. */
export function deviceSessionToken(request: Request): string | null {
  if (!sessionRequestAllowed(request)) return null;
  const token = cookieValue(request, SESSION_COOKIE);
  return token?.startsWith(DEVICE_SESSION_PREFIX) && deviceOfSession(token) ? token : null;
}

function tokenValid(token: string | null, now = Date.now()): boolean {
  const secret = sessionSecret();
  const match = token?.match(/^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/);
  if (!secret || !match) return false;
  const issued = Number(match[1]);
  const seconds = Math.floor(now / 1000);
  if (issued > seconds + 60 || seconds - issued > MAX_AGE_SECONDS) return false;
  return sameText(match[2], sign(secret, issued));
}

/**
 * Whether a request may be authenticated by the cookie: from the dashboard's
 * own pages, never another site or another port of the same host (SameSite
 * counts ports as one site). Writes must name their origin, which browsers do
 * for every POST, so a missing Origin is refused there.
 */
export function sessionRequestAllowed(request: Request): boolean {
  if (cameFromAnywhere(request)) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  if (!requestOriginAllowed(request)) return false;
  const method = request.method.toUpperCase();
  return method === "GET" || method === "HEAD" || Boolean(request.headers.get("origin"));
}

/** Whether the request carries a valid session, from a place allowed to use it. */
export function hasSession(request: Request): boolean {
  return sessionRequestAllowed(request) && tokenValid(cookieValue(request, SESSION_COOKIE));
}

/**
 * The dashboard key a request is owed, or null: the key itself, sent as
 * `Authorization: Bearer` or `x-perry-key` (scripts, the CLI), or the session
 * cookie. Never a pet's key: those go through server/devices.ts.
 */
export function ownerKey(request: Request): string | null {
  const expected = process.env.DASHBOARD_KEY;
  if (!expected || cameFromAnywhere(request)) return null;
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  for (const provided of [bearer, request.headers.get("x-perry-key")]) {
    if (provided && provided !== SESSION_KEY && sameText(provided, expected)) return expected;
  }
  return hasSession(request) ? expected : null;
}

/**
 * A call's arguments with the session's key in place of SESSION_KEY. Anything
 * else is left for the function to check, as before.
 */
export function withSessionKey(request: Request, args: unknown): unknown {
  if (!args || typeof args !== "object" || (args as { key?: unknown }).key !== SESSION_KEY) return args;
  const key = process.env.DASHBOARD_KEY;
  if (!key) throw new AuthenticationError("DASHBOARD_KEY is not set on this deployment, so the dashboard is closed. Finish setting Perry up with its installer, then open the Perry app.", 503);
  if (hasSession(request)) return { ...(args as Record<string, unknown>), key };
  // A device's session goes on as its token, which server/devices.ts checks against the device and scopes.
  const device = deviceSessionToken(request);
  if (device) return { ...(args as Record<string, unknown>), key: device };
  throw new AuthenticationError("This browser is signed out: unlock it again with the dashboard key.");
}

const https = (request: Request) => new URL(request.url).protocol === "https:"
  || request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https";

function cookie(request: Request, name: string, value: string, maxAge: number, path = COOKIE_PATH): string {
  // Secure only over HTTPS: Perry is also opened over plain HTTP on this computer and the LAN.
  return `${name}=${value}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${https(request) ? "; Secure" : ""}`;
}

/** Start a session for this browser. */
export function setSessionCookie(request: Request, headers: Headers, now = Date.now()): void {
  const secret = sessionSecret();
  if (!secret) return;
  const issued = Math.floor(now / 1000);
  headers.append("set-cookie", cookie(request, SESSION_COOKIE, `v1.${issued}.${sign(secret, issued)}`, MAX_AGE_SECONDS));
  clearLegacyCookie(request, headers);
}

/** Start a device session for this browser (the dashboard view in a phone or desktop app), in place of any other. */
export function setDeviceSessionCookie(request: Request, headers: Headers, device: string, now = Date.now()): void {
  const secret = deviceSecret();
  if (!secret || !/^[A-Za-z0-9_-]{1,64}$/.test(device)) return;
  const issued = Math.floor(now / 1000);
  headers.append("set-cookie", cookie(request, SESSION_COOKIE, `${DEVICE_SESSION_PREFIX}${device}.${issued}.${signDevice(secret, device, issued)}`, MAX_AGE_SECONDS));
  clearLegacyCookie(request, headers);
}

/** End this browser's session. */
export function clearSessionCookie(request: Request, headers: Headers): void {
  headers.append("set-cookie", cookie(request, SESSION_COOKIE, "", 0));
  clearLegacyCookie(request, headers);
}

/** The old script-set media cookie held the key itself; it goes whenever the session is looked at. */
export function clearLegacyCookie(request: Request, headers: Headers): void {
  if (cookieValue(request, LEGACY_MEDIA_COOKIE) !== null) headers.append("set-cookie", `${LEGACY_MEDIA_COOKIE}=; Path=/api/media; SameSite=Strict; Max-Age=0`);
}

export { sameText as sameSecret };
