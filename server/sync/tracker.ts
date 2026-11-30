import type { DatabaseSync } from "node:sqlite";
import { Clock, LOCAL_TABLES, maxClock, newDeviceId, type Meta } from "./core";

/**
 * Each synced document's sync state, kept in the same SQLite transaction as
 * the write it describes (server/db.ts and server/runtime.ts call `record`), so a
 * write and its clock commit or roll back together.
 *
 *   _sync_meta   one row per document, stored file and scheduled call: its
 *                clocks, and `seq`, this computer's order of changes, which is
 *                what another computer asks for ("everything after 1234").
 *                `via` is the computer the latest change came from, so it is
 *                not sent back there.
 *   _sync_state  this computer's id and whether sync is on.
 *   _sync_foreign  Library items and chat files whose path another computer wrote,
 *                kept when sync stops, so such a path is never read here after.
 *
 * Off until this computer pairs: an install that never syncs pays nothing.
 */
export class Tracker {
  enabled = false;
  /** Ever synced: rows two computers made with the same key may be here, and stay readable after leaving. */
  synced = false;
  readonly device: string;
  readonly clock: Clock;

  constructor(private readonly sql: DatabaseSync) {
    sql.exec(`CREATE TABLE IF NOT EXISTS _sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _sync_meta (id TEXT PRIMARY KEY, tbl TEXT NOT NULL, seq INTEGER NOT NULL, alive INTEGER NOT NULL, lifeAt TEXT NOT NULL, resetAt TEXT NOT NULL, clocks TEXT NOT NULL, via TEXT, at TEXT NOT NULL)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS _sync_meta_by_seq ON _sync_meta (seq)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS _sync_meta_by_at ON _sync_meta (at)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _sync_foreign (id TEXT PRIMARY KEY)`);
    let device = this.state("device");
    if (!device) { device = newDeviceId(); this.setState("device", device); }
    this.device = device;
    this.clock = new Clock(device);
    this.enabled = this.state("enabled") === "1";
    this.synced = this.enabled || this.state("synced") === "1";
    this.repairSequences();
    this.reload();
  }

  /** Where the clock stands, read again after the tables were replaced (joining). */
  reload() {
    this.observeLatestClock();
    this.clock.observe(this.state("clock") ?? undefined);
  }

  private observeLatestClock() {
    this.clock.observe((this.sql.prepare("SELECT MAX(at) AS at FROM _sync_meta").get() as { at: string | null }).at ?? undefined);
  }

  /** Older writers could reuse a sequence. Requeue the state above existing cursors when a collision is found. */
  private repairSequences() {
    if (!this.sql.prepare("SELECT 1 FROM _sync_meta GROUP BY seq HAVING count(*) > 1 LIMIT 1").get()) return;
    this.sql.exec(`WITH ordered AS MATERIALIZED (
      SELECT id, (SELECT max(seq) FROM _sync_meta) + row_number() OVER (ORDER BY seq, id) AS next
      FROM _sync_meta
      WHERE EXISTS (SELECT 1 FROM _sync_meta GROUP BY seq HAVING count(*) > 1 LIMIT 1)
    ) UPDATE _sync_meta SET seq = ordered.next FROM ordered WHERE _sync_meta.id = ordered.id`);
  }

  /** The clock as far as it has gone, kept before the sync state is cleared (joining, leaving), so it never goes back. */
  keepClock() {
    this.setState("clock", this.clock.now());
  }

