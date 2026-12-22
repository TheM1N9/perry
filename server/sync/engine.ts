import { createHash, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import { commitCredentialKey, credentialKeyConfigured, rekeyCredentialMarker, stageCredentialKey } from "../credential-encryption";
import { envFile, HOME, readRunnerConfig } from "../../runner/home";
import type { Runtime } from "../runtime";
import { ArgumentError } from "../validate";
import type { SyncControl, SyncHandle } from "../../convex/lib/sync";
import { listensOnNetwork, reachableAddresses } from "../../convex/lib/devices";
import { RequestLimitError, requestBytes } from "../request-limits";
import { joinHome, LOCAL_TABLES, localPathsOf, mapLocalPaths, MIRROR_LIMIT, MIRRORED_FOLDERS, mirroredRelative, STORAGE, type WireRow } from "./core";
import { keyFrom, newSecret, open, openBytes, seal, sealBytes, SealError } from "./crypto";

/**
 * Two-way sync between the owner's computers (docs/multi-device-sync.md;
 * every case it must hold is in artifacts/multi-device-sync/failure-cases.md).
 *
 * Each computer keeps all of Perry's data and works on its own. A computer that
 * joined another holds a connection to it: one request at a time that sends
 * what changed here and brings back what changed there, waiting up to 25 seconds
 * when neither side has anything, so a change reaches the other computer in well
 * under a second while both are up. Files a change names are moved before the
 * change, so a document is never anywhere before its file.
 *
 * One computer is main: it runs the crons, the longer scheduled calls, Telegram,
 * triggers and wake timers. While it is off (two minutes unheard), the next
 * computer takes those over, unless takeover is turned off.
 */

const PROTOCOL = 1;
const LONG_POLL_MS = 25_000;
const FAILOVER_MS = 120_000;
const SETTLE_MS = 10_000;
const MAX_SKEW_MS = 30_000;
const MESSAGE_AGE_MS = 5 * 60_000;
const PAIRING_MS = 10 * 60_000;
const PAIRING_MISSES = 10;
const HEARTBEAT_MS = 60_000;
const ROLE_MS = 2_000;
const REPORT_MS = 15_000;
const CACHE_FILES = 200;
/** A file travels in parts of this size, so one of any size never sits whole in memory. */
const CHUNK = 8 * 1024 * 1024;
/** Request bodies, read only once the sender is known: a join, a control request, a file sent ahead. */
const JOIN_LIMIT = 64 * 1024;
const CONTROL_LIMIT = 32 * 1024 * 1024;
const MAX_PUTS = 4;
/** How long a computer removed from sync can still be told so, with proof. */
const REMOVED_KEEP_MS = 180 * 86_400_000;
/** Files' content hashes, by path, size and time, so a file named again is not read again. */
const HASHES_KEPT = 2000;
/** A join's folders moved into its backup and not yet known to have committed (`recoverJoin`). */
const JOIN_RECORD = join(HOME, "sync", "join-moved.json");

type Peer = {
  device: string; name: string; secret: string; urls: string[]; url: string | null; home: string;
  dials: boolean; cursor: number; acked: number; heardAt: number; exchangedAt: number;
  /** Joined it and not yet caught up with all it holds: this computer's data is partial, so it does no main duties. */
  behind: boolean;
};
/** Sync state naming a computer this one joined and has not yet caught up with, kept across restarts. */
const BEHIND = (device: string) => `behind:${device}`;
/** A file in Perry's own folders carries its content's hash, so a file changed at the same path is sent again. */
type FileRef = { kind: "storage"; id: string; sha256?: string } | { kind: "home"; rel: string; sha256?: string };
type Wanted = FileRef | { kind: "row"; table: string; id: string };
/** Part of a file, from `offset`; `ahead`, only if it is small enough to copy ahead of the change naming it. */
type FileRequest = { ref: Wanted; offset: number; ahead: boolean };
/** `urls`: where the sender can be reached, so a computer it connects to can fetch files from it too. */
type Hello = { device: string; name: string; platform: string; home: string; schema: string; protocol: number; at: number; urls?: string[] };
/** `hashes`: the content hash of each file in Perry's folders the rows name, by its path inside them. */
type Hashes = Record<string, string>;
type ExchangeRequest = Hello & { since: number; push: WireRow[]; pushUpTo: number; wait: boolean; hashes?: Hashes };
type ExchangeReply = { at: number; received: number; schema: string; home: string; name: string; rows: WireRow[]; upTo: number; more: boolean; applied: number; hashes?: Hashes; error?: "version" | "clock" };
type DialLoop = { stop: AbortController; exchange: { abort: AbortController; idle: boolean } | null };

export class Removed extends Error { override name = "Removed"; }
class Unreachable extends Error { override name = "Unreachable"; }

const refKey = (ref: FileRef) => (ref.kind === "storage" ? `s:${ref.id}` : `h:${ref.rel}${ref.sha256 ? `:${ref.sha256}` : ""}`);

/** Folders moved into a join's backup, put back; each only while it is still there, so twice is harmless. */
function putBackMoves(moves: Array<[string, string]>) {
  for (const [from, to] of [...moves].reverse()) {
    if (!existsSync(to)) continue;
    try {
      // The empty folder made in its place goes; anything written there meanwhile is kept beside the backup.
      if (existsSync(from)) { try { rmdirSync(from); } catch { renameSync(from, `${to}-during-join`); } }
      renameSync(to, from);
    } catch (error) { console.error(`[perry] sync: could not put ${from} back from ${to}: ${String(error)}`); }
  }
}

function sizeOf(path: string): number | null {
  try { return statSync(path).size; } catch { return null; }
}

function readPart(path: string, start: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    let read = 0;
    while (read < length) {
      const got = readSync(fd, bytes, read, length - read, start + read);
      if (!got) break;
      read += got;
    }
    return read === length ? bytes : bytes.subarray(0, read);
  } finally { closeSync(fd); }
}

export class SyncEngine implements SyncControl {
  readonly device: string;
  private readonly peers = new Map<string, Peer>();
  private readonly loops = new Map<string, DialLoop>();
  private readonly shutdown = new AbortController();
  private readonly reported = new Map<string, { key: string; at: number }>();
  private acting = false;
  private settleAt = 0;
  private actingSince = 0;
  private actingDevice: string | null = null;
  private roleState: { primary?: string; takeover: boolean; devices: Array<{ device: string; seenAt: number; removedAt?: number; home: string }> } = { takeover: true, devices: [] };
  private stopped = false;
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private roleTimer: ReturnType<typeof setInterval> | null = null;
  private localPetId: string | null = null;
  private schemaHash: string;
  private noticeText: string | null = null;
  private joining = false;
  private clearedSetupCredentialKey = false;
  private onChange = (tables: string[]) => this.localChange(tables);
  private roleListeners = new Set<() => void>();
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private putting = 0;
  private readonly fetching = new Map<string, Promise<string | null>>();
  private readonly hashes = new Map<string, { size: number; mtime: number; hash: string }>();

  constructor(private readonly runtime: Runtime) {
    this.device = runtime.sync.device;
    // Every table's fields, validators and indexes: computers whose data differs in shape do not sync (failure-cases.md, 19).
    this.schemaHash = createHash("sha256").update(JSON.stringify({ PROTOCOL, schema: runtime.schemaHash })).digest("hex").slice(0, 32);
  }

  // --- Lifecycle -----------------------------------------------------------------

