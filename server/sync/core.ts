import { createHash, randomBytes } from "node:crypto";

/**
 * The pieces of two-way sync that know nothing of SQLite or the network:
 * which tables sync, the clock every change is stamped with, and how two
 * versions of one document are merged. See docs/multi-device-sync.md.
 *
 * A document's sync state is a last-writer-wins map: each field has the clock
 * of the write that last set it (or removed it), `resetAt` is the last insert or
 * replace (fields older than it are gone), and `lifeAt`/`alive` say whether it
 * exists, decided by the latest insert or delete. A patch never brings a deleted
 * document back. The same merge runs on every computer, in any order, any
 * number of times, and they all end with the same document.
 */

/** Tables that describe one computer only, never synced (see failure-cases.md, 11). */
export const LOCAL_TABLES: ReadonlySet<string> = new Set([
  // Weekly sources, decisions and outbox stay together. Another peer must
  // never claim an occurrence, even when the executor goes offline.
  "autopilots", "autopilotRuns",
  "updates", "petSetup", "petOpen", "petPairing", "scheduledFailures", "whatsappInbox", "whatsappProtocol", "syncLinks",
  // Hour masks and decaying counts describe use of this Perry. Never merge two computers' histories by last write.
  "rhythm",
  // Push tokens: a phone registers with one computer, and only that one pushes to it.
  "pushTokens", "liveActivities",
  // This computer's own private key for being reached from anywhere, and whether it is on here.
  "anywhere", "writing",
]);

/** Tables of one row: inserted with one fixed id, so the same row made on two computers is one document. */
export const SINGLETON_TABLES: ReadonlySet<string> = new Set(["installation", "petFirstWords", "whatsappLink", "syncSettings"]);

/** Perry's own folders whose files are copied between computers; paths inside them are rewritten to each computer's. */
export const MIRRORED_FOLDERS = ["uploads", "files", "steps"] as const;

/** Files larger than this stay where they are and are fetched when opened. */
export const MIRROR_LIMIT = 128 * 1024 * 1024;

/** Pseudo-tables carried like documents: stored files' metadata and scheduled calls. */
export const STORAGE = "_storage";
export const SCHEDULED = "_scheduled";

const BASE32 = "0123456789abcdefghjkmnpqrstvwxyz";

export function newDeviceId(): string {
  let id = "";
  for (const byte of randomBytes(16)) id += BASE32[byte % 32];
  return id;
}

/** A singleton table's fixed id: shaped like any other id, the same on every computer. */
export function singletonId(table: string): string {
  let id = "";
  for (const byte of createHash("sha256").update(`perry-singleton:${table}`).digest().subarray(0, 26)) id += BASE32[byte % 32];
  return id;
}

// --- Clock ---------------------------------------------------------------------

/**
 * A hybrid logical clock: wall time in milliseconds, a counter for writes in the
 * same millisecond, and the device, so two computers' clocks never tie. Strings
 * compare in clock order. It never goes backwards, even across a restart with
 * the system clock moved back (it starts from the newest clock it wrote), and it
 * moves past every clock it sees from another computer.
 */
export class Clock {
  private ms = 0;
  private counter = 0;
  constructor(readonly device: string) {}

  now(): string {
    const wall = Date.now();
    if (wall > this.ms) { this.ms = wall; this.counter = 0; }
    else if (++this.counter >= 36 ** 4) { this.ms++; this.counter = 0; }
    return format(this.ms, this.counter, this.device);
  }

  observe(clock: string | undefined) {
    if (!clock) return;
    const { ms, counter } = parse(clock);
    if (ms > this.ms || (ms === this.ms && counter > this.counter)) { this.ms = ms; this.counter = counter; }
  }
}

function format(ms: number, counter: number, device: string) {
  return `${ms.toString(36).padStart(9, "0")}${counter.toString(36).padStart(4, "0")}${device}`;
}

export function parse(clock: string): { ms: number; counter: number; device: string } {
  return { ms: parseInt(clock.slice(0, 9), 36) || 0, counter: parseInt(clock.slice(9, 13), 36) || 0, device: clock.slice(13) };
}

export const deviceOf = (clock: string | undefined) => (clock ? clock.slice(13) : "");
export const maxClock = (...clocks: Array<string | undefined>) => clocks.reduce<string>((a, b) => (b && b > a ? b : a), "");

// --- Merge ---------------------------------------------------------------------

export type Meta = { alive: boolean; lifeAt: string; resetAt: string; clocks: Record<string, string> };

/** A document as it travels: its sync state and, while it exists, its fields (vectors included, as arrays). */
export type WireRow = Meta & { id: string; tbl: string; ct?: number; doc?: Record<string, unknown> };

export type Merged = Meta & {
  doc: Record<string, unknown> | null;
  /** Fields whose value now comes from the remote side, and fields that are gone. */
  fromRemote: Set<string>;
  dropped: Set<string>;
  changed: boolean;
};

