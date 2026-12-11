/**
 * Temporary check for the chat render-cost change; removed after verification (AGENTS.md), its results kept beside it.
 *
 * Failure inventory, written before the run:
 * - A streamed reply's code block or table is remounted on each tick (a new element each time), or shows plain text
 *   for a moment before its colours; a finished reply's words differ from one parse of the whole text.
 * - A link loses what it reads from context: a $skill mention unmarked, a note link not opening, a file link unresolved.
 * - Opening a long chat again parses and highlights every reply again; a code block in a chat opened again paints plain.
 * - A long chat's history, loaded page by page, jumps under the reader; "Jump to latest" stops short of the end.
 * - A reply streaming at the end of a long chat leaves the end (the page stops following), or the rows above it skip
 *   drawing and leave blank gaps when scrolled to.
 * - A chat's details (runs, agents, files, models) still wait for getChat when the chat list already has the chat; or a
 *   chat that is not in the list asks for them before getChat says it is there.
 *   bun artifacts/chat-render-cost/run.ts <outDir> <label>     (pnpm build first)
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FAKE_AGENT, perry, sleep } from "../engine-acp/harness";

const [outArg, LABEL = "run"] = process.argv.slice(2);
if (!outArg) throw new Error("Pass an output directory");
const OUT = resolve(outArg);
mkdirSync(OUT, { recursive: true });
const TURNS = Number(process.env.TURNS ?? 300);
const STREAM_CHARS = 20_000;

const world = mkdtempSync(join(tmpdir(), "crc-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "chat-render-cost", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "" },
});
const { BASE, KEY, check, until } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
let browser!: Awaited<ReturnType<typeof app.openBrowser>>;
const js = <T = any>(expression: string, timeoutMs?: number) => browser.evaluate(expression, timeoutMs) as Promise<T>;
const shot = async (name: string) => {
  const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(OUT, `${LABEL}-${name}`), Buffer.from(image.data, "base64"));
};
const metrics = async () => {
  const { metrics } = await browser.send("Performance.getMetrics") as { metrics: Array<{ name: string; value: number }> };
  const read = (name: string) => (metrics.find((item) => item.name === name)?.value ?? 0) * 1000;
  return { task: read("TaskDuration"), script: read("ScriptDuration"), layout: read("LayoutDuration"), style: read("RecalcStyleDuration") };
};
const since = (a: Awaited<ReturnType<typeof metrics>>, b: Awaited<ReturnType<typeof metrics>>) =>
  Object.fromEntries(Object.entries(b).map(([key, value]) => [key, Math.round(value - a[key as keyof typeof a])]));
const press = async (key: "Enter" | "Backspace") => {
  const code = { Enter: 13, Backspace: 8 }[key];
  await browser.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r" } : {}) });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
};
const send = async (text: string) => {
  await until(() => js<boolean>(`Boolean(document.querySelector('#composer[contenteditable="true"]'))`), "the composer", 30);
  await js(`(() => { const box = document.querySelector('#composer'); box.focus(); const range = document.createRange(); range.selectNodeContents(box); getSelection().removeAllRanges(); getSelection().addRange(range); return true; })()`);
  await press("Backspace");
  await browser.send("Input.insertText", { text });
  await press("Enter");
};
const idle = async (id: string) => !(await app.getChat(id)).isRunning;
const scroll = () => js<{ top: number; fromBottom: number; height: number }>(`(() => { const s = document.getElementById('content'); return { top: Math.round(s.scrollTop), fromBottom: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop), height: s.scrollHeight }; })()`);

/** A reply like a coding agent's: a heading, prose, a list, a TypeScript block and a table. */
const reply = (turn: number) => [
  `## Change ${turn}`, "", `The build for turn ${turn} passed with **two fixes** and \`inline code\`. A paragraph long enough to wrap across the column a few times, the way a model's answer does when it explains itself at length.`, "",
  `- the first fix for turn ${turn}`, "- the second fix, with *emphasis*", "",
  "```ts", `export function change${turn}(input: string): string {`, `  const parts = input.split(",").map((part) => part.trim());`, `  return parts.filter(Boolean).join(" / ") + "${turn}";`, "}", "```", "",
  "| File | Lines | Result |", "| --- | --- | --- |", `| src/change-${turn}.ts | ${turn * 3} | passed |`, `| src/other-${turn}.ts | ${turn + 7} | passed |`, "",
  "That is everything for this turn.",
].join("\n");

