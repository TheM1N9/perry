/**
 * What the phone and desktop apps cost Perry's server, call by call and per change.
 *
 *   bun artifacts/perf-server/run.ts [outDir] [label] [--chats 1,100,5000] [--quick]
 *
 * In process, on a throwaway home: Perry's real functions over SQLite, called
 * through the real route handlers (app/api/backend/call and /events), so device
 * auth, the session check, admission and JSON encoding are all counted. Ten
 * paired phones are each a real BackendClient (client/backend.ts) whose fetch
 * goes straight to those handlers, with what the phone keeps mounted.
 *
 * For each chat count it seeds: the chats (one run each, a task for one in
 * five), 50 pending approvals, 10 phones, and one long chat of 2,000 messages
 * and 1,000 finished turns (each turn keeping its ~40 kB of instructions, as
 * brain.ts stores them), 200 files in it.
 *
 * It measures:
 *  - per call: p50/p99 wall time, CPU, SQL statements run and rows read;
 *  - one message sent from a phone: how many calls, statements, rows and bytes
 *    the ten phones' refetches cost the server;
 *  - a 100k-character streamed reply in 200 chunks: the same, over the stream;
 *  - memory: heap after a soak of repeated streams (must stay flat).
 *
 * --calls-only skips the phones. Writes <outDir>/<label>.json and prints a table.
 */
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv.splice(at, 2)[1] : undefined; };
const quick = argv.includes("--quick") ? (argv.splice(argv.indexOf("--quick"), 1), true) : false;
const callsOnly = argv.includes("--calls-only") ? (argv.splice(argv.indexOf("--calls-only"), 1), true) : false;
const chatCounts = (flag("--chats") ?? "1,100,5000").split(",").map(Number);
const [outArg, label = "run"] = argv;
const out = resolve(outArg ?? "artifacts/perf-server/out");
mkdirSync(out, { recursive: true });
const scratchRoot = resolve("node_modules/.cache/perry-perf-server", `run-${process.pid}-${Date.now()}`);

process.env.DASHBOARD_KEY = "perf-server-dashboard-key-0123456789abcdef";
process.env.PERRY_CREDENTIAL_KEY = "66".repeat(32);
process.env.PERRY_EMBED_MODEL = "perf-fixture";
process.env.PERRY_EXPO_PUSH_URL = "http://127.0.0.1:9/expo-stand-in";
const globals = globalThis as unknown as { __perryEmbedders: Map<string, unknown>; __perryEmbeddersReady: Set<string>; __perry?: unknown };
globals.__perryEmbedders = new Map([["perf-fixture", Promise.resolve(async (texts: string[]) => texts.map(() => [1, 0]))]]);
globals.__perryEmbeddersReady = new Set(["perf-fixture"]);
const realFetch = globalThis.fetch;
// Admission allows 3,000 calls a minute (server/request-limits.ts). The per-call loops make more than that, so the
// clock is moved on a minute between them; the phone scenarios each start a fresh minute and count what is refused.
const realNow = Date.now.bind(Date);
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;
let callsThisMinute = 0;
const freshMinute = () => { clockOffset += 61_000; callsThisMinute = 0; };
globalThis.fetch = (async () => { throw new Error("Network blocked in the perf-server fixture"); }) as unknown as typeof fetch;

type Doc = Record<string, unknown> & { _id: string };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const quantile = (values: number[], q: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const round = (value: number, digits = 3) => Number(value.toFixed(digits));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const gc = () => { (globalThis as { Bun?: { gc(full: boolean): void } }).Bun?.gc(true); (globalThis as { gc?: () => void }).gc?.(); };

// --- SQL counters: every statement run on the connection, and the rows it gave back. ---
const counters = { statements: 0, rows: 0 };
function instrument(sql: DatabaseSync) {
  const prepare = sql.prepare.bind(sql);
  (sql as unknown as { prepare: (text: string) => unknown }).prepare = (text: string) => {
    const statement = prepare(text);
    return new Proxy(statement, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        if (property === "get") return (...args: unknown[]) => { counters.statements++; const row = value.apply(target, args); if (row) counters.rows++; return row; };
        if (property === "all") return (...args: unknown[]) => { counters.statements++; const rows = value.apply(target, args) as unknown[]; counters.rows += rows.length; return rows; };
        if (property === "run") return (...args: unknown[]) => { counters.statements++; return value.apply(target, args); };
        if (property === "iterate") return (...args: unknown[]) => {
          counters.statements++;
          const iterator = value.apply(target, args) as IterableIterator<unknown>;
          return {
            [Symbol.iterator]() { return this; },
            next() { const step = iterator.next(); if (!step.done) counters.rows++; return step; },
            return(v?: unknown) { return iterator.return?.(v) ?? { done: true, value: v }; },
          };
        };
        return value.bind(target);
      },
    });
  };
}

