import { ORDINARY_NOTES, RUNNER_BY_TOKEN, noteWriteTags, runnerWriteTags } from "../lib/notes-read-dependencies";
import { randomBytes } from "node:crypto";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { protectCredential } from "../convex/lib/credential-encryption";
import { migrateCredentialDatabase } from "./credential-encryption";
import { merge, senderHasAll, SINGLETON_TABLES, singletonId, type Meta, type WireRow } from "./sync/core";
import type { Tracker } from "./sync/tracker";

/**
 * Perry's documents, in SQLite on this machine.
 *
 * The backend in convex/ was written against Convex's `ctx.db`, and uses a
 * small slice of it: get, insert, patch, replace, delete, normalizeId, and
 * query with withIndex (eq and range bounds), order, filter, first, unique,
 * collect and take, plus search indexes and vector indexes (an action's
 * ctx.vectorSearch). This is that slice, so the same functions run here
 * unchanged.
 *
 * Each table is a SQLite table of JSON documents; each schema index is an
 * index on the same json_extract expressions the queries use, followed by
 * _creationTime, which is how Convex orders ties. Every id is recorded with its
 * table, so get() needs only the id, as in Convex.
 *
 * A search index is an FTS5 table kept in step with its documents by SQLite
 * triggers, so whatever writes a document (this code, an import, an older
 * Perry after a downgrade) keeps it current; it is rebuilt from the documents
 * when it is new or does not add up. A vector index keeps each document's
 * vector out of its JSON, as raw float32 in a table of its own, and searches
 * them in this process (VectorIndex): one SQLite file either way.
 */

export type Value = null | boolean | number | string | Value[] | { [key: string]: Value | undefined };
export type Doc = { _id: string; _creationTime: number } & Record<string, unknown>;
export type IndexDef = { name: string; fields: string[] };
export type SearchDef = { name: string; searchField: string; filterFields: string[] };
export type VectorDef = { name: string; vectorField: string; dimensions: number; filterFields: string[] };
export type TableDef = { indexes: IndexDef[]; searchIndexes: SearchDef[]; vectorIndexes?: VectorDef[] };

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const docTable = (table: string) => quote(`doc_${table}`);
const searchTable = (table: string, index: string) => quote(`_search_${table}_${index}`);
const searchIds = (table: string, index: string) => quote(`_search_${table}_${index}_ids`);
const searchVocab = (table: string, index: string) => quote(`_search_${table}_${index}_vocab`);
const vectorTable = (table: string, index: string) => quote(`_vector_${table}_${index}`);
/** The expression an index is built on, and a query must use verbatim for SQLite to pick the index. */
const extract = (field: string) => `json_extract(doc, '$.${field.replace(/'/g, "''")}')`;

/** Values as SQLite compares them: json_extract gives 1 and 0 for true and false. */
function param(value: unknown): SQLInputValue {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || value === null) return value;
  return JSON.stringify(value);
}

function newId(): string {
  // 26 characters of base32, like Convex's ids in spirit: opaque and unguessable.
  const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
  const bytes = randomBytes(26);
  let id = "";
  for (const byte of bytes) id += alphabet[byte % 32];
  return id;
}