  async start() {
    await this.runtime.exclusive(() => {
      const sql = this.runtime.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS _sync_peers (device TEXT PRIMARY KEY, name TEXT NOT NULL, secret TEXT NOT NULL, urls TEXT NOT NULL, url TEXT, home TEXT NOT NULL, dials INTEGER NOT NULL, cursor INTEGER NOT NULL, acked INTEGER NOT NULL, heardAt REAL NOT NULL, joinedAt REAL NOT NULL)`);
      sql.exec(`CREATE TABLE IF NOT EXISTS _sync_pairing (id INTEGER PRIMARY KEY CHECK(id = 1), secret TEXT NOT NULL, expiresAt REAL NOT NULL, misses INTEGER NOT NULL)`);
      // Computers this one stopped syncing with, and the secret it shared with each, to tell them so with proof (40).
      sql.exec(`CREATE TABLE IF NOT EXISTS _sync_removed (device TEXT PRIMARY KEY, secret TEXT NOT NULL, at REAL NOT NULL)`);
      sql.prepare("DELETE FROM _sync_removed WHERE at < ?").run(Date.now() - REMOVED_KEEP_MS);
      this.noticeText = this.runtime.sync.state("notice");
      this.loadPeers();
    });
    const handle: SyncHandle = {
      enabled: () => this.runtime.sync.enabled,
      device: () => this.device,
      writerOf: (id, field) => this.runtime.sync.writerOf(id, field),
      foreign: (id) => this.runtime.sync.foreign(id),
      mirrored: (path) => mirroredRelative(HOME, path) !== null,
      localPet: () => this.localPetId,
      primary: () => this.isPrimary(),
    };
    Object.assign(globalThis, { __perrySync: handle, __perrySyncControl: this });
    this.runtime.roles = { primary: () => this.isPrimary(), silentPeers: (grace) => this.silentPeers(grace) };
    this.runtime.events.on("change", this.onChange);
    this.cleanStaging();
    this.recoverJoin();
    // Removed by another computer before it last stopped: it stays removed (failure-cases.md, 40).
    if (this.runtime.sync.enabled && !await this.prepareHere(false)) await this.removedHere("Another of your computers removed this one from sync.");
    await this.evaluateRole();
    if (this.stopped) return;
    this.keepRoleTimer();
    this.timers.push(setInterval(() => void this.heartbeat(), HEARTBEAT_MS));
    for (const peer of this.peers.values()) if (peer.dials) this.dial(peer);
  }

  async stop() {
    this.stopped = true;
    this.shutdown.abort();
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    this.keepRoleTimer();
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.runtime.events.off("change", this.onChange);
    for (const loop of this.loops.values()) loop.stop.abort();
    this.loops.clear();
  }

  /** Called whenever this computer starts or stops acting as main. */
  onRole(listener: () => void): () => void {
    this.roleListeners.add(listener);
    return () => this.roleListeners.delete(listener);
  }

  private loadPeers() {
    this.peers.clear();
    const rows = this.runtime.sql.prepare("SELECT * FROM _sync_peers").all() as Array<Record<string, unknown>>;
    for (const row of rows) {
      this.peers.set(String(row.device), {
        device: String(row.device), name: String(row.name), secret: String(row.secret), urls: JSON.parse(String(row.urls)), url: row.url ? String(row.url) : null,
        home: String(row.home), dials: Boolean(row.dials), cursor: Number(row.cursor), acked: Number(row.acked), heardAt: Number(row.heardAt), exchangedAt: 0,
        behind: this.runtime.sync.state(BEHIND(String(row.device))) === "1",
      });
    }
  }

  private savePeer(peer: Peer) {
    this.runtime.sql.prepare(`INSERT INTO _sync_peers (device, name, secret, urls, url, home, dials, cursor, acked, heardAt, joinedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device) DO UPDATE SET name = excluded.name, secret = excluded.secret, urls = excluded.urls, url = excluded.url, home = excluded.home, dials = excluded.dials, cursor = excluded.cursor, acked = excluded.acked, heardAt = excluded.heardAt`)
      .run(peer.device, peer.name, peer.secret, JSON.stringify(peer.urls), peer.url, peer.home, peer.dials ? 1 : 0, peer.cursor, peer.acked, peer.heardAt, Date.now());
  }

  private persist(peer: Peer) {
    return this.runtime.exclusive(() => { if (this.peers.get(peer.device) === peer) this.savePeer(peer); });
  }

  private hello(): Hello {
    return { device: this.device, name: this.name(), platform: process.platform, home: HOME, schema: this.schemaHash, protocol: PROTOCOL, at: Date.now(), urls: this.addresses() };
  }

  /** Where other computers can reach this one: nowhere while the server listens on this computer alone. */
  private addresses() {
    if (!listensOnNetwork()) return [];
    const port = Number(process.env.PERRY_PORT ?? process.env.PORT ?? 7377);
    return reachableAddresses().map(({ address }) => `http://${address}:${port}`);
  }

  private name() {
    return readRunnerConfig().name ?? hostname();
  }

  schema() { return this.schemaHash; }
  notice() { return this.noticeText; }

  // --- Roles -----------------------------------------------------------------------

  private heard(device: string): number {
    if (device === this.device) return Date.now();
    const direct = this.peers.get(device)?.heardAt ?? 0;
    const replicated = this.roleState.devices.find((row) => row.device === device)?.seenAt ?? 0;
    return Math.max(direct, replicated);
  }

  private silentPeers(grace: number): string[] {
    const now = Date.now();
    return this.roleState.devices.filter((row) => row.device !== this.device && !row.removedAt && now - this.heard(row.device) > grace).map((row) => row.device);
  }

  isPrimary(): boolean {
    if (!this.runtime.sync.enabled) return true;
    if (!this.acting) return false;
    // Just joined and still taking the group's data: crons here would see tables not yet arrived and fill them
    // again (a second set of built-in jobs, each with its own chat). Main duties wait for the first full catch-up.
    if ([...this.peers.values()].some((peer) => peer.dials && peer.behind)) return false;
    if (Date.now() >= this.settleAt) return true;
    // Settled early once it has spoken with every computer it can hear from (failure-cases.md, 26).
    const alive = [...this.peers.values()].filter((peer) => Date.now() - peer.heardAt < FAILOVER_MS);
    return alive.every((peer) => peer.exchangedAt > this.actingSince);
  }

  roleView() {
    return { acting: this.actingDevice, me: this.device, settled: !this.acting || this.isPrimary() };
  }

  /**
   * Who is main is asked again every ROLE_MS only while this computer syncs; on its own it always is, so nothing wakes.
   * Called wherever sync may have been turned on or off.
   */
  private keepRoleTimer() {
    const wanted = !this.stopped && this.runtime.sync.enabled;
    if (wanted && !this.roleTimer) this.roleTimer = setInterval(() => void this.evaluateRole(), ROLE_MS);
    else if (!wanted && this.roleTimer) { clearInterval(this.roleTimer); this.roleTimer = null; }
  }

  private async evaluateRole() {
    this.keepRoleTimer();
    if (this.stopped) return;
    if (!this.runtime.sync.enabled) { this.setActing(true, this.device); return; }
    try {
      const { value } = await this.runtime.runQuery("sync:roleState", {}, { internal: true });
      const state = value as { settings: { primary: string; takeover: boolean } | null; devices: Array<{ device: string; seenAt: number; removedAt?: number; home: string }> };
      this.roleState = { primary: state.settings?.primary, takeover: state.settings?.takeover ?? true, devices: state.devices };
      // This computer removed by another, which only got here through a third: it stops syncing.
      if (state.devices.find((row) => row.device === this.device)?.removedAt) { await this.removedHere("Another of your computers removed this one from sync."); return; }
      for (const peer of [...this.peers.values()]) if (state.devices.find((row) => row.device === peer.device)?.removedAt) await this.dropPeer(peer.device);
      // A removed computer's calls: it runs them on its own now (failure-cases.md, 24).
      for (const row of state.devices) if (row.removedAt && row.device !== this.device) await this.runtime.dropCallsOf(row.device);
    } catch (error) {
      console.error(`[perry] sync: could not read who is main: ${String(error)}`);
      return;
    }
    if (this.stopped) return;
    const now = Date.now();
    const live = this.roleState.devices.filter((row) => !row.removedAt);
    const alive = (device: string) => device === this.device || now - this.heard(device) < FAILOVER_MS;
    const preferred = this.roleState.primary && live.some((row) => row.device === this.roleState.primary) ? this.roleState.primary : live.map((row) => row.device).sort()[0] ?? this.device;
    let acting: string | null;
    if (alive(preferred)) acting = preferred;
    else if (!this.roleState.takeover) acting = null;
    else acting = live.map((row) => row.device).filter(alive).sort()[0] ?? this.device;
    this.setActing(acting === this.device, acting);
  }

  private setActing(acting: boolean, device: string | null) {
    this.actingDevice = device;
    if (acting === this.acting) return;
    this.acting = acting;
    if (acting) { this.actingSince = Date.now(); this.settleAt = Date.now() + SETTLE_MS; }
    console.log(`[perry] sync: this computer ${acting ? "acts as main" : "is not main"}`);
    this.roleChanged();
    // Once settled, the duties and the scheduler are told again.
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = acting ? setTimeout(() => {
      this.settleTimer = null;
      this.roleChanged();
    }, SETTLE_MS + 50).unref() : null;
  }

  private roleChanged() {
    this.runtime.nudge();
    for (const listener of this.roleListeners) { try { listener(); } catch (error) { console.error(`[perry] sync: ${String(error)}`); } }
  }

  private async heartbeat() {
    if (!this.runtime.sync.enabled || this.stopped) return;
    await this.runtime.runMutation("sync:heartbeat", { device: this.device, schema: this.schemaHash, name: this.name() }, { internal: true })
      .catch((error) => console.error(`[perry] sync: heartbeat failed: ${String(error)}`));
  }

  // --- This computer in a group ---------------------------------------------------------

  /** Turn sync on here, as the computer a group starts from. */
  private async startGroup() {
    if (!this.runtime.sync.enabled) await this.runtime.enableSync();
    this.keepRoleTimer();
    await this.prepareHere(true);
  }

  /** This computer's row in the group; false when another computer removed it and it is not joining again. */
  private async prepareHere(starts: boolean, joins = false): Promise<boolean> {
    const pet = await this.runtime.runMutation("sync:prepareDevice", {
      device: this.device, name: this.name(), platform: process.platform, home: HOME, schema: this.schemaHash, starts,
      ...(joins ? { joins } : {}), ...(readRunnerConfig().token ? { runnerToken: readRunnerConfig().token } : {}),
    }, { internal: true });
    if (pet === null) return false;
    this.localPetId = String(pet);
    return true;
  }

  // --- Pairing (the computer showing the code) ---------------------------------------

  createPairing(): { code: string; expiresAt: number } {
    // Inside the calling mutation's transaction.
    const secret = newSecret();
    const expiresAt = Date.now() + PAIRING_MS;
    this.runtime.sql.prepare("INSERT INTO _sync_pairing (id, secret, expiresAt, misses) VALUES (1, ?, ?, 0) ON CONFLICT(id) DO UPDATE SET secret = excluded.secret, expiresAt = excluded.expiresAt, misses = 0").run(secret, expiresAt);
    const payload = { v: PROTOCOL, h: this.device, n: this.name(), a: this.addresses(), s: secret };
    this.changedSoon();
    return { code: `perry-sync-${Buffer.from(JSON.stringify(payload)).toString("base64url")}`, expiresAt };
  }

  cancelPairing() {
    this.runtime.sql.exec("DELETE FROM _sync_pairing");
    this.changedSoon();
  }

  pairing(): { expiresAt: number } | null {
    const row = this.runtime.sql.prepare("SELECT expiresAt, misses FROM _sync_pairing WHERE id = 1").get() as { expiresAt: number; misses: number } | undefined;
    return row && row.expiresAt > Date.now() && row.misses < PAIRING_MISSES ? { expiresAt: row.expiresAt } : null;
  }

  private changedSoon() {
    queueMicrotask(() => this.runtime.events.emit("change", ["syncLinks"]));
  }

  // --- Requests from other computers (app/api/sync/[op]/route.ts) -----------------------

  async handle(op: string, request: Request): Promise<Response> {
    // As the request arrived, before its body: what the sender's clock is compared with.
    const arrived = Date.now();
    const from = request.headers.get("x-perry-sync-device") ?? "";
    if (!/^[0-9a-z]{16}$/.test(from) || from === this.device) return new Response("Unknown computer.", { status: 400 });
    try {
      if (op === "join") return await this.serveJoin(from, await requestBytes(request, JOIN_LIMIT));
      // Nothing is read from a computer this one does not sync with.
      const peer = this.peers.get(from);
      if (!peer || !this.runtime.sync.enabled) return await this.gone(from);
      const key = keyFrom(peer.secret, "link");
      if (op === "file-put") {
        // A few files at a time, each at most the size copied ahead.
        if (this.putting >= MAX_PUTS) return new Response("Busy.", { status: 503, headers: { "Retry-After": "5" } });
        this.putting++;
        try {
          const ref = JSON.parse(Buffer.from(request.headers.get("x-perry-sync-ref") ?? "", "base64url").toString("utf8")) as FileRef;
          const bytes = openBytes(key, await requestBytes(request, MIRROR_LIMIT + 1024 * 1024), `file-put|${from}|${this.device}|${refKey(ref)}`);
          if (bytes.length > MIRROR_LIMIT) return new Response("Too big.", { status: 413 });
          if (ref.kind === "storage" && !/^[A-Za-z0-9_-]{8,80}$/.test(ref.id)) return new Response("Bad file.", { status: 400 });
          if (ref.kind === "home" && !mirroredRelative(HOME, joinHome(HOME, ref.rel))) return new Response("Bad file.", { status: 400 });
          writeFileSync(this.staged(ref), bytes);
          return new Response(null, { status: 204 });
        } finally { this.putting--; }
      }
      const body = await requestBytes(request, CONTROL_LIMIT);
      if (op === "file-get") {
        const { ref, offset, ahead } = open<FileRequest>(key, body, `file-get|${from}|${this.device}`);
        // A file this computer cannot read counts as not here, so one bad file never holds sync up.
        const path = await this.pathForPeer(ref).catch(() => null);
        const size = path ? sizeOf(path) : null;
        if (size === null || (ahead && size > MIRROR_LIMIT)) return new Response("Not here.", { status: 404 });
        const start = Math.min(Math.max(0, Math.floor(Number(offset) || 0)), size);
        const bytes = readPart(path!, start, Math.min(CHUNK, size - start));
        return new Response(new Uint8Array(sealBytes(key, bytes, `file|${this.device}|${from}|${JSON.stringify(ref)}|${start}|${size}`)), {
          headers: { "content-type": "application/octet-stream", "x-perry-sync-size": String(size) },
        });
      }
      if (op === "file-need") {
        const { refs } = open<{ refs: FileRef[] }>(key, body, `file-need|${from}|${this.device}`);
        const missing = refs.filter((ref) => !this.current(ref));
        return this.sealed(key, { missing: missing.map(refKey) }, `file-need-reply|${this.device}|${from}`);
      }
      if (op === "leave") {
        open<{ at: number }>(key, body, `leave|${from}|${this.device}`);
        await this.runtime.runMutation("sync:markRemoved", { device: from, by: this.device }, { internal: true });
        await this.dropPeer(from);
        return new Response(null, { status: 204 });
      }
      if (op === "exchange") return await this.serveExchange(peer, key, body, request.signal, arrived);
      return new Response("Unknown operation.", { status: 404 });
    } catch (error) {
      // The route answers with its status (too big, too slow).
      if (error instanceof RequestLimitError) throw error;
      if (request.signal.aborted && error === request.signal.reason) return new Response(null, { status: 499 });
      if (error instanceof SealError) return new Response("Could not authenticate this request.", { status: 401 });
      console.error(`[perry] sync: ${op} from ${from} failed: ${String(error)}`);
      return new Response("This computer could not handle that sync request.", { status: 500 });
    }
  }

  private sealed(key: Buffer, value: unknown, aad: string) {
    return new Response(new Uint8Array(seal(key, value, aad)), { headers: { "content-type": "application/octet-stream" } });
  }

  /**
   * A computer this one does not sync with. One it stopped syncing with is told so,
   * sealed with the secret they shared, so it stops too; nothing else can make a
   * computer stop syncing (failure-cases.md, 40).
   */
  private async gone(from: string): Promise<Response> {
    const row = await this.runtime.exclusive(() => this.runtime.sql.prepare("SELECT secret, at FROM _sync_removed WHERE device = ?").get(from) as { secret: string; at: number } | undefined);
    if (!row) return new Response("This computer does not know that one.", { status: 410 });
    return new Response(new Uint8Array(seal(keyFrom(row.secret, "link"), { removed: row.at }, `removed|${this.device}|${from}`)), { status: 410, headers: { "content-type": "application/octet-stream" } });
  }

  /** A 410 from `peer`: removal when it proves it, otherwise only a failure to try again (another server at that address). */
  private async refusal(peer: Peer, response: Response): Promise<Error> {
    try {
      open(keyFrom(peer.secret, "link"), new Uint8Array(await response.arrayBuffer()), `removed|${peer.device}|${this.device}`);
      return new Removed();
    } catch {
      return new ArgumentError(`${peer.name} does not recognize this computer. If it no longer syncs, remove it here too.`);
    }
  }

  /** Remembered as it is let go, so it can be told it was (`gone`). Inside the caller's turn of the connection. */
  private remember(peer: Peer) {
    this.runtime.sql.prepare("INSERT INTO _sync_removed (device, secret, at) VALUES (?, ?, ?) ON CONFLICT(device) DO UPDATE SET secret = excluded.secret, at = excluded.at").run(peer.device, peer.secret, Date.now());
  }

  private async serveJoin(from: string, body: Uint8Array): Promise<Response> {
    const pairing = await this.runtime.exclusive(() => this.runtime.sql.prepare("SELECT secret, expiresAt, misses FROM _sync_pairing WHERE id = 1").get() as { secret: string; expiresAt: number; misses: number } | undefined);
    if (!pairing || pairing.expiresAt <= Date.now() || pairing.misses >= PAIRING_MISSES) return new Response("No pairing code is open on this computer. Make a new one in Settings → Devices.", { status: 403 });
    const key = keyFrom(pairing.secret, "pair");
    let hello: Hello;
    try { hello = open<Hello>(key, body, `join|${from}|${this.device}`); }
    catch {
      await this.runtime.exclusive(() => this.runtime.sql.exec("UPDATE _sync_pairing SET misses = misses + 1 WHERE id = 1"));
      return new Response("That pairing code is not this computer's current one.", { status: 403 });
    }
    if (hello.device !== from) return new Response("Unknown computer.", { status: 400 });
    if (hello.schema !== this.schemaHash || hello.protocol !== PROTOCOL) {
      return this.sealed(key, { error: "version", schema: this.schemaHash }, `join-reply|${this.device}|${from}`);
    }
    if (Math.abs(hello.at - Date.now()) > MAX_SKEW_MS) return this.sealed(key, { error: "clock", at: Date.now() }, `join-reply|${this.device}|${from}`);
    await this.startGroup();
    const link = newSecret();
    const peer: Peer = { device: from, name: hello.name.slice(0, 80), secret: link, urls: [], url: null, home: hello.home, dials: false, cursor: 0, acked: 0, heardAt: Date.now(), exchangedAt: 0, behind: false };
    // The code is used up in the same turn that saves the computer it let in: two computers that both
    // opened with it never both join, and one whose code was cancelled or replaced meanwhile does not.
    const joined = await this.runtime.exclusive(() => {
      const current = this.runtime.sql.prepare("SELECT secret, expiresAt, misses FROM _sync_pairing WHERE id = 1").get() as { secret: string; expiresAt: number; misses: number } | undefined;
      if (!current || current.secret !== pairing.secret || current.expiresAt <= Date.now() || current.misses >= PAIRING_MISSES) return false;
      this.runtime.inTransaction(() => {
        this.savePeer(peer);
        this.runtime.sql.exec("DELETE FROM _sync_pairing");
        this.runtime.sql.prepare("DELETE FROM _sync_removed WHERE device = ?").run(from);
      });
      this.peers.set(from, peer);
      return true;
    });
    if (!joined) return new Response("That pairing code was just used or cancelled. Make a new one in Settings → Devices.", { status: 403 });
    await this.report(peer, "connecting", undefined, true);
    console.log(`[perry] sync: ${peer.name} joined`);
    return this.sealed(key, { device: this.device, name: this.name(), home: HOME, schema: this.schemaHash, link, credentialKey: process.env.PERRY_CREDENTIAL_KEY, at: Date.now() }, `join-reply|${this.device}|${from}`);
  }

  private async serveExchange(peer: Peer, key: Buffer, body: Uint8Array, signal: AbortSignal, arrived: number): Promise<Response> {
    const message = open<ExchangeRequest>(key, body, `exchange|${peer.device}|${this.device}`);
    const received = arrived;
    const replyAad = `exchange-reply|${this.device}|${peer.device}`;
    const base = { received, schema: this.schemaHash, home: HOME, name: this.name(), rows: [], upTo: message.since, more: false, applied: 0 };
    if (Math.abs(message.at - received) > MESSAGE_AGE_MS) return this.sealed(key, { ...base, at: Date.now(), error: "clock" }, replyAad);
    peer.heardAt = received;
    peer.name = message.name.slice(0, 80);
    peer.home = message.home;
    // Where it can be reached, for the files only it has (failure-cases.md, 36).
    if (!peer.dials && Array.isArray(message.urls)) peer.urls = message.urls.filter((url) => typeof url === "string" && /^https?:\/\/[^/\s]+$/.test(url)).slice(0, 8);
    if (message.schema !== this.schemaHash || message.protocol !== PROTOCOL) {
      await this.report(peer, "version", "This computer and that one run different versions of Perry. Update Perry on both to keep syncing.");
      return this.sealed(key, { ...base, at: Date.now(), error: "version" }, replyAad);
    }
    // Clocks too far apart: nothing it sent is applied (failure-cases.md, 21).
    if (Math.abs(message.at - arrived) > MAX_SKEW_MS) {
      const skew = message.at - arrived;
      await this.report(peer, "clock", `${peer.name}'s clock is ${Math.round(Math.abs(skew) / 1000)} seconds ${skew > 0 ? "ahead of" : "behind"} this computer's. Turn on automatic time on both.`, false, skew);
      return this.sealed(key, { ...base, at: Date.now(), error: "clock" }, replyAad);
    }
    if (message.push.length) await this.applyFrom(peer, message.push, message.home, null, message.hashes);
    peer.exchangedAt = Date.now();
    await this.persist(peer);
    let out = await this.runtime.changesFor(message.since, peer.device);
    if (!out.rows.length && message.wait && !out.more) {
      await this.waitForChange(signal, LONG_POLL_MS);
      if (signal.aborted || this.stopped) return new Response(null, { status: 499 });
      out = await this.runtime.changesFor(message.since, peer.device);
    }
    await this.report(peer, "ok");
    return this.sealed(key, { ...base, at: Date.now(), rows: out.rows, upTo: out.upTo, more: out.more, applied: message.pushUpTo, hashes: this.hashesOf(out.rows) } satisfies ExchangeReply, replyAad);
  }

  private waitForChange(signal: AbortSignal, ms: number): Promise<void> {
    signal = AbortSignal.any([signal, this.shutdown.signal]);
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      // Only changes another computer gets: this computer's own bookkeeping (its links' states) never wakes a wait.
      const changed = (tables: string[]) => { if (tables.some((table) => !LOCAL_TABLES.has(table))) done(); };
      const done = () => { clearTimeout(timer); this.runtime.events.off("change", changed); signal.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, ms);
      this.runtime.events.on("change", changed);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  // --- Joining (the computer with the code) -------------------------------------------

  async join(code: string): Promise<{ name: string }> {
    if (this.joining) throw new ArgumentError("This computer is already joining.");
    if (this.runtime.sync.enabled && this.peers.size) throw new ArgumentError("This computer already syncs. Leave its sync group first, in Settings → Devices.");
    // Joining replaces this computer's key file; a key set where Perry starts would override it at the next start.
    const settingsFile = envFile();
    const envText = existsSync(settingsFile) ? readFileSync(settingsFile, "utf8") : "";
    const envKey = parseEnv(envText).PERRY_CREDENTIAL_KEY;
    const setupLine = /^PERRY_CREDENTIAL_KEY=([a-fA-F0-9]{64})(?:\r?\n|$)/m;
    const withoutSetupKey = envText.replace(setupLine, "");
    const keyFile = join(HOME, "credential-key");
    // Older versions of `perry setup` copied the key to .env.local. The key file and the pre-sync backup keep it.
    const setupCopy = envText.startsWith("# Perry, local env. Gitignored. Written by `perry setup`.") &&
      envKey !== undefined && envKey === setupLine.exec(envText)?.[1] &&
      envKey === process.env.PERRY_CREDENTIAL_KEY && parseEnv(withoutSetupKey).PERRY_CREDENTIAL_KEY === undefined &&
      existsSync(keyFile) && readFileSync(keyFile, "utf8").trim() === envKey;
    const mode = process.env.NODE_ENV ?? "production";
    const otherKey = setupCopy && [`.env.${mode}.local`, `.env.${mode}`, ".env"].some((file) =>
      existsSync(file) && parseEnv(readFileSync(file, "utf8")).PERRY_CREDENTIAL_KEY !== undefined);
    if (otherKey || (!setupCopy && ((credentialKeyConfigured() && !this.clearedSetupCredentialKey) || envKey !== undefined))) {
      throw new ArgumentError(`PERRY_CREDENTIAL_KEY is set where Perry starts (${settingsFile} or the environment that launches it). Remove it (its key stays in ~/.perry/credential-key) and restart Perry before joining, since joining changes this computer's key.`);
    }
    const invalidCode = () => new ArgumentError("That is not a Perry sync code. Copy the whole code from Settings → Devices on the other computer.");
    const match = /^perry-sync-([A-Za-z0-9_-]+)$/.exec(code);
    if (!match) throw invalidCode();
    let payload: { v: number; h: string; n: string; a: string[]; s: string } | null;
    try { payload = JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")); }
    catch { throw invalidCode(); }
    if (!payload || typeof payload.v !== "number") throw invalidCode();
    if (payload.v !== PROTOCOL) throw new ArgumentError("That code is from another version of Perry. Update Perry on both computers.");
    if (typeof payload.h !== "string" || !/^[0-9a-z]{16}$/.test(payload.h) || typeof payload.n !== "string" ||
        typeof payload.s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(payload.s) ||
        !Array.isArray(payload.a) || !payload.a.every((url) => typeof url === "string" && /^https?:\/\/[^/\s]+$/.test(url))) throw invalidCode();
    if (payload.h === this.device) throw new ArgumentError("That code is this computer's own.");
    this.joining = true;
    try {
      const key = keyFrom(payload.s, "pair");
      let reply: { device: string; name: string; home: string; schema: string; link: string; credentialKey?: string; at: number; error?: string } | null = null;
      let used: string | null = null;
      const failures: string[] = [];
      for (const url of payload.a) {
        try {
          const response = await fetch(`${url}/api/sync/join`, { method: "POST", headers: { "x-perry-sync-device": this.device, "content-type": "application/octet-stream" }, body: new Uint8Array(seal(key, this.hello(), `join|${this.device}|${payload.h}`)), signal: AbortSignal.timeout(15_000) });
          if (!response.ok) { failures.push(`${url}: ${(await response.text()).slice(0, 200)}`); continue; }
          reply = open(key, new Uint8Array(await response.arrayBuffer()), `join-reply|${payload.h}|${this.device}`);
          used = url;
          break;
        } catch (error) { failures.push(`${url}: ${error instanceof Error ? error.message : String(error)}`); }
      }
      if (!reply || !used) throw new ArgumentError(`Could not reach ${payload.n}. ${failures.join("; ") || "The code names no address."} Both computers must be on and on the same network (or Tailscale).`);
      if (reply.error === "version") throw new ArgumentError(`${payload.n} runs another version of Perry. Update Perry on both computers, then make a new code.`);
      if (reply.error === "clock") throw new ArgumentError(`This computer's clock and ${payload.n}'s are more than 30 seconds apart. Turn on automatic time on both.`);
      if (!reply.credentialKey) throw new ArgumentError(`${payload.n} did not send its credential key.`);
      const backup = await this.backupBeforeJoin();
      if (setupCopy) {
        if (readFileSync(settingsFile, "utf8") !== envText) throw new ArgumentError("Perry's settings changed during pairing. In the Perry app's menu, choose Troubleshooting, then Restart Perry. Then try a new sync code.");
        const next = `${settingsFile}.${randomUUID()}.tmp`;
        try {
          writeFileSync(next, withoutSetupKey, { mode: 0o600, flag: "wx", flush: true });
          renameSync(next, settingsFile);
          this.clearedSetupCredentialKey = true;
        } finally { rmSync(next, { force: true }); }
      }
      stageCredentialKey(HOME, reply.credentialKey);
      const previousKey = process.env.PERRY_CREDENTIAL_KEY;
      const credentialKey = reply.credentialKey;
      const peer: Peer = { device: reply.device, name: reply.name, secret: reply.link, urls: [used, ...payload.a.filter((url) => url !== used)], url: used, home: reply.home, dials: true, cursor: 0, acked: 0, heardAt: Date.now(), exchangedAt: 0, behind: true };
      const putBack = this.moveAside(backup, reply.device);
      try {
        await this.runtime.resetForJoin(() => {
          process.env.PERRY_CREDENTIAL_KEY = credentialKey;
          rekeyCredentialMarker(this.runtime.sql);
          // The connection is saved with the data it replaces, so a stop between them never leaves this computer emptied and connected to nothing.
          this.runtime.sql.exec("DELETE FROM _sync_peers");
          this.savePeer(peer);
          this.runtime.sync.setState(BEHIND(peer.device), "1");
          this.runtime.sync.setState("notice", null);
        });
      } catch (error) {
        if (previousKey === undefined) delete process.env.PERRY_CREDENTIAL_KEY; else process.env.PERRY_CREDENTIAL_KEY = previousKey;
        rmSync(join(HOME, "credential-key.next"), { force: true });
        putBack();
        throw error;
      }
      commitCredentialKey(HOME);
      this.keepRoleTimer();
      rmSync(JOIN_RECORD, { force: true });
      await this.runtime.exclusive(() => { this.loadPeers(); this.noticeText = null; });
      // Behind until caught up: whatever it did as main stops now, before the group's data arrives.
      this.roleChanged();
      // This computer's runner and its own row: its old ones were in the data just replaced (failure-cases.md, 18).
      await (globalThis as { __perryReconnectRunner?: () => Promise<void> }).__perryReconnectRunner?.();
      await this.prepareHere(false, true);
      await this.report(this.peers.get(peer.device)!, "catching-up", undefined, true);
      this.dial(this.peers.get(peer.device)!);
      console.log(`[perry] sync: joined ${reply.name}; this computer's previous data is in ${backup}`);
      return { name: reply.name };
    } finally {
      this.joining = false;
    }
  }

  /** This computer's database and key, copied before it takes the group's data (failure-cases.md, 12–13). */
  private async backupBeforeJoin(): Promise<string> {
    const dir = join(HOME, "sync-backups", `before-sync-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await this.runtime.exclusive(() => this.runtime.sql.prepare("VACUUM INTO ?").run(join(dir, "perry.sqlite")));
    if (existsSync(join(HOME, "credential-key"))) copyFileSync(join(HOME, "credential-key"), join(dir, "credential-key"));
    return dir;
  }

  /**
   * This computer's stored files and older backups (encrypted with its key, so the next start's backup check
   * passes), moved into the backup just before its data is replaced. Returns how to put them back if that fails.
   */
  private moveAside(dir: string, peer: string): () => void {
    // Perry's own folders too: the group's files take their place, and a file of this computer's at the same
    // path never stands in for the group's.
    const moves = ["backups", "storage", ...MIRRORED_FOLDERS].map((name) => [join(HOME, name), join(dir, name)] as [string, string]).filter(([from]) => existsSync(from));
    // Written before the first move: a stop before the join commits puts them back at the next start (`recoverJoin`).
    mkdirSync(dirname(JOIN_RECORD), { recursive: true });
    writeFileSync(JOIN_RECORD, JSON.stringify({ peer, moves }));
    const putBack = () => { putBackMoves(moves); rmSync(JOIN_RECORD, { force: true }); };
    try {
      for (const [from, to] of moves) renameSync(from, to);
      for (const name of ["storage", ...MIRRORED_FOLDERS]) mkdirSync(join(HOME, name), { recursive: true, mode: 0o700 });
    } catch (error) { putBack(); throw error; }
    return putBack;
  }

  /**
   * A join stopped (crash, power) after it moved this computer's folders aside: committed (its peer is saved
   * with the new data), the record goes; otherwise the folders go back where its data expects them.
   */
  private recoverJoin() {
    if (!existsSync(JOIN_RECORD)) return;
    try {
      const record = JSON.parse(readFileSync(JOIN_RECORD, "utf8")) as { peer: string; moves: Array<[string, string]> };
      if (!(this.runtime.sync.enabled && this.peers.has(record.peer))) {
        putBackMoves(record.moves);
        console.log("[perry] sync: a join that did not finish was undone; this computer's files are back in place");
      }
      rmSync(JOIN_RECORD, { force: true });
    } catch (error) { console.error(`[perry] sync: could not finish undoing an interrupted join: ${String(error)}`); }
  }

  // --- Leaving and removing ------------------------------------------------------------

  async leave() {
    if (!this.runtime.sync.enabled) return;
    for (const peer of [...this.peers.values()]) {
      if (!peer.dials) continue;
      await this.post(peer, "leave", { at: Date.now() }, AbortSignal.timeout(10_000)).catch(() => {});
    }
    await this.runtime.runMutation("sync:markRemoved", { device: this.device, by: this.device }, { internal: true }).catch(() => {});
    await this.stopSyncing(null);
  }

  async remove(device: string) {
    if (device === this.device) return this.leave();
    await this.runtime.runMutation("sync:markRemoved", { device, by: this.device }, { internal: true });
    await this.dropPeer(device);
  }

  async setAddress(device: string, url: string) {
    const peer = this.peers.get(device);
    if (!peer?.dials) throw new ArgumentError("This computer does not connect to that one; change the address on the computer that joined.");
    let parsed: URL;
    try { parsed = new URL(/^https?:\/\//.test(url) ? url : `http://${url}`); } catch { throw new ArgumentError("Enter an address like 100.64.0.5:7377."); }
    if (!parsed.port) parsed.port = "7377";
    const next = `${parsed.protocol}//${parsed.host}`;
    peer.url = next;
    // The owner's address replaces the ones from pairing: those are what stopped working.
    peer.urls = [next];
    await this.persist(peer);
    this.loops.get(device)?.exchange?.abort.abort();
  }

  private async dropPeer(device: string) {
    const loop = this.loops.get(device);
    loop?.stop.abort();
    this.loops.delete(device);
    this.reported.delete(device);
    await this.runtime.exclusive(() => {
      const peer = this.peers.get(device);
      if (peer) this.remember(peer);
      this.runtime.sql.prepare("DELETE FROM _sync_peers WHERE device = ?").run(device);
      this.runtime.sync.setState(BEHIND(device), null);
      this.peers.delete(device);
    });
    await this.runtime.runMutation("sync:forgetLinks", { device }, { internal: true }).catch(() => {});
  }

  private async removedHere(why: string) {
    await this.stopSyncing(why);
  }

  /** Sync off here: this computer keeps its copy and runs on its own again. */
  private async stopSyncing(notice: string | null) {
    for (const loop of this.loops.values()) loop.stop.abort();
    this.loops.clear();
    this.reported.clear();
    await this.runtime.exclusive(() => {
      for (const peer of this.peers.values()) { this.remember(peer); this.runtime.sync.setState(BEHIND(peer.device), null); }
      this.runtime.sql.exec("DELETE FROM _sync_peers");
      this.runtime.sql.exec("DELETE FROM _sync_pairing");
      this.peers.clear();
      this.noticeText = notice;
      this.runtime.sync.setState("notice", notice);
    });
    await this.runtime.runMutation("sync:forgetLinks", {}, { internal: true }).catch(() => {});
    await this.runtime.disableSync();
    this.localPetId = null;
    await this.evaluateRole();
    this.runtime.events.emit("change", ["syncLinks", "syncDevices", "syncSettings"]);
  }

  // --- The connection (the computer that joined) --------------------------------------------

  private dial(peer: Peer) {
    if (this.loops.has(peer.device) || this.stopped) return;
    const loop: DialLoop = { stop: new AbortController(), exchange: null };
    this.loops.set(peer.device, loop);
    void this.run(peer, loop).finally(() => { if (this.loops.get(peer.device) === loop) this.loops.delete(peer.device); });
  }

  private async run(peer: Peer, loop: DialLoop) {
    let failures = 0;
    while (!loop.stop.signal.aborted && !this.stopped) {
      let attempt: AbortController | undefined;
      try {
        const push = await this.runtime.changesFor(peer.acked, peer.device, 300);
        // Not cut short by a change made here: a large file would start over at every edit and never get there.
        const hashes = this.hashesOf(push.rows);
        await this.sendFiles(peer, push.rows, hashes, loop.stop.signal);
        const wait = push.rows.length === 0 && !push.more;
        const t0 = Date.now();
        attempt = new AbortController();
        loop.exchange = { abort: attempt, idle: wait };
        const signal = AbortSignal.any([loop.stop.signal, attempt.signal]);
        let reply: ExchangeReply;
        try {
          reply = await this.post<ExchangeReply>(peer, "exchange", { ...this.hello(), since: peer.cursor, push: push.rows, pushUpTo: push.upTo, wait, hashes } satisfies ExchangeRequest, signal, wait ? LONG_POLL_MS + 15_000 : 120_000);
        } finally { loop.exchange = null; }
        const t1 = Date.now();
        const skew = Math.round(((reply.received - t0) + (reply.at - t1)) / 2);
        peer.heardAt = t1;
        if (reply.error === "version" || reply.schema !== this.schemaHash) {
          await this.report(peer, "version", `${peer.name} runs another version of Perry. Update Perry on both computers to keep syncing; each keeps working on its own meanwhile.`);
          await this.sleep(60_000, loop.stop.signal);
          continue;
        }
        if (reply.error === "clock" || Math.abs(skew) > MAX_SKEW_MS) {
          await this.report(peer, "clock", `${peer.name}'s clock is ${Math.round(Math.abs(skew) / 1000)} seconds ${skew > 0 ? "ahead of" : "behind"} this computer's. Turn on automatic time on both.`, false, skew);
          await this.sleep(30_000, loop.stop.signal);
          continue;
        }
        peer.acked = Math.max(peer.acked, reply.applied);
        peer.home = reply.home;
        peer.name = reply.name;
        // Finish the incoming batch even if a local change needs the next exchange.
        if (reply.rows.length) await this.applyFrom(peer, reply.rows, reply.home, loop.stop.signal, reply.hashes);
        peer.cursor = reply.upTo;
        peer.exchangedAt = Date.now();
        await this.persist(peer);
        if (peer.behind && !reply.more) {
          // Who is main, read from the data that just arrived, before this computer may act on it: until now it still
          // counted itself main, as it was on its own.
          await this.evaluateRole();
          if (loop.stop.signal.aborted || this.stopped) return;
          peer.behind = false;
          await this.runtime.exclusive(() => this.runtime.sync.setState(BEHIND(peer.device), null));
          console.log(`[perry] sync: caught up with ${peer.name}`);
          // Main duties and the scheduler hear that this computer may take them now.
          this.roleChanged();
        }
        await this.report(peer, reply.more || push.more ? "catching-up" : "ok", undefined, false, skew);
        failures = 0;
      } catch (error) {
        if (loop.stop.signal.aborted || this.stopped) return;
        if (error instanceof Removed) { await this.removedHere(`${peer.name} removed this computer from sync, or stopped syncing.`); return; }
        // An idle poll was interrupted by a local change, or the owner changed the peer's address.
        if (attempt?.signal.aborted) continue;
        failures++;
        const reason = error instanceof Unreachable ? `${peer.name} is not reachable${peer.url ? ` at ${peer.url}` : ""}.` : error instanceof Error ? error.message : String(error);
        // Another of the addresses it was paired with, in turn (failure-cases.md, 16).
        if (error instanceof Unreachable && peer.urls.length > 1) peer.url = peer.urls[(Math.max(0, peer.urls.indexOf(peer.url ?? "")) + 1) % peer.urls.length];
        await this.report(peer, error instanceof Unreachable ? "offline" : "error", reason);
        await this.sleep(Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)), loop.stop.signal);
      }
    }
  }

  private sleep(ms: number, signal: AbortSignal) {
    return delay(ms, undefined, { signal }).catch(() => {});
  }

  /** A change here: a connection waiting for the other computer's changes is cut short, to send this one now. */
  private localChange(tables: string[]) {
    if (!this.runtime.sync.enabled || !tables.some((table) => !LOCAL_TABLES.has(table))) return;
    if (this.nudgeTimer) return;
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      for (const loop of this.loops.values()) if (loop.exchange?.idle) loop.exchange.abort.abort();
    }, 50);
  }

  private async post<T>(peer: Peer, op: string, value: unknown, signal: AbortSignal, timeout = 30_000): Promise<T> {
    if (!peer.url) throw new Unreachable("No address.");
    const key = keyFrom(peer.secret, "link");
    let response: Response;
    try {
      response = await fetch(`${peer.url}/api/sync/${op}`, {
        method: "POST", headers: { "x-perry-sync-device": this.device, "content-type": "application/octet-stream" },
        body: new Uint8Array(seal(key, value, `${op}|${this.device}|${peer.device}`)), signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Unreachable(String(error));
    }
    if (response.status === 410) throw await this.refusal(peer, response);
    if (response.status === 204) return undefined as T;
    if (!response.ok) throw new ArgumentError(`${peer.name} answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    return open<T>(key, new Uint8Array(await response.arrayBuffer()), `${op}-reply|${peer.device}|${this.device}`);
  }

  // --- Applying changes, with their files -----------------------------------------------

  /** Changes from `peer`, its paths rewritten to this computer's and their files here first (failure-cases.md, 35). */
  private async applyFrom(peer: Peer, rows: WireRow[], home: string, signal: AbortSignal | null, hashes?: Hashes) {
    const refs: FileRef[] = [];
    for (const row of rows) refs.push(...this.refsOf(row, home, hashes));
    if (signal) {
      // This computer asks for the files the changes name.
      // A file the other computer does not have, or one too big to copy ahead, is left out (fetched when opened);
      // any other failure stops the batch, so it is tried again and no row arrives without its file (failure-cases.md, 35).
      for (const ref of refs) {
        if (this.current(ref) || existsSync(this.staged(ref))) continue;
        await this.download(peer, ref, this.staged(ref), signal, true);
      }
    }
    const rewrite = (path: string) => { const rel = mirroredRelative(home, path); return rel ? joinHome(HOME, rel) : path; };
    const local = rows.map((row) => (row.doc ? { ...row, doc: mapLocalPaths(row.doc, rewrite) as Record<string, unknown> } : row));
    const result = await this.runtime.applySync(local, peer.device, () => this.place(refs), () => !this.stopped && this.peers.get(peer.device) === peer && this.runtime.sync.enabled);
    if (result.released.length) await this.release(result.released);
  }

  private refsOf(row: WireRow, home: string, hashes?: Hashes): FileRef[] {
    if (!row.alive || !row.doc) return [];
    if (row.tbl === STORAGE) return [{ kind: "storage", id: row.id, sha256: typeof row.doc.sha256 === "string" ? row.doc.sha256 : undefined }];
    const refs: FileRef[] = [];
    for (const path of localPathsOf(row.doc)) {
      const rel = mirroredRelative(home, path);
      const sha256 = rel ? hashes?.[rel] : undefined;
      if (rel) refs.push(typeof sha256 === "string" ? { kind: "home", rel, sha256 } : { kind: "home", rel });
    }
    return refs;
  }

  /** The content hashes of the files in Perry's folders that these rows name, as this computer has them. */
  private hashesOf(rows: WireRow[]): Hashes {
    const out: Hashes = {};
    for (const ref of rows.flatMap((row) => this.refsOf(row, HOME))) {
      if (ref.kind !== "home" || ref.rel in out) continue;
      const hash = this.contentHash(this.finalPath(ref));
      if (hash) out[ref.rel] = hash;
    }
    return out;
  }

  /** A file's sha256 (base64), kept by its size and time; null when it is not here, or too big to copy ahead. */
  private contentHash(path: string): string | null {
    let size: number, mtime: number;
    try { const stat = statSync(path); size = stat.size; mtime = stat.mtimeMs; } catch { return null; }
    if (size > MIRROR_LIMIT) return null;
    const known = this.hashes.get(path);
    if (known && known.size === size && known.mtime === mtime) return known.hash;
    let hash: string;
    try { hash = createHash("sha256").update(readFileSync(path)).digest("base64"); } catch { return null; }
    this.hashes.delete(path);
    this.hashes.set(path, { size, mtime, hash });
    if (this.hashes.size > HASHES_KEPT) this.hashes.delete(this.hashes.keys().next().value!);
    return hash;
  }

  /** This computer has the file, and, when the change says which content, that content. */
  private current(ref: FileRef): boolean {
    if (!this.hasFile(ref)) return false;
    return ref.kind !== "home" || !ref.sha256 || this.contentHash(this.finalPath(ref)) === ref.sha256;
  }

  private finalPath(ref: FileRef) {
    return ref.kind === "storage" ? this.runtime.storagePath(ref.id) : joinHome(HOME, ref.rel);
  }

  private hasFile(ref: FileRef, _home?: string) {
    try { return existsSync(this.finalPath(ref)); } catch { return false; }
  }

  private staged(ref: FileRef) {
    const dir = join(HOME, "sync", "staging");
    mkdirSync(dir, { recursive: true });
    return join(dir, createHash("sha256").update(refKey(ref)).digest("hex"));
  }

  /**
   * Staged files into place, just before the changes naming them commit. One that cannot be placed fails
   * the batch, so it is tried again; files placed before it are found in place then.
   */
  private place(refs: FileRef[]) {
    for (const ref of refs) {
      const staged = this.staged(ref);
      if (!existsSync(staged)) continue;
      const target = this.finalPath(ref);
      // Already there: kept, unless it is a file in Perry's folders whose content changed on the other computer.
      if (existsSync(target) && this.current(ref)) { unlinkSync(staged); continue; }
      mkdirSync(dirname(target), { recursive: true });
      renameSync(staged, target);
      this.hashes.delete(target);
    }
  }

  /** Copies of files no document names any more, let go, so the files folder's index does not bring them back (38). */
  private async release(paths: string[]) {
    for (const path of new Set(paths)) {
      const rel = mirroredRelative(HOME, path);
      if (!rel || !(rel.startsWith("files/") || rel.startsWith("uploads/"))) continue;
      const referenced = (await this.runtime.runQuery("sync:pathReferenced", { path }, { internal: true }).catch(() => ({ value: true }))).value;
      if (!referenced) rmSync(path, { force: true });
    }
  }

  /**
   * Part of a file from `peer`, at whichever of its addresses answers: the one this computer connects to, or,
   * for a computer that connects here, the ones it said it can be reached at. Null when it has no such file.
   */
  private async filePart(peer: Peer, request: FileRequest, signal: AbortSignal): Promise<Response | null> {
    const urls = peer.dials ? (peer.url ? [peer.url] : []) : peer.urls;
    if (!urls.length) throw new Unreachable(`${peer.name} has no address this computer can reach.`);
    const key = keyFrom(peer.secret, "link");
    let failure = "";
    for (const url of urls) {
      let response: Response;
      try {
        response = await fetch(`${url}/api/sync/file-get`, {
          method: "POST", headers: { "x-perry-sync-device": this.device, "content-type": "application/octet-stream" },
          body: new Uint8Array(seal(key, request, `file-get|${this.device}|${peer.device}`)), signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        });
      } catch (error) {
        if (signal.aborted) throw error;
        failure = String(error);
        continue;
      }
      if (response.status === 410) throw await this.refusal(peer, response);
      // Not there, or too big to copy ahead: nothing to wait for. Anything else is worth trying again.
      if (response.status === 404) return null;
      if (!response.ok) throw new Unreachable(`${peer.name} could not send a file (${response.status}).`);
      return response;
    }
    throw new Unreachable(`${peer.name} is not reachable${failure ? `: ${failure}` : "."}`);
  }

  /**
   * A file from `peer` into `target`, part by part, each part sealed with its place and the file's size, a stored
   * file checked against its checksum. False when that computer does not have it (or, `ahead`, it is too big
   * to copy ahead); any other failure throws, so the caller tries again (failure-cases.md, 35, 39).
   */
  private async download(peer: Peer, ref: Wanted, target: string, signal: AbortSignal, ahead: boolean): Promise<boolean> {
    const key = keyFrom(peer.secret, "link");
    const part = `${target}.part`;
    mkdirSync(dirname(target), { recursive: true });
    const fd = openSync(part, "w");
    const hash = createHash("sha256");
    let complete = false;
    try {
      let offset = 0;
      let size = -1;
      do {
        const response = await this.filePart(peer, { ref, offset, ahead }, signal);
        if (!response) return false;
        const total = Number(response.headers.get("x-perry-sync-size"));
        if (!Number.isSafeInteger(total) || total < 0 || (size >= 0 && total !== size)) throw new Unreachable(`${peer.name}'s copy of a file changed while it was sent.`);
        size = total;
        const bytes = openBytes(key, new Uint8Array(await response.arrayBuffer()), `file|${peer.device}|${this.device}|${JSON.stringify(ref)}|${offset}|${size}`);
        if (!bytes.length && offset < size) throw new Unreachable(`${peer.name} sent an empty part of a file.`);
        writeSync(fd, bytes);
        hash.update(bytes);
        offset += bytes.length;
      } while (offset < size);
      if ((ref.kind === "storage" || ref.kind === "home") && ref.sha256 && hash.digest("base64") !== ref.sha256) throw new Unreachable(`A file from ${peer.name} did not match its checksum; it is fetched again.`);
      complete = true;
    } finally {
      closeSync(fd);
      if (!complete) rmSync(part, { force: true });
    }
    renameSync(part, target);
    return true;
  }

  /** Before sending changes: the files they name that the other computer does not have yet, sent first. */
  private async sendFiles(peer: Peer, rows: WireRow[], hashes: Hashes, signal: AbortSignal) {
    const refs = rows.flatMap((row) => this.refsOf(row, HOME, hashes)).filter((ref) => this.hasFile(ref));
    if (!refs.length) return;
    const unique = [...new Map(refs.map((ref) => [refKey(ref), ref])).values()];
    const { missing } = await this.post<{ missing: string[] }>(peer, "file-need", { refs: unique }, signal);
    const key = keyFrom(peer.secret, "link");
    for (const ref of unique.filter((item) => missing.includes(refKey(item)))) {
      const path = this.finalPath(ref);
      if (statSync(path).size > MIRROR_LIMIT) continue;
      const response = await fetch(`${peer.url}/api/sync/file-put`, {
        method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
        headers: { "x-perry-sync-device": this.device, "x-perry-sync-ref": Buffer.from(JSON.stringify(ref)).toString("base64url"), "content-type": "application/octet-stream" },
        body: new Uint8Array(sealBytes(key, readFileSync(path), `file-put|${this.device}|${peer.device}|${refKey(ref)}`)),
      });
      if (response.status === 410) throw await this.refusal(peer, response);
      // Refused for its size, it is fetched when opened, like a file too big to copy ahead. Any other refusal
      // holds the changes back, so none arrives there before its file.
      if (!response.ok && response.status !== 413) throw new Unreachable(`${peer.name} could not take a file (${response.status}).`);
    }
  }

  /** Where a file another computer asks for is: a stored file, one in Perry's mirrored folders, or the file a document names here (36). */
  private async pathForPeer(ref: { kind: string; id?: string; rel?: string; table?: string }): Promise<string | null> {
    let path: string | null = null;
    if (ref.kind === "storage" && ref.id && /^[A-Za-z0-9_-]{8,80}$/.test(ref.id)) path = (await this.runtime.fileInfo(ref.id)) ? this.runtime.storagePath(ref.id) : null;
    else if (ref.kind === "home" && ref.rel) path = mirroredRelative(HOME, joinHome(HOME, ref.rel)) === ref.rel ? joinHome(HOME, ref.rel) : null;
    else if (ref.kind === "row" && ref.id && (ref.table === "chatAttachments" || ref.table === "library")) {
      const found = await this.runtime.runQuery(ref.table === "library" ? "library:file" : "media:localAttachment", { key: process.env.DASHBOARD_KEY ?? "", id: ref.id }).catch(() => null);
      const value = found?.value as { localPath?: string; path?: string } | null | undefined;
      path = value?.localPath ?? value?.path ?? null;
    }
    return path && existsSync(/*turbopackIgnore: true*/ path) ? path : null;
  }

  /**
   * A file this computer should have and does not (too big to copy ahead, or
   * named by another computer's document outside Perry's folders): fetched from
   * the computers it syncs with, into a small cache (failure-cases.md, 36, 39).
   */
  async fetchMissing(request: { path?: string; table?: string; id?: string }): Promise<string | null> {
    if (!this.runtime.sync.enabled) return null;
    let ref: Wanted | null = null;
    let target: string | null = null;
    if (request.path) {
      const rel = mirroredRelative(HOME, request.path);
      const storage = join(HOME, "storage");
      if (rel) { ref = { kind: "home", rel }; target = request.path; }
      else if (request.path.startsWith(storage)) { const id = request.path.slice(storage.length + 1); if (/^[A-Za-z0-9_-]{8,80}$/.test(id)) { ref = { kind: "storage", id }; target = request.path; } }
    } else if (request.table && request.id) {
      ref = { kind: "row", table: request.table, id: request.id };
      const cache = join(HOME, "sync", "cache");
      mkdirSync(cache, { recursive: true });
      target = join(cache, createHash("sha256").update(`${request.table}:${request.id}`).digest("hex"));
      if (existsSync(/*turbopackIgnore: true*/ target)) return target;
    }
    if (!ref || !target) return null;
    // One fetch of a file at a time, however many times it is opened meanwhile.
    const running = this.fetching.get(target);
    if (running) return running;
    const wanted = ref;
    const into = target;
    const fetching = (async () => {
      for (const peer of this.peers.values()) {
        try {
          if (!await this.download(peer, wanted, into, AbortSignal.timeout(30 * 60_000), false)) continue;
          if (wanted.kind === "row") this.pruneCache();
          return into;
        } catch (error) { console.error(`[perry] sync: could not fetch a file from ${peer.name}: ${String(error)}`); }
      }
      return null;
    })().finally(() => this.fetching.delete(into));
    this.fetching.set(into, fetching);
    return fetching;
  }

  private pruneCache() {
    const cache = join(HOME, "sync", "cache");
    try {
      const files = readdirSync(cache).map((name) => ({ path: join(cache, name), at: statSync(join(cache, name)).mtimeMs })).sort((a, b) => b.at - a.at);
      for (const file of files.slice(CACHE_FILES)) rmSync(file.path, { force: true });
    } catch { /* no cache yet, or a file in use: pruned next time */ }
  }

  /** Staged files left by an interrupted transfer, after a day. */
  private cleanStaging() {
    const dir = join(HOME, "sync", "staging");
    try { for (const name of readdirSync(dir)) { const path = join(dir, name); if (Date.now() - statSync(path).mtimeMs > 86_400_000) rmSync(path, { force: true }); } } catch { /* no staging folder yet, or a file in use: next time */ }
  }

  // --- What Settings shows ----------------------------------------------------------------

  private async report(peer: Peer, state: "connecting" | "ok" | "catching-up" | "offline" | "version" | "clock" | "error", detail?: string, force = false, skew?: number) {
    const key = `${state}|${detail ?? ""}|${peer.url ?? ""}`;
    const last = this.reported.get(peer.device);
    if (!force && last?.key === key && Date.now() - last.at < REPORT_MS) return;
    this.reported.set(peer.device, { key, at: Date.now() });
    await this.runtime.runMutation("sync:report", {
      device: peer.device, name: peer.name, ...(peer.url ? { url: peer.url } : {}), dials: peer.dials, state, ...(detail ? { detail } : {}),
      heardAt: peer.heardAt || undefined, ...(state === "ok" || state === "catching-up" ? { syncedAt: Date.now() } : {}), ...(skew !== undefined ? { skewMs: skew } : {}),
    }, { internal: true }).catch((error) => console.error(`[perry] sync: could not record ${peer.name}'s state: ${String(error)}`));
  }
}
