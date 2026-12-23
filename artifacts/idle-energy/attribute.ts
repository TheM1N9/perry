// Failure inventory: README.md ("attribute.ts"). A production Perry (`pnpm build` first) on a temp PERRY_HOME and port.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { perry, sleep, REPO } from "../engine-acp/harness";

/**
 * What runs in next-server while Perry is idle, and what it costs: count.cjs loaded into it counts backend calls,
 * change events and timers, with their CPU, over each window; `ps` gives the process's CPU per 10 s for the tail.
 *
 *   bun artifacts/idle-energy/attribute.ts <out.json> [--runner] [--load notify|run] [--settle-s 90] [--idle-s 60]
 *
 * --runner: with the real runner beside it (its check-ins and subscriptions), as an owner's Perry runs.
 * --load: after a first window, 50 chats each get a worker's completion, as #763's end-to-end run did: `notify` with
 *   `perry notify` (every Perry has it), `run` with supervised `perry worker run` workers (#763 on), waited on until all
 *   are delivered and no sweep is scheduled. Then windows right after, and two minutes later.
 * For a before/after, copy this file and count.cjs into the other checkout (built), and alternate the two.
 */
const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
// The flags that take a value; --runner takes none, so the path may follow it.
const VALUED = new Set(["--load", "--settle-s", "--idle-s"]);
const out = resolve(args.find((arg, i) => !arg.startsWith("--") && !VALUED.has(args[i - 1])) ?? "node_modules/.cache/idle-energy/attribute.json");
const load = args.includes("--load") ? flag("--load", "notify") : null;
const SETTLE_S = Number(flag("--settle-s", "90")), IDLE_S = Number(flag("--idle-s", "60"));
mkdirSync(resolve(out, ".."), { recursive: true });
const counted = `${out}.window`;

const app = await perry({
  name: "idle-attribute", outDir: join(resolve(out, ".."), "attribute-harness"), engine: "codex",
  runnerEnv: (home) => ({ CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") }),
  env: { NODE_OPTIONS: `--require ${JSON.stringify(join(REPO, "artifacts/idle-energy/count.cjs"))}`, COUNT_OUT: counted, PERRY_WAKE_DISABLED: "1",
    TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "" },
});
const failed = async (error: unknown) => { console.error(error); await app.finish({ error: String(error) }).catch(() => {}); process.exit(1); };
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const server = app.start("server");
await app.until(async () => (await fetch(`${app.BASE}/api/backend/http/health`)).ok, "the server", 120);
if (args.includes("--runner")) app.start("runner");
// A connected client's change stream, as a dashboard or pet holds one.
const stream = new AbortController();
void fetch(`${app.BASE}/api/backend/events`, { headers: { authorization: `Bearer ${app.KEY}` }, signal: stream.signal })
  .then(async (response) => { const reader = response.body!.getReader(); while (!(await reader.read()).done) { /* drained */ } }).catch(() => {});

const cpuSeconds = (pid: number) => {
  const time = spawnSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  const [days, rest] = time.includes("-") ? time.split("-") : ["0", time];
  return Number(days) * 86400 + rest.split(":").map(Number).reduce((sum, part) => sum * 60 + part, 0);
};
const rssMb = (pid: number) => Number(spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim()) / 1024;
const windows: Record<string, unknown> = {};
async function window(label: string, seconds: number) {
  process.kill(server.pid!, "SIGUSR2");
  const startCpu = cpuSeconds(server.pid!), started = Date.now();
  const per10s: number[] = [];
  let last = startCpu;
  for (let i = 0; i < Math.round(seconds / 10); i++) {
    await sleep(10_000);
    const now = cpuSeconds(server.pid!);
    per10s.push(Math.round((now - last) * 1000) / 100); // % of a core over those 10 s
    last = now;
  }
  rmSync(counted, { force: true });
  process.kill(server.pid!, "SIGUSR2");
  // Written by this window's second signal, not left from the last one.
  await app.until(() => existsSync(counted), "the window's counts", 10);
  const inside = JSON.parse(readFileSync(counted, "utf8"));
  const sorted = [...per10s].sort((a, b) => a - b);
  windows[label] = {
    cpuPct: Math.round((cpuSeconds(server.pid!) - startCpu) / ((Date.now() - started) / 1000) * 10_000) / 100,
    per10sPct: { p50: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) }, rssMb: Math.round(rssMb(server.pid!)),
    ...inside,
  };
  console.log(label, JSON.stringify({ cpuPct: (windows[label] as { cpuPct: number }).cpuPct, processCpuMs: inside.processCpuMs, changes: inside.changes }));
}

await sleep(SETTLE_S * 1000);
await window("idle", IDLE_S);
if (load) {
  const work = join(app.home, "work");
  mkdirSync(work, { recursive: true });
  const env = { ...process.env, PERRY_HOME: app.home, PERRY_PORT: new URL(app.BASE).port, DASHBOARD_KEY: app.KEY };
  // A worker that never started, or a completion Perry never took, would make the windows after it idle for the wrong reason.
  const cli = (argv: string[]) => new Promise<string>((done, fail) => {
    let output = "";
    const child = spawn("bun", [join(REPO, "scripts/perry.ts"), ...argv], { env, cwd: work });
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", fail);
    child.once("exit", (code) => code === 0 ? done(output) : fail(new Error(`perry ${argv[0]} exited ${code}: ${output.slice(-300)}`)));
  });
  const sent = Date.now();
  await Promise.all(Array.from({ length: 50 }, async (_, i) => {
    const chat = await app.call<string>("dashboard:createChat", { key: app.KEY });
    const result = join(work, `result-${i}.md`);
    if (load === "run") await cli(["worker", "run", "--name", `Load ${i}`, "--result", result, "--chat", chat, "--", "sh", "-c", 'sleep 5; echo done > "$1"', "sh", result]);
    else { writeFileSync(result, `result ${i}\n`); await cli(["notify", "--name", `Load ${i}`, "--result", result, "--chat", chat]); }
  }));
  const count = (sql: string) => { const db = new DatabaseSync(join(app.home, "perry.sqlite"), { readOnly: true }); try { return (db.prepare(sql).get() as { n: number }).n; } finally { db.close(); } };
  if (load === "run") {
    // As #763's run did: until every worker is delivered and no sweep is scheduled.
    await app.until(() => count(`select count(*) n from doc_workers where json_extract(doc, '$.state') = 'running'`) === 0
      && count(`select count(*) n from _scheduled where name = 'workers:sweep' and state = 'pending'`) === 0, "workers delivered, sweep chain ended", 300);
  } else await sleep(30_000);
  console.log(`load of 50 settled ${Date.now() - sent} ms after it was sent`);
  await window("afterLoad", IDLE_S);
  await sleep(120_000);
  await window("twoMinutesLater", IDLE_S);
}
stream.abort();
const result = { ranAt: new Date().toISOString(), commit: spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", cwd: REPO }).stdout.trim(),
  runner: args.includes("--runner"), load, settleS: SETTLE_S, windows };
writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);
await app.finish(result);
process.exit(0);
