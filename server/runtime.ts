import { ORDINARY_NOTES } from "../lib/notes-read-dependencies";
import { EventEmitter } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getFunctionName } from "convex/server";
import { Store, type Doc, type TableDef, type VectorQuery } from "./db";
import { signedStoragePath } from "./storage-url";
import { ArgumentError, validateArgs } from "./validate";
import { LOCAL_TABLES, localPathsOf, merge, SCHEDULED, senderHasAll, SINGLETON_TABLES, singletonId, STORAGE, type Meta, type WireRow } from "./sync/core";
import { Tracker } from "./sync/tracker";

/**
 * Which of a computer's duties are its own, once it syncs with others
 * (server/sync/engine.ts sets them): the computer acting as main runs the crons
 * and the scheduled calls that wait long, every computer runs its own short ones.
 * Unsynced, this computer is main and does everything.
 */
export type Roles = {
  primary(): boolean;
  /** Computers not heard from for longer than `graceMs`: their overdue short calls are taken over. */
  silentPeers(graceMs: number): string[];
};
/** Crons that look after one computer only: its own updates and its own files folder. */
const PER_COMPUTER_CRONS = new Set(["updates:tick", "library:sync", "phoneApp:tick"]);
/** A call scheduled this soon runs on the computer that made it, next to the data it was made with. */
export const SHORT_SCHEDULE_MS = 60_000;
/** How long past its time a silent computer's short call waits before the main computer takes it over. */
export const TAKEOVER_GRACE_MS = 120_000;
const STORAGE_FIELDS = ["contentType", "size", "sha256", "createdAt"] as const;
const SCHEDULED_FIELDS = ["name", "args", "runAt", "createdAt", "state", "device", "claimedBy"] as const;

/**
 * Runs Perry's backend functions (convex/*.ts) on this machine.
 *
 * They were written for Convex, and keep its rules here:
 *   - A query reads; a mutation reads and writes as one transaction that
 *     commits or rolls back whole; an action does anything else, and reaches
 *     the database only through queries and mutations.
 *   - Queries and mutations run one at a time, so a query never sees half a
 *     mutation. They only touch SQLite, so they are quick; actions, which wait
 *     on the network, run alongside.
 *   - ctx.scheduler.runAfter/runAt persist the call; a scheduled mutation runs
 *     exactly once, in the same transaction that removes it from the queue.
 *   - Crons from convex/crons.ts run on timers while this process runs.
 *   - Each committed mutation reports the tables it wrote, which is how the
 *     dashboard and the runner learn a query's answer may have changed.
 *
 * Everything that touches the SQLite connection goes through `exclusive`, as
 * the connection is shared: a statement run while a mutation's transaction is
 * open would silently become part of it.
 */

export type Kind = "query" | "mutation" | "action" | "httpAction";
export type FunctionDef = {
  perryFunction: true;
  kind: Kind;
  visibility: "public" | "internal";
  handler: (ctx: any, args: any) => unknown;
  args?: unknown;
};

type Tx = { reads: Set<string>; writes: Set<string>; scheduled: boolean };
type Schema = { tables: Record<string, { export(): {
  indexes: Array<{ indexDescriptor: string; fields: string[] }>;
  searchIndexes: Array<{ indexDescriptor: string; searchField: string; filterFields: string[] }>;
  vectorIndexes?: Array<{ indexDescriptor: string; vectorField: string; dimensions: number; filterFields: string[] }>;
} }> };
type Crons = { crons: Record<string, { name: string; args: unknown[]; schedule: { type: string; seconds?: number; minutes?: number; hours?: number } }> };
type Router = { lookup(path: string, method: string): [FunctionDef, string, string] | null };

export class NotFound extends Error { override name = "NotFound"; }

/** The files a document names in its own folders: every `localPath`, at any depth. */
function pathsIn(doc: Record<string, unknown> | null): string[] {
  return doc ? localPathsOf(doc) : [];
}

const isDef = (value: unknown): value is FunctionDef => typeof value === "object" && value !== null && (value as FunctionDef).perryFunction === true;
const nameOf = (ref: unknown): string => typeof ref === "string" ? ref : getFunctionName(ref as never);

export class Runtime {
  readonly events = new EventEmitter();
  /** Connected owner dashboards eligible to claim a page from the local pet. */
  dashboardStreams = 0;
  dashboardReconnectUntil = 0;
  readonly store: Store;
  readonly sync: Tracker;
  /** The data's shape: every table's fields, their validators and its indexes. Two computers sync only while theirs match. */
  readonly schemaHash: string;
  roles: Roles = { primary: () => true, silentPeers: () => [] };
  private readonly registry = new Map<string, FunctionDef>();
  private queue: Promise<unknown> = Promise.resolve();
  private savepoints = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cronTimers: Array<ReturnType<typeof setInterval>> = [];
  private running = new Set<Promise<unknown>>();
  private ticking: Promise<void> | null = null;
  /** Woken while a drain ran: what woke it may be due already, so the drain runs again as soon as it ends. */
  private wokenMidDrain = false;
  private stopped = true;

