import { readsChanged } from "../lib/notes-read-dependencies";
import { dashboardVersion, dashboardVersionDiffers } from "../lib/dashboard-version";
import { CHAT_PAGE_SIZE, isChatHistory, isChatPayload, retainedChatBytes, RECENT_CHAT_BYTES, RECENT_CHAT_LIMIT, RECENT_CHAT_TTL } from "./recent-chat";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";

/**
 * Talks to Perry's backend (server/, under /api/backend) from anywhere: the
 * dashboard in a browser, the runner and the CLI. Calls are plain POSTs; live
 * queries re-run when a change event names a table they read, which is how
 * `useQuery` stays current without Convex.
 *
 * The change stream is read with fetch rather than EventSource, so the same
 * code runs in browsers, Node and Bun. The server only opens it to the owner
 * (app/api/backend/events): the dashboard by its session cookie, anything else
 * by the key or token given as `key` or to `authorize`.
 */

type AnyFunction = FunctionReference<"query" | "mutation" | "action", "public" | "internal">;
type Listener = () => void;

export class BackendError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs?: number, readonly admission = false) {
    super(message);
  }
}

export class DashboardVersionError extends BackendError {}

const retryableReadError = (error: unknown): error is BackendError => error instanceof BackendError
  && [500, 502, 503, 504].includes(error.status) && !/dashboard key|DASHBOARD_KEY/i.test(error.message);

/**
 * Perry answered with success, but the answer broke off or never came (the connection dropped after the
 * headers): the connection was lost, not the call refused. A read is asked again; a write's outcome is unknown.
 */
export class ConnectionLostError extends Error {
  constructor(readonly cause: unknown) {
    super("The connection to Perry dropped before its answer arrived.");
    this.name = "ConnectionLostError";
  }
}

/** The server may have committed a write whose acknowledgement never arrived. */
export class WriteOutcomeUnknownError extends BackendError {
  readonly outcome = "unknown";
  constructor(readonly cause: unknown) {
    super("Perry could not confirm this change. It may have been saved. Check the current state before trying again.", 504);
    this.name = "WriteOutcomeUnknownError";
  }
}

type Subscription = {
  name: string;
  args: unknown;
  value?: unknown;
  error?: Error;
  reads: string[] | null;
  loaded: boolean;
  listeners: Set<Listener>;
  /** The listeners among them that only keep it ready (subscribe's `background`): it is asked again after the others. */
  background?: Set<Listener>;
  inFlight: Promise<void> | null;
  controller?: AbortController;
  retry?: ReturnType<typeof setTimeout>;
  retryDelay?: number;
  serverFailures?: number;
  retryAt?: number;
  again: boolean;
  idleAt?: number;
  expiry?: ReturnType<typeof setTimeout>;
  revision: number;
  /** The client's `unshownGeneration` when the answer held was asked for: from before it moved, it is not kept unshown. */
  generation?: number;
  /** The last ask did not reach the server: a screen that takes it up from the background asks again. */
  missed?: boolean;
  /** A change touched it while the page was hidden, and no answer has come since (hiddenDue): not current. */
  deferred?: boolean;
  /** Answered since a listener took it up, not kept from when the last one left (isCurrent). */
  current?: boolean;
  retainedBytes?: number;
  /** A value shown before the server confirms it (withOptimisticUpdate). */
  override?: { value: unknown };
  /** The server's id for this answer and its JSON text, so the next fetch can be sent only what changed (server/query-share.ts). */
  etag?: string;
  text?: string;
  /** When the server read this answer, by its own clock; with `serverOffset`, how old it is. */
  at?: number;
  optimisticBase?: { value: unknown };
};

type OptimisticUpdate = {
  update: (store: ReturnType<BackendClient["optimisticStore"]>) => void;
  queries: Set<Subscription>;
  pending: boolean;
};

/** The parts of fetch the client uses, so a runtime whose own fetch cannot stream (React Native) can pass one that does. */
export type BackendFetch = (url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  Promise<Pick<Response, "ok" | "status" | "headers" | "json" | "body">>;

/**
 * AbortSignal.any that can be let go. React Native's keeps a listener on every
 * source until one aborts, so each call would leave one on the client's lifetime.
 */
function anySignal(sources: AbortSignal[]) {
  const controller = new AbortController();
  const listening: (() => void)[] = [];
  const release = () => { for (const stop of listening.splice(0)) stop(); };
  for (const source of sources) {
    const abort = () => { release(); controller.abort(source.reason); };
    if (source.aborted) { abort(); break; }
    source.addEventListener("abort", abort);
    listening.push(() => source.removeEventListener("abort", abort));
  }
  return { signal: controller.signal, release };
}

/**
 * How long a query nobody shows keeps its last answer: going back to a screen within it shows that answer at once
 * while it is asked again (stale-while-revalidate). Nothing is fetched for it meanwhile.
 */
const IDLE_QUERY_TTL = 60_000;
const IDLE_QUERY_LIMIT = 64;
// Budget for ordinary inactive answers, separate from the short-lived transcript budget.
const IDLE_QUERY_BYTES = 8 * 1024 * 1024;
/** `keepShown`: how often a read may meet a gateway's error while the change stream is open before it fails; about half a minute. */
const AWAY_TRIES = 10;

/** A change asks again the queries kept only in the background this long after it, or after their last round. */
const BACKGROUND_PAUSE_MS = 2_000;

/**
 * The server writes a comment on the change stream every 15 s (app/api/backend/events). This long without a byte, the
 * connection is taken for dead and opened again: a computer that slept, a proxy that stalled, a network that changed
 * under it all leave a stream that never fails, only goes quiet, and the page stale with it (pingdotgg/t3code#48468).
 */
const STREAM_SILENCE_MS = 35_000;
/** How often that silence is looked at, by the wall clock, which goes on while a computer sleeps. */
const STREAM_CHECK_MS = 5_000;
/**
 * Silent longer than one keep-alive and a margin: after the clock jumped (the computer slept) or when the page comes
 * back into view, the stream is opened again at once rather than waited on to the full silence.
 */
const STREAM_STALE_MS = 20_000;
/** A gap between two silence checks this much longer than asked for means the clock jumped. */
const CLOCK_JUMP_MS = 10_000;
/** Maximum time to keep a single chat live while navigating to it. */
const CHAT_PREFETCH_HOLD_MS = 5_000;

/**
 * Kept current while the page is hidden. Everything else a change touches waits until the page is shown again, so a
 * tab in the background asks Perry nothing while replies stream (pingdotgg/t3code#49750, #9052). The pet's ask to open
 * a page is claimed by a hidden tab when no tab is in view (components/dashboard/shell.tsx).
 */
const HIDDEN_LIVE = new Set(["pet:openRequest", "screen:pending"]);

/** The key a list's item keeps from one answer to the next, when it has one. */
function itemKey(item: unknown): string | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const id = (item as { _id?: unknown; id?: unknown })._id ?? (item as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}

/**
 * `next`, with every part that says the same as in `previous` replaced by the previous object, so a screen's memoized
 * rows skip what did not change. A list's items are matched by their id where they have one, so a row that moved keeps
 * its object too; the whole of `previous` comes back when nothing in it changed (pingdotgg/t3code#20392). Answers are
 * plain JSON, so plain objects and arrays are all there is to walk.
 */
export function reuseUnchanged<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next) || typeof previous !== "object" || typeof next !== "object" || previous === null || next === null
    || Array.isArray(previous) !== Array.isArray(next)) return next;
  if (Array.isArray(next)) {
    const before = previous as unknown[];
    let byKey: Map<string, unknown> | undefined;
    for (const item of before) {
      const key = itemKey(item);
      if (key !== undefined) (byKey ??= new Map()).set(key, item);
    }
    let same = before.length === next.length;
    const merged = next.map((item, index) => {
      const key = byKey && itemKey(item);
      const reused = reuseUnchanged(key !== undefined && byKey!.has(key) ? byKey!.get(key) : before[index], item);
      if (reused !== before[index]) same = false;
      return reused;
    });
    return (same ? before : merged) as T;
  }
  const before = previous as Record<string, unknown>;
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(before).length;
  const merged = keys.map((key): [string, unknown] => {
    const value = (next as Record<string, unknown>)[key];
    const had = Object.hasOwn(before, key);
    const reused = had ? reuseUnchanged(before[key], value) : value;
    if (!had || reused !== before[key]) same = false;
    return [key, reused];
  });
  // fromEntries, not assignment: a key named "__proto__" in an answer stays a key.
  return (same ? before : Object.fromEntries(merged)) as T;
}


