/**
 * How fast and how heavy the desktop app and the dashboard it shows are: see README.md.
 *   bun artifacts/perf-desktop/run.ts <outDir>
 * Prints each number as it is measured and writes them all to <outDir>/result.json.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { desktopApps, openRoom, type DesktopApp } from "../desktop-app/room";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: bun artifacts/perf-desktop/run.ts <outDir>");
if (process.platform !== "linux") throw new Error("Linux only: it reads /proc and needs Xvfb (see README.md).");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the benchmark in one without.");
mkdirSync(outDir, { recursive: true });

const num = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const CHATS = num("PERF_CHATS", 5000);
const MESSAGES = num("PERF_MESSAGES", 2000);
const REPLY_CHARS = num("PERF_REPLY_CHARS", 100_000);
const IDLE_S = num("PERF_IDLE_S", 60);
const SOAK_MIN = num("PERF_SOAK_MIN", 0);
const STARTS = num("PERF_STARTS", 3);
const UPDATES = 20;

const result: Record<string, unknown> = { ranAt: new Date().toISOString(), config: { CHATS, MESSAGES, REPLY_CHARS, IDLE_S, SOAK_MIN, STARTS } };
const record = (name: string, value: unknown) => {
  result[name] = value;
  console.log(`${name}: ${JSON.stringify(value)}`);
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
};
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// --- /proc: every process of the app, what it is, its memory, CPU and wakeups ---------------

const TICK_MS = 10; // USER_HZ is 100 on Linux.
const read = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
function descendants(root: number): number[] {
  const parents = new Map<number, number[]>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const stat = read(`/proc/${name}/stat`);
    const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    if (!parents.has(ppid)) parents.set(ppid, []);
    parents.get(ppid)!.push(Number(name));
  }
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...(parents.get(out[i]) ?? []));
  return out.filter((pid) => existsSync(`/proc/${pid}`));
}
type Sample = { pid: number; kind: string; cpuMs: number; switches: number; rssKb: number; pssKb: number };
function sampleProcess(pid: number, names: Map<number, string>): Sample {
  const cmd = read(`/proc/${pid}/cmdline`).split("\0");
  const type = cmd.find((arg) => arg.startsWith("--type="))?.slice(7);
  const utility = cmd.find((arg) => arg.startsWith("--utility-sub-type="))?.slice(19).split(".").at(-2);
  const kind = names.get(pid) ?? (type ? (type === "utility" && utility ? `utility:${utility}` : type) : "main");
  const fields = read(`/proc/${pid}/stat`).split(") ")[1]?.split(" ") ?? [];
  const cpuMs = (Number(fields[11]) + Number(fields[12])) * TICK_MS;
  let switches = 0;
  for (const task of (() => { try { return readdirSync(`/proc/${pid}/task`); } catch { return []; } })()) {
    const status = read(`/proc/${pid}/task/${task}/status`);
    switches += Number(/voluntary_ctxt_switches:\s+(\d+)/.exec(status)?.[1] ?? 0) + Number(/nonvoluntary_ctxt_switches:\s+(\d+)/.exec(status)?.[1] ?? 0);
  }
  const rssKb = Number(/VmRSS:\s+(\d+)/.exec(read(`/proc/${pid}/status`))?.[1] ?? 0);
  const pssKb = Number(/Pss:\s+(\d+)/.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0);
  return { pid, kind, cpuMs, switches, rssKb, pssKb };
}

// --- The room, Perry, and the data ---------------------------------------------------------

const desktopRoom = await openRoom();
const { room, helpers } = desktopRoom;
const app = await perry({
  name: "perf-desktop", outDir, engine: "grok",
  env: {
    PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
  },
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
});
const { KEY, BASE } = app;
const PORT = new URL(BASE).port;
writeFileSync(ENV_FILE, `# written by artifacts/perf-desktop/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
const { launch, running } = desktopApps(desktopRoom, app, outDir);
let desktop: DesktopApp | null = null;

/** A CDP session on the dashboard's page in the app's window, through the app's DevTools port. */
async function pageSession(devtools: number) {
  let target: { webSocketDebuggerUrl: string } | undefined;
  await app.until(async () => {
    const list = await (await fetch(`http://127.0.0.1:${devtools}/json/list`)).json() as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
    return Boolean(target = list.find((item) => item.type === "page" && item.url.startsWith(BASE) && !item.url.startsWith(`${BASE}/pet`)));
  }, "the dashboard's page target", 30);
  const socket = new WebSocket(target!.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  let last = 0;
  const waiting = new Map<number, (message: any) => void>();
  const listeners: Array<(message: any) => void> = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); } else for (const listener of listeners) listener(message);
  };
  const send = <T = any>(method: string, params: object = {}) => new Promise<T>((done, fail) => {
    const id = ++last;
    waiting.set(id, (message) => message.error ? fail(new Error(`${method}: ${message.error.message}`)) : done(message.result));
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async <T = any>(expression: string): Promise<T> => {
    const answer = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
    return answer.result.value as T;
  };
  const metrics = async () => Object.fromEntries((await send<{ metrics: Array<{ name: string; value: number }> }>("Performance.getMetrics")).metrics.map((m) => [m.name, m.value])) as Record<string, number>;
  /** Response bytes (as sent, compressed) and the calls made, by backend function, while `run` runs. */
  const network = () => {
    const calls = new Map<string, string>();
    const byFunction: Record<string, { calls: number; bytes: number }> = {};
    let bytes = 0;
    const listener = (message: any) => {
      if (message.method === "Network.requestWillBeSent") {
        const body = message.params.request.postData as string | undefined;
        const path = body ? /"path":"([^"]+)"/.exec(body)?.[1] : undefined;
        calls.set(message.params.requestId, path ?? new URL(message.params.request.url).pathname);
      }
      if (message.method === "Network.loadingFinished") {
        const name = calls.get(message.params.requestId) ?? "?";
        bytes += message.params.encodedDataLength;
        byFunction[name] ??= { calls: 0, bytes: 0 };
        byFunction[name].calls += 1;
        byFunction[name].bytes += message.params.encodedDataLength;
      }
    };
    listeners.push(listener);
    return { stop: () => { listeners.splice(listeners.indexOf(listener), 1); return { bytes, byFunction }; } };
  };
  await send("Performance.enable", { timeDomain: "threadTicks" });
  await send("Network.enable", { maxPostDataSize: 4096 });
  await send("Page.enable");
  // The page's own timers, frames and long tasks, counted from the start of every document.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_PROBE });
  return { send, evaluate, metrics, network, close: () => socket.close() };
}
const PAGE_PROBE = `(() => {
  const probe = window.__perf = { timeouts: 0, intervals: 0, frames: 0, longTasks: 0, longest: 0, longTotal: 0, firstRow: 0, firstMessage: 0 };
  const wrap = (name, key) => { const real = window[name]; window[name] = function (fn, ...rest) { return real.call(this, typeof fn === "function" ? function (...args) { probe[key]++; return fn.apply(this, args); } : fn, ...rest); }; };
  wrap("setTimeout", "timeouts"); wrap("setInterval", "intervals");
  const raf = window.requestAnimationFrame; window.requestAnimationFrame = function (fn) { return raf.call(this, (t) => { probe.frames++; fn(t); }); };
  try { new PerformanceObserver((list) => { for (const e of list.getEntries()) { probe.longTasks++; probe.longTotal += e.duration; probe.longest = Math.max(probe.longest, e.duration); } }).observe({ type: "longtask", buffered: true }); } catch {}
  const seen = () => {
    if (!probe.firstRow && document.querySelector('[aria-label="Chats"] li')) probe.firstRow = performance.now();
    if (!probe.firstMessage && document.querySelector('[data-role="assistant"], [data-role="user"]')) probe.firstMessage = performance.now();
    if (probe.firstRow && probe.firstMessage) observer.disconnect();
  };
  const observer = new MutationObserver(seen);
  document.addEventListener("DOMContentLoaded", () => { observer.observe(document.body, { childList: true, subtree: true }); seen(); });
})();`;
type Page = Awaited<ReturnType<typeof pageSession>>;

