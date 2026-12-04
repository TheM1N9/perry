// Warm engines (S3) and idle compaction (S5), end to end. Failure inventory: failure-cases.md.
//
//   bun artifacts/warm-engines/run.ts <outDir> [--repo <checkout>] [--speed-only]
//
// Perry's backend runs in this process (the Runtime, schema, functions and /api/backend routes
// `perry run` serves), the real runner (runner/index.ts) as its own process, and the real `claude`
// (on PATH, or PERRY_E2E_CLAUDE) through the installed Claude Agent SDK, pointed at a stand-in
// Anthropic API on localhost. Nothing leaves the machine and nothing is spent; the owner's
// ~/.perry, ~/.claude and running Perry are never read. --repo runs another checkout (origin/main,
// for the "before" numbers) with --speed-only: its chats' timings and processes, nothing newer.
// Writes <outDir>/result.json (every check, the timings, each claude process seen) and exits 1 on a
// failed check. Its temp folders and processes are removed whatever happens.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

// The part of Bun this script uses, declared because the artifacts typecheck has no Bun types.
declare const Bun: { serve(options: { port: number; hostname: string; idleTimeout: number; fetch(request: Request): Response | Promise<Response> }): { port: number; stop(force?: boolean): void } };

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
const OUT = resolve(argv.find((arg, i) => !arg.startsWith("--") && argv[i - 1] !== "--repo") ?? "node_modules/.cache/warm-engines");
const REPO = resolve(flag("--repo") ?? ".");
const SPEED_ONLY = argv.includes("--speed-only");
mkdirSync(OUT, { recursive: true });

const which = (name: string) => (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, name)).find((file) => existsSync(file));
const CLAUDE = realpathSync(process.env.PERRY_E2E_CLAUDE ?? which("claude") ?? join(process.env.HOME ?? "", ".local", "bin", "claude"));
const scratch = mkdtempSync(join(process.env.PERRY_E2E_DIR ?? tmpdir(), "perry-warm-engines-"));
const MARK = `warm-e2e-${process.pid}-${Date.now()}`;
const KEY = "warm-engines-synthetic-key";
const TOKEN = `warm-engines-runner-${Date.now()}`;
const IDLE_COMPACT_S = 6;
const IDLE_EVICT_S = 20;
const LIVE = 2;

process.env.PERRY_HOME = join(scratch, "server-home");
process.env.DASHBOARD_KEY = KEY;
process.env.PERRY_CREDENTIAL_KEY = "57".repeat(32);
process.env.PERRY_EMBED_MODEL = "warm-fixture";
(globalThis as any).__perryEmbedders = new Map([["warm-fixture", Promise.resolve(async (texts: string[]) => texts.map(() => [1, 0]))]]);
(globalThis as any).__perryEmbeddersReady = new Set(["warm-fixture"]);
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error(`Network blocked in the warm-engines replay: ${url}`);
  return realFetch(input, init);
}) as typeof fetch;

const report: Record<string, any> = { at: new Date().toISOString(), repo: REPO, speedOnly: SPEED_ONLY, claude: CLAUDE, checks: {}, notes: {} };
const save = () => writeFileSync(join(OUT, "result.json"), JSON.stringify(report, null, 2));
const check = (name: string, pass: boolean, detail?: unknown) => {
  report.checks[name] = detail === undefined ? pass : { pass, detail };
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 300)}`}`);
  save();
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(what: string, probe: () => T | Promise<T>, seconds = 60): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}

// --- The stand-in Anthropic API ------------------------------------------------------------

