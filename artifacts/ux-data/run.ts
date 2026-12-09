/**
 * What a person never has to see from Perry's server: a double send, two devices answering one approval, a write
 * whose answer was lost on the way, a busy server while ten phones watch a reply stream in, and a slow first answer
 * after a restart.
 *
 *   bun artifacts/ux-data/run.ts [outDir] [label]
 *
 * Perry's real functions over SQLite on a throwaway home, behind the real route handlers (app/api/backend/call and
 * /events) on a real HTTP server on 127.0.0.1, and real BackendClients (client/backend.ts) using this runtime's own
 * fetch over TCP, as the phone and desktop apps do. A TCP proxy in front of it cuts the connection after Perry has
 * answered a chosen call, so the client never hears back.
 *
 * Checks (each a pass or fail in <outDir>/<label>.json):
 *  - double send: the same message sent twice at once (one request id) is one turn;
 *  - lost answer: a send whose answer is cut off is retried by the client and still makes one turn; without saying it
 *    is idempotent, the client says "could not confirm" and sendReceipt shows it was saved;
 *  - double approve: a phone and a desktop app approve the same request at once: one goes through, the other is told
 *    which device answered ("Answered on Mani's iPhone: approved."), and the winner's retry is still a yes;
 *  - conflicting answers: approve on one device, decline on the other: the first stands, the second is told who;
 *  - ten phones and a streamed reply: no client ever receives a 429, every phone ends with exactly the reply text;
 *  - cold start, in a child process: from starting the backend to its first chat-list answer, and the first answer
 *    of a client that arrives while it is still starting.
 *
 * Runs on any branch, main included: what main lacks shows as failed checks there (the "before").
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, createServer as createTcp, type Socket } from "node:net";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const coldChild = argv[0] === "--cold-start-child";
const [outArg, label = "run"] = coldChild ? [] : argv;
const out = resolve(outArg ?? "artifacts/ux-data/out");
const scratch = resolve("node_modules/.cache/perry-ux-data", `run-${process.pid}-${Date.now()}`);

process.env.DASHBOARD_KEY = "ux-data-dashboard-key-0123456789abcdef";
process.env.PERRY_CREDENTIAL_KEY = "77".repeat(32);
process.env.PERRY_EMBED_MODEL = "ux-fixture";
process.env.PERRY_EXPO_PUSH_URL = "http://127.0.0.1:9/expo-stand-in";
const globals = globalThis as unknown as { __perryEmbedders: Map<string, unknown>; __perryEmbeddersReady: Set<string>; __perry?: unknown };
globals.__perryEmbedders = new Map([["ux-fixture", Promise.resolve(async (texts: string[]) => texts.map(() => [1, 0]))]]);
globals.__perryEmbeddersReady = new Set(["ux-fixture"]);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const round = (value: number) => Math.round(value * 10) / 10;
const KEY = process.env.DASHBOARD_KEY;

if (coldChild) await coldStartChild(argv[1]);

// --- Cold start, in a child of its own: the backend as server/index.ts starts it, on a home seeded here ---------------
async function coldStartChild(home: string) {
  process.env.PERRY_HOME = home;
  // Nothing leaves this computer: crons that would look for updates, say, find no network.
  const localFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") throw new TypeError("Network blocked in the ux-data cold start");
    return localFetch(input, init);
  }) as typeof fetch;
  const t0 = performance.now();
  const [{ startBackend }, callRoute] = await Promise.all([import("../../server/index"), import("../../app/api/backend/call/route")]);
  const imported = performance.now() - t0;
  const ask = async (path: string, args: Record<string, unknown>) => {
    const started = performance.now();
    const response = await callRoute.POST(new Request("http://127.0.0.1:7377/api/backend/call", {
      method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:7377" }, body: JSON.stringify({ path, args: { key: KEY, ...args } }),
    }));
    await response.text();
    return { status: response.status, ms: performance.now() - started, at: performance.now() - t0 };
  };
  const starting = performance.now();
  const ready = startBackend();
  // A phone that reconnected the moment Perry came back: it asks while the backend is still starting.
  await sleep(0);
  const early = ask("dashboard:listChatsPage", { cursor: null, numItems: 30 });
  await ready;
  const readyMs = performance.now() - starting;
  const earlyAnswer = await early;
  const first = await ask("dashboard:listChatsPage", { cursor: null, numItems: 30 });
  const second = await ask("approvals:pending", {});
  await sleep(1500);
  const warm = await ask("dashboard:listChatsPage", { cursor: null, numItems: 30 });
  console.log(`COLD ${JSON.stringify({ importMs: round(imported), startBackendMs: round(readyMs), earlyClient: { status: earlyAnswer.status, answeredAfterMs: round(earlyAnswer.at - (starting - t0)), waitedMs: round(earlyAnswer.ms) }, firstAfterReadyMs: round(first.ms), firstApprovalsMs: round(second.ms), warmListMs: round(warm.ms) })}`);
  process.exit(0);
}

const [{ Runtime }, { default: schema }, { modules }, { default: http }, callRoute, eventsRoute, { BackendClient, WriteOutcomeUnknownError }, { api }] = await Promise.all([
  import("../../server/runtime"), import("../../convex/schema"), import("../../server/modules"), import("../../convex/http"),
  import("../../app/api/backend/call/route"), import("../../app/api/backend/events/route"), import("../../client/backend"), import("../../convex/_generated/api"),
]);
type Client = InstanceType<typeof BackendClient>;

const checks: Record<string, boolean> = {};
const notes: Record<string, unknown> = {};
const check = (name: string, ok: boolean, note?: unknown) => { checks[name] = ok; if (note !== undefined) notes[name] = note; console.log(`${ok ? "ok  " : "FAIL"} ${name}${note !== undefined ? `  ${JSON.stringify(note)}` : ""}`); };

mkdirSync(out, { recursive: true });
mkdirSync(scratch, { recursive: true });
process.env.PERRY_HOME = join(scratch, "home");
const sql = new DatabaseSync(join(scratch, "ux.sqlite"));
const rt = new Runtime(sql, schema as never, modules, { storageDir: join(scratch, "storage"), http: http as never });
await rt.stop();
globals.__perry = { runtime: rt, started: true };
const db = rt.store;
const runnerToken = "ux-runner-token";

// --- Seed: chats, a long chat to stream into, approvals, and the devices ----------------------------------------------
const now = Date.now();
const seeded = await rt.exclusive(() => {
  sql.exec("BEGIN");
  try {
    db.insert("installation", { defaultEngine: "claude", onboarding: "skipped", createdAt: now });
    const runnerId = db.insert("runners", { name: "Studio", token: runnerToken, createdAt: now, lastSeenAt: now, engines: [] });
    const chats: string[] = [];
    for (let i = 0; i < 200; i++) {
      const threadId = db.insert("agentThreads", { userId: "web", title: `Chat ${i}` });
      chats.push(db.insert("conversations", { channel: "web", externalId: `chat-${i}`, threadId, title: `Chat ${i}`, lastMessageAt: now - i * 60_000, seenAt: now - i * 60_000, pendingTurns: 0 }));
    }
    const approvals = [0, 1, 2].map((i) => db.insert("approvals", { runnerId, kind: "command", title: `Run command ${i}`, detail: "ls -la", status: "pending", createdAt: Date.now() }));
    const device = (name: string, kind: "phone" | "desktop", key: string) => ({ id: db.insert("petDevices", { name, kind, platform: kind === "phone" ? "ios" : "darwin", keyHash: sha(key), pairedAt: now, lastSeenAt: now }), key });
    const iphone = device("Mani's iPhone", "phone", `dev_uxdataiphone${"x".repeat(26)}`);
    const studio = device("Studio Mac", "desktop", `dev_uxdatastudio${"x".repeat(26)}`);
    const phones = Array.from({ length: 10 }, (_, i) => device(`Phone ${i}`, "phone", `dev_uxdataphone${String(i).padStart(2, "0")}${"x".repeat(25)}`));
    sql.exec("COMMIT");
    return { runnerId, chats, approvals, iphone, studio, phones };
  } catch (error) { sql.exec("ROLLBACK"); throw error; }
});

// --- A real HTTP server around the route handlers, and a proxy that loses chosen answers --------------------------------
async function handle(req: IncomingMessage, res: ServerResponse, port: number) {
  const url = `http://127.0.0.1:${port}${req.url}`;
  const body: Buffer[] = [];
  for await (const chunk of req) body.push(chunk as Buffer);
  const aborted = new AbortController();
  res.on("close", () => aborted.abort());
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
  const request = new Request(url, { method: req.method, headers, ...(body.length ? { body: Buffer.concat(body) } : {}), signal: aborted.signal });
  const path = new URL(url).pathname;
  const response = path === "/api/backend/events" ? await eventsRoute.GET(request) : path === "/api/backend/call" ? await callRoute.POST(request) : new Response("Not found", { status: 404 });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) { res.end(); return; }
  const reader = response.body.getReader();
  res.on("close", () => { void reader.cancel().catch(() => { /* already finished */ }); });
  try {
    for (;;) { const { value, done } = await reader.read(); if (done) break; res.write(value); }
  } catch { /* the client went away */ }
  res.end();
}
const httpServer = createHttp((req, res) => { void handle(req, res, port).catch(() => { try { res.destroy(); } catch { /* gone */ } }); });
await new Promise<void>((done) => httpServer.listen(0, "127.0.0.1", done));
const port = (httpServer.address() as { port: number }).port;
const BASE = `http://127.0.0.1:${port}`;

