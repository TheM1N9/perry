import { backend, dashboardShutdownSignal } from "@/server/live";
import { authorizeDeviceKey, bearerOf, keyIsTheirs } from "@/server/devices";
import { requestOriginAllowed } from "@/server/request-limits";
import { deviceSessionToken, hasSession, ownerKey } from "@/server/session";
import type { Runtime } from "@/server/runtime";

/**
 * Every open change stream, behind one listener on the backend: a change is
 * encoded once and the same bytes go to each stream, instead of a listener and
 * a JSON.stringify per stream. Kept on the runtime (a Symbol.for key), so
 * every bundled copy of this route shares the one set and its limit. The
 * listener is attached with the first stream and removed with the last.
 */
const HUB = Symbol.for("perry.changeStreams");
const STREAM_LIMIT = 32;
type Send = (bytes: Uint8Array) => void;
type Hub = { streams: Set<Send>; add(send: Send): void; remove(send: Send): void };
const encoder = new TextEncoder();

function hubOf(runtime: Runtime): Hub {
  const holder = runtime as unknown as { [HUB]?: Hub };
  if (holder[HUB]) return holder[HUB];
  const streams = new Set<Send>();
  const onChange = (tables: string[]) => {
    const frame = encoder.encode(`data: ${JSON.stringify({ tables })}\n\n`);
    for (const send of [...streams]) send(frame);
  };
  return holder[HUB] = {
    streams,
    add(send) {
      if (!streams.size) runtime.events.on("change", onChange);
      streams.add(send);
    },
    remove(send) {
      if (streams.delete(send) && !streams.size) runtime.events.off("change", onChange);
    },
  };
}

/**
 * Whether a request may follow the change stream, which tells when things happen
 * even though it carries no data: the owner (the dashboard's session cookie, or
 * the dashboard key), a paired device's dashboard session, or, as
 * `Authorization: Bearer`, a paired device's own key (a pet, phone or desktop
 * app: server/devices.ts) or a connected runner's token.
 */
async function mayWatch(request: Request): Promise<boolean> {
  if (ownerKey(request)) return true;
  const session = deviceSessionToken(request);
  if (session && await authorizeDeviceKey(session)) return true;
  const key = bearerOf(request);
  if (!key || !await keyIsTheirs(request, key)) return false;
  const device = await authorizeDeviceKey(key);
  // A device's key decides alone: a removed device's (null) is not tried as a runner's token.
  if (device !== undefined) return Boolean(device);
  return Boolean((await backend().runQuery("runner:tokenValid", { token: key }, { internal: true })).value);
}

/**
 * Server-sent events: which tables each committed change wrote, so the
 * dashboard and the runner re-run the queries that read them. Carries table
 * names only, never data, and only to who mayWatch lets in.
 */
export async function GET(request: Request) {
  if (!requestOriginAllowed(request)) return new Response("Foreign browser origin.", { status: 403 });
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const shutdown = dashboardShutdownSignal();
  if (shutdown?.aborted) return new Response(null, { status: 503 });
  // Before the stream limit, so a stranger can't hold any of its places.
  if (!await mayWatch(request)) return new Response("Sign in to follow Perry's changes.", { status: 401, headers: { "cache-control": "no-store" } });
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const signal = shutdown ? AbortSignal.any([request.signal, shutdown]) : request.signal;
  const runtime = backend();
  const hub = hubOf(runtime);
  // The pet uses a bearer key even when its Electron session also has the dashboard cookie.
  const dashboard = !bearerOf(request) && hasSession(request);
  if (hub.streams.size >= STREAM_LIMIT) {
    return new Response("Too many open change streams.", { status: 429, headers: { "Retry-After": "5" } });
  }
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const enqueue = (bytes: Uint8Array) => {
        // A reader that stopped reading for 64 kB of table names is cut off rather than buffered for.
        if (controller.desiredSize !== null && bytes.byteLength > controller.desiredSize) { abort(); return; }
        try { controller.enqueue(bytes); } catch { cleanup(); }
      };
      const send = (text: string) => enqueue(encoder.encode(text));
      const abort = () => { cleanup(); try { controller.close(); } catch { /* already closed by the client going away */ } };
      hub.add(enqueue);
      if (dashboard) runtime.dashboardStreams++;
      // A comment every 15 seconds keeps proxies and the browser from closing an idle stream.
      // Each time, who opened it is looked at again, so a removed device or revoked token loses it.
      const keepAlive = setInterval(() => {
        send(": keep-alive\n\n");
        void mayWatch(request).then((allowed) => { if (!allowed) abort(); }, () => abort());
      }, 15_000);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepAlive);
        hub.remove(enqueue);
        // A broken stream retries after one second. Give that tab a chance
        // without keeping a timer or a reference to the disconnected client.
        if (dashboard && --runtime.dashboardStreams === 0) runtime.dashboardReconnectUntil = Date.now() + 2_000;
        signal.removeEventListener("abort", abort);
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      send("retry: 2000\n\n");
    },
    cancel() { cleanup(); },
  }, { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength });
  return new Response(stream, {
    // The socket should go away when the stream ends, including during shutdown.
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "close" },
  });
}