type ApiRequest = { at: number; url: string; stream: boolean; model?: string; last: string; all: string; compaction: boolean; aborted?: boolean; done?: number };
const api: ApiRequest[] = [];
let compactionDelayMs = 0;
const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((block: any) => block?.type === "text" ? block.text : block?.type === "tool_result" ? `[tool_result] ${textOf(block.content)}` : block?.type === "tool_use" ? `[tool_use ${block.name}]` : "").join(" | ") : "";
// Claude Code's summarising request: its last block asks for an <analysis> and a <summary>, and nothing else.
const COMPACTION = /a <summary> block|detailed summary of the conversation/i;
const apiServer = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 60,
  async fetch(request) {
    const url = new URL(request.url);
    const body = request.method === "POST" ? await request.json().catch(() => ({})) as any : {};
    if (url.pathname.startsWith("/v1/messages/count_tokens")) return Response.json({ input_tokens: 100 });
    if (!url.pathname.startsWith("/v1/messages")) return Response.json({ type: "error", error: { type: "not_found_error", message: "stand-in" } }, { status: 404 });
    const messages: any[] = body.messages ?? [];
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    const last = textOf(lastUser?.content);
    const all = messages.map((message) => textOf(message.content)).join("\n");
    const entry: ApiRequest = { at: Date.now(), url: url.pathname, stream: body.stream === true, model: body.model, last: last.slice(-400), all, compaction: COMPACTION.test(last.split(" | ").pop() ?? "") };
    api.push(entry);
    const big = all.includes("[big]");
    const usage = { input_tokens: big ? 150_000 : 60, output_tokens: 8, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    let content: any[];
    if (entry.compaction) content = [{ type: "text", text: `<summary>BIG-SUMMARY of the conversation so far. ${big ? "[was big]" : ""}</summary>` }];
    else if (last.includes("[tool_result]")) content = [{ type: "text", text: `Tool finished for ${last.match(/\[[a-z]+\] [\w-]+/)?.[0] ?? "the turn"}.` }];
    else if (last.includes("[tool]")) content = [{ type: "tool_use", id: `toolu_${entry.at}`, name: "mcp__assistant__take_longer", input: { minutes: 7, why: last.match(/tool-[\w-]+/)?.[0] ?? "warm tool" } }];
    else if (last.includes("[write]")) content = [{ type: "tool_use", id: `toolu_${entry.at}`, name: "Write", input: { file_path: join(scratch, "runner", "approved.txt"), content: "approved\n" } }];
    else content = [{ type: "text", text: `Reply to: ${last.match(/[\w-]+-\d+[\w-]*/)?.[0] ?? last.slice(-60)}` }];
    const slow = last.includes("[slow]") && !last.includes("[tool_result]") && !/steer-msg/.test(last);
    const delay = entry.compaction ? compactionDelayMs : slow ? 6_000 : 0;
    const message = { id: `msg_${entry.at}_${api.length}`, type: "message", role: "assistant", model: body.model ?? "claude-stand-in", content: [], stop_reason: null, stop_sequence: null, usage };
    const stopReason = content[0].type === "tool_use" ? "tool_use" : "end_turn";
    if (!body.stream) {
      if (delay) await sleep(delay);
      entry.done = Date.now();
      return Response.json({ ...message, content, stop_reason: stopReason });
    }
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: string, data: object) => { try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`)); } catch { entry.aborted = true; } };
        send("message_start", { message });
        const end = Date.now() + delay;
        while (Date.now() < end && !request.signal.aborted) { await sleep(100); send("ping", {}); }
        if (request.signal.aborted) { entry.aborted = true; try { controller.close(); } catch { /* gone */ } return; }
        content.forEach((block, index) => {
          if (block.type === "text") {
            send("content_block_start", { index, content_block: { type: "text", text: "" } });
            send("content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
          } else {
            send("content_block_start", { index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
            send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
          }
          send("content_block_stop", { index });
        });
        send("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 8 } });
        send("message_stop", {});
        entry.done = Date.now();
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  },
});
const API_URL = `http://127.0.0.1:${apiServer.port}`;

// --- claude processes, as /proc shows them ----------------------------------------------------

type Seen = { pid: number; chat?: string; grant?: string; session?: string; model?: string; first: number; last: number; rssMb: number };
const seen = new Map<number, Seen>();
const field = (cmdline: string, name: string) => cmdline.match(new RegExp(`${name}\\\\?"\\s*:\\s*\\\\?"([\\w.:-]+)`))?.[1];
function scan() {
  const now = Date.now();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const known = seen.get(pid);
      if (!known) {
        if (readlinkSync(`/proc/${pid}/exe`) !== CLAUDE) continue;
        if (!readFileSync(`/proc/${pid}/environ`, "utf8").includes(MARK)) continue;
        const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
        const model = cmdline.match(/--model (\S+)/)?.[1];
        seen.set(pid, { pid, chat: field(cmdline, "X-Perry-Chat"), grant: field(cmdline, "X-Perry-Grant"), session: field(cmdline, "X-Perry-Session"), model, first: now, last: now, rssMb: 0 });
      }
      const entry = seen.get(pid)!;
      entry.last = now;
      const rss = Number(readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/)?.[1] ?? 0) / 1024;
      entry.rssMb = Math.max(entry.rssMb, Math.round(rss));
    } catch { /* gone, or not ours */ }
  }
}
const alive = () => [...seen.values()].filter((entry) => { try { process.kill(entry.pid, 0); return readlinkSync(`/proc/${entry.pid}/exe`) === CLAUDE; } catch { return false; } });
const scanner = setInterval(scan, 50);

