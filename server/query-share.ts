import { randomBytes } from "node:crypto";
import { readsChanged } from "../lib/notes-read-dependencies";
import type { Runtime } from "./runtime";

/**
 * One answer for everyone who asks the same thing at once (server/api.ts).
 *
 * After a change, every phone, desktop app and dashboard tab that shows the
 * same query asks for it within a few milliseconds of each other. The first
 * one runs it; the rest wait for that run instead of queueing their own
 * (a "flight"), and for a moment afterwards (TTL_MS) the same serialised body
 * is handed out again. A change that writes a table the result read drops it
 * at once, so nobody is ever given an answer older than a change they were
 * told about. The key is the function's name and its arguments after
 * authentication (server/devices.ts puts the owner's key in a device's
 * place), so a result is only ever shared between callers who were let in to
 * see exactly it.
 *
 * Each distinct answer also gets an id (its etag), and the last few answers
 * of each query are kept, so a client that says which one it holds (`have`)
 * is sent only what changed: nothing at all, or the middle that differs
 * between the two JSON texts. A streamed reply grows at its end, so each
 * refetch carries the new words rather than the whole reply (no O(n²) bytes).
 *
 * Everything here is bounded by entry count and bytes, and keyed by query, not
 * by revision, so the server can stay up for weeks.
 */

/** How long a result is handed out again without a change: covers a burst of devices refetching after one event. */
const TTL_MS = 1_000;
const MAX_RESULTS = 256;
const MAX_RESULT_BYTES = 8 * 1024 * 1024;
/** Earlier answers per query that a client may still hold, and the bytes all of them may take. */
const VERSIONS_PER_QUERY = 3;
const MAX_VERSION_KEYS = 512;
const MAX_VERSION_BYTES = 16 * 1024 * 1024;
/** A patch is sent only when it is smaller than the whole answer by at least this much. */
const PATCH_SAVING = 64;

/** `at`: when the answer was read from the database (epoch ms), what a client shows as "as of" while it is offline. */
export type Shared = { text: string; reads: string[]; etag: string; at: number };
type Result = Shared & { kept: number };
type Flight = { started: boolean; dirty: boolean; promise: Promise<Shared> };
type Version = { etag: string; text: string };

/** Set on the runtime itself, so every bundled copy of this module shares one cache per backend (server/live.ts). */
const SHARE = Symbol.for("perry.queryShare");
const boot = randomBytes(4).toString("hex");
let counter = 0;

export class QueryShare {
  private results = new Map<string, Result>();
  private resultBytes = 0;
  private flights = new Map<string, Flight>();
  private versions = new Map<string, Version[]>();
  private versionBytes = 0;
  /** What sharing saved since start, for the benchmark and anyone curious: runs, joins of a run, cached answers. */
  readonly stats = { runs: 0, joined: 0, cached: 0, same: 0, patched: 0 };

  constructor(runtime: Runtime) {
    runtime.events.on("change", this.changed);
  }

  /** A change was committed: results that read what it wrote go, and running queries can no longer be joined. */
  private changed = (tables: string[]) => {
    const wrote = new Set(tables);
    for (const [key, result] of this.results) if (readsChanged(result.reads, wrote)) this.dropResult(key);
    for (const [key, flight] of this.flights) {
      // Not started yet: it will run after this change and see it, so it can still be joined.
      if (!flight.started) continue;
      flight.dirty = true;
      this.flights.delete(key);
    }
  };

  /**
   * The answer for `key`, run by `execute` unless one is running or was just given. `execute` calls `started` from
   * inside its turn of the database, when what it reads can no longer change under it.
   */
  async answer(key: string, execute: (started: () => void) => Promise<{ value: unknown; reads: string[] }>): Promise<{ shared: Shared; reused: boolean }> {
    const hit = this.results.get(key);
    if (hit && performance.now() - hit.kept < TTL_MS) {
      this.stats.cached++;
      return { shared: hit, reused: true };
    }
    if (hit) this.dropResult(key);
    const running = this.flights.get(key);
    if (running) {
      this.stats.joined++;
      return { shared: await running.promise, reused: true };
    }
    const flight: Flight = { started: false, dirty: false, promise: null as unknown as Promise<Shared> };
    flight.promise = (async () => {
      let at = 0;
      const out = await execute(() => { flight.started = true; at = Date.now(); });
      const text = JSON.stringify(out.value ?? null);
      const shared: Shared = { text, reads: out.reads, etag: this.remember(key, text), at };
      if (!flight.dirty) this.keep(key, { ...shared, kept: performance.now() });
      return shared;
    })();
    this.flights.set(key, flight);
    this.stats.runs++;
    try { return { shared: await flight.promise, reused: false }; }
    finally { if (this.flights.get(key) === flight) this.flights.delete(key); }
  }

