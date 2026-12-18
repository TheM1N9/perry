/**
 * What Perry's dashboard process (next-server, which also runs the backend) holds and spends, from start to a
 * scripted session to ten minutes of idle, read from /proc (issue #401). See README.md.
 *   pnpm build && bun artifacts/slim-dashboard/run.ts <label>
 *   bun artifacts/slim-dashboard/run.ts --compare <before-label> <after-label>
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { DASHBOARD_ENV, DASHBOARD_NODE_FLAGS } from "../../scripts/lib";

const RESULTS = join(REPO, "artifacts", "slim-dashboard", "results");
const argv = process.argv.slice(2);

type Stats = { p50: number; p99: number; max: number };
type Run = {
  label: string; ranAt: string; commit: string; buildId: string; uncommitted: boolean; node: string; cores: number; loadAverage: string;
  config: { idleSeconds: number; chats: number; messagesPerChat: number; brainLines: number; libraryFiles: number };
  start: { firstResponseMs: number; firstDashboardMs: number; backendReadyMs: number | null; warm?: { firstResponseMs: number; firstDashboardMs: number; backendReadyMs: number | null } };
  load: { rssMB: Stats; anonMB: Stats; peakHwmMB: number; seconds: number; steps: Record<string, number>; cpuSeconds: number; apiMs: Stats };
  idle: { rssMB: Stats; anonMB: Stats; settledRssMB?: Stats; settledAnonMB?: Stats; cpuPercent: Stats; cpuSecondsTotal: number; samples: number; endHeapUsedMB: number | null; endHwmMB: number; series: { rssMB: number[]; anonMB: number[] } };
  tree: { pids: number; idleRssMB: Stats };
  rollup: Record<string, number>;
  natives: string[];
};

// --- Compare ---------------------------------------------------------------------------------------------------

if (argv[0] === "--compare") {
  const [a, b] = argv.slice(1, 3).map((label) => JSON.parse(readFileSync(join(RESULTS, `${label}.json`), "utf8")) as Run);
  // From each second's reading, so results written before settledRssMB existed compare too.
  const settled = (run: Run) => run.idle.settledRssMB ?? stats(run.idle.series.rssMB.slice(60));
  const delta = (x: number, y: number) => `${y - x >= 0 ? "+" : ""}${Math.round(((y - x) / (x || 1)) * 100)}%`;
  const rows: Array<[string, number, number]> = [
    ["Idle RSS p50 (MB)", a.idle.rssMB.p50, b.idle.rssMB.p50], ["Idle RSS p99 (MB)", a.idle.rssMB.p99, b.idle.rssMB.p99], ["Idle RSS max (MB)", a.idle.rssMB.max, b.idle.rssMB.max],
    ["Idle from 60 s, RSS p99 (MB)", settled(a).p99, settled(b).p99], ["Idle from 60 s, RSS max (MB)", settled(a).max, settled(b).max],
    ["Idle RssAnon p50 (MB)", a.idle.anonMB.p50, b.idle.anonMB.p50], ["Idle RssAnon p99 (MB)", a.idle.anonMB.p99, b.idle.anonMB.p99], ["Idle RssAnon max (MB)", a.idle.anonMB.max, b.idle.anonMB.max],
    ["Idle CPU p50 (%)", a.idle.cpuPercent.p50, b.idle.cpuPercent.p50], ["Idle CPU p99 (%)", a.idle.cpuPercent.p99, b.idle.cpuPercent.p99], ["Idle CPU max (%)", a.idle.cpuPercent.max, b.idle.cpuPercent.max],
    ["Idle CPU-seconds in 10 min", a.idle.cpuSecondsTotal, b.idle.cpuSecondsTotal],
    ["Load CPU-seconds", a.load.cpuSeconds, b.load.cpuSeconds], ["API call p50 (ms)", a.load.apiMs?.p50, b.load.apiMs?.p50], ["API call p99 (ms)", a.load.apiMs?.p99, b.load.apiMs?.p99], ["API call max (ms)", a.load.apiMs?.max, b.load.apiMs?.max],
    ["Load RSS p99 (MB)", a.load.rssMB.p99, b.load.rssMB.p99], ["Load RSS max (MB)", a.load.rssMB.max, b.load.rssMB.max], ["Peak RSS, VmHWM (MB)", a.load.peakHwmMB, b.load.peakHwmMB],
    ["V8 heap used at end of idle (MB)", a.idle.endHeapUsedMB ?? NaN, b.idle.endHeapUsedMB ?? NaN],
    ["First response after start (ms)", a.start.firstResponseMs, b.start.firstResponseMs], ["First dashboard page (ms)", a.start.firstDashboardMs, b.start.firstDashboardMs],
    ["Backend ready (ms)", a.start.backendReadyMs ?? NaN, b.start.backendReadyMs ?? NaN],
    ["Restart: first dashboard page (ms)", a.start.warm?.firstDashboardMs ?? NaN, b.start.warm?.firstDashboardMs ?? NaN],
    ["Restart: backend ready (ms)", a.start.warm?.backendReadyMs ?? NaN, b.start.warm?.backendReadyMs ?? NaN],
  ];
  console.log(`| next-server | ${a.label} | ${b.label} | Δ |\n|---|---:|---:|---:|`);
  for (const [name, x, y] of rows) console.log(`| ${name} | ${x} | ${y} | ${Number.isFinite(x) && Number.isFinite(y) ? delta(x, y) : ""} |`);
  process.exit(0);
}

// --- Measure ---------------------------------------------------------------------------------------------------

const LABEL = (argv[0] ?? "run").replace(/[^\w.-]/g, "_");
const IDLE_SECONDS = Number(process.env.SLIM_IDLE_SECONDS) || 600;
const CHATS = 20, MESSAGES = 80, BRAIN_LINES = 400, LIBRARY_FILES = 300;
if (!existsSync(join(REPO, ".next", "BUILD_ID"))) throw new Error("no production build: run pnpm build first");
mkdirSync(RESULTS, { recursive: true });
process.env.PERRY_E2E_BROWSER ??= readdirSync(join(process.env.HOME!, ".cache", "ms-playwright")).filter((name) => /^chromium-\d+$/.test(name)).map((name) => join(process.env.HOME!, ".cache", "ms-playwright", name, "chrome-linux64", "chrome")).find(existsSync);

/** The Node that runs the dashboard: `perry run` takes the first one on PATH that is new enough; SLIM_NODE picks another. */
const NODE = process.env.SLIM_NODE ?? "node";
const TICK = Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout.trim()) || 100;
const kB = (status: string, field: string) => Number(status.match(new RegExp(`^${field}:\\s+(\\d+)`, "m"))?.[1] ?? 0);
const MB = (kb: number) => Math.round(kb / 1024);
const read = (pid: number) => {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  // utime and stime are fields 14 and 15; the name in field 2 may hold spaces, so count from its closing parenthesis.
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { rss: kB(status, "VmRSS"), anon: kB(status, "RssAnon"), hwm: kB(status, "VmHWM"), cpuTicks: Number(fields[11]) + Number(fields[12]), at: performance.now() };
};
const descendants = (pid: number): number[] => {
  const kids = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
  return kids.flatMap((kid) => [kid, ...descendants(kid)]);
};
function stats(values: number[]): Stats {
  const sorted = [...values].sort((x, y) => x - y);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? NaN;
  const round = (x: number) => Math.round(x * 10) / 10;
  return { p50: round(at(0.5)), p99: round(at(0.99)), max: round(sorted.at(-1) ?? NaN) };
}

