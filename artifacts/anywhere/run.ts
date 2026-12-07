/**
 * Reaching Perry from anywhere, the computer's side (failure-cases.md, written first; the numbers in the checks are
 * its). Throwaway Perrys from the production build, and phones that are iroh endpoints of their own (phone.mjs): they
 * find Perry by his public key through iroh's public relays, as a phone does, so this needs the internet and isn't in
 * CI. Made-up data only; no address is written down.
 *
 *   pnpm build
 *   bun artifacts/anywhere/run.ts <outDir>       PERRY_E2E_BROWSER=<Chrome> for the Settings checks too
 */
import assert from "node:assert/strict";
import { fork, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createDecipheriv, randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { perry, redact, REPO, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "anywhere"));
const WORKER = join(REPO, "server", "anywhere-worker.mjs");
const scratch = mkdtempSync(join(tmpdir(), "perry-anywhere-"));
const checks: Record<string, boolean> = {};
const notes: Record<string, unknown> = {};
const step = async (name: string, run: () => Promise<unknown>) => {
  try { const note = await run(); checks[name] = true; if (note !== undefined) notes[name] = note; console.log(`ok   ${name}${note === undefined ? "" : ` ${JSON.stringify(note)}`}`); }
  catch (error) { checks[name] = false; notes[name] = String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500); console.log(`FAIL ${name}: ${String(error).slice(0, 600)}`); }
};
const until = async (what: string, test: () => unknown, seconds = 30) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await Promise.resolve().then(test).catch(() => false)) return;
  throw new Error(`timed out: ${what}`);
};

// --- Phones -------------------------------------------------------------------------------------------------------

type Heard = { event: string; at: number; port?: number; id?: string; ms?: number; why?: string; n?: number };
const phones: Phone[] = [];
class Phone {
  heard: Heard[] = [];
  port = 0;
  id = "";
  private child: ChildProcess;
  private dials = 0;
  constructor(readonly perryId: string, readonly secret = randomBytes(32).toString("hex"), direct?: string, from?: number) {
    this.child = spawn("node", [join(REPO, "artifacts", "anywhere", "phone.mjs"), JSON.stringify({ key: secret, perry: perryId, direct, from })], { cwd: REPO, stdio: ["pipe", "pipe", "inherit"] });
    let rest = "";
    this.child.stdout!.on("data", (chunk) => { const lines = (rest + chunk).split("\n"); rest = lines.pop()!; for (const line of lines) this.heard.push({ ...JSON.parse(line), at: Date.now() }); });
    phones.push(this);
  }
  async ready() { const { port, id } = await this.hear("ready", 0, 60); this.port = port!; this.id = id!; return this; }
  async hear(event: string | string[], from = 0, seconds = 45): Promise<Heard> {
    const found = () => this.heard.slice(from).find((one) => [event].flat().includes(one.event));
    await until(`a phone hears ${event}`, () => Boolean(found()), seconds);
    return found()!;
  }
  /** Dials and says how it went: "connected", or "no answer". */
  async dial(): Promise<Heard> {
    const n = ++this.dials;
    this.child.stdin!.write(`dial ${n}\n`);
    const went = () => this.heard.find((one) => one.n === n);
    await until("a phone's dial ends", () => Boolean(went()), 90);
    return went()!;
  }
  end() { this.child.kill(); }
}

type Answer = { status: number; headers: Record<string, string>; body: string };
/** One request, byte for byte as written here, down a phone's stream (or to any loopback port). */
function ask(port: number, method: string, path: string, headers: Record<string, string> = {}, body: string | Buffer = ""): Promise<Answer> {
  return new Promise((done, fail) => {
    const socket = connect(port, "127.0.0.1");
    const parts: Buffer[] = [];
    const bytes = Buffer.from(body);
    socket.setTimeout(60_000, () => { socket.destroy(); fail(new Error(`${method} ${path}: no answer`)); });
    socket.on("connect", () => {
      socket.write(`${method} ${path} HTTP/1.1\r\n${Object.entries({ host: "perry", connection: "close", ...(bytes.length ? { "content-length": String(bytes.length) } : {}), ...headers }).map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`);
      if (bytes.length) socket.write(bytes);
    });
    socket.on("data", (part) => parts.push(part)).on("error", fail).on("close", () => {
      const all = Buffer.concat(parts);
      const end = all.indexOf("\r\n\r\n");
      if (end < 0) return fail(new Error(`${method} ${path}: closed without an answer`));
      const [first, ...lines] = all.subarray(0, end).toString("latin1").split("\r\n");
      const got = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
      let rest = all.subarray(end + 4);
      if (got["transfer-encoding"] === "chunked") {
        const chunks: Buffer[] = [];
        for (let at = 0; at < rest.length;) { const line = rest.indexOf("\r\n", at); const size = parseInt(rest.subarray(at, line).toString(), 16); if (!size) break; chunks.push(rest.subarray(line + 2, line + 2 + size)); at = line + 4 + size; }
        rest = Buffer.concat(chunks);
      }
      done({ status: Number(first!.split(" ")[1]), headers: got, body: rest.toString("latin1") });
    });
  });
}
const call = (port: number, path: string, args: object, headers: Record<string, string> = {}) =>
  ask(port, "POST", "/api/backend/call", { "content-type": "application/json", ...headers }, JSON.stringify({ path, args }));
