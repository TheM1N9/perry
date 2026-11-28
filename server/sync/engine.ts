import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { commitCredentialKey, rekeyCredentialMarker, stageCredentialKey } from "../credential-encryption";
import { HOME, readRunnerConfig } from "../../runner/home";
import type { Runtime } from "../runtime";
import { ArgumentError } from "../validate";
import type { SyncControl, SyncHandle } from "../../convex/lib/sync";
import { reachableAddresses } from "../../convex/lib/devices";
import { requestBytes } from "../request-limits";
import { joinHome, LOCAL_TABLES, localPathsOf, mapLocalPaths, MIRROR_LIMIT, mirroredRelative, STORAGE, type WireRow } from "./core";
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

type Peer = {
  device: string; name: string; secret: string; urls: string[]; url: string | null; home: string;
  dials: boolean; cursor: number; acked: number; heardAt: number; exchangedAt: number;
};
type FileRef = { kind: "storage"; id: string; sha256?: string } | { kind: "home"; rel: string };
type Hello = { device: string; name: string; platform: string; home: string; schema: string; protocol: number; at: number };
type ExchangeRequest = Hello & { since: number; push: WireRow[]; pushUpTo: number; wait: boolean };
type ExchangeReply = { at: number; received: number; schema: string; home: string; name: string; rows: WireRow[]; upTo: number; more: boolean; applied: number; error?: "version" | "clock" };

export class Removed extends Error { override name = "Removed"; }
class Unreachable extends Error { override name = "Unreachable"; }

const refKey = (ref: FileRef) => (ref.kind === "storage" ? `s:${ref.id}` : `h:${ref.rel}`);

