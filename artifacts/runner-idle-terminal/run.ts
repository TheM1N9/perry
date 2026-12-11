// End-to-end check (removed after verification; see README.md): Perry's backend served as `perry run` serves it, the real runner
// (runner/index.ts) as its own process, and a dashboard client (client/backend.ts) following machines:state the way
// the terminal panel does. Measures idle writes and change events, then drives a real terminal session.
//
//   bun artifacts/runner-idle-terminal/run.ts <repo> <outFile> [idleSeconds]
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

declare const Bun: { serve(o: { port: number; hostname: string; idleTimeout: number; fetch(r: Request): Response | Promise<Response> }): { port: number; stop(force?: boolean): void }; gzipSync(b: Uint8Array): Uint8Array };

const [repoArg, outArg, idleArg] = process.argv.slice(2);
const REPO = resolve(repoArg);
const OUT = resolve(outArg);
const IDLE_S = Number(idleArg ?? 180);
const scratch = mkdtempSync(join(tmpdir(), "perry-idle-term-"));
const KEY = "idle-terminal-synthetic-key";
const TOKEN = `idle-terminal-runner-${Date.now()}`;
process.env.PERRY_HOME = join(scratch, "server-home");
process.env.DASHBOARD_KEY = KEY;
process.env.PERRY_CREDENTIAL_KEY = "58".repeat(32);
process.env.PERRY_EMBED_MODEL = "idle-fixture";
(globalThis as any).__perryEmbedders = new Map([["idle-fixture", Promise.resolve(async (texts: string[]) => texts.map(() => [1, 0]))]]);
(globalThis as any).__perryEmbeddersReady = new Set(["idle-fixture"]);
mkdirSync(process.env.PERRY_HOME, { recursive: true });

const report: Record<string, any> = { repo: REPO, at: new Date().toISOString(), checks: {} };
const save = () => writeFileSync(OUT, JSON.stringify(report, null, 2));
const check = (name: string, pass: boolean, detail?: unknown) => { report.checks[name] = detail === undefined ? pass : { pass, detail }; console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail).slice(0, 400)}`); save(); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(what: string, probe: () => T | Promise<T>, seconds = 60): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) { const value = await probe(); if (value) return value; if (Date.now() > deadline) throw new Error(`Timed out: ${what}`); await sleep(50); }
}

const imp = (path: string) => import(join(REPO, path));
const [{ Runtime }, { default: schema }, { modules }, { default: http }] = await Promise.all([imp("server/runtime.ts"), imp("convex/schema.ts"), imp("server/modules.ts"), imp("convex/http.ts")]);
const sql = new DatabaseSync(join(scratch, "perry.sqlite"));
const rt = new Runtime(sql, schema, modules, { storageDir: join(scratch, "storage"), http, crons: (await imp("convex/crons.ts")).default });
(globalThis as any).__perry = { runtime: rt, started: true };
const [{ runCall }, events, { BackendClient }] = await Promise.all([imp("server/api.ts"), imp("app/api/backend/events/route.ts"), imp("client/backend.ts")]);

// Every committed change: its tables, and for terminal rows the document bytes SQLite rewrote.
type Change = { at: number; tables: string[]; terminalDocBytes?: number };
const changes: Change[] = [];
const docBytes = () => (sql.prepare("SELECT coalesce(sum(length(doc)),0) AS n FROM doc_terminalSessions").get() as { n: number }).n;
rt.events.on("change", (tables: string[]) => changes.push({ at: Date.now(), tables, ...(tables.includes("terminalSessions") ? { terminalDocBytes: docBytes() } : {}) }));

// Every HTTP call: who made it (runner or dashboard), its function, bytes in and out.
type Call = { at: number; who: string; path: string; inBytes: number; outBytes: number; gzipOut: number; status: number };
const calls: Call[] = [];
let failPlan: ((path: string, n: number) => "ok" | "drop" | "ambiguous") | null = null;
const terminalCalls = { n: 0 };
// Runner check-ins to drop (the runner is told 503 and nothing is written), as a lost request would.
let dropCheckIns = 0;
const server = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/backend/events") return events.GET(request);
    if (url.pathname !== "/api/backend/call") return new Response("not served here", { status: 404 });
    const body = await request.text();
    const path = (JSON.parse(body) as { path: string }).path;
    const who = request.headers.get("x-who") ?? "runner";
    let plan: "ok" | "drop" | "ambiguous" = "ok";
    if (path === "machines:terminal" && failPlan) plan = failPlan(path, ++terminalCalls.n);
    if (path === "runner:checkIn" && dropCheckIns > 0) { dropCheckIns--; plan = "drop"; }
    if (plan === "drop") { calls.push({ at: Date.now(), who, path, inBytes: body.length, outBytes: 0, gzipOut: 0, status: 503 }); return Response.json({ error: "dropped by the check" }, { status: 503 }); }
    const response = await runCall(new Request(request.url, { method: "POST", headers: request.headers, body }), { internal: false });
    const text = await response.text();
    calls.push({ at: Date.now(), who, path, inBytes: body.length, outBytes: text.length, gzipOut: Bun.gzipSync(new TextEncoder().encode(text)).length, status: response.status });
    // Committed, but the runner is told it failed: it must not be written twice.
    if (plan === "ambiguous") return Response.json({ error: "lost after commit" }, { status: 503 });
    return new Response(text, { status: response.status, headers: response.headers });
  },
});
const BASE = `http://127.0.0.1:${server.port}`;
const call = async (path: string, args: object = {}) => (await rt.call(path, args, { internal: true })).value as any;

