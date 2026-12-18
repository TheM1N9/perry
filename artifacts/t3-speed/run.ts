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
};

if (argv[0] === "--compare") {
  const runs = argv.slice(1).map((file) => JSON.parse(readFileSync(resolve(file), "utf8")) as Run);
  const frameRows = (phase: "scrollUp" | "scrollDown" | "stream", name: string) => [
    [`${name}: frame p50 ms`, (r: Run) => r[phase].p50], [`${name}: frame p95 ms`, (r: Run) => r[phase].p95], [`${name}: frame p99 ms`, (r: Run) => r[phase].p99],
    [`${name}: frame max ms`, (r: Run) => r[phase].max], [`${name}: frames over 33 ms`, (r: Run) => r[phase].over33], [`${name}: frames`, (r: Run) => r[phase].frames],
    [`${name}: long tasks (>50 ms)`, (r: Run) => r[phase].longTasks], [`${name}: long task max ms`, (r: Run) => r[phase].longTaskMax], [`${name}: long task total ms`, (r: Run) => r[phase].longTaskMs],
    [`${name}: LoAF blocking ms`, (r: Run) => r[phase].loafBlockingMs],
  ] as Array<[string, (r: Run) => number]>;
  const rows: Array<[string, (r: Run) => number | string]> = [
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
const MESSAGES = num("SPEED_MESSAGES", 2000), REPLY_CHARS = num("SPEED_REPLY_CHARS", 40_000), CHUNK = num("SPEED_CHUNK", 40), WHEEL = num("SPEED_WHEEL_PX", 1000);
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
 * SPEED_PROFILE=scrollUp|scrollDown|stream: a CPU profile of that phase, its functions by self time printed (readable in
 * a build that keeps names: node node_modules/next/dist/bin/next build --no-mangling).
 */
const PROFILE = process.env.SPEED_PROFILE;
const profileStart = async (phase: string) => {
  if (PROFILE !== phase) return;
  await browser!.send("Profiler.enable");
  await browser!.send("Profiler.setSamplingInterval", { interval: 200 });
  await browser!.send("Profiler.start");
};
const profileStop = async (phase: string) => {
  if (PROFILE !== phase) return;
  const { profile } = await browser!.send("Profiler.stop", {}, 120_000) as { profile: { nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }>; samples: number[]; timeDeltas: number[] } };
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
/** SPEED_SHOTS=<dir>: screenshots of the chat at the top, part way down, and at the end after the reply. */
const SHOTS = process.env.SPEED_SHOTS ? resolve(process.env.SPEED_SHOTS) : undefined;
const shot = async (name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const { data } = await browser!.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(SHOTS, `${LABEL}-${name}.png`), Buffer.from(data, "base64"));
};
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
  let upJumps = 0, upFirst = Infinity, upLeast = Infinity;
  await js(`__start(), true`);
  await profileStart("scrollUp");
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
      await js(`[...document.querySelectorAll('button')].find((b) => b.innerText.includes('Load earlier messages')).click(), true`);
      await sleep(60);
      continue;
    }
    if (++quiet >= 3) break;
    await sleep(300);
  }
  const up = await stop();
  await profileStop("scrollUp");
  const scrollUp = { ...frames(up), seconds: round((Date.now() - upFrom) / 1000), pages };
  const top = await sample();
  await shot("1-top");
  console.log(`up      ${scrollUp.seconds}s, ${pages} pages: p50 ${up.p50} p99 ${up.p99} max ${up.max} ms, ${up.longTasks} long tasks (max ${up.longTaskMax} ms)`);
  console.log(`top     rows ${top.rows}  nodes ${top.nodes}  heap ${top.heapMB} MB`);

  // 3. Wheel back down to the end, which has the chat follow its end again.
  const downFrom = Date.now();
  await js(`__start(), true`);
  await profileStart("scrollDown");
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
  console.log(`stream  ${lastTicks} ticks: p50 ${stream.p50} p99 ${stream.p99} max ${stream.max} ms, ${stream.longTasks} long tasks (max ${stream.longTaskMax} ms), renders/tick ${stream.rendersPerTick}, row renders/tick ${stream.rowRendersPerTick}`);
  if (browser.errors.length) console.log(`page errors: ${browser.errors.join(" | ")}`);
  const checks = {
    "scrolling up reached the first message": upLeast === 0,
    "the scroll up loaded every page": top.rows > 0 && pages >= Math.ceil(MESSAGES / 50) - 2,
    "scrolling up never jumped": upJumps === 0,
    "scrolling down never jumped": downJumps === 0,
    "back at the end the chat follows it (no Jump to latest)": endFollows,
    "back at the end the rows go back to 150 or fewer": end.rows <= 150,
    "the streamed reply was followed to its end": streamFollowed,
    "no page errors": browser.errors.length === 0,
  };
  for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (Object.values(checks).some((ok) => !ok)) process.exitCode = 1;
  const notes = { upJumps, downJumps, mostRowsWhileScrollingDown: mostRows, pageErrors: browser.errors.slice(0, 5) };

  const run: Run = { label: LABEL, config: { messages: MESSAGES, replyChars: REPLY_CHARS, chunk: CHUNK, wheelPx: WHEEL }, checks, notes, open, scrollUp, top, scrollDown, end, stream, afterStream };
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
