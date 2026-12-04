// The phone app's speed, measured: its Expo web export in headless Chrome against a throwaway production Perry
// (the real runner driving the fake Grok agent), with 100 and 5,000 chats, a 2,000-message chat and a
// 100,000-character streaming reply. Every request the phone makes goes through a proxy that counts it and its
// bytes; probes in the page count React renders, frames and long tasks; Chrome's own counters give CPU and heap.
// Prints the numbers and writes result.json. See README.md.
//
//   bun artifacts/perf-mobile/run.ts [outDir]          the app, end to end
//   bun artifacts/perf-mobile/run.ts bundle [outDir]   JS bundle sizes from expo export, per platform
import type { ChildProcess } from "node:child_process";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const bundleMode = process.argv[2] === "bundle";
const OUT = resolve(process.argv[bundleMode ? 3 : 2] ?? join(REPO, "node_modules", ".cache", "perf-mobile"));
mkdirSync(OUT, { recursive: true });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

/** Every file under `dir` with this extension, summed, in KB. */
function kb(dir: string, extension: RegExp): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && extension.test(entry.name)) total += statSync(join(entry.parentPath, entry.name)).size;
  }
  return round(total / 1024);
}

if (bundleMode) {
  const result: Record<string, number> = {};
  for (const platform of ["web", "ios", "android"]) {
    const out = join(OUT, `export-${platform}`);
    rmSync(out, { recursive: true, force: true });
    const ran = spawnSync("pnpm", ["--dir", join(REPO, "mobile"), "exec", "expo", "export", "--platform", platform, "--output-dir", out], { stdio: "inherit" });
    if (ran.status !== 0) throw new Error(`expo export --platform ${platform} failed`);
    result[`${platform}JsKB`] = kb(join(out, "_expo", "static", "js"), /\.(js|hbc)$/);
    rmSync(out, { recursive: true, force: true });
  }
  writeFileSync(join(OUT, "bundle.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

const WEB = resolve(webExport(REPO, join(OUT, "web")));
const { perry, FAKE_AGENT } = await import(join(REPO, "artifacts", "engine-acp", "harness.ts"));

// --- Perry, with only the fake Grok, in a world of its own -------------------------------------------------
const world = mkdtempSync(join(tmpdir(), "perf-mobile-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const runnerEnv = () => ({
  PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
});
const app = await perry({ name: "perf-mobile", outDir: OUT, engine: "grok", runnerEnv, env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" } });
const { BASE, KEY, check, until, notes } = app;
const call = app.call as <T = unknown>(path: string, args: Record<string, unknown>) => Promise<T>;
const procs: ChildProcess[] = [];
let phone: Phone | undefined;
let proxy: ReturnType<typeof createServer> | undefined;
const numbers: Record<string, unknown> = {};

// --- Traffic: every request the phone makes, by function, with the bytes it got back ---------------------
type Hit = { at: number; end?: number; kind: "call" | "events" | "version" | "static"; fn?: string; bytes: number };
const hits: Hit[] = [];
let changeEvents: number[] = [];
function traffic(from: number, to = Date.now()) {
  const window = hits.filter((hit) => hit.at >= from && hit.at < to && hit.kind !== "static");
  const byFunction: Record<string, { requests: number; kb: number }> = {};
  for (const hit of window) {
    const name = hit.kind === "call" ? hit.fn ?? "?" : hit.kind;
    const entry = byFunction[name] ??= { requests: 0, kb: 0 };
    entry.requests++;
    entry.kb = round(entry.kb + hit.bytes / 1024);
  }
  const calls = window.filter((hit) => hit.kind !== "events");
  return { requests: calls.length, kb: round(calls.reduce((sum, hit) => sum + hit.bytes, 0) / 1024), changeEvents: changeEvents.filter((at) => at >= from && at < to).length, byFunction };
}

/** In the page before the app: React commits and renders per component (through the DevTools hook), frames, long tasks. */
const PROBE = `(() => {
  const perf = window.__perf = { commits: 0, renders: {}, frames: 0, slowFrames: 0, worstFrame: 0, longTasks: 0, longTaskMs: 0, firstRow: 0, firstMessage: 0 };
  perf.reset = () => { perf.commits = 0; perf.renders = {}; perf.frames = 0; perf.slowFrames = 0; perf.worstFrame = 0; perf.longTasks = 0; perf.longTaskMs = 0; };
  perf.take = () => ({ commits: perf.commits, renders: { ...perf.renders }, frames: perf.frames, slowFrames: perf.slowFrames, worstFrame: Math.round(perf.worstFrame), longTasks: perf.longTasks, longTaskMs: Math.round(perf.longTaskMs) });
  const nameOf = (type) => type && (type.displayName || type.name || (type.type && (type.type.displayName || type.type.name)) || (type.render && (type.render.displayName || type.render.name))) || "?";
  const COMPONENT = new Set([0, 1, 11, 14, 15]);
  // As React DevTools tells a fiber that rendered from one that bailed out: PerformedWork, and an untouched subtree keeps its child.
  const visit = (fiber) => {
    const before = fiber.alternate;
    if (COMPONENT.has(fiber.tag) && (!before || (fiber.flags & 1))) { const name = nameOf(fiber.type); perf.renders[name] = (perf.renders[name] || 0) + 1; }
    if (before && fiber.child === before.child) return;
    for (let child = fiber.child; child; child = child.sibling) visit(child);
  };
  let id = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject(renderer) { this.renderers.set(++id, renderer); return id; },
    onCommitFiberRoot(_, root) { perf.commits++; try { visit(root.current); } catch {} },
    onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {}, checkDCE() {} };
  let last = 0;
  const frame = (now) => { if (last) { const gap = now - last; perf.frames++; if (gap > 34) perf.slowFrames++; if (gap > perf.worstFrame) perf.worstFrame = gap; } last = now; requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) { perf.longTasks++; perf.longTaskMs += entry.duration; } }).observe({ type: "longtask" }); } catch {}
  new MutationObserver(() => {
    if (!perf.firstRow && document.querySelector('[data-testid="chat-row"]')) perf.firstRow = performance.now();
    if (!perf.firstMessage && document.querySelector('[data-testid^="message-"]')) perf.firstMessage = performance.now();
  }).observe(document, { childList: true, subtree: true });
})()`;

try {
  procs.push(app.start("server"));
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  procs.push(app.start("runner"));
  await until(async () => (await app.computers()).some((c: any) => c.online && c.engines.some((e: any) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);

  // --- Seed: 99 chats, then the long chat (2,000 messages) on top ---------------------------------------
  const makeChats = async (count: number) => {
    for (let done = 0; done < count;) {
      const batch = Math.min(25, count - done);
      await Promise.all(Array.from({ length: batch }, () => call("dashboard:createChat", { key: KEY })));
      done += batch;
    }
  };
  await makeChats(99);
  const longChat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: longChat, title: "Long chat" });
  const { threadId } = await call<{ threadId: string }>("conversations:getById", { id: longChat });
  const MESSAGE = "This is a realistic message of a few sentences, the kind Perry and its owner trade all day. It talks about a plan, a file, a meeting and what to do next. ";
  for (let i = 0; i < 2000; i += 100) {
    await call("agentStore:saveMessages", { threadId, messages: Array.from({ length: 100 }, (_, j) => ({ role: (i + j) % 2 ? "assistant" : "user", content: `#${i + j + 1} ${MESSAGE.repeat(2)}` })) });
  }

  // --- The app and Perry on one origin, every request counted ------------------------------------------
  proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!url.pathname.startsWith("/api/")) {
      hits.push({ at: Date.now(), kind: "static", bytes: 0 });
      return serveExport(WEB, url.pathname, res);
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const hit: Hit = { at: Date.now(), kind: url.pathname === "/api/version" ? "version" : url.pathname.endsWith("/events") ? "events" : "call", bytes: 0 };
      if (hit.kind === "call") try { hit.fn = JSON.parse(body.toString()).path; } catch { /* not a call body: counted without a name */ }
      hits.push(hit);
      const upstream = httpRequest(`${BASE}${req.url}`, { method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.on("data", (chunk: Buffer) => {
          hit.bytes += chunk.length;
          if (hit.kind === "events") for (const _ of chunk.toString().matchAll(/^data:/gm)) changeEvents.push(Date.now());
        });
        answer.on("end", () => { hit.end = Date.now(); });
        answer.pipe(res);
      });
      upstream.on("error", () => { try { res.writeHead(502); res.end(); } catch { /* the phone already went away */ } });
      res.on("close", () => upstream.destroy());
      upstream.end(body);
    });
  });
  await new Promise<void>((done) => proxy!.listen(0, "127.0.0.1", done));
  const ORIGIN = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until });
  const { send, js, visible, count, tap, type, tapText, go } = phone;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE });
  await send("Performance.enable");
  const metrics = async () => Object.fromEntries(((await send("Performance.getMetrics")).metrics as Array<{ name: string; value: number }>).map((m) => [m.name, m.value]));
  /** Heap after a full GC, and the DOM's node and listener counts. */
  const memory = async () => {
    await send("HeapProfiler.collectGarbage");
    const heap = await send("Runtime.getHeapUsage") as { usedSize: number };
    const dom = await send("Memory.getDOMCounters") as { nodes: number; jsEventListeners: number };
    return { heapMB: round(heap.usedSize / 1048576, 2), domNodes: dom.nodes, listeners: dom.jsEventListeners };
  };
  /** A measured stretch: wall time, requests and bytes, renders and frames, CPU. */
  const measure = async () => {
    const started = Date.now();
    const before = await metrics();
    await js(`window.__perf.reset()`);
    return async () => {
      const after = await metrics();
      const seconds = (Date.now() - started) / 1000;
      const page = await js(`window.__perf.take()`) as { commits: number; renders: Record<string, number>; frames: number; slowFrames: number; worstFrame: number; longTasks: number; longTaskMs: number };
      const rendersTotal = Object.values(page.renders).reduce((sum, n) => sum + n, 0);
      const top = Object.entries(page.renders).sort((a, b) => b[1] - a[1]).slice(0, 8);
      return {
        seconds: round(seconds), ...traffic(started),
        commits: page.commits, renders: rendersTotal, topRenders: Object.fromEntries(top),
        frames: page.frames, slowFrames: page.slowFrames, worstFrameMs: page.worstFrame, longTasks: page.longTasks, longTaskMs: page.longTaskMs,
        scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000), taskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000),
        layoutMs: Math.round((after.LayoutDuration - before.LayoutDuration) * 1000), cpuPercent: round((after.TaskDuration - before.TaskDuration) / seconds * 100),
      };
    };
  };
  const rows = () => count('[data-testid="chat-row"]');
  const listScroller = `[...document.querySelectorAll('div')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 50 && e.querySelector('[data-testid="chat-row"]')).pop()`;
  const threadScroller = `[...document.querySelectorAll('div')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 50 && e.querySelector('[data-testid^="message-"]')).pop()`;
  /** How far the list reaches, loaded rows and the room kept for them, in px. */
  const loadedRows = () => js(`(() => { const e = ${listScroller}; return e ? e.scrollHeight : 0; })()`) as Promise<number>;

  // --- Pair as a phone --------------------------------------------------------------------------------------
  await send("Page.navigate", { url: ORIGIN });
  await until(() => visible('input[aria-label="Pairing code"]'), "the pair screen", 90);
  const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
  await type('input[aria-label="Pairing code"]', code);
  await type(`input[aria-label="Perry's address"]`, ORIGIN);
  await tapText("Pair");
  await until(async () => (await rows()) > 0, "the chat list", 60);
  check("paired", true);

  // --- Cold start, 100 chats: three reloads, the median ----------------------------------------------------
  const coldStart = async (label: string) => {
    const runs: Array<{ firstRowMs: number; liveListMs: number; requestsBeforeFirstRow: number; scriptMsBeforeFirstRow: number }> = [];
    for (let i = 0; i < 3; i++) {
      await sleep(1500);
      const started = Date.now();
      const before = await metrics();
      await go("/");
      await until(async () => Boolean(await js(`window.__perf && window.__perf.firstRow`).catch(() => 0)), `${label}: the first row`, 60);
      const firstRowMs = Math.round(await js(`window.__perf.firstRow`) as number);
      const after = await metrics();
      // The first page of the list as Perry has it now, arrived (a row shown before it is the list as last seen).
      await until(() => hits.some((hit) => hit.at >= started && hit.fn === "dashboard:listChatsPage" && hit.end), `${label}: the live list`, 60);
      const liveListMs = hits.find((hit) => hit.at >= started && hit.fn === "dashboard:listChatsPage" && hit.end)!.end! - started;
      runs.push({ firstRowMs, liveListMs, requestsBeforeFirstRow: hits.filter((hit) => hit.at >= started && hit.at <= started + firstRowMs + 50 && hit.kind !== "static").length, scriptMsBeforeFirstRow: Math.round(((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000) });
    }
    return { firstRowMs: median(runs.map((r) => r.firstRowMs)), liveListMs: median(runs.map((r) => r.liveListMs)), requestsBeforeFirstRow: median(runs.map((r) => r.requestsBeforeFirstRow)), scriptMs: median(runs.map((r) => r.scriptMsBeforeFirstRow)), runs };
  };
  numbers.webBundleKB = kb(join(WEB, "_expo", "static", "js"), /\.js$/);
  numbers.coldStart100 = await coldStart("100 chats");
  await sleep(3000);

  // --- The list, 100 chats: to the end ---------------------------------------------------------------------
  const rowHeight = await js(`(() => { const r = document.querySelector('[data-testid="chat-row"]'); return r ? r.getBoundingClientRect().height : 70; })()`) as number;
  /** Scroll the list to its end until `target` chats are loaded, or for at most `seconds`. */
  const scrollList = async (target: number, seconds: number) => {
    const end = await measure();
    const started = Date.now();
    for (; Date.now() - started < seconds * 1000;) {
      await js(`(() => { const e = ${listScroller}; if (e) e.scrollTop = e.scrollHeight; return true; })()`);
      await sleep(150);
      if (await loadedRows() >= target * rowHeight * 0.97) break;
    }
    const timeMs = Date.now() - started;
    const result = await end();
    return { ...result, timeMs, reachedRows: Math.round(await loadedRows() / rowHeight), listChatsPageRequests: result.byFunction["dashboard:listChatsPage"]?.requests ?? 0 };
  };
  numbers.scroll100 = await scrollList(100, 30);

  // --- Incoming events on an idle list: a chat renamed, ten times -----------------------------------------
  await js(`(() => { const e = ${listScroller}; if (e) e.scrollTop = 0; return true; })()`);
  await sleep(3000);
  {
    const end = await measure();
    const some = await call<{ page: Array<{ id: string }> }>("dashboard:listChatsPage", { key: KEY, cursor: null, numItems: 5 });
    for (let i = 0; i < 10; i++) {
      await call("dashboard:renameChat", { key: KEY, id: some.page[3]!.id, title: `Renamed ${i}` });
      await sleep(1000);
    }
    await sleep(1500);
    const result = await end();
    numbers.listPerEvent = { ...result, rendersPerEvent: round(result.renders / 10), chatRowRendersPerEvent: round((result.topRenders.ChatRow ?? 0) / 10), requestsPerEvent: round(result.requests / 10), kbPerEvent: round(result.kb / 10) };
  }

  // --- Idle and backgrounded: requests a minute -------------------------------------------------------------
  const IDLE_S = Number(process.env.IDLE_SECONDS ?? 60);
  {
    const started = Date.now();
    await sleep(IDLE_S * 1000);
    numbers.idlePerMinute = { ...traffic(started), seconds: IDLE_S };
    const hide = (state: "hidden" | "visible") => js(`(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${JSON.stringify(state)} }); Object.defineProperty(document, "hidden", { configurable: true, get: () => ${state === "hidden"} }); document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
    await hide("hidden");
    await sleep(2000);
    const hidden = Date.now();
    // Perry keeps changing while the phone is away.
    for (let i = 0; i < 6; i++) { await call("dashboard:createChat", { key: KEY }); await sleep(IDLE_S * 1000 / 6); }
    numbers.backgroundPerMinute = { ...traffic(hidden), seconds: IDLE_S };
    const back = Date.now();
    await hide("visible");
    await sleep(5000);
    numbers.foregroundCatchUp = traffic(back);
  }

  // --- The 2,000-message chat: open, then every page --------------------------------------------------------
  await js(`(() => { const e = ${listScroller}; if (e) e.scrollTop = 0; return true; })()`);
  await until(() => visible('[data-testid="chat-row"][aria-label^="Long chat"]'), "the long chat's row", 20);
  {
    const end = await measure();
    const tapped = await js(`performance.now()`) as number;
    await js(`window.__perf.firstMessage = 0`);
    await tap('[data-testid="chat-row"][aria-label^="Long chat"]');
    await until(async () => Boolean(await js(`window.__perf.firstMessage`)), "the long chat's first messages", 30);
    const openMs = Math.round(await js(`window.__perf.firstMessage`) as number - tapped);
    await sleep(1500);
    numbers.threadOpen = { openMs, ...(await end()) };
  }
  {
    const end = await measure();
    const started = Date.now();
    while (!(await js(`document.body.innerText.includes("The start of this chat")`)) && Date.now() - started < 240_000) {
      await js(`(() => { const e = ${threadScroller}; if (e) e.scrollTop = e.scrollHeight; return true; })()`);
      await sleep(200);
    }
    const reached = await js(`document.body.innerText.includes("The start of this chat")`) as boolean;
    numbers.threadAllPages = { reachedStart: reached, timeMs: Date.now() - started, ...(await end()) };
    check("threadReachesStart", reached);
  }
  numbers.memoryAfterThread = await memory();

  // --- A 100,000-character reply, streamed into that chat ---------------------------------------------------
  {
    await js(`(() => { const e = ${threadScroller}; if (e) e.scrollTop = 0; return true; })()`);
    await sleep(1500);
    const end = await measure();
    await type('textarea[aria-label="Message"]', "FLOOD 100000 40");
    await tap('[aria-label="Send"]');
    await until(() => visible('[data-testid="live-text"]'), "the streamed reply", 60);
    let peak = 0;
    const started = Date.now();
    for (;;) {
      const length = await js(`document.querySelector('[data-testid="live-text"]')?.textContent.length ?? -1`) as number;
      if (length > peak) peak = length;
      if (length < 0 && !(await app.getChat(longChat)).isRunning) break;
      if (Date.now() - started > 240_000) break;
      await sleep(500);
    }
    await sleep(3000);
    const result = await end();
    const reply = await app.lastReply(longChat);
    numbers.streaming = { ...result, replyChars: reply.length, peakLiveChars: peak, liveReplyRenders: result.topRenders.LiveReply ?? 0, liveUpdatesPerSecond: round((result.topRenders.LiveReply ?? 0) / result.seconds, 2) };
    check("streamedReplyArrived", reply.length >= 99_000, { replyChars: reply.length });
  }
  numbers.memoryAfterStreaming = await memory();

  // --- 5,000 chats ------------------------------------------------------------------------------------------
  await js(`history.back()`);
  await until(async () => (await rows()) > 0, "back to the list", 20);
  await makeChats(4900 - 6);
  numbers.coldStart5000 = await coldStart("5,000 chats");
  await sleep(3000);
  numbers.scroll5000 = await scrollList(1000, 90);
  await js(`(() => { const e = ${listScroller}; if (e) e.scrollTop = 0; return true; })()`);
  await sleep(3000);
  {
    // Events with 1,000 chats loaded: a rename each second.
    const end = await measure();
    const some = await call<{ page: Array<{ id: string }> }>("dashboard:listChatsPage", { key: KEY, cursor: null, numItems: 5 });
    for (let i = 0; i < 10; i++) { await call("dashboard:renameChat", { key: KEY, id: some.page[2]!.id, title: `Again ${i}` }); await sleep(1000); }
    await sleep(1500);
    const result = await end();
    numbers.listPerEvent5000 = { ...result, rendersPerEvent: round(result.renders / 10), requestsPerEvent: round(result.requests / 10), kbPerEvent: round(result.kb / 10) };
  }

  // --- Soak: in and out of chats, short replies, the heap sampled each minute ------------------------------
  const SOAK_MIN = Number(process.env.SOAK_MINUTES ?? 5);
  {
    await go("/");
    await until(async () => (await rows()) > 0, "the list", 60);
    const samples = [await memory()];
    const started = Date.now();
    let round_ = 0;
    while (Date.now() - started < SOAK_MIN * 60_000) {
      const minuteEnd = started + samples.length * 60_000;
      while (Date.now() < minuteEnd) {
        round_++;
        await tap('[data-testid="chat-row"]');
        await until(() => visible('textarea[aria-label="Message"]'), "a chat", 20);
        if (round_ % 4 === 0) {
          await type('textarea[aria-label="Message"]', `SLOW soak ${round_}`);
          await tap('[aria-label="Send"]');
          await sleep(6000);
        } else await sleep(1500);
        await js(`history.back()`);
        await until(async () => (await rows()) > 0, "the list", 20);
        await js(`(() => { const e = ${listScroller}; if (e) e.scrollTop = e.scrollHeight; return true; })()`);
        await sleep(800);
        await js(`(() => { const e = ${listScroller}; if (e) e.scrollTop = 0; return true; })()`);
        await sleep(400);
      }
      samples.push(await memory());
    }
    const first = samples[1] ?? samples[0]!;
    const last = samples.at(-1)!;
    numbers.soak = { minutes: SOAK_MIN, rounds: round_, samples, heapGrowthMBPerHour: round((last.heapMB - first.heapMB) / Math.max(1, samples.length - 2) * 60, 1), domNodeGrowth: last.domNodes - first.domNodes, listenerGrowth: last.listeners - first.listeners };
  }

  notes.pageErrors = phone.pageErrors.slice(0, 10);
  check("noUncaughtPageErrors", phone.pageErrors.length === 0, phone.pageErrors.slice(0, 5));
  check("completed", true);
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error));
  notes.failedAt = await phone?.diagnose().catch(() => null);
} finally {
  console.log(JSON.stringify(numbers, null, 2));
  await phone?.close();
  proxy?.close();
  rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const passed = await app.finish({ numbers });
  process.exit(passed ? 0 : 1);
}