  constructor(
    readonly sql: DatabaseSync,
    schema: Schema,
    modules: Record<string, Record<string, unknown>>,
    private readonly options: { storageDir: string; crons?: Crons; http?: Router },
  ) {
    const tables: Record<string, TableDef> = {};
    const shape: Array<[string, unknown]> = [];
    for (const [name, table] of Object.entries(schema.tables)) {
      const exported = table.export();
      shape.push([name, exported]);
      tables[name] = {
        indexes: exported.indexes.map((index) => ({ name: index.indexDescriptor, fields: index.fields })),
        searchIndexes: exported.searchIndexes.map((index) => ({ name: index.indexDescriptor, searchField: index.searchField, filterFields: index.filterFields })),
        vectorIndexes: (exported.vectorIndexes ?? []).map((index) => ({ name: index.indexDescriptor, vectorField: index.vectorField, dimensions: index.dimensions, filterFields: index.filterFields })),
      };
    }
    this.schemaHash = createHash("sha256").update(JSON.stringify(shape.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))).digest("hex");
    this.store = new Store(sql, tables);
    this.sync = new Tracker(sql);
    this.store.sync = this.sync;
    sql.exec(`CREATE TABLE IF NOT EXISTS _scheduled (id TEXT PRIMARY KEY, name TEXT NOT NULL, args TEXT NOT NULL, runAt REAL NOT NULL, createdAt REAL NOT NULL)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS _scheduled_by_time ON _scheduled (runAt)`);
    const columns = (sql.prepare("PRAGMA table_info(_scheduled)").all() as Array<{ name: string }>).map((column) => column.name);
    if (!columns.includes("state")) sql.exec("ALTER TABLE _scheduled ADD COLUMN state TEXT NOT NULL DEFAULT 'pending'");
    // The computer that scheduled a call, and the one running it (server/sync: scheduled calls sync).
    if (!columns.includes("device")) sql.exec("ALTER TABLE _scheduled ADD COLUMN device TEXT");
    if (!columns.includes("claimedBy")) sql.exec("ALTER TABLE _scheduled ADD COLUMN claimedBy TEXT");
    sql.exec("BEGIN IMMEDIATE");
    try {
      // Only calls this computer was running: another computer's are its own to account for.
      const me = this.sync.device;
      for (const row of sql.prepare("SELECT id, name FROM _scheduled WHERE state = 'running' AND (claimedBy = ? OR (claimedBy IS NULL AND (device IS NULL OR device = ?)))").all(me, me) as Array<{ id: string; name: string }>) {
        this.setScheduledState(row.id, "uncertain");
        this.store.insert("scheduledFailures", { scheduleId: row.id, functionName: row.name, state: "uncertain", createdAt: Date.now() });
      }
      sql.exec("COMMIT");
    } catch (error) { sql.exec("ROLLBACK"); throw error; }
    sql.exec(`CREATE TABLE IF NOT EXISTS _storage (id TEXT PRIMARY KEY, contentType TEXT, size INTEGER NOT NULL, sha256 TEXT NOT NULL, createdAt REAL NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _file_deletions (id TEXT PRIMARY KEY, createdAt REAL NOT NULL)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS _file_deletions_by_time ON _file_deletions (createdAt)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _uploads (ticket TEXT PRIMARY KEY, expiresAt REAL NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    mkdirSync(options.storageDir, { recursive: true, mode: 0o700 });
    this.collectDeletedFiles();
    for (const [module, exports] of Object.entries(modules)) {
      for (const [name, value] of Object.entries(exports)) {
        if (isDef(value)) this.registry.set(`${module}:${name}`, value);
      }
    }
  }

  functions(): string[] {
    return [...this.registry.keys()];
  }

  /** One at a time: queries, mutations and every other use of the connection. */
  exclusive<T>(work: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }

  private def(name: string, kind?: Kind): FunctionDef {
    const def = this.registry.get(name);
    if (!def || (kind && def.kind !== kind)) throw new NotFound(`No ${kind ?? "function"} named ${name}.`);
    return def;
  }

  // --- Contexts ----------------------------------------------------------------

  private reader(tx: Tx) {
    const store = this.store;
    return {
      get: async (id: string) => store.get(id, tx.reads),
      query: (table: string) => store.query(table, tx.reads),
      normalizeId: (table: string, id: string) => {
        tx.reads.add(table);
        return store.normalizeId(table, id);
      },
    };
  }

  private writer(tx: Tx) {
    const store = this.store;
    // Null: the write changed nothing (Store.write), so nothing that reads the table has a new answer.
    const wrote = (table: string | null) => { if (table) tx.writes.add(table); };
    return {
      ...this.reader(tx),
      insert: async (table: string, value: Record<string, unknown>) => { tx.writes.add(table); return store.insert(table, value, undefined, tx.writes); },
      patch: async (id: string, value: Record<string, unknown>) => { wrote(store.patch(id, value, tx.writes)); },
      replace: async (id: string, value: Record<string, unknown>) => { wrote(store.replace(id, value, tx.writes)); },
      delete: async (id: string) => { wrote(store.delete(id, tx.writes)); },
    };
  }

  private queryCtx(tx: Tx) {
    return {
      db: this.reader(tx),
      storage: this.storageReader(),
      auth: { getUserIdentity: async () => null },
      runQuery: (ref: unknown, args?: unknown) => this.inlineQuery(nameOf(ref), args ?? {}, tx),
    };
  }

  private mutationCtx(tx: Tx) {
    return {
      ...this.queryCtx(tx),
      db: this.writer(tx),
      storage: { ...this.storageReader(), generateUploadUrl: async () => this.uploadUrlInTx(), delete: async (id: string) => this.deleteFileInTx(id) },
      scheduler: this.scheduler(tx),
      runMutation: (ref: unknown, args?: unknown) => this.inlineMutation(nameOf(ref), args ?? {}, tx),
    };
  }

  private actionCtx() {
    return {
      auth: { getUserIdentity: async () => null },
      // As in Convex, only an action searches by vector; between transactions, so it sees what is committed.
      vectorSearch: (table: string, index: string, query: VectorQuery) => this.exclusive(() => this.store.vectorIndex(table, index).search(query)),
      runQuery: (ref: unknown, args?: unknown) => this.runQuery(nameOf(ref), args ?? {}, { internal: true }).then((result) => result.value),
      runMutation: (ref: unknown, args?: unknown) => this.runMutation(nameOf(ref), args ?? {}, { internal: true }),
      runAction: (ref: unknown, args?: unknown) => this.runAction(nameOf(ref), args ?? {}, { internal: true }),
      scheduler: {
        // Each in its own transaction, so a call and its sync record are queued, or cancelled, together.
        runAfter: (delay: number, ref: unknown, args?: unknown) => this.exclusive(() => this.inTransaction(() => this.schedule(nameOf(ref), args ?? {}, Date.now() + delay))).then((id) => { this.wake(); return id; }),
        runAt: (at: number | Date, ref: unknown, args?: unknown) => this.exclusive(() => this.inTransaction(() => this.schedule(nameOf(ref), args ?? {}, Number(at)))).then((id) => { this.wake(); return id; }),
        cancel: (id: string) => this.exclusive(() => this.inTransaction(() => { this.removeScheduled(id); })),
      },
      storage: {
        store: (blob: Blob) => this.storeFile(blob),
        get: (id: string) => this.readFile(id),
        getUrl: async (id: string) => this.urlFor(id),
        getMetadata: (id: string) => this.exclusive(() => this.metadata(id)),
        generateUploadUrl: () => this.exclusive(() => this.uploadUrlInTx()),
        delete: (id: string) => this.exclusive(() => {
          this.sql.exec("BEGIN IMMEDIATE");
          try { this.deleteFileInTx(id); this.sql.exec("COMMIT"); }
          catch (error) { this.sql.exec("ROLLBACK"); throw error; }
          this.collectDeletedFiles();
        }),
      },
    };
  }

  private scheduler(tx: Tx) {
    return {
      runAfter: async (delay: number, ref: unknown, args?: unknown) => { tx.scheduled = true; return this.schedule(nameOf(ref), args ?? {}, Date.now() + delay); },
      runAt: async (at: number | Date, ref: unknown, args?: unknown) => { tx.scheduled = true; return this.schedule(nameOf(ref), args ?? {}, Number(at)); },
      cancel: async (id: string) => { this.removeScheduled(id); },
    };
  }

  /** A scheduled call taken off the queue, and the computers it syncs with told. */
  private removeScheduled(id: string): boolean {
    const removed = Number(this.sql.prepare("DELETE FROM _scheduled WHERE id = ?").run(id).changes) > 0;
    if (removed) this.sync.record("delete", SCHEDULED, id, []);
    return removed;
  }

  private setScheduledState(id: string, state: "running" | "failed" | "uncertain", claimedBy?: string) {
    this.sql.prepare("UPDATE _scheduled SET state = ?, claimedBy = coalesce(?, claimedBy) WHERE id = ?").run(state, claimedBy ?? null, id);
    this.sync.record("patch", SCHEDULED, id, claimedBy ? ["state", "claimedBy"] : ["state"], [...SCHEDULED_FIELDS]);
  }

  // --- Running functions ---------------------------------------------------------

  private async inlineQuery(name: string, args: unknown, tx: Tx) {
    const def = this.def(name, "query");
    validateArgs(args, def.args, (id) => this.store.idTable(id));
    return await def.handler(this.queryCtx(tx), args);
  }

  /** A mutation called from a mutation joins its transaction, and rolls back alone if it throws. */
  private async inlineMutation(name: string, args: unknown, tx: Tx) {
    const def = this.def(name, "mutation");
    validateArgs(args, def.args, (id) => this.store.idTable(id));
    const savepoint = `sp${++this.savepoints}`;
    this.sql.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = await def.handler(this.mutationCtx(tx), args);
      this.sql.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.sql.exec(`ROLLBACK TO ${savepoint}`);
      this.sql.exec(`RELEASE ${savepoint}`);
      throw error;
    }
  }

  private visible(def: FunctionDef, internal: boolean | undefined, name: string) {
    if (def.visibility === "internal" && !internal) throw new NotFound(`No public function named ${name}.`);
  }

  /** `started` is called in the query's own turn of the connection, from when nothing it reads can change until it ends (server/query-share.ts). */
  async runQuery(name: string, args: unknown, options: { internal?: boolean; started?: () => void } = {}): Promise<{ value: unknown; reads: string[] }> {
    const def = this.def(name, "query");
    this.visible(def, options.internal, name);
    return this.exclusive(async () => {
      options.started?.();
      validateArgs(args, def.args, (id) => this.store.idTable(id));
      const tx: Tx = { reads: new Set(), writes: new Set(), scheduled: false };
      const value = await def.handler(this.queryCtx(tx), args);
      return { value, reads: [...tx.reads] };
    });
  }

  async runMutation(name: string, args: unknown, options: { internal?: boolean; before?: () => void; onCommit?: (writes: string[]) => void } = {}): Promise<unknown> {
    const def = this.def(name, "mutation");
    this.visible(def, options.internal, name);
    return this.exclusive(async () => {
      validateArgs(args, def.args, (id) => this.store.idTable(id));
      const tx: Tx = { reads: new Set(), writes: new Set(), scheduled: false };
      this.sql.exec("BEGIN IMMEDIATE");
      let value: unknown;
      try {
        options.before?.();
        value = await def.handler(this.mutationCtx(tx), args);
        this.sql.exec("COMMIT");
      } catch (error) {
        this.sql.exec("ROLLBACK");
        throw error;
      }
      this.committed(tx);
      try { options.onCommit?.([...tx.writes]); }
      catch { console.error("[perry] a post-commit callback failed; the write is saved"); }
      return value;
    });
  }

  async runAction(name: string, args: unknown, options: { internal?: boolean } = {}): Promise<unknown> {
    const def = this.def(name, "action");
    this.visible(def, options.internal, name);
    await this.exclusive(() => validateArgs(args, def.args, (id) => this.store.idTable(id)));
    return await def.handler(this.actionCtx(), args);
  }

  /** Any kind, by name; what the backend API and scripts call. */
  async call(name: string, args: unknown, options: { internal?: boolean } = {}): Promise<{ value: unknown; reads?: string[]; writes?: string[] }> {
    const def = this.def(name);
    if (def.kind === "query") return this.runQuery(name, args, options);
    if (def.kind === "mutation") {
      let writes: string[] = [];
      const value = await this.runMutation(name, args, { ...options, onCommit: (tables) => { writes = tables; } });
      return { value, writes };
    }
    if (def.kind === "action") return { value: await this.runAction(name, args, options) };
    throw new NotFound(`${name} is an HTTP action.`);
  }

  kindOf(name: string): Kind | null {
    return this.registry.get(name)?.kind ?? null;
  }

  /** Waiting for a table to change (whenChanged): one listener on `events`, there only while something waits. */
  private readonly waiters = new Set<(tables: string[]) => void>();
  private readonly toWaiters = (changed: string[]) => { for (const waiter of [...this.waiters]) waiter(changed); };

  /**
   * Resolves when a write here, or one synced in, touches one of `tables`; after `ms` at the latest; at once when
   * `signal` aborts. Waiting starts when this is called, so a write made after it and before the caller awaits counts.
   * For loops that wait on the data instead of asking it again every few seconds.
   */
  whenChanged(tables: readonly string[], ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const finish = () => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        if (!this.waiters.size) this.events.off("change", this.toWaiters);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const waiter = (changed: string[]) => { if (changed.some((table) => tables.includes(table))) finish(); };
      const timer = setTimeout(finish, ms);
      if (!this.waiters.size) this.events.on("change", this.toWaiters);
      this.waiters.add(waiter);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }

  async runHttp(path: string, request: Request): Promise<Response> {
    const found = this.options.http?.lookup(path, request.method);
    if (!found) return new Response("Not found", { status: 404 });
    return await found[0].handler(this.actionCtx(), request) as Response;
  }

  private committed(tx: Tx) {
    try { this.collectDeletedFiles(); }
    catch { console.error("[perry] deferred file cleanup failed; the write is saved"); }
    if (tx.writes.size) {
      const writes = [...tx.writes];
      for (const listener of this.events.rawListeners("change")) {
        try { listener.call(this.events, writes); }
        catch { console.error("[perry] a change listener failed; the write is saved"); }
      }
    }
    if (tx.scheduled) this.wake();
  }

  // --- Scheduling ------------------------------------------------------------------

  private schedule(name: string, args: unknown, runAt: number): string {
    this.def(name);
    const id = randomBytes(12).toString("hex");
    this.sql.prepare("INSERT INTO _scheduled (id, name, args, runAt, createdAt, device) VALUES (?, ?, ?, ?, ?, ?)").run(id, name, JSON.stringify(args ?? {}), runAt, Date.now(), this.sync.device);
    this.sync.record("insert", SCHEDULED, id, ["name", "args", "runAt", "createdAt", "state", "device"]);
    return id;
  }

  /**
   * The scheduled calls due that are this computer's to run (failure-cases.md, 24):
   * its own short ones; when it acts as main, every long one, and the short ones of
   * a computer silent for a while, once they are well past their time. Unsynced,
   * every call is its own.
   */
  private dueScheduled(): Array<{ id: string; name: string; args: string }> {
    const due = this.dueRule();
    return this.sql.prepare(`SELECT id, name, args FROM _scheduled WHERE ${due.where} ORDER BY runAt LIMIT 100`).all(...due.params) as Array<{ id: string; name: string; args: string }>;
  }

  /** Still this computer's to run, checked again as it is claimed: its role may have changed since the batch was read. */
  private stillDue(id: string): boolean {
    const due = this.dueRule();
    return Boolean(this.sql.prepare(`SELECT 1 AS found FROM _scheduled WHERE id = ? AND ${due.where}`).get(id, ...due.params));
  }

  private dueRule(): { where: string; params: Array<string | number> } {
    const now = Date.now();
    const me = this.sync.device;
    const primary = this.roles.primary() ? 1 : 0;
    const silent = JSON.stringify(primary ? this.roles.silentPeers(TAKEOVER_GRACE_MS) : []);
    return {
      where: `state = 'pending' AND runAt <= ? AND (
        ((device IS NULL OR device = ?) AND (runAt - createdAt <= ? OR ? = 1))
        OR (? = 1 AND device IS NOT NULL AND device <> ? AND (runAt - createdAt > ? OR (device IN (SELECT value FROM json_each(?)) AND runAt <= ?)))
      )`,
      params: [now, me, SHORT_SCHEDULE_MS, primary, primary, me, SHORT_SCHEDULE_MS, silent, now - TAKEOVER_GRACE_MS],
    };
  }

  /** Wake the scheduler: something it may run arrived from another computer, or this computer's role changed. */
  nudge() {
    this.wake();
  }

  private wake() {
    if (this.stopped) return;
    // A drain that is running would replace this timer with its own wait when it ends (a call scheduled by a scheduled call).
    if (this.ticking) this.wokenMidDrain = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), 0);
  }

  private tick(): Promise<void> {
    this.timer = null;
    if (this.stopped) return Promise.resolve();
    if (this.ticking) return this.ticking;
    this.ticking = this.drainScheduled().finally(() => { this.ticking = null; });
    return this.ticking;
  }

  private failedSchedule(row: { id: string; name: string }, state: "failed" | "uncertain") {
    return this.exclusive(() => {
      this.sql.exec("BEGIN IMMEDIATE");
      try {
        this.setScheduledState(row.id, state);
        this.store.insert("scheduledFailures", { scheduleId: row.id, functionName: row.name, state, createdAt: Date.now() });
        for (const old of this.sql.prepare("SELECT _id FROM doc_scheduledFailures ORDER BY _creationTime DESC LIMIT -1 OFFSET 1000").all() as Array<{ _id: string }>) this.store.delete(old._id);
        for (const old of this.sql.prepare("SELECT id FROM _scheduled WHERE state IN ('failed','uncertain') ORDER BY createdAt DESC LIMIT -1 OFFSET 1000").all() as Array<{ id: string }>) this.removeScheduled(old.id);
        this.sql.exec("COMMIT");
      } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
      this.events.emit("change", ["scheduledFailures"]);
    });
  }

  private async drainScheduled() {
    const cancelled = Symbol("Scheduled call cancelled");
    // Wakes from here on are after this drain's read of what is due.
    this.wokenMidDrain = false;
    try {
      // The sweeper must never see tombstones in another mutation's open transaction.
      await this.exclusive(() => this.collectDeletedFiles());
      const due = await this.exclusive(() => this.dueScheduled());
      for (const row of due) {
        if (this.stopped) return;
        const def = this.registry.get(row.name);
        const args = JSON.parse(row.args);
        const remove = () => this.removeScheduled(row.id);
        if (!def) {
          console.error(`Scheduled function ${row.name} no longer exists.`);
          await this.failedSchedule(row, "failed");
          continue;
        }
        if (def.kind === "mutation") {
          // Exactly once: taken off the queue in the transaction that runs it.
          await this.runMutation(row.name, args, { internal: true, before: () => {
            // Cancellation may have removed a row since this batch was read, or it may be another computer's now.
            if (this.stopped || !this.stillDue(row.id) || !remove()) throw cancelled;
          } }).catch((error) => {
            if (error === cancelled) return;
            console.error(`Scheduled ${row.name} failed: ${error instanceof Error ? error.stack : String(error)}`);
            return this.failedSchedule(row, "failed");
          });
          continue;
        }
        // A crash after claim has an uncertain outcome; never blindly replay external side effects.
        if (!await this.exclusive(() => {
          if (this.stopped || !this.stillDue(row.id)) return false;
          this.inTransaction(() => this.setScheduledState(row.id, "running", this.sync.device));
          return true;
        })) continue;
        const run = this.call(row.name, args, { internal: true }).then(async () => {
          try { await this.exclusive(() => this.inTransaction(remove)); }
          catch (error) {
            console.error(`Scheduled ${row.name} completed, but its queue record could not be removed: ${String(error)}`);
            await this.failedSchedule(row, "uncertain");
          }
        }, async (error) => {
          console.error(`Scheduled ${row.name} failed: ${error instanceof Error ? error.stack : String(error)}`);
          await this.failedSchedule(row, "uncertain");
        });
        this.running.add(run);
        void run.finally(() => this.running.delete(run)).catch(error => console.error(`Scheduled ${row.name} outcome could not be journaled: ${String(error)}`));
      }
      const next = await this.exclusive(() => (this.sql.prepare("SELECT MIN(runAt) AS next FROM _scheduled WHERE state = 'pending'").get() as { next: number | null }).next);
      if (!this.stopped) {
        // Due calls that are another computer's to run are looked at again in a few seconds, not in a tight loop.
        const wait = next === null ? 60_000 : next <= Date.now() ? 5_000 : Math.min(next - Date.now(), 60_000);
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.tick(), due.length === 100 || this.wokenMidDrain ? 0 : wait);
      }
    } catch (error) {
      console.error(`The scheduler failed: ${String(error)}`);
      if (!this.stopped) {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.tick(), 5_000);
      }
    }
  }

  /** Scheduled functions and crons start; before this, functions only run when called. */
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.wake();
    for (const [label, cron] of Object.entries(this.options.crons?.crons ?? {})) {
      const { type, seconds = 0, minutes = 0, hours = 0 } = cron.schedule;
      if (type !== "interval") { console.error(`Cron "${label}" has an unsupported schedule and will not run.`); continue; }
      const every = (seconds + minutes * 60 + hours * 3600) * 1000;
      let busy = false;
      // Synced, only the computer acting as main runs a cron, except those that look after one computer.
      const perComputer = PER_COMPUTER_CRONS.has(String(cron.name));
      this.cronTimers.push(setInterval(() => {
        if (busy || this.stopped || (!perComputer && !this.roles.primary())) return;
        busy = true;
        const run = this.call(cron.name, cron.args[0] ?? {}, { internal: true })
          .catch((error) => console.error(`Cron "${label}" failed: ${error instanceof Error ? error.stack : String(error)}`))
          .finally(() => { busy = false; });
        this.running.add(run);
        void run.finally(() => this.running.delete(run));
      }, every));
    }
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const timer of this.cronTimers) clearInterval(timer);
    this.cronTimers = [];
    await this.ticking;
    await Promise.allSettled([...this.running]);
  }

  // --- Files -----------------------------------------------------------------------

  private filePath(id: string) {
    // Ids made here are 32 hex characters, 128 random bits (storeFile); ones imported from Convex keep their own form.
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) throw new Error("Not a file id.");
    return join(this.options.storageDir, id);
  }

  /**
   * Where a stored file is fetched from: this server, relative, so it works from any address the dashboard is open
   * on, and signed for a while, since the id alone no longer opens it (server/storage-url.ts).
   */
  urlFor(id: string): string {
    return signedStoragePath(id);
  }

  async storeFile(blob: Blob): Promise<string> {
    const bytes = Buffer.from(await blob.arrayBuffer());
    const id = randomBytes(16).toString("hex");
    writeFileSync(this.filePath(id), bytes);
    await this.exclusive(() => this.inTransaction(() => {
      this.sql.prepare("INSERT INTO _storage (id, contentType, size, sha256, createdAt) VALUES (?, ?, ?, ?, ?)")
        .run(id, blob.type || null, bytes.length, createHash("sha256").update(bytes).digest("base64"), Date.now());
      this.sync.record("insert", STORAGE, id, blob.type ? [...STORAGE_FIELDS] : ["size", "sha256", "createdAt"]);
    }));
    return id;
  }

  async readFile(id: string): Promise<Blob | null> {
    const meta = await this.exclusive(() => this.metadata(id));
    if (!meta) return null;
    // Synced, a file too big to copy ahead is fetched from the computer that has it (server/sync/engine.ts).
    if (!existsSync(this.filePath(id)) && !(await this.missingFile?.(this.filePath(id)))) return null;
    return new Blob([readFileSync(this.filePath(id))], meta.contentType ? { type: meta.contentType } : {});
  }

  /** Set by the sync engine: fetch a file this computer should have from another; its path, or null. */
  missingFile?: (path: string) => Promise<string | null>;

  private metadata(id: string): { storageId: string; _id: string; size: number; sha256: string; contentType?: string; _creationTime: number } | null {
    const row = this.sql.prepare("SELECT id, contentType, size, sha256, createdAt FROM _storage WHERE id = ?").get(id) as { id: string; contentType: string | null; size: number; sha256: string; createdAt: number } | undefined;
    return row ? { storageId: row.id, _id: row.id, size: row.size, sha256: row.sha256, contentType: row.contentType ?? undefined, _creationTime: row.createdAt } : null;
  }

  private storageReader() {
    return {
      getUrl: async (id: string) => this.metadata(id) ? this.urlFor(id) : null,
      getMetadata: async (id: string) => this.metadata(id),
    };
  }

  private deleteFileInTx(id: string) {
    // The tombstone rolls back with the metadata. File bytes change only after commit.
    const removed = this.sql.prepare("DELETE FROM _storage WHERE id = ?").run(id);
    if (!Number(removed.changes)) return;
    this.sync.record("delete", STORAGE, id, []);
    this.sql.prepare("INSERT INTO _file_deletions (id, createdAt) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET createdAt = excluded.createdAt").run(id, Date.now());
  }

  /** Retry interrupted/failed unlinks on startup and scheduler ticks, in bounded batches. */
  private collectDeletedFiles() {
    try {
      const pending = this.sql.prepare("SELECT id FROM _file_deletions ORDER BY createdAt LIMIT 100").all() as Array<{ id: string }>;
      if (!pending.length) return;
      const last = this.sql.prepare("SELECT MAX(createdAt) AS at FROM _file_deletions").get() as { at: number };
      let retryAt = Math.max(Date.now(), last.at) + 1;
      for (const { id } of pending) {
        try {
          // A restored/imported metadata record owns its bytes again.
          if (!this.metadata(id)) rmSync(this.filePath(id), { force: true });
          this.sql.prepare("DELETE FROM _file_deletions WHERE id = ?").run(id);
        } catch {
          // Move failures behind the rest of the queue, including equal timestamps.
          this.sql.prepare("UPDATE _file_deletions SET createdAt = ? WHERE id = ?").run(retryAt++, id);
        }
      }
    } catch {
      // Cleanup must never turn a committed mutation into an apparent failure.
      console.error("[perry] Stored-file cleanup was deferred; it will retry.");
    }
  }

  /** A one-time address to upload a file to, good for an hour, as Convex's upload URLs are. */
  private uploadUrlInTx(): string {
    const ticket = randomBytes(24).toString("hex");
    this.sql.prepare("INSERT INTO _uploads (ticket, expiresAt) VALUES (?, ?)").run(ticket, Date.now() + 3_600_000);
    return `/api/backend/storage/upload?ticket=${ticket}`;
  }

  /** Take an upload made to an address from generateUploadUrl; null if the address is unknown or used. */
  async uploadTicketValid(ticket: string): Promise<boolean> {
    if (!/^[a-f0-9]{48}$/.test(ticket)) return false;
    return this.exclusive(() => Boolean(this.sql.prepare("SELECT 1 FROM _uploads WHERE ticket = ? AND expiresAt >= ?").get(ticket, Date.now())));
  }

  async acceptUpload(ticket: string, blob: Blob): Promise<string | null> {
    const valid = await this.exclusive(() => {
      const row = this.sql.prepare("SELECT expiresAt FROM _uploads WHERE ticket = ?").get(ticket) as { expiresAt: number } | undefined;
      this.sql.prepare("DELETE FROM _uploads WHERE ticket = ? OR expiresAt < ?").run(ticket, Date.now());
      return Boolean(row && row.expiresAt >= Date.now());
    });
    return valid ? await this.storeFile(blob) : null;
  }

  async fileInfo(id: string) {
    return await this.exclusive(() => this.metadata(id));
  }

  // --- Small persistent values, for the server's own bookkeeping ------------------

  kv = {
    setMany: (entries: Array<[string, string | null]>) => this.exclusive(() => {
      this.sql.exec("BEGIN IMMEDIATE");
      try {
        for (const [key, value] of entries) {
          if (value === null) this.sql.prepare("DELETE FROM _kv WHERE key = ?").run(key);
          else this.sql.prepare("INSERT INTO _kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
        }
        this.sql.exec("COMMIT");
      } catch (error) { this.sql.exec("ROLLBACK"); throw error; }
    }),
    deletePrefix: (prefix: string) => this.exclusive(() => { this.sql.prepare("DELETE FROM _kv WHERE substr(key, 1, ?) = ?").run(prefix.length, prefix); }),
    get: (key: string) => this.exclusive(() => (this.sql.prepare("SELECT value FROM _kv WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null),
    set: (key: string, value: string) => this.exclusive(() => { this.sql.prepare("INSERT INTO _kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value); }),
  };

  // --- Import ------------------------------------------------------------------------

  /** Put documents in as they are, keeping their ids and creation times; for moving data in from Convex. */
  async importDocuments(table: string, docs: Doc[]): Promise<number> {
    return this.exclusive(() => {
      this.sql.exec("BEGIN IMMEDIATE");
      try {
        let count = 0;
        for (const doc of docs) {
          if (this.store.tableOf(doc._id)) continue;
          this.store.insert(table, doc, { _id: doc._id, _creationTime: doc._creationTime });
          count++;
        }
        this.sql.exec("COMMIT");
        if (count) this.events.emit("change", table === "notes" ? [table, ORDINARY_NOTES] : [table]);
        return count;
      } catch (error) {
        this.sql.exec("ROLLBACK");
        throw error;
      }
    });
  }

  async importFile(id: string, bytes: Buffer, contentType: string | undefined, createdAt: number): Promise<void> {
    await this.exclusive(() => {
      if (!existsSync(this.filePath(id))) writeFileSync(this.filePath(id), bytes);
      this.inTransaction(() => {
        const added = this.sql.prepare("INSERT OR IGNORE INTO _storage (id, contentType, size, sha256, createdAt) VALUES (?, ?, ?, ?, ?)")
          .run(id, contentType ?? null, bytes.length, createHash("sha256").update(bytes).digest("base64"), createdAt);
        if (Number(added.changes)) this.sync.record("insert", STORAGE, id, contentType ? [...STORAGE_FIELDS] : ["size", "sha256", "createdAt"]);
        this.sql.prepare("DELETE FROM _file_deletions WHERE id = ?").run(id);
      });
    });
  }

  /** One SQLite transaction, inside the caller's turn of the connection (`exclusive`). */
  inTransaction<T>(work: () => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    try { const value = work(); this.sql.exec("COMMIT"); return value; }
    catch (error) { this.sql.exec("ROLLBACK"); throw error; }
  }

  // --- Sync (server/sync/engine.ts) --------------------------------------------------

  /** Where a stored file's bytes are on this computer. */
  storagePath(id: string): string {
    return this.filePath(id);
  }

  private pseudoDoc(tbl: string, id: string): Record<string, unknown> | null {
    if (tbl === STORAGE) {
      const row = this.sql.prepare("SELECT contentType, size, sha256, createdAt FROM _storage WHERE id = ?").get(id) as Record<string, unknown> | undefined;
      return row ? Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) : null;
    }
    const row = this.sql.prepare("SELECT name, args, runAt, createdAt, state, device, claimedBy FROM _scheduled WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) : null;
  }

  /**
   * What changed here after `since`, for another computer, oldest first, without
   * what came from it: at most `limit` changes and about `maxBytes` of them.
   * `upTo` is the cursor to ask from next.
   */
  changesFor(since: number, except: string, limit = 500, maxBytes = 4 * 1024 * 1024): Promise<{ rows: WireRow[]; upTo: number; more: boolean }> {
    return this.exclusive(() => {
      const changes = this.sync.changesSince(since, except, limit);
      const rows: WireRow[] = [];
      let bytes = 0;
      let upTo = since;
      for (const change of changes) {
        let row: WireRow = { id: change.id, tbl: change.tbl, alive: change.alive, lifeAt: change.lifeAt, resetAt: change.resetAt, clocks: change.clocks };
        if (change.alive) {
          if (change.tbl === STORAGE || change.tbl === SCHEDULED) {
            const doc = this.pseudoDoc(change.tbl, change.id);
            row = doc ? { ...row, doc } : row;
          } else {
            const found = this.store.wireDoc(change.tbl, change.id);
            row = found ? { ...row, ct: found.ct, doc: found.doc } : row;
          }
          // Sync state without its document (removed outside the store): nothing to send that would be right.
          if (!row.doc) { upTo = change.seq; continue; }
        }
        const size = JSON.stringify(row).length;
        if (rows.length && bytes + size > maxBytes) return { rows, upTo, more: true };
        rows.push(row);
        bytes += size;
        upTo = change.seq;
      }
      // Every change after `since` was looked at: those left out (from the asker) are behind the cursor too.
      if (changes.length < limit) upTo = Math.max(upTo, this.sync.latest());
      return { rows, upTo, more: changes.length >= limit };
    });
  }

  /**
   * Changes from another computer, applied in one transaction: documents through
   * the store's merge, stored files' metadata and scheduled calls by the same rule.
   * `place` runs first, in the same turn of the connection, to move files the
   * changes name into place, so a row is never here before its file. Returns the
   * tables written and the file paths the changes stopped naming.
   */
  applySync(rows: WireRow[], via: string, place?: () => void, still?: () => boolean): Promise<{ tables: string[]; released: string[] }> {
    return this.exclusive(() => {
      // `still`: the sender is still in this computer's group, checked in the turn that writes, so a change that was
      // on its way when this computer left (or joined another group) never lands (failure-cases.md, 40).
      if (still && !still()) throw new Error("This computer no longer syncs with the one that sent these changes.");
      place?.();
      const tx: Tx = { reads: new Set(), writes: new Set(), scheduled: false };
      const released: string[] = [];
      this.inTransaction(() => {
        for (const row of rows) {
          if (row.tbl === STORAGE || row.tbl === SCHEDULED) {
            if (this.applyPseudo(row, via)) { if (row.tbl === SCHEDULED) tx.scheduled = true; }
            continue;
          }
          if (LOCAL_TABLES.has(row.tbl)) continue;
          const result = this.store.applyRemote(row, via, tx.writes);
          if (!result) continue;
          const kept = new Set(pathsIn(result.after));
          for (const path of pathsIn(result.before)) if (!kept.has(path)) released.push(path);
        }
      });
      this.committed(tx);
      return { tables: [...tx.writes], released };
    });
  }

  private applyPseudo(row: WireRow, via: string): boolean {
    const local = this.sync.meta(row.id);
    const before = this.pseudoDoc(row.tbl, row.id);
    const base: Meta | null = local ?? (before ? { alive: true, lifeAt: "0", resetAt: "0", clocks: Object.fromEntries(Object.keys(before).map((field) => [field, "0"])) } : null);
    const merged = merge(base, before, row);
    if (!merged.changed) return false;
    for (const clock of [merged.lifeAt, merged.resetAt, ...Object.values(merged.clocks)]) this.sync.clock.observe(clock);
    const doc = merged.doc ?? {};
    if (row.tbl === STORAGE) {
      if (merged.alive && typeof doc.size === "number" && typeof doc.sha256 === "string") {
        this.sql.prepare("INSERT INTO _storage (id, contentType, size, sha256, createdAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET contentType = excluded.contentType, size = excluded.size, sha256 = excluded.sha256, createdAt = excluded.createdAt")
          .run(row.id, typeof doc.contentType === "string" ? doc.contentType : null, doc.size, doc.sha256, Number(doc.createdAt) || Date.now());
        this.sql.prepare("DELETE FROM _file_deletions WHERE id = ?").run(row.id);
      } else if (!merged.alive && before) {
        this.sql.prepare("DELETE FROM _storage WHERE id = ?").run(row.id);
        this.sql.prepare("INSERT INTO _file_deletions (id, createdAt) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET createdAt = excluded.createdAt").run(row.id, Date.now());
      }
    } else if (merged.alive && typeof doc.name === "string" && typeof doc.args === "string") {
      this.sql.prepare(`INSERT INTO _scheduled (id, name, args, runAt, createdAt, state, device, claimedBy) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, args = excluded.args, runAt = excluded.runAt, createdAt = excluded.createdAt, state = excluded.state, device = excluded.device, claimedBy = excluded.claimedBy`)
        .run(row.id, doc.name, doc.args, Number(doc.runAt), Number(doc.createdAt), typeof doc.state === "string" ? doc.state : "pending", typeof doc.device === "string" ? doc.device : null, typeof doc.claimedBy === "string" ? doc.claimedBy : null);
    } else if (!merged.alive) {
      this.sql.prepare("DELETE FROM _scheduled WHERE id = ?").run(row.id);
    }
    this.sync.write(row.id, row.tbl, merged, senderHasAll(merged, row) ? via : null);
    return true;
  }

  /**
   * A computer removed from the group: its pending calls are let go here. It keeps its own copy and runs
   * them there, alone, so here they would only run twice or wait forever (failure-cases.md, 24, 40).
   */
  dropCallsOf(device: string): Promise<number> {
    return this.exclusive(() => {
      const ids = this.sql.prepare("SELECT id FROM _scheduled WHERE device = ? AND state = 'pending'").all(device) as Array<{ id: string }>;
      if (!ids.length) return 0;
      this.inTransaction(() => { for (const { id } of ids) this.removeScheduled(id); });
      return ids.length;
    });
  }

  /** Turn sync on here: every document, stored file and scheduled call gets its sync state, as of now. */
  enableSync(): Promise<void> {
    return this.exclusive(() => {
      if (this.sync.enabled) return;
      this.inTransaction(() => this.enableInTx());
      // Only once it is saved: a failed attempt leaves sync off, and the next one starts over.
      this.sync.enabled = true;
      this.sync.synced = true;
    });
  }

  private enableInTx() {
    // One-row tables take their fixed id first, so the same row made on another computer later is this one (failure-cases.md, 5).
    for (const table of SINGLETON_TABLES) {
      if (!this.store.tables[table]) continue;
      const [first] = this.store.all(table);
      const fixed = singletonId(table);
      if (!first || first._id === fixed || this.store.tableOf(fixed)) continue;
      const { _id, _creationTime, ...fields } = first;
      this.store.delete(_id);
      this.store.insert(table, fields, { _id: fixed, _creationTime });
    }
    this.sync.setState("enabled", "1");
    this.sync.setState("synced", "1");
    // Calls queued before this version have no computer: they are this one's, so no other computer also runs them.
    this.sql.prepare("UPDATE _scheduled SET device = ? WHERE device IS NULL").run(this.sync.device);
    this.store.backfillSync(LOCAL_TABLES);
    const now = this.sync.clock.now();
    for (const tbl of [STORAGE, SCHEDULED]) {
      const ids = this.sql.prepare(tbl === STORAGE ? "SELECT id FROM _storage" : "SELECT id FROM _scheduled").all() as Array<{ id: string }>;
      for (const { id } of ids) {
        if (this.sync.meta(id)) continue;
        const doc = this.pseudoDoc(tbl, id) ?? {};
        this.sync.write(id, tbl, { alive: true, lifeAt: now, resetAt: now, clocks: Object.fromEntries(Object.keys(doc).map((field) => [field, now])) }, null);
      }
    }
    // Files another computer wrote while this one last synced stay that computer's (lib/sync.ts, fileHere).
    this.sync.adoptForeign();
  }

  /**
   * Before joining another computer's sync group: every synced document, stored
   * file record and scheduled call removed, with this computer's tables that
   * belonged to that data (failure-cases.md, 12; the files were backed up first).
   */
  resetForJoin(inside?: () => void): Promise<void> {
    return this.exclusive(() => {
      this.inTransaction(() => {
        inside?.();
        this.store.clearSynced(LOCAL_TABLES);
        for (const table of ["scheduledFailures", "whatsappInbox", "whatsappProtocol", "petOpen", "petPairing", "syncLinks"]) {
          if (!this.store.tables[table]) continue;
          this.sql.prepare("DELETE FROM _ids WHERE tbl = ?").run(table);
          this.sql.exec(`DELETE FROM "doc_${table}"`);
        }
        this.sync.keepClock();
        this.sql.exec("DELETE FROM _sync_meta");
        this.sql.exec("DELETE FROM _sync_foreign");
        this.sql.exec("DELETE FROM _scheduled");
        this.sql.exec("DELETE FROM _storage");
        this.sql.exec("DELETE FROM _file_deletions");
        this.sql.exec("DELETE FROM _uploads");
        // This computer's WhatsApp session and Telegram position belonged to its own data.
        this.sql.prepare("DELETE FROM _kv WHERE substr(key, 1, 14) = 'whatsapp:auth:' OR substr(key, 1, 16) = 'telegram.offset.'").run();
        this.sync.setState("enabled", "1");
        this.sync.setState("synced", "1");
      });
      this.sync.enabled = true;
      this.sync.synced = true;
      this.sync.reload();
      this.events.emit("change", Object.keys(this.store.tables));
    });
  }

  /** Turn sync off here (left the group): the data stays as it is and is no longer tracked. */
  disableSync(): Promise<void> {
    return this.exclusive(() => {
      this.inTransaction(() => this.disableInTx());
      this.sync.enabled = false;
    });
  }

  private disableInTx() {
    this.sync.setState("enabled", null);
    this.sync.keepClock();
    this.sync.keepForeign();
    this.sql.exec("DELETE FROM _sync_meta");
    // Calls another computer scheduled are its own to run; alone, this one never would.
    this.sql.prepare("DELETE FROM _scheduled WHERE device IS NOT NULL AND device <> ?").run(this.sync.device);
  }
}

export { ArgumentError };
