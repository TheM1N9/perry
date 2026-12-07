/**
 * Reaching Perry from anywhere, the phone's side (failure-cases.md, "The phone's half", written first; the numbers in the
 * checks are its). On a Mac: the phone's real Swift link as a program of its own (phone-link.swift), the app's own code for
 * finding Perry (mobile/src/perry), the real worker, and a throwaway Perry from the production build. It goes through iroh's
 * public relays, so it needs the internet and isn't in CI. Made-up data only; no address is written down.
 *
 *   pnpm build && pnpm --dir mobile install
 *   bun artifacts/anywhere/phone-run.ts <outDir>
 *
 * PERRY_LINK=<command> runs another program as the link: phone-link.kt compiled with Android's AnywhereLink.kt, against
 * computer.iroh:iroh 1.2.0, jna 5.15.0 and kotlinx-coroutines-core-jvm 1.9.0. Give Java a small heap
 * (-Xmx64m), or P17 measures what it hasn't cleaned up yet.
 */
import assert from "node:assert/strict";
import { execFileSync, fork, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SecretKey } from "@number0/iroh";
import { perry, redact, REPO, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "anywhere-phone"));
const WORKER = join(REPO, "server", "anywhere-worker.mjs");
const only = process.env.ONLY?.split(",");
mkdirSync(OUT, { recursive: true });
const checks: Record<string, boolean> = {};
const notes: Record<string, unknown> = {};
const step = async (name: string, run: () => Promise<unknown>) => {
  if (only && !only.some((one) => name.startsWith(`${one} `))) return;
  try { const note = await run(); checks[name] = true; if (note !== undefined) notes[name] = note; console.log(`ok   ${name}${note === undefined ? "" : ` ${JSON.stringify(note)}`}`); }
  catch (error) { checks[name] = false; notes[name] = String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500); console.log(`FAIL ${name}: ${String(error).slice(0, 600)}`); }
};
const until = async (what: string, test: () => unknown, seconds = 30) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) if (await Promise.resolve().then(test).catch(() => false)) return;
  throw new Error(`timed out: ${what}`);
};
const within = (what: string, ms: number, least: number, most: number) => assert.ok(ms >= least && ms <= most, `${what}: ${ms} ms`);

// --- The link -----------------------------------------------------------------------------------------------------

/** What is used of Bun, whose types the repository doesn't have. */
declare const Bun: { plugin(plugin: { name: string; setup(build: { module(name: string, load: () => { loader: "object"; exports: object }): void }): void }): void };
const LINK = process.env.PERRY_LINK?.split(" ");
const ROOT = join(REPO, "node_modules", ".cache", "anywhere-phone-link");
const IOS = join(REPO, "mobile", "modules", "perry-anywhere", "ios");
mkdirSync(join(ROOT, "Sources", "link"), { recursive: true });
writeFileSync(join(ROOT, "Package.swift"), `// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "link", platforms: [.macOS("14.5")], dependencies: [.package(url: "https://github.com/n0-computer/iroh-ffi", exact: "1.2.0")],
  targets: [.executableTarget(name: "link", dependencies: [.product(name: "IrohLib", package: "iroh-ffi")])])
`);
copyFileSync(join(IOS, "AnywhereLink.swift"), join(ROOT, "Sources", "link", "AnywhereLink.swift"));
copyFileSync(join(REPO, "artifacts", "anywhere", "phone-link.swift"), join(ROOT, "Sources", "link", "main.swift"));
if (!LINK) execFileSync("swift", ["build", "-c", "release"], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });

