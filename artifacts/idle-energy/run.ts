// Failure inventory: README.md. A production Perry (`pnpm build` first) on a temp PERRY_HOME, idle, measured per process.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { perry, sleep, REPO } from "../engine-acp/harness";

/**
 * What an idle Perry costs on macOS: its server (next-server), runner, the sentence model's process and, with --pet,
 * a throwaway desktop pet. Each process's CPU time, idle wakeups (top's IDLEW), RSS and physical footprint over an
 * idle window, the sentence model's process over the whole run, and the change-stream events a connected client gets.
 *
 *   bun artifacts/idle-energy/run.ts <outDir> <label> [--pet] [--idle-s 60] [--settle-s 150] [--watch-s 0]
 *
 * --settle-s: how long after start before the window opens (startup work, the pet coming to rest).
 * --watch-s: after the window, how much longer to keep watching the sentence model's process (whether it ends).
 */
const args = process.argv.slice(2);
const flag = (name: string, fallback: number) => { const at = args.indexOf(name); return at >= 0 ? Number(args[at + 1]) : fallback; };
const positional = args.filter((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
const outDir = resolve(positional[0] ?? "node_modules/.cache/idle-energy");
const label = positional[1] ?? "run";
const withPet = args.includes("--pet");
const IDLE_S = flag("--idle-s", 60);
const SETTLE_S = flag("--settle-s", 150);
const WATCH_S = flag("--watch-s", 0);
// --cpu-prof <dir>: next-server (and any Node process it or the runner starts) writes a V8 CPU profile there when it
// stops; the window's start and end are in the result, to cut the profile to it.
const profileArg = args.includes("--cpu-prof") ? args[args.indexOf("--cpu-prof") + 1] : undefined;
if (args.includes("--cpu-prof") && (!profileArg || profileArg.startsWith("--"))) throw new Error("--cpu-prof needs a directory");
const profileDir = profileArg ? resolve(profileArg) : null;
mkdirSync(outDir, { recursive: true });

const app = await perry({
  name: "idle-energy", outDir: join(outDir, `${label}-harness`), engine: "codex",
  runnerEnv: (home) => ({ CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") }),
  env: { ...(profileDir ? { NODE_OPTIONS: `--cpu-prof --cpu-prof-dir=${JSON.stringify(profileDir)}` } : {}), PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "" },
});
const { BASE, KEY, home, call, until } = app;

// The sentence model, copied from this computer's Perry when it has it, so nothing is downloaded (the copy goes with the temp home).
const MODEL = "onnx-community/embeddinggemma-300m-ONNX";
const cached = join(homedir(), ".perry", "models", MODEL);
if (existsSync(cached)) cpSync(cached, join(home, "models", MODEL), { recursive: true });

type Proc = { pid: number; ppid: number; command: string };
const table = (): Proc[] => spawnSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map((line) => {
  const [, pid, ppid, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)!;
  return { pid: Number(pid), ppid: Number(ppid), command };
});
const tree = (roots: number[], all: Proc[] = table()): Proc[] => {
  const out: Proc[] = [];
  const seen = new Set<number>();
  const walk = (pid: number) => { if (seen.has(pid)) return; seen.add(pid); const me = all.find((p) => p.pid === pid); if (me) out.push(me); for (const child of all.filter((p) => p.ppid === pid)) walk(child.pid); };
  for (const root of roots) walk(root);
  return out;
};
const kindOf = (command: string) =>
  /embed-worker/.test(command) ? "embed-worker"
    : /anywhere-worker/.test(command) ? "anywhere-worker"
      : /next(-server|\/dist\/bin\/next)/.test(command) ? "next-server"
        : /runner\/index\.ts/.test(command) ? "runner"
          : /--type=gpu-process/.test(command) ? "pet:gpu"
            : /--type=renderer/.test(command) ? "pet:renderer"
              : /--type=utility/.test(command) ? `pet:utility(${/--utility-sub-type=([\w.]+)/.exec(command)?.[1] ?? "?"})`
                : /Electron|electron/.test(command) ? "pet:main" : command.split(" ")[0].split("/").at(-1)!;

/** CPU seconds used so far, per pid (ps TIME, [[dd-]hh:]mm:ss.cc). */
const cpuSeconds = (pids: number[]): Map<number, number> => {
  const out = new Map<number, number>();
  if (!pids.length) return out;
  for (const line of spawnSync("ps", ["-o", "pid=,time=", "-p", pids.join(",")], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)) {
    const [pid, time] = line.trim().split(/\s+/);
    const [days, rest] = time.includes("-") ? time.split("-") : ["0", time];
    const parts = rest.split(":").map(Number);
    const seconds = parts.reduce((sum, part) => sum * 60 + part, 0);
    out.set(Number(pid), Number(days) * 86400 + seconds);
  }
  return out;
};
/** Idle wakeups so far (top's IDLEW is a running count) and RSS. */
const wakeups = (pids: number[]): Map<number, number> => {
  const out = new Map<number, number>();
  if (!pids.length) return out;
  const text = spawnSync("top", ["-l", "1", ...pids.flatMap((pid) => ["-pid", String(pid)]), "-stats", "pid,idlew"], { encoding: "utf8" }).stdout;
  for (const line of text.split("\n")) {
    const match = /^(\d+)\s+(\d+)/.exec(line.trim());
    if (match) out.set(Number(match[1]), Number(match[2]));
  }
  return out;
};
const rssMb = (pid: number) => Number(spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim() || 0) / 1024;
/** Physical footprint, what Activity Monitor calls Memory (RSS hides what macOS has compressed). */
const footprintMb = (pid: number): number | null => {
  const text = spawnSync("footprint", [String(pid)], { encoding: "utf8" }).stdout;
  const match = /Footprint:\s+([\d.]+)\s+(KB|MB|GB|B)/.exec(text);
  if (!match) return null;
  return Number(match[1]) * ({ B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>)[match[2]];
};
const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;

// A run that fails part way still stops what it started (Perry, the runner, the pet) and deletes the temp home.
let pet: ChildProcess | null = null;
const failed = async (error: unknown) => {
  console.error(error);
  pet?.kill("SIGTERM");
  await app.finish({ error: String(error) }).catch(() => {});
  process.exit(1);
};
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const started = Date.now();
const since = () => round((Date.now() - started) / 1000, 0);
const server = app.start("server");
await until(async () => (await fetch(`${BASE}/api/backend/http/health`)).ok, "the server", 120);
const runner = app.start("runner");

// Brain lines, so the startup embeds as an owner's does after a day of chats (memories.embedMissing).
const LINES = ["I'm vegetarian", "My sister Asha lives in Pune", "I run on Tuesday and Thursday mornings", "Dentist appointment on the 3rd", "I prefer short replies",
  "The quarterly report is due Friday", "Arjun is my manager", "I'm learning Telugu", "My bike needs a new chain", "Book flights to Delhi for the wedding"];
for (const text of LINES) await call("memories:add", { text, tags: [], source: "idle-energy", kind: "core" }).catch((error) => console.error(String(error)));

if (withPet) {
  // The pet never hears this Mac: its microphone is a second of silence, and its call detector's probe still runs (its
  // cost is part of what is measured) but always says no call, so a call on this Mac does not start the Notetaker.
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "osascript"), [
    "#!/bin/sh",
    // Only the call detector's probe (pet/notice-calls.js) is answered for; any other script runs as it is.
    'for arg in "$@"; do case "$arg" in *AudioObjectGetPropertyData*) /usr/bin/osascript "$@" >/dev/null 2>&1; echo \'{"holders":[],"windows":[]}\'; exit 0;; esac; done',
    'exec /usr/bin/osascript "$@"', "",
  ].join("\n"), { mode: 0o755 });
  const silence = Buffer.alloc(44 + 32_000);
  silence.write("RIFF", 0); silence.writeUInt32LE(36 + 32_000, 4); silence.write("WAVEfmt ", 8); silence.writeUInt32LE(16, 16);
  silence.writeUInt16LE(1, 20); silence.writeUInt16LE(1, 22); silence.writeUInt32LE(16_000, 24); silence.writeUInt32LE(32_000, 28);
  silence.writeUInt16LE(2, 32); silence.writeUInt16LE(16, 34); silence.write("data", 36); silence.writeUInt32LE(32_000, 40);
  writeFileSync(join(home, "silence.wav"), silence);
  const electron = join(REPO, "pet", "node_modules", ".bin", "electron");
  pet = spawn(electron, [join(REPO, "pet")], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, PERRY_HOME: home, PERRY_PORT: new URL(BASE).port, DASHBOARD_KEY: KEY, LANG: "en_US.UTF-8",
      PERRY_PET_FAKE_MIC: join(home, "silence.wav") },
    stdio: ["ignore", "ignore", "pipe"],
  });
  pet.stderr?.on("data", () => {});
}

// A connected client's change stream: how many changes it is told about while nothing happens.
const stream = new AbortController();
const events: Array<{ at: number; tables: string[] }> = [];
void (async () => {
  try {
    const response = await fetch(`${BASE}/api/backend/events`, { headers: { authorization: `Bearer ${KEY}` }, signal: stream.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffered.indexOf("\n\n")) >= 0) {
        const frame = buffered.slice(0, cut);
        buffered = buffered.slice(cut + 2);
        if (frame.startsWith("data: ")) events.push({ at: Date.now(), tables: (JSON.parse(frame.slice(6)) as { tables: string[] }).tables });
      }
    }
  } catch {}
})();