/** CPU and wakeups of the app's processes over `seconds`, with the main process's own callbacks by kind. */
async function idle(seconds: number, page: Page | null) {
  const d = desktop!;
  const names = await windowsByPid();
  // Each callback the main process runs, keyed by what it is (a timer by its interval).
  await d.main(`const hooks = process.getBuiltinModule("node:async_hooks"); globalThis.__perfCounts = {};
    globalThis.__perfHook?.disable();
    globalThis.__perfHook = hooks.createHook({ before() { const r = hooks.executionAsyncResource(); const name = r?.constructor?.name ?? "?";
      const key = name === "Timeout" ? "timer " + r._idleTimeout + "ms" : name; globalThis.__perfCounts[key] = (globalThis.__perfCounts[key] ?? 0) + 1; } }).enable(); return true;`);
  const pids = descendants(d.child.pid!);
  const before = new Map(pids.map((pid) => [pid, sampleProcess(pid, names)]));
  const pageBefore = page ? await page.evaluate<Record<string, number>>(`({ ...window.__perf })`) : null;
  const metricsBefore = page ? await page.metrics() : null;
  await sleep(seconds * 1000);
  const callbacks = await d.main<Record<string, number>>(`globalThis.__perfHook.disable(); return globalThis.__perfCounts;`);
  const resources = await d.main<string[]>(`return process.getActiveResourcesInfo();`);
  const perMinute = 60 / seconds;
  const processes = descendants(d.child.pid!).filter((pid) => before.has(pid)).map((pid) => {
    const now = sampleProcess(pid, names);
    const was = before.get(pid)!;
    return { kind: now.kind, cpuPercent: round((now.cpuMs - was.cpuMs) / (seconds * 10), 2), wakeupsPerMin: Math.round((now.switches - was.switches) * perMinute), rssMb: round(now.rssKb / 1024), pssMb: round(now.pssKb / 1024) };
  });
  const total = processes.reduce((sum, p) => ({ cpuPercent: round(sum.cpuPercent + p.cpuPercent, 2), wakeupsPerMin: sum.wakeupsPerMin + p.wakeupsPerMin }), { cpuPercent: 0, wakeupsPerMin: 0 });
  const pageAfter = page ? await page.evaluate<Record<string, number>>(`({ ...window.__perf })`) : null;
  const metricsAfter = page ? await page.metrics() : null;
  return {
    total, processes,
    mainCallbacksPerMin: Object.fromEntries(Object.entries(callbacks).map(([key, count]) => [key, Math.round(count * perMinute)]).filter(([, count]) => Number(count) > 0)),
    mainActiveResources: resources.reduce<Record<string, number>>((counts, name) => ({ ...counts, [name]: (counts[name] ?? 0) + 1 }), {}),
    page: page && pageBefore && pageAfter && metricsBefore && metricsAfter ? {
      timeoutsPerMin: Math.round((pageAfter.timeouts - pageBefore.timeouts) * perMinute),
      intervalsPerMin: Math.round((pageAfter.intervals - pageBefore.intervals) * perMinute),
      framesPerMin: Math.round((pageAfter.frames - pageBefore.frames) * perMinute),
      mainThreadMsPerMin: round((metricsAfter.TaskDuration - metricsBefore.TaskDuration) * 1000 * perMinute),
    } : null,
  };
}