export const functionName = (ref: AnyFunction | string) => typeof ref === "string" ? ref : getFunctionName(ref);
const keyOf = (name: string, args: unknown) => `${name}\u0000${JSON.stringify(args ?? {})}`;

/** A wait before asking again, spread out so many devices told to wait the same time don't all come back at once. */
const jittered = (ms: number) => Math.round(ms * (0.5 + Math.random()));

/** The server's update did not fit the answer this device holds; the whole answer is asked for instead. */
class PatchMismatch extends Error { override name = "PatchMismatch"; }

/** The answer's JSON text, from the text the client holds and the server's `[keep, middle, end]` (server/query-share.ts). */
function patched(held: string, patch: unknown): { text: string; value: unknown } {
  const [keep, middle, end] = Array.isArray(patch) ? patch as unknown[] : [];
  if (typeof keep !== "number" || typeof end !== "number" || !Number.isSafeInteger(keep) || !Number.isSafeInteger(end) || keep < 0 || end < 0
    || keep + end > held.length || typeof middle !== "string") throw new PatchMismatch("The update does not fit what this device holds.");
  const text = held.slice(0, keep) + middle + held.slice(held.length - end);
  try { return { text, value: JSON.parse(text) }; }
  catch { throw new PatchMismatch("The update does not fit what this device holds."); }
}

type Answer<T> = { value: T; reads?: string[]; writes?: string[]; etag?: string; text?: string; same?: boolean; at?: number; now?: number };

export class BackendClient {
  private subscriptions = new Map<string, Subscription>();
  private optimisticUpdates = new Set<OptimisticUpdate>();
  private stream: AbortController | null = null;
  private closed = false;
  private readonly lifetime = new AbortController();
  private readonly base: string;
  private readonly adminKey?: string;
  private readonly fetcher: BackendFetch;
  /** How long a query nobody shows keeps its last answer, and how many such queries are kept at most (oldest go first). */
  private readonly idleTtl: number;
  private readonly idleLimit: number;
  private readonly keepShown: boolean;
  /** What the change stream is opened with; the dashboard needs none, its cookie goes along. */
  private streamKey?: string;
  private activeQueries = 0;
  private queryWaiters = new Map<Subscription, () => void>();
  /** Background queries a change left to ask again, and the round that asks them (askInBackground). */
  private backgroundDue = new Set<Subscription>();
  private backgroundTimer?: ReturnType<typeof setTimeout>;
  private backgroundRunning = false;
  private refreshPending?: { due: Map<Subscription, number>; promise: Promise<unknown>; resolve: (value: unknown) => void; timer?: ReturnType<typeof setTimeout> };
  /** Live queries a change left to ask again while the page was hidden (HIDDEN_LIVE): asked when it is shown again. */
  private hiddenDue = new Set<Subscription>();
  /** Stops listening for the page being shown or hidden; set once a query is live in a browser, run on close. */
  private stopWatchingVisibility?: () => void;
  /** While the change stream is open or waiting to be: opens it again now if it has gone quiet, and says whether it did. */
  private reviveStaleStream?: () => boolean;
  /** A hovered chat's state, held a moment for the click (prefetchChat): one chat at a time. */
  private chatHold?: { key: string; id: string; opening: boolean; stop: () => void; timer: ReturnType<typeof setTimeout> };
  /** Lets pagination discard its load-more fallback on redaction/session changes. */
  chatCacheGeneration = 0;
  /**
   * Moves on whenever what no screen shows is let go of for what the vault may now hide (a vault change, a lock, the
   * change stream back after missing changes): anything kept beside the client from its answers goes with it.
   */
  unshownGeneration = 0;
  /**
   * How often that was for a vault change or the change stream back, when reads made ready ahead are worth asking
   * again (useDropped). Not for a refused call or a lock: asked again, a refused read would go round and round.
   */
  private dropped = 0;
  private droppedListeners = new Set<Listener>();
  droppedSnapshot = () => this.dropped;
  subscribeDropped = (listener: Listener) => {
    this.droppedListeners.add(listener);
    return () => { this.droppedListeners.delete(listener); };
  };
  /** Called when the change stream connects or drops: once for each change, not for every failed retry. */
  onConnection?: (connected: boolean) => void;
  private petStream = false;
  private connection: "connecting" | "connected" | "disconnected" = "connecting";
  private connectionListeners = new Set<Listener>();
  /** The server's clock minus this one's, from the last answer that said (`now`); 0 until then. */
  serverOffset = 0;

  connectionSnapshot = () => this.connection;
  subscribeConnection = (listener: Listener) => {
    this.connectionListeners.add(listener);
    this.connect();
    return () => { this.connectionListeners.delete(listener); };
  };

  private setConnection(connected: boolean) {
    if (!connected) this.discardIdleHistory();
    const next = connected ? "connected" : "disconnected";
    const changed = this.connection !== next;
    this.connection = next;
    if (changed) this.onConnection?.(connected);
    for (const listener of this.connectionListeners) listener();
  }
  /** Browser analytics receives only the operation name, outcome and duration. */
  onOperation?: (name: string, kind: "mutation" | "action", success: boolean, durationMs: number) => void;

  /**
   * `idle`: how long a query nobody shows keeps its last answer (IDLE_QUERY_TTL by default) and how many are kept at
   * most, for a client whose screens come and go more than a page's do (the phone app). Chat payloads keep their own
   * rules (recent-chat.ts).
   * `keepShown`: while a gateway in front of Perry answers for it (502, 503, 504), a live query keeps what it shows,
   * if anything yet, and goes on asking, rather than failing after three: the phone app says by itself that Perry is away.
   */
  constructor(base = "", options: { adminKey?: string; key?: string; fetch?: BackendFetch; idle?: { ttlMs: number; limit: number }; keepShown?: boolean } = {}) {
    this.base = base.replace(/\/+$/, "");
    this.idleTtl = options.idle?.ttlMs ?? IDLE_QUERY_TTL;
    this.idleLimit = options.idle?.limit ?? IDLE_QUERY_LIMIT;
    this.keepShown = options.keepShown ?? false;
    this.adminKey = options.adminKey;
    this.streamKey = options.key ?? options.adminKey;
    // The global one is looked up on each request, as before.
    this.fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  }

  /** The key or token to open the change stream with, learned or dropped after construction. */
  authorize(key?: string, options: { pet?: boolean } = {}) {
    const pet = Boolean(options.pet && key);
    if (key === this.streamKey && pet === this.petStream) return;
    this.streamKey = key;
    // The desktop pet's page says so on its stream: the server counts a pet running while one is open (events/route.ts).
    this.petStream = pet;
    if (!this.stream) return;
    this.suspend();
    this.resume();
  }

  /** A path this server answers on, e.g. an upload or storage address the backend gave out. */
  resolve(path: string): string {
    return /^https?:\/\//.test(path) ? path : `${this.base}${path}`;
  }