/** Bytes written down a phone's stream, and all that came back. */
const raw = (port: number, text: string) => new Promise<string>((done, fail) => {
  let answer = "";
  const socket = connect(port, "127.0.0.1", () => socket.write(text));
  socket.setTimeout(30_000, () => { socket.destroy(); fail(new Error("no answer")); });
  socket.on("data", (part) => { answer += part.toString("latin1"); }).on("error", () => {}).on("close", () => done(answer));
});
/** A change stream held open, and when it ended. */
function watch(port: number, key: string, path = "/api/backend/events") {
  const socket = connect(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nhost: perry\r\nauthorization: Bearer ${key}\r\n\r\n`));
  const stream = { text: "", endedAt: 0, end: () => socket.destroy() };
  socket.on("data", (part) => { stream.text += part; }).on("error", () => {}).on("close", () => { stream.endedAt = Date.now(); });
  return stream;
}

// --- Perrys -------------------------------------------------------------------------------------------------------

const preload = pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href;
// The worker by way of a file of ours, so one check can swap it for a copy that can't find iroh.
const shim = join(scratch, "anywhere-worker-shim.mjs");
const realWorker = () => writeFileSync(shim, `await import(${JSON.stringify(pathToFileURL(WORKER).href)});\n`);
realWorker();
const env = {
  PERRY_HOST: "0.0.0.0", PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GROQ_API_KEY: "",
  PERRY_EXPO_PUSH_URL: "http://127.0.0.1:9", PERRY_ANYWHERE_WORKER: shim, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`,
};
const options = { engine: null, host: "127.0.0.1", runnerEnv: () => ({}) } as const;
const desk = await perry({ ...options, name: "anywhere-desk", outDir: join(OUT, "desk"), env });
const laptop = await perry({ ...options, name: "anywhere-laptop", outDir: join(OUT, "laptop"), env });
type Perry = typeof desk;
type View = { available: boolean; on: boolean; state: string; problem: string | null; relays: string[] | null };
const up = (p: Perry) => p.until(() => fetch(`${p.BASE}/api/version`).then((answer) => answer.ok, () => false), "production server", 120);
const view = (p: Perry) => p.call<View>("anywhere:status", { key: p.KEY });
const isOn = (p: Perry, seconds = 60) => until("a relay reached", async () => (await view(p)).state === "on", seconds);
const row = (p: Perry) => p.rows("anywhere")[0];
const processes = () => spawnSync("ps", ["-axo", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout.split("\n")
  .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((one) => one !== null).map(([, pid, parent, args]) => ({ pid: Number(pid), parent: Number(parent), args: args! }));
/** The worker of this run's own Perry: only ever a child of the server started here. */
const workerOf = (server: ChildProcess) => processes().filter((one) => one.parent === server.pid && one.args.includes("anywhere-worker")).map((one) => one.pid);
const secretOf = (p: Perry) => {
  const [iv, tag, text] = String(row(p)!.key).replace("perry:credential:v1:", "").split(":").map((part) => Buffer.from(part, "hex"));
  const open = createDecipheriv("aes-256-gcm", Buffer.from(readFileSync(join(p.home, "credential-key"), "utf8").trim(), "hex"), iv!);
  open.setAAD(Buffer.from("perry:credential:v1:anywhere")); open.setAuthTag(tag!);
  return Buffer.concat([open.update(text!), open.final()]).toString();
};
const files = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((file) => join(dir, file)).filter((file) => { try { return statSync(file).isFile(); } catch { return false; } });
/** Paired as a phone pairs at home, then given its iroh key, which pairing will do once the owner has allowed it. */
async function pair(p: Perry, name: string, endpoint?: string) {
  const { code } = await p.call<{ code: string }>("devices:pairStart", { key: p.KEY, kind: "phone" });
  const made = JSON.parse((await call(new URL(p.BASE).port as unknown as number, "devices:redeem", { code, name, kind: "phone", platform: "ios" })).body).value as { key: string; device: string };
  if (endpoint) await p.call("anywhere:bind", { device: made.device, endpoint });
  return made;
}

let deskServer = desk.start("server");
const port = Number(new URL(desk.BASE).port);
try {
  await up(desk);

  // --- Off until turned on -------------------------------------------------------------------------------------------
  await step("26 off until the owner turns it on, with no worker", async () => {
    assert.deepEqual(await view(desk), { available: true, on: false, state: "off", problem: null, relays: null });
    await sleep(1500);
    assert.deepEqual(workerOf(deskServer), []);
    assert.equal(desk.rows("anywhere").length, 0);
  });
  await step("turned on, it reaches a relay", async () => {
    const started = Date.now();
    await desk.call("anywhere:set", { key: desk.KEY, on: true });
    await isOn(desk);
    assert.equal(workerOf(deskServer).length, 1);
    return { ms: Date.now() - started };
  });
  const perryId = String(row(desk)!.endpoint);
  const [ann, ben, stranger] = await Promise.all([new Phone(perryId).ready(), new Phone(perryId).ready(), new Phone(perryId).ready()]);
  const a = await pair(desk, "Ann's phone", ann!.id);
  const b = await pair(desk, "Ben's phone", ben!.id);
  const unbound = await pair(desk, "Paired at home only");

  await step("a paired phone connects and Perry answers", async () => {
    const [one, two] = await Promise.all([ann!.dial(), ben!.dial()]);
    assert.deepEqual([one.event, two.event], ["connected", "connected"]);
    const version = await ask(ann!.port, "GET", "/api/version");
    assert.equal(version.status, 200);
    const chats = await call(ann!.port, "devices:checkIn", { key: a.key });
    assert.equal(JSON.parse(chats.body).value.id, a.device, chats.body);
    return { connectMs: [one.ms, two.ms] };
  });

  // --- Who gets in ----------------------------------------------------------------------------------------------------
  await step("1 a stranger gets no answer, even with a paired device's Perry key", async () => {
    assert.equal((await stranger!.dial()).event, "no answer");
    await assert.rejects(call(stranger!.port, "devices:checkIn", { key: unbound.key }));
  });
  await step("2 knocking on this computer's port gets no answer", async () => {
    // Ann went direct, so the port is open to this computer. The knocker even holds Ann's own key, but not her address.
    await ann!.hear("direct", 0, 20);
    const found = spawnSync("lsof", ["-nP", "-a", "-p", String(workerOf(deskServer)[0]), "-iUDP"], { encoding: "utf8" }).stdout;
    const udp = [...found.matchAll(/UDP \*:(\d+)|UDP 0\.0\.0\.0:(\d+)/g)].map((one) => one[1] ?? one[2]);
    assert.ok(udp.length, "the worker's port");
    for (const one of new Set(udp)) for (const secret of [undefined, ann!.secret]) {
      const knocker = await new Phone(perryId, secret, `127.0.0.1:${one}`).ready();
      assert.equal((await knocker.dial()).event, "no answer");
      knocker.end();
    }
    assert.equal((await call(ann!.port, "devices:checkIn", { key: a.key })).status, 200, "Ann stays connected");
    return { ports: new Set(udp).size };
  });

  // Files to open: one stored, one in a chat, one in the Library.
  const ticket = JSON.parse((await call(ann!.port, "dashboard:generateUploadUrl", { key: a.key })).body).value as string;
  const content = randomBytes(3 * 1024 * 1024);
  const uploaded = await ask(ann!.port, "POST", ticket.replace(/^https?:\/\/[^/]+/, ""), { "content-type": "image/png" }, content);
  const stored = JSON.parse(uploaded.body).storageId as string;
  const chat = await desk.call<string>("dashboard:createChat", { key: desk.KEY });
  const attached = await desk.call<string>("dashboard:registerAttachment", { key: desk.KEY, conversationId: chat, messageKey: "anywhere", storageId: stored, fileName: "made-up.png", contentType: "image/png", size: content.length });
  mkdirSync(join(desk.home, "files"), { recursive: true });
  writeFileSync(join(desk.home, "files", "made-up.txt"), "A made-up report");
  await desk.call("library:sync", {});
  await until("the Library's file", () => desk.rows("library").length > 0);
  const item = desk.rows("library").find((one) => JSON.stringify(one).includes("made-up.txt"))!._id;
  const paths = { stored: `/api/backend/storage/${stored}`, chat: `/api/media/${attached}`, library: `/api/media/library/${item}` };

  await step("a phone uploads and downloads whole files, and parts of them", async () => {
    const whole = await ask(ann!.port, "GET", paths.stored, { authorization: `Bearer ${a.key}` });
    assert.ok(Buffer.from(whole.body, "latin1").equals(content));
    const part = await ask(ann!.port, "GET", paths.chat, { authorization: `Bearer ${a.key}`, range: "bytes=100-199" });
    assert.equal(part.status, 206);
    assert.ok(Buffer.from(part.body, "latin1").equals(content.subarray(100, 200)));
  });
  await step("33 Perry's own address for the app's updates answers a phone", async () => {
    const builds = await ask(ann!.port, "GET", "/api/phone-app/builds");
    assert.deepEqual([builds.status, Array.isArray(JSON.parse(builds.body).ios)], [200, true]);
    const none = await ask(ann!.port, "GET", "/api/phone-app/manifest", { "expo-platform": "ios", "expo-runtime-version": "made-up", "expo-protocol-version": "1" });
    assert.deepEqual([none.status, none.headers["expo-protocol-version"]], [204, "1"]);
    assert.equal((await ask(ann!.port, "GET", `/api/phone-app/files/${"0".repeat(64)}`)).status, 404);
  });
  await step("3 another paired phone's key opens nothing", async () => {
    const own: Record<string, number> = {}, others: Record<string, number> = {};
    for (const [name, path] of Object.entries(paths)) {
      own[name] = (await ask(ann!.port, "GET", path, { authorization: `Bearer ${a.key}` })).status;
      others[name] = (await ask(ann!.port, "GET", path, { authorization: `Bearer ${b.key}` })).status;
    }
    own.call = (await call(ann!.port, "dashboard:listChats", { key: a.key })).status;
    others.call = (await call(ann!.port, "dashboard:listChats", { key: b.key })).status;
    // Both keys at once: the call's own decides.
    others.both = (await call(ann!.port, "dashboard:listChats", { key: b.key }, { authorization: `Bearer ${a.key}` })).status;
    others.events = (await ask(ann!.port, "GET", "/api/backend/events", { authorization: `Bearer ${b.key}` })).status;
    assert.deepEqual(own, { stored: 200, chat: 200, library: 200, call: 200 });
    assert.deepEqual(others, { stored: 401, chat: 401, library: 401, call: 403, both: 403, events: 401 });
    assert.equal((await call(ben!.port, "dashboard:listChats", { key: b.key })).status, 200, "Ben's own key, from Ben");
  });
  const session = (await fetch(`${desk.BASE}/api/session`, { method: "POST", headers: { origin: desk.BASE, "content-type": "application/json" }, body: JSON.stringify({ key: desk.KEY }) })).headers.get("set-cookie")?.split(";")[0] ?? "";
  await step("4 the dashboard key is never accepted, nor its session", async () => {
    assert.match(session, /^perry_session=v1\./);
    const as: Record<string, string> = { authorization: `Bearer ${desk.KEY}`, "x-perry-key": desk.KEY, cookie: `${session}; perry_media=${desk.KEY}`, origin: "http://phone.perry.invalid" };
    const got: Record<string, number> = { call: (await call(ann!.port, "dashboard:listChats", { key: desk.KEY })).status, session: (await call(ann!.port, "dashboard:listChats", { key: "session" }, as)).status };
    for (const [name, path] of Object.entries({ ...paths, events: "/api/backend/events" })) got[name] = (await ask(ann!.port, "GET", path, as)).status;
    assert.deepEqual(got, { call: 403, session: 403, stored: 401, chat: 401, library: 401, events: 401 });
  });
  await step("5 no key, and a computer's token, open nothing", async () => {
    const { token } = JSON.parse(readFileSync(join(desk.home, "runner.json"), "utf8")) as { token: string };
    assert.equal((await call(port, "codex:queuedAuth", { token })).status, 200, "the token works at home");
    const got = {
      none: (await call(ann!.port, "dashboard:listChats", {})).status,
      token: (await call(ann!.port, "codex:queuedAuth", { token })).status,
      tokenBesideOwnKey: (await call(ann!.port, "codex:queuedAuth", { token, key: a.key })).status,
      events: (await ask(ann!.port, "GET", "/api/backend/events", { authorization: `Bearer ${token}` })).status,
      redeem: (await call(ann!.port, "devices:redeem", { code: "AAAA-AAAA", name: "x", kind: "phone" })).status,
    };
    assert.deepEqual(got, { none: 403, token: 403, tokenBesideOwnKey: 400, events: 401, redeem: 403 });
  });
  await step("6 the route's mark, sent by anyone else, only takes away", async () => {
    const posing = { "x-perry-anywhere": `${"0".repeat(64)}.${a.device}`, cookie: session, origin: desk.BASE, host: `127.0.0.1:${port}` };
    const got = {
      owner: (await call(port, "dashboard:listChats", { key: desk.KEY }, posing)).status,
      session: (await call(port, "dashboard:listChats", { key: "session" }, posing)).status,
      phone: (await call(port, "dashboard:listChats", { key: a.key }, posing)).status,
      admin: (await ask(port, "POST", "/api/backend/admin", { ...posing, "x-perry-key": desk.KEY, "content-type": "application/json" }, JSON.stringify({ path: "anywhere:follow", args: {} }))).status,
    };
    assert.ok(Object.values(got).every((status) => status === 401 || status === 403), JSON.stringify(got));
    assert.equal((await call(port, "dashboard:listChats", { key: "session" }, { cookie: session, origin: desk.BASE, host: `127.0.0.1:${port}` })).status, 200, "the dashboard itself");
    return got;
  });

  // --- What it can reach ------------------------------------------------------------------------------------------------
  await step("9 only the phone app's addresses answer, however they are written", async () => {
    const own = { authorization: `Bearer ${a.key}` };
    const tries: Array<[string, string]> = [
      ["GET", "/"], ["GET", "/settings/devices"], ["GET", "/api/session"], ["POST", "/api/session"], ["POST", "/api/session/rotate"], ["POST", "/api/backend/admin"], ["GET", "/api/backend/http/health"],
      ["POST", "/api/media"], ["GET", "/api/sync"], ["GET", "/api/runner/files/x"], ["GET", "/api/workers"], ["GET", "/_next/static/x.js"], ["DELETE", "/api/backend/storage/x"], ["GET", "/api/backend/call"],
      ["POST", "/api/backend/call/../admin"], ["POST", "/api/backend/call/%2e%2e/admin"], ["POST", "//api/backend/admin"], ["POST", "/api/backend/admin?/api/backend/call"], ["GET", "/api/media/..%2f..%2fsession"],
      ["GET", `http://127.0.0.1:${port}/api/version`], ["GET", "/api/version/"], ["GET", "/API/version"], ["OPTIONS", "*"],
    ];
    for (const [method, path] of tries) assert.equal((await ask(ann!.port, method, path, own)).status, 404, `${method} ${path}`);
    return { tried: tries.length };
  });
  await step("12 a phone can't turn this on or off, change its relays or replace its key", async () => {
    for (const [path, args] of [["anywhere:set", { on: false }], ["anywhere:setRelays", { relays: null }], ["anywhere:replaceKey", {}], ["anywhere:bind", { device: a.device, endpoint: stranger!.id }], ["anywhere:follow", {}]] as const) {
      const { status } = await call(ann!.port, path, { key: a.key, ...args });
      assert.ok(status === 403 || status === 404, `${path}: ${status}`);
    }
    const shown = await call(ann!.port, "anywhere:status", { key: a.key });
    assert.deepEqual(Object.keys(JSON.parse(shown.body).value).sort(), ["available", "on", "problem", "relays", "state"]);
  });

  // --- The key ------------------------------------------------------------------------------------------------------------
  await step("17, 21 the private key is in no file, log, command line or environment, and the worker has no other secret", async () => {
    const secret = secretOf(desk);
    assert.match(secret, /^[0-9a-f]{64}$/);
    const raw = Buffer.from(secret, "hex");
    const forms = [Buffer.from(secret), raw, Buffer.from(raw.toString("base64")), Buffer.from(raw.toString("base64url"))];
    const all = files(desk.home);
    for (const file of all) { const bytes = readFileSync(file); assert.ok(!forms.some((form) => bytes.includes(form)), `the key is in ${file.slice(desk.home.length)}`); }
    const pid = workerOf(deskServer)[0]!;
    const shown = spawnSync("ps", ["eww", "-p", String(pid)], { encoding: "utf8" }).stdout;
    assert.ok(shown.includes("anywhere-worker"));
    for (const hidden of [secret, desk.KEY, readFileSync(join(desk.home, "credential-key"), "utf8").trim()]) { assert.ok(!shown.includes(hidden), "a secret beside the worker"); if (hidden !== desk.KEY) assert.ok(!desk.logs.server.includes(hidden)); }
    assert.ok(!/DASHBOARD_KEY|CREDENTIAL|PERRY_HOME/.test(shown));
    // Nor who or where anyone is.
    for (const hidden of [perryId, ann!.id, stranger!.id]) assert.ok(!desk.logs.server.includes(hidden), "an id in the log");
    return { filesRead: all.length };
  });

  // --- Removed ------------------------------------------------------------------------------------------------------------
  await step("7 a removed phone is cut off at once, with its change stream", async () => {
    const events = watch(ann!.port, a.key);
    await until("the change stream", () => events.text.includes("retry:"));
    const from = ann!.heard.length;
    const removed = Date.now();
    await desk.call("devices:remove", { key: desk.KEY, id: a.device });
    const closed = await ann!.hear("closed", from, 10);
    await until("the stream ends", () => events.endedAt > 0, 5);
    assert.ok(closed.at - removed < 1500 && events.endedAt - removed < 1500);
    assert.match(closed.why!, /removed/);
    assert.equal((await ann!.dial()).event, "no answer");
    assert.equal((await call(ben!.port, "dashboard:listChats", { key: b.key })).status, 200, "Ben stays");
    return { cutOffMs: closed.at - removed, streamEndedMs: events.endedAt - removed };
  });

  // --- Going away and coming back ---------------------------------------------------------------------------------------------
  await step("24 Perry quits, and the worker with him", async () => {
    const [pid] = workerOf(deskServer);
    const from = ben!.heard.length;
    const quit = Date.now();
    deskServer.kill("SIGTERM");
    await until("the worker ends", () => !desk.alive(pid!), 10);
    const workerGoneMs = Date.now() - quit;
    await until("Perry ends", () => deskServer.exitCode !== null || deskServer.signalCode !== null, 20);
    await ben!.hear("closed", from, 40);
    return { workerGoneMs };
  });
  await step("7 after a restart the removed phone stays out, and the other finds the same Perry", async () => {
    deskServer = desk.start("server");
    await up(desk);
    await isOn(desk);
    assert.equal(row(desk)!.endpoint, perryId);
    assert.equal((await ben!.dial()).event, "connected");
    assert.equal((await call(ben!.port, "dashboard:listChats", { key: b.key })).status, 200);
    assert.equal((await ann!.dial()).event, "no answer");
  });
  await step("24 Perry is killed, and the worker ends by itself", async () => {
    const [pid] = workerOf(deskServer);
    deskServer.kill("SIGKILL");
    await until("the worker ends", () => !desk.alive(pid!), 10);
    deskServer = desk.start("server");
    await up(desk);
    await isOn(desk);
  });
  await step("22, 28 the worker crashes: Perry keeps answering, and starts it again, later each time", async () => {
    const waits: number[] = [];
    for (let n = 0; n < 3; n++) {
      await until("a worker", () => workerOf(deskServer).length === 1, 30);
      const [pid] = workerOf(deskServer);
      const before = desk.logs.server.length;
      process.kill(pid!, "SIGSEGV");
      await until("said so", () => /anywhere: the worker ended \(SIGSEGV\)/.test(desk.logs.server.slice(before)), 10);
      assert.equal((await fetch(`${desk.BASE}/api/version`)).status, 200);
      waits.push(Number(/again in ([\d.]+) s/.exec(desk.logs.server.slice(before))![1]));
      if (n === 0) assert.equal((await view(desk)).state, "problem");
    }
    assert.deepEqual(waits, [1, 2, 4]);
    await isOn(desk);
    assert.equal((await ben!.dial()).event, "connected");
    assert.equal((await call(ben!.port, "dashboard:listChats", { key: b.key })).status, 200, "the new worker's mark is the one Perry knows");
    return { waits };
  });
  await step("23 iroh can't load: Perry starts and answers, and keeps trying", async () => {
    deskServer.kill("SIGTERM");
    await until("Perry ends", () => deskServer.exitCode !== null || deskServer.signalCode !== null, 20);
    // The worker itself, from a folder with no packages.
    copyFileSync(WORKER, shim);
    const before = desk.logs.server.length;
    deskServer = desk.start("server");
    await up(desk);
    try {
      await until("three tries", () => (desk.logs.server.slice(before).match(/could not start \(load\)/g) ?? []).length >= 3, 30);
      const shown = await view(desk);
      assert.equal(shown.state, "problem");
      assert.ok(shown.problem);
      assert.equal((await fetch(desk.BASE)).status, 200);
      return { said: shown.problem };
    } finally {
      realWorker();
      await isOn(desk, 60);
    }
  });

  // --- What is set ------------------------------------------------------------------------------------------------------------
  await step("30 a relay list that isn't one is refused and nothing changes", async () => {
    for (const relays of [[], ["nonsense"], ["http://relay.example.com"], ["https://user:pass@relay.example.com"], ["https://relay.example.com/path"], Array(9).fill("https://relay.example.com").map((url, n) => url.replace("relay", `relay${n}`))]) {
      await assert.rejects(desk.call("anywhere:setRelays", { key: desk.KEY, relays }));
    }
    assert.equal((await view(desk)).relays, null);
  });
  await step("29 with no relay to reach, Settings doesn't say it is on; back on the public ones, it does", async () => {
    await desk.call("anywhere:setRelays", { key: desk.KEY, relays: ["http://127.0.0.1:9"] });
    for (let n = 0; n < 16; n++) { assert.notEqual((await view(desk)).state, "on"); await sleep(500); }
    assert.equal((await view(desk)).state, "starting");
    await desk.call("anywhere:setRelays", { key: desk.KEY, relays: null });
    await isOn(desk);
    assert.equal(row(desk)!.endpoint, perryId, "the same Perry");
    // Saved again unchanged, and off and on at once: it ends up on, not "Connecting…" for good.
    await desk.call("anywhere:setRelays", { key: desk.KEY, relays: null });
    await isOn(desk, 20);
    for (const on of [false, true]) await desk.call("anywhere:set", { key: desk.KEY, on });
    await isOn(desk, 20);
  });
  await step("35 phones asking while the worker is replaced are never told they were removed", async () => {
    assert.equal((await ben!.dial()).event, "connected");
    const statuses = new Set<number>();
    let going = true;
    const asking = Array.from({ length: 8 }, async () => { while (going) { const answer = await ask(ben!.port, "GET", `${paths.stored}`, { authorization: `Bearer ${b.key}`, range: "bytes=0-9" }).catch(() => null); if (answer) statuses.add(answer.status); else await sleep(20); } });
    try {
      await sleep(500);
      await desk.call("anywhere:setRelays", { key: desk.KEY, relays: ["http://127.0.0.1:9"] });
      await sleep(2500);
    } finally {
      going = false;
      await Promise.all(asking);
    }
    await desk.call("anywhere:setRelays", { key: desk.KEY, relays: null });
    await isOn(desk);
    assert.deepEqual([...statuses], [206]);
  });
  await step("8 one iroh key names one device", async () => {
    assert.equal((await ben!.dial()).event, "connected");
    const from = ben!.heard.length;
    const again = await pair(desk, "Ben's phone, again", ben!.id);
    await ben!.hear("closed", from, 10);
    assert.equal((await ben!.dial()).event, "connected");
    assert.deepEqual([(await call(ben!.port, "dashboard:listChats", { key: b.key })).status, (await call(ben!.port, "dashboard:listChats", { key: again.key })).status], [403, 200]);
    await desk.call("anywhere:bind", { device: b.device, endpoint: ben!.id });
    assert.equal(desk.rows("petDevices").filter((one) => one.endpoint === ben!.id).length, 1);
  });
  await step("20 a replaced key: the old one no longer answers, the new one does", async () => {
    await desk.call("anywhere:replaceKey", { key: desk.KEY });
    await until("a new key", () => row(desk)?.endpoint && row(desk)!.endpoint !== perryId, 30);
    await isOn(desk);
    assert.equal((await ben!.dial()).event, "no answer");
    const rescanned = await new Phone(String(row(desk)!.endpoint), ben!.secret).ready();
    assert.equal((await rescanned.dial()).event, "connected");
    assert.equal((await call(rescanned.port, "dashboard:listChats", { key: b.key })).status, 200);
    const from = rescanned.heard.length;
    await desk.call("anywhere:set", { key: desk.KEY, on: false });
    await rescanned.hear("closed", from, 10);
    await until("25 turned off, no worker", () => workerOf(deskServer).length === 0, 10);
    assert.equal((await view(desk)).state, "off");
    rescanned.end();
    ben!.end();
  });

  if (process.env.PERRY_E2E_BROWSER) await step("Settings: the switch turns it on and off and says how it is", async () => {
    const browser = await desk.openBrowser();
    await browser.send("Page.navigate", { url: `${desk.BASE}/settings/devices` });
    const state = () => browser.evaluate(`document.querySelector("[data-anywhere]")?.dataset.anywhere ?? ""`) as Promise<string>;
    const flip = () => browser.evaluate(`document.querySelector('[data-anywhere] [role="switch"]').click()`);
    await until("the row", async () => await state() === "off", 60);
    await flip();
    await until("on in Settings", async () => await state() === "on", 60);
    await browser.evaluate(`document.querySelector("[data-anywhere]").scrollIntoView({ block: "center" })`);
    await sleep(500);
    // This computer's own addresses, its name and its folders stay out of the picture.
    await browser.evaluate(`document.querySelectorAll("section, [data-network-addresses]").forEach((one) => { if (!one.contains(document.querySelector("[data-anywhere]"))) one.style.visibility = "hidden"; })`);
    await desk.shot("settings-on.png");
    await flip();
    await until("off in Settings", async () => await state() === "off", 15);
    assert.equal((await view(desk)).on, false);
  });

  // --- Two computers ---------------------------------------------------------------------------------------------------------
  const laptopServer = laptop.start("server");
  await step("18, 19 sync never carries the key, and a computer that joins gets a new one and works", async () => {
    await up(laptop);
    for (const p of [desk, laptop]) await p.call("anywhere:set", { key: p.KEY, on: true });
    for (const p of [desk, laptop]) await isOn(p);
    const before = { desk: row(desk)!, laptop: row(laptop)! };
    const laptopSecret = secretOf(laptop);
    const { code } = await desk.call<{ code: string }>("sync:pair", { key: desk.KEY });
    const payload = JSON.parse(Buffer.from(code.slice("perry-sync-".length), "base64url").toString("utf8"));
    payload.a = [desk.BASE];
    await laptop.call("sync:join", { key: laptop.KEY, code: `perry-sync-${Buffer.from(JSON.stringify(payload)).toString("base64url")}` });
    await until("the desk's phones on the laptop", () => laptop.rows("petDevices").some((one) => one._id === b.device), 60);
    await until("the laptop's new key", () => row(laptop)?.endpoint && row(laptop)!.endpoint !== before.laptop.endpoint, 30);
    await isOn(laptop);
    await sleep(3000);
    assert.equal(laptop.rows("anywhere").length, 1);
    assert.deepEqual([row(desk)!.endpoint, row(desk)!.key], [before.desk.endpoint, before.desk.key], "the desk keeps its own");
    const secrets = [secretOf(desk), secretOf(laptop), laptopSecret];
    assert.equal(new Set(secrets).size, 3);
    for (const file of files(laptop.home)) assert.ok(!readFileSync(file).includes(Buffer.from(String(before.desk.key))), "the desk's sealed key on the laptop");
    // The phone's public key came with its row: the laptop lets it in as itself.
    const phone = await new Phone(String(row(laptop)!.endpoint), ben!.secret).ready();
    assert.equal((await phone.dial()).event, "connected");
    assert.equal((await call(phone.port, "dashboard:listChats", { key: b.key })).status, 200);
    const from = phone.heard.length;
    await desk.call("devices:remove", { key: desk.KEY, id: b.device });
    await phone.hear("closed", from, 30);
  });
  laptop.stop(laptopServer);

  // --- An Intel Mac ------------------------------------------------------------------------------------------------------------
  if (process.platform === "darwin") await step("27 an Intel Mac says it isn't available, and Perry works", async () => {
    deskServer.kill("SIGTERM");
    await until("Perry ends", () => deskServer.exitCode !== null || deskServer.signalCode !== null, 20);
    const intel = join(scratch, "intel.mjs");
    writeFileSync(intel, `Object.defineProperty(process, "arch", { value: "x64" });\n`);
    // Turned on before, as when a Mac's data moves to an Intel one. The harness's server, told it is one.
    const child = spawn("node", [`--import=${pathToFileURL(intel).href}`, join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port), "-H", "127.0.0.1"], {
      cwd: REPO, stdio: "ignore", env: { ...process.env, ...env, PERRY_HOME: desk.home, PERRY_PORT: String(port), DASHBOARD_KEY: desk.KEY, NODE_ENV: "production", NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${pathToFileURL(intel).href}` },
    });
    try {
      await up(desk);
      const shown = await view(desk);
      assert.deepEqual([shown.available, shown.on, shown.state], [false, false, "off"]);
      await assert.rejects(desk.call("anywhere:set", { key: desk.KEY, on: true }), /Intel/);
      await sleep(1500);
      assert.deepEqual(workerOf(child), []);
      assert.equal((await fetch(desk.BASE)).status, 200);
      assert.equal((await call(port, "dashboard:listChats", { key: desk.KEY })).status, 200);
    } finally { child.kill("SIGTERM"); await until("it ends", () => child.exitCode !== null || child.signalCode !== null, 20); }
  });

  // --- The worker alone, before a stand-in for Perry that shows what reaches him ----------------------------------------------------
  const BIG = 160 * 1024 * 1024;
  let seen: IncomingHttpHeaders = {};
  /** The first of what the worker last sent the stand-in, byte for byte. */
  let wire = "";
  let open = 0, most = 0, total = 0, taken = 0;
  const standIn = createServer((request, response) => {
    seen = request.headers; open++; total++; most = Math.max(most, open);
    response.on("close", () => { open--; });
    if (request.url === "/api/backend/events" || request.url === "/api/backend/storage/held") { response.writeHead(200, { "content-type": "text/event-stream" }); response.write(":\n\n"); return; }
    if (request.url === "/api/backend/storage/big") { response.writeHead(200, { "content-type": "application/octet-stream" }); const block = Buffer.alloc(64 * 1024, 7); let sent = 0; const more = () => { while (sent < BIG) { sent += block.length; if (!response.write(block)) { response.once("drain", more); return; } } response.end(); }; more(); return; }
    if (request.url!.endsWith("ticket=early")) { response.writeHead(413); response.end("too large"); return; }
    // Taken only after a while: what isn't taken must wait at the phone.
    if (request.url!.endsWith("ticket=slow")) { taken = 0; setTimeout(() => request.on("data", (part) => { taken += part.length; }).on("end", () => response.end("{}")), 5000); return; }
    request.resume().on("end", () => { response.writeHead(200, { "set-cookie": "perry_session=v1.1.x", "content-type": "application/json" }); response.end("{}"); });
  });
  await new Promise<void>((done) => standIn.listen(0, "127.0.0.1", done));
  const tap = createTcpServer((socket) => {
    const on = connect((standIn.address() as { port: number }).port, "127.0.0.1");
    socket.on("data", (part) => { if (wire.length < 4096) wire += part.toString("latin1"); });
    for (const [one, other] of [[socket, on], [on, socket]] as const) one.on("error", () => other.destroy()).on("close", () => { if (!one.readableEnded) other.destroy(); }).pipe(other);
  });
  await new Promise<void>((done) => tap.listen(0, "127.0.0.1", done));
  const said: Array<{ type: string; endpoint?: string; connected?: boolean }> = [];
  const secret = randomBytes(32).toString("hex");
  const worker = fork(WORKER, [], { cwd: REPO, execPath: "node", execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: process.env.PATH!, HOME: process.env.HOME! }, serialization: "json" });
  worker.on("message", (message) => said.push(message as never));
  const start = (list: Array<[string, string]>) => worker.send({ type: "start", key: secret, relays: null, host: "127.0.0.1", port: (tap.address() as { port: number }).port, header: "x-perry-anywhere", mark: "the-mark", phones: list });
  const phoneSecret = randomBytes(32).toString("hex");
  const first = await new Phone(perryId, phoneSecret).ready();
  const firstId = first.id;
  first.end();
  start([[firstId, "dev1"]]);
  await until("the worker online", () => said.some((one) => one.connected), 60);
  const dan = await new Phone(said.find((one) => one.endpoint)!.endpoint!, phoneSecret).ready();
  assert.equal((await dan.dial()).event, "connected");

  await step("10, 11 only a few headers reach Perry, each request is marked, and no cookie comes back", async () => {
    const answer = await ask(dan.port, "POST", "/api/backend/call", {
      host: "127.0.0.1:7377", origin: "http://127.0.0.1:7377", cookie: "perry_session=x", "x-forwarded-for": "127.0.0.1", "x-forwarded-host": "127.0.0.1", "x-forwarded-proto": "https", forwarded: "for=127.0.0.1", "x-perry-key": "k",
      "x-perry-anywhere": "the-mark.dev2", "x-middleware-subrequest": "proxy", "next-action": "x", "sec-fetch-site": "same-origin", "x-real-ip": "127.0.0.1", "content-type": "application/json", authorization: "Bearer dev_x", accept: "application/json", "accept-encoding": "gzip",
    }, "{}");
    assert.equal(answer.status, 200);
    assert.equal(answer.headers["set-cookie"], undefined);
    assert.deepEqual({ ...seen, connection: undefined }, { host: "phone.perry.invalid", "x-forwarded-for": "0.0.0.0", "x-perry-anywhere": "the-mark.dev1", "content-type": "application/json", "content-length": "2", authorization: "Bearer dev_x", accept: "application/json", "accept-encoding": "gzip", connection: undefined });
  });
  await step("34 a request hidden in another's body never reaches Perry as one", async () => {
    const hidden = "POST /api/backend/admin HTTP/1.1\r\nhost: 127.0.0.1\r\nx-perry-key: k\r\ncontent-length: 2\r\n\r\n{}";
    const chunks = `${hidden.length.toString(16)}\r\n${hidden}\r\n0\r\n\r\n`;
    for (const framing of [`transfer-encoding: chunked\r\n\r\n${chunks}`, `content-length: ${hidden.length}\r\n\r\n${hidden}`]) {
      wire = "";
      const answer = await raw(dan.port, `GET /api/version HTTP/1.1\r\nhost: perry\r\nconnection: close\r\n${framing}`);
      assert.match(answer, /^HTTP\/1\.1 200/);
      assert.ok(wire.startsWith("GET /api/version ") && !wire.includes("x-perry-key"), "a read's body was passed on");
    }
    // A write's body goes on, framed by its length or in chunks.
    for (const framing of [`transfer-encoding: chunked\r\n\r\n${chunks}`, `content-length: ${hidden.length}\r\n\r\n${hidden}`]) {
      wire = "";
      await raw(dan.port, `POST /api/backend/call HTTP/1.1\r\nhost: perry\r\nconnection: close\r\n${framing}`);
      assert.match(wire.split("\r\n\r\n")[0]!, framing.startsWith("t") ? /transfer-encoding: chunked/i : new RegExp(`content-length: ${hidden.length}`, "i"));
      assert.ok(wire.includes(hidden));
    }
  });
  await step("36 uploads refused early: the phone hears why each time, and nothing is left open", async () => {
    for (let n = 0; n < 20; n++) {
      const answer = await ask(dan.port, "POST", "/api/backend/storage/upload?ticket=early", { connection: n % 2 ? "close" : "keep-alive" }, Buffer.alloc(8 * 1024 * 1024, 1));
      assert.deepEqual([answer.status, answer.body], [413, "too large"]);
    }
    let left = -1;
    await until("Perry's side closed", () => { standIn.getConnections((_error, count) => { left = count; }); return left === 0; }, 3);
  });
  await step("33 the app's updates get through, with Expo's headers, and nothing else does that way", async () => {
    const expo = { "expo-platform": "ios", "expo-runtime-version": "made-up", "expo-protocol-version": "1", "expo-expect-signature": "sig", accept: "multipart/mixed", cookie: "x=1", "x-perry-key": "k" };
    for (const path of ["/api/phone-app", "/api/phone-app?platform=ios", "/api/phone-app/assets/0a1b.hbc", "/api/phone-app/ios/made-up/manifest"]) {
      assert.equal((await ask(dan.port, "GET", path, expo)).status, 200, path);
      assert.deepEqual(Object.keys(seen).filter((name) => name !== "connection").sort(), ["accept", "expo-expect-signature", "expo-platform", "expo-protocol-version", "expo-runtime-version", "host", "x-forwarded-for", "x-perry-anywhere"]);
    }
    for (const [method, path] of [["POST", "/api/phone-app"], ["GET", "/api/phone-apps"], ["GET", "/api/phone-app/../session"], ["GET", "/api/phone-app/.env"], ["GET", "/api/phone-app/%2e%2e/session"], ["GET", "/api/phone-app//x"]] as const) {
      assert.equal((await ask(dan.port, method, path, expo)).status, 404, path);
    }
    await ask(dan.port, "GET", "/api/version", expo);
    assert.ok(!Object.keys(seen).some((name) => name.startsWith("expo-")));
  });
  await step("13 one phone has at most 4 of Perry's change streams", async () => {
    const streams = Array.from({ length: 12 }, () => watch(dan.port, "x"));
    await until("the rest refused", () => streams.filter((stream) => stream.text.startsWith("HTTP/1.1 429")).length === 8, 15);
    assert.equal(open, 4);
    assert.match(streams.find((stream) => stream.text.includes(" 429 "))!.text, /retry-after: 5/i);
    streams.forEach((stream) => stream.end());
    await until("all let go", () => open === 0, 15);
    const again = watch(dan.port, "x");
    await until("one more", () => again.text.includes(" 200 "), 10);
    again.end();
    await until("let go", () => open === 0, 15);
  });
  await step("13 many requests down one stream, not waiting for answers, are one at most, and let go", async () => {
    for (const path of ["/api/backend/storage/held", "/api/backend/events"]) {
      most = open;
      const socket = connect(dan.port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nhost: perry\r\n\r\n`.repeat(40)));
      socket.on("error", () => {}).resume();
      await sleep(2000);
      const held = most;
      socket.destroy();
      await until("all let go", () => open === 0, 10);
      assert.ok(held <= 1, `${held} open`);
    }
    const streams = Array.from({ length: 4 }, () => watch(dan.port, "x"));
    await until("its 4 change streams are still there", () => streams.every((stream) => stream.text.includes(" 200 ")), 10);
    streams.forEach((stream) => stream.end());
    await until("let go", () => open === 0, 15);
    // One after another down one stream, as an app that keeps its connections does.
    let answers = "";
    const kept = connect(dan.port, "127.0.0.1");
    kept.on("error", () => {}).on("data", (part) => { answers += part; });
    for (let n = 1; n <= 50; n++) {
      kept.write("GET /api/version HTTP/1.1\r\nhost: perry\r\n\r\n");
      await until(`answer ${n}`, () => answers.split("HTTP/1.1 200").length === n + 1 && answers.endsWith("0\r\n\r\n") || answers.split("\r\n\r\n{}").length === n + 1, 10);
    }
    kept.destroy();
  });
  await step("13 one phone has at most 32 requests open", async () => {
    const streams = Array.from({ length: 60 }, () => watch(dan.port, "x", "/api/backend/storage/held"));
    await sleep(4000);
    const held = open;
    streams.forEach((stream) => stream.end());
    await until("all let go", () => open === 0, 15);
    assert.equal(held, 32);
    assert.equal((await ask(dan.port, "GET", "/api/version")).status, 200, "and goes on after");
    return { held, most };
  });
  await step("16 a large download isn't held in the worker", async () => {
    const rss = () => Number(spawnSync("ps", ["-o", "rss=", "-p", String(worker.pid)], { encoding: "utf8" }).stdout) / 1024;
    const before = rss();
    let peak = before, got = 0;
    // Read slowly at first: what isn't taken must wait at its source.
    const socket = connect(dan.port, "127.0.0.1", () => socket.write("GET /api/backend/storage/big HTTP/1.1\r\nhost: perry\r\nconnection: close\r\n\r\n"));
    const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 200);
    socket.on("data", (part) => { got += part.length; if (got < 1024 * 1024) { socket.pause(); setTimeout(() => socket.resume(), 100); } });
    let closed = false;
    socket.on("error", () => {}).on("close", () => { closed = true; });
    try { await until("the download ends", () => closed, 180); } finally { clearInterval(timer); socket.destroy(); }
    assert.ok(got > BIG, `${got}`);
    assert.ok(peak - before < 100, `${Math.round(before)} MB, then ${Math.round(peak)}`);
    return { beforeMb: Math.round(before), peakMb: Math.round(peak) };
  });
  await step("16 a large upload isn't held in the worker", async () => {
    const rss = () => Number(spawnSync("ps", ["-o", "rss=", "-p", String(worker.pid)], { encoding: "utf8" }).stdout) / 1024;
    const before = rss();
    let peak = before;
    const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 200);
    try { assert.equal((await ask(dan.port, "POST", "/api/backend/storage/upload?ticket=slow", {}, Buffer.alloc(BIG, 1))).status, 200); } finally { clearInterval(timer); }
    assert.equal(taken, BIG);
    assert.ok(peak - before < 100, `${Math.round(before)} MB, then ${Math.round(peak)}`);
    return { beforeMb: Math.round(before), peakMb: Math.round(peak) };
  });
  await step("14, 31 redialling while a direct path is up connects at once and replaces the old connection; over and over, it waits", async () => {
    const from = dan.heard.length;
    const redialled = await dan.dial();
    assert.equal(redialled.event, "connected");
    assert.match((await dan.hear("closed", from, 20)).why!, /replaced/);
    assert.equal((await ask(dan.port, "GET", "/api/version")).status, 200);
    // A minute of its own, so the count starts at none.
    await sleep(61_000);
    let connected = 0;
    const started = Date.now();
    while (connected < 70 && Date.now() - started < 55_000 && (await dan.dial()).event === "connected") connected++;
    assert.equal(connected, 60);
    return { redialMs: redialled.ms, connected, seconds: Math.round((Date.now() - started) / 1000) };
  });
  await step("13 one phone asks at most 1,500 times a minute", async () => {
    await sleep(60_000);
    assert.equal((await dan.dial()).event, "connected");
    const before = total;
    let refused = 0;
    await Promise.all(Array.from({ length: 16 }, async () => { while (total - before < 1600 && refused < 50) { if ((await ask(dan.port, "GET", "/api/version")).status === 429) refused++; } }));
    assert.ok(refused > 0 && total - before <= 1500, `${total - before} passed, ${refused} refused`);
    return { passed: total - before };
  });
  await step("15 strangers dialling don't keep a paired phone out", async () => {
    await sleep(60_000);
    const crowd = await Promise.all(Array.from({ length: 6 }, () => new Phone(dan.perryId).ready()));
    const going = crowd.map((one) => Promise.all(Array.from({ length: 5 }, () => one.dial())));
    await sleep(1000);
    const back = await dan.dial();
    assert.equal(back.event, "connected");
    assert.equal((await ask(dan.port, "GET", "/api/version")).status, 200);
    assert.ok((await Promise.all(going)).flat().every((one) => one.event === "no answer"));
    crowd.forEach((one) => one.end());
    return { strangers: 30, connectMs: back.ms };
  });
  await step("37 a phone calls again from an address another one had", async () => {
    const port = 40_000 + Math.floor(Math.random() * 9000);
    const secrets = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
    const list: Array<[string, string]> = [[firstId, "dev1"]];
    for (const [n, key] of secrets.entries()) {
      const one = await new Phone(dan.perryId, key, undefined, port).ready();
      list.push([one.id, `dev${n + 2}`]);
      worker.send({ type: "phones", phones: list });
      await sleep(500);
      assert.equal((await one.dial()).event, "connected");
      await one.hear("direct");
      await sleep(1000);
      assert.equal((await one.dial()).event, "connected");
      await sleep(500);
      assert.equal((await ask(one.port, "GET", "/api/version")).status, 200);
      assert.equal(seen["x-perry-anywhere"], `the-mark.dev${n + 2}`);
      one.end();
      await sleep(1000);
    }
  });
  await step("32 a phone taken off the list gets no answer at the address it had", async () => {
    const dialled = dan.heard.length;
    assert.equal((await dan.dial()).event, "connected");
    await dan.hear("direct", dialled);
    const from = dan.heard.length;
    worker.send({ type: "phones", phones: [] });
    await dan.hear("closed", from, 10);
    assert.equal((await dan.dial()).event, "no answer");
  });
  worker.disconnect();
  await until("the worker ends with whoever started it", () => worker.exitCode !== null || worker.signalCode !== null, 10);
  standIn.closeAllConnections();
  standIn.close();
  tap.close();
} catch (error) {
  checks["the run finished"] = false;
  notes.stoppedAt = String(error instanceof Error ? error.stack : error).slice(0, 2000);
  console.log(`STOPPED ${notes.stoppedAt}`);
} finally {
  phones.forEach((phone) => phone.end());
  for (const one of [desk, laptop]) { Object.assign(one.checks, checks); await one.finish(); }
  rmSync(scratch, { recursive: true, force: true });
  const passed = Object.values(checks).every(Boolean);
  writeFileSync(join(OUT, "result.json"), `${redact(JSON.stringify({ ranAt: new Date().toISOString(), platform: `${process.platform}-${process.arch}`, passed, checks, notes }, null, 2))}\n`);
  console.log(`${passed ? "PASSED" : "FAILED"}: ${Object.values(checks).filter(Boolean).length} of ${Object.keys(checks).length}`);
  process.exit(passed ? 0 : 1);
}