export class SyncEngine implements SyncControl {
  readonly device: string;
  private readonly peers = new Map<string, Peer>();
  private readonly loops = new Map<string, { stop: AbortController; poll: AbortController | null }>();
  private readonly reported = new Map<string, { key: string; at: number }>();
  private acting = false;
  private settleAt = 0;
  private actingSince = 0;
  private actingDevice: string | null = null;
  private roleState: { primary?: string; takeover: boolean; devices: Array<{ device: string; seenAt: number; removedAt?: number; home: string }> } = { takeover: true, devices: [] };
  private stopped = false;
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private localPetId: string | null = null;
  private schemaHash: string;
  private noticeText: string | null = null;
  private joining = false;
  private onChange = (tables: string[]) => this.localChange(tables);
  private roleListeners = new Set<() => void>();
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly runtime: Runtime) {
    this.device = runtime.sync.device;
    const tables = runtime.store.tables;
    this.schemaHash = createHash("sha256").update(JSON.stringify({ PROTOCOL, tables: Object.keys(tables).sort().map((name) => [name, tables[name]]) })).digest("hex").slice(0, 32);
  }

  // --- Lifecycle -----------------------------------------------------------------

  async start() {
    await this.runtime.exclusive(() => {
      const sql = this.runtime.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS _sync_peers (device TEXT PRIMARY KEY, name TEXT NOT NULL, secret TEXT NOT NULL, urls TEXT NOT NULL, url TEXT, home TEXT NOT NULL, dials INTEGER NOT NULL, cursor INTEGER NOT NULL, acked INTEGER NOT NULL, heardAt REAL NOT NULL, joinedAt REAL NOT NULL)`);
      sql.exec(`CREATE TABLE IF NOT EXISTS _sync_pairing (id INTEGER PRIMARY KEY CHECK(id = 1), secret TEXT NOT NULL, expiresAt REAL NOT NULL, misses INTEGER NOT NULL)`);
      this.noticeText = this.runtime.sync.state("notice");
      this.loadPeers();
    });
    const handle: SyncHandle = {
      enabled: () => this.runtime.sync.enabled,
      device: () => this.device,
      writerOf: (id, field) => this.runtime.sync.writerOf(id, field),
      mirrored: (path) => mirroredRelative(HOME, path) !== null,
      localPet: () => this.localPetId,
      primary: () => this.isPrimary(),
    };
    Object.assign(globalThis, { __perrySync: handle, __perrySyncControl: this });
    this.runtime.roles = { primary: () => this.isPrimary(), silentPeers: (grace) => this.silentPeers(grace) };
    this.runtime.events.on("change", this.onChange);
    this.cleanStaging();
    if (this.runtime.sync.enabled) await this.prepareHere(false);
    await this.evaluateRole();
    this.timers.push(setInterval(() => void this.evaluateRole(), ROLE_MS));
    this.timers.push(setInterval(() => void this.heartbeat(), HEARTBEAT_MS));
    for (const peer of this.peers.values()) if (peer.dials) this.dial(peer);
  }

  async stop() {
    this.stopped = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.runtime.events.off("change", this.onChange);
    for (const loop of this.loops.values()) { loop.stop.abort(); loop.poll?.abort(); }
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
    return { device: this.device, name: this.name(), platform: process.platform, home: HOME, schema: this.schemaHash, protocol: PROTOCOL, at: Date.now() };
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
    if (Date.now() >= this.settleAt) return true;
    // Settled early once it has spoken with every computer it can hear from (failure-cases.md, 26).
    const alive = [...this.peers.values()].filter((peer) => Date.now() - peer.heardAt < FAILOVER_MS);
    return alive.every((peer) => peer.exchangedAt > this.actingSince);
  }

  roleView() {
    return { acting: this.actingDevice, me: this.device, settled: !this.acting || this.isPrimary() };
  }

  private async evaluateRole() {
    if (this.stopped) return;
    if (!this.runtime.sync.enabled) { this.setActing(true, this.device); return; }
    try {
      const { value } = await this.runtime.runQuery("sync:roleState", {}, { internal: true });
      const state = value as { settings: { primary: string; takeover: boolean } | null; devices: Array<{ device: string; seenAt: number; removedAt?: number; home: string }> };
      this.roleState = { primary: state.settings?.primary, takeover: state.settings?.takeover ?? true, devices: state.devices };
      // This computer removed by another, which only got here through a third: it stops syncing.
      if (state.devices.find((row) => row.device === this.device)?.removedAt) { await this.removedHere("Another of your computers removed this one from sync."); return; }
      for (const peer of [...this.peers.values()]) if (state.devices.find((row) => row.device === peer.device)?.removedAt) await this.dropPeer(peer.device);
    } catch (error) {
      console.error(`[perry] sync: could not read who is main: ${String(error)}`);
      return;
    }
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
    if (acting) setTimeout(() => this.roleChanged(), SETTLE_MS + 50).unref?.();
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
    await this.prepareHere(true);
  }

  private async prepareHere(starts: boolean) {
    const pet = await this.runtime.runMutation("sync:prepareDevice", {
      device: this.device, name: this.name(), platform: process.platform, home: HOME, schema: this.schemaHash, starts,
      ...(readRunnerConfig().token ? { runnerToken: readRunnerConfig().token } : {}),
    }, { internal: true });
    this.localPetId = String(pet);
  }

  // --- Pairing (the computer showing the code) ---------------------------------------

  createPairing(): { code: string; expiresAt: number } {
    // Inside the calling mutation's transaction.
    const secret = newSecret();
    const expiresAt = Date.now() + PAIRING_MS;
    this.runtime.sql.prepare("INSERT INTO _sync_pairing (id, secret, expiresAt, misses) VALUES (1, ?, ?, 0) ON CONFLICT(id) DO UPDATE SET secret = excluded.secret, expiresAt = excluded.expiresAt, misses = 0").run(secret, expiresAt);
    const port = Number(process.env.PERRY_PORT ?? process.env.PORT ?? 7377);
    const payload = { v: PROTOCOL, h: this.device, n: this.name(), a: reachableAddresses().map(({ address }) => `http://${address}:${port}`), s: secret };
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
    const from = request.headers.get("x-perry-sync-device") ?? "";
    if (!/^[0-9a-z]{16}$/.test(from) || from === this.device) return new Response("Unknown computer.", { status: 400 });
    const body = await requestBytes(request, MIRROR_LIMIT + 1024 * 1024);
    try {
      if (op === "join") return await this.serveJoin(from, body);
      const peer = this.peers.get(from);
      if (!peer || !this.runtime.sync.enabled) return new Response("This computer no longer syncs with that one.", { status: 410 });
      const key = keyFrom(peer.secret, "link");
      if (op === "file-get") {
        const ref = open<FileRef & { kind: string; table?: string; id?: string }>(key, body, `file-get|${from}|${this.device}`);
        // A file this computer cannot read counts as not here, so one bad file never holds sync up.
        const bytes = await this.readForPeer(ref).catch(() => null);
        if (!bytes) return new Response("Not here.", { status: 404 });
        return new Response(new Uint8Array(sealBytes(key, bytes, `file|${this.device}|${from}|${JSON.stringify(ref)}`)), { headers: { "content-type": "application/octet-stream" } });
      }
      if (op === "file-need") {
        const { refs } = open<{ refs: FileRef[] }>(key, body, `file-need|${from}|${this.device}`);
        const missing = refs.filter((ref) => !this.hasFile(ref, peer.home));
        return this.sealed(key, { missing: missing.map(refKey) }, `file-need-reply|${this.device}|${from}`);
      }
      if (op === "file-put") {
        const ref = JSON.parse(Buffer.from(request.headers.get("x-perry-sync-ref") ?? "", "base64url").toString("utf8")) as FileRef;
        const bytes = openBytes(key, body, `file-put|${from}|${this.device}|${refKey(ref)}`);
        if (bytes.length > MIRROR_LIMIT) return new Response("Too big.", { status: 413 });
        if (ref.kind === "storage" && !/^[A-Za-z0-9_-]{8,80}$/.test(ref.id)) return new Response("Bad file.", { status: 400 });
        if (ref.kind === "home" && !mirroredRelative(HOME, joinHome(HOME, ref.rel))) return new Response("Bad file.", { status: 400 });
        writeFileSync(this.staged(ref), bytes);
        return new Response(null, { status: 204 });
      }
      if (op === "leave") {
        open<{ at: number }>(key, body, `leave|${from}|${this.device}`);
        await this.runtime.runMutation("sync:markRemoved", { device: from, by: this.device }, { internal: true });
        await this.dropPeer(from);
        return new Response(null, { status: 204 });
      }
      if (op === "exchange") return await this.serveExchange(peer, key, body, request.signal);
      return new Response("Unknown operation.", { status: 404 });
    } catch (error) {
      if (error instanceof SealError) return new Response("Could not authenticate this request.", { status: 401 });
      console.error(`[perry] sync: ${op} from ${from} failed: ${String(error)}`);
      return new Response("This computer could not handle that sync request.", { status: 500 });
    }
  }

  private sealed(key: Buffer, value: unknown, aad: string) {
    return new Response(new Uint8Array(seal(key, value, aad)), { headers: { "content-type": "application/octet-stream" } });
  }

  private async serveJoin(from: string, body: Uint8Array): Promise<Response> {
    const pairing = await this.runtime.exclusive(() => this.runtime.sql.prepare("SELECT secret, expiresAt, misses FROM _sync_pairing WHERE id = 1").get() as { secret: string; expiresAt: number; misses: number } | undefined);
    if (!pairing || pairing.expiresAt <= Date.now() || pairing.misses >= PAIRING_MISSES) return new Response("No pairing code is open on this computer. Make a new one in Settings → Computers.", { status: 403 });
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
    const peer: Peer = { device: from, name: hello.name.slice(0, 80), secret: link, urls: [], url: null, home: hello.home, dials: false, cursor: 0, acked: 0, heardAt: Date.now(), exchangedAt: 0 };
    await this.runtime.exclusive(() => {
      this.savePeer(peer);
      this.runtime.sql.exec("DELETE FROM _sync_pairing");
      this.peers.set(from, peer);
    });
    await this.report(peer, "connecting", undefined, true);
    console.log(`[perry] sync: ${peer.name} joined`);
    return this.sealed(key, { device: this.device, name: this.name(), home: HOME, schema: this.schemaHash, link, credentialKey: process.env.PERRY_CREDENTIAL_KEY, at: Date.now() }, `join-reply|${this.device}|${from}`);
  }

  private async serveExchange(peer: Peer, key: Buffer, body: Uint8Array, signal: AbortSignal): Promise<Response> {
    const message = open<ExchangeRequest>(key, body, `exchange|${peer.device}|${this.device}`);
    const received = Date.now();
    const replyAad = `exchange-reply|${this.device}|${peer.device}`;
    const base = { received, schema: this.schemaHash, home: HOME, name: this.name(), rows: [], upTo: message.since, more: false, applied: 0 };
    if (Math.abs(message.at - received) > MESSAGE_AGE_MS) return this.sealed(key, { ...base, at: Date.now(), error: "clock" }, replyAad);
    peer.heardAt = received;
    peer.name = message.name.slice(0, 80);
    peer.home = message.home;
    if (message.schema !== this.schemaHash || message.protocol !== PROTOCOL) {
      await this.report(peer, "version", "This computer and that one run different versions of Perry. Update Perry on both to keep syncing.");
      return this.sealed(key, { ...base, at: Date.now(), error: "version" }, replyAad);
    }
    if (message.push.length) await this.applyFrom(peer, message.push, message.home, null);
    peer.exchangedAt = Date.now();
    await this.persist(peer);
    let out = await this.runtime.changesFor(message.since, peer.device);
    if (!out.rows.length && message.wait && !out.more) {
      await this.waitForChange(signal, LONG_POLL_MS);
      if (signal.aborted) return new Response(null, { status: 499 });
      out = await this.runtime.changesFor(message.since, peer.device);
    }
    await this.report(peer, "ok");
    return this.sealed(key, { ...base, at: Date.now(), rows: out.rows, upTo: out.upTo, more: out.more, applied: message.pushUpTo } satisfies ExchangeReply, replyAad);
  }

  private waitForChange(signal: AbortSignal, ms: number): Promise<void> {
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
    if (this.runtime.sync.enabled && this.peers.size) throw new ArgumentError("This computer already syncs. Leave its sync group first, in Settings → Computers.");
    const envFile = join(process.cwd(), ".env.local");
    if (existsSync(envFile) && /^\s*PERRY_CREDENTIAL_KEY\s*=/m.test(readFileSync(envFile, "utf8"))) {
      throw new ArgumentError("PERRY_CREDENTIAL_KEY is set in .env.local. Remove it (its key stays in ~/.perry/credential-key) before joining, since joining changes this computer's key.");
    }
    const match = /^perry-sync-([A-Za-z0-9_-]+)$/.exec(code);
    let payload: { v: number; h: string; n: string; a: string[]; s: string };
    try { payload = JSON.parse(Buffer.from(match![1], "base64url").toString("utf8")); }
    catch { throw new ArgumentError("That is not a Perry sync code. Copy the whole code from Settings → Computers on the other computer."); }
    if (payload.v !== PROTOCOL) throw new ArgumentError("That code is from another version of Perry. Update Perry on both computers.");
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
          if (!response.ok) { failures.push(`${url}: ${(await response.text()).slice(0, 200)}`); if (response.status === 403) break; continue; }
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
      stageCredentialKey(HOME, reply.credentialKey);
      const previousKey = process.env.PERRY_CREDENTIAL_KEY;
      const credentialKey = reply.credentialKey;
      try {
        await this.runtime.resetForJoin(() => {
          process.env.PERRY_CREDENTIAL_KEY = credentialKey;
          rekeyCredentialMarker(this.runtime.sql);
        });
      } catch (error) {
        if (previousKey === undefined) delete process.env.PERRY_CREDENTIAL_KEY; else process.env.PERRY_CREDENTIAL_KEY = previousKey;
        rmSync(join(HOME, "credential-key.next"), { force: true });
        throw error;
      }
      commitCredentialKey(HOME);
      const peer: Peer = { device: reply.device, name: reply.name, secret: reply.link, urls: [used, ...payload.a.filter((url) => url !== used)], url: used, home: reply.home, dials: true, cursor: 0, acked: 0, heardAt: Date.now(), exchangedAt: 0 };
      await this.runtime.exclusive(() => {
        this.runtime.sql.exec("DELETE FROM _sync_peers");
        this.savePeer(peer);
        this.loadPeers();
        this.noticeText = null;
        this.runtime.sync.setState("notice", null);
      });
      // This computer's runner and its own row: its old ones were in the data just replaced (failure-cases.md, 18).
      await (globalThis as { __perryReconnectRunner?: () => Promise<void> }).__perryReconnectRunner?.();
      await this.prepareHere(false);
      await this.report(this.peers.get(peer.device)!, "catching-up", undefined, true);
      this.dial(this.peers.get(peer.device)!);
      console.log(`[perry] sync: joined ${reply.name}; this computer's previous data is in ${backup}`);
      return { name: reply.name };
    } finally {
      this.joining = false;
    }
  }

  /** Everything of this computer's own, before it takes the group's data (failure-cases.md, 12–13). */
  private async backupBeforeJoin(): Promise<string> {
    const dir = join(HOME, "sync-backups", `before-sync-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    mkdirSync(dir, { recursive: true });
    await this.runtime.exclusive(() => this.runtime.sql.prepare("VACUUM INTO ?").run(join(dir, "perry.sqlite")));
    if (existsSync(join(HOME, "credential-key"))) copyFileSync(join(HOME, "credential-key"), join(dir, "credential-key"));
    // Older backups are encrypted with this computer's key: they move with it, so the next start's backup check passes.
    if (existsSync(join(HOME, "backups"))) renameSync(join(HOME, "backups"), join(dir, "backups"));
    const storage = join(HOME, "storage");
    if (existsSync(storage)) { renameSync(storage, join(dir, "storage")); mkdirSync(storage, { recursive: true }); }
    return dir;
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
    this.loops.get(device)?.poll?.abort();
  }

  private async dropPeer(device: string) {
    const loop = this.loops.get(device);
    loop?.stop.abort(); loop?.poll?.abort();
    this.loops.delete(device);
    this.reported.delete(device);
    await this.runtime.exclusive(() => { this.runtime.sql.prepare("DELETE FROM _sync_peers WHERE device = ?").run(device); this.peers.delete(device); });
    await this.runtime.runMutation("sync:forgetLinks", { device }, { internal: true }).catch(() => {});
  }

  private async removedHere(why: string) {
    await this.stopSyncing(why);
  }

  /** Sync off here: this computer keeps its copy and runs on its own again. */
  private async stopSyncing(notice: string | null) {
    for (const loop of this.loops.values()) { loop.stop.abort(); loop.poll?.abort(); }
    this.loops.clear();
    this.reported.clear();
    await this.runtime.exclusive(() => {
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
    const loop = { stop: new AbortController(), poll: null as AbortController | null };
    this.loops.set(peer.device, loop);
    void this.run(peer, loop).finally(() => { if (this.loops.get(peer.device) === loop) this.loops.delete(peer.device); });
  }

  private async run(peer: Peer, loop: { stop: AbortController; poll: AbortController | null }) {
    let failures = 0;
    while (!loop.stop.signal.aborted && !this.stopped) {
      const attempt = new AbortController();
      loop.poll = attempt;
      try {
        const push = await this.runtime.changesFor(peer.acked, peer.device, 300);
        await this.sendFiles(peer, push.rows, attempt.signal);
        const wait = push.rows.length === 0 && !push.more;
        const t0 = Date.now();
        const reply = await this.post<ExchangeReply>(peer, "exchange", { ...this.hello(), since: peer.cursor, push: push.rows, pushUpTo: push.upTo, wait } satisfies ExchangeRequest, attempt.signal, wait ? LONG_POLL_MS + 15_000 : 120_000);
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
        if (reply.rows.length) await this.applyFrom(peer, reply.rows, reply.home, attempt.signal);
        peer.cursor = reply.upTo;
        peer.exchangedAt = Date.now();
        await this.persist(peer);
        await this.report(peer, reply.more || push.more ? "catching-up" : "ok", undefined, false, skew);
        failures = 0;
      } catch (error) {
        if (loop.stop.signal.aborted || this.stopped) return;
        if (error instanceof Removed) { await this.removedHere(`${peer.name} removed this computer from sync.`); return; }
        // Aborted to send a change made here at once.
        if (attempt.signal.aborted) continue;
        failures++;
        const reason = error instanceof Unreachable ? `${peer.name} is not reachable${peer.url ? ` at ${peer.url}` : ""}.` : error instanceof Error ? error.message : String(error);
        // Another of the addresses it was paired with, in turn (failure-cases.md, 16).
        if (error instanceof Unreachable && peer.urls.length > 1) peer.url = peer.urls[(Math.max(0, peer.urls.indexOf(peer.url ?? "")) + 1) % peer.urls.length];
        await this.report(peer, error instanceof Unreachable ? "offline" : "error", reason);
        await this.sleep(Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)), loop.stop.signal);
      } finally {
        if (loop.poll === attempt) loop.poll = null;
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
      for (const loop of this.loops.values()) loop.poll?.abort();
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
    if (response.status === 410) throw new Removed();
    if (response.status === 204) return undefined as T;
    if (!response.ok) throw new ArgumentError(`${peer.name} answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    return open<T>(key, new Uint8Array(await response.arrayBuffer()), `${op}-reply|${peer.device}|${this.device}`);
  }

  // --- Applying changes, with their files -----------------------------------------------

  /** Changes from `peer`, its paths rewritten to this computer's and their files here first (failure-cases.md, 35). */
  private async applyFrom(peer: Peer, rows: WireRow[], home: string, signal: AbortSignal | null) {
    const refs: FileRef[] = [];
    for (const row of rows) refs.push(...this.refsOf(row, home));
    if (signal) {
      // This computer asks for the files the changes name.
      // A file the other computer does not have, or one too big to copy ahead, is left out (fetched when opened);
      // any other failure stops the batch, so it is tried again and no row arrives without its file (failure-cases.md, 35).
      for (const ref of refs) {
        if (this.hasFile(ref, home) || existsSync(this.staged(ref))) continue;
        const bytes = await this.fetchFile(peer, ref, signal);
        if (bytes && this.verified(ref, bytes)) writeFileSync(this.staged(ref), bytes);
      }
    }
    const rewrite = (path: string) => { const rel = mirroredRelative(home, path); return rel ? joinHome(HOME, rel) : path; };
    const local = rows.map((row) => (row.doc ? { ...row, doc: mapLocalPaths(row.doc, rewrite) as Record<string, unknown> } : row));
    const result = await this.runtime.applySync(local, peer.device, () => this.place(refs));
    if (result.released.length) await this.release(result.released);
  }

  private refsOf(row: WireRow, home: string): FileRef[] {
    if (!row.alive || !row.doc) return [];
    if (row.tbl === STORAGE) return [{ kind: "storage", id: row.id, sha256: typeof row.doc.sha256 === "string" ? row.doc.sha256 : undefined }];
    const refs: FileRef[] = [];
    for (const path of localPathsOf(row.doc)) {
      const rel = mirroredRelative(home, path);
      if (rel) refs.push({ kind: "home", rel });
    }
    return refs;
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

  private verified(ref: FileRef, bytes: Buffer) {
    return ref.kind !== "storage" || !ref.sha256 || createHash("sha256").update(bytes).digest("base64") === ref.sha256;
  }

  /** Staged files into place, just before the changes naming them commit. */
  private place(refs: FileRef[]) {
    for (const ref of refs) {
      const staged = this.staged(ref);
      if (!existsSync(staged)) continue;
      const target = this.finalPath(ref);
      try {
        if (existsSync(target)) { unlinkSync(staged); continue; }
        mkdirSync(dirname(target), { recursive: true });
        renameSync(staged, target);
      } catch (error) { console.error(`[perry] sync: could not place a file: ${String(error)}`); }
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

  private async fetchFile(peer: Peer, ref: FileRef | { kind: "row"; table: string; id: string }, signal: AbortSignal): Promise<Buffer | null> {
    if (!peer.url) return null;
    const key = keyFrom(peer.secret, "link");
    const response = await fetch(`${peer.url}/api/sync/file-get`, {
      method: "POST", headers: { "x-perry-sync-device": this.device, "content-type": "application/octet-stream" },
      body: new Uint8Array(seal(key, ref, `file-get|${this.device}|${peer.device}`)), signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
    });
    if (response.status === 410) throw new Removed();
    // Not there, or too big to copy ahead: nothing to wait for. Anything else is worth trying again.
    if (response.status === 404) return null;
    if (!response.ok) throw new Unreachable(`${peer.name} could not send a file (${response.status}).`);
    return openBytes(key, new Uint8Array(await response.arrayBuffer()), `file|${peer.device}|${this.device}|${JSON.stringify(ref)}`);
  }

  /** Before sending changes: the files they name that the other computer does not have yet, sent first. */
  private async sendFiles(peer: Peer, rows: WireRow[], signal: AbortSignal) {
    const refs = rows.flatMap((row) => this.refsOf(row, HOME)).filter((ref) => this.hasFile(ref));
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
      if (response.status === 410) throw new Removed();
    }
  }

  /** A file another computer asks for: a stored file, one in Perry's mirrored folders, or the file a document names here (36). */
  private async readForPeer(ref: { kind: string; id?: string; rel?: string; table?: string }): Promise<Buffer | null> {
    let path: string | null = null;
    if (ref.kind === "storage" && ref.id && /^[A-Za-z0-9_-]{8,80}$/.test(ref.id)) path = (await this.runtime.fileInfo(ref.id)) ? this.runtime.storagePath(ref.id) : null;
    else if (ref.kind === "home" && ref.rel) path = mirroredRelative(HOME, joinHome(HOME, ref.rel)) === ref.rel ? joinHome(HOME, ref.rel) : null;
    else if (ref.kind === "row" && ref.id && (ref.table === "chatAttachments" || ref.table === "library")) {
      const found = await this.runtime.runQuery(ref.table === "library" ? "library:file" : "media:localAttachment", { key: process.env.DASHBOARD_KEY ?? "", id: ref.id }).catch(() => null);
      const value = found?.value as { localPath?: string; path?: string } | null | undefined;
      path = value?.localPath ?? value?.path ?? null;
    }
    if (!path || !existsSync(path)) return null;
    if (statSync(path).size > MIRROR_LIMIT) return null;
    return readFileSync(path);
  }

  /**
   * A file this computer should have and does not (too big to copy ahead, or
   * named by another computer's document outside Perry's folders): fetched from
   * the computers it syncs with, into a small cache (failure-cases.md, 36, 39).
   */
  async fetchMissing(request: { path?: string; table?: string; id?: string }): Promise<string | null> {
    if (!this.runtime.sync.enabled) return null;
    let ref: FileRef | { kind: "row"; table: string; id: string } | null = null;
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
      if (existsSync(target)) return target;
    }
    if (!ref || !target) return null;
    for (const peer of this.peers.values()) {
      const bytes = await this.fetchFile(peer, ref, AbortSignal.timeout(300_000)).catch(() => null);
      if (!bytes) continue;
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
      if (ref.kind === "row") this.pruneCache();
      return target;
    }
    return null;
  }

  private pruneCache() {
    const cache = join(HOME, "sync", "cache");
    try {
      const files = readdirSync(cache).map((name) => ({ path: join(cache, name), at: statSync(join(cache, name)).mtimeMs })).sort((a, b) => b.at - a.at);
      for (const file of files.slice(CACHE_FILES)) rmSync(file.path, { force: true });
    } catch {}
  }

  /** Staged files left by an interrupted transfer, after a day. */
  private cleanStaging() {
    const dir = join(HOME, "sync", "staging");
    try { for (const name of readdirSync(dir)) { const path = join(dir, name); if (Date.now() - statSync(path).mtimeMs > 86_400_000) rmSync(path, { force: true }); } } catch {}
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