const [{ Runtime }, { default: schema }, { modules }, { default: http }, callRoute, eventsRoute, { BackendClient }] = await Promise.all([
  import("../../server/runtime"), import("../../convex/schema"), import("../../server/modules"), import("../../convex/http"),
  import("../../app/api/backend/call/route"), import("../../app/api/backend/events/route"), import("../../client/backend"),
]);

const ORIGIN = "http://127.0.0.1:7377";
const KEY = process.env.DASHBOARD_KEY!;

/** One call through the route handler, as a phone makes it: its own key in the arguments, no Origin. */
async function post(path: string, args: unknown) {
  if (++callsThisMinute >= 2900) freshMinute();
  const response = await callRoute.POST(new Request(`${ORIGIN}/api/backend/call`, {
    method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:7377" }, body: JSON.stringify({ path, args }),
  }));
  const text = await response.text();
  return { status: response.status, text };
}

type Traffic = { calls: number; byPath: Record<string, number>; refused: number; bytes: number; sseBytes: number; handlerMs: number };
const traffic: Traffic = { calls: 0, byPath: {}, refused: 0, bytes: 0, sseBytes: 0, handlerMs: 0 };
const resetTraffic = () => { traffic.calls = 0; traffic.byPath = {}; traffic.refused = 0; traffic.bytes = 0; traffic.sseBytes = 0; traffic.handlerMs = 0; };

/** A phone's fetch, answered in this process by the route handlers. */
function phoneFetch(key: string) {
  return async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => {
    const path = new URL(url).pathname;
    const request = new Request(url, { method: init.method ?? "GET", headers: { host: "127.0.0.1:7377", ...init.headers }, body: init.body, signal: init.signal });
    if (path === "/api/backend/events") {
      const response = await eventsRoute.GET(new Request(url, { headers: { host: "127.0.0.1:7377", authorization: `Bearer ${key}` }, signal: init.signal }));
      if (!response.body) return response;
      const counted = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { traffic.sseBytes += chunk.byteLength; controller.enqueue(chunk); } }));
      return new Response(counted, { status: response.status, headers: response.headers });
    }
    const started = performance.now();
    const response = await callRoute.POST(request);
    const text = await response.text();
    traffic.handlerMs += performance.now() - started;
    const name = (JSON.parse(init.body ?? "{}") as { path?: string }).path ?? "?";
    traffic.calls++;
    if (response.status === 429) traffic.refused++;
    traffic.byPath[name] = (traffic.byPath[name] ?? 0) + 1;
    traffic.bytes += text.length;
    return new Response(text, { status: response.status, headers: response.headers });
  };
}

