/**
 * End to end: workers started with `perry worker run` against a throwaway Perry (production build, temp PERRY_HOME, its
 * own port, no runner and so no model), each case seen in its chat's Agents panel in headless Chrome, and counted: one
 * completion event and one parent turn per worker, whatever happened to it.
 *
 *   pnpm build
 *   bun artifacts/children-lifecycle/run.ts artifacts/children-lifecycle/e2e ~/perry-agents/shots/children-lifecycle
 *
 * Cases (failure modes in failure-cases.md beside this file): success, non-zero exit, kill -9 of the worker, kill -9 of
 * the supervisor and worker (lost), kill -9 of the supervisor alone (the worker finishes unsupervised), a Perry restart
 * mid-run, a worker that never notifies and writes no result, the worker's own notify plus a duplicate, a busy parent,
 * and 50 concurrent workers with delivery latency and the server's idle CPU before and after.
 *
 * Writes <out>/result.json and the screenshots; deletes the throwaway home. Kills only the processes it started.
 */
import { randomBytes } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openChat, sleep } from "../browser";
import { stopAll } from "./ours";

const REPO = resolve(import.meta.dirname, "../..");
const out = resolve(process.argv[2] ?? join(REPO, "artifacts/children-lifecycle/e2e"));
const shots = resolve(process.argv[3] ?? join(homedir(), "perry-agents/shots/children-lifecycle"));
mkdirSync(out, { recursive: true }); mkdirSync(shots, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "perry-children-"));
const work = join(home, "work");
mkdirSync(work);
const key = randomBytes(24).toString("hex");
const port = await new Promise<number>((done) => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)); }); });
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PERRY_HOME: home, PERRY_PORT: String(port), DASHBOARD_KEY: key, PERRY_CREDENTIAL_KEY: "5c".repeat(32),
  PERRY_WAKE_DISABLED: "1", NODE_ENV: "production", COMPOSIO_API_KEY: "", TELEGRAM_BOT_TOKEN: "", GROQ_API_KEY: "", GEMINI_API_KEY: "" };
process.env.PERRY_E2E_BROWSER ??= "/usr/bin/google-chrome";