/** Which renderer is which window: the dashboard, the pet, the circle he is dropped on, a notice. */
async function windowsByPid() {
  const list = await desktop!.main<Array<{ pid: number; title: string; url: string }>>(`return electron.webContents.getAllWebContents().map((w) => ({ pid: w.getOSProcessId(), title: w.getTitle(), url: w.getURL() }));`);
  const names = new Map<number, string>();
  for (const item of list) {
    const what = item.url.startsWith(`${BASE}/pet`) ? "renderer:pet" : item.url.startsWith(BASE) || item.url.startsWith("file:") ? "renderer:dashboard" : item.url.startsWith("data:") ? "renderer:pet-dismiss" : `renderer:${item.title || "other"}`;
    names.set(item.pid, names.has(item.pid) ? `${names.get(item.pid)}+${what}` : what);
  }
  return names;
}
async function memory() {
  const names = await windowsByPid();
  const processes = descendants(desktop!.child.pid!).map((pid) => sampleProcess(pid, names)).map((p) => ({ kind: p.kind, rssMb: round(p.rssKb / 1024), pssMb: round(p.pssKb / 1024) }));
  return { totalPssMb: round(processes.reduce((sum, p) => sum + p.pssMb, 0)), totalRssMb: round(processes.reduce((sum, p) => sum + p.rssMb, 0)), processes };
}