const BASE_PORT = 41_000 + Math.floor(Math.random() * 5_000);
const PORTS = Array.from({ length: 5 }, (_, n) => BASE_PORT + n);
type Said = { n: number; port?: number; secret?: string; id?: string; path?: string; removed?: boolean; error?: string };
const links: Link[] = [];
class Link {
  child: ChildProcess;
  private asked = 0;
  private waiting = new Map<number, { done: (said: Said) => void; fail: (error: Error) => void }>();
  private over = false;
  constructor() {
    const [command, ...args] = LINK ?? [join(ROOT, ".build", "release", "link")];
    this.child = spawn(command!, args, { stdio: ["pipe", "pipe", "inherit"] });
    let rest = "";
    this.child.stdout!.on("data", (chunk) => { const lines = (rest + chunk).split("\n"); rest = lines.pop()!; for (const line of lines) { const said = JSON.parse(line) as Said; this.waiting.get(said.n)?.done(said); this.waiting.delete(said.n); } });
    const over = () => { this.over = true; for (const { fail } of this.waiting.values()) fail(new Error("the link ended")); this.waiting.clear(); };
    this.child.on("error", over).on("exit", over);
    this.child.stdin!.on("error", () => {});
    links.push(this);
  }
  async tell(what: string, more: object = {}) {
    if (this.over) throw new Error("the link ended");
    const n = ++this.asked;
    const said = await new Promise<Said>((done, fail) => { this.waiting.set(n, { done, fail }); this.child.stdin!.write(`${JSON.stringify({ n, what, ...more })}\n`); });
    if (said.error) throw new Error(said.error);
    return said;
  }
  start = async (secret: string, perry: string, ports = PORTS) => (await this.tell("start", { secret, perry, ports })).port!;
  status = () => this.tell("status");
  async end() { this.child.kill("SIGKILL"); await until("the link ends", () => this.child.signalCode !== null || this.child.exitCode !== null, 5); }
}
const idOf = (secret: string) => SecretKey.fromBytes([...Buffer.from(secret, "hex")]).public().toString();
const rss = (child: ChildProcess) => Number(spawnSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" }).stdout) / 1024;

type Answer = { status: number; body: string; ms: number };
/** One request to a loopback port. Rejects when the connection breaks before the answer is whole. */
async function ask(port: number, path = "/api/version", init: RequestInit = {}, seconds = 40): Promise<Answer> {
  const started = performance.now();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { ...init, signal: AbortSignal.timeout(seconds * 1000), keepalive: false });
  const body = await response.text();
  return { status: response.status, body, ms: Math.round(performance.now() - started) };
}

// --- A worker, before a stand-in for Perry that shows what reaches him ----------------------------------------------

const BIG = 160 * 1024 * 1024;
let open = 0, taken = 0;
const standIn = createServer((request, response) => {
  open++;
  response.on("close", () => { open--; });
  if (request.url === "/api/backend/events") { response.writeHead(200, { "content-type": "text/event-stream" }); response.write(":\n\n"); return; }
  if (request.url === "/api/backend/storage/slow") { setTimeout(() => response.end("slow"), 12_000); return; }
  if (request.url === "/api/backend/storage/big") { response.writeHead(200, { "content-length": BIG }); const block = Buffer.alloc(64 * 1024, 7); let sent = 0; const more = () => { while (sent < BIG && !response.destroyed) { sent += block.length; if (!response.write(block)) { response.once("drain", more); return; } } response.end(); }; more(); return; }
  if (request.url!.endsWith("ticket=early")) { response.writeHead(413); response.end("too large"); return; }
  if (request.url!.endsWith("ticket=slow")) { taken = 0; setTimeout(() => request.on("data", (part) => { taken += part.length; }).on("end", () => response.end("{}")), 5000); return; }
  request.resume().on("end", () => response.end("{}"));
});
await new Promise<void>((done) => standIn.listen(0, "127.0.0.1", done));
const perrySecret = randomBytes(32).toString("hex"), phoneSecret = randomBytes(32).toString("hex");
const [perryId, phoneId] = [idOf(perrySecret), idOf(phoneSecret)];
let worker: ChildProcess;
async function startWorker() {
  worker = fork(WORKER, [], { cwd: REPO, execPath: "node", execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: process.env.PATH!, HOME: process.env.HOME! }, serialization: "json" });
  let connected = false, over = false;
  worker.on("message", (message: { type?: string; connected?: boolean }) => { connected ||= Boolean(message.connected); over ||= message.type === "failed"; }).on("exit", () => { over = true; });
  worker.send({ type: "start", key: perrySecret, relays: null, host: "127.0.0.1", port: (standIn.address() as { port: number }).port, header: "x-perry-anywhere", mark: "m", phones: [[phoneId, "dev1"]] });
  await until("the worker reaches a relay", () => connected || over, 60);
  if (!connected) throw new Error("the worker ended");
}
const endWorker = async (signal: NodeJS.Signals = "SIGKILL") => { worker.kill(signal); await until("the worker ends", () => worker.signalCode !== null || worker.exitCode !== null, 5); };

