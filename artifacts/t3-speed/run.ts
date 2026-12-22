/**
 * The tail of the dashboard chat's frame times, long tasks, heap and renders (issue #618). One throwaway Perry (the real
 * runner driving the fake Grok agent), the production dashboard in headless Chrome, a seeded 2,000-message chat with
 * code blocks and tables. See README.md.
 *   bun artifacts/t3-speed/run.ts <outDir> [--label before|after]
 *   bun artifacts/t3-speed/run.ts --compare <a.json> <b.json> [...]
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv.splice(at, 2)[1] : undefined; };
const num = (name: string, fallback: number) => Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback;

type Frames = { frames: number; p50: number; p95: number; p99: number; max: number; over33: number; longTasks: number; longTaskMs: number; longTaskMax: number; loaf: number; loafBlockingMs: number; top: Array<{ script: string; ms: number; count: number }> };
/** Per moment: its longest gap between frames, and its longest long animation frame (LoAF, 0 when none was over 50 ms). */
type Moments = { count: number; p50: number; p99: number; max: number; over50: number; all: number[]; loafOver50: number; loafP99: number; loafMax: number; loaf: number[] };
type Sample = { heapMB: number; nodes: number; listeners: number; rows: number };
type Run = {
  label: string; config: Record<string, number>;
  /** What a reader would see go wrong: each must hold. */
  checks: Record<string, boolean>; notes: Record<string, unknown>;
  open: { ms: number; longTasks: number; longTaskMax: number; rows: number };
  scrollUp: Frames & { seconds: number; pages: number };
  top: Sample;
  scrollDown: Frames & { seconds: number };
  end: Sample;
  stream: Frames & { ticks: number; chunks: number; seconds: number; commitsPerTick: number; rendersPerTick: number; rowRendersPerTick: number; rendersPerChunk: number; scriptMsPerTick: number };
  afterStream: Sample;
  /** Each moment's longest frame: a "Load earlier messages", a step of rows mounted on the way down, a hand-over. */
  moments?: { loadEarlier: Moments; stepDown: Moments; handover: Moments };
};

if (argv[0] === "--compare") {
  const runs = argv.slice(1).map((file) => JSON.parse(readFileSync(resolve(file), "utf8")) as Run);
  const frameRows = (phase: "scrollUp" | "scrollDown" | "stream", name: string) => [
    [`${name}: frame p50 ms`, (r: Run) => r[phase].p50], [`${name}: frame p95 ms`, (r: Run) => r[phase].p95], [`${name}: frame p99 ms`, (r: Run) => r[phase].p99],
    [`${name}: frame max ms`, (r: Run) => r[phase].max], [`${name}: frames over 33 ms`, (r: Run) => r[phase].over33], [`${name}: frames`, (r: Run) => r[phase].frames],
    [`${name}: long tasks (>50 ms)`, (r: Run) => r[phase].longTasks], [`${name}: long task max ms`, (r: Run) => r[phase].longTaskMax], [`${name}: long task total ms`, (r: Run) => r[phase].longTaskMs],
    [`${name}: LoAF blocking ms`, (r: Run) => r[phase].loafBlockingMs],
  ] as Array<[string, (r: Run) => number]>;
  const momentRows = (key: "loadEarlier" | "stepDown" | "handover", name: string) => [
    [`${name}: count`, (r: Run) => r.moments?.[key].count ?? "-"], [`${name}: frame gap p50 ms`, (r: Run) => r.moments?.[key].p50 ?? "-"],
    [`${name}: frame gap p99 ms`, (r: Run) => r.moments?.[key].p99 ?? "-"], [`${name}: frame gap max ms`, (r: Run) => r.moments?.[key].max ?? "-"],
    [`${name}: over 50 ms`, (r: Run) => r.moments?.[key].over50 ?? "-"],
    [`${name}: with a long animation frame (>50 ms)`, (r: Run) => r.moments?.[key].loafOver50 ?? "-"], [`${name}: long animation frame p99 ms`, (r: Run) => r.moments?.[key].loafP99 ?? "-"],
    [`${name}: long animation frame max ms`, (r: Run) => r.moments?.[key].loafMax ?? "-"],
  ] as Array<[string, (r: Run) => number | string]>;
  const rows: Array<[string, (r: Run) => number | string]> = [
    ...momentRows("loadEarlier", "Load earlier"), ...momentRows("stepDown", "step down"), ...momentRows("handover", "hand-over"),
    ["open: ms to rows", (r) => r.open.ms], ["open: long tasks", (r) => r.open.longTasks], ["open: long task max ms", (r) => r.open.longTaskMax],
    ...frameRows("scrollUp", "scroll up 2,000"), ["scroll up: seconds", (r) => r.scrollUp.seconds],
    ["top of chat: rows mounted", (r) => r.top.rows], ["top of chat: DOM nodes", (r) => r.top.nodes], ["top of chat: heap MB", (r) => r.top.heapMB],
    ...frameRows("scrollDown", "scroll down"),
    ["back at end: rows mounted", (r) => r.end.rows], ["back at end: DOM nodes", (r) => r.end.nodes], ["back at end: heap MB", (r) => r.end.heapMB],
    ...frameRows("stream", "stream"),
    ["stream: commits/tick", (r) => r.stream.commitsPerTick], ["stream: renders/tick", (r) => r.stream.rendersPerTick], ["stream: row renders/tick", (r) => r.stream.rowRendersPerTick],
    ["stream: renders/chunk", (r) => r.stream.rendersPerChunk], ["stream: script ms/tick", (r) => r.stream.scriptMsPerTick],
    ["after stream: heap MB", (r) => r.afterStream.heapMB], ["after stream: DOM nodes", (r) => r.afterStream.nodes],
  ];
  console.log(`| | ${runs.map((r) => r.label).join(" | ")} |\n|---|${runs.map(() => "---:").join("|")}|`);
  for (const [name, get] of rows) console.log(`| ${name} | ${runs.map((r) => { try { return String(get(r) ?? "-"); } catch { return "-"; } }).join(" | ")} |`);
  process.exit(0);
}