  /**
   * One call. `have` is the answer this device holds for the same query; the server may then answer `same` (the value
   * returned is undefined) or only what changed, which is applied to `have.text` here. Older servers ignore it.
   */
  async call<T = unknown>(ref: AnyFunction | string, args: unknown = {}, options: { signal?: AbortSignal; timeoutMs?: number; have?: { etag: string; text: string } } = {}): Promise<Answer<T>> {
    if (this.closed) throw new BackendError("This backend connection is closed.", 499);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new DOMException("The backend request timed out.", "TimeoutError")), options.timeoutMs ?? 30_000);
    const { signal, release } = anySignal([this.lifetime.signal, deadline.signal, ...(options.signal ? [options.signal] : [])]);
    try {
      const response = await this.fetcher(this.resolve(this.adminKey ? "/api/backend/admin" : "/api/backend/call"), {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.adminKey ? { "x-perry-key": this.adminKey } : {}) },
        body: JSON.stringify({ path: functionName(ref), args: args ?? {}, ...(options.have ? { have: options.have.etag } : {}) }),
        signal,
      });
      const body = await response.json().catch((error: unknown) => {
        signal.throwIfAborted();
        if (response.ok) throw new ConnectionLostError(error);
        return { error: `The server answered ${response.status}.` };
      }) as { value?: T; reads?: string[]; writes?: string[]; error?: string; etag?: string; same?: boolean; patch?: [number, string, number]; at?: number; now?: number };
      if (!response.ok || body.error) {
        if (typeof window !== "undefined" && (response.status === 400 || response.status === 404)
          && dashboardVersionDiffers(dashboardVersion(), response.headers.get("x-perry-dashboard-version"))) {
          throw new DashboardVersionError("Perry has been updated. Reload this tab to use the current dashboard.", response.status);
        }
        const retryAfter = response.headers.get("retry-after");
        const retryMs = retryAfter ? /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now() : NaN;
        const error = new BackendError(body.error ?? `The server answered ${response.status}.`, response.status,
          Number.isFinite(retryMs) ? retryMs > 2_147_483_647 ? Infinity : Math.max(250, retryMs) : undefined,
          ["minute", "concurrent"].includes(response.headers.get("x-perry-admission") ?? ""));
        if (response.status === 401 || response.status === 403 || /dashboard key|DASHBOARD_KEY/i.test(error.message)) this.clearChatCache(error);
        throw error;
      }
      if (typeof body.now === "number") this.serverOffset = body.now - Date.now();
      const etag = typeof body.etag === "string" ? body.etag : undefined;
      const at = typeof body.at === "number" ? body.at : undefined;
      if (body.same && options.have) return { value: undefined as T, reads: body.reads, etag, same: true, text: options.have.text, at };
      if (body.patch && options.have) {
        const { text, value } = patched(options.have.text, body.patch);
        return { value: value as T, reads: body.reads, etag, text, at };
      }
      return { value: body.value as T, reads: body.reads, writes: body.writes, etag, at };
    } finally { clearTimeout(timer); release(); }
  }

  async query<Q extends FunctionReference<"query", any>>(ref: Q, args?: FunctionArgs<Q>): Promise<FunctionReturnType<Q>> {
    return (await this.admittedCall<FunctionReturnType<Q>>(ref as AnyFunction, args, {}, true)).value;
  }

  /**
   * A call that is asked again, after a short random wait, while Perry is too busy to take it (429): nobody is shown
   * "too many requests" for a moment's backlog, only once it lasts past the call's deadline. Reads are also asked
   * again after a server error, and `retryLost` calls (writes that carry their own request id, so running twice is
   * harmless) after the connection drops.
   */
  private async admittedCall<T>(ref: AnyFunction, args: unknown, options: { timeoutMs?: number; retryLost?: boolean }, read = false) {
    const stableArgs: unknown = JSON.parse(JSON.stringify(args ?? {}));
    const until = Date.now() + (options.timeoutMs ?? 30_000);
    // A write whose connection dropped may have been saved. Until an answer says otherwise, that is what the caller
    // hears, even when a later attempt is turned away as busy (trackedCall: WriteOutcomeUnknownError).
    let unsure: unknown;
    const fail = (error: unknown) => unsure !== undefined && error instanceof BackendError && (error.status === 429 || error.status >= 500) ? unsure : error;
    for (let attempt = 0; ; attempt++) {
      try { return await this.call<T>(ref, stableArgs, { timeoutMs: Math.max(1, until - Date.now()) }); }
      catch (error) {
        const serverRetry = read && retryableReadError(error) && attempt < 2;
        const lost = (read || options.retryLost) && !(error instanceof BackendError) && !(error instanceof Error && error.name === "TimeoutError") && !this.closed && attempt < 4;
        const busy = error instanceof BackendError && error.status === 429 && (read || error.admission);
        if (lost) {
          if (!read) unsure = error;
          const delay = jittered(250 * 2 ** attempt);
          if (Date.now() + delay >= until) throw error;
          await this.pause(delay, error);
          continue;
        }
        if (!(error instanceof BackendError) || (!serverRetry && !busy)) throw fail(error);
        // A server's own Retry-After on a failure is kept as given; a busy wait, and our own backoff, are spread out.
        const own = error.retryAfterMs ?? (serverRetry ? 500 * 2 ** attempt : Math.min(1000 * 2 ** attempt, 5_000));
        const delay = busy || error.retryAfterMs === undefined ? jittered(own) : own;
        const room = until - Date.now();
        if (this.closed || own >= room) throw fail(error);
        // Jitter may stretch the wait by at most half the time the wait as asked leaves, so the retry keeps real time.
        await this.pause(Math.min(delay, (own + room) / 2), error);
      }
    }
  }

  /** Wait `delay`, or fail with `error` once the client is closed. */
  private pause(delay: number, error: unknown) {
    return new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(timer); this.lifetime.signal.removeEventListener("abort", abort); resolve(); };
      const abort = () => { clearTimeout(timer); this.lifetime.signal.removeEventListener("abort", abort); reject(error); };
      const timer = setTimeout(done, delay);
      this.lifetime.signal.addEventListener("abort", abort, { once: true });
      if (this.lifetime.signal.aborted) abort();
    });
  }

  /**
   * Run a mutation; it settles once the live queries it changed have been
   * fetched again (up to 250 ms later, batched). `waitForQueries: false`
   * settles with its result at once and lets them refresh behind it, for a
   * caller whose next step does not read them (the runner's claim).
   *
   * `idempotent`: running it twice changes nothing more than once (it carries a request id, or sets a state rather
   * than toggling one; see SERVER-CONTRACT in convex/lib/idempotency.ts), so a dropped connection is retried instead
   * of ending in "could not confirm".
   *
   * `onWritten` is called as soon as the server has taken the write, before the queries are fetched again: for a
   * caller that must know the moment nothing is left to lose (an autosave's "Leave page?" guard).
   */
  async mutation<M extends FunctionReference<"mutation", any>>(ref: M, args?: FunctionArgs<M>, options: { waitForQueries?: boolean; idempotent?: boolean; onWritten?: () => void } = {}): Promise<FunctionReturnType<M>> {
    const result = await this.trackedCall<M>(ref, args, "mutation", options.idempotent);
    options.onWritten?.();
    const refreshed = this.refresh(result.writes);
    if (options.waitForQueries === false) refreshed.catch(() => { /* each query reports its own failure */ });
    else await refreshed;
    return result.value;
  }

  /**
   * Run an action; it settles once every live query has been fetched again, as an action's effects aren't known here.
   * `refresh: false` for one that only reads, or whose writes the change stream announces (each of its mutations'):
   * then nothing else on the page is asked again.
   */
  async action<A extends FunctionReference<"action", any>>(ref: A, args?: FunctionArgs<A>, options: { refresh?: boolean } = {}): Promise<FunctionReturnType<A>> {
    const value = (await this.trackedCall<A>(ref, args, "action")).value;
    if (options.refresh !== false) await this.refresh();
    return value;
  }

  private async trackedCall<F extends FunctionReference<"mutation" | "action", any>>(ref: F, args: unknown, kind: "mutation" | "action", retryLost = false) {
    const started = performance.now();
    let success = false;
    try {
      const result = await this.admittedCall<FunctionReturnType<F>>(ref as AnyFunction, args, { timeoutMs: kind === "action" ? 120_000 : 30_000, retryLost });
      success = true;
      return result;
    } catch (error) {
      // Writes are replayed after transport loss only when they say they are idempotent (above).
      if (!(error instanceof BackendError)) throw new WriteOutcomeUnknownError(error);
      throw error;
    } finally {
      try { this.onOperation?.(functionName(ref as AnyFunction), kind, success, Math.round(performance.now() - started)); } catch { /* an observer's error must not change the call's outcome */ }
    }
  }

  // --- Live queries ---------------------------------------------------------------

  /** Expiry timers can run late after sleep. Check just the requested entry on React's snapshot path. */
  private lookup(key: string) {
    const sub = this.subscriptions.get(key);
    if (sub?.idleAt !== undefined && Date.now() - sub.idleAt >= (isChatHistory(sub.name) ? RECENT_CHAT_TTL : this.idleTtl)) {
      clearTimeout(sub.expiry);
      this.subscriptions.delete(key);
      return undefined;
    }
    return sub;
  }

  /** The current state of a live query; subscribe() keeps it current. */
  snapshot(name: string, args: unknown): { value?: unknown; error?: Error; loaded: boolean } {
    const sub = this.lookup(keyOf(name, args));
    if (!sub) return { loaded: false };
    if (sub.override) return { value: sub.override.value, loaded: true };
    return { value: sub.value, error: sub.error, loaded: sub.loaded };
  }

  /**
   * When what a live query shows was read on the server, by this device's clock (the server's `at`, less the clock
   * difference): for "Offline — showing what Perry had at 3:04". Undefined until the server has said (older servers).
   */
  asOf(name: string, args: unknown): number | undefined {
    const at = this.subscriptions.get(keyOf(name, args))?.at;
    return at === undefined ? undefined : at - this.serverOffset;
  }

  /**
   * `background`: this listener only keeps the answer ready for a screen that may open (the phone's chats made ready
   * ahead). While nothing else listens, a change Perry reports asks it again only after a pause, one such query at a
   * time, so what is on screen is asked first; a screen that takes it up asks it again at once if it went stale.
   */
  subscribe(name: string, args: unknown, listener: Listener, options: { background?: boolean } = {}): () => void {
    if (this.closed) return () => {};
    const stableArgs: unknown = JSON.parse(JSON.stringify(args ?? {}));
    const key = keyOf(name, stableArgs);
    let sub = this.lookup(key);
    if (!sub) {
      sub = { name, args: stableArgs, reads: null, loaded: false, listeners: new Set(), inFlight: null, again: false, revision: 0 };
      this.subscriptions.set(key, sub);
    }
    const wasIdle = sub.listeners.size === 0;
    const wasBackground = !wasIdle && this.inBackground(sub);
    clearTimeout(sub.expiry);
    sub.idleAt = undefined;
    sub.listeners.add(listener);
    if (options.background) (sub.background ??= new Set()).add(listener);
    // A screen takes up a query kept only in the background, which a change has left to ask again later: now.
    const due = !options.background && wasBackground && (this.backgroundDue.delete(sub) || (sub.missed && !sub.inFlight));
    // A prefetch's listener can span lock/re-unlock. Its invalidated request
    // cannot satisfy a new subscriber, even though the subscription is active.
    if (wasIdle || due || (!sub.loaded && sub.revision > 0)) void this.fetch(sub);
    // A queued prefetch may now use the slot reserved for a visible screen.
    if (wasBackground && !options.background) this.dispatchQuery();
    this.watchVisibility();
    this.connect();
    return () => {
      sub!.listeners.delete(listener);
      sub!.background?.delete(listener);
      if (sub!.listeners.size === 0) {
        this.keepIdle(key, sub!);
      } else if (!this.closed && this.inBackground(sub!) && this.outlived(sub!)) {
        // The screen closed before its new answer came, and only the background keeps it now.
        this.empty(sub!);
        void this.fetch(sub!);
      }
    };
  }

  /** An answer from before a vault change (or a gap in the change stream): it may hold words the vault now hides. */
  private outlived(sub: Subscription) {
    return sub.loaded && !sub.error && sub.generation !== this.unshownGeneration;
  }

  /** Whether what `snapshot` gives is such an answer: shown until the new one comes, and not to be kept. */
  isOutlived(name: string, args: unknown): boolean {
    const sub = this.subscriptions.get(keyOf(name, args));
    return Boolean(sub && this.outlived(sub));
  }

  /** Nothing of its answer is left, and one on its way from before is not taken. */
  private empty(sub: Subscription) {
    this.backgroundDue.delete(sub);
    sub.revision++;
    sub.value = undefined;
    sub.etag = undefined;
    sub.text = undefined;
    sub.retainedBytes = 0;
    sub.override = undefined;
    sub.loaded = false;
    this.notify(sub);
  }

  /** Whether what `snapshot` gives was read since a screen took it up, rather than kept from before it opened. */
  isCurrent(name: string, args: unknown): boolean {
    const sub = this.subscriptions.get(keyOf(name, args));
    return Boolean(sub?.loaded && sub.current && !sub.missed && !sub.deferred && !this.backgroundDue.has(sub));
  }

  private keepIdle(key: string, sub: Subscription) {
    if (this.subscriptions.get(key) !== sub) return;
    // A change may be waiting for the next background batch when a hover ends. Don't
    // turn a transcript due for replacement into an idle copy of a deleted message.
    const keepHistory = sub.retainedBytes && !sub.inFlight && !sub.missed && !sub.deferred && !sub.again
      && !this.refreshPending?.due.has(sub) && !this.backgroundDue.has(sub);
    clearTimeout(sub.expiry);
    clearTimeout(sub.retry);
    sub.retry = undefined;
    sub.retryAt = undefined;
    sub.serverFailures = undefined;
    this.refreshPending?.due.delete(sub);
    this.backgroundDue.delete(sub);
    this.hiddenDue.delete(sub);
    sub.again = false;
    sub.current = false;
    sub.controller?.abort();
    sub.idleAt = Date.now();
    // Map insertion order is the LRU order, including visits in the same millisecond.
    this.subscriptions.delete(key);
    this.subscriptions.set(key, sub);
    // A failed snapshot would throw before a retry can mount and subscribe.
    const ttl = !sub.loaded || sub.error || this.outlived(sub) ? 0
      : isChatHistory(sub.name) ? (keepHistory ? RECENT_CHAT_TTL : 0)
      : isChatPayload(sub.name) ? 0 : this.idleTtl;
    if (!ttl) {
      if (this.subscriptions.get(key) === sub) this.subscriptions.delete(key);
      return;
    }
    sub.expiry = setTimeout(() => {
      if (sub.listeners.size === 0 && this.subscriptions.get(key) === sub) this.subscriptions.delete(key);
    }, ttl);
    this.pruneIdle(isChatHistory(sub.name));
  }

  /** Only adding an idle answer can exceed its pool's budget. Keep the most recent answers that fit. */
  private pruneIdle(history: boolean) {
    let bytes = history ? RECENT_CHAT_BYTES : IDLE_QUERY_BYTES;
    let count = history ? RECENT_CHAT_LIMIT : this.idleLimit;
    for (const [key, sub] of [...this.subscriptions].reverse()) {
      if (sub.idleAt === undefined || isChatHistory(sub.name) !== history) continue;
      const size = (sub.retainedBytes ?? 0) + key.length * 2;
      if (count <= 0 || size > bytes) {
        clearTimeout(sub.expiry);
        this.subscriptions.delete(key);
      } else {
        bytes -= size;
        count--;
      }
    }
  }

  /** Every answer no screen shows: any may hold words the vault now hides (a Board item's replies, say). */
  private discardIdle() {
    this.unshownGeneration++;
    for (const [key, sub] of this.subscriptions) {
      if (sub.listeners.size) continue;
      clearTimeout(sub.expiry);
      this.subscriptions.delete(key);
    }
  }

  private discardIdleHistory() {
    for (const [key, sub] of this.subscriptions) {
      if (!isChatHistory(sub.name) || sub.listeners.size) continue;
      clearTimeout(sub.expiry);
      this.subscriptions.delete(key);
    }
  }

  /** Keep one intended chat through navigation, so mounting the screen joins even a completed read. */
  prefetchChat(key: string, id: string, opening = false) {
    if (this.closed) return;
    if (this.chatHold?.key === key && this.chatHold.id === id) {
      if (opening) {
        this.chatHold.opening = true;
        this.dispatchQuery();
        clearTimeout(this.chatHold.timer);
        this.chatHold.timer = setTimeout(() => this.releaseChatHold(), CHAT_PREFETCH_HOLD_MS);
      }
      return;
    }
    this.releaseChatHold();
    const args = { key, id };
    const page = { ...args, paginationOpts: { numItems: CHAT_PAGE_SIZE, cursor: null } };
    const reads: [string, unknown][] = [
      ["dashboard:getChatMessages", page], ["dashboard:getChat", args], ["dashboard:getChatRuns", args],
    ];
    const stops = reads.map(([name, input]) => this.subscribe(name, input, () => {
      const result = this.snapshot(name, input);
      if (result.error || (name === "dashboard:getChat" && result.value === null)) this.releaseChatHold();
    }, { background: true }));
    this.chatHold = { key, id, opening, stop: () => { for (const stop of stops) stop(); },
      timer: setTimeout(() => this.releaseChatHold(), CHAT_PREFETCH_HOLD_MS) };
    if (opening) this.dispatchQuery();
  }

  releaseChatHold() {
    const hold = this.chatHold;
    this.chatHold = undefined;
    clearTimeout(hold?.timer);
    hold?.stop();
  }

  /** Call synchronously on lock/unlock, before another session can render. */
  clearChatCache(error?: Error) {
    this.chatCacheGeneration++;
    this.releaseChatHold();
    const optimistic = this.discardOptimisticUpdates();
    for (const [key, sub] of this.subscriptions) {
      // What only the background keeps goes too: a read asked ahead (a Board item's replies) may hold the same words.
      if (!isChatPayload(sub.name) && !this.inBackground(sub)) continue;
      this.backgroundDue.delete(sub);
      this.hiddenDue.delete(sub);
      clearTimeout(sub.expiry);
      sub.revision++;
      clearTimeout(sub.retry);
      sub.retry = undefined;
      sub.retryAt = undefined;
      sub.serverFailures = undefined;
      this.refreshPending?.due.delete(sub);
      sub.controller?.abort();
      sub.again = false;
      sub.value = undefined;
      sub.etag = undefined;
      sub.text = undefined;
      sub.retainedBytes = 0;
      sub.override = undefined;
      sub.error = error;
      sub.loaded = Boolean(error);
      if (!sub.listeners.size) this.subscriptions.delete(key);
      else this.notify(sub);
    }
    for (const sub of optimistic) if (!isChatPayload(sub.name)) this.notify(sub);
    this.discardIdle();
  }

  /** Like Convex's onUpdate: call back with every new result until unsubscribed. */
  onUpdate<Q extends FunctionReference<"query", any>>(ref: Q, args: FunctionArgs<Q>, onResult: (value: FunctionReturnType<Q>) => void, onError?: (error: Error) => void): () => void {
    const name = functionName(ref as AnyFunction);
    let last: unknown = Symbol("none");
    return this.subscribe(name, args, () => {
      const state = this.snapshot(name, args);
      if (state.error) { onError?.(state.error); return; }
      if (!state.loaded || state.value === last) return;
      last = state.value;
      onResult(state.value as FunctionReturnType<Q>);
    });
  }

  private notify(sub: Subscription) {
    for (const listener of [...sub.listeners]) listener();
  }

  /** Pick at dispatch time. Give the open transcript and chat details the first available slots
   * before sidebar badges. A speculative chat still waits behind anything visible. */
  private dispatchQuery() {
    if (this.activeQueries >= 4) return;
    let firstRead: (() => void) | undefined;
    let visible: (() => void) | undefined;
    for (const [sub, grant] of this.queryWaiters) {
      const background = this.inBackground(sub);
      if (!sub.loaded && (isChatHistory(sub.name) || sub.name === "dashboard:getChat")) {
        // A chat opened by URL still waits for its editor to mount. Keep the usual
        // background invalidation rules, but give its first reads the same priority.
        const args = sub.args as { key?: string; id?: string };
        if (!background || (this.chatHold?.opening && this.chatHold.id === args.id && this.chatHold.key === args.key)) return grant();
      }
      if (background) continue;
      if (!sub.loaded) firstRead ??= grant;
      visible ??= grant;
    }
    // Leave the last slot free for navigation even when all speculative reads stall.
    const next = firstRead ?? visible ?? (this.activeQueries < 3 ? this.queryWaiters.values().next().value : undefined);
    next?.();
  }

  /** Bound reconnect/refresh bursts while leaving admission for writes and the other clients. */
  private querySlot(sub: Subscription, signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const grant = () => {
        this.queryWaiters.delete(sub);
        signal.removeEventListener("abort", abort);
        this.activeQueries++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.activeQueries--;
          this.dispatchQuery();
        });
      };
      const abort = () => { this.queryWaiters.delete(sub); signal.removeEventListener("abort", abort); reject(signal.reason); };
      if (signal.aborted) { abort(); return; }
      this.queryWaiters.set(sub, grant);
      signal.addEventListener("abort", abort, { once: true });
      this.dispatchQuery();
    });
  }

  private fetch(sub: Subscription): Promise<void> {
    if (sub.retry && (sub.retryAt ?? 0) > Date.now()) return sub.inFlight ?? Promise.resolve();
    clearTimeout(sub.retry);
    sub.retry = undefined;
    sub.retryAt = undefined;
    if (sub.inFlight) { sub.again = true; return sub.inFlight; }
    sub.inFlight = (async () => {
      do {
        sub.again = false;
        // Asked now, so no longer left for the page being shown.
        this.hiddenDue.delete(sub);
        const revision = sub.revision;
        const controller = new AbortController();
        sub.controller = controller;
        let release: (() => void) | undefined;
        const waiting = anySignal([this.lifetime.signal, controller.signal]);
        try {
          release = await this.querySlot(sub, waiting.signal);
          if (this.closed || revision !== sub.revision || controller.signal.aborted) continue;
          // Changes received while queued are covered by this request. Only changes after dispatch need a rerun.
          sub.again = false;
          const generation = this.unshownGeneration;
          const have = sub.loaded && !sub.error && sub.etag && sub.text !== undefined ? { etag: sub.etag, text: sub.text } : undefined;
          let result: Answer<unknown>;
          try { result = await this.call(sub.name, sub.args, { signal: controller.signal, have }); }
          catch (error) {
            // An update that does not fit what is held: ask for the whole answer.
            if (!(error instanceof PatchMismatch)) throw error;
            result = await this.call(sub.name, sub.args, { signal: controller.signal });
          }
          if (revision !== sub.revision || this.closed) continue;
          const text = result.text ?? JSON.stringify(result.value);
          const changed = !sub.loaded || sub.error || text !== (sub.text ?? JSON.stringify(sub.value));
          const confirmed = !sub.current || sub.missed || sub.deferred || this.outlived(sub);
          sub.reads = result.reads ?? null;
          sub.error = undefined;
          sub.retryDelay = undefined;
          sub.serverFailures = undefined;
          sub.missed = false;
          sub.deferred = false;
          sub.current = sub.listeners.size > 0;
          sub.generation = generation;
          sub.loaded = true;
          sub.etag = result.etag;
          sub.text = result.etag ? text : undefined;
          sub.at = result.at;
          // What says the same as before keeps its objects, so only the rows that changed draw again.
          if (changed) sub.value = reuseUnchanged(sub.value, result.same ? JSON.parse(text) : result.value);
          // Reuse the wire text to estimate the decoded result and (when present) its patch base.
          const bytes = (text?.length ?? 0) * (sub.etag ? 4 : 2) + 1024;
          sub.retainedBytes = isChatHistory(sub.name) ? retainedChatBytes(sub.name, sub.args, sub.value, bytes) : bytes;
          const optimistic = this.optimisticUpdates.size ? this.replayOptimisticUpdates() : undefined;
          // The same answer as the one kept is told too: it is now the current one (isCurrent, isOutlived).
          if ((changed || confirmed) && !optimistic?.has(sub)) this.notify(sub);
        } catch (error) {
          if (revision !== sub.revision || this.closed) continue;
          if (controller.signal.aborted) continue;
          // With the change stream open Perry is there, so one read that goes on failing says so in the end.
          const streaming = this.connection === "connected";
          const away = this.keepShown && !sub.error && retryableReadError(error) && error.status !== 500 && (!streaming || (sub.serverFailures ?? 0) < AWAY_TRIES);
          if (away) sub.missed = true;
          const serverRetry = retryableReadError(error) && (away || (sub.serverFailures ?? 0) < 2);
          if ((error instanceof Error && error.name === "TimeoutError" || error instanceof ConnectionLostError || error instanceof BackendError && error.status === 429 || serverRetry) && sub.listeners.size) {
            // Spread out: ten phones told "1 s" must not all come back in the same millisecond. A failure's own
            // Retry-After is kept as the server gave it.
            const given = error instanceof BackendError ? error.retryAfterMs : undefined;
            const base = given ?? (serverRetry && !away ? 500 * 2 ** (sub.serverFailures ?? 0) : sub.retryDelay ?? 500);
            const spread = given === undefined || error instanceof BackendError && error.status === 429;
            const delay = Number.isFinite(base) && spread ? jittered(base) : base;
            if (!Number.isFinite(delay)) { sub.error = error; sub.loaded = true; this.notify(sub); break; }
            if (serverRetry && (!away || streaming)) sub.serverFailures = (sub.serverFailures ?? 0) + 1;
            sub.retryDelay = Math.min(delay * 2, away ? 4_000 : 10_000);
            sub.retryAt = Date.now() + delay;
            sub.again = false;
            sub.retry = setTimeout(() => {
              sub.retry = undefined;
              sub.retryAt = undefined;
              if (!this.closed && sub.listeners.size && this.subscriptions.get(keyOf(sub.name, sub.args)) === sub) void this.fetch(sub);
            }, delay);
            break;
          }
          // The server unreachable (restarting, say) is not the query's error: what is shown stays,
          // and the change stream fetches everything again once it reconnects.
          if (!(error instanceof BackendError)) { sub.missed = true; break; }
          // A catch-up read queued while the stream opened cannot make an unknown
          // function exist. Preserve queued changes for errors a concurrent write can fix.
          if (error.status === 404) sub.again = false;
          sub.error = error;
          sub.loaded = true;
          this.notify(sub);
        } finally { release?.(); waiting.release(); if (sub.controller === controller) sub.controller = undefined; }
      } while (sub.again);
      sub.inFlight = null;
      if (!sub.listeners.size && this.subscriptions.get(keyOf(sub.name, sub.args)) === sub) this.keepIdle(keyOf(sub.name, sub.args), sub);
    })();
    return sub.inFlight;
  }

  /**
   * Ask now the live queries that have no answer and none on its way: those a fetch that could not leave yet turned
   * away (the phone's, until its server is known: mobile/src/perry/server.ts, perryFetch). The change stream's own
   * refresh comes once it opens; this does not wait for it.
   */
  askUnanswered() {
    if (this.closed) return;
    for (const sub of this.subscriptions.values()) if (sub.listeners.size && !sub.loaded && !sub.inFlight && !sub.retry) void this.fetch(sub);
  }

  /** Only background listeners keep it (subscribe's `background`). */
  private inBackground(sub: Subscription) {
    return sub.listeners.size > 0 && sub.background !== undefined && sub.background.size === sub.listeners.size;
  }

  /** Ask these again after BACKGROUND_PAUSE_MS, one at a time, and again only that long after the last round ended. */
  private askInBackground(subs: Subscription[]) {
    for (const sub of subs) this.backgroundDue.add(sub);
    if (this.backgroundTimer || this.backgroundRunning || this.closed) return;
    this.backgroundTimer = setTimeout(() => {
      this.backgroundTimer = undefined;
      this.backgroundRunning = true;
      void (async () => {
        try {
          // Those due when the round began: what changes meanwhile waits for the next round, after the pause.
          for (const sub of [...this.backgroundDue]) {
            if (this.closed) break;
            // Gone already: a screen asked for it at once (subscribe), or it closed.
            if (!this.backgroundDue.delete(sub)) continue;
            if (!this.inBackground(sub) || this.subscriptions.get(keyOf(sub.name, sub.args)) !== sub) continue;
            await this.fetch(sub).catch(() => { /* each query keeps its own failure */ });
          }
        } finally {
          this.backgroundRunning = false;
          if (this.backgroundDue.size) this.askInBackground([]);
        }
      })();
    }, BACKGROUND_PAUSE_MS);
  }

  /**
   * Re-run the live queries that read any of these tables; all of them when not known. `reopened`: the change stream
   * has just opened again, after a time it heard nothing, so a vault change may have gone by unheard. `heard`: the
   * change stream told of it, not a write of this page's own: while the page is hidden, what it touched waits.
   */
  refresh(tables?: string[], reopened = false, heard = false, pushed?: Subscription): Promise<unknown> {
    // A mutation that wrote nothing (the dashboard's timezone, unchanged, on every page load) changed no answer.
    // Asking again would fetch every query still loading a second time once its first answer came.
    if (tables?.length === 0) return Promise.resolve();
    const wanted = tables ? new Set(tables) : null;
    // Inactive history is disposable. A write/reconnect must not resurrect a deleted,
    // rewound or newly redacted message; active ordinary updates keep their paint.
    const sensitive = wanted?.has("vault") || wanted?.has("secrets");
    const optimistic = sensitive ? this.discardOptimisticUpdates() : [];
    if (sensitive) this.chatCacheGeneration++;
    // What no screen shows is let go of, and what only the background keeps (chats made ready, reads asked ahead) is
    // emptied and asked again: any of it may hold words the vault now hides. What a screen shows stays until its
    // new answer comes, as before.
    if (sensitive || reopened) this.discardIdle();
    const scrubbed = (sub: Subscription) => (sensitive && isChatPayload(sub.name)) || ((sensitive || reopened) && this.inBackground(sub));
    for (const [key, sub] of this.subscriptions) {
      if (!(isChatHistory(sub.name) || scrubbed(sub)) || (wanted && sub.reads !== null && !readsChanged(sub.reads, wanted) && !sensitive)) continue;
      if (!sub.listeners.size) {
        clearTimeout(sub.expiry);
        this.subscriptions.delete(key);
      } else if (sensitive || scrubbed(sub)) {
        this.empty(sub);
      }
    }
    for (const sub of optimistic) if (!isChatPayload(sub.name)) this.notify(sub);
    if (this.closed) return Promise.resolve();
    if (sensitive || reopened) {
      this.dropped++;
      for (const listener of [...this.droppedListeners]) listener();
    }
    // A vault change asks every live query again: Perry hides the saved value wherever it may show.
    let changed = [...this.subscriptions.values()].filter(sub => sub !== pushed && sub.listeners.size > 0
      && (!wanted || sub.reads === null || readsChanged(sub.reads, wanted) || sensitive));
    // A hidden page's queries wait to be shown (askHiddenDue); a write of its own is still asked at once, so the write
    // settles showing itself (mutation), and what HIDDEN_LIVE names goes on. A vault change does not wait: what it
    // now hides must be gone before the page is seen again.
    if (heard && !sensitive && this.hidden()) {
      changed = changed.filter((sub) => {
        if (HIDDEN_LIVE.has(sub.name)) return true;
        this.backgroundDue.delete(sub);
        this.hiddenDue.add(sub);
        sub.deferred = true;
        return false;
      });
    }
    // A pet click is a navigation request. Let the dashboard claim it without
    // waiting for the ordinary write batch, even if the dashboard is hidden.
    if (heard && wanted?.has("petOpen")) {
      const requests = changed.filter(sub => sub.name === "pet:openRequest");
      if (requests.length) return Promise.all([
        this.ask(requests, scrubbed, true),
        this.ask(changed.filter(sub => sub.name !== "pet:openRequest"), scrubbed, reopened),
      ]);
    }
    return this.ask(changed, scrubbed, reopened);
  }

  /** The page is hidden in a browser: not the phone app, the runner or a script, which have no document. */
  private hidden() {
    return typeof document !== "undefined" && document.visibilityState === "hidden";
  }

  /**
   * Listen for the page being shown again, once a query is live in a browser. On the way back, a change stream gone
   * quiet meanwhile is opened again, which asks everything; otherwise what changed while hidden is asked now.
   */
  private watchVisibility() {
    if (this.stopWatchingVisibility || this.closed || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
    const shown = () => {
      if (document.visibilityState !== "visible" || this.closed) return;
      if (!this.reviveStaleStream?.()) this.askHiddenDue();
    };
    document.addEventListener("visibilitychange", shown);
    this.stopWatchingVisibility = () => document.removeEventListener("visibilitychange", shown);
  }

  /** What changed while the page was hidden, asked now that it is shown. */
  private askHiddenDue() {
    if (!this.hiddenDue.size || this.closed) return;
    const due = [...this.hiddenDue].filter((sub) => sub.listeners.size > 0 && this.subscriptions.get(keyOf(sub.name, sub.args)) === sub);
    this.hiddenDue.clear();
    void this.ask(due, () => false, true);
  }

  /** Ask these again: what a screen shows together after a moment (batched), what only the background keeps later. */
  private ask(changed: Subscription[], scrubbed: (sub: Subscription) => boolean, immediate = false): Promise<unknown> {
    // Kept only in the background: asked again later, unless emptied above, which is asked now, after what is on screen.
    const later = changed.filter((sub) => this.inBackground(sub) && !scrubbed(sub));
    if (later.length) this.askInBackground(later);
    const now = changed.filter((sub) => !later.includes(sub));
    const due = [...now.filter((sub) => !this.inBackground(sub)), ...now.filter((sub) => this.inBackground(sub))];
    if (!due.length) return Promise.resolve();
    // A reconnect or a tab becoming visible is already one batch. Start now so queued first reads cover
    // the gap, instead of sending a second wave after those reads have left.
    if (immediate && !this.refreshPending) return Promise.all(due.map(sub => this.fetch(sub)));
    if (this.refreshPending) {
      const pending = this.refreshPending;
      for (const sub of due) pending.due.set(sub, sub.revision);
      // Flush the combined batch, so the original write still waits for the same reads.
      if (immediate) { clearTimeout(pending.timer); this.flushRefresh(); }
      return pending.promise;
    }
    let resolve!: (value: unknown) => void;
    const promise = new Promise<unknown>(done => { resolve = done; });
    const pending = { due: new Map(due.map(sub => [sub, sub.revision])), promise, resolve, timer: undefined as ReturnType<typeof setTimeout> | undefined };
    this.refreshPending = pending;
    pending.timer = setTimeout(() => this.flushRefresh(), 250);
    return promise;
  }

  private flushRefresh() {
    const pending = this.refreshPending;
    if (!pending) return;
    this.refreshPending = undefined;
    const due = [...pending.due].filter(([sub, revision]) => sub.listeners.size > 0 && sub.revision === revision
      && this.subscriptions.get(keyOf(sub.name, sub.args)) === sub);
    pending.resolve(Promise.all(due.map(([sub]) => this.fetch(sub))));
  }

  /** Overlapping writes replay against one frozen query value until that query's batch settles. */
  beginOptimisticUpdate(update: OptimisticUpdate["update"]) {
    const operation: OptimisticUpdate = { update, queries: new Set(), pending: true };
    this.optimisticUpdates.add(operation);
    try { this.replayOptimisticUpdates(); }
    catch (error) { this.optimisticUpdates.delete(operation); this.replayOptimisticUpdates(); throw error; }
    return (succeeded: boolean) => {
      operation.pending = false;
      if (!succeeded) this.optimisticUpdates.delete(operation);
      this.replayOptimisticUpdates();
    };
  }

  optimisticStore(operation: OptimisticUpdate) {
    return {
      getQuery: <Q extends FunctionReference<"query", any>>(ref: Q, args: FunctionArgs<Q>): FunctionReturnType<Q> | undefined =>
        this.snapshot(functionName(ref as AnyFunction), args).value as FunctionReturnType<Q> | undefined,
      setQuery: <Q extends FunctionReference<"query", any>>(ref: Q, args: FunctionArgs<Q>, value: FunctionReturnType<Q> | undefined) => {
        const sub = this.subscriptions.get(keyOf(functionName(ref as AnyFunction), args));
        if (!sub || (!operation.pending && !sub.optimisticBase)) return;
        sub.optimisticBase ??= { value: sub.value };
        sub.override = { value };
        operation.queries.add(sub);
      },
    };
  }

  private replayOptimisticUpdates() {
    const before = new Map([...this.subscriptions.values()].map(sub => [sub, {
      value: sub.override ? sub.override.value : sub.value,
      loaded: sub.override ? true : sub.loaded,
      error: sub.override ? undefined : sub.error,
      override: sub.override,
    }]));
    const touched = new Set<Subscription>();
    for (const sub of this.subscriptions.values()) {
      if (!sub.optimisticBase) continue;
      touched.add(sub);
      const pending = [...this.optimisticUpdates].some(operation => operation.pending && operation.queries.has(sub));
      if (pending) sub.override = { value: sub.optimisticBase.value };
      else { delete sub.optimisticBase; delete sub.override; }
    }
    for (const operation of this.optimisticUpdates) {
      if (!operation.pending && ![...operation.queries].some(sub => sub.optimisticBase && this.subscriptions.get(keyOf(sub.name, sub.args)) === sub)) {
        this.optimisticUpdates.delete(operation);
        continue;
      }
      operation.update(this.optimisticStore(operation));
      for (const sub of operation.queries) if (this.subscriptions.get(keyOf(sub.name, sub.args)) === sub) touched.add(sub);
    }
    const changed = new Set<Subscription>();
    for (const sub of touched) {
      const previous = before.get(sub)!;
      const value = sub.override ? sub.override.value : sub.value;
      if (previous.loaded === (sub.override ? true : sub.loaded) && previous.error === (sub.override ? undefined : sub.error)
        && JSON.stringify(previous.value) === JSON.stringify(value)) {
        if (sub.override) sub.override = previous.override ?? { value: previous.value };
      } else changed.add(sub);
    }
    for (const sub of changed) this.notify(sub);
    return touched;
  }

  private discardOptimisticUpdates() {
    this.optimisticUpdates.clear();
    const changed: Subscription[] = [];
    for (const sub of this.subscriptions.values()) {
      if (!sub.optimisticBase) continue;
      delete sub.optimisticBase;
      delete sub.override;
      changed.push(sub);
    }
    return changed;
  }

  /** A pet stream carries the result of its own screen:pending subscription.
   * Keep the query live for reconnects, permission changes and older servers. */
  private change(data: string) {
    const { tables, desktop } = JSON.parse(data) as { tables: string[]; desktop?: { value: string | null; reads: string[] } };
    if (this.petStream && desktop && (desktop.value === null || typeof desktop.value === "string")) {
      const sub = this.subscriptions.get(keyOf("screen:pending", { key: this.streamKey }));
      if (sub?.listeners.size && sub.loaded && !sub.error) {
        // A slow fallback response must never withdraw a newer pushed request.
        sub.revision++;
        sub.controller?.abort();
        sub.again = false;
        sub.etag = sub.text = undefined;
        if (sub.value !== desktop.value) {
          sub.value = desktop.value;
          this.notify(sub);
        }
        // Keep watching the tables that can revoke this request even when
        // the previous query found an empty queue.
        sub.reads = desktop.reads;
        return this.refresh(tables, false, true, sub);
      }
    }
    return this.refresh(tables, false, true);
  }

  // --- The change stream --------------------------------------------------------------

  private connect() {
    if (this.stream || this.closed) return;
    const controller = new AbortController();
    this.stream = controller;
    void (async () => {
      let delay = 1_000;
      let refused = false;
      // The browser hears first when the network goes or comes back: a stream already open can hang quietly
      // instead of failing, and a reconnect waiting out its backoff would wait for nothing.
      let attempt: AbortController | undefined;
      let wake: (() => void) | undefined;
      const offline = () => attempt?.abort();
      const online = () => { delay = 1_000; wake?.(); };
      // React Native (the phone app shares this client) has a window without its events.
      const browser = typeof window !== "undefined" && typeof window.addEventListener === "function";
      if (browser) { window.addEventListener("offline", offline); window.addEventListener("online", online); }
      // Nothing heard for STREAM_SILENCE_MS ends the attempt, whether it is still opening or reading, and so does less
      // once the clock has jumped (the computer slept). One ended so is opened again with no wait: nothing says Perry is
      // away, only that this connection is. The check goes by the wall clock, so a timer the browser holds back in a
      // hidden tab only checks later, never wrongly; bytes still arrive there as they come.
      let heard = Date.now();
      let checked = heard;
      let quick = false;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const revive = () => { quick = true; attempt?.abort(); wake?.(); };
      const check = () => {
        const now = Date.now();
        const slept = now - checked > STREAM_CHECK_MS + CLOCK_JUMP_MS;
        checked = now;
        if (now - heard > STREAM_SILENCE_MS || (slept && now - heard > STREAM_STALE_MS)) { watchdog = undefined; revive(); return; }
        watchdog = setTimeout(check, STREAM_CHECK_MS);
      };
      // The page shown again (watchVisibility): a stream quiet past a keep-alive, or waiting out a backoff, goes now.
      const reviveIfStale = () => {
        if (!wake && Date.now() - heard <= STREAM_STALE_MS) return false;
        revive();
        return true;
      };
      this.reviveStaleStream = reviveIfStale;
      try { while (!controller.signal.aborted) {
        let retryAfter = 0;
        quick = false;
        attempt = new AbortController();
        const { signal, release } = anySignal([controller.signal, attempt.signal]);
        heard = checked = Date.now();
        watchdog = setTimeout(check, STREAM_CHECK_MS);
        try {
          const response = await this.fetcher(this.resolve(this.petStream ? "/api/backend/events?pet=1" : "/api/backend/events"), { signal,
            headers: { accept: "text/event-stream", ...(this.streamKey ? { authorization: `Bearer ${this.streamKey}` } : {}) } });
          heard = Date.now();
          if (!response.ok || !response.body) {
            if (response.status === 429) retryAfter = Number(response.headers.get("retry-after")) * 1000 || 0;
            // Signed out, or the key changed: the queries are asked once, so what refused them is shown.
            if (response.status === 401 && !refused) { refused = true; void this.refresh(); }
            await response.body?.cancel();
            throw new Error(`events: ${response.status}`);
          }
          refused = false;
          this.setConnection(true);
          delay = 1_000;
          // Whatever changed while disconnected is unknown, so everything is fetched again.
          void this.refresh(undefined, true, true);
          // Decoded by hand: pipeThrough(new TextDecoderStream()) needs TransformStream, which not every runtime has.
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            heard = Date.now();
            buffer += decoder.decode(value, { stream: true });
            let end: number;
            while ((end = buffer.indexOf("\n\n")) >= 0) {
              const event = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const data = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
              if (!data) continue;
              try { void this.change(data); }
              // The server writes these itself, so one that does not parse is a bug: the page misses that refresh.
              catch (error) { console.warn("Perry: could not read a change event; the page may stay stale until the next one", error); }
            }
          }
        } catch {
          if (controller.signal.aborted) break;
        } finally { release(); clearTimeout(watchdog); watchdog = undefined; }
        this.setConnection(false);
        if (controller.signal.aborted || this.closed) break;
        // If only the stream is down, poll the pet queue at the same backoff.
        // Reuse the subscription's in-flight guard, cancellation and retry policy.
        if (this.petStream && !refused) {
          const pending = this.subscriptions.get(keyOf("screen:pending", { key: this.streamKey }));
          if (pending?.listeners.size) void this.fetch(pending);
        }
        // The next wait doubles now, so the network coming back mid-wait (online) resets it for good. A stream that
        // only went quiet (revive) is opened again at once, and leaves the backoff as it was.
        const wait = quick ? 0 : Math.max(delay, retryAfter);
        if (!quick) delay = Math.min(delay * 2, 10_000);
        await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(timer); wake = undefined; controller.signal.removeEventListener("abort", done); resolve(); };
          const timer = setTimeout(done, wait);
          wake = done;
          controller.signal.addEventListener("abort", done, { once: true });
          if (controller.signal.aborted) done();
        });
      } } finally {
        clearTimeout(watchdog);
        if (this.reviveStaleStream === reviveIfStale) this.reviveStaleStream = undefined;
        if (browser) { window.removeEventListener("offline", offline); window.removeEventListener("online", online); }
      }
    })();
  }

  /**
   * Let go of the change stream while a page is hidden in the browser's
   * back/forward cache, and pick it up again when it is shown. A cached page
   * that kept its stream would hold one of the few connections a browser
   * allows per host, and a handful of them stall every request after.
   */
  suspend() {
    this.stream?.abort();
    this.stream = null;
    this.setConnection(false);
  }

  resume() {
    if (this.closed || this.stream) return;
    if ([...this.subscriptions.values()].some((sub) => sub.listeners.size > 0)) this.connect();
  }

  close() {
    this.closed = true;
    this.lifetime.abort();
    clearTimeout(this.backgroundTimer);
    this.releaseChatHold();
    this.stopWatchingVisibility?.();
    this.stopWatchingVisibility = undefined;
    this.hiddenDue.clear();
    this.backgroundDue.clear();
    if (this.refreshPending) { clearTimeout(this.refreshPending.timer); this.refreshPending.resolve(undefined); this.refreshPending = undefined; }
    for (const sub of this.subscriptions.values()) { clearTimeout(sub.expiry); clearTimeout(sub.retry); }
    this.stream?.abort();
    this.stream = null;
    this.optimisticUpdates.clear();
    this.subscriptions.clear();
  }
}
