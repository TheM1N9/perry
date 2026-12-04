import { authorizeDeviceKey } from "@/server/devices";
import { requestBytes, RequestLimitError } from "@/server/request-limits";
import { clearLegacyCookie, clearSessionCookie, deviceSessionToken, hasSession, sameSecret, sessionRequestAllowed, setDeviceSessionCookie, setSessionCookie } from "@/server/session";

/**
 * The dashboard's browser session (server/session.ts):
 *   GET     whether this browser is signed in, and as which paired device if it is one
 *   POST    { key }: the dashboard key, given once, for an HttpOnly cookie; or a paired
 *           phone's or desktop app's own key, for a device session with that device's scope (C4).
 *           The dashboard swaps a key in its link's fragment for a session the same way (E55).
 *   DELETE  sign this browser out
 */
const noStore = () => new Headers({ "cache-control": "no-store" });

export async function GET(request: Request) {
  const headers = noStore();
  clearLegacyCookie(request, headers);
  if (!process.env.DASHBOARD_KEY) return Response.json({ unlocked: false }, { headers });
  if (hasSession(request)) return Response.json({ unlocked: true }, { headers });
  const token = deviceSessionToken(request);
  if (!token) return Response.json({ unlocked: false }, { headers });
  const device = await authorizeDeviceKey(token);
  if (!device) {
    // Removed: the session ends with it (E6).
    clearSessionCookie(request, headers);
    return Response.json({ unlocked: false, removed: true }, { headers });
  }
  return Response.json({ unlocked: true, device: { id: device._id, name: device.name, kind: device.kind ?? "pet" } }, { headers });
}

export async function POST(request: Request) {
  const headers = noStore();
  if (!sessionRequestAllowed(request)) return Response.json({ error: "This request came from another website." }, { status: 403, headers });
  let key: unknown;
  try { key = (JSON.parse(new TextDecoder().decode(await requestBytes(request, 4096))) as { key?: unknown } | null)?.key; }
  catch (error) {
    return Response.json({ error: error instanceof RequestLimitError ? error.message : "The request body is not JSON." }, { status: error instanceof RequestLimitError ? error.status : 400, headers });
  }
  const expected = process.env.DASHBOARD_KEY;
  if (!expected) return Response.json({ error: "DASHBOARD_KEY is not set on this deployment, so the dashboard is closed. Finish setting Perry up with its installer, then open the Perry app." }, { status: 503, headers });
  if (typeof key !== "string") return Response.json({ error: "Wrong dashboard key." }, { status: 401, headers });
  if (sameSecret(key.trim(), expected)) {
    setSessionCookie(request, headers);
    return Response.json({ unlocked: true }, { headers });
  }
  // A device's own key, never a session's token: that one is only ever the cookie itself.
  const device = key.trim().startsWith("d1.") ? undefined : await authorizeDeviceKey(key.trim());
  if (device === null) return Response.json({ error: "This device was removed from Perry. Pair it again from Settings → Devices on Perry's computer." }, { status: 401, headers });
  // A desktop pet's key opens only its own page, never a dashboard.
  if (!device || (device.kind !== "phone" && device.kind !== "desktop")) return Response.json({ error: "Wrong dashboard key." }, { status: 401, headers });
  setDeviceSessionCookie(request, headers, device._id);
  return Response.json({ unlocked: true, device: { id: device._id, name: device.name, kind: device.kind ?? "pet" } }, { headers });
}

export async function DELETE(request: Request) {
  const headers = noStore();
  if (!sessionRequestAllowed(request)) return Response.json({ error: "This request came from another website." }, { status: 403, headers });
  clearSessionCookie(request, headers);
  return new Response(null, { status: 204, headers });
}