  /**
   * The response body for a caller holding `have`: `same` when it holds this answer, a `patch` when it holds one of
   * the last few and the difference is small, else the whole value. `value` is always there for callers that send no
   * `have` (older apps), so the response stays what it was for them.
   */
  body(key: string, shared: Shared, have: unknown): string {
    // `now` is the server's clock as it answers, so a client can say how old what it shows is in the server's terms.
    const tail = `"reads":${JSON.stringify(shared.reads)},"etag":${JSON.stringify(shared.etag)},"at":${shared.at},"now":${Date.now()}}`;
    if (typeof have === "string" && have) {
      if (have === shared.etag) { this.stats.same++; return `{"same":true,${tail}`; }
      const held = this.versions.get(key)?.find((version) => version.etag === have);
      if (held) {
        const patch = difference(held.text, shared.text);
        const encoded = JSON.stringify(patch);
        if (encoded.length + PATCH_SAVING < shared.text.length) { this.stats.patched++; return `{"patch":${encoded},${tail}`; }
      }
    }
    return `{"value":${shared.text},${tail}`;
  }

  /** The etag of this answer to `key`: the last one's when nothing changed, a new one otherwise. */
  private remember(key: string, text: string): string {
    const list = this.versions.get(key) ?? [];
    const last = list.at(-1);
    if (last?.text === text) {
      this.versions.delete(key);
      this.versions.set(key, list);
      return last.etag;
    }
    const version = { etag: `${boot}.${(++counter).toString(36)}`, text };
    list.push(version);
    // A key is a query's name and arguments, which can be long too: each version counts it.
    this.versionBytes += key.length + text.length;
    while (list.length > VERSIONS_PER_QUERY) this.versionBytes -= key.length + list.shift()!.text.length;
    this.versions.delete(key);
    this.versions.set(key, list);
    // Least recently answered first, by Map order.
    for (const [old, kept] of this.versions) {
      if (this.versions.size <= MAX_VERSION_KEYS && this.versionBytes <= MAX_VERSION_BYTES) break;
      if (old === key) continue;
      for (const item of kept) this.versionBytes -= old.length + item.text.length;
      this.versions.delete(old);
    }
    // One answer bigger than the whole budget is still kept alone, as the base for the next patch.
    return version.etag;
  }

  private keep(key: string, result: Result) {
    if (key.length + result.text.length > MAX_RESULT_BYTES / 4) return;
    this.dropResult(key);
    this.results.set(key, result);
    this.resultBytes += key.length + result.text.length;
    for (const [old] of this.results) {
      if (this.results.size <= MAX_RESULTS && this.resultBytes <= MAX_RESULT_BYTES) break;
      this.dropResult(old);
    }
  }

  private dropResult(key: string) {
    const result = this.results.get(key);
    if (!result) return;
    this.resultBytes -= key.length + result.text.length;
    this.results.delete(key);
  }
}

/** The runtime's QueryShare, made the first time it is asked for. */
export function queryShare(runtime: Runtime): QueryShare {
  const holder = runtime as unknown as { [SHARE]?: QueryShare };
  return holder[SHARE] ??= new QueryShare(runtime);
}

/**
 * `[keep, middle, end]`: the new text is the old one's first `keep` characters, then `middle`, then its last `end`.
 * One pass from each side; a reply that grew, or one message whose status changed, is a short middle.
 */
export function difference(before: string, after: string): [number, string, number] {
  const limit = Math.min(before.length, after.length);
  let keep = 0;
  while (keep < limit && before.charCodeAt(keep) === after.charCodeAt(keep)) keep++;
  let end = 0;
  while (end < limit - keep && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  return [keep, after.slice(keep, after.length - end), end];
}