// --- The backend, served the way `perry run` serves it -----------------------------------------

const imp = (path: string) => import(join(REPO, path));
const [{ Runtime }, { default: schema }, { modules }, { default: http }] = await Promise.all([
  imp("server/runtime.ts"), imp("convex/schema.ts"), imp("server/modules.ts"), imp("convex/http.ts"),
]);
mkdirSync(process.env.PERRY_HOME!, { recursive: true });
const rt = new Runtime(new DatabaseSync(join(scratch, "perry.sqlite")), schema, modules, { storageDir: join(scratch, "storage"), http });
(globalThis as any).__perry = { runtime: rt, started: true };
const [{ runCall }, events] = await Promise.all([imp("server/api.ts"), imp("app/api/backend/events/route.ts")]);
rt.start();
const backendServer = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/backend/call") return runCall(request, { internal: false });
    if (path === "/api/backend/events") return events.GET(request);
    if (path.startsWith("/api/backend/http/")) return rt.runHttp(path.slice("/api/backend/http".length), request);
    return new Response("not served here", { status: 404 });
  },
});
const BASE = `http://127.0.0.1:${backendServer.port}`;
const call = async (path: string, args: object = {}) => (await rt.call(path, args, { internal: true })).value as any;
const db = rt.store;
const rows = (table: string) => db.all(table) as any[];

// --- The runner --------------------------------------------------------------------------------

