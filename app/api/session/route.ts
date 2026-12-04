import { requestBytes, RequestLimitError } from "@/server/request-limits";
import { clearLegacyCookie, clearSessionCookie, hasSession, sameSecret, sessionRequestAllowed, setSessionCookie } from "@/server/session";

/**
 * The dashboard's browser session (server/session.ts):
 *   GET     whether this browser is signed in
 *   POST    { key }: the dashboard key, given once, for an HttpOnly cookie
 *   DELETE  sign this browser out
 */
const noStore = () => new Headers({ "cache-control": "no-store" });

export async function GET(request: Request) {
  const headers = noStore();
  clearLegacyCookie(request, headers);
  return Response.json({ unlocked: Boolean(process.env.DASHBOARD_KEY) && hasSession(request) }, { headers });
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
  if (!expected) return Response.json({ error: "DASHBOARD_KEY is not set on this deployment, so the dashboard is closed. Run: perry setup" }, { status: 503, headers });
  if (typeof key !== "string" || !sameSecret(key.trim(), expected)) return Response.json({ error: "Wrong dashboard key." }, { status: 401, headers });
  setSessionCookie(request, headers);
  return Response.json({ unlocked: true }, { headers });
}

export async function DELETE(request: Request) {
  const headers = noStore();
  if (!sessionRequestAllowed(request)) return Response.json({ error: "This request came from another website." }, { status: 403, headers });
  clearSessionCookie(request, headers);
  return new Response(null, { status: 204, headers });
}