/**
 * A document's life is the stretch between one insert or delete and the next,
 * named by `lifeAt`. Fields merge only within one life: a newer life (a delete,
 * or the document made again) replaces an older one whole, so an edit made to
 * a life that has since ended never reaches the next one, in whatever order the
 * changes arrive (failure-cases.md, 3).
 */
export function merge(local: Meta | null, localDoc: Record<string, unknown> | null, remote: Meta & { doc?: Record<string, unknown> }): Merged {
  if (local && remote.lifeAt < local.lifeAt) {
    return { ...local, doc: local.alive ? (localDoc ?? {}) : null, fromRemote: new Set(), dropped: new Set(), changed: false };
  }
  const sameLife = local !== null && remote.lifeAt === local.lifeAt;
  const alive = sameLife ? local.alive && remote.alive : remote.alive;
  const lifeAt = remote.lifeAt;
  const resetAt = sameLife ? maxClock(local.resetAt, remote.resetAt) : remote.resetAt;
  const clocks: Record<string, string> = {};
  const doc: Record<string, unknown> = {};
  const fromRemote = new Set<string>();
  const dropped = new Set<string>();
  if (!sameLife && localDoc) for (const field of Object.keys(localDoc)) if (!(remote.alive && remote.doc && field in remote.doc)) dropped.add(field);
  const fields = new Set([...Object.keys(sameLife ? local.clocks : {}), ...Object.keys(remote.clocks)]);
  for (const field of fields) {
    const mine = sameLife ? local?.clocks[field] : undefined;
    const theirs = remote.clocks[field];
    const remoteWins = theirs !== undefined && (mine === undefined || theirs > mine);
    const clock = remoteWins ? theirs! : mine!;
    const value = remoteWins ? remote.doc?.[field] : localDoc?.[field];
    if (clock < resetAt) { if (localDoc && field in localDoc) dropped.add(field); continue; }
    clocks[field] = clock;
    if (remoteWins) fromRemote.add(field);
    if (value !== undefined) doc[field] = value;
    else if (remoteWins && localDoc && field in localDoc) dropped.add(field);
  }
  const finalClocks = alive ? clocks : {};
  const changed = !local || alive !== local.alive || lifeAt !== local.lifeAt || resetAt !== local.resetAt || !sameClocks(local.clocks, finalClocks);
  return { alive, lifeAt, resetAt, clocks: finalClocks, doc: alive ? doc : null, fromRemote, dropped, changed };
}

/**
 * The merge is exactly what the sender has: then it need not be sent back to it. When this computer's own
 * fields won any part of it, the sender lacks them, and it must be sent to every computer, the sender too.
 */
export function senderHasAll(merged: Meta, remote: Meta): boolean {
  return merged.alive === remote.alive && merged.lifeAt === remote.lifeAt && merged.resetAt === remote.resetAt && sameClocks(merged.clocks, remote.alive ? remote.clocks : {});
}

function sameClocks(a: Record<string, string>, b: Record<string, string>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

// --- Paths -----------------------------------------------------------------------

const norm = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
const fold = (path: string, windows: boolean) => (windows ? path.toLowerCase() : path);
const isWindowsPath = (path: string) => /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");

/** A path inside one of Perry's mirrored folders of `home`, as a relative path with forward slashes; null otherwise. */
export function mirroredRelative(home: string, path: string): string | null {
  if (!home || typeof path !== "string") return null;
  const windows = isWindowsPath(home);
  const base = norm(home);
  const full = norm(path);
  if (!fold(full, windows).startsWith(fold(base, windows) + "/")) return null;
  const rel = full.slice(base.length + 1);
  const parts = rel.split("/");
  if (parts.some((part) => part === ".." || part === "." || part === "")) return null;
  // Windows folder names ignore case, as the home comparison above does; the folder is named one way on every computer.
  const folder = (MIRRORED_FOLDERS as readonly string[]).find((name) => fold(parts[0], windows) === name);
  return folder && parts.length > 1 ? [folder, ...parts.slice(1)].join("/") : null;
}

export function joinHome(home: string, rel: string): string {
  const separator = isWindowsPath(home) ? "\\" : "/";
  return `${home.replace(/[\\/]+$/, "")}${separator}${rel.split("/").join(separator)}`;
}

/**
 * Every `localPath` in a document (at any depth), rewritten with `rewrite`:
 * the only field that names a file in Perry's own folders. Workspace paths and
 * files elsewhere on a computer are left as they are.
 */
export function mapLocalPaths(value: unknown, rewrite: (path: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => mapLocalPaths(item, rewrite));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = key === "localPath" && typeof item === "string" ? rewrite(item) : mapLocalPaths(item, rewrite);
  return out;
}

export function localPathsOf(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) localPathsOf(item, found);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "localPath" && typeof item === "string") found.push(item);
      else localPathsOf(item, found);
    }
  }
  return found;
}