/** Wait until `test` holds in the page, polling fast; the time it took, in ms. */
async function pageUntil(page: Page, test: string, what: string, seconds = 60) {
  const started = performance.now();
  for (const until = Date.now() + seconds * 1000; Date.now() < until; await sleep(20)) {
    if (await page.evaluate<boolean>(`Boolean(${test})`).catch(() => false)) return performance.now() - started;
  }
  throw new Error(`timed out: ${what}`);
}
const quiet = async (page: Page, ms = 600) => {
  // The backend client batches refetches for 250 ms; then the page settles.
  let last = -1;
  for (let i = 0; i < 50; i++) {
    const now = (await page.metrics()).TaskDuration;
    if (now === last) return;
    last = now;
    await sleep(ms);
  }
};
async function navigate(page: Page, route: string) {
  await page.send("Page.navigate", { url: `${BASE}${route}` });
  await pageUntil(page, `document.readyState === "complete" && location.pathname === ${JSON.stringify(route.split("?")[0])}`, `the page ${route}`);
}
/** The renderer's main-thread time and the bytes it received for one round of `run`, waiting until `done` holds. */
async function cost(page: Page, run: () => Promise<unknown>, done: string, what: string) {
  await quiet(page);
  const net = page.network();
  const before = await page.metrics();
  const started = performance.now();
  await run();
  await pageUntil(page, done, what);
  const latencyMs = performance.now() - started;
  await quiet(page);
  const after = await page.metrics();
  const { bytes, byFunction } = net.stop();
  return { latencyMs, mainThreadMs: (after.TaskDuration - before.TaskDuration) * 1000, scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000, layoutMs: (after.LayoutDuration + after.RecalcStyleDuration - before.LayoutDuration - before.RecalcStyleDuration) * 1000, bytes, byFunction };
}
const mainCpu = () => sampleProcess(desktop!.child.pid!, new Map()).cpuMs;

// --- Data ------------------------------------------------------------------------------------

const createChats = async (count: number) => {
  const ids: string[] = [];
  for (let start = 0; start < count; start += 25) {
    ids.push(...await Promise.all(Array.from({ length: Math.min(25, count - start) }, () => app.call<string>("dashboard:createChat", { key: KEY }))));
  }
  return ids;
};
const markdown = (index: number) => index % 2 === 0
  ? `Question ${index}: how would you change the build so the cache survives a restart?`
  : `Here is answer ${index}.\n\n- First, keep the **cache** on disk.\n- Then key it by \`hash\`.\n\n\`\`\`ts\nconst cache = new Map<string, string>();\n\`\`\`\n\nThat keeps it ${"fast and small. ".repeat(6)}`;