const roots = () => [server.pid!, runner.pid!, ...(pet?.pid ? [pet.pid] : [])];
const embedTimeline: Array<{ s: number; running: boolean; footprintMb?: number | null }> = [];
const watchEmbed = () => {
  const worker = tree(roots()).find((p) => kindOf(p.command) === "embed-worker");
  embedTimeline.push({ s: since(), running: Boolean(worker), ...(worker ? { footprintMb: footprintMb(worker.pid) } : {}) });
};
const watcher = setInterval(watchEmbed, 10_000);

console.log(`settling ${SETTLE_S}s…`);
await sleep(SETTLE_S * 1000);

// The idle window: nothing is asked of Perry; only ps, top and footprint read it.
const loadAverage = () => spawnSync("sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" }).stdout.trim().replace(/[{}]/g, "").trim().split(/\s+/).map(Number);
const loadAtStart = loadAverage();
const before = tree(roots());
const pids = before.map((p) => p.pid);
const cpu0 = cpuSeconds(pids), wake0 = wakeups(pids);
const events0 = events.length;
const windowStart = Date.now();
console.log(`idle window ${IDLE_S}s…`);
// Every process under each of Perry's (server, runner, pet), looked at every 100 ms: its CPU time as last seen. A
// short-lived child (a CLI asked its version, a probe script) is in no row of the table below, so it is counted here by
// command, with the most CPU time ps saw it use (a lower bound: what it used after the last look is missed). Each
// second, each group's CPU over that second, for the tail (p95, p99, max) as well as the mean.
const groups: Record<string, number | undefined> = { server: server.pid, runner: runner.pid, pet: pet?.pid };
const lastCpu = new Map<number, { group: string; seconds: number }>();
const spawned: Record<string, number> = {};
const look = () => {
  const all = table();
  const members = new Map(Object.entries(groups).filter(([, root]) => root).flatMap(([group, root]) => tree([root!], all).map((p) => [p.pid, { group, command: p.command }] as const)));
  for (const [pid, seconds] of cpuSeconds([...members.keys()])) {
    const { group, command } = members.get(pid)!;
    const known = lastCpu.get(pid);
    if (!known && !pids.includes(pid)) {
      const name = command.split(" ").slice(0, 3).map((part) => part.split("/").at(-1)).join(" ").slice(0, 80);
      spawned[name] = (spawned[name] ?? 0) + 1;
    }
    lastCpu.set(pid, { group, seconds: Math.max(known?.seconds ?? 0, seconds) });
  }
};
look();
const startCpu = new Map([...lastCpu].map(([pid, { seconds }]) => [pid, seconds]));
const used = () => {
  const out: Record<string, number> = {};
  for (const [pid, { group, seconds }] of lastCpu) out[group] = (out[group] ?? 0) + seconds - (startCpu.get(pid) ?? 0);
  return out;
};
const perSecond: Array<Record<string, number>> = [];
let previous = used();
let previousAt = performance.now();
let ticks = 0;
const sampler = setInterval(() => {
  look();
  if (++ticks % 10) return;
  // Over the time that actually passed: ten ticks are a second only when nothing delays them.
  const now = used(), at = performance.now(), elapsed = (at - previousAt) / 1000;
  perSecond.push(Object.fromEntries(Object.keys(groups).map((group) => [group, round(((now[group] ?? 0) - (previous[group] ?? 0)) / elapsed * 100, 1)])));
  previous = now;
  previousAt = at;
}, 100);
await sleep(IDLE_S * 1000);
clearInterval(sampler);
const loadAtEnd = loadAverage();
const seconds = (Date.now() - windowStart) / 1000;
const cpu1 = cpuSeconds(pids), wake1 = wakeups(pids);
const windowEvents = events.slice(events0);
const processes = before.filter((p) => cpu1.has(p.pid)).map((p) => ({
  kind: kindOf(p.command), pid: p.pid,
  cpuPct: round(((cpu1.get(p.pid)! - (cpu0.get(p.pid) ?? 0)) / seconds) * 100, 2),
  idleWakeupsPerS: wake0.has(p.pid) && wake1.has(p.pid) ? round((wake1.get(p.pid)! - wake0.get(p.pid)!) / seconds, 2) : null,
  rssMb: round(rssMb(p.pid)), footprintMb: footprintMb(p.pid),
})).filter((p) => !["sh", "zsh", "bash"].includes(p.kind));
const total = used();
const quantile = (values: number[], q: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : 0; };
const cpuByGroup = Object.fromEntries(Object.keys(groups).filter((group) => groups[group]).map((group) => {
  const series = perSecond.map((sample) => sample[group] ?? 0);
  return [group, { meanPct: round((total[group] ?? 0) / seconds * 100, 2), p50: quantile(series, 0.5), p95: quantile(series, 0.95), p99: quantile(series, 0.99), max: Math.max(0, ...series) }];
}));
const gone = before.filter((p) => !cpu1.has(p.pid)).map((p) => kindOf(p.command));

