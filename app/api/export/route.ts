import { backend, dashboardShutdownSignal } from "@/server/live";
import { authorizeDeviceKey, bearerOf, keyIsTheirs } from "@/server/devices";
import { deviceSessionToken, ownerKey } from "@/server/session";
import { busyResponse, requestOriginAllowed, requestSlot } from "@/server/request-limits";
import { exportStream } from "@/server/export";

export async function GET(request: Request) {
  if (!requestOriginAllowed(request)) return new Response(null, { status: 403 });
  if (!ownerKey(request)) {
    const key = deviceSessionToken(request) ?? bearerOf(request);
    const device = key && await keyIsTheirs(request, key) ? await authorizeDeviceKey(key) : null;
    if (device?.kind !== "phone" && device?.kind !== "desktop") return new Response(null, { status: 401 });
  }
  // Next also dispatches HEAD here. No download will consume its stream.
  if (request.method === "HEAD") return new Response(null, { headers: { "Cache-Control": "private, no-store" } });
  const shutdown = dashboardShutdownSignal();
  const signal = shutdown ? AbortSignal.any([request.signal, shutdown]) : request.signal;
  const path = backend().sql.prepare("PRAGMA database_list").get()?.file;
  if (signal.aborted || !path) return new Response(null, { status: 503 });
  const release = requestSlot("export");
  if (!release) return busyResponse("export");
  try {
    return new Response(exportStream(String(path), signal, release), { headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="Perry-${new Date().toISOString().slice(0, 10)}.zip"`,
      "Cache-Control": "private, no-store, no-transform",
    } });
  } catch (error) { release(); throw error; }
}