type Check = { name: string; passed: boolean; detail?: unknown };
const report: { at: string; port: number; passed: boolean; checks: Check[]; cases: Record<string, unknown>; load?: unknown } = { at: new Date().toISOString(), port, passed: false, checks: [], cases: {} };
/** The committed result never carries a credential, even a throwaway one: any token, secret, key, hash or password field is dropped. */
const SECRET = /token|secret|key|hash|password|credential/i;
/** Nor this computer's name (a worker reports its host): it is a public repository. */
const save = () => writeFileSync(join(out, "result.json"), JSON.stringify(report, (name, value) => SECRET.test(name) ? undefined : value, 2).replaceAll(hostname(), "THIS-COMPUTER") + "\n");
const check = (name: string, passed: boolean, detail?: unknown) => { report.checks.push({ name, passed, ...(detail !== undefined ? { detail } : {}) }); save(); console.log(`${passed ? "ok  " : "FAIL"} ${name}${passed || detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 400)}`}`); };
const until = async <T>(test: () => T | Promise<T>, label: string, timeout = 30_000): Promise<NonNullable<T>> => {
  const end = Date.now() + timeout;
  for (;;) { const value = await test(); if (value) return value as NonNullable<T>; if (Date.now() > end) throw new Error(`Timed out: ${label}`); await sleep(200); }
};

// ── The throwaway Perry ────────────────────────────────────────────────────
let server: ChildProcess | null = null;
let serverLog = "";
async function startServer() {
  server = spawn("node", ["--max-http-header-size=65536", join(REPO, "node_modules/next/dist/bin/next"), "start", "-p", String(port), "-H", "127.0.0.1"],
    { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => { serverLog = (serverLog + chunk).slice(-20_000); });
  await until(async () => { if (server!.exitCode !== null) throw new Error(serverLog); return fetch(`${base}/api/version`).then((r) => r.ok, () => false); }, "server up", 90_000);
  // Its backend has started (instrumentation) once a backend call answers.
  await until(() => admin("dashboard:listChats", { key }).then(() => true, () => false), "backend up", 90_000);
}
async function stopServer() {
  const child = server!;
  child.kill("SIGTERM");
  await until(() => child.exitCode !== null || child.signalCode !== null, "server stopped", 30_000).catch(() => child.kill("SIGKILL"));
  server = null;
}
async function admin(path: string, args: Record<string, unknown>) {
  const response = await fetch(`${base}/api/backend/admin`, { method: "POST", headers: { "content-type": "application/json", "x-perry-key": key, origin: base },
    body: JSON.stringify({ path, args }), signal: AbortSignal.timeout(20_000) });
  const data = await response.json() as { value?: unknown; error?: string };
  if (!response.ok) throw new Error(data.error ?? path);
  return data.value as any;
}

// ── Perry's database, read-only, as the server writes it ──────────────────
type Doc = Record<string, any> & { _id: string };
function rows(table: string): Doc[] {
  const db = new DatabaseSync(join(home, "perry.sqlite"), { readOnly: true });
  try { return (db.prepare(`select _id, doc from "doc_${table}"`).all() as unknown as { _id: string; doc: string }[]).map((row) => ({ ...JSON.parse(row.doc), _id: row._id })); }
  finally { db.close(); }
}
function scheduled(name: string): number {
  const db = new DatabaseSync(join(home, "perry.sqlite"), { readOnly: true });
  try { return (db.prepare(`select count(*) as n from _scheduled where name = ? and state = 'pending'`).get(name) as unknown as { n: number }).n; }
  finally { db.close(); }
}
const workerOf = (eventId: string) => rows("workers").find((row) => row.eventId === eventId);
const eventsOf = (eventId: string) => rows("workerEvents").filter((row) => row.eventId === eventId || row.eventId === `${eventId}:lost`);
const parentTurns = (chat: string, name: string) => rows("codexTurns").filter((turn) => turn.conversationId === chat && turn.hidden && turn.prompt.includes(`Worker: ${JSON.stringify(name)}`));

// ── `perry worker run`, as an engine would type it ─────────────────────────
function cli(args: string[], cwd = work): Promise<{ code: number | null; output: string }> {
  return new Promise((done, fail) => {
    const child = spawn("bun", [join(REPO, "scripts/perry.ts"), ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", fail); child.on("exit", (code) => done({ code, output }));
  });
}
async function launch(chat: string, name: string, script: string) {
  const result = join(work, `${name.replace(/\W+/g, "-")}.md`);
  const reply = await cli(["worker", "run", "--name", name, "--result", result, "--chat", chat, "--", "sh", "-c", script.replaceAll("$RESULT", JSON.stringify(result))]);
  if (reply.code !== 0) throw new Error(`worker run failed: ${reply.output}`);
  const printed = JSON.parse(reply.output.slice(reply.output.indexOf("{"))) as { eventId: string; supervisor: number; output: string };
  return { ...printed, name, chat, result };
}
const exitRecord = (eventId: string) => { try { return JSON.parse(readFileSync(join(home, "workers", eventId, "exit.json"), "utf8")) as { finishedAt: number }; } catch { return undefined; } };

/** One worker's end, as the parent saw it: one event, one parent turn, how long from its exit to the turn being queued. */
async function settled(worker: { eventId: string; name: string; chat: string }, timeout = 30_000) {
  const event = await until(() => eventsOf(worker.eventId).find((row) => row.state === "queued"), `${worker.name}: delivered`, timeout);
  await sleep(1500); // Anything doubled would have landed by now.
  const row = workerOf(worker.eventId)!;
  const events = eventsOf(worker.eventId);
  const turns = parentTurns(worker.chat, worker.name);
  return { state: row.state, exitCode: row.exitCode, signal: row.signal, events: events.length, turns: turns.length, outcome: event.outcome,
    // From the exit by the supervisor's own record (written the moment the worker ended), to the parent's turn queued.
    // (The worker's own report arrives before it exits: no exit-to-delivery latency to speak of.)
    latencyMs: event.outcome ? event.queuedAt - (exitRecord(worker.eventId)?.finishedAt ?? row.finishedAt ?? event.receivedAt) : undefined, text: turns[0]?.prompt.split("----- worker result -----")[1]?.slice(0, 300) };
}

// ── The Agents panel ───────────────────────────────────────────────────────
let browser: Awaited<ReturnType<typeof openChat>> | null = null;
type Row = { id: string; status: string; kind: string | null; link: boolean; dot?: string; label: string | null; text: string };
/** A worker's row is #760's agent row (avatar, dot, word, shared-second time) that is not a link: a worker has no chat to open. */
const workerRow = (rows: Row[] | null, id: string, dot: string) => {
  const row = rows?.find((one) => one.id === id);
  return Boolean(row && row.kind === "worker" && !row.link && row.dot === dot && row.label?.startsWith("Worker: "));
};
async function panel(chat: string, shot: string, expect: { id: string; status: string }[]) {
  await browser!.send("Page.navigate", { url: `${base}/chat/${chat}` });
  await until(() => browser!.evaluate(`Boolean(document.querySelector('[data-chat-panel-toggle]'))`).catch(() => false), "chat open");
  await browser!.evaluate(`(() => { const surface = document.querySelector('[data-surface="agents"]'); if (surface) return true;
    const toggle = document.querySelector('[data-chat-panel-toggle]'); if (toggle.getAttribute('aria-pressed') !== 'true') toggle.click(); return true; })()`);
  await until(() => browser!.evaluate(`(() => { if (document.querySelector('[data-surface="agents"]')) return true;
    const pick = document.querySelector('[data-panel-tab="agents"]') || document.querySelector('#chat-panel-open-agents'); if (pick) pick.click(); return false; })()`).catch(() => false), "agents panel");
  const seen = await until(async () => {
    const shown = await browser!.evaluate(`Array.from(document.querySelectorAll('[data-surface="agents"] [data-agent]')).map((el) => ({ id: el.getAttribute('data-agent'), status: el.getAttribute('data-agent-status'), kind: el.getAttribute('data-agent-kind'), link: el.tagName === 'A',
      dot: el.querySelector('[data-agent-dot]')?.getAttribute('data-agent-dot'), label: el.getAttribute('aria-label'), text: el.textContent }))`) as Row[];
    return expect.every((want) => shown.some((row) => row.id === want.id && row.status === want.status)) ? shown : null;
  }, `${shot}: panel shows ${JSON.stringify(expect)}`, 15_000).catch((error) => { check(`${shot}: panel`, false, String(error)); return null; });
  await sleep(400);
  const png = Buffer.from((await browser!.send("Page.captureScreenshot", { format: "png" })).data, "base64");
  writeFileSync(join(shots, `${shot}.png`), png);
  return seen;
}

/** CPU seconds the server and every process under it used: from /proc on Linux (in ticks), else from ps. */
function treeCpu(root: number): number {
  if (process.platform === "linux") {
    const ticks = (pid: number): number => {
      let total = 0;
      try { const stat = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" "); total += Number(stat[11]) + Number(stat[12]); } catch { return 0; }
      try { for (const child of readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean)) total += ticks(Number(child)); } catch {}
      return total;
    };
    return ticks(root) / 100;
  }
  const table = spawnSync("ps", ["-A", "-o", "pid=,ppid=,time="], { encoding: "utf8" }).stdout.trim().split("\n").map((line) => line.trim().split(/\s+/));
  // [[dd-]hh:]mm:ss[.cc]
  const seconds = (time: string) => { const [days, rest] = time.includes("-") ? time.split("-") : ["0", time]; return Number(days) * 86_400 + rest.split(":").reduce((sum, part) => sum * 60 + Number(part), 0); };
  const children = new Map<number, number[]>();
  const cpu = new Map<number, number>();
  for (const [pid, ppid, time] of table) { cpu.set(Number(pid), seconds(time)); children.set(Number(ppid), [...children.get(Number(ppid)) ?? [], Number(pid)]); }
  const total = (pid: number): number => (cpu.get(pid) ?? 0) + (children.get(pid) ?? []).reduce((sum, child) => sum + total(child), 0);
  return total(root);
}
const rssMb = (pid: number) => Number(spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim() || 0) / 1024;
async function idleCpu(seconds: number) {
  const before = treeCpu(server!.pid!);
  await sleep(seconds * 1000);
  return { cpuPercent: Number(((treeCpu(server!.pid!) - before) / seconds * 100).toFixed(2)), rssMb: Number(rssMb(server!.pid!).toFixed(1)), seconds };
}
const pct = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(p / 100 * values.length) - 1)];

try {
  await startServer();
  browser = await openChat(base, key);
  const newChat = async (title: string) => { const id = await admin("dashboard:createChat", { key }); await admin("dashboard:renameChat", { key, id, title }); return id as string; };

  // Long-running cases first, so their waits overlap the quick ones.
  const lostChat = await newChat("Lost worker");
  const lost = await launch(lostChat, "Killed with its supervisor", "sleep 600");
  const orphanChat = await newChat("Unsupervised worker");
  const orphan = await launch(orphanChat, "Supervisor killed, worker finishes", "sleep 25; echo 'partial result, written after the supervisor died' > $RESULT");
  await until(() => workerOf(lost.eventId)?.childPid && workerOf(orphan.eventId)?.childPid, "first heartbeats");
  const lostRow = workerOf(lost.eventId)!;
  check("a supervised worker reports pid, child pid, host and start", Boolean(lostRow.pid && lostRow.childPid && lostRow.host && lostRow.startedAt && lostRow.heartbeatAt), lostRow);
  const rows_running = await panel(lostChat, "lost-1-running", [{ id: lostRow._id, status: "running" }]);
  check("panel: a running worker is an agent row with a working dot, not a link", workerRow(rows_running, lostRow._id, "working"), rows_running);
  const killedAt = Date.now();
  process.kill(lostRow.childPid, "SIGKILL"); process.kill(lostRow.pid, "SIGKILL");
  process.kill(workerOf(orphan.eventId)!.pid, "SIGKILL");

  // Success.
  const okChat = await newChat("Successful worker");
  const ok = await launch(okChat, "Research worker", "sleep 5; echo 'Found 12 sources; verified dates.' > $RESULT");
  await until(() => workerOf(ok.eventId)?.pid, "ok started");
  await panel(okChat, "success-1-running", [{ id: workerOf(ok.eventId)!._id, status: "running" }]);
  const okEnd = await settled(ok);
  report.cases.success = okEnd;
  check("success: done, exit 0, one event, one parent turn, the result file in it",
    okEnd.state === "done" && okEnd.exitCode === 0 && okEnd.events === 1 && okEnd.turns === 1 && okEnd.text?.includes("Found 12 sources"), okEnd);
  const rows_done = await panel(okChat, "success-2-done", [{ id: workerOf(ok.eventId)!._id, status: "done" }]);
  check("panel: a done worker is an agent row with a done dot, not a link", workerRow(rows_done, workerOf(ok.eventId)!._id, "done"), rows_done);

  // Non-zero exit, no result file: the end of its output instead.
  const failChat = await newChat("Failing worker");
  const fail = await launch(failChat, "Exits 3", "sleep 2; echo 'compile error: missing semicolon' >&2; exit 3");
  const failEnd = await settled(fail);
  report.cases.nonZero = failEnd;
  check("non-zero exit: failed, exit code 3, the output's tail delivered, once",
    failEnd.state === "failed" && failEnd.exitCode === 3 && failEnd.events === 1 && failEnd.turns === 1 && failEnd.text?.includes("missing semicolon"), failEnd);
  const rows_failed = await panel(failChat, "nonzero-failed", [{ id: workerOf(fail.eventId)!._id, status: "failed" }]);
  check("panel: a failed worker is an agent row with a failed dot, not a link", workerRow(rows_failed, workerOf(fail.eventId)!._id, "failed"), rows_failed);

  // kill -9 of the worker: its supervisor sees the signal.
  const k9Chat = await newChat("Worker killed");
  const k9 = await launch(k9Chat, "kill -9 of the worker", "echo started; sleep 600");
  const k9Pid = (await until(() => workerOf(k9.eventId)?.childPid, "k9 started")) as number;
  process.kill(k9Pid, "SIGKILL");
  const k9End = await settled(k9);
  report.cases.kill9Worker = k9End;
  check("kill -9 of the worker: failed by SIGKILL, once", k9End.state === "failed" && k9End.signal === "SIGKILL" && k9End.events === 1 && k9End.turns === 1, k9End);
  await panel(k9Chat, "kill9-worker-failed", [{ id: workerOf(k9.eventId)!._id, status: "failed" }]);

  // Never notifies, writes nothing: the supervisor still says how it ended.
  const silentChat = await newChat("Silent worker");
  const silent = await launch(silentChat, "Forgets to notify", "echo 'did the work, forgot the result file'; sleep 2");
  const silentEnd = await settled(silent);
  report.cases.neverNotifies = silentEnd;
  check("never notifies: done with its output's tail, once", silentEnd.state === "done" && silentEnd.events === 1 && silentEnd.turns === 1 && silentEnd.text?.includes("forgot the result file"), silentEnd);
  await panel(silentChat, "never-notifies-done", [{ id: workerOf(silent.eventId)!._id, status: "done" }]);

  // The worker's own notify (twice) and then its supervisor's exit report: one report.
  const dupChat = await newChat("Duplicate notify");
  const registered = await cli(["worker", "register", "--name", "Notifies itself twice", "--result", join(work, "dup.md"), "--chat", dupChat]);
  const registration = JSON.parse(registered.output.slice(registered.output.indexOf("{"))) as { command: string; run: string; eventId: string };
  const notify = registration.command.replace(/^perry /, `bun ${JSON.stringify(join(REPO, "scripts/perry.ts"))} `);
  const runArgs = registration.run.replace(/^perry /, "").replace(/ --$/, "").split(" ");
  const dupReply = await cli([...runArgs, "--", "sh", "-c", `echo 'self report' > ${JSON.stringify(join(work, "dup.md"))}; ${notify}; ${notify}; sleep 1`]);
  const dup = { eventId: registration.eventId, name: "Notifies itself twice", chat: dupChat };
  await until(() => workerOf(dup.eventId)?.finishedAt, "dup exit reported", 30_000);
  const dupEnd = await settled(dup);
  report.cases.duplicateNotify = dupEnd;
  check("duplicate notify: the worker's two reports and its exit are one event and one parent turn", dupEnd.events === 1 && dupEnd.turns === 1 && dupEnd.state === "done" && dupEnd.exitCode === 0, dupEnd);
  await panel(dupChat, "duplicate-notify-done", [{ id: workerOf(dup.eventId)!._id, status: "done" }]);

  // Busy parent: the owner's own message is queued ahead; the report queues behind it, not dropped.
  const busyChat = await newChat("Busy parent");
  const own = await admin("codex:prepareTurn", { conversationId: busyChat, prompt: "The owner's message, still waiting for its reply", queue: true });
  const busy = await launch(busyChat, "Finishes while the parent is busy", "sleep 2; echo 'busy-parent result' > $RESULT");
  const busyEnd = await settled(busy);
  const busyTurns = rows("codexTurns").filter((turn) => turn.conversationId === busyChat);
  const ownTurn = busyTurns.find((turn) => turn._id === own)!;
  const reportTurn = busyTurns.find((turn) => turn.hidden)!;
  report.cases.busyParent = { ...busyEnd, ownStatus: ownTurn.status, reportStatus: reportTurn?.status };
  // This Perry has no engine: the report's turn is admitted behind the owner's message, then ends in error for want of
  // one ("Perry can't answer yet"), as any message here would. Its place and its count are what is checked.
  check("busy parent: the report is admitted as a turn behind the owner's still-queued message, once", busyEnd.events === 1 && busyEnd.turns === 1
    && ownTurn.status === "queued" && Boolean(reportTurn) && reportTurn.runId !== ownTurn.runId
    && (reportTurn.queueOrder ?? reportTurn.createdAt) > (ownTurn.queueOrder ?? ownTurn.createdAt), report.cases.busyParent);
  await panel(busyChat, "busy-parent-done", [{ id: workerOf(busy.eventId)!._id, status: "done" }]);

  // A Perry restart mid-run: the worker ends while Perry is down; its supervisor delivers once Perry is back.
  const restartChat = await newChat("Restart mid-run");
  const restart = await launch(restartChat, "Ends while Perry is down", "sleep 8; echo 'written while Perry was down' > $RESULT");
  await until(() => workerOf(restart.eventId)?.pid, "restart worker started");
  await stopServer();
  const downAt = Date.now();
  await until(() => existsSync(join(home, "workers", restart.eventId, "exit.json")), "worker ended while Perry was down", 30_000);
  await sleep(3000);
  await startServer();
  const upAt = Date.now();
  const restartEnd = await settled(restart, 60_000);
  report.cases.restart = { ...restartEnd, downForMs: upAt - downAt, deliveredAfterUpMs: eventsOf(restart.eventId)[0].queuedAt - upAt };
  check("Perry restart mid-run: delivered after Perry is back, once", restartEnd.state === "done" && restartEnd.events === 1 && restartEnd.turns === 1 && restartEnd.text?.includes("while Perry was down"), report.cases.restart);
  await browser.close(); browser = await openChat(base, key);
  await panel(restartChat, "restart-done", [{ id: workerOf(restart.eventId)!._id, status: "done" }]);

  // Lost: the supervisor and its worker were killed at the start. The sweep finds them once the heartbeat lapses.
  const lostEnd = await settled(lost, 300_000);
  report.cases.lost = { ...lostEnd, foundAfterMs: eventsOf(lost.eventId)[0].queuedAt - killedAt };
  check("kill -9 of supervisor and worker: lost, within heartbeat + stale window (and the restart), once",
    lostEnd.state === "lost" && lostEnd.events === 1 && lostEnd.turns === 1, report.cases.lost);
  const rows_lost = await panel(lostChat, "lost-2-lost", [{ id: lostRow._id, status: "lost" }]);
  check("panel: a lost worker is an agent row with a failed dot, not a link", workerRow(rows_lost, lostRow._id, "failed"), rows_lost);
  const orphanEnd = await settled(orphan, 300_000);
  report.cases.supervisorOnly = orphanEnd;
  check("kill -9 of the supervisor alone: kept while the worker runs, then its result delivered, once",
    orphanEnd.state === "lost" && orphanEnd.events === 1 && orphanEnd.turns === 1 && orphanEnd.text?.includes("partial result"), orphanEnd);
  await panel(orphanChat, "supervisor-killed-result", [{ id: workerOf(orphan.eventId)!._id, status: "lost" }]);

  // 50 at once, each in its own chat, then nothing: the sweep chain must end.
  await until(() => rows("workers").every((row) => row.state !== "running") && scheduled("workers:sweep") === 0, "no worker running, no sweep scheduled", 300_000);
  const idleBefore = await idleCpu(30);
  const chats = await Promise.all(Array.from({ length: 50 }, (_, index) => newChat(`Load ${index + 1}`)));
  const launchStart = Date.now();
  const load = await Promise.all(chats.map((chat, index) => launch(chat, `Load worker ${index + 1}`, "sleep 5; echo done > $RESULT")));
  const launchMs = Date.now() - launchStart;
  await until(() => load.every((worker) => workerOf(worker.eventId)?.pid), "50 running", 60_000);
  const supervisorsMb = load.map((worker) => rssMb(worker.supervisor)).filter(Boolean);
  const childMb = load.map((worker) => rssMb(workerOf(worker.eventId)!.childPid)).filter(Boolean);
  await panel(chats[0], "load-running", [{ id: workerOf(load[0].eventId)!._id, status: "running" }]);
  const ends = await Promise.all(load.map((worker) => settled(worker, 120_000)));
  const latency = ends.map((end) => end.latencyMs!);
  await until(() => scheduled("workers:sweep") === 0, "sweep chain ended", 300_000);
  const idleAfter = await idleCpu(30);
  report.load = {
    workers: 50, launchAllMs: launchMs,
    deliveryLatencyMs: { p50: pct(latency, 50), p99: pct(latency, 99), max: Math.max(...latency) },
    oneEventEach: ends.every((end) => end.events === 1), oneTurnEach: ends.every((end) => end.turns === 1),
    supervisorRssMb: { mean: Number((supervisorsMb.reduce((a, b) => a + b, 0) / supervisorsMb.length).toFixed(1)), max: Number(Math.max(...supervisorsMb).toFixed(1)), n: supervisorsMb.length },
    workerShRssMb: Number((childMb.reduce((a, b) => a + b, 0) / Math.max(1, childMb.length)).toFixed(1)),
    idleBefore, idleAfter,
  };
  check("50 concurrent workers: each delivered once", ends.every((end) => end.events === 1 && end.turns === 1 && end.state === "done"), report.load);
  check("idle with 0 workers: no sweep scheduled, and no more CPU than before", scheduled("workers:sweep") === 0 && idleAfter.cpuPercent <= idleBefore.cpuPercent + 0.5, report.load);
  await panel(chats[0], "load-done", [{ id: workerOf(load[0].eventId)!._id, status: "done" }]);

  report.passed = report.checks.every((item) => item.passed);
} catch (error) {
  check("run", false, String(error instanceof Error ? error.stack : error));
  writeFileSync(join(out, "server.log"), serverLog);
} finally {
  browser?.close();
  if (server) await stopServer().catch(() => {});
  // Only what this run started, found by its home in their environment or command line, not by the pids it recorded:
  // a launch still in flight when the run failed, and the supervisor it started, were never recorded (failure-cases 32).
  await stopAll(home);
  rmSync(home, { recursive: true, force: true });
  save();
}
console.log(JSON.stringify({ passed: report.passed, cases: report.cases, load: report.load }, null, 2));
process.exit(report.passed ? 0 : 1);