const LABEL = (flag("--label") ?? "run").replace(/[^\w.-]/g, "_");
const OUT = resolve(argv[0] ?? join(REPO, "node_modules", ".cache", "t3-speed"));
const MESSAGES = num("SPEED_MESSAGES", 2000), REPLY_CHARS = num("SPEED_REPLY_CHARS", 40_000), CHUNK = num("SPEED_CHUNK", 40), WHEEL = num("SPEED_WHEEL_PX", 1000), HANDOVERS = num("SPEED_HANDOVERS", 4);
if (LABEL === "result") throw new Error("--label result is the harness's own file name; pick another label.");
mkdirSync(OUT, { recursive: true });

// The runner's world: only the fake Grok agent, no real engine, a home of its own.
const world = mkdtempSync(join(tmpdir(), "t3-speed-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "t3speed", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
  },
});
const { BASE, KEY, until } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
let browser: Awaited<ReturnType<typeof app.openBrowser>> | undefined;
const js = <T = any>(expression: string, timeoutMs?: number) => browser!.evaluate(expression, timeoutMs) as Promise<T>;

// Installed before the page's own scripts on every load. React calls the DevTools hook in a production build too: a
// commit is one call, a render a function component React ran (PerformedWork), counted as React DevTools does. Frames
// are the gaps between animation frames; long tasks and long animation frames come from the Performance API.
const PROBE = `(() => {
  const census = window.__census = { commits: 0, renders: 0, rowRenders: 0 };
  const isFunction = (tag) => tag === 0 || tag === 11 || tag === 15;
  const count = (root) => {
    const stack = [root];
    while (stack.length) {
      const fiber = stack.pop();
      if (isFunction(fiber.tag) && (!fiber.alternate || (fiber.flags & 1))) {
        census.renders++;
        if (typeof fiber.memoizedProps?.message?.id === "string") census.rowRenders++;
      }
      if (fiber.alternate && fiber.child === fiber.alternate.child) continue;
      for (let child = fiber.child; child; child = child.sibling) stack.push(child);
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject(renderer) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id; },
    onCommitFiberRoot(id, root) { census.commits++; if (window.__phase) count(root.current); },
    onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {}, checkDCE() {},
  };
  const phase = { on: false, frames: [], last: 0, tasks: [], loaf: [] };
  const frame = (time) => { if (phase.on) { if (phase.last) phase.frames.push(time - phase.last); phase.last = time; } requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  new PerformanceObserver((list) => { if (phase.on) for (const entry of list.getEntries()) phase.tasks.push(entry.duration); }).observe({ type: "longtask" });
  new PerformanceObserver((list) => {
    if (!phase.on) return;
    for (const entry of list.getEntries()) phase.loaf.push({ blocking: entry.blockingDuration, scripts: entry.scripts.map((s) => ({ name: (s.invoker || "?") + " " + (s.sourceFunctionName || "") + " " + (s.sourceURL || "").split("/").pop() + ":" + s.sourceCharPosition, ms: s.duration })) });
  }).observe({ type: "long-animation-frame" });
  // The three moments that remain (issue #618, after #765): rows mounted ("Load earlier", a step down) and the live
  // reply handed over to the saved one. Every frame and every such change is logged with its time, so each moment's
  // frames can be read after the fact: the frames ending within MOMENT_MS of it, their longest gap its cost.
  const log = window.__frameLog = [];
  // Long animation frames (over 50 ms, however fast the display runs), by start and length.
  const loafLog = [];
  // With what it was made of: script, then style and layout (from styleAndLayoutStart), and its longest scripts.
  window.__loafLog = loafLog;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) loafLog.push([entry.startTime, entry.duration, Math.round(entry.scripts.reduce((sum, s) => sum + s.duration, 0)),
      Math.round(entry.startTime + entry.duration - (entry.styleAndLayoutStart || entry.startTime + entry.duration)),
      [...entry.scripts].sort((a, b) => b.duration - a.duration).slice(0, 3).map((s) => (s.invoker || '?') + ' ' + Math.round(s.duration)).join(', ')]);
    if (loafLog.length > 20000) loafLog.splice(0, 10000);
  }).observe({ type: "long-animation-frame" });
  const marks = window.__marks = [];
  let lastFrame = 0;
  const logFrame = (time) => { if (lastFrame) { log.push([time, time - lastFrame]); if (log.length > 40000) log.splice(0, 20000); } lastFrame = time; requestAnimationFrame(logFrame); };
  requestAnimationFrame(logFrame);
  const rowIn = (node) => node.nodeType === 1 && (node.matches('[data-message-id]') || node.querySelector('[data-message-id]'));
  const liveIn = (node) => node.nodeType === 1 && (node.matches('[data-live-reply]') || node.querySelector('[data-live-reply]'));
  const watch = () => {
    const root = document.getElementById('content');
    if (!root) return setTimeout(watch, 200);
    new MutationObserver((records) => {
      const at = performance.now();
      let rows = false, live = false;
      for (const record of records) {
        // The live reply's row taken away, or (one row from first word to saved) its live mark taken off; a hand-over
        // only once no live reply is left (a row put back under a new key as the reply starts is not one).
        if (record.type === 'attributes') { if (!record.target.hasAttribute('data-live-reply')) live = true; continue; }
        for (const node of record.addedNodes) if (!rows && rowIn(node)) rows = true;
        for (const node of record.removedNodes) if (!live && liveIn(node)) live = true;
      }
      if (live && document.querySelector('[data-live-reply]')) live = false;
      if (rows) marks.push(['rows', at]);
      if (live) marks.push(['handover', at]);
      if (marks.length > 5000) marks.splice(0, 2500);
    }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-live-reply'] });
  };
  watch();
  /**
   * Each moment of a kind from \`from\` on (marks closer than ms are one): the longest gap between frames ending within ms
   * of it, and the longest long animation frame (over 50 ms) in that time, 0 if there was none.
   */
  window.__moments = (kind, from, ms) => {
    const at = marks.filter(([k, t]) => k === kind && t >= from).map(([, t]) => t);
    const out = [];
    for (const t of at) { if (out.length && t - out.at(-1).at < ms) continue; out.push({ at: t }); }
    const round = (value) => Math.round(value * 10) / 10;
    return out.map(({ at: t }) => { const last = t; return [
      round(Math.max(0, ...log.filter(([end, gap]) => end >= t && end - gap <= last + ms).map(([, gap]) => gap))),
      round(Math.max(0, ...loafLog.filter(([start, length]) => start <= last + ms && start + length >= t).map(([, length]) => length))),
    ]; });
  };
  window.__phase = null;
  window.__start = () => { phase.on = true; phase.frames = []; phase.last = 0; phase.tasks = []; phase.loaf = []; window.__phase = true; census.commits = 0; census.renders = 0; census.rowRenders = 0; };
  window.__stop = () => {
    phase.on = false; window.__phase = null;
    const sorted = [...phase.frames].sort((a, b) => a - b);
    const at = (q) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 10) / 10 : 0;
    const top = {};
    for (const entry of phase.loaf) for (const s of entry.scripts) { top[s.name] ??= { ms: 0, count: 0 }; top[s.name].ms += s.ms; top[s.name].count++; }
    return {
      frames: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: Math.round((sorted.at(-1) ?? 0) * 10) / 10, over33: sorted.filter((d) => d > 33.4).length,
      longTasks: phase.tasks.length, longTaskMs: Math.round(phase.tasks.reduce((a, b) => a + b, 0)), longTaskMax: Math.round(Math.max(0, ...phase.tasks)),
      loaf: phase.loaf.length, loafBlockingMs: Math.round(phase.loaf.reduce((a, e) => a + e.blocking, 0)),
      top: Object.entries(top).sort((a, b) => b[1].ms - a[1].ms).slice(0, 8).map(([script, v]) => ({ script, ms: Math.round(v.ms), count: v.count })),
      commits: census.commits, renders: census.renders, rowRenders: census.rowRenders,
    };
  };
})()`;

