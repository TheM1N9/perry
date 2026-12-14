import { backend } from "./live";
import { DEVICE_REFUSAL } from "../lib/session-key";
import { deviceSessionToken, ownerKey } from "./session";
import { z } from "zod";

export class BrowserDenied extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
const loopback = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
/** Owner bearer key or dashboard session + same-origin protected transport. Pet keys and arbitrary pages cannot call this. */
export async function authorizeBrowser(request: Request, conversationId: string, peerAddress?: string) {
  const key = ownerKey(request);
  // A paired phone's or desktop app's dashboard view never drives the owner's browser, with its saved logins (E70).
  if (!key) throw deviceSessionToken(request) ? new BrowserDenied(DEVICE_REFUSAL, 403) : new BrowserDenied("Unlock the owner dashboard first.", 401);
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  let dashboard: URL;
  try { dashboard = new URL(origin ?? ""); } catch { throw new BrowserDenied("Browser controls require a same-origin dashboard request.", 403); }
  // Next may canonicalize request.url to localhost even when the owner opened 127.0.0.1.
  // Host is a browser-forbidden header: a foreign website cannot forge it to match its Origin.
  const host = request.headers.get("host") ?? url.host;
  if (dashboard.host !== host || dashboard.pathname !== "/" || dashboard.search || dashboard.hash || request.headers.get("sec-fetch-site") === "cross-site") throw new BrowserDenied("Browser controls require a same-origin dashboard request.", 403);
  const tls = dashboard.protocol === "https:" && (url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https");
  if (!loopback(dashboard) && !tls) throw new BrowserDenied("Remote browser viewing requires HTTPS. Open Perry locally or through an HTTPS connection.", 403);
  const chat = z.object({ contact: z.unknown().optional() }).nullable().parse((await backend().runQuery("dashboard:getChat", { key, id: conversationId })).value);
  if (!chat) throw new BrowserDenied("Chat not found.", 404);
  if (chat.contact) throw new BrowserDenied("The owner's browser is unavailable in contact chats.", 403);
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").map((value) => value.trim()) ?? [];
  const localAddress = (address: string) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
  const localTransport = Boolean(peerAddress && localAddress(peerAddress)) && loopback(dashboard) && forwarded.every(localAddress);
  return { importEnabled: localTransport };
}
export function browserFailure(error: unknown) {
  // Browser/CDP/SQLite errors may contain URL query strings or credentials. Never log request bodies/raw errors.
  const message = error instanceof BrowserDenied ? error.message : error instanceof Error && /^(The browser|Browser control|The owner|Another browser|Look again|Pause and|Take over|Session import|Close Firefox|Close Google Chrome|Firefox cookies|This Firefox|This browser profile|A browser profile|This profile|That profile|The import|The source|No imported|Import rollback|The cancelled|Capture is|Navigation failed|Chrome |Enable remote debugging|Update Chrome|Disconnect the current browser|Open Perry locally|Use Perry's browser|macOS is blocking|Perry needs your approval|Perry\.app |Install or open Perry\.app|Full Disk Access for Perry\.app|Perry couldn't read|Perry can't copy|Perry isn't allowed|Quit |Importing from browsers|Open Perry's own)/.test(error.message) ? error.message : "Browser operation failed. Refresh the view or sign in manually.";
  return Response.json({ error: message }, { status: error instanceof BrowserDenied ? error.status : 409, headers: { "Cache-Control": "no-store" } });
}
