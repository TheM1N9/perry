import { syncEngine } from "@/server/index";
import { busyResponse, RequestLimitError, requestSlot } from "@/server/request-limits";

/**
 * Another of the owner's computers syncing with this one (server/sync/engine.ts):
 * join, exchange, file-get, file-need, file-put, leave. No dashboard key: every
 * request is sealed with the key this pair of computers shares, and refused
 * when it does not open with it.
 */
export async function POST(request: Request, context: { params: Promise<{ op: string }> }) {
  const { op } = await context.params;
  const engine = syncEngine();
  if (!engine) return new Response("Perry is still starting.", { status: 503, headers: { "Retry-After": "5" } });
  const release = requestSlot("sync");
  if (!release) return busyResponse("sync");
  try { return await engine.handle(op, request); }
  catch (error) {
    // A body too big, or one that took too long to arrive.
    if (error instanceof RequestLimitError) return new Response(error.message, { status: error.status });
    throw error;
  } finally { release(); }
}