async function scenario(chatCount: number) {
  // The phones of the scenario before made calls this file did not count; each scenario starts on a fresh minute.
  freshMinute();
  const scratch = join(scratchRoot, `chats-${chatCount}`);
  mkdirSync(scratch, { recursive: true });
  process.env.PERRY_HOME = join(scratch, "home");
  const sql = new DatabaseSync(join(scratch, "perf.sqlite"));
  instrument(sql);
  const rt = new Runtime(sql, schema as never, modules, { storageDir: join(scratch, "storage"), http: http as never });
  await rt.stop();
  globals.__perry = { runtime: rt, started: true };
  const db = rt.store;
  const now = Date.now();
  const runnerToken = "perf-runner-token";

  // --- Seed ---
  const instructions = "You are Perry. ".repeat(2700); // ~40 kB, what brain.ts keeps on each turn.
  const seeded = await rt.exclusive(() => {
    sql.exec("BEGIN");
    try {
      db.insert("installation", { defaultEngine: "claude", onboarding: "skipped", createdAt: now });
      const runnerId = db.insert("runners", { name: "Bench runner", token: runnerToken, createdAt: now, lastSeenAt: now, engines: [] });
      const chats: string[] = [];
      for (let i = 0; i < chatCount; i++) {
        const channel = i % 50 === 7 ? "telegram" : "web";
        const id = db.insert("conversations", {
          channel, externalId: `chat-${i}`, threadId: `missing-thread-${i}`, title: `Chat ${i}`,
          lastMessageAt: now - i * 60_000, seenAt: now - i * 60_000 - (i % 3 ? 0 : 1), pendingTurns: 0,
          ...(i % 400 === 3 ? { pinnedAt: now - i } : {}),
        });
        chats.push(id);
        db.insert("runs", { conversationId: id, prompt: "hello", status: i % 17 === 0 ? "error" : "ok", startedAt: now - i * 60_000, finishedAt: now - i * 60_000 + 5000, error: i % 17 === 0 ? "Engine failed" : undefined });
      }
      for (let i = 0; i < Math.ceil(chatCount / 5); i++) db.insert("tasks", { title: `Task ${i}`, status: "done", createdAt: now - i * 1000, updatedAt: now - i * 1000, origin: chats[i % chats.length] });
      for (let i = 0; i < 20; i++) db.insert("jobs", { name: `Job ${i}`, prompt: "check", schedule: "0 9 * * *", enabled: true, createdAt: now });
      for (let i = 0; i < 50; i++) db.insert("approvals", { runnerId, conversationId: chats[i % chats.length], kind: "command", title: `Run command ${i}`, detail: "ls -la", status: "pending", createdAt: now - i * 1000 });
      // The long chat: 2,000 messages, 1,000 finished turns, 200 files.
      const threadId = db.insert("agentThreads", { userId: "web", title: "Long chat" });
      const longChat = db.insert("conversations", { channel: "web", externalId: "long", threadId, title: "Long chat", lastMessageAt: now + 1000, seenAt: now + 1000, pendingTurns: 0 });
      chats.unshift(longChat);
      for (let i = 0; i < 1000; i++) {
        const runId = db.insert("runs", { conversationId: longChat, prompt: `Question ${i}`, status: "ok", startedAt: now - (1000 - i) * 60_000, finishedAt: now - (1000 - i) * 60_000 + 9000 });
        const reply = `Answer ${i}: ${"words ".repeat(250)}`;
        db.insert("agentMessages", { threadId, userId: "web", order: i * 2, message: { role: "user", content: `Question ${i}` }, text: `Question ${i}` });
        db.insert("agentMessages", { threadId, userId: "web", order: i * 2 + 1, runId, message: { role: "assistant", content: reply }, text: i % 5 === 0 ? `${reply}\n<!-- attachments:file-${i} -->` : reply });
        const turnId = db.insert("codexTurns", { conversationId: longChat, runId, runnerId, prompt: `Question ${i}`, instructions, status: "done", response: reply, createdAt: now - (1000 - i) * 60_000, finishedAt: now - (1000 - i) * 60_000 + 9000, savedAt: now - (1000 - i) * 60_000 + 9500, finalizedAt: now - (1000 - i) * 60_000 + 9500 });
        if (i % 5 === 0) db.insert("chatAttachments", { conversationId: longChat, messageKey: `file-${i}`, localPath: `/tmp/perf/file-${i}.png`, fileName: `file-${i}.png`, contentType: "image/png", size: 1000, createdAt: now });
        if (i % 50 === 1) db.insert("chatAttachments", { conversationId: longChat, messageKey: `codex-${turnId}`, localPath: `/tmp/perf/out-${i}.png`, fileName: `out-${i}.png`, contentType: "image/png", size: 1000, createdAt: now });
      }
      const devices: Array<{ id: string; key: string }> = [];
      for (let i = 0; i < 10; i++) {
        const key = `dev_perfbenchkey${String(i).padStart(2, "0")}${"x".repeat(25)}`;
        devices.push({ id: db.insert("petDevices", { name: `Phone ${i}`, kind: "phone", platform: "ios", keyHash: sha(key), pairedAt: now, lastSeenAt: now }), key });
      }
      sql.exec("COMMIT");
      return { runnerId, chats, longChat, devices };
    } catch (error) { sql.exec("ROLLBACK"); throw error; }
  });
  const { chats, longChat, devices } = seeded;
  const phoneKey = devices[0].key;

  // --- Per call ---
  const firstPage = JSON.parse((await post("dashboard:listChatsPage", { key: phoneKey, cursor: null, numItems: 30 })).text) as { value: { continueCursor: string } };
  const calls: Array<{ name: string; path: string; args: Record<string, unknown> }> = [
    { name: "listChatsPage (first 30)", path: "dashboard:listChatsPage", args: { cursor: null, numItems: 30 } },
    { name: "listChatsPage (next 30)", path: "dashboard:listChatsPage", args: { cursor: firstPage.value.continueCursor, numItems: 30 } },
    { name: "getChat (long chat)", path: "dashboard:getChat", args: { id: longChat } },
    { name: "getChatMessages (long chat, newest 50)", path: "dashboard:getChatMessages", args: { id: longChat, paginationOpts: { numItems: 50, cursor: null } } },
    { name: "getChatMessages (long chat, older 50)", path: "dashboard:getChatMessages", args: { id: longChat, paginationOpts: { numItems: 50, cursor: "1000" } } },
    { name: "approvals:pending (50)", path: "approvals:pending", args: {} },
    { name: "approvals:pendingCount", path: "approvals:pendingCount", args: {} },
    { name: "questions:pending", path: "questions:pending", args: { conversationId: longChat } },
    { name: "questions:pendingCount", path: "questions:pendingCount", args: {} },
    { name: "devices:checkIn", path: "devices:checkIn", args: { appVersion: "1.0.0", platform: "ios" } },
    { name: "push:register", path: "push:register", args: { token: "ExponentPushToken[perf-bench-token-0]", platform: "ios" } },
  ];
  const perCall: Record<string, unknown> = {};
  const budgetMs = quick ? 1500 : 4000;
  for (const call of calls) {
    const args = { key: phoneKey, ...call.args };
    for (let i = 0; i < 3; i++) {
      const warm = await post(call.path, args);
      if (warm.status !== 200) throw new Error(`${call.name}: ${warm.status} ${warm.text.slice(0, 300)}`);
    }
    // Each call runs the function: what a change costs. Every table is named changed first, so a branch that shares
    // answers between devices (server/query-share.ts) cannot answer from its cache; main has nothing to drop.
    const allTables = Object.keys((schema as unknown as { tables: Record<string, unknown> }).tables);
    const times: number[] = [];
    let statements = 0, rows = 0, bytes = 0, cpuMicros = 0;
    const wallStart = performance.now();
    while ((times.length < 20 || performance.now() - wallStart < budgetMs) && times.length < 2000) {
      if (!call.path.startsWith("devices:") && !call.path.startsWith("push:")) rt.events.emit("change", allTables);
      const before = { ...counters };
      const cpuStart = process.cpuUsage();
      const started = performance.now();
      const result = await post(call.path, args);
      times.push(performance.now() - started);
      const cpu = process.cpuUsage(cpuStart);
      cpuMicros += cpu.user + cpu.system;
      statements += counters.statements - before.statements;
      rows += counters.rows - before.rows;
      bytes += result.text.length;
    }
    // The same call again with nothing changed: what the second and later devices asking get.
    const again: number[] = [];
    for (let i = 0; i < 200; i++) { const started = performance.now(); await post(call.path, args); again.push(performance.now() - started); }
    const n = times.length;
    perCall[call.name] = {
      n, p50Ms: round(quantile(times, 0.5)), p99Ms: round(quantile(times, 0.99)),
      cpuMsPerCall: round(cpuMicros / 1000 / n), statementsPerCall: round(statements / n, 1), rowsPerCall: round(rows / n, 1), bytesPerCall: Math.round(bytes / n),
      unchangedP50Ms: round(quantile(again, 0.5)), unchangedP99Ms: round(quantile(again, 0.99)),
    };
  }

  if (callsOnly) {
    sql.close();
    globals.__perry = undefined;
    rmSync(scratch, { recursive: true, force: true });
    return { chats: chatCount, perCall };
  }
  // --- Ten phones, each with what it keeps mounted ---
  const clients = devices.map((device) => new BackendClient(ORIGIN, { key: device.key, fetch: phoneFetch(device.key) as never }));
  const unsubscribe: Array<() => void> = [];
  const mounted = (key: string): Array<[string, Record<string, unknown>]> => [
    ["dashboard:listChatsPage", { key, cursor: null, numItems: 30 }],
    ["approvals:pending", { key }],
    ["questions:pendingCount", { key }],
    ["dashboard:getInbox", { key }],
    ["todos:board", { key }],
    ["pause:status", { key }],
    ["dashboard:getChat", { key, id: longChat }],
    ["dashboard:getChatMessages", { key, id: longChat, paginationOpts: { numItems: 50, cursor: null } }],
    ["dashboard:getChatRuns", { key, id: longChat }],
    ["turnStreams:getChatStream", { key, id: longChat }],
    ["questions:pending", { key, conversationId: longChat }],
  ];
  for (const [index, client] of clients.entries()) for (const [name, args] of mounted(devices[index].key)) unsubscribe.push(client.subscribe(name, args, () => {}));
  const settle = async (quietMs = 600, maxMs = 30_000) => {
    const start = performance.now();
    let last = traffic.calls, lastChange = performance.now();
    while (performance.now() - start < maxMs) {
      await sleep(50);
      if (traffic.calls !== last) { last = traffic.calls; lastChange = performance.now(); }
      else if (performance.now() - lastChange >= quietMs) return;
    }
  };
  await settle(1000);
  const measure = async (work: () => Promise<void>) => {
    await settle();
    freshMinute();
    resetTraffic();
    const before = { ...counters };
    // Answers shared between devices (server/query-share.ts), where the server has it: found on the runtime, so this
    // file runs unchanged on a main that does not.
    const share = () => ({ ...((rt as unknown as Record<symbol, { stats?: Record<string, number> } | undefined>)[Symbol.for("perry.queryShare")]?.stats ?? {}) });
    const shareBefore = share();
    const cpuStart = process.cpuUsage();
    const wall = performance.now();
    await work();
    await settle();
    const cpu = process.cpuUsage(cpuStart);
    return {
      serverCalls: traffic.calls, refused429: traffic.refused, byPath: { ...traffic.byPath }, statements: counters.statements - before.statements, rows: counters.rows - before.rows,
      responseBytesPerPhone: Math.round(traffic.bytes / clients.length),
      shared: Object.fromEntries(Object.entries(share()).map(([name, count]) => [name, count - (shareBefore[name] ?? 0)])),
      responseBytes: traffic.bytes, sseBytes: traffic.sseBytes, handlerMs: round(traffic.handlerMs, 1),
      processCpuMs: round((cpu.user + cpu.system) / 1000, 1), wallMs: round(performance.now() - wall, 0),
    };
  };

  // One message sent from phone 0 into the long chat.
  const sent = await measure(async () => {
    const result = await post("dashboard:sendChat", { key: phoneKey, id: longChat, text: "A new message from the phone" });
    if (result.status !== 200) throw new Error(`sendChat: ${result.text}`);
  });

  // A 100k-character reply streamed in 200 chunks of 500, every 25 ms.
  const streamOnce = async () => {
    const turn = await rt.exclusive(() => {
      const runId = db.insert("runs", { conversationId: longChat, prompt: "stream", status: "running", startedAt: Date.now() });
      return db.insert("codexTurns", { conversationId: longChat, runId, runnerId: seeded.runnerId, prompt: "stream", instructions, status: "running", createdAt: Date.now() });
    });
    rt.events.emit("change", ["codexTurns", "runs"]);
    await settle(300);
    let offset = 0;
    for (let i = 0; i < 200; i++) {
      const text = `${String(i).padStart(4, "0")} ${"streamed ".repeat(55)}`.slice(0, 500);
      await rt.runMutation("turnStreams:append", { token: runnerToken, id: turn, offset, text });
      offset += text.length;
      await sleep(25);
    }
    await rt.exclusive(() => { sql.exec("BEGIN"); db.patch(turn, { status: "done", finishedAt: Date.now() }); sql.exec("COMMIT"); });
    rt.events.emit("change", ["codexTurns"]);
  };
  const streamed = await measure(streamOnce);

  // Soak: repeated streams; the heap must not keep growing.
  const heap: number[] = [];
  const soakRounds = quick ? 2 : 4;
  for (let round = 0; round < soakRounds; round++) {
    await streamOnce();
    await settle();
    gc();
    heap.push(Math.round(process.memoryUsage().heapUsed / 1024 / 1024));
  }

  for (const stop of unsubscribe) stop();
  for (const client of clients) client.close();
  await sleep(100);
  sql.close();
  globals.__perry = undefined;
  rmSync(scratch, { recursive: true, force: true });
  return { chats: chatCount, perCall, oneMessageSent: sent, streamedReply100k: streamed, heapMbAfterEachSoakRound: heap };
}

const results: Record<string, unknown> = {};
try {
  for (const count of chatCounts) {
    console.log(`\n=== ${count} chats ===`);
    const result = await scenario(count);
    results[String(count)] = result;
    console.table(result.perCall);
    if ("oneMessageSent" in result) {
      console.log("one message sent:", JSON.stringify(result.oneMessageSent));
      console.log("100k streamed reply:", JSON.stringify(result.streamedReply100k));
      console.log("heap MB after soak rounds:", result.heapMbAfterEachSoakRound?.join(", "));
    }
  }
} finally {
  rmSync(scratchRoot, { recursive: true, force: true });
  globalThis.fetch = realFetch;
}
const file = join(out, `${label}.json`);
writeFileSync(file, `${JSON.stringify({ label, runtime: `bun ${(globalThis as { Bun?: { version: string } }).Bun?.version}`, at: new Date().toISOString(), results }, null, 2)}\n`);
console.log(`\nwrote ${file}`);
process.exit(0);
