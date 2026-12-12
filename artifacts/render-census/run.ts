/**
 * Render and memory census of the dashboard chat (issue #618). One throwaway Perry (the real runner driving the fake
 * Grok agent), the production dashboard in headless Chrome. Prints commits and renders per streamed tick, and heap,
 * DOM nodes and listeners over a soak of opened chats. See README.md.
 *   bun artifacts/render-census/run.ts <outDir> [--label before|after]
 *   bun artifacts/render-census/run.ts --compare <before.json> <after.json>
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv.splice(at, 2)[1] : undefined; };
const num = (name: string, fallback: number) => Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback;

if (argv[0] === "--compare") {
  const [a, b] = [argv[1], argv[2]].map((file) => JSON.parse(readFileSync(resolve(file!), "utf8")) as Census);
  const rows: Array<[string, number | null | undefined, number | null | undefined]> = [
    ["peak: rows mounted", a.peak?.rows, b.peak?.rows], ["peak: DOM nodes", a.peak?.nodes, b.peak?.nodes], ["peak: heap MB", a.peak?.heapMB, b.peak?.heapMB],
    ["load: rows mounted", a.load.rows, b.load.rows], ["load: DOM nodes", a.load.nodes, b.load.nodes], ["load: heap MB", a.load.heapMB, b.load.heapMB],
    ["load: commits", a.load.commits, b.load.commits], ["load: renders", a.load.renders, b.load.renders],
    ["stream: commits/tick", a.stream.commitsPerTick, b.stream.commitsPerTick], ["stream: renders/tick", a.stream.rendersPerTick, b.stream.rendersPerTick],
    ["stream: row renders/tick", a.stream.rowRendersPerTick, b.stream.rowRendersPerTick], ["stream: script ms/tick", a.stream.scriptMsPerTick, b.stream.scriptMsPerTick],
    ["stream: long frames", a.stream.longFrames, b.stream.longFrames], ["after stream: DOM nodes", a.stream.nodes, b.stream.nodes], ["after stream: heap MB", a.stream.heapMB, b.stream.heapMB],
    ["soak: heap MB/lap", a.soak.heapMBPerLap, b.soak.heapMBPerLap], ["soak: nodes/lap", a.soak.nodesPerLap, b.soak.nodesPerLap], ["soak: listeners/lap", a.soak.listenersPerLap, b.soak.listenersPerLap],
    ["soak: final heap MB", a.soak.laps.at(-1)?.heapMB, b.soak.laps.at(-1)?.heapMB],
  ];
  console.log(`${"".padEnd(26)}${a.label.padStart(12)}${b.label.padStart(12)}`);
  for (const [name, x, y] of rows) console.log(`${name.padEnd(26)}${String(x ?? "-").padStart(12)}${String(y ?? "-").padStart(12)}`);
  process.exit(0);
}

type Sample = { heapMB: number; nodes: number; listeners: number; rows: number };
type Census = {
  label: string; config: Record<string, number>;
  /** Everything paged in, before the reader goes back to the end. */
  peak: Sample;
  /** After the reader is back at the end ("Jump to latest"), once it has settled. */
  load: Sample & { commits: number; renders: number };
  stream: { ticks: number; seconds: number; commitsPerTick: number; rendersPerTick: number; rowRendersPerTick: number; scriptMsPerTick: number; longFrames: number; heapMB: number; nodes: number; top: Array<{ name: string; perTick: number }> };
  soak: { laps: Sample[]; heapMBPerLap: number; nodesPerLap: number; listenersPerLap: number };
};

const LABEL = (flag("--label") ?? "run").replace(/[^\w.-]/g, "_");
const OUT = resolve(argv[0] ?? join(REPO, "node_modules", ".cache", "render-census"));
const MESSAGES = num("CENSUS_MESSAGES", 600), REPLY_CHARS = num("CENSUS_REPLY_CHARS", 40_000), CHATS = num("CENSUS_CHATS", 30), LAPS = Math.max(3, num("CENSUS_LAPS", 3));
if (LABEL === "result") throw new Error("--label result is the harness's own file name; pick another label.");
mkdirSync(OUT, { recursive: true });