async function seedMessages(chat: string, count: number) {
  const { threadId } = await app.call<{ threadId: string }>("conversations:getById", { id: chat });
  for (let start = 0; start < count; start += 200) {
    const messages = Array.from({ length: Math.min(200, count - start) }, (_, i) => ({ role: (start + i) % 2 === 0 ? "user" : "assistant", content: markdown(start + i) }));
    await app.call("agentStore:saveMessages", { threadId, messages });
  }
}
/** A long reply as Markdown: paragraphs, lists, tables and code, one line per streamed chunk. */
function longReply(chars: number) {
  const blocks = [
    (i: number) => `## Part ${i}\n\nThe ${"quick brown fox jumps over the lazy dog and ".repeat(3)}keeps going, with **bold**, _emphasis_ and \`code\`.\n`,
    (i: number) => `- item ${i} one with some words in it\n- item ${i} two with [a link](https://example.com/${i})\n- item ${i} three\n`,
    (i: number) => `\`\`\`ts\nfunction part${i}(input: string) {\n  return input.split("\\n").map((line) => line.trim()).join(" ");\n}\n\`\`\`\n`,
    (i: number) => `| name | value |\n| --- | --- |\n| part | ${i} |\n| size | ${i * 3} |\n`,
  ];
  let text = "";
  for (let i = 0; text.length < chars; i++) text += `${blocks[i % blocks.length](i)}\n`;
  return text.slice(0, chars);
}

// --- The run ---------------------------------------------------------------------------------