const bin = join(scratch, "bin");
mkdirSync(bin, { recursive: true });
symlinkSync(CLAUDE, join(bin, "claude"));
// Codex: the repo's stand-in app-server (artifacts/choose-engine/fake-cli.ts), signed in; it logs each request it is sent.
const fakeCli = join(scratch, "fake-cli");
mkdirSync(fakeCli, { recursive: true });
writeFileSync(join(fakeCli, "codex-signed-in"), "yes");
writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "..", "choose-engine", "fake-cli.ts")}" codex "$@"\n`);
chmodSync(join(bin, "codex"), 0o755);
const codexLog = () => existsSync(join(fakeCli, "log.jsonl")) ? readFileSync(join(fakeCli, "log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
const home = join(scratch, "home");
mkdirSync(join(scratch, "runner"), { recursive: true });
let runner: ChildProcess | undefined;
let runnerLog = "";
function startRunner() {
  runner = spawn(process.execPath, [join(REPO, "runner", "index.ts"), "--url", BASE, "--token", TOKEN, "--dir", join(scratch, "runner"), "--name", "warm-e2e", "--policy", "ask"], {
    cwd: REPO, stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: [bin, "/usr/bin", "/bin"].join(delimiter), HOME: home, USERPROFILE: home, PERRY_HOME: join(scratch, "runner-home"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"), FAKE_CLI_HOME: fakeCli, ANTHROPIC_BASE_URL: API_URL, ANTHROPIC_API_KEY: "sk-ant-stand-in", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1",
      PERRY_E2E_MARK: MARK, PERRY_CLAUDE_LIVE: String(LIVE), PERRY_CLAUDE_IDLE_MIN: String(IDLE_EVICT_S / 60), PERRY_IDLE_COMPACT_MIN: String(IDLE_COMPACT_S / 60),
      PERRY_WAKE_DISABLED: "1", NO_COLOR: "1",
      // A fixed 200k window, so a session the stand-in says used 150k tokens is near where Claude Code would compact.
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000",
    },
  });
  runner.stdout!.on("data", (chunk) => { runnerLog += String(chunk); });
  runner.stderr!.on("data", (chunk) => { runnerLog += String(chunk); });
}

type Turn = { id: string; chat: string; marker: string; status?: string; startedAt?: number; finishedAt?: number; firstRequestMs?: number | null; pids?: number[]; stopped?: boolean; error?: string; response?: string };
const turns: Turn[] = [];
const INSTRUCTIONS = "You are the warm-engines fixture. Keep replies short.";
let counter = 0;
async function send(chat: string, text: string, extra: Record<string, unknown> = {}): Promise<Turn> {
  const marker = `${text.match(/^[\w-]+/)?.[0] ?? "turn"}-${++counter}`;
  const prompt = `${text} ${marker}`;
  const runId = await call("runs:start", { conversationId: chat, prompt });
  const id = await call("codex:enqueueTurn", { conversationId: chat, runId, engine: "claude", prompt, instructions: INSTRUCTIONS, policy: "queue", access: "full", ...extra });
  const turn: Turn = { id, chat, marker };
  turns.push(turn);
  return turn;
}
async function settled(turn: Turn, seconds = 90): Promise<Turn> {
  const row = await until(`turn ${turn.marker}`, () => { const row = db.get(turn.id); return row && (row.status === "done" || row.status === "error") ? row : null; }, seconds);
  const first = row.engine === "codex" ? codexLog().find((entry) => String(entry.turn ?? "").includes(turn.marker)) : api.find((request) => request.last.includes(turn.marker) && !request.compaction);
  Object.assign(turn, {
    status: row.status, startedAt: row.startedAt, finishedAt: row.finishedAt, stopped: row.stopped, error: row.error, response: row.response,
    firstRequestMs: first && row.startedAt ? first.at - row.startedAt : null,
    pids: [...seen.values()].filter((entry) => entry.chat === turn.chat && entry.first <= (row.finishedAt ?? Date.now()) && entry.last >= (row.startedAt ?? 0)).map((entry) => entry.pid),
  });
  return turn;
}
const turnOf = async (chat: string, text: string, extra?: Record<string, unknown>) => await settled(await send(chat, text, extra));
const newChat = async () => await call("dashboard:createChat", { key: KEY }) as string;
const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : NaN; };
async function mcp(headers: Record<string, string>, why: string) {
  const response = await realFetch(`${BASE}/api/backend/http/mcp`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "take_longer", arguments: { minutes: 7, why } } }),
  });
  const body = await response.json().catch(() => null) as any;
  return { status: response.status, ok: response.status === 200 && !body?.error && !body?.result?.isError, body };
}
const processOf = (chat: string) => [...seen.values()].filter((entry) => entry.chat === chat).sort((a, b) => b.first - a.first)[0];