async function seed(title: string, turns: number) {
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id, title });
  const { threadId } = await call<{ threadId: string }>("conversations:getById", { id });
  const messages = Array.from({ length: turns }, (_, index) => [
    { role: "user", content: `Turn ${index + 1}: check the build-${index + 1} step` },
    { role: "assistant", content: reply(index + 1) },
  ]).flat();
  for (let from = 0; from < messages.length; from += 200) await call("agentStore:saveMessages", { threadId, messages: messages.slice(from, from + 200) });
  return id;
}

// In every document: long animation frames, the app's own calls by name and when they started, and every code block
// and table added inside the live reply (one already there and re-rendered is not added again).
const INSTRUMENT = `(() => {
  window.__crc = { loaf: [], calls: [], live: { code: 0, table: 0, plainCode: 0 } };
  new PerformanceObserver((list) => { for (const e of list.getEntries()) __crc.loaf.push({ start: e.startTime, duration: e.duration, layout: e.startTime + e.duration - (e.styleAndLayoutStart || e.startTime + e.duration), scripts: (e.scripts || []).map((x) => ({ invoker: x.invoker, ms: Math.round(x.duration), forced: Math.round(x.forcedStyleAndLayoutDuration) })).slice(0, 3) }); }).observe({ type: "long-animation-frame", buffered: true });
  __crc.shift = 0;
  new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) { __crc.shift += e.value; (__crc.shifts ||= []).push({ at: Math.round(e.startTime), value: Number(e.value.toFixed(4)), sources: (e.sources || []).map((x) => (x.node ? x.node.nodeName + "." + String(x.node.className || "").slice(0, 40) + (x.node.dataset?.messageId ? "#row" : "") : "?") + " y" + Math.round(x.previousRect.y) + "→" + Math.round(x.currentRect.y) + " h" + Math.round(x.previousRect.height) + "→" + Math.round(x.currentRect.height)).slice(0, 3) }); } }).observe({ type: "layout-shift" });
  const original = window.fetch;
  window.fetch = (url, options) => {
    try { if (String(url).includes('/api/backend/call')) __crc.calls.push({ path: JSON.parse(options?.body || '{}').path, at: performance.now() }); } catch {}
    return original(url, options);
  };
  const look = () => new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1 || !node.closest('[data-live-reply]')) continue;
      const code = [...(node.matches('[data-slot=code-block]') ? [node] : []), ...node.querySelectorAll('[data-slot=code-block]')];
      const tables = [...(node.matches('[data-slot=table]') ? [node] : []), ...node.querySelectorAll('[data-slot=table]')];
      __crc.live.code += code.length; __crc.live.table += tables.length;
      // Added with lines of code in it but none of them coloured: shown plain, coloured a moment later.
      for (const block of code) if (block.querySelector('[data-slot=code-block-content]')?.textContent.trim() && !block.querySelector('span[style*="--shiki"]')) __crc.live.plainCode++;
    }
  }).observe(document.documentElement, { subtree: true, childList: true });
  if (document.documentElement) look(); else addEventListener('DOMContentLoaded', look);
})()`;