/** Passes everything through, except that the first answer to a request naming a new LOSE-<n> marker never arrives. */
const lost = new Set<string>();
const sockets = new Set<Socket>();
const proxy = createTcp((client) => {
  sockets.add(client);
  const upstream = connect(port, "127.0.0.1");
  sockets.add(upstream);
  let losing = false;
  client.on("data", (data) => {
    const marker = data.toString("latin1").match(/LOSE-\d+/)?.[0];
    if (marker && !lost.has(marker)) { lost.add(marker); losing = true; }
    upstream.write(data);
  });
  upstream.on("data", (data) => {
    if (losing) { client.destroy(); upstream.destroy(); return; }
    client.write(data);
  });
  const close = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
  client.on("close", close); upstream.on("close", close); client.on("error", close); upstream.on("error", close);
});
await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
const PROXY = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

/** Every status each client was answered with. */
const statuses: number[] = [];
const recordingFetch = (url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  fetch(url, init).then((response) => { statuses.push(response.status); return response; });

const turnsOf = (chat: string) => rt.exclusive(() => db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", chat)).collect().then((rows) => rows.length));
const sendsOf = (chat: string, requestId: string) => rt.exclusive(() => db.query("chatSends").withIndex("by_request", (q) => q.eq("conversationId", chat).eq("requestId", requestId)).collect().then((rows) => rows.length));

/** A query by name, so this file also compiles and runs where approvals:outcome does not exist yet (main). */
type Outcome = { text: string; decidedByName?: string } | null;
const outcomeOf = (made: Client, key: string, id: string) =>
  (made.query("approvals:outcome" as never, { key, id } as never) as Promise<Outcome>).catch((error: unknown): Outcome => ({ text: `failed: ${String(error)}` }));

const clients: Client[] = [];
const client = (base: string, key: string) => { const made = new BackendClient(base, { key, fetch: recordingFetch as never }); clients.push(made); return made; };
const iphone = client(BASE, seeded.iphone.key);
const studio = client(BASE, seeded.studio.key);

try {
  // --- Double send ---------------------------------------------------------------------------------------------------
  {
    const chat = seeded.chats[1];
    const before = await turnsOf(chat);
    const args = { key: seeded.iphone.key, id: chat as never, text: "Book the table for Friday", requestId: "double-send-1" };
    const both = await Promise.allSettled([iphone.mutation(api.dashboard.sendChat, args, { idempotent: true } as never), iphone.mutation(api.dashboard.sendChat, args, { idempotent: true } as never)]);
    const turns = (await turnsOf(chat)) - before;
    check("double send: both taps succeed", both.every((result) => result.status === "fulfilled"), both.map((result) => result.status));
    check("double send: one turn, one receipt", turns === 1 && await sendsOf(chat, "double-send-1") === 1, { turns });
  }

  // --- A send whose answer is lost on the way -----------------------------------------------------------------------
  {
    const chat = seeded.chats[2];
    const behindProxy = client(PROXY, seeded.iphone.key);
    const before = await turnsOf(chat);
    const sent = await behindProxy.mutation(api.dashboard.sendChat, { key: seeded.iphone.key, id: chat as never, text: "Send the invoice", requestId: "LOSE-1" }, { idempotent: true } as never)
      .then(() => "saved", (error: unknown) => `failed: ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`);
    check("lost answer: the connection was cut after Perry answered", lost.has("LOSE-1"));
    check("lost answer: the client retried and reports it saved", sent === "saved", sent);
    check("lost answer: still one turn", (await turnsOf(chat)) - before === 1 && await sendsOf(chat, "LOSE-1") === 1, { turns: (await turnsOf(chat)) - before });
    // Without saying it is idempotent, the outcome is unknown and said so; the receipt then shows it was saved.
    const unsure = await behindProxy.mutation(api.dashboard.sendChat, { key: seeded.iphone.key, id: chat as never, text: "And the receipt", requestId: "LOSE-2" })
      .then(() => "saved", (error: unknown) => error instanceof WriteOutcomeUnknownError ? "unknown" : `failed: ${String(error)}`);
    const receipt = await iphone.query(api.dashboard.sendReceipt, { key: seeded.iphone.key, id: chat as never, requestId: "LOSE-2" });
    check("lost answer, not idempotent: says it could not confirm, and the receipt shows it saved", unsure === "unknown" && receipt === true, { unsure, receipt });
  }

  // --- Pairing whose answer is lost: the code is used, but the phone still gets a working key ------------------------
  {
    const { code } = await rt.runMutation("devices:makeCode", { kind: "phone" }, { internal: true }) as { code: string };
    const before = await rt.exclusive(() => db.query("petDevices").collect().then((rows) => rows.length));
    const pairing = client(PROXY, "");
    const answer = await pairing.mutation(api.devices.redeem, { code, name: "New iPhone", kind: "phone", requestId: "LOSE-3-pairing-request-id" } as never, { idempotent: true } as never)
      .then((value) => value as { key?: string; error?: string }, (error: unknown): { key?: string; error?: string } => ({ error: error instanceof Error ? `${error.name} ${error.message}` : String(error) }));
    const after = await rt.exclusive(() => db.query("petDevices").collect().then((rows) => rows.length));
    const works = answer.key ? (await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "devices:checkIn", args: { key: answer.key, appVersion: "1.0.0", platform: "ios" } }) })).status : 0;
    check("lost pairing answer: the retry gets a key that works, and one device is added", lost.has("LOSE-3") && works === 200 && after - before === 1, { error: answer.error, checkIn: works, added: after - before });
  }

  // --- Two devices answer the same approval ----------------------------------------------------------------------------
  {
    const id = seeded.approvals[0];
    const [fromPhone, fromDesktop] = await Promise.all([
      iphone.mutation(api.approvals.decide, { key: seeded.iphone.key, id: id as never, approved: true }),
      studio.mutation(api.approvals.decide, { key: seeded.studio.key, id: id as never, approved: true }),
    ]);
    check("double approve: exactly one device's answer went through", Number(fromPhone) + Number(fromDesktop) === 1, { fromPhone, fromDesktop });
    const winner = fromPhone ? { client: iphone, key: seeded.iphone.key, name: "Mani's iPhone" } : { client: studio, key: seeded.studio.key, name: "Studio Mac" };
    const loser = fromPhone ? { client: studio, key: seeded.studio.key } : { client: iphone, key: seeded.iphone.key };
    const outcome = await outcomeOf(loser.client, loser.key, id);
    check("double approve: the other device is told who answered", Boolean(outcome?.text.includes(winner.name)), outcome?.text);
    const retry = await winner.client.mutation(api.approvals.decide, { key: winner.key, id: id as never, approved: true });
    check("double approve: the winner's retry is still a yes", retry === true);
    const recent = await iphone.query(api.approvals.recent, { key: seeded.iphone.key }) as Array<{ id: string; decidedBy?: string; decidedByName?: string }>;
    const row = recent.find((item) => item.id === id);
    check("double approve: Recent requests name the device", row?.decidedByName === winner.name, row);
  }
  {
    const id = seeded.approvals[1];
    const first = await iphone.mutation(api.approvals.decide, { key: seeded.iphone.key, id: id as never, approved: true });
    const second = await studio.mutation(api.approvals.decide, { key: seeded.studio.key, id: id as never, approved: false });
    const outcome = await outcomeOf(studio, seeded.studio.key, id);
    check("conflicting answers: the first stands and the second is told who", first === true && second === false && outcome?.text === "Answered on Mani's iPhone: approved.", { first, second, outcome: outcome?.text });
  }

  // --- Ten phones while a reply streams in ------------------------------------------------------------------------------
  {
    statuses.length = 0;
    const longChat = seeded.chats[0];
    const phones = seeded.phones.map((device) => client(BASE, device.key));
    const values = new Map<Client, string | null>();
    const stops: Array<() => void> = [];
    for (const [index, phone] of phones.entries()) {
      const key = seeded.phones[index].key;
      for (const [name, args] of [
        ["dashboard:listChatsPage", { key, cursor: null, numItems: 30 }], ["approvals:pending", { key }], ["questions:pendingCount", { key }],
        ["dashboard:getInbox", { key }], ["todos:board", { key }], ["pause:status", { key }], ["dashboard:getChat", { key, id: longChat }],
        ["dashboard:getChatMessages", { key, id: longChat, paginationOpts: { numItems: 50, cursor: null } }], ["dashboard:getChatRuns", { key, id: longChat }],
        ["questions:pending", { key, conversationId: longChat }],
      ] as Array<[string, Record<string, unknown>]>) stops.push(phone.subscribe(name, args, () => {}));
      const streamArgs = { key, id: longChat };
      stops.push(phone.subscribe("turnStreams:getChatStream", streamArgs, () => { values.set(phone, phone.snapshot("turnStreams:getChatStream", streamArgs).value as string | null); }));
    }
    // Quiet for `quietMs`, or 20 s at most: a client that never stops asking fails the checks below instead of hanging here.
    const settle = async (quietMs = 800) => { const giveUp = performance.now() + 20_000; let last = statuses.length, quiet = performance.now(); while (performance.now() - quiet < quietMs && performance.now() < giveUp) { await sleep(50); if (statuses.length !== last) { last = statuses.length; quiet = performance.now(); } } };
    await settle();
    const turn = await rt.exclusive(() => {
      const runId = db.insert("runs", { conversationId: longChat, prompt: "stream", status: "running", startedAt: Date.now() });
      return db.insert("codexTurns", { conversationId: longChat, runId, runnerId: seeded.runnerId, prompt: "stream", instructions: "", status: "running", createdAt: Date.now() });
    });
    rt.events.emit("change", ["codexTurns", "runs"]);
    let offset = 0, reply = "";
    const started = statuses.length;
    for (let i = 0; i < 200; i++) {
      const text = `${String(i).padStart(4, "0")} ${"streamed ".repeat(55)}`.slice(0, 500);
      await rt.runMutation("turnStreams:append", { token: runnerToken, id: turn, offset, text });
      offset += text.length;
      reply += text;
      await sleep(25);
    }
    await settle(1500);
    const seen = statuses.slice(started);
    const refused = seen.filter((status) => status === 429).length;
    check("ten phones: no client was answered 429 during the streamed reply", refused === 0, { responses: seen.length, refused });
    const exact = phones.filter((phone) => values.get(phone) === reply).length;
    check("ten phones: every phone ends with exactly the streamed reply", exact === phones.length, { exact, of: phones.length, replyChars: reply.length });
    notes["ten phones: answers per phone during the stream"] = round(seen.length / phones.length);
    for (const stop of stops) stop();
  }

  // --- Freshness the apps can show --------------------------------------------------------------------------------
  {
    const answer = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "approvals:pendingCount", args: { key: seeded.iphone.key } }) }).then((response) => response.json()) as { now?: number; at?: number; etag?: string };
    check("freshness: a query's answer says when it was read, and the server's time", typeof answer.now === "number" && typeof answer.at === "number" && typeof answer.etag === "string", answer);
  }
} catch (error) {
  // The result file is still written, with this failure in it.
  check("scenarios ran to the end", false, error instanceof Error ? error.stack : String(error));
} finally {
  for (const made of clients) made.close();
  for (const socket of sockets) socket.destroy();
  await new Promise((done) => proxy.close(done));
  httpServer.closeAllConnections?.();
  await new Promise((done) => httpServer.close(done));
  sql.close();
  globals.__perry = undefined;
}

