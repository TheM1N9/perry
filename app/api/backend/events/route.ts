import { hashOf, PET_KEY_PREFIX } from "@/convex/lib/devices";
import { backend, dashboardShutdownSignal } from "@/server/index";
import { requestOriginAllowed } from "@/server/request-limits";
import { ownerKey } from "@/server/session";

/** A paired device's own key: today a desktop pet on another computer (convex/pet.ts). */
async function deviceKeyAllowed(key: string): Promise<boolean> {
  if (!key.startsWith(PET_KEY_PREFIX)) return false;
  const runtime = backend();
  const keyHash = await hashOf(key);
  return Boolean(await runtime.exclusive(() => runtime.store.query("petDevices").withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash)).first()));
}

/**
 * Whether a request may follow the change stream, which tells when things happen
 * even though it carries no data: the owner (the dashboard's session cookie, or
 * the dashboard key), a paired device's key, or a connected runner's token, the
 * last three as `Authorization: Bearer`.
 */
async function mayWatch(request: Request): Promise<boolean> {
  if (ownerKey(request)) return true;
  const key = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!key) return false;
  if (await deviceKeyAllowed(key)) return true;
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
  const limit = 32;
  if (runtime.events.listenerCount("change") >= limit) {
    return new Response("Too many open change streams.", { status: 429, headers: { "Retry-After": "5" } });
  }
  // The same native listener count enforces the hard limit above.
  runtime.events.setMaxListeners(Math.max(runtime.events.getMaxListeners(), limit));
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (text: string) => {
        const bytes = encoder.encode(text);
        if (controller.desiredSize !== null && bytes.byteLength > controller.desiredSize) { abort(); return; }
        try { controller.enqueue(bytes); } catch { cleanup(); }
      };
      const onChange = (tables: string[]) => send(`data: ${JSON.stringify({ tables })}\n\n`);
      const abort = () => { cleanup(); try { controller.close(); } catch {} };
      runtime.events.on("change", onChange);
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
        runtime.events.off("change", onChange);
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
