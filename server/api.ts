import { timingSafeEqual } from "node:crypto";
import { dashboardVersion } from "../lib/dashboard-version";
import { asDevice, keyIsTheirs, Refused } from "./devices";
import { backend } from "./live";
import { ArgumentError, NotFound } from "./runtime";
import { AuthenticationError } from "../convex/lib/auth";
import { busyResponse, requestBytes, requestOriginAllowed, requestSlotInLine, RequestLimitError } from "./request-limits";
import { queryShare } from "./query-share";
import { cameFromAnywhere, withSessionKey } from "./session";

/**
 * What /api/backend's route handlers share: running a function by name and
 * turning its outcome into a response. Authentication and validation errors
 * stay specific; unexpected failures expose no private exception details.
 */

export async function runCall(request: Request, options: { internal: boolean }) {
  if (!requestOriginAllowed(request)) return Response.json({ error: "This request came from another website." }, { status: 403 });
  const release = await requestSlotInLine("call", request.signal);
  if (!release) return request.signal.aborted ? new Response(null, { status: 499 }) : busyResponse();
  let shared = false;
  try {
    let body: { path?: unknown; args?: unknown; have?: unknown };
    try { body = JSON.parse(new TextDecoder().decode(await requestBytes(request, 2 * 1024 * 1024))); }
    catch (error) {
      return Response.json({ error: error instanceof RequestLimitError ? error.message : "The request body is not JSON." }, { status: error instanceof RequestLimitError ? error.status : request.signal.aborted ? 499 : 400 });
    }
    if (!body || typeof body.path !== "string" || body.path.length > 200) return Response.json({ error: "Name the function to call as path." }, { status: 400 });
    try {
      if (!await keyIsTheirs(request, (body.args as { key?: unknown } | null | undefined)?.key)) throw new Refused("That key isn't this device's.");
      // The dashboard's session cookie stands in for the key it never holds (server/session.ts); a paired device, with
      // its own key or its own session, gets only what its kind may call (server/devices.ts).
      const args = await asDevice(body.path, withSessionKey(request, body.args ?? {}));
      const runtime = backend();
      if (runtime.kindOf(body.path) === "query") {
        // Devices asking the same thing after one change share one run and one serialised answer (server/query-share.ts).
        const share = queryShare(runtime);
        const key = `${options.internal ? "i" : "p"}\u0000${body.path}\u0000${JSON.stringify(args)}`;
        const path = body.path;
        const answered = await share.answer(key, (started) => runtime.runQuery(path, args, { ...options, started }));
        shared = answered.reused;
        return new Response(share.body(key, answered.shared, body.have), { headers: ANSWER_HEADERS });
      }
      const result = await runtime.call(body.path, args, options);
      return Response.json({ value: result.value ?? null, ...(result.reads ? { reads: result.reads } : {}), ...(result.writes ? { writes: result.writes } : {}), now: Date.now() });
    } catch (error) {
      const status = statusOf(error);
      if (status === 500) {
        const operation = body.path.replace(/[^\w:./-]/g, "?").slice(0, 120);
        const name = error instanceof Error && ["Error", "TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError"].includes(error.name) ? error.name : "InternalError";
        console.error(`[perry] ${operation} failed (${name}).`);
      }
      const version = status === 400 || status === 404 ? dashboardVersion() : null;
      return Response.json({ error: status === 500 ? "Perry could not complete this request." : (error instanceof Error ? error.message : String(error)).slice(0, 1000) }, {
        status, ...(version ? { headers: { "x-perry-dashboard-version": version } } : {}),
      });
    }
  } finally { release({ shared }); }
}

const ANSWER_HEADERS = { "content-type": "application/json" };

/**
 * The status an expected failure answers with. Its class is known by name as well: in a production build the
 * backend's modules can be a copy of their own, separate from this file's imports, and instanceof fails across the
 * copies, which turned a wrong dashboard key (and an unknown function) into a 500.
 */
function statusOf(error: unknown): number {
  const name = error instanceof Error ? error.name : "";
  if (error instanceof AuthenticationError || name === "AuthenticationError") return (error as { status?: unknown }).status === 503 ? 503 : 401;
  if (error instanceof NotFound || name === "NotFound") return 404;
  if (error instanceof ArgumentError || name === "ArgumentError") return 400;
  if (error instanceof Refused || name === "Refused") return 403;
  return 500;
}

/** The CLI's calls carry the dashboard key; with it, internal functions can be called too. A browser session cannot. */
export function isAdmin(request: Request): boolean {
  const expected = process.env.DASHBOARD_KEY;
  const provided = request.headers.get("x-perry-key");
  if (!expected || !provided || cameFromAnywhere(request)) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