if (WATCH_S > 0) { console.log(`watching ${WATCH_S}s more…`); await sleep(WATCH_S * 1000); }
clearInterval(watcher);
watchEmbed();
stream.abort();

const byTable: Record<string, number> = {};
for (const event of windowEvents) for (const name of event.tables) byTable[name] = (byTable[name] ?? 0) + 1;
const result = {
  label, ranAt: new Date().toISOString(), commit: spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", cwd: REPO }).stdout.trim(),
  settleS: SETTLE_S, idleS: round(seconds, 0), pet: withPet, window: { from: windowStart, to: windowStart + Math.round(seconds * 1000) },
  loadAverage: { start: loadAtStart, end: loadAtEnd },
  cpuByGroup, processes, endedDuringWindow: gone,
  totals: { cpuPct: round(Object.values(cpuByGroup).reduce((sum, group) => sum + group.meanPct, 0), 2), footprintMb: round(processes.reduce((s, p) => s + (p.footprintMb ?? 0), 0)) },
  spawnedDuringWindow: spawned,
  perSecond,
  changeStream: { eventsPerMin: round(windowEvents.length / seconds * 60, 1), byTable },
  embedWorker: embedTimeline,
};

pet?.kill("SIGTERM");
await sleep(1000);
const passed = await app.finish(result);
writeFileSync(join(outDir, `${label}.json`), `${JSON.stringify(result, null, 2)}\n`);
console.log(`\n${label}: ${result.idleS}s idle after ${SETTLE_S}s, load average ${loadAtStart.join(" ")} → ${loadAtEnd.join(" ")}`);
console.table(cpuByGroup);
console.table(processes.map(({ kind, cpuPct, idleWakeupsPerS, rssMb, footprintMb }) => ({ kind, cpuPct, idleWakeupsPerS, rssMb, footprintMb })));
console.log("totals", result.totals, "change stream", result.changeStream, "spawned", spawned);
console.log("sentence model process", embedTimeline.map((e) => `${e.s}s:${e.running ? `${round(e.footprintMb ?? 0, 0)}MB` : "-"}`).join(" "));
process.exit(passed ? 0 : 1);