const desk = await perry({
  engine: null, host: "127.0.0.1", runnerEnv: () => ({}), name: "anywhere-phone", outDir: join(OUT, "desk"),
  env: {
    PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GROQ_API_KEY: "", PERRY_EXPO_PUSH_URL: "http://127.0.0.1:9",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
  },
});

try {
  await startWorker();
  let phone = new Link();
  let port = await phone.start(phoneSecret, perryId);

  await step("P5 a request made the moment the port opens waits for iroh, and is answered", async () => {
    await phone.end();
    phone = new Link();
    port = await phone.start(phoneSecret, perryId);
    assert.equal(port, PORTS[0]);
    const first = await ask(port, "/api/phone-app/manifest");
    assert.equal(first.status, 200);
    return { firstAnswerMs: first.ms };
  });
  await step("P13 thirty requests at once on a cold link make one call", async () => {
    await phone.tell("hangUp");
    await until("hung up", async () => !(await phone.status()).path, 5);
    const all = await Promise.all(Array.from({ length: 30 }, () => ask(port)));
    assert.ok(all.every((one) => one.status === 200));
    // A second call would have closed the first one's requests as replaced.
    return { slowestMs: Math.max(...all.map((one) => one.ms)) };
  });
  await step("P8 killed and opened again at once, the link has its port back", async () => {
    for (let n = 0; n < 5; n++) {
      const held = connect(port, "127.0.0.1", () => held.write("GET /api/backend/events HTTP/1.1\r\nhost: a\r\n\r\n"));
      held.on("error", () => {});
      await ask(port);
      await phone.end();
      phone = new Link();
      assert.equal(await phone.start(phoneSecret, perryId), PORTS[0]);
    }
  });
  await step("P7 another app on the port: the next one is used, and the other app hears nothing", async () => {
    await phone.end();
    let heard = 0;
    const other = createTcpServer((socket) => { heard++; socket.destroy(); });
    await new Promise<void>((done) => other.listen(PORTS[0], "127.0.0.1", done));
    phone = new Link();
    port = await phone.start(phoneSecret, perryId);
    assert.equal(port, PORTS[1]);
    assert.equal((await ask(port)).status, 200);
    assert.equal(heard, 0);
    await new Promise((done) => other.close(done));
    // And the other way round: while the link has it, no other app can take it.
    const thief = createTcpServer();
    const why = await new Promise<string>((done) => { thief.on("error", (error: NodeJS.ErrnoException) => done(error.code!)); thief.listen(port, "127.0.0.1", () => done("taken")); });
    thief.close();
    assert.equal(why, "EADDRINUSE");
    await assert.rejects(new Link().start(phoneSecret, perryId, [port]), /in use|no port/i);
  });
  await step("P9 opened again after the app was suspended: the same port, and requests go on", async () => {
    for (let n = 0; n < 20; n++) assert.equal((await phone.tell("reopen", { ports: PORTS })).port, port);
    assert.equal((await ask(port)).status, 200);
  });
  await step("P10 a slow Perry isn't taken for a dead path, nor a quiet one", async () => {
    const socket = connect(port, "127.0.0.1", () => socket.write("GET /api/backend/events HTTP/1.1\r\nhost: a\r\n\r\n"));
    let ended = false;
    socket.on("error", () => {}).on("close", () => { ended = true; }).resume();
    const slow = await ask(port, "/api/backend/storage/slow");
    assert.deepEqual([slow.status, slow.body], [200, "slow"]);
    await sleep(45_000);
    assert.equal(ended, false, "the change stream was cut");
    socket.destroy();
  });
  await step("P10 a path gone silent is left after about 3 seconds, and the next request gets through once Perry is back", async () => {
    assert.equal((await ask(port)).status, 200);
    worker.kill("SIGSTOP");
    const started = performance.now();
    await assert.rejects(ask(port));
    const ms = Math.round(performance.now() - started);
    worker.kill("SIGCONT");
    within("left", ms, 2_500, 5_000);
    const again = await ask(port);
    assert.equal(again.status, 200);
    // Quiet when it went: noticed without anyone asking for anything.
    let cut = 0;
    const socket = connect(port, "127.0.0.1", () => socket.write("GET /api/backend/events HTTP/1.1\r\nhost: a\r\n\r\n"));
    socket.on("error", () => {}).on("close", () => { cut = performance.now(); }).resume();
    await sleep(3_000);
    worker.kill("SIGSTOP");
    const quiet = performance.now();
    await until("the stream cut", () => cut, 15).finally(() => worker.kill("SIGCONT"));
    within("noticed", Math.round(cut - quiet), 2_500, 11_000);
    return { leftMs: ms, againMs: again.ms, quietMs: Math.round(cut - quiet) };
  });
  await step("P11 a restarted Perry, who no longer knows the phone's address, is found again", async () => {
    assert.equal((await ask(port)).status, 200);
    await until("a direct path", async () => (await phone.status()).path === "direct", 20);
    await endWorker();
    await startWorker();
    const started = performance.now();
    await until("an answer", async () => (await ask(port, undefined, {}, 12)).status === 200, 30);
    return { ms: Math.round(performance.now() - started) };
  });
  await step("P12 a call nobody answers is given up, and the one after it gets through", async () => {
    await endWorker();
    await phone.tell("hangUp");
    const started = performance.now();
    await assert.rejects(ask(port));
    const ms = Math.round(performance.now() - started);
    within("given up", ms, 0, 12_000);
    await startWorker();
    const back = await ask(port);
    assert.equal(back.status, 200);
    return { givenUpMs: ms, backMs: back.ms };
  });
  await step("P15 uploads Perry refuses early: his answer comes through each time", async () => {
    for (let n = 0; n < 20; n++) {
      const answer = await ask(port, "/api/backend/storage/upload?ticket=early", { method: "POST", body: Buffer.alloc(8 * 1024 * 1024, 1) });
      assert.deepEqual([answer.status, answer.body], [413, "too large"]);
    }
    await until("let go", () => open === 0, 5);
  });
  await step("P16 requests the app leaves are let go at Perry's end", async () => {
    const sockets = Array.from({ length: 4 }, () => { const socket = connect(port, "127.0.0.1", () => socket.write("GET /api/backend/events HTTP/1.1\r\nhost: a\r\n\r\n")); socket.on("error", () => {}).resume(); return socket; });
    await until("all open", () => open === 4, 10);
    const started = performance.now();
    sockets.forEach((socket, n) => n % 2 ? socket.destroy() : socket.end());
    await until("let go", () => open === 0, 5);
    return { ms: Math.round(performance.now() - started) };
  });
  await step("P17 a large upload and a large download pass through, held by nobody", async () => {
    const before = rss(phone.child);
    let peak = before, got = 0;
    const timer = setInterval(() => { peak = Math.max(peak, rss(phone.child)); }, 200);
    try {
      assert.equal((await ask(port, "/api/backend/storage/upload?ticket=slow", { method: "POST", body: Buffer.alloc(BIG, 1) }, 180)).status, 200);
      assert.equal(taken, BIG);
      const response = await fetch(`http://127.0.0.1:${port}/api/backend/storage/big`);
      for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) { got += part.length; if (got < 1024 * 1024) await sleep(100); }
    } finally { clearInterval(timer); }
    assert.equal(got, BIG);
    assert.ok(peak - before < 60, `${Math.round(before)} MB, then ${Math.round(peak)}`);
    return { beforeMb: Math.round(before), peakMb: Math.round(peak) };
  });
  await step("P18 an answer cut off half way is a broken connection", async () => {
    const result = await new Promise<{ bytes: number; code: string }>((done) => {
      let bytes = 0, code = "";
      const socket = connect(port, "127.0.0.1", () => socket.write("GET /api/backend/storage/big HTTP/1.1\r\nhost: a\r\n\r\n"));
      socket.on("data", (part) => { if (!bytes) setTimeout(() => void phone.tell("hangUp"), 50); bytes += part.length; }).on("error", (error: NodeJS.ErrnoException) => { code = error.code!; }).on("close", () => done({ bytes, code }));
    });
    assert.ok(result.bytes < BIG);
    assert.equal(result.code, "ECONNRESET");
    assert.equal((await ask(port)).status, 200, "and the next one is whole");
  });
  await step("P14 unused for half a minute, the connection is let go, and made again when wanted", async () => {
    assert.equal((await ask(port)).status, 200);
    assert.ok((await phone.status()).path);
    const started = performance.now();
    await until("let go", async () => !(await phone.status()).path, 90);
    const ms = Math.round(performance.now() - started);
    assert.equal((await ask(port)).status, 200);
    return { ms };
  });
  await step("P14 an http connection kept open for another request doesn't hold it", async () => {
    const started = performance.now();
    let heard = "", closed = 0;
    const kept = connect(port, "127.0.0.1", () => kept.write("GET /api/version HTTP/1.1\r\nhost: a\r\n\r\n"));
    kept.on("data", (part) => { heard += part; }).on("error", () => {}).on("close", () => { closed = performance.now() - started; });
    await until("answered", () => heard.includes("200 OK"), 10);
    await sleep(2_500);
    heard = "";
    // Longer than it is kept unused: what is being answered isn't cut off.
    kept.write("GET /api/backend/storage/slow HTTP/1.1\r\nhost: a\r\n\r\n");
    await until("answered again", () => heard.includes("slow"), 20);
    const answered = performance.now() - started;
    await until("let go", async () => !(await phone.status()).path, 60);
    const ms = Math.round(performance.now() - started - answered);
    within("the http connection closed", Math.round(closed - answered), 4_000, 8_000);
    return { ms };
  });
  await step("P20 a removed phone knows it was", async () => {
    assert.equal((await ask(port)).status, 200);
    assert.equal((await phone.status()).removed, false);
    worker.send({ type: "phones", phones: [] });
    await until("told", async () => (await phone.status()).removed, 2);
    worker.send({ type: "phones", phones: [[phoneId, "dev1"]] });
  });
  await endWorker("SIGTERM");
  await phone.end();

  // --- The app's own code, with a real Perry --------------------------------------------------------------------------

  const TAILSCALE = "http://100.100.77.1:7377";
  let link = new Link();
  let starts = 0;
  Bun.plugin({
    name: "phone",
    setup(build) {
      build.module("expo", () => ({ loader: "object", exports: { requireOptionalNativeModule: () => ({
        newKey: () => link.tell("newKey"),
        start: async (secret: string, perry: string) => { starts++; return link.start(secret, perry); },
        stop: () => link.tell("stop"),
        status: async () => { const { path = null, removed } = await link.status(); return { path, removed }; },
      }) } }));
      // A Wi-Fi address, which is home here, and a Tailscale one with Tailscale off: nothing comes back.
      build.module("expo/fetch", () => ({ loader: "object", exports: { fetch: (url: string, init: RequestInit) => url.startsWith(TAILSCALE)
        ? new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(init.signal!.reason)))
        : fetch(url.replace("//192.168.77.1:", "//127.0.0.1:"), init) } }));
      build.module("react-native", () => ({ loader: "object", exports: { Platform: { OS: "ios" } } }));
    },
  });
  const mobile = (name: string) => import(join(REPO, "mobile", "src", "perry", `${name}.ts`));
  const { watchConnection } = await mobile("connection");
  const { perryFetch, addressKind, unencrypted } = await mobile("server");
  const { anywhereAddress, forgetAnywhere, removedAnywhere } = await mobile("anywhere");
  const { BackendClient } = await import(join(REPO, "client", "backend.ts"));

  type State = { status: string; at: number; kind: string; reason?: string };
  /** What provider.tsx does with a pairing, without React. */
  class App {
    states: State[] = [];
    private opened = performance.now();
    url: string;
    client: any;
    refused = false;
    private controller = new AbortController();
    private network = { connected: true, changedAt: 0 };
    private seen = { at: -Infinity };
    private warm = new Set<string>();
    private found = { current: null };
    constructor(readonly server: { urls: string[]; key: string; serverId: string; anywhere?: { secret: string; perry: string } }) { this.url = server.urls[0]!; this.open(this.url); }
    private open(url: string) {
      this.controller.abort();
      this.client?.close();
      this.url = url;
      const { urls, key, serverId, anywhere } = this.server;
      const gate = { calls: false, stream: false };
      const controller = this.controller = new AbortController();
      const client = this.client = new BackendClient(url, { fetch: perryFetch(key, gate, () => { this.refused = true; }) });
      void watchConnection({
        url, serverId, key, client, gate, signal: controller.signal, network: () => this.network, seen: this.seen, warm: this.warm, found: this.found,
        urls: async () => { const more = anywhere && await anywhereAddress(anywhere); return more ? [...urls, more] : urls; },
        removed: async () => anywhere ? removedAnywhere() : false,
        report: (connection: { status: string; reason?: string }) => { if (!controller.signal.aborted) this.states.push({ status: connection.status, reason: connection.reason, at: performance.now(), kind: addressKind(url) }); },
        moved: (next: string) => { if (!controller.signal.aborted) this.open(next); },
        refused: () => { this.refused = true; },
      });
    }
    /** As when the phone joins another network, or the app comes to the front. */
    changed() { this.network = { connected: true, changedAt: Date.now() }; this.open(this.url); return performance.now(); }
    async online(from = this.opened, seconds = 30) { await until("the app online", () => { const last = this.states.at(-1); return last?.status === "online" && last.at >= from; }, seconds); const { at, kind } = this.states.at(-1)!; return { ms: Math.round(at - from), kind }; }
    close() { this.controller.abort(); this.client.close(); }
  }
  /** Perry at home: a port that passes on to him, says nothing at all (an address of another network), or is slow to open. */
  class Home {
    mode: "works" | "silent" = "works";
    delay = 0;
    private sockets = new Set<Socket>();
    private server: TcpServer;
    constructor(to: number) {
      this.server = createTcpServer((socket) => {
        this.sockets.add(socket);
        socket.on("error", () => {}).on("close", () => this.sockets.delete(socket));
        if (this.mode === "silent") return;
        setTimeout(() => { const on = connect(to, "127.0.0.1"); socket.pipe(on).pipe(socket); on.on("error", () => socket.destroy()); socket.on("close", () => on.destroy()); }, this.delay);
      });
    }
    async open() { await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done)); return `http://127.0.0.1:${(this.server.address() as { port: number }).port}`; }
    /** The phone leaves: what is open breaks, and nothing answers. */
    leave() { this.mode = "silent"; this.sockets.forEach((socket) => socket.destroy()); }
    close() { this.sockets.forEach((socket) => socket.destroy()); this.server.close(); }
  }

  desk.start("server");
  await desk.until(() => fetch(`${desk.BASE}/api/version`).then((answer) => answer.ok, () => false), "production server", 120);
  await desk.call("anywhere:set", { key: desk.KEY, on: true });
  await until("a relay reached", async () => (await desk.call<{ state: string }>("anywhere:status", { key: desk.KEY })).state === "on", 60);
  const deskId = String(desk.rows("anywhere")[0]!.endpoint);
  const { serverId } = await (await fetch(`${desk.BASE}/api/version`)).json() as { serverId: string };
  const home = new Home(Number(new URL(desk.BASE).port));
  const homeUrl = await home.open();
  const { secret, id } = await link.tell("newKey");
  const { code } = await desk.call<{ code: string }>("devices:pairStart", { key: desk.KEY, kind: "phone" });
  const paired = (await (await fetch(`${desk.BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "devices:redeem", args: { code, name: "A phone", kind: "phone", platform: "ios" } }) })).json() as { value: { key: string; device: string } }).value;
  await desk.call("anywhere:bind", { device: paired.device, endpoint: id });
  const server = { urls: [homeUrl], key: paired.key, serverId };
  const anywhere = { secret: secret!, perry: deskId };
  const chats = (app: App) => app.client.call("dashboard:listChats", { key: paired.key });

  await step("P1 a phone that isn't set up never opens the port, at home or away", async () => {
    const app = new App(server);
    const { ms, kind } = await app.online();
    assert.equal(kind, "This device"); // A loopback address, which is what home is here.
    home.leave();
    const left = app.changed();
    await until("offline", () => app.states.at(-1)!.status === "offline", 15);
    const offlineMs = Math.round(app.states.at(-1)!.at - left);
    home.mode = "works";
    await app.online(app.changed());
    app.close();
    assert.equal(starts, 0);
    within("away noticed", offlineMs, 2_500, 4_500);
    return { onlineMs: ms, offlineMs };
  });
  await step("P2 at home the phone goes straight to Perry, and never calls over iroh", async () => {
    const app = new App({ ...server, anywhere });
    assert.equal((await app.online()).kind, "This device");
    for (let n = 0; n < 5; n++) { await sleep(400); await app.online(app.changed()); assert.equal((await link.status()).path, undefined); }
    home.delay = 350; // A slow home network, still within its head start.
    const slow = await app.online(app.changed());
    home.delay = 0;
    assert.equal(slow.kind, "This device");
    await sleep(1_500);
    assert.equal((await link.status()).path, undefined);
    app.close();
    assert.ok(starts > 0);
  });
  const roaming = { ...server, urls: [TAILSCALE, homeUrl.replace("127.0.0.1", "192.168.77.1")], anywhere };
  await step("P2 at home with Tailscale off: the Wi-Fi is used, and iroh isn't called while Tailscale is waited for", async () => {
    const app = new App(roaming);
    const { ms, kind } = await app.online();
    assert.equal(kind, "Wi-Fi");
    assert.equal((await link.status()).path, undefined);
    app.close();
    return { onlineMs: ms };
  });
  await step("P4 away with Tailscale off: iroh counts as encrypted, and no dead address is waited out", async () => {
    home.leave();
    const app = new App(roaming);
    const { ms, kind } = await app.online();
    assert.equal(kind, "Anywhere");
    assert.equal(unencrypted(app.url), false);
    app.close();
    within("online", ms, 0, 2_900);
    return { onlineMs: ms };
  });
  await step("P4 opened away from home: online over iroh without waiting out the dead address", async () => {
    home.leave();
    await link.end();
    link = new Link();
    const from = performance.now();
    const app = new App({ ...server, anywhere });
    const { ms, kind } = await app.online(from);
    assert.equal(kind, "Anywhere");
    await chats(app);
    app.close();
    within("online", ms, 0, 5_000);
    return { onlineMs: ms };
  });
  await step("P3 leaving home and coming back: iroh takes over, then home again", async () => {
    home.mode = "works";
    const app = new App({ ...server, anywhere });
    assert.equal((await app.online()).kind, "This device");
    home.leave();
    const away = await app.online(app.changed());
    assert.equal(away.kind, "Anywhere");
    await chats(app);
    home.mode = "works";
    const back = await app.online(app.changed());
    assert.equal(back.kind, "This device");
    await chats(app);
    app.close();
    return { awayMs: away.ms, backMs: back.ms };
  });
  await step("a change made on the computer reaches the phone over iroh, and a file goes up and down whole", async () => {
    home.leave();
    const app = new App({ ...server, anywhere });
    assert.equal((await app.online()).kind, "Anywhere");
    const shown: boolean[] = [];
    const stop = app.client.onUpdate("pause:status", { key: paired.key }, (value: { paused: object | null }) => shown.push(Boolean(value.paused)));
    await until("the first answer", () => shown.length, 10);
    for (const paused of [true, false]) {
      await desk.call("pause:set", { key: desk.KEY, paused });
      await until("the change arrives", () => shown.at(-1) === paused, 5);
    }
    stop();
    const port = Number(new URL(app.url).port);
    const content = randomBytes(3_000_000);
    const ticket = (await app.client.call("dashboard:generateUploadUrl", { key: paired.key })).value as string;
    const stored = JSON.parse((await ask(port, ticket.replace(/^https?:\/\/[^/]+/, ""), { method: "POST", headers: { "content-type": "image/png" }, body: content })).body) as { storageId: string };
    const back = await fetch(`http://127.0.0.1:${port}/api/backend/storage/${stored.storageId}`, { headers: { authorization: `Bearer ${paired.key}` } });
    assert.equal(back.status, 200);
    assert.ok(Buffer.from(await back.arrayBuffer()).equals(content));
    app.close();
  });
  await step("P10 the computer falls asleep: the app says it's out of reach, never that Perry restarts, and comes back by itself", async () => {
    home.leave();
    const app = new App({ ...server, anywhere });
    assert.equal((await app.online()).kind, "Anywhere");
    const asleep = execFileSync("pgrep", ["-f", WORKER], { encoding: "utf8" }).trim().split("\n").map(Number);
    assert.equal(asleep.length, 1);
    const from = performance.now(), before = app.states.length;
    process.kill(asleep[0]!, "SIGSTOP");
    let noticedMs = 0;
    try {
      await until("offline", () => app.states.at(-1)!.status === "offline", 30);
      noticedMs = Math.round(app.states.at(-1)!.at - from);
      // Past the next tries: a call given up by the link, not by the app's own limit, is among them.
      await sleep(25_000);
    } finally { process.kill(asleep[0]!, "SIGCONT"); }
    assert.ok(app.states.slice(before).every((state) => ["connecting", "offline"].includes(state.status)), JSON.stringify(app.states.slice(before)));
    await app.online(performance.now(), 45);
    app.close();
    within("noticed", noticedMs, 3_000, 22_000);
    return { noticedMs };
  });
  await step("P20 removed while away: the app goes back to pairing, and the port is closed", async () => {
    home.leave();
    const app = new App({ ...server, anywhere });
    assert.equal((await app.online()).kind, "Anywhere");
    const from = performance.now();
    await desk.call("devices:remove", { key: desk.KEY, id: paired.device });
    await until("refused", () => app.refused, 10);
    const ms = Math.round(performance.now() - from);
    forgetAnywhere();
    app.close();
    // Refused, not taken and cut off: that is what an open port does with a removed phone's requests.
    await until("the port closed", () => new Promise<boolean>((done) => {
      const socket = connect(Number(new URL(app.url).port), "127.0.0.1", () => { socket.destroy(); done(false); });
      socket.on("error", (error: NodeJS.ErrnoException) => done(error.code === "ECONNREFUSED"));
    }), 6);
    return { ms };
  });
  home.close();
} catch (error) {
  checks["the run finished"] = false;
  notes.stoppedAt = String(error instanceof Error ? error.stack : error).slice(0, 2000);
  console.log(`STOPPED ${notes.stoppedAt}`);
} finally {
  links.forEach((one) => one.child.kill("SIGKILL"));
  worker!?.kill("SIGKILL");
  standIn.closeAllConnections();
  standIn.close();
  Object.assign(desk.checks, checks);
  await desk.finish();
  const passed = Object.keys(checks).length > 0 && Object.values(checks).every(Boolean);
  writeFileSync(join(OUT, "result.json"), `${redact(JSON.stringify({ ranAt: new Date().toISOString(), platform: `${process.platform}-${process.arch}`, passed, checks, notes }, null, 2))}\n`);
  console.log(`${passed ? "PASSED" : "FAILED"}: ${Object.values(checks).filter(Boolean).length} of ${Object.keys(checks).length}`);
  process.exit(passed ? 0 : 1);
}
