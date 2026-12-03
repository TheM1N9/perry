import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed addresses for stored files (/api/backend/storage/<id>), for readers
 * that cannot send the dashboard's session cookie: the runner fetching a
 * Telegram photo or WhatsApp voice note into its uploads folder, say.
 *
 * A file id is 128 random bits (server/runtime.ts, storeFile: 16 bytes from
 * the system's CSPRNG as 32 hex characters); ids imported from Convex keep
 * Convex's own random form. The id alone no longer opens the file: a read
 * needs the session cookie, the dashboard key, a runner's token, or this
 * signature, an HMAC-SHA256 of the id and an expiry under a key derived from
 * DASHBOARD_KEY. Rotating the dashboard key voids every signed address.
 */

/** How long a signed address works. A runner fetches a turn's files as it starts the turn, and sends its own token too. */
export const STORAGE_URL_TTL_SECONDS = 60 * 60;

function signingKey(): Buffer | null {
  const key = process.env.DASHBOARD_KEY;
  return key ? createHmac("sha256", key).update("perry storage url v1").digest() : null;
}

function signature(key: Buffer, id: string, expires: number): string {
  return createHmac("sha256", key).update(`storage\n${id}\n${expires}`).digest("base64url");
}

/** The address of a stored file, signed for a while. Unsigned when no dashboard key is set, when nothing can read it anyway. */
export function signedStoragePath(id: string, now = Date.now()): string {
  const path = `/api/backend/storage/${id}`;
  const key = signingKey();
  if (!key) return path;
  const expires = Math.floor(now / 1000) + STORAGE_URL_TTL_SECONDS;
  return `${path}?exp=${expires}&sig=${signature(key, id, expires)}`;
}

/** Whether a request's exp and sig sign this id and have not run out. */
export function storageSignatureValid(id: string, params: URLSearchParams, now = Date.now()): boolean {
  const exp = params.get("exp");
  const sig = params.get("sig");
  const key = signingKey();
  if (!key || !exp || !sig || !/^\d{1,12}$/.test(exp)) return false;
  const expires = Number(exp);
  if (expires < Math.floor(now / 1000)) return false;
  const expected = Buffer.from(signature(key, id, expires));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