let failed = false;
try {
  await rt.exclusive(() => { db.insert("installation", { defaultEngine: "claude", onboarding: "skipped", createdAt: Date.now() }); });
  await call("runner:createToken", { name: "warm-e2e", token: TOKEN });
  startRunner();
  await until("the runner signing Claude Code in", () => rows("runners").some((row) => row.token === TOKEN && ["claude", "codex"].every((kind) => row.engines?.some((engine: any) => engine.kind === kind && engine.installed && engine.signedIn))), 120);

  // --- Speed and reuse (S3): consecutive turns of two chats --------------------------------------
  const chatA = await newChat();
  const chatB = await newChat();
  const speed: Turn[] = [];
  for (let i = 0; i < 4; i++) speed.push(await turnOf(chatA, `alpha-${i}`));
  for (let i = 0; i < 3; i++) speed.push(await turnOf(chatB, `bravo-${i}`));
  speed.push(await turnOf(chatA, "alpha-again"));
  report.speed = speed.map(({ marker, chat, firstRequestMs, pids, status }) => ({ marker, chat: chat === chatA ? "A" : "B", firstRequestMs, pids, status }));
  const later = speed.filter((turn, index) => index !== 0 && index !== 4).map((turn) => turn.firstRequestMs ?? NaN);
  report.notes.claimToFirstRequestMs = { firstTurnOfChat: [speed[0].firstRequestMs, speed[4].firstRequestMs], laterTurns: later, laterMedian: median(later) };
  const pidsA = new Set(speed.filter((turn) => turn.chat === chatA).flatMap((turn) => turn.pids ?? []));
  const pidsB = new Set(speed.filter((turn) => turn.chat === chatB).flatMap((turn) => turn.pids ?? []));
  report.notes.processesPerChat = { A: [...pidsA], B: [...pidsB], turnsA: 5, turnsB: 3 };
  // Codex: a chat's thread stays loaded between its turns instead of being let go and resumed each time.
  const chatC = await newChat();
  // On Codex, as picking a Codex model sets it (engines.pickPatch), so the chat keeps its Codex thread.
  await rt.exclusive(() => { db.patch(chatC, { engine: "codex" }); });
  for (let i = 0; i < 4; i++) speed.push(await turnOf(chatC, `charlie-${i}`, { engine: "codex" }));
  const codexTurns = speed.filter((turn) => turn.chat === chatC);
  const thread = db.get(chatC)?.codexThreadId ?? codexLog().find((entry) => String(entry.turn ?? "").includes(codexTurns[0].marker))?.threadId;
  const after = codexLog().filter((entry) => entry.at > (codexTurns[0].finishedAt ?? 0));
  report.notes.codex = {
    thread: Boolean(thread),
    threadsStarted: codexLog().filter((entry) => entry.threadStarted && entry.cwd !== undefined).length,
    sameThreadEveryTurn: codexTurns.every((turn) => codexLog().find((entry) => String(entry.turn ?? "").includes(turn.marker))?.threadId === thread),
    resumesAfterFirstTurn: after.filter((entry) => entry.threadResumed === thread).length,
    unloadsAfterFirstTurn: after.filter((entry) => entry.threadUnsubscribed === thread).length,
    claimToTurnStartMs: codexTurns.map((turn) => turn.firstRequestMs),
    laterMedian: median(codexTurns.slice(1).map((turn) => turn.firstRequestMs ?? NaN)),
  };
  report.speed.push(...codexTurns.map(({ marker, firstRequestMs, status }) => ({ marker, chat: "C (codex)", firstRequestMs, status })));
  check("speed.allAnswered", speed.every((turn) => turn.status === "done" && !turn.error), speed.map((turn) => turn.error).filter(Boolean));
  if (!SPEED_ONLY) {
    check("reuse.oneProcessPerChat", pidsA.size === 1 && pidsB.size === 1, { A: [...pidsA], B: [...pidsB] });
    check("reuse.chatsApart", [...pidsA].every((pid) => !pidsB.has(pid)));
    check("speed.claimToFirstRequest", median(later) < 500, report.notes.claimToFirstRequestMs);
    check("reuse.codexThreadKept", report.notes.codex.thread && report.notes.codex.sameThreadEveryTurn && report.notes.codex.resumesAfterFirstTurn === 0 && report.notes.codex.unloadsAfterFirstTurn === 0 && codexTurns.every((turn) => String(turn.response).includes(turn.marker)), report.notes.codex);

    // Perry's tools from a kept process: on its third turn as on its first.
    const toolTurn = await turnOf(chatA, "[tool] tool-alpha");
    check("reuse.toolsWorkEveryTurn", db.get(toolTurn.id)?.patienceWhy === "tool-alpha" && new Set(toolTurn.pids).size === 1 && toolTurn.pids![0] === [...pidsA][0], { patience: db.get(toolTurn.id)?.patienceWhy, pids: toolTurn.pids });

    // --- Grants (S-c), while one of chat B's turns runs, then between turns ------------------------
    const procA = processOf(chatA)!;
    const procB = processOf(chatB)!;
    report.notes.headers = { A: { chat: procA.chat, session: procA.session, grant: Boolean(procA.grant) }, B: { chat: procB.chat, session: procB.session, grant: Boolean(procB.grant) } };
    const slow = await send(chatB, "[slow] stop-target");
    await until("chat B's slow request", () => api.some((request) => request.last.includes(slow.marker)), 30);
    const own = await mcp({ "x-perry-chat": chatB, "x-perry-grant": procB.grant!, "x-perry-session": procB.session! }, "own grant");
    const otherChat = await mcp({ "x-perry-chat": chatB, "x-perry-grant": procA.grant! }, "other chat's grant");
    const otherSession = await mcp({ "x-perry-chat": chatB, "x-perry-grant": procB.grant!, "x-perry-session": "00000000-0000-4000-8000-000000000000" }, "other session");
    const turnHeader = await mcp({ "x-perry-turn": slow.id, "x-perry-grant": procB.grant! }, "turn header");
    check("grants.ownWorksMidTurn", own.ok, own);
    check("grants.otherChatRefused", !otherChat.ok && otherChat.status === 401, otherChat);
    check("grants.otherSessionRefused", !otherSession.ok, otherSession.body);
    check("grants.turnHeaderStillWorks", turnHeader.ok, turnHeader);
    // Stop mid-turn.
    await call("codex:requestStop", { conversationId: chatB });
    const stopped = await settled(slow);
    check("stop.interrupted", stopped.stopped === true && stopped.status === "done", { stopped: stopped.stopped, status: stopped.status, error: stopped.error });
    const idleCall = await mcp({ "x-perry-chat": chatB, "x-perry-grant": procB.grant! }, "between turns");
    check("grants.idleRefused", idleCall.status === 401, idleCall);
    const afterStop = await turnOf(chatB, "after-stop");
    check("stop.nextTurnAnswers", afterStop.status === "done" && !afterStop.error && String(afterStop.response).includes(afterStop.marker), afterStop.response);

    // --- Steering a running turn ------------------------------------------------------------------
    const target = await send(chatA, "[slow] [tool] steer-target");
    await until("the steer target's request", () => api.some((request) => request.last.includes(target.marker)), 30);
    const steerRun = await call("runs:start", { conversationId: chatA, prompt: "steer-msg" });
    await call("codex:enqueueTurn", { conversationId: chatA, runId: steerRun, engine: "claude", prompt: "steer-msg-joined", instructions: INSTRUCTIONS, policy: "steer", access: "full" });
    const steered = await settled(target);
    const steerSeen = api.find((request) => request.all.includes("steer-msg-joined"));
    const ownTurn = rows("codexTurns").find((row) => row.prompt === "steer-msg-joined");
    check("steer.joined", steered.status === "done" && Boolean(steerSeen) && steerSeen!.at < (steered.finishedAt ?? 0) && !ownTurn && (steered.pids ?? []).length === 1, { pids: steered.pids, ownTurn: Boolean(ownTurn) });

    // --- An approval in a supervised chat -----------------------------------------------------------
    const chatP = await newChat();
    const asking = await send(chatP, "[write] approve-me", { access: "supervised" });
    const approval = await until("the approval", () => rows("approvals").find((row) => row.status === "pending"), 60);
    check("approval.asked", approval.kind === "file", { kind: approval.kind, what: approval.what });
    await call("approvals:decide", { key: KEY, id: approval._id, approved: true });
    const approved = await settled(asking);
    check("approval.ran", approved.status === "done" && existsSync(join(scratch, "runner", "approved.txt")), { status: approved.status, error: approved.error });

    // --- A model switch starts a new process --------------------------------------------------------
    const switched = await turnOf(chatA, "switch-model", { model: "sonnet" });
    const switchedRequest = api.find((request) => request.last.includes(switched.marker));
    check("switch.newProcess", switched.status === "done" && (switched.pids ?? []).some((pid) => !pidsA.has(pid)) && /sonnet/i.test(switchedRequest?.model ?? ""), { pids: switched.pids, model: switchedRequest?.model });

    // --- Idle compaction (S5) ---------------------------------------------------------------------
    const compactions = () => api.filter((request) => request.compaction);
    const compactionsOf = (marker: string) => compactions().filter((request) => request.all.includes(marker));
    // It happens for a long idle session, after the idle delay, and its next turn hears memory afresh.
    const chatV = await newChat();
    const big = await turnOf(chatV, "[big] long-session");
    await rt.exclusive(() => { db.patch(chatV, { recallDigest: "seen-before" }); });
    // until() throws when time runs out, so a found request is never undefined.
    const compactedV = (await until("chat V's idle compaction", () => compactionsOf(big.marker).find((request) => request.done), IDLE_COMPACT_S + 40))!;
    await until("the compaction to be recorded", () => db.get(chatV)?.recallDigest === undefined, 20).catch(() => false);
    check("compaction.happens", compactedV.at - (big.finishedAt ?? 0) >= IDLE_COMPACT_S * 1000 - 500 && db.get(chatV)?.recallDigest === undefined, { afterIdleMs: compactedV.at - (big.finishedAt ?? 0), recallDigest: db.get(chatV)?.recallDigest });
    const afterCompaction = await turnOf(chatV, "after-compaction");
    check("compaction.keepsProcess", afterCompaction.status === "done" && (afterCompaction.pids ?? []).length === 1 && afterCompaction.pids![0] === big.pids![0], { before: big.pids, after: afterCompaction.pids });

    // Skipped while a turn of the chat waits (here, queued for another computer, so it stays queued).
    const chatZ = await newChat();
    const bigZ = await turnOf(chatZ, "[big] queued-session");
    const otherRunner = await call("runner:createToken", { name: "elsewhere", token: `elsewhere-${Date.now()}` });
    const waitingRun = await call("runs:start", { conversationId: chatZ, prompt: "waits elsewhere" });
    let waiting = "";
    await rt.exclusive(() => { waiting = db.insert("codexTurns", { engine: "claude", runnerId: otherRunner, conversationId: chatZ, runId: waitingRun, prompt: "waits elsewhere", instructions: INSTRUCTIONS, status: "queued", createdAt: Date.now() }); });
    await sleep((IDLE_COMPACT_S + 6) * 1000);
    check("compaction.skippedWhenQueued", compactionsOf(bigZ.marker).length === 0, { compactions: compactionsOf(bigZ.marker).length });
    await rt.exclusive(() => { db.patch(waiting, { status: "done", stopped: true, finishedAt: Date.now() }); });

    // A turn that comes during an idle compaction stops it and goes first.
    const chatW = await newChat();
    const bigW = await turnOf(chatW, "[big] busy-session");
    compactionDelayMs = 15_000;
    const startedW = await until("chat W's idle compaction to start", () => compactionsOf(bigW.marker)[0], IDLE_COMPACT_S + 40);
    const arriving = await send(chatW, "arrives-mid-compaction");
    const arrived = await settled(arriving);
    compactionDelayMs = 0;
    const arrivedRequest = api.find((request) => request.last.includes(arriving.marker));
    const waitedMs = arrivedRequest ? arrivedRequest.at - startedW.at : null;
    check("compaction.yields", arrived.status === "done" && waitedMs !== null && waitedMs < 10_000 && !startedW.done && /stopped compacting an idle chat/.test(runnerLog),
      { waitedMs, compactionFinished: Boolean(startedW.done), compactionAborted: Boolean(startedW.aborted) });

    // Never inside a turn of its chat; never for a short session.
    const inTurn = compactions().filter((request) => turns.some((turn) => turn.startedAt && turn.finishedAt && request.all.includes(turn.marker) && request.at > turn.startedAt && request.at < turn.finishedAt));
    check("compaction.neverInTurn", inTurn.length === 0, inTurn.map((request) => request.last.slice(0, 80)));
    check("compaction.shortSkipped", speed.every((turn) => compactionsOf(turn.marker).length === 0));

    // --- Pool: capped, and idle ones ended -------------------------------------------------------
    const idleNow = alive().length;
    check("pool.capped", idleNow <= LIVE, { alive: idleNow, cap: LIVE });

    // --- Deleting a chat ends its process --------------------------------------------------------
    await turnOf(chatB, "before-delete");
    const procBNow = processOf(chatB)!;
    await until("chat B's last run to settle", () => rows("runs").filter((run) => run.conversationId === chatB).every((run) => run.status !== "running") && (db.get(chatB)?.pendingTurns ?? 0) === 0, 30);
    await rt.call("dashboard:deleteChat", { key: KEY, id: chatB }, { internal: false });
    const deletedAt = Date.now();
    const gone = await until("chat B's process to end", () => !alive().some((entry) => entry.pid === procBNow.pid), 45).then(() => true, () => false);
    check("delete.processEnds", gone, { afterMs: Date.now() - deletedAt });
    const deadGrant = await mcp({ "x-perry-chat": chatB, "x-perry-grant": procBNow.grant! }, "deleted chat");
    check("delete.grantDead", deadGrant.status === 401, deadGrant);

    // --- Restarting the runner leaves no claude behind ------------------------------------------
    await turnOf(chatA, "before-restart");
    const before = alive().map((entry) => entry.pid);
    runner!.kill("SIGTERM");
    await until("the runner to stop", () => runner!.exitCode !== null || runner!.signalCode !== null, 30);
    await sleep(1500);
    check("restart.noOrphans", before.length > 0 && alive().length === 0, { before, after: alive().map((entry) => entry.pid) });
    startRunner();
    const afterRestart = await turnOf(chatA, "after-restart", undefined);
    check("restart.answers", afterRestart.status === "done" && !afterRestart.error, afterRestart.error);

    // --- Idle processes end after PERRY_CLAUDE_IDLE_MIN --------------------------------------------
    const lastBusy = Math.max(...turns.map((turn) => turn.finishedAt ?? 0));
    const evicted = await until("idle processes to end", () => alive().length === 0, IDLE_EVICT_S + IDLE_COMPACT_S + 30).then(() => true, () => false);
    check("pool.idleEvicted", evicted, { afterMs: Date.now() - lastBusy });

    // --- Removing this computer: its grants stop at once, its processes end --------------------------
    const chatR = await newChat();
    const slowR = await send(chatR, "[slow] revoke-target");
    await until("chat R's request", () => api.some((request) => request.last.includes(slowR.marker)), 30);
    const procR = processOf(chatR)!;
    const beforeRevoke = await mcp({ "x-perry-chat": chatR, "x-perry-grant": procR.grant! }, "before revoke");
    await call("runner:revokeRunner", { runnerId: rows("runners").find((row) => row.token === TOKEN)._id });
    const afterRevoke = await mcp({ "x-perry-chat": chatR, "x-perry-grant": procR.grant! }, "after revoke");
    check("revoke.grantDead", beforeRevoke.ok && afterRevoke.status === 401, { before: beforeRevoke.status, after: afterRevoke.status });
    const revokedGone = await until("chat R's process to end", () => !alive().some((entry) => entry.pid === procR.pid), 60).then(() => true, () => false);
    check("revoke.processesEnd", revokedGone);
  }
} catch (error) {
  failed = true;
  report.error = String((error as Error)?.stack ?? error);
  console.error(report.error);
} finally {
  report.processes = [...seen.values()].map(({ grant, ...entry }) => ({ ...entry, grant: grant ? "<present>" : undefined }));
  report.notes.rssMb = { max: Math.max(0, ...[...seen.values()].map((entry) => entry.rssMb)), each: [...seen.values()].map((entry) => entry.rssMb) };
  report.turns = turns.map(({ response, ...turn }) => ({ ...turn, response: response?.slice(0, 120) }));
  report.apiRequests = api.map(({ all, ...request }) => request);
  report.runnerLog = runnerLog.split("\n").slice(-200).join("\n");
  runner?.kill("SIGTERM");
  await sleep(1500);
  if (runner && runner.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL");
  for (const entry of alive()) { try { process.kill(entry.pid, "SIGKILL"); } catch { /* gone */ } }
  clearInterval(scanner);
  report.leftBehind = alive().map((entry) => entry.pid);
  await rt.stop();
  apiServer.stop(true);
  backendServer.stop(true);
  rmSync(scratch, { recursive: true, force: true });
  report.scratchRemoved = !existsSync(scratch);
  const results = Object.values(report.checks).map((value: any) => typeof value === "boolean" ? value : value.pass);
  report.passed = !failed && results.length > 0 && results.every(Boolean) && report.leftBehind.length === 0;
  save();
  console.log(`${report.passed ? "PASSED" : "FAILED"}: ${join(OUT, "result.json")}`);
  process.exit(report.passed ? 0 : 1);
}
