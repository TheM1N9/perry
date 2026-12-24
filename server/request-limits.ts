export class RequestLimitError extends Error {
  constructor(message: string, readonly status: 400 | 408 | 413 = 413) { super(message); }
}

// Fixed-size admission state; no address/token map can grow in a long-lived server.
const budgets = {
  export: { active: 0, window: 0, count: 0, concurrent: 1, perMinute: 10, rejectedAt: 0 },
  mcp: { active: 0, window: 0, count: 0, concurrent: 8, perMinute: 600, rejectedAt: 0 },
  call: { active: 0, window: 0, count: 0, concurrent: 16, perMinute: 3000, rejectedAt: 0 },
  upload: { active: 0, window: 0, count: 0, concurrent: 2, perMinute: 30, rejectedAt: 0 },
  visual: { active: 0, window: 0, count: 0, concurrent: 2, perMinute: 120, rejectedAt: 0 },
  // Other synced computers: a long-poll each, files, and room for a few at once.
  sync: { active: 0, window: 0, count: 0, concurrent: 12, perMinute: 6000, rejectedAt: 0 },
};
type Kind = keyof typeof budgets;

/**
 * Calls past `concurrent` wait their turn, in order, instead of being refused: ten phones refetching four queries
 * after one change are forty calls at once, each answered in a millisecond or two (most from server/query-share.ts).
 * Only a line longer than WAITING, or a wait longer than WAIT_MS, is refused, and that is what a client is told to
 * retry later. The line is a fixed-size array, cleared as calls finish or go away.
 */
const WAITING = 512;
const WAIT_MS = 15_000;
const lines: Record<Kind, Array<() => void>> = { export: [], mcp: [], call: [], upload: [], visual: [], sync: [] };

/** Let go of a slot; `shared` gives back its place in the minute's budget, for a call answered without running anything. */
export type Release = (outcome?: { shared?: boolean }) => void;

function opened(kind: Kind): Release {
  const state = budgets[kind];
  state.active++; state.count++;
  const window = state.window;
  let released = false;
  return (outcome) => {
    if (released) return;
    released = true;
    state.active--;
    if (outcome?.shared && state.window === window && state.count > 0) state.count--;
    lines[kind].shift()?.();
  };
}

function minuteSpent(kind: Kind): boolean {
  const state = budgets[kind];
  const now = Date.now();
  if (now < state.window || now - state.window >= 60_000) { state.window = now; state.count = 0; }
  return state.count >= state.perMinute;
}

/** Hold admission until the entire handler finishes, not just until its body is buffered. */
export function requestSlot(kind: Kind): Release | null {
  const state = budgets[kind];
  if (minuteSpent(kind) || state.active >= state.concurrent || lines[kind].length) return null;
  return opened(kind);
}

/** requestSlot, waiting in line for a place when every one is taken; null when the line is full or the wait too long. */
export async function requestSlotInLine(kind: Kind, signal?: AbortSignal): Promise<Release | null> {
  const now = requestSlot(kind);
  if (now || minuteSpent(kind) || lines[kind].length >= WAITING || signal?.aborted) return now;
  return await new Promise<Release | null>((resolve) => {
    const line = lines[kind];
    const leave = (granted: Release | null) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", gone);
      const at = line.indexOf(turn);
      if (at >= 0) line.splice(at, 1);
      resolve(granted);
    };
    const turn = () => {
      if (minuteSpent(kind)) { leave(null); lines[kind].shift()?.(); return; }
      leave(opened(kind));
    };
    const gone = () => leave(null);
    const timer = setTimeout(gone, WAIT_MS);
    signal?.addEventListener("abort", gone, { once: true });
    line.push(turn);
  });
}

export function busyResponse(kind: Kind = "call") {
  const state = budgets[kind];
  const rateLimited = state.count >= state.perMinute;
  const retryAfter = rateLimited ? Math.max(1, Math.ceil((state.window + 60_000 - Date.now()) / 1000)) : 1;
  if (Date.now() - state.rejectedAt >= 5_000) {
    state.rejectedAt = Date.now();
    console.warn(`[perry] request admission ${kind}: ${rateLimited ? "minute" : "concurrent"} limit; active=${state.active}, count=${state.count}, retryAfter=${retryAfter}s.`);
  }
  return Response.json({ error: "Perry is handling too many requests. Try again shortly." }, { status: 429, headers: { "Retry-After": String(retryAfter), "X-Perry-Admission": rateLimited ? "minute" : "concurrent" } });
}

/** Bearer authentication still applies; browser cross-origin writes are refused as defense in depth. */
export function requestOriginAllowed(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const supplied = new URL(origin);
    // Next constructs request.url with its internal listening hostname. Host
    // retains the authority the browser actually reached (including its port).
    const host = request.headers.get("host") ?? new URL(request.url).host;
    return ["http:", "https:"].includes(supplied.protocol) && supplied.host === host;
  } catch { return false; }
}

/** Enforce size while streaming, even when Content-Length is missing or inaccurate. */
export async function requestBytes(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  request.signal.throwIfAborted();
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (!Number.isFinite(declared) || declared < 0) throw new RequestLimitError("Invalid Content-Length.", 400);
  if (declared > maxBytes) throw new RequestLimitError("This request is too large.");
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  let failure: unknown;
  const stop = (reason: unknown) => {
    if (failure !== undefined) return;
    failure = reason;
    void reader.cancel(reason).catch(() => {});
  };
  const abort = () => stop(request.signal.reason);
  // JSON keeps its 30s cap; large uploads allow roughly 2 Mbit/s plus startup.
  const deadline = 30_000 + Math.ceil(Math.max(0, maxBytes - 2 * 1024 * 1024) / (256 * 1024)) * 1000;
  const timer = setTimeout(() => stop(new RequestLimitError("Reading the request timed out.", 408)), deadline);
  request.signal.addEventListener("abort", abort, { once: true });
  let buffer = new Uint8Array(Math.min(maxBytes, Math.max(1024, declared)));
  let size = 0;
  let ended = false;
  try {
    if (request.signal.aborted) abort();
    while (true) {
      if (failure !== undefined) throw failure;
      const { value, done } = await reader.read();
      if (failure !== undefined) throw failure;
      if (done) { ended = true; return buffer.subarray(0, size); }
      if (size + value.byteLength > maxBytes) throw new RequestLimitError("This request is too large.");
      if (size + value.byteLength > buffer.byteLength) {
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(size + value.byteLength, buffer.byteLength * 2)));
        grown.set(buffer); buffer = grown;
      }
      buffer.set(value, size); size += value.byteLength;
    }
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