// --- Cold start: seed a home of 5,000 chats, then start the backend in a child process ----------------------------------
try {
  const home = join(scratch, "cold-home");
  mkdirSync(home, { recursive: true });
  const coldSql = new DatabaseSync(join(home, "perry.sqlite"));
  const coldRt = new Runtime(coldSql, schema as never, modules, { storageDir: join(home, "storage"), http: http as never });
  await coldRt.stop();
  await coldRt.exclusive(() => {
    coldSql.exec("BEGIN");
    coldRt.store.insert("installation", { defaultEngine: "claude", onboarding: "skipped", createdAt: now });
    for (let i = 0; i < 5000; i++) {
      const threadId = coldRt.store.insert("agentThreads", { userId: "web", title: `Chat ${i}` });
      coldRt.store.insert("conversations", { channel: "web", externalId: `chat-${i}`, threadId, title: `Chat ${i}`, lastMessageAt: now - i * 60_000, seenAt: now - i * 60_000, pendingTurns: 0 });
    }
    coldSql.exec("COMMIT");
  });
  coldSql.close();
  const env = { ...process.env, PERRY_HOME: home, PERRY_PORT: "7399", NODE_ENV: "production" };
  for (const name of Object.keys(env)) if (name.startsWith("TELEGRAM") || name === "COMPOSIO_API_KEY" || name === "PERRY_ENGINE") delete env[name as keyof typeof env];
  const runs: unknown[] = [];
  for (let i = 0; i < 3; i++) {
    const child = spawnSync(process.execPath, [resolve("artifacts/ux-data/run.ts"), "--cold-start-child", home], { env, encoding: "utf8", timeout: 120_000 });
    const line = child.stdout.split("\n").find((text) => text.startsWith("COLD "));
    runs.push(line ? JSON.parse(line.slice(5)) : { error: (child.stderr || child.stdout).slice(-2000) });
  }
  const ok = runs.every((run) => (run as { earlyClient?: { status: number } }).earlyClient?.status === 200);
  check("cold start: a client asking while Perry starts is answered, not refused", ok, runs);
} catch (error) {
  check("cold start ran to the end", false, error instanceof Error ? error.stack : String(error));
}

rmSync(scratch, { recursive: true, force: true });
const file = join(out, `${label}.json`);
const passed = Object.values(checks).filter(Boolean).length;
writeFileSync(file, `${JSON.stringify({ label, runtime: `bun ${(globalThis as { Bun?: { version: string } }).Bun?.version}`, at: new Date().toISOString(), passed, of: Object.keys(checks).length, checks, notes }, null, 2)}\n`);
console.log(`\n${passed}/${Object.keys(checks).length} passed; wrote ${file}`);
process.exit(passed === Object.keys(checks).length ? 0 : 1);