// The runner's world: only the fake Grok agent (as artifacts/render-census), no real engine, a home of its own.
const world = mkdtempSync(join(tmpdir(), "slim-dashboard-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "slim", outDir: join(world, "out"), engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    // The sentence model is left out (issue #734 moves it): a stand-in worker with the same messages, nothing downloaded.
    PERRY_EMBED_WORKER: join(REPO, "artifacts", "slim-dashboard", "embed-stub.mjs"), NODE_OPTIONS: "",
  },
});
const { BASE, KEY, until } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

// The Library's folder, filled before the server starts, so its startup scan finds them.
const files = join(app.home, "files");
for (let i = 0; i < LIBRARY_FILES; i++) {
  const dir = join(files, `project-${i % 12}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `note-${i}.${["md", "txt", "csv", "json"][i % 4]}`), `File ${i}\n${"Some words that were written down. ".repeat(40 + (i % 50))}\n`);
}

// Started as `perry run` starts it (scripts/perry.ts dashboardArgv), not through the harness's own start.
type Server = { proc: ChildProcess; log: string; firstResponseMs: number; firstDashboardMs: number; backendReadyMs: number | null };
async function startServer(): Promise<Server> {
  const startedAt = performance.now();
  const proc = spawn(NODE, [...(process.env.SLIM_NODE_ARGS?.split(" ").filter(Boolean) ?? []), ...DASHBOARD_NODE_FLAGS, join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", new URL(BASE).port, "-H", "127.0.0.1"], {
    cwd: REPO, env: { ...DASHBOARD_ENV, ...process.env, ...envOf(), NODE_ENV: "production" }, stdio: ["ignore", "pipe", "pipe"],
  });
  const started: Server = { proc, log: "", firstResponseMs: 0, firstDashboardMs: 0, backendReadyMs: null };
  servers.push(started);
  const onLog = (chunk: Buffer) => { started.log += chunk; if (started.backendReadyMs === null && started.log.includes("backend ready")) started.backendReadyMs = Math.round(performance.now() - startedAt); };
  proc.stdout!.on("data", onLog);
  proc.stderr!.on("data", onLog);
  // The first answer of any kind, then the first dashboard page.
  for (const deadline = Date.now() + 180_000; !started.firstDashboardMs;) {
    if (proc.exitCode !== null) throw new Error(`the server exited: ${started.log.slice(-2000)}`);
    if (Date.now() > deadline) throw new Error(`no dashboard in three minutes: ${started.log.slice(-2000)}`);
    const response = await fetch(`${BASE}/`, { redirect: "manual" }).catch(() => null);
    if (response) {
      started.firstResponseMs ||= Math.round(performance.now() - startedAt);
      await response.arrayBuffer();
      if (response.status === 200) started.firstDashboardMs = Math.round(performance.now() - startedAt);
    }
    if (!started.firstDashboardMs) await sleep(25);
  }
  await until(() => started.backendReadyMs !== null, "backend ready", 60);
  return started;
}
async function stopServer(started: Server) {
  const { proc } = started;
  if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
  for (let i = 0; i < 40 && proc.exitCode === null && proc.signalCode === null; i++) await sleep(250);
  if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
}
const servers: Server[] = [];
/** The harness's server environment: its PERRY_HOME, port, key and stand-ins, without starting its own server. */
function envOf(): NodeJS.ProcessEnv {
  // The owner's own services and model keys left out, as the harness's own start leaves them (engine-acp/harness.ts).
  const blank = Object.fromEntries(Object.keys(process.env).filter((name) => name.startsWith("CONVEX") || name.startsWith("TELEGRAM") || name === "ELECTRON_RUN_AS_NODE" || /_API_KEY$|_TOKEN$/.test(name)).map((name) => [name, ""]));
  return { ...blank, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "", PERRY_HOME: app.home, PERRY_PORT: new URL(BASE).port, DASHBOARD_KEY: KEY, PERRY_ENGINE: "grok", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "",
    PERRY_EMBED_WORKER: join(REPO, "artifacts", "slim-dashboard", "embed-stub.mjs"), NODE_OPTIONS: "",
    // SLIM_SERVER_<NAME>=value sets <NAME> for the server alone, for trying a variant (SLIM_SERVER_MALLOC_ARENA_MAX=2).
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("SLIM_SERVER_")).map(([name, value]) => [name.slice(12), value])) };
}

let browser: Awaited<ReturnType<typeof app.openBrowser>> | undefined;
/** While the load runs, next-server is read every 100 ms. */
let loading = false;
try {
  // 1. Start, cold: a new home, so nothing is in Node's compile cache yet.
  const cold = await startServer();
  const server = cold.proc;
  const { firstResponseMs, firstDashboardMs, backendReadyMs } = cold;
  const pid = server.pid!;
  console.log(`start   first response ${firstResponseMs} ms, first dashboard page ${firstDashboardMs} ms, backend ready ${backendReadyMs} ms (pid ${pid}: ${readFileSync(`/proc/${pid}/comm`, "utf8").trim()})`);

  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });

  // 2. Data: 20 chats with code and tables, Brain lines, and the Library's files (already on disk).
  const chats: string[] = [];
  for (let c = 0; c < CHATS; c++) {
    const id = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:renameChat", { key: KEY, id, title: `Chat ${c + 1} about the build cache` });
    const { threadId } = await call<{ threadId: string }>("conversations:getById", { id });
    const messages = Array.from({ length: MESSAGES }, (_, i) => i % 2 === 0
      ? { role: "user", content: `Question ${i} in chat ${c}: how would the cache survive a restart?` }
      : { role: "assistant", content: `Answer ${i}.\n\n| key | value |\n|---|---|\n| hash | ${i} |\n\n\`\`\`ts\nconst cache = new Map<string, string>(); // ${i}\n\`\`\`\n\n${"Keep it on disk and key it by hash. ".repeat(8)}` });
    await call("agentStore:saveMessages", { threadId, messages });
    chats.push(id);
  }
  for (let i = 0; i < BRAIN_LINES; i++) await call("memories:add", { text: `Line ${i}: the owner ${["likes tea", "runs on Tuesdays", "keeps a garden", "is vegetarian", "reads history"][i % 5]} (${i}).`, tags: ["seed"], source: "slim-dashboard" });
  await call("library:sync", {});
  // Brain's lines embedded by the stand-in, so the load's search runs on vectors as it would.
  await call("memories:embedMissing", {});

  // 3. Load: the dashboard, 20 chats, a search, the Library; next-server read every 100 ms.
  const loadSamples: Array<ReturnType<typeof read>> = [];
  loading = true;
  // Stops with the load, or when the server is gone; a failed step ends it in the finally below.
  const sampler = (async () => { try { while (loading) { loadSamples.push(read(pid)); await sleep(100); } } catch { loading = false; } })();
  const loadFrom = performance.now();
  const steps: Record<string, number> = {};
  const step = async (name: string, run: () => Promise<unknown>) => { const at = performance.now(); await run(); steps[name] = Math.round(performance.now() - at); console.log(`load    ${name}: ${steps[name]} ms`); };
  const js = <T = unknown>(expression: string, timeoutMs?: number) => browser!.evaluate(expression, timeoutMs) as Promise<T>;
  const goTo = async (path: string, ready: string) => {
    await js(`(() => { const link = document.querySelector(${JSON.stringify(`a[href="${path}"]`)}); if (link) link.click(); else window.next.router.push(${JSON.stringify(path)}); return true; })()`);
    await until(() => js<boolean>(`location.pathname === ${JSON.stringify(path)} && Boolean(${ready})`), `${path} open`, 60);
  };
  const typeInto = async (selector: string, text: string) => {
    await until(() => js<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), selector, 30);
    await js(`(() => { document.querySelector(${JSON.stringify(selector)}).focus(); return true; })()`);
    await browser!.send("Input.insertText", { text });
  };
  await step("dashboard", async () => { browser = await app.openBrowser(); });
  await step("20 chats", async () => {
    for (const id of chats) {
      await goTo(`/chat/${id}`, `document.querySelector('#composer') && !document.querySelector('[data-skeleton]') && document.querySelectorAll('[data-message-id]').length > 0`);
      await sleep(250);
    }
  });
  await step("search", async () => {
    await goTo("/brain", `document.querySelector('input[aria-label="Search Brain"]')`);
    await typeInto('input[aria-label="Search Brain"]', "vegetarian");
    await sleep(1500);
    // Search by meaning as Perry asks it, through the stand-in model.
    await call("memories:recall", { query: "what does the owner eat", limit: 10, everywhere: true });
  });
  await step("library", async () => {
    await goTo("/library", `document.querySelector('input[aria-label="Search the Library"]')`);
    await until(() => js<boolean>(`document.body.innerText.includes('note-')`), "Library files listed", 60);
    await typeInto('input[aria-label="Search the Library"]', "note-1");
    await sleep(1500);
  });
  // The server's own speed, without the browser: a chat's latest page read 300 times, one after another.
  const latencies: number[] = [];
  await step("300 API calls", async () => {
    for (let i = 0; i < 300; i++) {
      const at = performance.now();
      await call("dashboard:getChatMessages", { key: KEY, id: chats[i % chats.length], paginationOpts: { numItems: 50, cursor: null } });
      latencies.push(performance.now() - at);
    }
  });
  loading = false;
  await sampler;
  const loadSeconds = Math.round((performance.now() - loadFrom) / 100) / 10;
  const peakHwm = read(pid).hwm;
  console.log(`load    ${loadSamples.length} samples in ${loadSeconds}s, max RSS ${MB(Math.max(...loadSamples.map((s) => s.rss)))} MB, VmHWM ${MB(peakHwm)} MB`);

  // 4. Idle: back on the dashboard's home, the page left open (as it is for days), read once a second.
  await goTo("/chat", "document.querySelector('#composer')");
  await sleep(5_000);
  const idleSamples: Array<ReturnType<typeof read>> = [];
  const treeSamples: number[] = [];
  const cpu: number[] = [];
  for (let i = 0; i <= IDLE_SECONDS; i++) {
    const now = read(pid);
    const previous = idleSamples.at(-1);
    if (previous) cpu.push(((now.cpuTicks - previous.cpuTicks) / TICK) / ((now.at - previous.at) / 1000) * 100);
    idleSamples.push(now);
    // The whole tree too (Next's own children, and the stand-in model's process while it is up).
    treeSamples.push(descendants(pid).reduce((sum, kid) => { try { return sum + read(kid).rss; } catch { return sum; } }, now.rss));
    if (i % 60 === 0) console.log(`idle    ${i}s RSS ${MB(now.rss)} MB anon ${MB(now.anon)} MB`);
    await sleep(Math.max(0, 1000 - (performance.now() - now.at)));
  }
  const heap = await call<{ heapUsed?: number }>("installation:memory", {}).catch(() => null);
  const rollup = Object.fromEntries(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").split("\n").flatMap((line) => {
    const match = line.match(/^(\w+):\s+(\d+) kB/);
    return match ? [[match[1], MB(Number(match[2]))]] : [];
  }));
  // Native libraries mapped into the process: what is resident besides JavaScript.
  const natives = [...new Set(readFileSync(`/proc/${pid}/maps`, "utf8").split("\n").map((line) => line.split(/\s+/)[5] ?? "").filter((path) => /\.node$|node_modules.*\.so/.test(path)).map((path) => path.replace(REPO, ".")))].sort();

  const endHwm = read(pid).hwm;
  const treePids = 1 + descendants(pid).length;
  // 5. Start again on the same home, as after a restart: warm compile cache, the data already there.
  browser?.close();
  browser = undefined;
  await stopServer(cold);
  const warm = await startServer();
  console.log(`restart first response ${warm.firstResponseMs} ms, first dashboard page ${warm.firstDashboardMs} ms, backend ready ${warm.backendReadyMs} ms`);
  await stopServer(warm);

  const run: Run = {
    label: LABEL, ranAt: new Date().toISOString(), commit: spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim(),
    // The build measured, which need not be HEAD's: a run of an older build swapped into .next, or uncommitted changes.
    buildId: readFileSync(join(REPO, ".next", "BUILD_ID"), "utf8").trim(),
    uncommitted: spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: REPO, encoding: "utf8" }).stdout.trim() !== "",
    node: spawnSync(NODE, ["--version"], { encoding: "utf8" }).stdout.trim(), cores: Number(spawnSync("nproc", { encoding: "utf8" }).stdout.trim()), loadAverage: readFileSync("/proc/loadavg", "utf8").split(" ").slice(0, 3).join(" "),
    config: { idleSeconds: IDLE_SECONDS, chats: CHATS, messagesPerChat: MESSAGES, brainLines: BRAIN_LINES, libraryFiles: LIBRARY_FILES },
    start: { firstResponseMs, firstDashboardMs, backendReadyMs, warm: { firstResponseMs: warm.firstResponseMs, firstDashboardMs: warm.firstDashboardMs, backendReadyMs: warm.backendReadyMs } },
    load: { rssMB: stats(loadSamples.map((s) => s.rss / 1024)), anonMB: stats(loadSamples.map((s) => s.anon / 1024)), peakHwmMB: MB(peakHwm), seconds: loadSeconds, steps,
      cpuSeconds: Math.round(((loadSamples.at(-1)!.cpuTicks - loadSamples[0]!.cpuTicks) / TICK) * 100) / 100, apiMs: stats(latencies) },
    idle: {
      rssMB: stats(idleSamples.map((s) => s.rss / 1024)), anonMB: stats(idleSamples.map((s) => s.anon / 1024)), cpuPercent: stats(cpu),
      // The same from a minute in: the whole window holds what the load left until V8's memory reducer returns it.
      settledRssMB: stats(idleSamples.slice(60).map((s) => s.rss / 1024)), settledAnonMB: stats(idleSamples.slice(60).map((s) => s.anon / 1024)),
      cpuSecondsTotal: Math.round(((idleSamples.at(-1)!.cpuTicks - idleSamples[0]!.cpuTicks) / TICK) * 100) / 100, samples: idleSamples.length,
      endHeapUsedMB: heap?.heapUsed ? MB(heap.heapUsed / 1024) : null, endHwmMB: MB(endHwm),
      // One reading a second, to see when memory comes back (or does not).
      series: { rssMB: idleSamples.map((s) => MB(s.rss)), anonMB: idleSamples.map((s) => MB(s.anon)) },
    },
    tree: { pids: treePids, idleRssMB: stats(treeSamples.map((kb) => kb / 1024)) },
    rollup, natives,
  };
  writeFileSync(join(RESULTS, `${LABEL}.json`), `${JSON.stringify(run, null, 2)}\n`);
  console.log(JSON.stringify({ start: run.start, load: run.load, idle: run.idle, tree: run.tree }, null, 2));
  console.log(`wrote ${join(RESULTS, `${LABEL}.json`)}`);
} catch (error) {
  console.error(error);
  console.error(servers.at(-1)?.log.slice(-3000));
  process.exitCode = 1;
} finally {
  loading = false;
  browser?.close();
  for (const started of servers) await stopServer(started);
  await app.finish();
  rmSync(world, { recursive: true, force: true });
}