const metrics = async () => {
  const { metrics: list } = await browser!.send("Performance.getMetrics") as { metrics: Array<{ name: string; value: number }> };
  const get = (name: string) => list.find((item) => item.name === name)?.value ?? 0;
  return { heap: get("JSHeapUsedSize"), nodes: get("Nodes"), listeners: get("JSEventListeners"), script: get("ScriptDuration") * 1000 };
};
const round = (value: number, digits = 1) => Number(value.toFixed(digits));
/** Nothing in flight, then two collections, then one reading. */
const sample = async (): Promise<Sample> => {
  await sleep(1500);
  await browser!.send("HeapProfiler.collectGarbage");
  await browser!.send("HeapProfiler.collectGarbage");
  const now = await metrics();
  return { heapMB: round(now.heap / 2 ** 20), nodes: now.nodes, listeners: now.listeners, rows: await js<number>(`document.querySelectorAll('[data-message-id]').length`) };
};
type Stopped = Frames & { commits: number; renders: number; rowRenders: number };
const stop = async (): Promise<Stopped> => js<Stopped>(`__stop()`);
/**
 * SPEED_PROFILE=scrollUp|scrollDown|stream|handover: a CPU profile of that phase, its functions by self time printed (readable in
 * a build that keeps names: node node_modules/next/dist/bin/next build --no-mangling).
 */
