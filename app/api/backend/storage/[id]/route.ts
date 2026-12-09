import type { NextRequest } from "next/server";
import { backend } from "@/server/live";
import { isInlineMedia } from "@/lib/media-content";
import { authorizeDeviceKey, bearerOf, keyIsTheirs } from "@/server/devices";
import { deviceSessionToken, ownerKey } from "@/server/session";
import { storageSignatureValid } from "@/server/storage-url";

/**
 * A stored file, by its id (issue #405). The id (128 random bits, server/storage-url.ts) is not enough on its own:
 * a read needs the dashboard's session cookie or the dashboard key, a connected runner's token or a paired phone's
 * or desktop app's key (`Authorization: Bearer`), such a device's session, or a signed address from
 * ctx.storage.getUrl that has not run out. Anything else is a 401, before the file is looked up, so a guess learns
 * nothing about which ids exist.
 *
 * Byte ranges are served too, so a voice note or video from Telegram or WhatsApp can be sought in
 * (components/ui/media-player.tsx).
 */
async function allowed(request: NextRequest, id: string): Promise<boolean> {
  if (storageSignatureValid(id, request.nextUrl.searchParams) || ownerKey(request)) return true;
  // A paired phone or desktop app: its dashboard view's session, or its own key (server/devices.ts).
  const session = deviceSessionToken(request);
  if (session && await authorizeDeviceKey(session)) return true;
  const token = bearerOf(request);
  if (!token || !await keyIsTheirs(request, token)) return false;
  const device = await authorizeDeviceKey(token);
  if (device !== undefined) return Boolean(device && device.kind && device.kind !== "pet");
  return Boolean((await backend().runQuery("runner:tokenValid", { token }, { internal: true }).catch(() => null))?.value);
}

async function serve(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const refused = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  if (!await allowed(request, id)) return new Response("Sign in to the dashboard, or use a current signed link.", { status: 401, headers: refused });
  const blob = await backend().readFile(id).catch(() => null);
  if (!blob) return new Response("Not found", { status: 404, headers: refused });
  const inline = isInlineMedia(blob.type);
  const headers = new Headers({
    "content-type": inline ? blob.type : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(id)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'; media-src 'self'; style-src 'unsafe-inline'",
    // A signed address in a Referer would open the file to whoever receives it until it runs out.
    "referrer-policy": "no-referrer",
    "cache-control": "private, max-age=3600",
    // A copy cached for the dashboard must not answer another port of this host, or this browser after it signs out.
    vary: "Cookie, Sec-Fetch-Site",
    "accept-ranges": "bytes",
  });
  const head = request.method === "HEAD";
  const range = request.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2]) && blob.size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, blob.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), blob.size - 1) : blob.size - 1;
    if (start > end || start >= blob.size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${blob.size}`, ...refused } });
    headers.set("content-range", `bytes ${start}-${end}/${blob.size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(head ? null : blob.slice(start, end + 1), { status: 206, headers });
  }
  headers.set("content-length", String(blob.size));
  return new Response(head ? null : blob, { headers });
}

export const GET = serve;
export const HEAD = serve;