// The runner, with a stand-in Codex (signed in) and Claude Code (signed out), and a plain sh for its terminal.
const bin = join(scratch, "bin");
const fakeCliHome = join(scratch, "fake-cli");
mkdirSync(bin, { recursive: true });
mkdirSync(fakeCliHome, { recursive: true });
writeFileSync(join(fakeCliHome, "codex-signed-in"), "yes");
for (const cli of ["codex", "claude"]) {
  writeFileSync(join(bin, cli), `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, "artifacts", "choose-engine", "fake-cli.ts")}" ${cli} "$@"\n`);
  chmodSync(join(bin, cli), 0o755);
}
// Node only (the terminal helper runs on it), not the rest of its folder: no real engine CLI is found.
symlinkSync(process.env.PERRY_E2E_NODE ?? "/opt/homebrew/bin/node", join(bin, "node"));
const workdir = join(scratch, "runner");
mkdirSync(workdir, { recursive: true });
let runner: ChildProcess | undefined;
let runnerLog = "";

let exitCode = 0;
try {
  await rt.exclusive(() => { rt.store.insert("installation", { defaultEngine: "codex", onboarding: "skipped", createdAt: Date.now() }); });
  await call("runner:createToken", { name: "idle-e2e", token: TOKEN });
  rt.start();
  runner = spawn(process.execPath, [join(REPO, "runner", "index.ts"), "--url", BASE, "--token", TOKEN, "--dir", workdir, "--name", "idle-e2e", "--policy", "ask"], {
    cwd: REPO, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: [bin, "/usr/bin", "/bin"].join(":"), HOME: join(scratch, "home"), PERRY_HOME: join(scratch, "runner-home"), CODEX_HOME: join(scratch, "home", ".codex"), FAKE_CLI_HOME: fakeCliHome, SHELL: "/bin/sh", PERRY_WAKE_DISABLED: "1", NO_COLOR: "1", TERM: "dumb" },
  });
  runner.stdout!.on("data", (chunk) => { runnerLog += String(chunk); });
  runner.stderr!.on("data", (chunk) => { runnerLog += String(chunk); });
  const runnerRow = await until("runner connected with engines", () => rt.store.all("runners").find((row: any) => row.token === TOKEN && row.engines?.length && /connected/.test(runnerLog)), 90);
  check("real runner connects and reports its engines", Boolean(runnerRow), { engines: runnerRow.engines.map((e: any) => `${e.kind}:${e.installed ? "installed" : "absent"}:${e.signedIn ? "in" : "out"}`) });

  // --- Idle: nothing happens for IDLE_S seconds ---------------------------------------------------
  // An open dashboard tab: its sidebar follows engines:list (components/dashboard/app-sidebar.tsx).
  const idleViewer = new BackendClient(BASE, { key: KEY, fetch: (input: any, init?: any) => fetch(input, { ...init, headers: { ...(init?.headers ?? {}), "x-who": "idle-dashboard" } }) });
  const idleStop = idleViewer.subscribe("engines:list", { key: KEY }, () => {});
  await sleep(10_000);
  // Every second, as Settings would show it: online, and how old lastSeenAt is.
  const samples: Array<{ at: number; online: boolean; age: number }> = [];
  const sampler = setInterval(async () => {
    const row = rt.store.all("runners").find((r: any) => r.token === TOKEN);
    const listed = await call("engines:list", { key: KEY });
    samples.push({ at: Date.now(), online: listed[0]?.online === true, age: Date.now() - (row?.lastSeenAt ?? 0) });
  }, 1000);
  const idleFrom = Date.now();
  await sleep(IDLE_S * 1000);
  const idleTo = Date.now();
  const minutes = (idleTo - idleFrom) / 60_000;
  const idleChanges = changes.filter((c) => c.at >= idleFrom && c.at < idleTo);
  idleStop(); idleViewer.close();
  const idleCalls = calls.filter((c) => c.at >= idleFrom && c.at < idleTo && c.who === "runner");
  const viewerCalls = calls.filter((c) => c.at >= idleFrom && c.at < idleTo && c.who === "idle-dashboard");
  const byTable: Record<string, number> = {};
  for (const c of idleChanges) for (const t of c.tables) byTable[t] = (byTable[t] ?? 0) + 1;
  const byPath: Record<string, number> = {};
  for (const c of idleCalls) byPath[c.path] = (byPath[c.path] ?? 0) + 1;
  const perMin = (n: number) => Math.round((n / minutes) * 100) / 100;
  report.idle = {
    seconds: Math.round((idleTo - idleFrom) / 1000),
    changeEventsPerMinute: perMin(idleChanges.length),
    changeEventsByTablePerMinute: Object.fromEntries(Object.entries(byTable).map(([t, n]) => [t, perMin(n)])),
    runnerWritesPerMinute: perMin(idleChanges.filter((c) => c.tables.includes("runners")).length),
    callsPerMinute: perMin(idleCalls.length),
    callsByPathPerMinute: Object.fromEntries(Object.entries(byPath).sort((a, b) => b[1] - a[1]).map(([p, n]) => [p, perMin(n)])),
    runnerResponseBytesPerMinute: perMin(idleCalls.reduce((s, c) => s + c.outBytes, 0)),
    dashboardRefetchesPerMinute: perMin(viewerCalls.length),
    dashboardBytesPerMinute: perMin(viewerCalls.reduce((s, c) => s + c.outBytes, 0)),
  };
  save();
  const idleSamples = samples.filter((x) => x.at >= idleFrom && x.at < idleTo);
  check("the runner stays online through idle check-ins", idleSamples.length > 0 && idleSamples.every((x) => x.online), { samples: idleSamples.length, maxLastSeenAgeS: Math.round(Math.max(...idleSamples.map((x) => x.age)) / 1000) });

  // One check-in is lost on the way: the runner must still show online until the next one lands.
  const okCheckIns = () => calls.filter((c) => c.path === "runner:checkIn" && c.status === 200).length;
  const dropFrom = Date.now();
  dropCheckIns = 1;
  await until("a check-in dropped", () => dropCheckIns === 0, 60);
  const afterDrop = okCheckIns();
  await until("the next check-in after the dropped one", () => okCheckIns() > afterDrop, 60);
  await sleep(2000);
  const dropSamples = samples.filter((x) => x.at >= dropFrom);
  clearInterval(sampler);
  report.droppedCheckIn = { samples: dropSamples.length, maxLastSeenAgeS: Math.round(Math.max(...dropSamples.map((x) => x.age)) / 1000), offlineSamples: dropSamples.filter((x) => !x.online).length };
  check("one dropped check-in never shows the runner offline", dropSamples.length > 0 && dropSamples.every((x) => x.online), report.droppedCheckIn);

  // A real change is still written at once: Claude Code signs in, and the next probe reports it.
  writeFileSync(join(fakeCliHome, "claude-signed-in"), "yes");
  const signedIn = await until("Claude's sign-in reported", () => rt.store.all("runners").find((row: any) => row.token === TOKEN)?.engines?.find((e: any) => e.kind === "claude")?.signedIn, 45).catch(() => false);
  check("a real engine change still reaches the server within one check-in", Boolean(signedIn));

  // --- A real terminal session, followed by a dashboard client -------------------------------------
  const chat = await call("dashboard:createChat", { key: KEY });
  let received = 0;
  const viewerFetch = (who: string) => (input: any, init?: any) => fetch(input, { ...init, headers: { ...(init?.headers ?? {}), "x-who": who } });
  const dashboard = new BackendClient(BASE, { key: KEY, fetch: viewerFetch("dashboard") });
  // The terminal panel's logic (components/dashboard/chat/panel/terminal.tsx), with xterm as a string.
  const panel = () => {
    const written = { session: "", offset: 0 };
    const state = { screen: "", resets: 0, writes: 0 };
    const apply = (value: any) => {
      const terminals = value?.terminals ?? [];
      const session = terminals.filter((t: any) => t.status === "running").sort((a: any, b: any) => b.updatedAt - a.updatedAt)[0] ?? [...terminals].sort((a: any, b: any) => b.updatedAt - a.updatedAt)[0];
      if (!session) return;
      const start = session.offset - session.output.length;
      if (written.session !== session.sessionId || written.offset < start) { state.screen = ""; state.resets++; written.session = session.sessionId; written.offset = start; }
      state.screen += session.output.slice(Math.max(0, written.offset - start));
      state.writes++;
      written.offset = session.offset;
    };
    return { state, apply };
  };
  const live = panel();
  const unsubscribe = dashboard.subscribe("machines:state", { key: KEY, conversationId: chat }, () => { received++; live.apply(dashboard.snapshot("machines:state", { key: KEY, conversationId: chat }).value); });
  await until("dashboard has the machine state", () => dashboard.snapshot("machines:state", { key: KEY, conversationId: chat }).loaded, 30);
  const machine = async (input: object) => {
    const id = await dashboard.call("machines:request", { key: KEY, conversationId: chat, requestId: `req-${Math.random()}`, input: JSON.stringify(input) });
    const row = await until("computer result", async () => { const r = (await dashboard.call("machines:result", { key: KEY, id: id.value })).value as any; return r && (r.status === "done" || r.status === "error") ? r : null; }, 60);
    if (row.status === "error") throw new Error(row.error);
    return JSON.parse(row.result);
  };
  const opened = await machine({ kind: "terminal.open", cols: 120, rows: 30 });
  check("a real terminal opens through the runner", Boolean(opened.sessionId));

  // A steady command, like a build log: 3,000 lines of 80 characters, one every 4 ms (about 240 KB in ~15 s).
  const LINES = 3000;
  const measureFrom = Date.now();
  const callsBefore = calls.length;
  await machine({ kind: "terminal.input", sessionId: opened.sessionId, text: `perl -e '$|=1; for $i (1..${LINES}) { printf "line %06d %s\\n", $i, join("", map { chr(97 + ($i * $_ * 7919 + $_ * 104729) % 26) } 1..66); select(undef,undef,undef,0.004) } print "STEADY_DONE\\n"'\r` });
  // Midway, the dashboard loses its change stream for two seconds, as a phone does when it sleeps.
  await sleep(4000);
  dashboard.suspend();
  await sleep(2000);
  dashboard.resume();
  await until("steady command finished on the dashboard", () => /STEADY_DONE\r?\n/.test(live.state.screen), 120);
  await sleep(1000);
  const measureTo = Date.now();
  const window = (measureTo - measureFrom) / 1000;
  const term = calls.slice(callsBefore).filter((c) => c.at <= measureTo);
  const terminalWrites = changes.filter((c) => c.at >= measureFrom && c.at <= measureTo && c.terminalDocBytes !== undefined);
  const up = term.filter((c) => c.path === "machines:terminal");
  const down = term.filter((c) => c.path === "machines:state" && c.who === "dashboard");
  const lineNumbers = (text: string) => [...text.matchAll(/^line (\d{6}) [a-z]{66}\r?$/gm)].map((m) => Number(m[1]));
  const consecutive = (numbers: number[]) => numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
  const shown = lineNumbers(live.state.screen);
  report.terminalSteady = {
    seconds: Math.round(window * 10) / 10,
    runnerToServer: { calls: up.length, bytes: up.reduce((s, c) => s + c.inBytes, 0), bytesPerSecond: Math.round(up.reduce((s, c) => s + c.inBytes, 0) / window) },
    sqliteRowBytesRewritten: { writes: terminalWrites.length, bytes: terminalWrites.reduce((s, c) => s + (c.terminalDocBytes ?? 0), 0), bytesPerSecond: Math.round(terminalWrites.reduce((s, c) => s + (c.terminalDocBytes ?? 0), 0) / window) },
    serverToDashboard: { calls: down.length, bytes: down.reduce((s, c) => s + c.outBytes, 0), bytesPerSecond: Math.round(down.reduce((s, c) => s + c.outBytes, 0) / window), gzipBytesPerSecond: Math.round(down.reduce((s, c) => s + c.gzipOut, 0) / window) },
    panel: { updates: live.state.writes, resets: live.state.resets, firstLine: shown[0], lastLine: shown.at(-1), linesShown: shown.length },
  };
  save();
  check("the dashboard shows the steady output in order, without gaps or repeats, after losing its stream", shown.at(-1) === LINES && consecutive(shown), { first: shown[0], last: shown.at(-1), count: shown.length });

  // A burst with lost batches: 1-in-5 terminal reports never arrive and 1-in-7 are committed but reported failed.
  failPlan = (_path, n) => n % 7 === 0 ? "ambiguous" : n % 5 === 0 ? "drop" : "ok";
  await machine({ kind: "terminal.input", sessionId: opened.sessionId, text: `perl -e '$|=1; for $i (1..1500) { printf "line %06d %s\\n", 100000 + $i, join("", map { chr(97 + ($i * $_ * 7919 + $_ * 104729) % 26) } 1..66); select(undef,undef,undef,0.002) } print "LOSSY_DONE\\n"'\r` });
  await until("lossy command finished on the dashboard", () => /LOSSY_DONE\r?\n/.test(live.state.screen), 120);
  failPlan = null;
  const lossy = lineNumbers(live.state.screen).filter((n) => n > 100000 && n < 200000);
  check("lost and ambiguous runner batches neither drop nor repeat output on the dashboard", lossy[0] === 100001 && lossy.at(-1) === 101500 && consecutive(lossy), { first: lossy[0], last: lossy.at(-1), count: lossy.length, reports: terminalCalls.n, ambiguous: Math.floor(terminalCalls.n / 7) });

  // A flood faster than any batch: 2 MB at once. The panel may reset to the stored tail, but never shows a gap after it.
  await machine({ kind: "terminal.input", sessionId: opened.sessionId, text: `perl -e 'for $i (1..25000) { printf "line %06d %s\\n", 200000 + $i, join("", map { chr(97 + ($i * $_ * 7919 + $_ * 104729) % 26) } 1..66) } print "FLOOD_DONE\\n"'\r` });
  await until("flood finished on the dashboard", () => /FLOOD_DONE\r?\n/.test(live.state.screen), 120);
  const flood = lineNumbers(live.state.screen).filter((n) => n > 200000);
  check("after a flood the dashboard ends on the latest output, contiguous", flood.at(-1) === 225000 && consecutive(flood), { first: flood[0], last: flood.at(-1), count: flood.length, resets: live.state.resets });

  // A dashboard opened now (or after reconnecting) gets the stored tail: bounded, contiguous, starting on a line.
  const late = panel();
  const second = new BackendClient(BASE, { key: KEY, fetch: viewerFetch("late") });
  const lateStop = second.subscribe("machines:state", { key: KEY, conversationId: chat }, () => late.apply(second.snapshot("machines:state", { key: KEY, conversationId: chat }).value));
  await until("late dashboard has the state", () => /FLOOD_DONE/.test(late.state.screen), 30);
  const lateLines = lineNumbers(late.state.screen);
  const stored = rt.store.all("terminalSessions")[0];
  check("a newly opened dashboard gets a bounded, contiguous tail", stored.output.length <= 131_072 && consecutive(lateLines) && lateLines.at(-1) === 225000, { storedChars: stored.output.length, firstLine: lateLines[0], startsOnLine: /^line \d{6}/.test(late.state.screen) });

  // Exit is recorded, with no further output needed.
  await machine({ kind: "terminal.close", sessionId: opened.sessionId });
  await until("terminal exited", () => rt.store.all("terminalSessions")[0]?.status === "exited", 30);
  check("closing the terminal records its exit", true);
  lateStop(); second.close(); unsubscribe(); dashboard.close();
  report.received = received;
} catch (error) {
  exitCode = 1;
  report.error = String(error instanceof Error ? error.stack : error);
  report.runnerLog = runnerLog.slice(-4000);
  console.error(error);
} finally {
  save();
  runner?.kill("SIGTERM");
  await sleep(1500);
  if (runner && runner.exitCode === null) runner.kill("SIGKILL");
  await rt.stop();
  server.stop(true);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(exitCode || (Object.values(report.checks).every((c: any) => c === true || c?.pass) ? 0 : 1));
}