const PROFILE = process.env.SPEED_PROFILE;
const profileStart = async (phase: string) => {
  if (!PROFILE?.split(",").includes(phase)) return;
  await browser!.send("Profiler.enable");
  await browser!.send("Profiler.setSamplingInterval", { interval: 200 });
  await browser!.send("Profiler.start");
};
const profileStop = async (phase: string) => {
  if (!PROFILE?.split(",").includes(phase)) return;
  const { profile } = await browser!.send("Profiler.stop", {}, 120_000) as { profile: { nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }>; samples: number[]; timeDeltas: number[] } };
  // The whole profile too, for DevTools (Performance > Load profile) or a closer look.
  writeFileSync(join(OUT, `${LABEL}-${phase}.cpuprofile`), JSON.stringify(profile));
  const self = new Map<number, number>();
  profile.samples.forEach((id, index) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[index] ?? 0)));
  const byName = new Map<string, number>();
  for (const node of profile.nodes) {
    const name = `${node.callFrame.functionName || "(anonymous)"} ${node.callFrame.url.split("/").pop()}:${node.callFrame.lineNumber}`;
    byName.set(name, (byName.get(name) ?? 0) + (self.get(node.id) ?? 0));
  }
  console.log(`profile of ${phase}, self ms:`);
  const ranked = [...byName].sort((a, b) => b[1] - a[1]).slice(0, 40);
  for (const [name, us] of ranked) console.log(`  ${(us / 1000).toFixed(0).padStart(7)}  ${name}`);
  // Who the heaviest native and library frames were called from, three frames up.
  const parent = new Map<number, number>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const label = (id?: number) => { const node = id === undefined ? undefined : byId.get(id); return node ? `${node.callFrame.functionName || "(anon)"}:${node.callFrame.lineNumber}` : "-"; };
  for (const [name] of ranked.filter(([name]) => !name.startsWith("(")).slice(0, 4)) {
    const callers = new Map<string, number>();
    for (const node of profile.nodes) {
      if (`${node.callFrame.functionName || "(anonymous)"} ${node.callFrame.url.split("/").pop()}:${node.callFrame.lineNumber}` !== name) continue;
      const chain = [parent.get(node.id)]; for (let i = 0; i < 5; i++) chain.push(parent.get(chain.at(-1)!));
      const key = chain.map(label).join(" < ");
      callers.set(key, (callers.get(key) ?? 0) + (self.get(node.id) ?? 0));
    }
    console.log(`  ${name} from:`);
    for (const [key, us] of [...callers].sort((a, b) => b[1] - a[1]).slice(0, 5)) console.log(`    ${(us / 1000).toFixed(0).padStart(6)}  ${key}`);
  }
};
/**
 * SPEED_TRACE=scrollUp|scrollDown|handover (a comma list): a Chrome trace of that phase, and what the main thread did
 * in its tasks over 50 ms, by trace event (self time): script, style, layout, paint and the rest.
 */
const TRACE = process.env.SPEED_TRACE?.split(",") ?? [];
let traceEvents: Array<{ name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: { name?: string } }> = [];
let traceOff: (() => void) | undefined;
const traceStart = async (phase: string) => {
  if (!TRACE.includes(phase)) return;
  traceEvents = [];
  traceOff = browser!.on("Tracing.dataCollected", (params: { value: typeof traceEvents }) => { traceEvents.push(...params.value); });
  await browser!.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] }, transferMode: "ReportEvents" });
};
const traceStop = async (phase: string) => {
  if (!TRACE.includes(phase)) return;
  const complete = new Promise<void>((done) => { const off = browser!.on("Tracing.tracingComplete", () => { off(); done(); }); });
  await browser!.send("Tracing.end");
  await complete;
  traceOff?.();
  // The page's main thread: of the renderers' main threads, the one that ran the most.
  const busy = (thread: typeof traceEvents[number]) => traceEvents.reduce((sum, task) => sum + (task.pid === thread.pid && task.tid === thread.tid && task.name === "RunTask" ? task.dur ?? 0 : 0), 0);
  const main = traceEvents.filter((event) => event.name === "thread_name" && event.args?.name === "CrRendererMain").sort((a, b) => busy(b) - busy(a))[0];
  if (!main) { console.log(`trace of ${phase}: no main thread found`); return; }
  const spans = traceEvents.filter((event) => event.ph === "X" && event.pid === main.pid && event.tid === main.tid && event.dur !== undefined).sort((a, b) => a.ts - b.ts || b.dur! - a.dur!);
  const long = spans.filter((event) => event.name === "RunTask" && event.dur! > 50_000);
  const self = new Map<string, number>();
  let total = 0;
  for (const task of long) {
    total += task.dur!;
    const inside = spans.filter((event) => event.ts >= task.ts && event.ts + event.dur! <= task.ts + task.dur!);
    // Self time: each event's duration less its direct children's.
    const stack: Array<{ event: typeof inside[number]; child: number }> = [];
    const close = (until: number) => {
      while (stack.length && stack.at(-1)!.event.ts + stack.at(-1)!.event.dur! <= until) {
        const { event, child } = stack.pop()!;
        self.set(event.name, (self.get(event.name) ?? 0) + event.dur! - child);
        if (stack.length) stack.at(-1)!.child += event.dur!;
      }
    };
    for (const event of inside) { close(event.ts); stack.push({ event, child: 0 }); }
    close(Infinity);
  }
  console.log(`trace of ${phase}: ${long.length} tasks over 50 ms, ${Math.round(total / 1000)} ms; self ms by event:`);
  for (const [name, us] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 16)) console.log(`  ${(us / 1000).toFixed(0).padStart(7)}  ${(100 * us / total).toFixed(0).padStart(3)}%  ${name}`);
  // The longest tasks, each with what ran in it (script by function) and its longest style recalculation, and what
  // forced that one.
  const label = (event: typeof spans[number]) => {
    const data = (event.args as { data?: { functionName?: string; url?: string; lineNumber?: number; elementCount?: number } } | undefined)?.data;
    return `${event.name}${data?.functionName ? `(${data.functionName})` : ""}${data?.url ? `@${data.url.split("/").pop()}:${data.lineNumber}` : ""}${data?.elementCount ? `[${data.elementCount} elements]` : ""} ${Math.round(event.dur! / 1000)}`;
  };
  for (const task of [...long].sort((a, b) => b.dur! - a.dur!).slice(0, 6)) {
    const inside = spans.filter((event) => event.ts >= task.ts && event.ts + event.dur! <= task.ts + task.dur! && event !== task);
    const style = inside.filter((event) => event.name === "UpdateLayoutTree" || event.name === "Document::recalcStyle").sort((a, b) => b.dur! - a.dur!)[0];
    const around = style ? inside.filter((event) => event.ts <= style.ts && event.ts + event.dur! >= style.ts + style.dur! && event !== style).map(label).join(" > ") : "";
    console.log(`  task ${Math.round(task.dur! / 1000)} ms: ${inside.filter((event) => ["FunctionCall", "TimerFire", "FireAnimationFrame", "EventDispatch", "FireIdleCallback", "RunMicrotasks"].includes(event.name)).sort((a, b) => b.dur! - a.dur!).slice(0, 4).map(label).join(", ")}`);
    if (style) console.log(`    longest style ${label(style)} in ${around.slice(0, 400)}`);
  }
};
/** SPEED_SHOTS=<dir>: screenshots of the chat at the top, part way down, and at the end after the reply. */
const SHOTS = process.env.SPEED_SHOTS ? resolve(process.env.SPEED_SHOTS) : undefined;
const shot = async (name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const { data } = await browser!.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(SHOTS, `${LABEL}-${name}.png`), Buffer.from(data, "base64"));
};
const MOMENT_MS = 300;
const moments = async (kind: string, from: number): Promise<Moments> => {
  const both = await js<Array<[number, number]>>(`__moments(${JSON.stringify(kind)}, ${Number(from)}, ${MOMENT_MS})`);
  const all = both.map(([frame]) => frame), loaf = both.map(([, frame]) => frame);
  const quantile = (values: number[], q: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0; };
  return { count: all.length, p50: quantile(all, 0.5), p99: quantile(all, 0.99), max: Math.max(0, ...all), over50: all.filter((ms) => ms > 50).length, all,
    loafOver50: loaf.filter((ms) => ms > 50).length, loafP99: quantile(loaf, 0.99), loafMax: Math.max(0, ...loaf), loaf };
};
const now = () => js<number>(`performance.now()`);
const frames = ({ commits: _c, renders: _r, rowRenders: _w, ...rest }: Stopped): Frames => rest;