let page: Page | null = null;
try {
  app.start("server");
  await app.until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "production server", 120);
  app.start("runner");
  await app.until(async () => (await app.computers()).some((computer) => computer.online && computer.engines.some((engine) => engine.kind === "grok" && engine.signedIn)), "the runner with the fake Grok", 120);
  const [small] = await createChats(1);

  // Start to window shown and dashboard usable, a cold start then warm ones; one chat in the list.
  const starts: Array<Record<string, number>> = [];
  for (let i = 0; i < STARTS; i++) {
    const spawned = Date.now();
    desktop = await launch();
    const ready = Date.now();
    const visible = await (async () => { for (;;) { const state = await desktop.state(); if (state?.visible) return Date.now(); await sleep(20); } })();
    let usable = 0;
    for (const until = Date.now() + 60_000; Date.now() < until; await sleep(20)) {
      if (await desktop.signedIn().catch(() => false) && await desktop.page<boolean>(`Boolean(document.querySelector('[aria-label="Chats"] li'))`).catch(() => false)) { usable = Date.now(); break; }
    }
    if (!usable) throw new Error("the dashboard never became usable");
    const timing = await desktop.page<{ origin: number; fcp: number; dcl: number; load: number }>(`(() => { const nav = performance.getEntriesByType("navigation")[0]; return { origin: performance.timeOrigin, fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0, dcl: nav?.domContentLoadedEventEnd ?? 0, load: nav?.loadEventEnd ?? 0 }; })()`);
    const created = await desktop.main<number>(`return process.getCreationTime();`);
    starts.push({ processUpMs: created - spawned, appReadyMs: ready - spawned, windowShownMs: visible - spawned, dashboardRequestedMs: Math.round(timing.origin - spawned), firstPaintMs: Math.round(timing.origin + timing.fcp - spawned), usableMs: usable - spawned });
    if (i < STARTS - 1) { await desktop.quit(); desktop = null; await sleep(1000); }
  }
  record("startup", { runs: starts, median: Object.fromEntries(Object.keys(starts[0]).map((key) => [key, median(starts.map((run) => run[key]))])) });

  const devtools = Number(await desktop!.main<string>(`return electron.app.commandLine.getSwitchValue("remote-debugging-port");`));
  page = await pageSession(devtools);
  await navigate(page, `/chat/${small}`);
  await pageUntil(page, `document.querySelector('[aria-label="Chats"] li')`, "the chat list");
  await quiet(page, 1000);

  // Idle: the window open on a chat; then the window closed, to the tray; then with the pet on.
  record("memoryWindowOpen", await memory());
  record("idleWindowOpen", await idle(IDLE_S, page));
  page.close();
  page = null;
  await desktop!.close();
  await app.until(async () => (await desktop!.state()) === null, "the window closed");
  await sleep(3000);
  record("memoryWindowClosed", await memory());
  record("idleWindowClosed", await idle(IDLE_S, null));
  await desktop!.click("Desktop pet");
  await app.until(async () => (await windowsByPid()).size >= 2 && [...(await windowsByPid()).values()].some((name) => name.includes("pet")), "the pet's window", 60);
  await sleep(5000);
  record("memoryPetOn", await memory());
  record("idlePetOn", await idle(IDLE_S, null));
  await desktop!.click("Desktop pet");
  await sleep(2000);

  // The dashboard's JS, page by page, loaded cold.
  await desktop!.click("Open Perry");
  await app.until(async () => Boolean((await desktop!.state())?.visible), "the window again");
  await app.until(() => desktop!.signedIn(), "signed in again", 60);
  page = await pageSession(devtools);
  await page.send("Network.setCacheDisabled", { cacheDisabled: true });
  const routes = ["/chat", `/chat/${small}`, "/board", "/todos", "/live", "/meetings", "/library", "/brain", "/apps/connectors", "/settings/general", "/projects"];
  const scripts: Record<string, { files: string[]; transfer: number; decoded: number }> = {};
  for (const route of routes) {
    await navigate(page, route);
    await quiet(page, 800);
    scripts[route] = await page.evaluate(`(() => { const all = performance.getEntriesByType("resource").filter((e) => e.initiatorType === "script" || /\\.js(\\?|$)/.test(e.name));
      return { files: all.map((e) => new URL(e.name).pathname), transfer: all.reduce((s, e) => s + e.transferSize, 0), decoded: all.reduce((s, e) => s + e.decodedBodySize, 0) }; })()`);
  }
  const shared = Object.values(scripts).map((s) => new Set(s.files)).reduce((a, b) => new Set([...a].filter((file) => b.has(file))));
  record("javascript", {
    sharedFiles: shared.size,
    perRoute: Object.fromEntries(Object.entries(scripts).map(([route, s]) => [route, { files: s.files.length, transferKb: round(s.transfer / 1024), decodedKb: round(s.decoded / 1024) }])),
  });
  await page.send("Network.setCacheDisabled", { cacheDisabled: false });

  // The sidebar: what one change to a chat costs the page, and the app's tray, at 1, 100 and CHATS chats.
  const sidebar: Record<string, unknown> = {};
  let have = 1;
  // The newest chat is renamed, so its row is among the first shown however many there are.
  let newest = small;
  for (const target of [1, 100, CHATS]) {
    if (target > have) { newest = (await createChats(target - have)).at(-1)!; have = target; }
    await navigate(page, "/chat");
    const rendered = await pageUntil(page, `document.querySelector('[aria-label="Chats"] li')`, "the chat list", 120);
    const firstRow = await page.evaluate<number>(`window.__perf.firstRow`);
    const list = await (async () => { const t = performance.now(); const body = JSON.stringify(await app.call("dashboard:listChats", { key: KEY })); return { ms: round(performance.now() - t), kb: round(body.length / 1024) }; })();
    const rounds: Array<Awaited<ReturnType<typeof cost>>> = [];
    const cpuBefore = mainCpu();
    for (let i = 0; i < UPDATES; i++) {
      const title = `Renamed ${target}-${i}`;
      rounds.push(await cost(page, () => app.call("dashboard:renameChat", { key: KEY, id: newest, title }), `[...document.querySelectorAll('[aria-label="Chats"] li, [aria-label="Pinned"] li')].some((li) => li.textContent.includes(${JSON.stringify(title)}))`, "the renamed chat"));
    }
    const appCpu = mainCpu() - cpuBefore;
    sidebar[String(target)] = {
      firstRowMs: round(firstRow), shownAfterMs: round(rendered), listChats: list,
      perUpdate: { latencyMs: round(median(rounds.map((r) => r.latencyMs))), mainThreadMs: round(median(rounds.map((r) => r.mainThreadMs))), scriptMs: round(median(rounds.map((r) => r.scriptMs))), kb: round(median(rounds.map((r) => r.bytes)) / 1024), calls: rounds[0].byFunction },
      appMainProcessCpuMsPerUpdate: round(appCpu / UPDATES),
      domNodes: (await page.metrics()).Nodes,
    };
    record("sidebar", sidebar);
  }

  // A chat of MESSAGES messages: opened, then every page of it loaded, then a new message at that size.
  const [big] = await createChats(1);
  await seedMessages(big, MESSAGES);
  await navigate(page, `/chat/${big}`);
  const opened = await pageUntil(page, `document.querySelectorAll('[data-role]').length >= 20`, "the long chat's messages", 120);
  const thread: Record<string, unknown> = { firstMessageMs: round(await page.evaluate<number>(`window.__perf.firstMessage`)), openedMs: round(opened) };
  const loadAll = { pages: 0, ms: 0, mainThreadMs: 0, kb: 0 };
  const earlier = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Load earlier messages")`;
  for (;;) {
    if (!await page.evaluate<boolean>(`Boolean(${earlier})`)) {
      await sleep(1500);
      if (!await page.evaluate<boolean>(`Boolean(${earlier})`)) break;
    }
    const before = await page.evaluate<number>(`document.querySelectorAll('[data-role]').length`);
    const round_ = await cost(page, () => page!.evaluate(`${earlier}.click()`), `document.querySelectorAll('[data-role]').length > ${before} && !document.body.innerText.includes("Loading earlier messages")`, "an earlier page");
    loadAll.pages++; loadAll.ms += round_.latencyMs; loadAll.mainThreadMs += round_.mainThreadMs; loadAll.kb += round_.bytes / 1024;
  }
  const loaded = await page.metrics();
  thread.loadedAll = { ...Object.fromEntries(Object.entries(loadAll).map(([k, v]) => [k, round(v)])), messagesShown: await page.evaluate<number>(`document.querySelectorAll('[data-role]').length`), domNodes: loaded.Nodes, jsHeapMb: round(loaded.JSHeapUsedSize / 1048576) };
  const { threadId } = await app.call<{ threadId: string }>("conversations:getById", { id: big });
  const arrivals: Array<Awaited<ReturnType<typeof cost>>> = [];
  for (let i = 0; i < 5; i++) {
    const text = `A new message ${i} at full length`;
    arrivals.push(await cost(page, () => app.call("agentStore:saveMessages", { threadId, messages: [{ role: "assistant", content: text }] }), `document.body.innerText.includes(${JSON.stringify(text)})`, "the new message"));
  }
  thread.newMessageAtFullLength = { latencyMs: round(median(arrivals.map((r) => r.latencyMs))), mainThreadMs: round(median(arrivals.map((r) => r.mainThreadMs))), kb: round(median(arrivals.map((r) => r.bytes)) / 1024), calls: arrivals[0].byFunction };
  record("thread", thread);

  // A REPLY_CHARS reply streaming into the long chat, opened afresh at its latest page.
  await navigate(page, `/chat/${big}`);
  await pageUntil(page, `document.querySelectorAll('[data-role]').length >= 20`, "the long chat again", 120);
  await quiet(page);
  const reply = longReply(REPLY_CHARS);
  const net = page.network();
  const before = await page.metrics();
  const probeBefore = await page.evaluate<Record<string, number>>(`({ ...window.__perf })`);
  const cpuBefore = mainCpu();
  const started = performance.now();
  await page.evaluate(`window.__perfStream = { shown: 0, updates: 0 }; new MutationObserver(() => { const el = document.querySelector('[data-streaming]'); if (el) { window.__perfStream.updates++; window.__perfStream.shown = Math.max(window.__perfStream.shown, el.textContent.length); } }).observe(document.body, { childList: true, subtree: true, characterData: true }); true`);
  await app.call("dashboard:sendChat", { key: KEY, id: big, text: `SAY ${JSON.stringify(reply)}` });
  const firstToken = await pageUntil(page, `document.querySelector('[data-streaming]')`, "the reply starting", 120);
  // Done when the reply is saved and no longer streaming.
  await pageUntil(page, `!document.querySelector('[data-streaming]') && document.body.innerText.includes(${JSON.stringify(reply.trimEnd().slice(-40).split("\n").at(-1)!.trim())})`, "the reply finishing", 600);
  const streamMs = performance.now() - started;
  await quiet(page);
  const after = await page.metrics();
  const probeAfter = await page.evaluate<Record<string, number>>(`({ ...window.__perf })`);
  const shownUpdates = await page.evaluate<{ shown: number; updates: number }>(`window.__perfStream`);
  const { bytes, byFunction } = net.stop();
  record("streaming", {
    chars: reply.length, firstTokenMs: round(firstToken), totalMs: round(streamMs),
    mainThreadMs: round((after.TaskDuration - before.TaskDuration) * 1000), scriptMs: round((after.ScriptDuration - before.ScriptDuration) * 1000),
    mainThreadPercent: round((after.TaskDuration - before.TaskDuration) * 100_000 / streamMs),
    longTasks: probeAfter.longTasks - probeBefore.longTasks, longestTaskMs: round(Math.max(probeAfter.longest, 0)), longTaskMs: round(probeAfter.longTotal - probeBefore.longTotal),
    domUpdates: shownUpdates.updates, receivedKb: round(bytes / 1024), calls: byFunction,
    appMainProcessCpuMs: mainCpu() - cpuBefore,
  });

  // A long open app: activity every 30 s, memory each minute.
  if (SOAK_MIN > 0) {
    await navigate(page, `/chat/${small}`);
    const samples: Array<Record<string, unknown>> = [];
    const soakStart = Date.now();
    for (let minute = 0; minute <= SOAK_MIN; minute++) {
      const m = await page.metrics();
      const mem = await memory();
      samples.push({ minute, totalPssMb: mem.totalPssMb, main: mem.processes.find((p) => p.kind === "main")?.pssMb, dashboard: mem.processes.filter((p) => p.kind.includes("dashboard")).reduce((s, p) => s + p.pssMb, 0), jsHeapMb: round(m.JSHeapUsedSize / 1048576), domNodes: m.Nodes, listeners: m.JSEventListeners });
      console.log(`soak ${JSON.stringify(samples.at(-1))}`);
      if (minute === SOAK_MIN) break;
      for (let half = 0; half < 2; half++) {
        await app.call("dashboard:renameChat", { key: KEY, id: small, title: `Soak ${minute}-${half}` });
        await app.call("agentStore:saveMessages", { threadId, messages: [{ role: "assistant", content: `soak ${minute}-${half}` }] });
        await sleep(Math.max(0, soakStart + (minute * 60 + (half + 1) * 30) * 1000 - Date.now()));
      }
    }
    record("soak", { samples, growth: { totalPssMb: round(Number(samples.at(-1)!.totalPssMb) - Number(samples[1]?.totalPssMb ?? samples[0].totalPssMb)), jsHeapMb: round(Number(samples.at(-1)!.jsHeapMb) - Number(samples[1]?.jsHeapMb ?? samples[0].jsHeapMb)), domNodes: Number(samples.at(-1)!.domNodes) - Number(samples[1]?.domNodes ?? samples[0].domNodes) } });
  }
  result.passed = true;
} catch (error) {
  result.passed = false;
  result.stoppedAt = String(error instanceof Error ? error.stack ?? error.message : error);
  console.error(result.stoppedAt);
} finally {
  page?.close();
  await desktop?.quit().catch(() => {});
  for (const child of running) child.kill("SIGKILL");
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes("artifacts/perf-desktop/run.ts")) rmSync(ENV_FILE);
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  await app.finish().catch(() => {});
  // finish() writes its own result.json; the numbers are what this run is for.
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  for (const child of helpers.reverse()) child.kill("SIGTERM");
  await sleep(500);
  rmSync(room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(result.passed ? 0 : 1);
}