  state(key: string): string | null {
    return (this.sql.prepare("SELECT value FROM _sync_state WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }

  setState(key: string, value: string | null) {
    if (value === null) this.sql.prepare("DELETE FROM _sync_state WHERE key = ?").run(key);
    else this.sql.prepare("INSERT INTO _sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  tracks(table: string): boolean {
    return this.enabled && !LOCAL_TABLES.has(table);
  }

  meta(id: string): (Meta & { tbl: string; seq: number; via: string | null }) | null {
    const row = this.sql.prepare("SELECT tbl, seq, alive, lifeAt, resetAt, clocks, via FROM _sync_meta WHERE id = ?").get(id) as
      { tbl: string; seq: number; alive: number; lifeAt: string; resetAt: string; clocks: string; via: string | null } | undefined;
    return row ? { tbl: row.tbl, seq: row.seq, alive: Boolean(row.alive), lifeAt: row.lifeAt, resetAt: row.resetAt, clocks: JSON.parse(row.clocks), via: row.via } : null;
  }

  /** `at` is the newest clock this document's state has held: it never goes down, even when an older delete wins. */
  write(id: string, tbl: string, meta: Meta, via: string | null) {
    const at = maxClock(meta.lifeAt, meta.resetAt, ...Object.values(meta.clocks));
    // Allocate the sequence inside the write so every connection sees the same ordering.
    this.sql.prepare(`INSERT INTO _sync_meta (id, tbl, seq, alive, lifeAt, resetAt, clocks, via, at)
      VALUES (?, ?, (SELECT coalesce(max(seq), 0) + 1 FROM _sync_meta), ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET tbl = excluded.tbl, seq = excluded.seq, alive = excluded.alive, lifeAt = excluded.lifeAt, resetAt = excluded.resetAt, clocks = excluded.clocks, via = excluded.via, at = max(at, excluded.at)`)
      .run(id, tbl, meta.alive ? 1 : 0, meta.lifeAt, meta.resetAt, JSON.stringify(meta.clocks), via, at);
  }

  /**
   * A write made here. `fields` are the fields it set or removed; `all` the
   * document's fields after it, used when this document has no sync state yet
   * (it then counts as written whole, now, so another computer gets all of it).
   */
  record(kind: "insert" | "replace" | "patch" | "delete", table: string, id: string, fields: string[], all: string[] = fields) {
    if (!this.tracks(table)) return;
    this.observeLatestClock();
    const now = this.clock.now();
    const current = this.meta(id);
    let meta: Meta;
    if (kind === "insert" || (!current && kind !== "delete")) {
      meta = { alive: true, lifeAt: now, resetAt: now, clocks: Object.fromEntries((kind === "insert" ? fields : all).map((field) => [field, now])) };
    } else if (kind === "delete") {
      meta = { alive: false, lifeAt: now, resetAt: current?.resetAt ?? now, clocks: {} };
    } else if (kind === "replace") {
      meta = { alive: current!.alive, lifeAt: current!.lifeAt, resetAt: now, clocks: Object.fromEntries(fields.map((field) => [field, now])) };
    } else {
      if (!fields.length) return;
      meta = { ...current!, clocks: { ...current!.clocks, ...Object.fromEntries(fields.map((field) => [field, now])) } };
    }
    this.write(id, table, meta, null);
  }

  /**
   * Before the sync state is cleared (leaving): which files' paths another computer wrote, so they stay
   * that computer's (lib/sync.ts, fileHere). Inside the caller's transaction.
   */
  keepForeign() {
    this.sql.exec("DELETE FROM _sync_foreign");
    this.sql.prepare(`INSERT OR IGNORE INTO _sync_foreign (id) SELECT id FROM _sync_meta WHERE alive = 1 AND tbl IN ('library', 'chatAttachments')
      AND substr(coalesce(json_extract(clocks, '$.localPath'), lifeAt), 14) <> ?`).run(this.device);
    this.sql.exec("DELETE FROM _sync_foreign WHERE id NOT IN (SELECT id FROM _ids)");
  }

  /**
   * Turning sync on again: those paths keep a writer that is no computer here, so they stay another computer's
   * (fileHere) until a write here sets them. Inside the caller's transaction, after the backfill.
   */
  adoptForeign() {
    const ids = this.sql.prepare("SELECT id FROM _sync_foreign").all() as Array<{ id: string }>;
    for (const { id } of ids) {
      const meta = this.meta(id);
      if (!meta?.clocks.localPath) continue;
      // Newer than the backfill's reset, so it survives the merge everywhere; its writer is no computer.
      const clock = `${this.clock.now().slice(0, 13)}${"0".repeat(16)}`;
      this.write(id, meta.tbl, { ...meta, clocks: { ...meta.clocks, localPath: clock } }, null);
    }
    this.sql.exec("DELETE FROM _sync_foreign");
  }

  foreign(id: string): boolean {
    return Boolean(this.sql.prepare("SELECT 1 AS found FROM _sync_foreign WHERE id = ?").get(id));
  }

  /** The device whose write last set this field (or created the document); empty when not synced. */
  writerOf(id: string, field?: string): string {
    const meta = this.meta(id);
    if (!meta) return "";
    const clock = (field && meta.clocks[field]) || meta.lifeAt;
    return clock.slice(13);
  }

  /** Changes after `since`, in order, leaving out those that came from `except`. */
  changesSince(since: number, except: string, limit: number): Array<{ id: string; tbl: string; seq: number } & Meta> {
    const rows = this.sql.prepare("SELECT id, tbl, seq, alive, lifeAt, resetAt, clocks FROM _sync_meta WHERE seq > ? AND (via IS NULL OR via <> ?) ORDER BY seq LIMIT ?")
      .all(since, except, limit) as Array<{ id: string; tbl: string; seq: number; alive: number; lifeAt: string; resetAt: string; clocks: string }>;
    return rows.map((row) => ({ id: row.id, tbl: row.tbl, seq: row.seq, alive: Boolean(row.alive), lifeAt: row.lifeAt, resetAt: row.resetAt, clocks: JSON.parse(row.clocks) }));
  }

  /** The newest change number; what a cursor reaches when nothing more is waiting. */
  latest(): number {
    return (this.sql.prepare("SELECT coalesce(max(seq), 0) AS seq FROM _sync_meta").get() as { seq: number }).seq;
  }
}