/** The wheel over the middle of the transcript, as a reader's mouse does it (synthetic, inside this headless Chrome). */
const wheel = (deltaY: number) => browser!.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 640, y: 380, deltaX: 0, deltaY });
// `first`: the number of the message at the top of the view (each seeded message says its own), to see the view jump.
const scrollState = () => js<{ top: number; bottom: number; loading: boolean; button: boolean; rows: number; first: number }>(`(() => {
  const s = document.getElementById('content');
  const top = s.getBoundingClientRect().top;
  const row = [...s.querySelectorAll('[data-message-id]')].find((r) => r.getBoundingClientRect().bottom > top + 1);
  const first = Number(/(?:Question|answer) (\\d+)/.exec(row?.textContent ?? '')?.[1] ?? -1);
  return { first, top: s.scrollTop, bottom: s.scrollHeight - s.clientHeight - s.scrollTop, loading: document.body.innerText.includes('Loading earlier messages'),
    button: [...document.querySelectorAll('button')].some((b) => b.innerText.includes('Load earlier messages')), rows: document.querySelectorAll('[data-message-id]').length };
})()`);

const KEYS: Record<string, { code: string; keyCode: number }> = { Enter: { code: "Enter", keyCode: 13 }, Backspace: { code: "Backspace", keyCode: 8 } };
const press = async (key: string) => {
  const { code, keyCode } = KEYS[key]!;
  await browser!.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, ...(key === "Enter" ? { text: "\r" } : {}) });
  await browser!.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode });
};
const type = async (text: string) => {
  await until(() => js<boolean>(`Boolean(document.querySelector('#composer[contenteditable="true"]'))`), "the composer", 30);
  await js(`(() => { const box = document.querySelector('#composer'); box.focus(); const range = document.createRange(); range.selectNodeContents(box); getSelection().removeAllRanges(); getSelection().addRange(range); return true; })()`);
  await press("Backspace");
  await browser!.send("Input.insertText", { text });
};
const opened = async (id: string) => await js<string>(`location.pathname`) === `/chat/${id}` && js<boolean>(`Boolean(document.querySelector('#composer')) && !document.querySelector('[data-skeleton]') && document.querySelectorAll('[data-message-id]').length > 0`);