const results: Record<string, unknown> = { label: LABEL, turns: TURNS };
try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });
  const chatA = await seed("Long chat A", TURNS);
  const chatB = await seed("Long chat B", TURNS);
  const streamChat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: streamChat, title: "Streamed code" });
  browser = await app.openBrowser();
  await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
  await browser.send("Performance.enable", { timeDomain: "threadTicks" });
  const open = async (id: string, empty = false) => {
    await browser.send("Page.navigate", { url: `${BASE}/chat/${id}` });
    await until(() => js<boolean>(`location.pathname === "/chat/${id}" && Boolean(document.querySelector('#composer[contenteditable="true"]')) && !document.querySelector('[data-skeleton]') && (${empty} || document.querySelectorAll('[data-message-id]').length > 0)`), `chat ${id}`, 60);
    await sleep(1000);
  };

  // 1. A reply with code and tables streamed into an empty chat: how often each code block and table is made anew.
  await open(streamChat, true);
  const streamStart = await metrics();
  await js(`(() => { __crc.live = { code: 0, table: 0, plainCode: 0 }; __crc.loaf = []; __crc.shift = 0; __crc.shifts = []; return true; })()`);
  await send(`MARKDOWN ${STREAM_CHARS} 40`);
  let codeAtEnd = 0, tablesAtEnd = 0;
  for (const giveUp = Date.now() + 180_000; ;) {
    const live = await js<{ live: boolean; code: number; tables: number }>(`({ live: Boolean(document.querySelector('[data-live-reply] [data-cite-text]')), code: document.querySelectorAll('[data-live-reply] [data-slot=code-block]').length, tables: document.querySelectorAll('[data-live-reply] [data-slot=table]').length })`);
    if (live.live) { codeAtEnd = live.code; tablesAtEnd = live.tables; }
    if (codeAtEnd && !live.live && await idle(streamChat)) break;
    if (Date.now() > giveUp) throw new Error("the streamed reply never finished");
    await sleep(100);
  }
  const counted = await js<{ code: number; table: number; plainCode: number }>(`__crc.live`);
  const streamLoaf = await js<Array<{ duration: number }>>(`__crc.loaf`);
  results.stream = {
    chars: STREAM_CHARS, codeBlocksShown: codeAtEnd, codeBlockMounts: counted.code, codeBlocksShownPlain: counted.plainCode,
    tablesShown: tablesAtEnd, tableMounts: counted.table, layoutShift: Number((await js<number>(`__crc.shift`)).toFixed(4)), shifts: await js(`__crc.shifts`), ...since(streamStart, await metrics()),
    longFrames: streamLoaf.length, longFrameMs: Math.round(streamLoaf.reduce((sum, frame) => sum + frame.duration, 0)),
  };
  console.log(LABEL, "stream", JSON.stringify(results.stream));
  // The saved reply: as many code blocks and tables as the text has, every block coloured.
  const saved = await js<{ code: number; tables: number; plain: number }>(`(() => { const row = [...document.querySelectorAll('[data-role="assistant"][data-message-id]')].at(-1); const code = [...row.querySelectorAll('[data-slot=code-block]')]; return { code: code.length, tables: row.querySelectorAll('[data-slot=table]').length, plain: code.filter((block) => !block.querySelector('span[style*="--shiki"]')).length }; })()`);
  results.savedReply = saved;
  check("the saved reply has every code block and table, coloured", saved.code >= codeAtEnd && saved.tables >= tablesAtEnd && saved.plain === 0);

  // 2. A long chat opened, then another, then each again: time to its rows, the work it took, plain code on first paint.
  await open(chatA);
  await open(chatB);
  const switches: unknown[] = [];
  for (const [index, id] of [chatA, chatB, chatA, chatB, chatA, chatB].entries()) {
    const before = await metrics();
    await js(`__crc.loaf = []; __crc.shift = 0; true`);
    const timing = await js<{ ms: number; rows: number; plainInView: number; codeInView: number }>(`new Promise((resolve, reject) => {
      const start = performance.now();
      document.querySelector('a[href="/chat/${id}"]').click();
      const done = () => {
        if (location.pathname !== "/chat/${id}" || document.querySelector('[data-skeleton]')) return false;
        const rows = document.querySelectorAll('[data-message-id]');
        if (rows.length < 50 || !rows[rows.length - 1].textContent.includes("${TURNS}")) return false;
        const view = document.getElementById('content').getBoundingClientRect();
        const code = [...document.querySelectorAll('#content [data-slot=code-block]')].filter((block) => { const r = block.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom; });
        resolve({ ms: Math.round(performance.now() - start), rows: rows.length, codeInView: code.length, plainInView: code.filter((block) => !block.querySelector('span[style*="--shiki"]')).length });
        return true;
      };
      const observer = new MutationObserver(() => { if (done()) observer.disconnect(); });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      setTimeout(() => { observer.disconnect(); reject(new Error("never shown")); }, 20000);
    })`, 25_000);
    await sleep(1500);
    const loaf = await js<Array<{ duration: number }>>(`__crc.loaf`);
    switches.push({ to: id === chatA ? "A" : "B", visit: index < 2 ? "first" : "again", ...timing, layoutShift: Number((await js<number>(`__crc.shift`)).toFixed(4)), ...since(before, await metrics()), longFrames: loaf.length, longestFrameMs: Math.round(Math.max(0, ...loaf.map((frame) => frame.duration))) });
  }
  results.switches = switches;
  console.log(LABEL, "switches", JSON.stringify(switches));

  // 3. Every page of the history loaded: the row the reader was on stays where it was after each page.
  const loads: unknown[] = [];
  let drift = 0;
  for (let page = 0; page < 40; page++) {
    const more = await js<boolean>(`[...document.querySelectorAll('button')].some((b) => b.innerText.includes('Load earlier messages'))`);
    if (!more) break;
    await js(`document.getElementById('content').scrollTop = 0; true`);
    await sleep(300);
    const anchor = await js<{ id: string; top: number }>(`(() => { const view = document.getElementById('content').getBoundingClientRect(); const row = [...document.querySelectorAll('[data-message-id]')].find((r) => r.getBoundingClientRect().bottom > view.top + 80); return { id: row.dataset.messageId, top: Math.round(row.getBoundingClientRect().top) }; })()`);
    const before = await metrics();
    const start = Date.now();
    const count = await js<number>(`document.querySelectorAll('[data-message-id]').length`);
    await js(`[...document.querySelectorAll('button')].find((b) => b.innerText.includes('Load earlier messages')).click(), true`);
    await until(() => js<boolean>(`document.querySelectorAll('[data-message-id]').length > ${count} && !document.body.innerText.includes('Loading earlier messages')`), "an earlier page", 30);
    await sleep(500);
    const after = await js<number>(`Math.round(document.querySelector('[data-message-id="${anchor.id}"]').getBoundingClientRect().top)`);
    drift = Math.max(drift, Math.abs(after - anchor.top));
    loads.push({ rows: count, ms: Date.now() - start, moved: after - anchor.top, ...since(before, await metrics()) });
  }
  const rows = await js<number>(`document.querySelectorAll('[data-message-id]').length`);
  results.history = { rows, loads };
  check("loading earlier messages keeps the row being read in place", drift <= 2);

  // 4. Scrolled from the top of the whole history to its end by wheel: the work it took, long frames, blank rows seen.
  await js(`document.getElementById('content').scrollTop = 0; __crc.loaf = []; true`);
  await sleep(800);
  const scrollStart = await metrics();
  let blank = 0;
  for (let step = 0; step < 400; step++) {
    await browser.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 640, y: 400, deltaX: 0, deltaY: 600 });
    await sleep(16);
    if (step % 10 === 0) {
      // A reply in view whose words have not been drawn: a gap where text should be.
      blank += await js<number>(`(() => { const view = document.getElementById('content').getBoundingClientRect(); return [...document.querySelectorAll('[data-role="assistant"] [data-message-text]')].filter((el) => { const r = el.getBoundingClientRect(); return r.top < view.bottom - 40 && r.bottom > view.top + 40 && r.height < 20; }).length; })()`);
    }
    if ((await scroll()).fromBottom <= 2) break;
  }
  const scrollLoaf = await js<Array<{ duration: number }>>(`__crc.loaf`);
  results.scroll = { ...since(scrollStart, await metrics()), frames: scrollLoaf, longFrames: scrollLoaf.length, longestFrameMs: Math.round(Math.max(0, ...scrollLoaf.map((frame) => frame.duration))), blankRowsSeen: blank, end: await scroll() };
  check("scrolling the whole history shows no undrawn reply in view", blank === 0);
  await js(`document.querySelectorAll('[data-role="assistant"][data-message-id]')[120]?.scrollIntoView({ block: "start" }); true`);
  await sleep(600);
  await shot("mid-history.png");

  // 5. A reply streamed at the end of the whole history: the work per tick, and the page following it to its end.
  await js(`[...document.querySelectorAll('button')].find((b) => b.innerText.includes('Jump to latest'))?.click(); true`);
  await sleep(500);
  const jumped = await scroll();
  check("Jump to latest reaches the end", jumped.fromBottom <= 2);
  const longStart = await metrics();
  await js(`__crc.loaf = []; __crc.shift = 0; __crc.shifts = []; true`);
  await send(`MARKDOWN ${STREAM_CHARS} 40`);
  let leftEnd = 0, samples = 0, seen = false;
  for (const giveUp = Date.now() + 180_000; ;) {
    const state = await js<{ live: boolean; fromBottom: number }>(`(() => { const s = document.getElementById('content'); return { live: Boolean(document.querySelector('[data-live-reply] [data-cite-text]')), fromBottom: s.scrollHeight - s.clientHeight - s.scrollTop }; })()`);
    if (state.live) { seen = true; samples++; if (state.fromBottom > 4) leftEnd++; }
    if (seen && !state.live && await idle(chatA)) break;
    if (Date.now() > giveUp) throw new Error("the reply at the end of the long chat never finished");
    await sleep(200);
  }
  const longLoaf = await js<Array<{ duration: number }>>(`__crc.loaf`);
  results.streamInLongChat = { rows, layoutShift: Number((await js<number>(`__crc.shift`)).toFixed(4)), shifts: await js(`__crc.shifts`), ...since(longStart, await metrics()), longFrames: longLoaf.length, longFrameMs: Math.round(longLoaf.reduce((sum, frame) => sum + frame.duration, 0)), samples, samplesNotAtEnd: leftEnd };
  check("the page follows a reply at the end of a long chat", leftEnd === 0);
  console.log(LABEL, "streamInLongChat", JSON.stringify(results.streamInLongChat));

  // 6. A chat opened by address with the chat list loaded: when its runs are asked for, against getChat.
  await open(chatB);
  await js(`__crc.calls = []; document.querySelector('a[href="/chat/${chatA}"]').click(); true`);
  await sleep(2500);
  const calls = await js<Array<{ path: string; at: number }>>(`__crc.calls`);
  const at = (path: string) => calls.find((item) => item.path === path)?.at;
  const getChat = at("dashboard:getChat"), runs = at("dashboard:getChatRuns");
  results.detailQueries = { getChatToRunsMs: getChat !== undefined && runs !== undefined ? Math.round(runs - getChat) : null, order: calls.slice(0, 14).map((item) => item.path) };
  const errors = browser.errors.filter((error: string) => !/favicon|ResizeObserver/.test(error));
  results.errors = errors;
  check("no uncaught page errors", errors.length === 0);
} catch (error) {
  check("run finished", false, String(error instanceof Error ? error.stack : error));
} finally {
  writeFileSync(join(OUT, `${LABEL}.json`), `${JSON.stringify(results, null, 2)}\n`);
  await app.finish(results);
}
