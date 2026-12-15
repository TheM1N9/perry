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
type Send = (bytes: Uint8Array, tables: string[]) => void;
type Hub = { streams: Set<Send>; add(send: Send): void; remove(send: Send): void };
const encoder = new TextEncoder();

function hubOf(runtime: Runtime): Hub {
  const holder = runtime as unknown as { [HUB]?: Hub };
  if (holder[HUB]) return holder[HUB];
  const streams = new Set<Send>();
  const onChange = (tables: string[]) => {
    const frame = encoder.encode(`data: ${JSON.stringify({ tables })}\n\n`);
    for (const send of [...streams]) send(frame, tables);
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
 * Which pet has this stream open, for `?pet=1` (the desktop pet's page, client/backend.ts, authorize): the pet is
 * running for as long as one is, so it does not have to say it is still there (convex/lib/petLiveness.ts). A device's own
 * key names its pet; the dashboard key, the pet on this computer (the one synced, when synced). Anything else is no pet.
 */
async function petOf(request: Request): Promise<{ device?: string } | null> {
  if (new URL(request.url).searchParams.get("pet") !== "1") return null;
  const key = deviceSessionToken(request) ?? bearerOf(request);
  const device = key ? await authorizeDeviceKey(key) : undefined;
  if (device) return { device: device._id };
  if (device === null || !ownerKey(request)) return null;
  const sync = (globalThis as { __perrySync?: { enabled(): boolean; localPet(): string | null } }).__perrySync;
  const local = sync?.enabled() ? sync.localPet() : null;
  return local ? { device: local } : {};
}

/**
 * The pets with a stream open, per computer, kept on the runtime like the hub: a pet is marked running with its first
 * stream and not running some seconds after its last closes (a reconnect in between is no change).
 */
const LINKS = Symbol.for("perry.petLinks");
const LINK_GRACE_MS = 5_000;
type Links = Map<string, { open: number; timer?: ReturnType<typeof setTimeout>; device?: string }>;

function link(runtime: Runtime, pet: { device?: string }): () => void {
  const holder = runtime as unknown as { [LINKS]?: Links };
  const links = holder[LINKS] ??= new Map();
  const id = pet.device ?? "";
  const entry = links.get(id) ?? { open: 0, device: pet.device };
  links.set(id, entry);
  const set = (linked: boolean) => void runtime.runMutation("todos:link", { ...(entry.device ? { device: entry.device } : {}), linked }, { internal: true })
    .catch((error) => console.error(`[perry] could not note whether a pet is running: ${String(error)}`));
  clearTimeout(entry.timer);
  entry.timer = undefined;
  if (entry.open++ === 0) set(true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--entry.open > 0) return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (entry.open === 0 && links.get(id) === entry) { links.delete(id); set(false); }
    }, LINK_GRACE_MS);
  };
}

/**
 * Whether a request may follow the change stream, which tells when things happen
 * (the pet also receives its opaque desktop request ID): the owner (the dashboard's session cookie, or
 * the dashboard key), a paired device's dashboard session, or, as
 * `Authorization: Bearer`, a paired device's own key (a pet, phone or desktop
 * app: server/devices.ts) or a connected runner's token.
 */
async function mayWatch(request: Request, opening = false): Promise<boolean> {
  if (ownerKey(request)) return true;
  const session = deviceSessionToken(request);
  if (session && await authorizeDeviceKey(session)) return true;
  const key = bearerOf(request);
  if (!key || !await keyIsTheirs(request, key)) return false;
  const device = await authorizeDeviceKey(key);
  // The phone reopens this stream when foregrounded. Never count keep-alives as activity.
  if (opening && device?.kind === "phone") {
    // Learning is best effort. A failure must not interrupt the phone's connection.
    await backend().runMutation("rhythm:phone", {}, { internal: true }).catch(() => {});
  }
  // A device's key decides alone: a removed device's (null) is not tried as a runner's token.
  if (device !== undefined) return Boolean(device);
  return Boolean((await backend().runQuery("runner:tokenValid", { token: key }, { internal: true })).value);
}

/**
 * Server-sent events: which tables each committed change wrote, so the
 * dashboard and the runner re-run the queries that read them. Only the target
 * pet gets its desktop ID. Input and screen contents never go over this stream.
 */
export async function GET(request: Request) {
  if (!requestOriginAllowed(request)) return new Response("Foreign browser origin.", { status: 403 });
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const shutdown = dashboardShutdownSignal();
  if (shutdown?.aborted) return new Response(null, { status: 503 });
  // Before the stream limit, so a stranger can't hold any of its places.
  if (!await mayWatch(request, true)) return new Response("Sign in to follow Perry's changes.", { status: 401, headers: { "cache-control": "no-store" } });
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const signal = shutdown ? AbortSignal.any([request.signal, shutdown]) : request.signal;
  const pet = await petOf(request);
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const runtime = backend();
  const hub = hubOf(runtime);
  // The pet uses a bearer key even when its Electron session also has the dashboard cookie.
  const dashboard = !bearerOf(request) && hasSession(request);
  // After the last await: from the limit check to hub.add (in the stream's start, run synchronously) nothing yields,
  // so concurrent requests cannot all pass the limit before one registers.
  if (hub.streams.size >= STREAM_LIMIT) {
    return new Response("Too many open change streams.", { status: 429, headers: { "Retry-After": "5" } });
  }
  const unlink = pet ? link(runtime, pet) : () => {};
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
      // Push the same device-scoped ID as the fallback query. Claim still checks
      // authorization and consumes parameters exactly once. Ignore obsolete reads.
      let revision = 0;
      const change: Send = (bytes, tables) => {
        if (!pet || !tables.includes("screenLooks")) return enqueue(bytes);
        const current = ++revision;
        void runtime.runQuery("screen:pendingForPet", pet, { internal: true }).then(({ value, reads }) => {
          if (!closed) send(`data: ${JSON.stringify({ tables, desktop: current === revision ? { value, reads } : undefined })}\n\n`);
        }, () => { if (!closed) enqueue(bytes); });
      };
      hub.add(change);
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
        unlink();
        clearInterval(keepAlive);
        hub.remove(change);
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