/** Replies of the kinds a long working chat has: prose, lists, code of a few sizes and languages, tables. */
const reply = (index: number) => {
  const parts = [`Here is answer ${index}. ${"It keeps the cache on disk and keys it by hash, so a restart finds it warm. ".repeat(1 + (index % 4))}`];
  if (index % 3 === 0) parts.push(`\`\`\`ts\n${Array.from({ length: 8 + (index % 24) }, (_, line) => `const value${line} = await load(${JSON.stringify(`key-${index}-${line}`)}, { retries: ${line % 5}, timeout: ${line * 250} });`).join("\n")}\n\`\`\``);
  if (index % 5 === 0) parts.push(`| File | Lines | Change | Owner |\n| --- | ---: | --- | --- |\n${Array.from({ length: 4 + (index % 8) }, (_, row) => `| src/module-${row}.ts | ${row * 37 + index} | ${row % 2 ? "renamed the cache key" : "added a retry"} | team ${row % 3} |`).join("\n")}`);
  if (index % 7 === 0) parts.push(`\`\`\`python\n${Array.from({ length: 6 + (index % 10) }, (_, line) => `def step_${line}(state):\n    return {**state, "count": state["count"] + ${line}}`).join("\n")}\n\`\`\``);
  if (index % 4 === 1) parts.push(`- First, keep the **cache** on disk.\n- Then key it by \`hash\`.\n- Finally, evict by age.\n\n1. Build\n2. Restart\n3. Check it is warm`);
  if (index % 11 === 0) parts.push(`\`\`\`bash\npnpm build && node scripts/warm.js --cache ./cache-${index}\nls -la ./cache-${index} | head\n\`\`\``);
  return parts.join("\n\n");
};
const seed = async (title: string, count: number) => {
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id, title });
  const { threadId } = await call<{ threadId: string }>("conversations:getById", { id });
  const messages = Array.from({ length: count }, (_, index) => index % 2 === 0
    ? { role: "user", content: index % 10 === 0 ? `Question ${index}: here is the log\n\n\`\`\`\nerror: cache miss for key-${index}\n  at load (cache.ts:42)\n\`\`\`\n\nWhy?` : `Question ${index}: how would you change the build so the cache survives a restart?` }
    : { role: "assistant", content: reply(index) });
  for (let from = 0; from < count; from += 200) await call("agentStore:saveMessages", { threadId, messages: messages.slice(from, from + 200) });
  return id;
};

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });
  const long = await seed("Long chat", MESSAGES);

  browser = await app.openBrowser();
  await browser.send("Performance.enable", { timeDomain: "threadTicks" });
  await browser.send("HeapProfiler.enable");
  await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE });

  // 1. The long chat opened with a full page load (the probe in place), timed to its first rows.
  await browser.send("Page.navigate", { url: `${BASE}/chat/${long}` });
  await until(() => js<boolean>(`typeof __start === "function"`), "the probe", 30);
  await js(`__start(), window.__opened = performance.now(), true`);
  await until(() => opened(long), "the long chat", 60);
  const openStats = await stop();
  const open = { ms: Math.round(await js<number>(`performance.now()`) - 0), longTasks: openStats.longTasks, longTaskMax: openStats.longTaskMax, rows: await js<number>(`document.querySelectorAll('[data-message-id]').length`) };
  open.ms = Math.round(await js<number>(`performance.getEntriesByType('navigation')[0] ? performance.now() - performance.getEntriesByType('navigation')[0].startTime : performance.now()`));
  console.log(`open    ${open.rows} rows, ${open.longTasks} long tasks (max ${open.longTaskMax} ms)`);
  await sleep(2500);

  // 2. Wheel up through the whole chat, as a reader does: up to the top, "Load earlier messages", on until none are left.
  let pages = 0;
  const upFrom = Date.now();
  // A jump: the message at the top of the view moving the wrong way (down the chat while scrolling up, or up it while
  // scrolling down) by more than one row.
  let upJumps = 0, upFirst = Infinity, upLeast = Infinity, readMoved = 0;
  const upAt = await now();
  await js(`__start(), true`);
  await profileStart("scrollUp");
  await traceStart("scrollUp");
  for (let quiet = 0, guard = 0; ; guard++) {
    if (guard > 40_000) throw new Error("scrolling up never reached the start of the chat");
    const state = await scrollState();
    if (state.loading) { await sleep(50); continue; }
    if (state.first >= 0) {
      if (state.first > upFirst + 1) { upJumps++; console.log(`  jump up: ${upFirst} -> ${state.first}`); }
      upFirst = state.first; upLeast = Math.min(upLeast, state.first);
    }
    if (state.top > 2) { await wheel(-WHEEL); continue; }
    if (state.button) {
      quiet = 0; pages++;
      if (pages % 5 === 0) console.log(`  up: page ${pages}, ${state.rows} rows, ${Math.round((Date.now() - upFrom) / 1000)}s`);
      // The row being read (the first in view) before the click, and where it is 60 ms on, the first steps above it in.
      const read = await js<{ id: string; top: number } | null>(`(() => { const s = document.getElementById('content'), top = s.getBoundingClientRect().top;
        const row = [...s.querySelectorAll('[data-message-id]')].find((r) => r.getBoundingClientRect().bottom > top + 1);
        return row ? { id: row.dataset.messageId, top: row.getBoundingClientRect().top - top } : null; })()`);
      await js(`[...document.querySelectorAll('button')].find((b) => b.innerText.includes('Load earlier messages')).click(), true`);
      await sleep(60);
      // Read in the same pause the loop always had, so the timing of what is measured does not change.
      if (read) {
        const moved = await js<number | null>(`(() => { const s = document.getElementById('content'), row = s.querySelector('[data-message-id="${read.id.replace(/[^\w-]/g, "")}"]');
          return row ? row.getBoundingClientRect().top - s.getBoundingClientRect().top : null; })()`);
        if (moved === null || Math.abs(moved - read.top) > 2) { readMoved++; console.log(`  the row read moved on Load earlier: ${read.top} -> ${moved}`); }
      }
      continue;
    }
    if (++quiet >= 3) break;
    await sleep(300);
  }
  const up = await stop();
  await profileStop("scrollUp");
  await traceStop("scrollUp");
  await sleep(MOMENT_MS + 100);
  const loadEarlier = await moments("rows", upAt);
  if (process.env.SPEED_DEBUG) console.log((await js<string[]>(`__loafLog.filter(([start]) => start >= ${Number(upAt)}).map(([start, length, script, layout, top]) => Math.round(length) + ' ms: script ' + script + ', style+layout ' + layout + ' | ' + top)`)).join("\n"));
  const scrollUp = { ...frames(up), seconds: round((Date.now() - upFrom) / 1000), pages };
  const top = await sample();
  await shot("1-top");
  console.log(`up      ${scrollUp.seconds}s, ${pages} pages: p50 ${up.p50} p99 ${up.p99} max ${up.max} ms, ${up.longTasks} long tasks (max ${up.longTaskMax} ms)`);
  console.log(`top     rows ${top.rows}  nodes ${top.nodes}  heap ${top.heapMB} MB`);

  // 3. Wheel back down to the end, which has the chat follow its end again.
  const downFrom = Date.now();
  const downAt = await now();
  await js(`__start(), true`);
  await profileStart("scrollDown");
  await traceStart("scrollDown");
  let downJumps = 0, downFirst = -1, mostRows = 0, downRounds = 0;
  for (let guard = 0; ; guard++) {
    if (guard > 40_000) throw new Error("scrolling down never reached the end of the chat");
    const state = await scrollState();
    mostRows = Math.max(mostRows, state.rows);
    if (state.first >= 0) {
      if (state.first < downFirst - 1) { downJumps++; console.log(`  jump down: ${downFirst} -> ${state.first}`); }
      downFirst = state.first;
    }
    if (state.bottom <= 2) { if (++downRounds >= 3) break; await sleep(300); continue; }
    if (guard === 200) await shot("2-part-way-down");
    downRounds = 0;
    await wheel(WHEEL);
  }
  const down = await stop();
  await profileStop("scrollDown");
  await traceStop("scrollDown");
  await sleep(MOMENT_MS + 100);
  const stepDown = await moments("rows", downAt);
  const jumpButton = () => js<boolean>(`[...document.querySelectorAll('button')].some((b) => b.innerText.includes('Jump to latest'))`);
  const scrollDown = { ...frames(down), seconds: round((Date.now() - downFrom) / 1000) };
  await sleep(1500);
  if (process.env.SPEED_DEBUG) {
    await js(`(() => { const s = document.getElementById('content'); window.__log = []; s.addEventListener('wheel', (e) => __log.push('wheel ' + e.deltaY + ' top ' + Math.round(s.scrollTop)), { passive: true }); s.addEventListener('scroll', () => __log.push('scroll ' + Math.round(s.scrollTop) + ' bottom ' + Math.round(s.scrollHeight - s.clientHeight - s.scrollTop))); const o = s.scrollTo.bind(s); s.scrollTo = (...a) => { __log.push('scrollTo ' + JSON.stringify(a)); return o(...a); }; return true; })()`);
    for (let i = 0; i < 3; i++) await wheel(-WHEEL);
    await sleep(500);
    for (let i = 0; i < 6; i++) { await wheel(WHEEL); await sleep(100); }
    await sleep(1000);
    console.log((await js<string[]>(`__log`)).join("\n"), "\njump button:", await jumpButton());
  }
  const end = await sample();
  const endFollows = !await jumpButton();
  console.log(`down    ${scrollDown.seconds}s: p50 ${down.p50} p99 ${down.p99} max ${down.max} ms, ${down.longTasks} long tasks (max ${down.longTaskMax} ms)`);
  console.log(`end     rows ${end.rows}  nodes ${end.nodes}  heap ${end.heapMB} MB`);

  // 4. A long reply streamed in, the reader following its end. A tick is a change to the live reply's words.
  await js(`(() => {
    window.__tick = 0;
    new MutationObserver((records) => {
      const words = document.querySelector('[data-live-reply] [data-cite-text]:not([data-commentary])');
      if (words && records.some((record) => words.contains(record.target))) __tick++;
    }).observe(document.getElementById("content"), { subtree: true, childList: true, characterData: true });
    return true;
  })()`);
  await type(`MARKDOWN ${REPLY_CHARS} ${CHUNK}`);
  const before = await metrics();
  const streamAt = await now();
  await js(`__start(), window.__tick = 0, window.__at = performance.now(), true`);
  await profileStart("stream");
  await press("Enter");
  let seenLive = false;
  let lastTicks = 0, lastScript = before.script, lastAt = 0;
  for (const deadline = Date.now() + 360_000; ;) {
    const live = await js<boolean>(`Boolean(document.querySelector('[data-live-reply]'))`, 60_000);
    if (live) {
      seenLive = true;
      ({ ticks: lastTicks, at: lastAt } = await js<{ ticks: number; at: number }>(`({ ticks: __tick, at: performance.now() - __at })`));
      lastScript = (await metrics()).script;
    }
    if (seenLive && !live) break;
    if (Date.now() > deadline) throw new Error("the reply never finished streaming");
    await sleep(400);
  }
  const streamed = await stop();
  await profileStop("stream");
  if (lastTicks < 20) throw new Error(`only ${lastTicks} streamed ticks were seen`);
  const chunks = Math.ceil(REPLY_CHARS / CHUNK);
  const stream = {
    ...frames(streamed), ticks: lastTicks, chunks, seconds: round(lastAt / 1000),
    commitsPerTick: round(streamed.commits / lastTicks, 2), rendersPerTick: round(streamed.renders / lastTicks, 1), rowRendersPerTick: round(streamed.rowRenders / lastTicks, 2),
    rendersPerChunk: round(streamed.renders / chunks, 2), scriptMsPerTick: round((lastScript - before.script) / lastTicks, 2),
  };
  const streamFollowed = await js<boolean>(`(() => { const s = document.getElementById('content'); return s.scrollHeight - s.clientHeight - s.scrollTop <= 2; })()`) && !await jumpButton();
  const afterStream = await sample();
  await shot("3-end-after-reply");
  // More hand-overs, each of a reply as long and streamed as fast: no faster than the page reveals it (use-typewriter.ts),
  // as a model writes, so what is handed over is what the reader has seen.
  const kept: boolean[] = [];
  await profileStart("handover");
  await traceStart("handover");
  for (let round = 0; round < HANDOVERS; round++) {
    await type(`MARKDOWN ${REPLY_CHARS} ${CHUNK}`);
    await press("Enter");
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-live-reply][data-streaming], [data-live-reply] [data-streaming]')?.querySelector('pre, [data-slot=code-block]'))`), "a reply streaming code", 120);
    await js(`(() => { window.__liveRow = document.querySelector('[data-live-reply]'); window.__liveCode = window.__liveRow.querySelector('pre, [data-slot=code-block]'); return true; })()`);
    await until(() => js<boolean>(`!document.querySelector('[data-live-reply]')`), "the reply saved", 120);
    kept.push(await js<boolean>(`window.__liveRow.isConnected && window.__liveRow.closest('[data-message-id]') !== null && window.__liveCode.isConnected`));
    await sleep(MOMENT_MS + 600);
  }
  await profileStop("handover");

  // Perry's own pictures in a reply still being written (#764): one collage while it streams, not a tile each, and a
  // picture opened in the viewer stays open when the reply is saved. Then the row the reply was written in is the row
  // it is saved in (the same element, its code blocks with it), checked on the last hand-over above too.
  const pictures = ["cheer", "detective", "failed"].map((name) => `![${name}](${BASE}/perry/${name}.webp)`).join("\n\n");
  const filler = Array.from({ length: 90 }, (_, line) => `Line ${line} of the words after the pictures, so the reply is still being written while one is open.`).join("\n\n");
  await type(`SAY ${JSON.stringify(`Here are the three slides.\n\n${pictures}\n\n${filler}`)}`);
  await press("Enter");
  await until(() => js<boolean>(`document.querySelectorAll('[data-live-reply] [data-media-run] img').length === 3`), "the three pictures streaming", 120);
  const streamingRuns = await js<number>(`document.querySelectorAll('[data-live-reply] [data-media-run]').length`);
  await js(`document.querySelector('[data-live-reply] [data-media-run]').scrollIntoView({ block: 'center' }), true`);
  await shot("4-pictures-while-streaming");
  await js(`(() => { window.__mediaRow = document.querySelector('[data-live-reply]'); window.__mediaRow.querySelector('[data-media-run] button').click(); return true; })()`);
  await until(() => js<boolean>(`Boolean(document.querySelector('[data-media-viewer]'))`), "the viewer open", 20);
  const openWhileLive = await js<boolean>(`Boolean(document.querySelector('[data-live-reply]'))`);
  await until(() => js<boolean>(`!document.querySelector('[data-live-reply]')`), "the reply with pictures saved", 120);
  await sleep(800);
  const media = await js<{ viewer: boolean; count: string; sameRow: boolean; runs: number }>(`({ viewer: Boolean(document.querySelector('[data-media-viewer]')), count: document.querySelector('[data-viewer-count]')?.innerText ?? "",
    sameRow: window.__mediaRow.isConnected && window.__mediaRow.hasAttribute('data-message-id'), runs: window.__mediaRow.querySelectorAll('[data-media-run]').length })`);
  await shot("5-viewer-open-after-save");
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  console.log(`media   while streaming: ${streamingRuns} picture run(s); viewer opened while live: ${openWhileLive}; after save: viewer open ${media.viewer} (${media.count}), same row ${media.sameRow}, ${media.runs} run(s)`);
  await traceStop("handover");
  const handover = await moments("handover", streamAt);
  const momentsOf = { loadEarlier, stepDown, handover };
  for (const [name, m] of Object.entries(momentsOf)) console.log(`moment  ${name}: ${m.count}, frame gap p50 ${m.p50} p99 ${m.p99} max ${m.max} ms (${m.over50} over 50); long animation frames: ${m.loafOver50} moments with one, p99 ${m.loafP99} max ${m.loafMax} ms`);
  console.log(`stream  ${lastTicks} ticks: p50 ${stream.p50} p99 ${stream.p99} max ${stream.max} ms, ${stream.longTasks} long tasks (max ${stream.longTaskMax} ms), renders/tick ${stream.rendersPerTick}, row renders/tick ${stream.rowRendersPerTick}`);
  if (browser.errors.length) console.log(`page errors: ${browser.errors.join(" | ")}`);
  const checks = {
    "scrolling up reached the first message": upLeast === 0,
    "the scroll up loaded every page": top.rows > 0 && pages >= Math.ceil(MESSAGES / 50) - 2,
    "scrolling up never jumped": upJumps === 0,
    "Load earlier kept the row being read where it was": readMoved === 0,
    "scrolling down never jumped": downJumps === 0,
    "back at the end the chat follows it (no Jump to latest)": endFollows,
    "back at the end the rows go back to 150 or fewer": end.rows <= 150,
    "the streamed reply was followed to its end": streamFollowed,
    "the saved reply is the row it streamed in (its element and code blocks kept)": kept.length > 0 && kept.every(Boolean),
    "pictures streamed in a row are one collage": streamingRuns === 1,
    "a picture opened while the reply streams stays open when it is saved": openWhileLive && media.viewer && media.count.startsWith("1"),
    "no page errors": browser.errors.length === 0,
  };
  for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (Object.values(checks).some((ok) => !ok)) process.exitCode = 1;
  const notes = { upJumps, readMoved, downJumps, mostRowsWhileScrollingDown: mostRows, pageErrors: browser.errors.slice(0, 5), handoversKept: kept, media: { streamingRuns, openWhileLive, ...media } };

  const run: Run = { label: LABEL, config: { messages: MESSAGES, replyChars: REPLY_CHARS, chunk: CHUNK, wheelPx: WHEEL, handovers: HANDOVERS }, checks, notes, open, scrollUp, top, scrollDown, end, stream, afterStream, moments: momentsOf };
  writeFileSync(join(OUT, `${LABEL}.json`), `${JSON.stringify(run, null, 2)}\n`);
  console.log(`wrote ${join(OUT, `${LABEL}.json`)}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await app.finish();
  rmSync(world, { recursive: true, force: true });
  rmSync(join(OUT, "result.json"), { force: true });
}