// The runner's world: only the fake Grok agent, no real engine, a home of its own.
const world = mkdtempSync(join(tmpdir(), "render-census-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "census", outDir: OUT, engine: "grok", host: "127.0.0.1",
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

// React calls this hook in a production build too, if it exists before React loads. A commit is one call; a render is
// a function component React ran (PerformedWork), counted by the way React DevTools does: below a fiber whose children
// are the same objects as before, nothing ran.
const HOOK = `(() => {
  const census = window.__census = { commits: 0, renders: 0, rowRenders: 0, byName: {} };
  const isFunction = (tag) => tag === 0 || tag === 11 || tag === 15;
  const count = (root) => {
    const stack = [root];
    while (stack.length) {
      const fiber = stack.pop();
      if (isFunction(fiber.tag) && (!fiber.alternate || (fiber.flags & 1))) {
        census.renders++;
        const name = fiber.type?.displayName || fiber.type?.name || fiber.type?.render?.name || "anonymous";
        census.byName[name] = (census.byName[name] || 0) + 1;
        if (typeof fiber.memoizedProps?.message?.id === "string") census.rowRenders++;
      }
      if (fiber.alternate && fiber.child === fiber.alternate.child) continue;
      for (let child = fiber.child; child; child = child.sibling) stack.push(child);
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject(renderer) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id; },
    onCommitFiberRoot(id, root) { census.commits++; count(root.current); },
    onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {}, checkDCE() {},
  };
  window.__census.reset = () => { census.commits = 0; census.renders = 0; census.rowRenders = 0; census.byName = {}; };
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
const slope = (values: number[]) => values.length < 2 ? 0 : round((values.at(-1)! - values[0]!) / (values.length - 1), 2);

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
const opened = (id: string) => js<boolean>(`location.pathname === ${JSON.stringify(`/chat/${id}`)} && Boolean(document.querySelector('#composer')) && !document.querySelector('[data-skeleton]')`);
/** Open a chat inside the running page, as a click in the sidebar does, so the page's memory carries over. */
const openChat = async (id: string) => {
  await js(`(() => { const path = ${JSON.stringify(`/chat/${id}`)}; const link = document.querySelector(\`a[href="\${path}"]\`); if (link) link.click(); else window.next.router.push(path); return true; })()`);
  await until(() => opened(id), `chat ${id} open`, 30);
  await sleep(300);
};
const seed = async (title: string, count: number) => {
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id, title });
  const { threadId } = await call<{ threadId: string }>("conversations:getById", { id });
  const messages = Array.from({ length: count }, (_, index) => index % 2 === 0
    ? { role: "user", content: `Question ${index}: how would you change the build so the cache survives a restart?` }
    : { role: "assistant", content: `Here is answer ${index}.\n\n- First, keep the **cache** on disk.\n- Then key it by \`hash\`.\n\n\`\`\`ts\nconst cache = new Map<string, string>();\n\`\`\`\n\nThat keeps it ${"fast and small. ".repeat(6)}` });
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

  const small: string[] = [];
  for (let i = 0; i < CHATS; i++) small.push(await seed(`Small chat ${i + 1}`, 12));
  const long = await seed("Long chat", MESSAGES);

  browser = await app.openBrowser();
  await browser.send("Performance.enable", { timeDomain: "threadTicks" });
  await browser.send("HeapProfiler.enable");
  await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK });

  // 1. The long chat opened (a full page load, with the hook in place), then every earlier page loaded.
  await browser.send("Page.navigate", { url: `${BASE}/chat/${long}` });
  await until(() => opened(long), "the long chat", 60);
  await js(`window.__census.reset(), true`);
  // Each round clicks the button when it is there, and waits while the loading line shows; two quiet looks in a row end it.
  for (let quiet = 0, rounds = 0; quiet < 2; rounds++) {
    if (rounds > MESSAGES) throw new Error("earlier messages kept loading");
    const state = await js<{ loading: boolean; button: boolean }>(`(() => {
      const button = [...document.querySelectorAll('button')].find((b) => b.innerText.includes('Load earlier messages'));
      const loading = document.body.innerText.includes('Loading earlier messages');
      if (button && !loading) { document.getElementById('content').scrollTop = 0; button.click(); }
      return { loading, button: Boolean(button) };
    })()`);
    quiet = state.loading || state.button ? 0 : quiet + 1;
    await sleep(state.loading || state.button ? 150 : 400);
  }
  const peak = await sample();
  console.log(`peak    rows ${peak.rows}  nodes ${peak.nodes}  heap ${peak.heapMB} MB`);
  // Back to the end as a reader does it: the button, which also has the chat follow its end again.
  await js(`(() => { const button = [...document.querySelectorAll('button')].find((b) => b.innerText.includes('Jump to latest')); if (button) button.click(); else { const s = document.getElementById('content'); s.scrollTop = s.scrollHeight; } return true; })()`);
  await sleep(1500);
  const counted = await js<{ commits: number; renders: number }>(`({ commits: __census.commits, renders: __census.renders })`);
  if (!counted.commits) throw new Error("the page counted no commits: React never called the DevTools hook");
  if (!counted.renders) throw new Error("the page counted no renders: PerformedWork is not set in this build");
  const load = { ...await sample(), ...counted };
  console.log(`load    rows ${load.rows}  nodes ${load.nodes}  heap ${load.heapMB} MB  commits ${load.commits}  renders ${load.renders}`);

  // 2. A long reply streamed in, the reader following its end. A tick is a change to the live reply's words.
  await js(`(() => {
    window.__tick = { ticks: 0, loaf: 0 };
    new PerformanceObserver((list) => { __tick.loaf += list.getEntries().length; }).observe({ type: "long-animation-frame" });
    new MutationObserver((records) => {
      const words = document.querySelector('[data-live-reply] [data-cite-text]:not([data-commentary])');
      if (words && records.some((record) => words.contains(record.target))) __tick.ticks++;
    }).observe(document.getElementById("content"), { subtree: true, childList: true, characterData: true });
    return true;
  })()`);
  await type(`MARKDOWN ${REPLY_CHARS} 40`);
  const from = { ...await metrics(), page: await js<{ commits: number; renders: number; rowRenders: number; ticks: number; at: number; loaf: number }>(`({ commits: __census.commits, renders: __census.renders, rowRenders: __census.rowRenders, ticks: __tick.ticks, at: performance.now(), loaf: __tick.loaf })`) };
  await js(`window.__census.byName = {}, true`);
  await press("Enter");
  let seenLive = false;
  let last = from;
  for (const deadline = Date.now() + 360_000; ;) {
    const live = await js<boolean>(`Boolean(document.querySelector('[data-live-reply]'))`, 60_000);
    if (live) {
      seenLive = true;
      last = { ...await metrics(), page: await js(`({ commits: __census.commits, renders: __census.renders, rowRenders: __census.rowRenders, ticks: __tick.ticks, at: performance.now(), loaf: __tick.loaf })`) };
    }
    if (seenLive && !live) break;
    if (Date.now() > deadline) throw new Error("the reply never finished streaming");
    await sleep(400);
  }
  const ticks = last.page.ticks - from.page.ticks;
  if (ticks < 20) throw new Error(`only ${ticks} streamed ticks were seen`);
  // Which components rendered, per tick: readable only in a build that keeps names (next build --no-mangling).
  const names = await js<Record<string, number>>(`__census.byName`);
  const top = Object.entries(names).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, count]) => ({ name, perTick: round(count / ticks, 2) }));
  const after = await sample();
  const stream = {
    ticks, seconds: round((last.page.at - from.page.at) / 1000),
    commitsPerTick: round((last.page.commits - from.page.commits) / ticks, 2), rendersPerTick: round((last.page.renders - from.page.renders) / ticks, 1),
    rowRendersPerTick: round((last.page.rowRenders - from.page.rowRenders) / ticks, 2), scriptMsPerTick: round((last.script - from.script) / ticks, 2),
    longFrames: last.page.loaf - from.page.loaf, heapMB: after.heapMB, nodes: after.nodes, top,
  };
  console.log(`stream  ${ticks} ticks in ${stream.seconds}s  commits/tick ${stream.commitsPerTick}  renders/tick ${stream.rendersPerTick}  row renders/tick ${stream.rowRendersPerTick}  script ms/tick ${stream.scriptMsPerTick}  long frames ${stream.longFrames}`);

  if (process.env.CENSUS_NAMES) console.log(`top renders per tick: ${top.map((item) => `${item.name} ${item.perTick}`).join(", ")}`);

  // 3. The small chats opened one after another, lap after lap, then the long chat again. Memory read after each lap.
  const laps: Sample[] = [];
  for (let lap = 0; lap < LAPS; lap++) {
    for (const id of small) await openChat(id);
    await openChat(long);
    laps.push(await sample());
    const now = laps.at(-1)!;
    console.log(`lap ${lap + 1}   rows ${now.rows}  nodes ${now.nodes}  listeners ${now.listeners}  heap ${now.heapMB} MB`);
  }
  // The first lap pays for code and caches loaded once; growth is what the laps after it add.
  const settled = laps.slice(1);
  const soak = { laps, heapMBPerLap: slope(settled.map((s) => s.heapMB)), nodesPerLap: slope(settled.map((s) => s.nodes)), listenersPerLap: slope(settled.map((s) => s.listeners)) };
  console.log(`soak    per lap after the first: heap ${soak.heapMBPerLap} MB  nodes ${soak.nodesPerLap}  listeners ${soak.listenersPerLap}`);

  const census: Census = { label: LABEL, config: { messages: MESSAGES, replyChars: REPLY_CHARS, chats: CHATS, laps: LAPS }, peak, load, stream, soak };
  writeFileSync(join(OUT, `${LABEL}.json`), `${JSON.stringify(census, null, 2)}\n`);
  console.log(`wrote ${join(OUT, `${LABEL}.json`)}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await app.finish();
  rmSync(world, { recursive: true, force: true });
  rmSync(join(OUT, "result.json"), { force: true });
}