function fieldOf(doc: Doc, path: string): unknown {
  let value: unknown = doc;
  for (const part of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return a === b;
  if (typeof a !== "object" || typeof b !== "object") return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

// --- Filters: q.eq(q.field("x"), 1), q.and(...), … ---------------------------

type Expr = { op: string; args: unknown[] } | { field: string };
const isExpr = (value: unknown): value is Expr => typeof value === "object" && value !== null && ("op" in value || "field" in value) && Object.keys(value).length <= 2;

const filterBuilder = {
  field: (field: string) => ({ field }),
  eq: (a: unknown, b: unknown) => ({ op: "eq", args: [a, b] }),
  neq: (a: unknown, b: unknown) => ({ op: "neq", args: [a, b] }),
  lt: (a: unknown, b: unknown) => ({ op: "lt", args: [a, b] }),
  lte: (a: unknown, b: unknown) => ({ op: "lte", args: [a, b] }),
  gt: (a: unknown, b: unknown) => ({ op: "gt", args: [a, b] }),
  gte: (a: unknown, b: unknown) => ({ op: "gte", args: [a, b] }),
  and: (...args: unknown[]) => ({ op: "and", args }),
  or: (...args: unknown[]) => ({ op: "or", args }),
  not: (a: unknown) => ({ op: "not", args: [a] }),
  /** Not Convex's: a field's text holds these words as written (convex/lib/rows.ts). */
  contains: (a: unknown, b: unknown) => ({ op: "contains", args: [a, b] }),
};

function evaluate(expr: unknown, doc: Doc): unknown {
  if (!isExpr(expr)) return expr;
  if ("field" in expr) return fieldOf(doc, expr.field);
  const values = expr.args.map((arg) => evaluate(arg, doc));
  const [a, b] = values as [never, never];
  switch (expr.op) {
    case "eq": return same(a, b);
    case "neq": return !same(a, b);
    case "lt": return a < b;
    case "lte": return a <= b;
    case "gt": return a > b;
    case "gte": return a >= b;
    case "and": return values.every(Boolean);
    case "or": return values.some(Boolean);
    case "not": return !a;
    case "contains": return typeof a === "string" && (a as string).includes(b);
    default: throw new Error(`Unsupported filter operator: ${expr.op}`);
  }
}

// --- Word search (FTS5) ------------------------------------------------------

/**
 * How words are split, for every language: letters, digits and the marks
 * that Devanagari, Telugu and other scripts write vowels with stay in a word;
 * accents are ignored ("cafe" finds "café").
 */
const TOKENIZER = `unicode61 remove_diacritics 2 categories 'L* N* Co M*'`;
/** Bumped when the index's shape changes, so it is built again from the documents. */
const SEARCH_VERSION = "fts5-1";
/** A word in more than this share of the documents says little; it is left out when the query has rarer ones. */
const COMMON_SHARE = 0.04;

/** The words of a query as FTS5 phrases: each quoted, the last one also as a prefix while it is still typed. */
export function searchTerms(text: string): string[] {
  const chunks = text.normalize("NFKC").split(/[\s'’"“”()[\]{}<>,;:!?¿¡|/\\*^~`]+/u).map((chunk) => chunk.replace(/^[.\-–—_]+|[.\-–—_]+$/g, "")).filter((chunk) => /[\p{L}\p{N}]/u.test(chunk));
  return [...new Set(chunks.map((chunk) => chunk.toLocaleLowerCase()))].slice(0, 32);
}
const phrase = (term: string) => `"${term.replace(/"/g, '""')}"`;

// --- The store ---------------------------------------------------------------

/** How many compiled statements a store keeps; past it, the least recently used goes. */
const STATEMENT_CACHE = 256;

export class Store {
  private lastCreation = 0;
  /**
   * Compiled statements by their SQL, so each is compiled once instead of on every read and write (compiling was a fifth
   * of the server's CPU under load). One being iterated is lent to that iteration alone: the same SQL asked for
   * meanwhile is compiled afresh, and that one is kept from then on.
   */
  private statements = new Map<string, StatementSync>();
  private iterating = new WeakSet<StatementSync>();
  private vectors = new Map<string, VectorIndex>();
  /** Two-way sync's record of each write (server/sync/tracker.ts); set by the runtime. */
  sync: Tracker | null = null;

  constructor(readonly sql: DatabaseSync, readonly tables: Record<string, TableDef>) {
    // Before any reads, imports or snapshots; also scrubs old freelist/WAL pages.
    if (tables.vault || tables.secrets) migrateCredentialDatabase(sql);
    // journal_size_limit: a WAL that grew while a long read held it back is cut back to 32 MB once checkpointed,
    // rather than keeping its largest size on disk for good.
    sql.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON; PRAGMA journal_size_limit = 33554432;");
    sql.exec(`CREATE TABLE IF NOT EXISTS _ids (id TEXT PRIMARY KEY, tbl TEXT NOT NULL) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS _indexes (name TEXT PRIMARY KEY, version TEXT NOT NULL)`);
    for (const [table, def] of Object.entries(tables)) {
      sql.exec(`CREATE TABLE IF NOT EXISTS ${docTable(table)} (_id TEXT PRIMARY KEY, _creationTime REAL NOT NULL, doc TEXT NOT NULL)`);
      sql.exec(`CREATE INDEX IF NOT EXISTS ${quote(`i_${table}_by_creation_time`)} ON ${docTable(table)} (_creationTime)`);
      for (const index of def.indexes) {
        sql.exec(`CREATE INDEX IF NOT EXISTS ${quote(`i_${table}_${index.name}`)} ON ${docTable(table)} (${[...index.fields.map(extract), "_creationTime"].join(", ")})`);
      }
      for (const index of def.searchIndexes) this.ensureSearch(table, index);
      for (const index of def.vectorIndexes ?? []) {
        sql.exec(`CREATE TABLE IF NOT EXISTS ${vectorTable(table, index.name)} (rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, vec BLOB NOT NULL)`);
        // A deleted document's vector goes with it, whoever deletes it.
        sql.exec(`CREATE TRIGGER IF NOT EXISTS ${quote(`_vector_${table}_${index.name}_ad`)} AFTER DELETE ON ${docTable(table)} BEGIN DELETE FROM ${vectorTable(table, index.name)} WHERE id = old._id; END`);
        this.vectors.set(`${table}:${index.name}`, new VectorIndex(sql, table, index));
      }
    }
  }

  /**
   * A search index: its FTS5 table, the ids its rows stand for, and the
   * triggers that keep both in step with the documents. Built from the
   * documents when new, when its shape changed, or when its count of rows is
   * not the documents' (an older Perry ran without the triggers); that is
   * derived data, so nothing of the owner's is touched.
   */
  private ensureSearch(table: string, index: SearchDef) {
    const name = `search:${table}:${index.name}`;
    const version = `${SEARCH_VERSION}:${index.searchField}:${TOKENIZER}`;
    const known = (this.prepare("SELECT version FROM _indexes WHERE name = ?").get(name) as { version: string } | undefined)?.version;
    const fts = searchTable(table, index.name);
    const ids = searchIds(table, index.name);
    const field = extract(index.searchField).replace("doc,", "new.doc,");
    const prefix = `_search_${table}_${index.name}`;
    if (known !== version) {
      for (const suffix of ["ai", "au", "ad"]) this.sql.exec(`DROP TRIGGER IF EXISTS ${quote(`${prefix}_${suffix}`)}`);
      this.sql.exec(`DROP TABLE IF EXISTS ${searchVocab(table, index.name)}`);
      this.sql.exec(`DROP TABLE IF EXISTS ${fts}`);
      this.sql.exec(`DROP TABLE IF EXISTS ${ids}`);
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS ${ids} (rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)`);
    this.sql.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(body, tokenize = "${TOKENIZER}", prefix = '2 3')`);
    this.sql.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${searchVocab(table, index.name)} USING fts5vocab(${fts}, 'row')`);
    this.sql.exec(`CREATE TRIGGER IF NOT EXISTS ${quote(`${prefix}_ai`)} AFTER INSERT ON ${docTable(table)} BEGIN
      INSERT OR IGNORE INTO ${ids} (id) VALUES (new._id);
      INSERT INTO ${fts} (rowid, body) SELECT rowid, coalesce(${field}, '') FROM ${ids} WHERE id = new._id;
    END`);
    this.sql.exec(`CREATE TRIGGER IF NOT EXISTS ${quote(`${prefix}_au`)} AFTER UPDATE OF doc ON ${docTable(table)}
      WHEN ${field.replace("new.doc,", "old.doc,")} IS NOT ${field} BEGIN
      DELETE FROM ${fts} WHERE rowid = (SELECT rowid FROM ${ids} WHERE id = new._id);
      INSERT OR IGNORE INTO ${ids} (id) VALUES (new._id);
      INSERT INTO ${fts} (rowid, body) SELECT rowid, coalesce(${field}, '') FROM ${ids} WHERE id = new._id;
    END`);
    this.sql.exec(`CREATE TRIGGER IF NOT EXISTS ${quote(`${prefix}_ad`)} AFTER DELETE ON ${docTable(table)} BEGIN
      DELETE FROM ${fts} WHERE rowid = (SELECT rowid FROM ${ids} WHERE id = old._id);
      DELETE FROM ${ids} WHERE id = old._id;
    END`);
    const counts = this.prepare(`SELECT (SELECT count(*) FROM ${docTable(table)}) AS docs, (SELECT count(*) FROM ${ids}) AS indexed`).get() as { docs: number; indexed: number };
    if (known === version && counts.docs === counts.indexed) return;
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.sql.exec(`DELETE FROM ${fts}`);
      this.sql.exec(`DELETE FROM ${ids}`);
      this.sql.exec(`INSERT INTO ${ids} (id) SELECT _id FROM ${docTable(table)} ORDER BY _creationTime`);
      this.sql.exec(`INSERT INTO ${fts} (rowid, body) SELECT i.rowid, coalesce(${extract(index.searchField).replace("doc,", "d.doc,")}, '') FROM ${ids} i JOIN ${docTable(table)} d ON d._id = i.id`);
      this.prepare("INSERT INTO _indexes (name, version) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET version = excluded.version").run(name, version);
      this.sql.exec("COMMIT");
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  /** The FTS5 query for a search: its rarer words, any of them, best first by BM25. Null when it has none. */
  matchFor(table: string, index: string, text: string): string | null {
    const terms = searchTerms(text);
    if (!terms.length) return null;
    const typing = !/\s$/.test(text);
    const total = (this.prepare(`SELECT count(*) AS n FROM ${searchIds(table, index)}`).get() as { n: number }).n;
    const vocab = this.prepare(`SELECT doc FROM ${searchVocab(table, index)} WHERE term = ?`);
    // A word that splits into several (a code, a date) is kept: it is a phrase, and phrases are rare.
    const common = (term: string) => /^[\p{L}\p{N}\p{M}]+$/u.test(term) && ((vocab.get(term.normalize("NFD").replace(/[̀-ͯ]/g, "")) as { doc: number } | undefined)?.doc ?? 0) > Math.max(50, total * COMMON_SHARE);
    const rare = terms.filter((term) => !common(term));
    const kept = rare.length ? rare : terms;
    const last = terms[terms.length - 1];
    return kept.map((term) => (term === last && typing && /^[\p{L}\p{N}\p{M}]+$/u.test(term) ? `${phrase(term)} OR ${phrase(term)}*` : phrase(term))).join(" OR ");
  }

  /** The vector index of a table, for ctx.vectorSearch. */
  vectorIndex(table: string, index: string): VectorIndex {
    const found = this.vectors.get(`${table}:${index}`);
    if (!found) throw new Error(`No vector index "${index}" on table "${table}".`);
    return found;
  }

  /**
   * A document's vector fields, taken out of what goes into its JSON and kept
   * in their own table: a number array is stored, null or undefined removes it,
   * and a field left out keeps what is there unless the document is replaced.
   */
  private takeVectors(table: string, id: string, fields: Record<string, unknown>, replacing: boolean): Record<string, unknown> {
    const defs = this.tables[table]?.vectorIndexes ?? [];
    if (!defs.length) return fields;
    const rest = { ...fields };
    for (const def of defs) {
      const has = def.vectorField in rest;
      const value = rest[def.vectorField];
      delete rest[def.vectorField];
      if (!has && !replacing) continue;
      this.vectorIndex(table, def.name).put(id, Array.isArray(value) ? value as number[] : null);
    }
    return rest;
  }

  /** A document whose filter fields may have changed, for the vector indexes' copies of them. */
  private touched(table: string, id: string) {
    for (const def of this.tables[table]?.vectorIndexes ?? []) this.vectorIndex(table, def.name).touch(id);
  }

  /** A strictly increasing creation time, so documents made in the same millisecond keep their order. */
  private creationTime(): number {
    const now = Date.now();
    this.lastCreation = now > this.lastCreation ? now : this.lastCreation + 0.001;
    return this.lastCreation;
  }

  /** The compiled statement for this SQL: the kept one, unless an iteration has it now. */
  private prepare(sqlText: string): StatementSync {
    const kept = this.statements.get(sqlText);
    if (kept && !this.iterating.has(kept)) {
      this.statements.delete(sqlText);
      this.statements.set(sqlText, kept);
      return kept;
    }
    // An iteration has the kept one: this one is kept instead, so one dropped unfinished is not held here for good.
    const statement = this.sql.prepare(sqlText);
    this.statements.delete(sqlText);
    this.statements.set(sqlText, statement);
    if (this.statements.size > STATEMENT_CACHE) this.statements.delete(this.statements.keys().next().value!);
    return statement;
  }

  private table(name: string): TableDef {
    const def = this.tables[name];
    if (!def) throw new Error(`No table named "${name}" in the schema.`);
    return def;
  }

  tableOf(id: unknown): string | null {
    if (typeof id !== "string" || !id) return null;
    const row = this.prepare("SELECT tbl FROM _ids WHERE id = ?").get(id) as { tbl: string } | undefined;
    return row?.tbl ?? null;
  }

  /**
   * The table an id argument names, for validation: a document's, or
   * "_storage" for a stored file, whose id lives in _storage (runtime.ts), so
   * v.id("_storage") holds for what ctx.storage.store returned.
   */
  idTable(id: unknown): string | null {
    const table = this.tableOf(id);
    if (table || typeof id !== "string" || !id) return table;
    const file = this.prepare("SELECT 1 AS found FROM _storage WHERE id = ?").get(id) as { found: number } | undefined;
    return file ? "_storage" : null;
  }

  private row(table: string, id: string): Doc | null {
    return this.stored(table, id)?.doc ?? null;
  }

  /** A document, and its JSON as stored. */
  private stored(table: string, id: string): { doc: Doc; text: string } | null {
    const row = this.prepare(`SELECT _id, _creationTime, doc FROM ${docTable(table)} WHERE _id = ?`).get(id) as { _id: string; _creationTime: number; doc: string } | undefined;
    return row ? { doc: { _id: row._id, _creationTime: row._creationTime, ...JSON.parse(row.doc) }, text: row.doc } : null;
  }

  get(id: unknown, reads?: Set<string>): Doc | null {
    const table = this.tableOf(id);
    if (!table) return null;
    reads?.add(table);
    return this.row(table, id as string);
  }

  normalizeId(table: string, id: unknown): string | null {
    return this.tableOf(id) === table ? (id as string) : null;
  }

  insert(table: string, value: Record<string, unknown>, keep?: { _id: string; _creationTime: number }, writes?: Set<string>): string {
    this.table(table);
    // A one-row table's row has one id on every computer, so the same row made on two is one document (sync/core.ts).
    const fixed = !keep && this.sync?.tracks(table) && SINGLETON_TABLES.has(table) ? singletonId(table) : null;
    const id = keep?._id ?? (fixed && !this.tableOf(fixed) ? fixed : newId());
    const { _id: _ignoredId, _creationTime: _ignoredTime, ...given } = value;
    const fields = this.takeVectors(table, id, protectCredential(table, given), false);
    this.prepare("INSERT INTO _ids (id, tbl) VALUES (?, ?)").run(id, table);
    this.prepare(`INSERT INTO ${docTable(table)} (_id, _creationTime, doc) VALUES (?, ?, ?)`)
      .run(id, keep?._creationTime ?? this.creationTime(), JSON.stringify(fields));
    this.touched(table, id);
    if (table === "notes") noteWriteTags(writes, fields);
    if (table === "runners") runnerWriteTags(writes, null, fields);
    this.sync?.record("insert", table, id, Object.keys(given).filter((field) => given[field] !== undefined));
    return id;
  }

  /**
   * The table written, or null when the write changes nothing: its JSON is what is stored and it gives no vector. Then
   * nothing is written, and no table is reported changed, so no device refetches what reads it (pingdotgg/t3code#19429).
   */
  private write(id: string, value: Record<string, unknown>, replacing: boolean, writes?: Set<string>): string | null {
    const table = this.tableOf(id);
    const stored = table ? this.stored(table, id) : null;
    if (!table || !stored) throw new Error(`Document ${id} does not exist.`);
    const current = stored.doc;
    const { _id, _creationTime, ...fields } = replacing ? value : { ...current, ...value };
    // A vector is kept apart from the JSON (takeVectors), and replacing removes one not given: those always write.
    const vectorDefs = this.tables[table]?.vectorIndexes ?? [];
    const vectorsTouched = vectorDefs.length > 0 && (replacing || vectorDefs.some((def) => def.vectorField in value));
    // A field set to undefined is removed, as in Convex.
    const kept = Object.fromEntries(Object.entries(this.takeVectors(table, id, protectCredential(table, fields), replacing)).filter(([, field]) => field !== undefined));
    const text = JSON.stringify(kept);
    if (text === stored.text && !vectorsTouched) return null;
    this.prepare(`UPDATE ${docTable(table)} SET doc = ? WHERE _id = ?`).run(text, id);
    this.touched(table, id);
    if (table === "notes") noteWriteTags(writes, current, kept);
    if (table === "runners") runnerWriteTags(writes, current, kept);
    if (this.sync?.tracks(table)) {
      const vectorFields = new Set((this.tables[table]?.vectorIndexes ?? []).map((def) => def.vectorField));
      const all = [...Object.keys(kept), ...this.vectorFieldsOf(table, id).keys()];
      const { _id: _a, _creationTime: _b, ...given } = value;
      if (replacing) this.sync.record("replace", table, id, all, all);
      // Only what the patch changed: an unchanged field keeps the clock of the write that set it.
      else this.sync.record("patch", table, id, Object.keys(given).filter((field) => vectorFields.has(field) || !same(current[field], given[field])), all);
    }
    return table;
  }

  /** The table written, or null when nothing changed. */
  patch(id: string, value: Record<string, unknown>, writes?: Set<string>): string | null {
    return this.write(id, value, false, writes);
  }

  /** The table written, or null when nothing changed. */
  replace(id: string, value: Record<string, unknown>, writes?: Set<string>): string | null {
    return this.write(id, value, true, writes);
  }

  delete(id: string, writes?: Set<string>): string {
    const table = this.tableOf(id);
    if (!table) throw new Error(`Document ${id} does not exist.`);
    const current = table === "notes" ? this.row(table, id) : null;
    this.prepare(`DELETE FROM ${docTable(table)} WHERE _id = ?`).run(id);
    this.prepare("DELETE FROM _ids WHERE id = ?").run(id);
    if (table === "notes") noteWriteTags(writes, current);
    if (table === "runners") runnerWriteTags(writes, null, null);
    this.touched(table, id);
    this.sync?.record("delete", table, id, []);
    return table;
  }

  // --- Sync (server/sync) --------------------------------------------------------

  /** A document's vectors, by field, as stored (normalized). */
  vectorFieldsOf(table: string, id: string): Map<string, number[]> {
    const found = new Map<string, number[]>();
    for (const def of this.tables[table]?.vectorIndexes ?? []) {
      const row = this.prepare(`SELECT vec FROM ${vectorTable(table, def.name)} WHERE id = ?`).get(id) as { vec: Uint8Array } | undefined;
      if (row) found.set(def.vectorField, [...floatsOf(row.vec)]);
    }
    return found;
  }

  /** A document as another computer is sent it: its fields, vectors included, and its creation time. */
  wireDoc(table: string, id: string): { ct: number; doc: Record<string, unknown> } | null {
    if (!this.tables[table]) return null;
    const row = this.prepare(`SELECT _creationTime, doc FROM ${docTable(table)} WHERE _id = ?`).get(id) as { _creationTime: number; doc: string } | undefined;
    if (!row) return null;
    const doc = JSON.parse(row.doc) as Record<string, unknown>;
    for (const [field, vector] of this.vectorFieldsOf(table, id)) doc[field] = vector;
    return { ct: row._creationTime, doc };
  }

  /**
   * Another computer's version of a document, merged with this one's
   * (sync/core.ts, merge) inside the caller's transaction: the result, its word
   * search and vectors, and the merged sync state. Null when nothing changed here.
   */
  applyRemote(row: WireRow, via: string, writes: Set<string>): { before: Record<string, unknown> | null; after: Record<string, unknown> | null } | null {
    const sync = this.sync!;
    const def = this.tables[row.tbl];
    if (!def) throw new UnknownTable(row.tbl);
    const owner = this.tableOf(row.id);
    if (owner && owner !== row.tbl) { console.error(`[perry] sync: ${row.id} is in ${owner} here and ${row.tbl} there; left as it is`); return null; }
    const existing = owner ? this.row(row.tbl, row.id) : null;
    let before: Record<string, unknown> | null = null;
    if (existing) { const { _id, _creationTime, ...fields } = existing; before = fields; }
    let local: Meta | null = sync.meta(row.id);
    // A document with no sync state counts as written long ago: any change from elsewhere wins over it.
    if (!local && before) local = { alive: true, lifeAt: "0", resetAt: "0", clocks: Object.fromEntries(Object.keys(before).map((field) => [field, "0"])) };
    const merged = merge(local, before, row);
    if (!merged.changed) return null;
    for (const clock of [merged.lifeAt, merged.resetAt, ...Object.values(merged.clocks)]) sync.clock.observe(clock);
    const vectorDefs = def.vectorIndexes ?? [];
    const vectorFields = new Set(vectorDefs.map((index) => index.vectorField));
    let after: Record<string, unknown> | null = null;
    if (merged.alive && merged.doc) {
      after = Object.fromEntries(Object.entries(merged.doc).filter(([field]) => !vectorFields.has(field)));
      if (existing) this.prepare(`UPDATE ${docTable(row.tbl)} SET doc = ? WHERE _id = ?`).run(JSON.stringify(after), row.id);
      else {
        this.prepare("INSERT INTO _ids (id, tbl) VALUES (?, ?)").run(row.id, row.tbl);
        this.prepare(`INSERT INTO ${docTable(row.tbl)} (_id, _creationTime, doc) VALUES (?, ?, ?)`).run(row.id, row.ct ?? this.creationTime(), JSON.stringify(after));
      }
      for (const index of vectorDefs) {
        const field = index.vectorField;
        if (merged.fromRemote.has(field)) this.vectorIndex(row.tbl, index.name).put(row.id, Array.isArray(row.doc?.[field]) ? row.doc![field] as number[] : null);
        else if (local?.clocks[field] && !merged.clocks[field]) this.vectorIndex(row.tbl, index.name).put(row.id, null);
      }
      this.touched(row.tbl, row.id);
    } else if (existing) {
      this.prepare(`DELETE FROM ${docTable(row.tbl)} WHERE _id = ?`).run(row.id);
      this.prepare("DELETE FROM _ids WHERE id = ?").run(row.id);
      this.touched(row.tbl, row.id);
    }
    sync.write(row.id, row.tbl, merged, senderHasAll(merged, row) ? via : null);
    writes.add(row.tbl);
    if (row.tbl === "notes") noteWriteTags(writes, before, after);
    if (row.tbl === "runners") runnerWriteTags(writes, before, after);
    return { before, after };
  }

  /** Sync state for every document already here, as of now: what turning sync on starts from. */
  backfillSync(local: ReadonlySet<string>) {
    const sync = this.sync!;
    const now = sync.clock.now();
    for (const table of Object.keys(this.tables)) {
      if (local.has(table)) continue;
      for (const row of this.prepare(`SELECT _id, doc FROM ${docTable(table)} ORDER BY _creationTime`).all() as Array<{ _id: string; doc: string }>) {
        if (sync.meta(row._id)) continue;
        const fields = [...Object.keys(JSON.parse(row.doc)), ...this.vectorFieldsOf(table, row._id).keys()];
        sync.write(row._id, table, { alive: true, lifeAt: now, resetAt: now, clocks: Object.fromEntries(fields.map((field) => [field, now])) }, null);
      }
    }
  }

  /** Every synced document gone, before taking another computer's (joining). Inside the caller's transaction. */
  clearSynced(local: ReadonlySet<string>) {
    for (const table of Object.keys(this.tables)) {
      if (local.has(table)) continue;
      this.prepare("DELETE FROM _ids WHERE tbl = ?").run(table);
      this.sql.exec(`DELETE FROM ${docTable(table)}`);
      for (const def of this.tables[table].vectorIndexes ?? []) this.sql.exec(`DELETE FROM ${vectorTable(table, def.name)}`);
    }
    for (const index of this.vectors.values()) index.reset();
  }

  query(table: string, reads?: Set<string>): Query {
    this.table(table);
    return new Query(this, table, reads);
  }

  /** Every document of a table, oldest first; for export and import. */
  all(table: string): Doc[] {
    return (this.prepare(`SELECT _id, _creationTime, doc FROM ${docTable(table)} ORDER BY _creationTime`).all() as Array<{ _id: string; _creationTime: number; doc: string }>)
      .map((row) => ({ _id: row._id, _creationTime: row._creationTime, ...JSON.parse(row.doc) }));
  }

  /** @internal how many documents a query's range holds; used by Query. */
  countRows(table: string, where: string[], params: SQLInputValue[]): number {
    return (this.prepare(`SELECT count(*) AS n FROM ${docTable(table)}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`).get(...params) as { n: number }).n;
  }

  /** @internal rows for a query plan; used by Query. */
  rows(sqlText: string, params: SQLInputValue[]): Iterable<Doc> {
    // Started on the first row asked for, and the statement lent until the iteration ends (or is closed early).
    const store = this;
    return (function* () {
      const statement = store.prepare(sqlText);
      store.iterating.add(statement);
      try {
        for (const row of statement.iterate(...params) as Iterable<{ _id: string; _creationTime: number; doc: string }>) {
          yield { _id: row._id, _creationTime: row._creationTime, ...JSON.parse(row.doc) } as Doc;
        }
      } finally { store.iterating.delete(statement); }
    })();
  }
}

type Bound = { field: string; op: "eq" | "gt" | "gte" | "lt" | "lte"; value: unknown };

class RangeBuilder {
  bounds: Bound[] = [];
  eq(field: string, value: unknown) { this.bounds.push({ field, op: "eq", value }); return this; }
  gt(field: string, value: unknown) { this.bounds.push({ field, op: "gt", value }); return this; }
  gte(field: string, value: unknown) { this.bounds.push({ field, op: "gte", value }); return this; }
  lt(field: string, value: unknown) { this.bounds.push({ field, op: "lt", value }); return this; }
  lte(field: string, value: unknown) { this.bounds.push({ field, op: "lte", value }); return this; }
}

class SearchBuilder {
  text = "";
  field = "";
  filters: Bound[] = [];
  search(field: string, text: string) { this.field = field; this.text = text; return this; }
  eq(field: string, value: unknown) { this.filters.push({ field, op: "eq", value }); return this; }
}

const SQL_OP = { eq: "IS", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;

/**
 * SQL that holds for every document `expr` keeps: its equalities of a field and a string, number, boolean, null or
 * undefined, and the words a field contains.
 */
function prefilter(expr: unknown, where: string[], params: SQLInputValue[]) {
  if (!isExpr(expr) || "field" in expr) return;
  if (expr.op === "and") { for (const arg of expr.args) prefilter(arg, where, params); return; }
  if (expr.op === "contains") {
    const [target, words] = expr.args;
    if (!isExpr(target) || !("field" in target) || typeof words !== "string") return;
    where.push(`instr(${extract(target.field)}, ?) > 0`);
    params.push(words);
    return;
  }
  if (expr.op !== "eq") return;
  const [a, b] = expr.args;
  const field = isExpr(a) && "field" in a ? a.field : isExpr(b) && "field" in b ? b.field : null;
  const value = field === null ? undefined : isExpr(a) && "field" in a ? b : a;
  if (field === null || isExpr(value) || (value !== null && value !== undefined && !["string", "number", "boolean"].includes(typeof value))) return;
  if (typeof value === "number" && !Number.isFinite(value)) return;
  const column = field === "_creationTime" || field === "_id" ? field : extract(field);
  if (value === null || value === undefined) { where.push(`${column} IS NULL`); return; }
  where.push(`${column} = ?`);
  params.push(param(value));
}

export class Query implements AsyncIterable<Doc> {
  private indexFields: string[] | null = null;
  private bounds: Bound[] = [];
  private direction: "asc" | "desc" = "asc";
  private filters: unknown[] = [];
  private search: SearchBuilder | null = null;
  private searchName = "";

  constructor(private store: Store, private table: string, private reads?: Set<string>) {}

  withIndex(name: string, range?: (q: RangeBuilder) => RangeBuilder) {
    const def = this.store.tables[this.table];
    const fields = name === "by_creation_time" ? [] : name === "by_id" ? ["_id"] : def.indexes.find((index) => index.name === name)?.fields;
    if (!fields) throw new Error(`No index "${name}" on table "${this.table}".`);
    this.indexFields = fields;
    this.bounds = range ? range(new RangeBuilder()).bounds : [];
    return this;
  }

  withSearchIndex(name: string, build: (q: SearchBuilder) => SearchBuilder) {
    const def = this.store.tables[this.table].searchIndexes.find((index) => index.name === name);
    if (!def) throw new Error(`No search index "${name}" on table "${this.table}".`);
    this.search = build(new SearchBuilder());
    this.searchName = name;
    return this;
  }

  order(direction: "asc" | "desc") {
    this.direction = direction;
    return this;
  }

  filter(predicate: (q: typeof filterBuilder) => unknown) {
    this.filters.push(predicate(filterBuilder));
    return this;
  }

  private track() {
    // Only the exact ordinary-note partition is narrower than a table read.
    // Other queries (including search) keep their conservative table dependency.
    const ordinary = this.table === "notes" && !this.search && this.indexFields?.[0] === "kind"
      && this.bounds.some((bound) => bound.field === "kind" && bound.op === "eq" && bound.value === undefined);
    // A runner looked up by its token: its check-in clock is not part of the answer (runnerWriteTags).
    const byToken = this.table === "runners" && !this.search && this.indexFields?.[0] === "token"
      && this.bounds.some((bound) => bound.field === "token" && bound.op === "eq");
    this.reads?.add(ordinary ? ORDINARY_NOTES : byToken ? RUNNER_BY_TOKEN : this.table);
  }

  /** The range (or a search's equalities) as SQL. */
  private range(): { where: string[]; params: SQLInputValue[] } {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    for (const bound of this.search ? this.search.filters : this.bounds) {
      const column = bound.field === "_creationTime" || bound.field === "_id" ? bound.field : extract(bound.field);
      where.push(`${column} ${SQL_OP[bound.op]} ?`);
      params.push(param(bound.value));
    }
    return { where, params };
  }

  /** How many documents the range holds, none of them read. Not Convex's (convex/lib/rows.ts); it takes no filter or search. */
  async count(): Promise<number> {
    if (this.search || this.filters.length) throw new Error("count() takes an index range, not a filter or a search.");
    this.track();
    const { where, params } = this.range();
    return this.store.countRows(this.table, where, params);
  }

  private *run(limit?: number, offset = 0): Generator<Doc> {
    this.track();
    if (limit === 0) return;
    const { where, params } = this.range();
    // A filter's plain equalities also go to SQLite, so the rows they rule out are never parsed. It lets through at
    // least what the filter keeps (a missing field and null are both NULL to it), and the filter still decides.
    if (!this.search) for (const expr of this.filters) prefilter(expr, where, params);
    const fields = this.indexFields ?? [];
    const dir = this.direction === "desc" ? "DESC" : "ASC";
    // `_id` last: rows two computers made with the same keys and time come in one order on both. A field the range
    // fixes with eq is the same in every row, so it is left out: naming it in ORDER BY keeps SQLite from walking an
    // expression index in order, and it then sorts every matching row (all of a channel's chats for one page of them).
    const fixed = new Set(this.search ? [] : this.bounds.filter((bound) => bound.op === "eq").map((bound) => bound.field));
    const orderBy = [...fields.filter((field) => !fixed.has(field)).map((field) => `${field === "_id" ? "_id" : extract(field)} ${dir}`), `_creationTime ${dir}`, ...(fields.includes("_id") ? [] : [`_id ${dir}`])].join(", ");
    const pushLimit = !this.search && this.filters.length === 0 && limit !== undefined;
    const sqlText = `SELECT _id, _creationTime, doc FROM ${docTable(this.table)}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${orderBy}${pushLimit ? ` LIMIT ${Math.max(0, Math.floor(limit))} OFFSET ${Math.max(0, Math.floor(offset))}` : ""}`;
    const matches = (doc: Doc) => this.filters.every((expr) => Boolean(evaluate(expr, doc)));

    if (this.search) {
      // Any of the query's rarer words, best first by BM25 (Convex ranks its search the same way), within the filters.
      const match = this.store.matchFor(this.table, this.searchName, this.search.text);
      if (!match) return;
      const filters = where.map((clause) => clause.replace(/json_extract\(doc,/g, "json_extract(d.doc,").replace(/^(_creationTime|_id) /, "d.$1 "));
      const cap = Math.min(limit ?? 1024, 1024);
      const searchSql = `SELECT d._id AS _id, d._creationTime AS _creationTime, d.doc AS doc FROM ${searchTable(this.table, this.searchName)} f
        JOIN ${searchIds(this.table, this.searchName)} i ON i.rowid = f.rowid JOIN ${docTable(this.table)} d ON d._id = i.id
        WHERE f.body MATCH ?${filters.length ? ` AND ${filters.join(" AND ")}` : ""} ORDER BY bm25(${searchTable(this.table, this.searchName)}), d._creationTime DESC${this.filters.length ? "" : ` LIMIT ${cap}`}`;
      let count = 0;
      for (const doc of this.store.rows(searchSql, [match, ...params])) {
        if (!matches(doc)) continue;
        yield doc;
        if (++count >= cap) return;
      }
      return;
    }
    let count = 0;
    let skipped = 0;
    for (const doc of this.store.rows(sqlText, params)) {
      if (!matches(doc)) continue;
      if (!pushLimit && skipped++ < offset) continue;
      yield doc;
      if (limit !== undefined && ++count >= limit) return;
    }
  }

  async collect(): Promise<Doc[]> { return [...this.run()]; }
  async take(n: number): Promise<Doc[]> {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("take() needs a non-negative integer.");
    return [...this.run(n)];
  }
  async first(): Promise<Doc | null> {
    // Closed once it has its row: an unfinished statement keeps a read snapshot open,
    // which keeps the WAL from checkpointing and fails the next write once any other
    // connection (a script, a test) has written.
    const rows = this.run(1);
    try { return rows.next().value ?? null; } finally { rows.return(undefined); }
  }
  async unique(): Promise<Doc | null> {
    const found = [...this.run(2)];
    if (found.length > 1) {
      // Two computers can each make the same keyed row while apart; both then take the same one, the first in index order.
      if (this.store.sync?.enabled || this.store.sync?.synced) return found[0];
      throw new Error(`unique() found more than one document in "${this.table}".`);
    }
    return found[0] ?? null;
  }
  async *[Symbol.asyncIterator]() { yield* this.run(); }

  /** Cursor pagination by position in the ordered results, which is all Perry's callers need. */
  async paginate(options: { numItems: number; cursor: string | null }) {
    const start = options.cursor ? Math.max(0, Number(options.cursor) || 0) : 0;
    const count = Math.max(1, Math.floor(options.numItems));
    // Full-text search has its own bounded ranking window; preserve its cursor semantics.
    if (this.search) {
      const all = [...this.run()];
      const page = all.slice(start, start + count);
      return { page, isDone: start + page.length >= all.length, continueCursor: String(start + page.length) };
    }
    const found = [...this.run(count + 1, start)];
    const page = found.slice(0, count);
    return { page, isDone: found.length <= count, continueCursor: String(start + page.length) };
  }
}

// --- Vector search ---------------------------------------------------------------

type VectorFilter = { op: "eq"; field: string; value: unknown } | { op: "or"; args: VectorFilter[] };
const vectorFilterBuilder = {
  eq: (field: string, value: unknown): VectorFilter => ({ op: "eq", field, value }),
  or: (...args: VectorFilter[]): VectorFilter => ({ op: "or", args }),
};
export type VectorQuery = { vector: number[]; limit?: number; filter?: (q: typeof vectorFilterBuilder) => VectorFilter };

/** 32 bits a word, up to 1,024 dimensions. */
const WORDS = 32;
const popcount = (x: number) => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};
const floatsOf = (blob: Uint8Array) => new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));

/**
 * One vector index: each document's vector as raw float32 in a table of its
 * own (never inside the document's JSON), and in this process a bit per
 * dimension of each (its sign, once the mean of all of them is taken away:
 * sentence models put most vectors in one corner, where raw signs say little),
 * with the values of the index's filter fields.
 * A search compares the bits with the query's first, which takes a few
 * milliseconds for 100,000 vectors, and then reads the closest few hundred in
 * full from SQLite to rank them by cosine. So memory stays small (about
 * 140 bytes a vector) and nothing but SQLite holds the vectors.
 *
 * What this process writes marks the documents it touched, and they are read
 * again before the next search, so a write rolled back is never seen; what
 * another process wrote (PRAGMA data_version) loads it all again.
 */
export class VectorIndex {
  private loaded = false;
  private dataVersion = -1;
  private ids: string[] = [];
  private rowids: number[] = [];
  private dims = new Uint16Array(0);
  private bits = new Uint32Array(0);
  private filters: unknown[][] = [];
  private slots = new Map<string, number>();
  private dirty = new Set<string>();
  /** The mean vector of each length, and how many vectors it was taken over: past twice as many, it is taken again. */
  private means = new Map<number, { mean: Float32Array; over: number }>();
  private readonly sql: DatabaseSync;
  private readonly table: string;
  readonly def: VectorDef;

  constructor(sql: DatabaseSync, table: string, def: VectorDef) {
    this.sql = sql;
    this.table = table;
    this.def = def;
  }

  /** Store a document's vector, or with null remove it. Part of the caller's transaction. */
  put(id: string, vector: number[] | null) {
    if (vector === null) {
      this.sql.prepare(`DELETE FROM ${vectorTable(this.table, this.def.name)} WHERE id = ?`).run(id);
    } else {
      if (!vector.length || vector.length > WORDS * 32 || vector.some((x) => typeof x !== "number" || !Number.isFinite(x))) throw new Error(`A vector for ${this.def.name} must be up to ${WORDS * 32} finite numbers.`);
      const norm = Math.hypot(...vector) || 1;
      const floats = new Float32Array(vector.map((x) => x / norm));
      this.sql.prepare(`INSERT INTO ${vectorTable(this.table, this.def.name)} (id, vec) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET vec = excluded.vec`)
        .run(id, new Uint8Array(floats.buffer));
    }
    this.dirty.add(id);
  }

  /** Everything is read again before the next search: its table was replaced. */
  reset() {
    this.loaded = false;
    this.dirty.clear();
  }

  /** A document changed: its filter fields are read again before the next search. */
  touch(id: string) {
    if (this.loaded) this.dirty.add(id);
  }

  /** How many vectors it holds, by the value of its first filter field (the model that made them, for memories). */
  counts(): Record<string, number> {
    this.fresh();
    const counts: Record<string, number> = {};
    for (let slot = 0; slot < this.ids.length; slot++) {
      if (!this.ids[slot]) continue;
      const key = String(this.filters[slot]?.[0] ?? "");
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }

  private selectRows(where = "") {
    const fields = this.def.filterFields.map((field, index) => `${extract(field).replace("doc,", "d.doc,")} AS f${index}`);
    return `SELECT v.rowid AS rowid, v.id AS id, v.vec AS vec${fields.length ? `, ${fields.join(", ")}` : ""} FROM ${vectorTable(this.table, this.def.name)} v JOIN ${docTable(this.table)} d ON d._id = v.id${where}`;
  }

  private place(row: { rowid: number; id: string; vec: Uint8Array } & Record<string, unknown>) {
    const floats = floatsOf(row.vec);
    let slot = this.slots.get(row.id);
    if (slot === undefined) {
      slot = this.ids.length;
      this.slots.set(row.id, slot);
      this.ids.push(row.id);
      this.rowids.push(row.rowid);
      if (slot >= this.dims.length) {
        const size = Math.max(1024, this.dims.length * 2);
        const dims = new Uint16Array(size); dims.set(this.dims); this.dims = dims;
        const bits = new Uint32Array(size * WORDS); bits.set(this.bits); this.bits = bits;
      }
    }
    this.ids[slot] = row.id;
    this.rowids[slot] = row.rowid;
    this.dims[slot] = floats.length;
    this.filters[slot] = this.def.filterFields.map((_, index) => row[`f${index}`] ?? undefined);
    const base = slot * WORDS;
    this.bits.fill(0, base, base + WORDS);
    const mean = this.means.get(floats.length)?.mean;
    for (let d = 0; d < floats.length; d++) if (floats[d] > (mean ? mean[d] : 0)) this.bits[base + (d >>> 5)] |= 1 << (d & 31);
  }

  /** The mean of every vector of each length, in one pass over the table. */
  private takeMeans() {
    const sums = new Map<number, { sum: Float64Array; over: number }>();
    for (const row of this.sql.prepare(`SELECT vec FROM ${vectorTable(this.table, this.def.name)}`).iterate() as Iterable<{ vec: Uint8Array }>) {
      const floats = floatsOf(row.vec);
      const entry = sums.get(floats.length) ?? { sum: new Float64Array(floats.length), over: 0 };
      for (let d = 0; d < floats.length; d++) entry.sum[d] += floats[d];
      entry.over++;
      sums.set(floats.length, entry);
    }
    this.means.clear();
    for (const [dims, { sum, over }] of sums) this.means.set(dims, { mean: Float32Array.from(sum, (x) => x / over), over });
  }

  private remove(id: string) {
    const slot = this.slots.get(id);
    if (slot === undefined) return;
    const last = this.ids.length - 1;
    if (slot !== last) {
      this.ids[slot] = this.ids[last];
      this.rowids[slot] = this.rowids[last];
      this.filters[slot] = this.filters[last];
      this.dims[slot] = this.dims[last];
      this.bits.copyWithin(slot * WORDS, last * WORDS, (last + 1) * WORDS);
      this.slots.set(this.ids[slot], slot);
    }
    this.slots.delete(id);
    this.ids.pop();
    this.rowids.pop();
    this.filters.pop();
    this.dims[last] = 0;
    this.bits.fill(0, last * WORDS, (last + 1) * WORDS);
  }

  /** Up to date with SQLite: everything again after another process wrote, else what this one touched. */
  private fresh() {
    const version = (this.sql.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
    const grown = [...this.means.values()].some((entry) => this.ids.length > entry.over * 2 + 1000) || (!this.means.size && this.ids.length > 1000);
    if (!this.loaded || version !== this.dataVersion || grown) {
      this.takeMeans();
      this.ids = []; this.rowids = []; this.filters = []; this.slots.clear(); this.dims = new Uint16Array(0); this.bits = new Uint32Array(0);
      for (const row of this.sql.prepare(this.selectRows()).iterate() as Iterable<{ rowid: number; id: string; vec: Uint8Array }>) this.place(row);
      this.loaded = true;
      this.dataVersion = version;
      this.dirty.clear();
      return;
    }
    if (!this.dirty.size) return;
    const one = this.sql.prepare(this.selectRows(" WHERE v.id = ?"));
    for (const id of this.dirty) {
      const row = one.get(id) as ({ rowid: number; id: string; vec: Uint8Array } & Record<string, unknown>) | undefined;
      if (row) this.place(row); else this.remove(id);
    }
    this.dirty.clear();
  }

  /** The documents whose vectors are closest to the query's, by cosine, best first; at most 256, as in Convex. */
  search(query: VectorQuery): Array<{ _id: string; _score: number }> {
    this.fresh();
    const limit = Math.max(1, Math.min(query.limit ?? 10, 256));
    const norm = Math.hypot(...query.vector) || 1;
    const target = new Float32Array(query.vector.map((x) => x / norm));
    const filter = query.filter?.(vectorFilterBuilder);
    const fields = this.def.filterFields;
    const passes = (slot: number, expr: VectorFilter): boolean => expr.op === "or"
      ? expr.args.some((arg) => passes(slot, arg))
      : same(this.filters[slot][fields.indexOf(expr.field)] ?? undefined, expr.value ?? undefined);
    const words = Math.ceil(target.length / 32);
    const signs = new Uint32Array(words);
    const mean = this.means.get(target.length)?.mean;
    for (let d = 0; d < target.length; d++) if (target[d] > (mean ? mean[d] : 0)) signs[d >>> 5] |= 1 << (d & 31);
    // The bits first: how many signs differ, for every vector of the query's length that passes the filter.
    const distance = new Uint16Array(this.ids.length).fill(65535);
    const histogram = new Uint32Array(words * 32 + 2);
    let candidates = 0;
    for (let slot = 0; slot < this.ids.length; slot++) {
      if (this.dims[slot] !== target.length || (filter && !passes(slot, filter))) continue;
      let differ = 0;
      const base = slot * WORDS;
      for (let w = 0; w < words; w++) differ += popcount(this.bits[base + w] ^ signs[w]);
      distance[slot] = differ;
      histogram[differ]++;
      candidates++;
    }
    if (!candidates) return [];
    // The closest few hundred by bits are ranked in full: enough that the truly closest are among them.
    const keep = Math.min(candidates, Math.max(RESCORE, limit * 20));
    let threshold = 0;
    for (let seen = 0; threshold < histogram.length; threshold++) { seen += histogram[threshold]; if (seen >= keep) break; }
    const picked: number[] = [];
    for (let slot = 0; slot < this.ids.length; slot++) if (distance[slot] <= threshold) picked.push(slot);
    const bySlot = new Map(picked.map((slot) => [this.rowids[slot], slot]));
    const read = this.sql.prepare(`SELECT rowid, vec FROM ${vectorTable(this.table, this.def.name)} WHERE rowid IN (SELECT value FROM json_each(?))`);
    const scored: Array<{ _id: string; _score: number }> = [];
    for (const row of read.all(JSON.stringify(picked.map((slot) => this.rowids[slot]))) as Array<{ rowid: number; vec: Uint8Array }>) {
      const slot = bySlot.get(row.rowid);
      if (slot === undefined) continue;
      const floats = floatsOf(row.vec);
      let score = 0;
      for (let d = 0; d < floats.length; d++) score += floats[d] * target[d];
      scored.push({ _id: this.ids[slot], _score: score });
    }
    return scored.sort((a, b) => b._score - a._score).slice(0, limit);
  }
}

/** A change named a table this version of Perry does not have: the whole batch is refused (failure-cases.md, 20). */
export class UnknownTable extends Error {
  override name = "UnknownTable";
  constructor(readonly table: string) { super(`This version of Perry has no table named ${table}. Update Perry on this computer to keep syncing.`); }
}

/** How many vectors, closest by their bits, are read in full and ranked by cosine. PERRY_VECTOR_RESCORE changes it. */
const RESCORE = Number(process.env.PERRY_VECTOR_RESCORE) || 600;
