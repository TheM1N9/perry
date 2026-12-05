/**
 * The dashboard chat, end to end: one throwaway Perry (the real runner driving the fake Grok agent, one reply at a
 * time), the production dashboard in headless Chrome, and every state the chat screen has, each with a screenshot.
 * See README.md.
 *   bun artifacts/ux-chat/run.ts <outDir> [--only perf] [--label before|after]
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv.splice(at, 2)[1] : undefined; };
const ONLY = flag("--only");
const LABEL = flag("--label") ?? "after";
const OUT = resolve(argv[0] ?? join(REPO, "node_modules", ".cache", "ux-chat"));
mkdirSync(OUT, { recursive: true });
const REPLY_CHARS = 100_000;

// The runner's world: only the fake Grok agent, no real engine, a home of its own.
const world = mkdtempSync(join(tmpdir(), "ux-chat-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "ux-chat", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
    // One reply at a time, so a second chat waits for a free slot.
    PERRY_MAX_TURNS: "1",
  }),
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
  },
});
const { BASE, KEY, check, until } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
type Message = { id: string; role: string; text: string; attachmentKey?: string };
const messages = (id: string) => app.messagesOf(id) as unknown as Promise<Message[]>;
const userCount = async (id: string, text: string) => (await messages(id)).filter((message) => message.role === "user" && message.text.trim() === text).length;
const idle = async (id: string) => !(await app.getChat(id)).isRunning;

const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); return true; }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    try { await shot(`FAILED-${name}.png`); } catch { /* the browser may be the thing that failed */ }
    return false;
  }
};

let browser: Awaited<ReturnType<typeof app.openBrowser>>;
const js = <T = unknown>(expression: string, timeoutMs?: number) => browser.evaluate(expression, timeoutMs) as Promise<T>;
const shot = async (name: string) => {
  const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(OUT, name), Buffer.from(image.data, "base64"));
};
const KEYS: Record<string, { code: string; keyCode: number }> = {
  Enter: { code: "Enter", keyCode: 13 }, Escape: { code: "Escape", keyCode: 27 }, ArrowUp: { code: "ArrowUp", keyCode: 38 }, Backspace: { code: "Backspace", keyCode: 8 },
};
const press = async (key: string) => {
  const { code, keyCode } = KEYS[key]!;
  await browser.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, ...(key === "Enter" ? { text: "\r" } : {}) });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode });
};
/** The composer emptied and these words typed in, as a person types them. */
const type = async (text: string) => {
  await until(() => js<boolean>(`Boolean(document.querySelector('#composer[contenteditable="true"]'))`), "the composer", 30);
  await js(`(() => { const box = document.querySelector('#composer'); box.focus(); const range = document.createRange(); range.selectNodeContents(box); getSelection().removeAllRanges(); getSelection().addRange(range); return true; })()`);
  await press("Backspace");
  await browser.send("Input.insertText", { text });
};
const composerText = () => js<string>(`document.querySelector('#composer')?.innerText.trim() ?? ""`);
/** Open a chat as a click in the sidebar does (no reload), or by address when it is not listed. */
const openChat = async (id: string, reload = false) => {
  if (reload || !await js<boolean>(`Boolean(document.querySelector('a[href="/chat/${id}"]'))`)) await browser.send("Page.navigate", { url: `${BASE}/chat/${id}` });
  else await js(`document.querySelector('a[href="/chat/${id}"]').click(), true`);
  await until(() => js<boolean>(`location.pathname === "/chat/${id}" && Boolean(document.querySelector('#composer')) && !document.querySelector('[data-skeleton]')`), `chat ${id} open`, 30);
};
const newChat = async (title: string) => {
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id, title });
  return id;
};
/** The chat header's status mark of this kind (the sidebar's rows have status marks too, and come first). */
const headerStatus = (kind: string) => `document.querySelector('h1')?.parentElement?.querySelector('[data-status="${kind}"]')`;

/** Where the page is, and what the reader sees at one point of it (its words and how far down they sit). */
const scrollState = () => js<{ top: number; fromBottom: number; jump: boolean; seen: string; y: number }>(`(() => { const s = document.getElementById('content'); const caret = document.caretRangeFromPoint(760, 320); const at = caret && (caret.startContainer.nodeType === 3 ? caret.startContainer.parentElement : caret.startContainer); return { top: Math.round(s.scrollTop), fromBottom: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop), jump: [...document.querySelectorAll('button')].some(b => b.innerText.includes('Jump to latest')), seen: (at?.textContent ?? "").trim().slice(0, 80), y: Math.round(at?.getBoundingClientRect().top ?? 0) }; })()`);

/** Largest session window of layout shifts (CLS's own definition: gaps under 1 s, windows up to 5 s). */
function cls(shifts: Array<{ start: number; value: number }>) {
  let best = 0, current = 0, first = 0, last = -Infinity;
  for (const shift of shifts) {
    if (shift.start - last > 1000 || shift.start - first > 5000) { current = 0; first = shift.start; }
    current += shift.value; last = shift.start; best = Math.max(best, current);
  }
  return best;
}

const results: Record<string, unknown> = { label: LABEL };
try {
  // Before anything starts: the block-by-block render is the same HTML as one parse, and what a tick costs.
  // Loaded only for the code under test: the code before it has no block renderer to compare.
  const { parity, tickCost } = LABEL === "after" ? await import("./markdown-parity") : { parity: null, tickCost: null };
  if (parity) await step("markdownBlocksMatchOneParse", async () => {
    const result = parity();
    results.parity = result;
    if (result.mismatches || result.cacheMismatches) throw new Error(JSON.stringify(result).slice(0, 1400));
    return { compared: result.compared };
  });
  if (tickCost) await step("markdownTickCost", async () => (results.tickCost = tickCost()));

  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });
  browser = await app.openBrowser();
  await browser.send("Performance.enable", { timeDomain: "threadTicks" });

  // 1. A 100,000-character reply streamed into the open chat: main-thread time per tick, long frames, layout shift.
  const perfChat = await newChat("Long streamed reply");
  await step("streamLongReply", async () => {
    await openChat(perfChat, true);
    await js(`(() => {
      window.__ux = { loaf: [], shifts: [], ticks: 0 };
      new PerformanceObserver((list) => { for (const e of list.getEntries()) __ux.loaf.push({ start: e.startTime, duration: e.duration, blocking: e.blockingDuration }); }).observe({ type: "long-animation-frame" });
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) __ux.shifts.push({ start: e.startTime, value: e.value, sources: (e.sources || []).map((s) => (s.node ? s.node.nodeName + "." + String(s.node.className || "").slice(0, 50) : "?") + " " + Math.round(s.previousRect.y) + "→" + Math.round(s.currentRect.y) + " h" + Math.round(s.previousRect.height) + "→" + Math.round(s.currentRect.height)).slice(0, 3) }); }).observe({ type: "layout-shift" });
      // A streamed tick is a commit that changes the reply's words; the running timers' text is not one.
      new MutationObserver((records) => {
        const words = document.querySelector('[data-live-reply] [data-cite-text]:not([data-commentary])');
        if (!words) return;
        if (words !== __ux.node) { __ux.node = words; __ux.mounts = (__ux.mounts || 0) + 1; }
        if (records.some((record) => words.contains(record.target))) __ux.ticks++;
      }).observe(document.getElementById("content"), { subtree: true, childList: true, characterData: true });
      return true;
    })()`);
    // 40 characters every 20 ms, 2,000 a second: under the reveal's 2,300, so the live view shows the whole reply as it
    // streams instead of being replaced by the saved message part way.
    await type(`MARKDOWN ${REPLY_CHARS} 40`);
    await press("Enter");
    type Sample = { at: number; len: number; source: number; mounts: number; ticks: number; task: number; script: number; layout: number; style: number; following: number; copies: number };
    const samples: Sample[] = [];
    const deadline = Date.now() + 360_000;
    let seenLive = false;
    for (;;) {
      const page = await js<{ at: number; len: number; ticks: number; mounts: number; live: boolean; fromBottom: number; copies: number }>(`(() => { const live = document.querySelector('[data-live-reply] [data-cite-text]:not([data-commentary])'); const s = document.getElementById('content'); return { at: performance.now(), len: live ? live.textContent.length : -1, ticks: __ux.ticks, mounts: __ux.mounts || 0, live: Boolean(document.querySelector('[data-live-reply]')), fromBottom: s.scrollHeight - s.clientHeight - s.scrollTop, copies: document.querySelectorAll('[data-live-reply] [data-commentary]').length }; })()`, 60_000);
      const source = ((await call<string | null>("turnStreams:getChatStream", { key: KEY, id: perfChat }).catch(() => null)) ?? "").length;
      const { metrics } = await browser.send("Performance.getMetrics") as { metrics: Array<{ name: string; value: number }> };
      const metric = (name: string) => (metrics.find((item) => item.name === name)?.value ?? 0) * 1000;
      if (page.len >= 0) seenLive = true;
      samples.push({ at: page.at, len: page.len, source, mounts: page.mounts, ticks: page.ticks, task: metric("TaskDuration"), script: metric("ScriptDuration"), layout: metric("LayoutDuration"), style: metric("RecalcStyleDuration"), following: page.fromBottom, copies: page.copies });
      if (seenLive && !page.live && await idle(perfChat)) break;
      if (Date.now() > deadline) throw new Error(`the reply never finished streaming (${page.len} characters shown)`);
      await sleep(500);
    }
    const ux = await js<{ loaf: Array<{ start: number; duration: number; blocking: number }>; shifts: Array<{ start: number; value: number; sources: string[] }> }>(`({ loaf: __ux.loaf, shifts: __ux.shifts })`);
    // Shown text is the rendered words, about 0.6 of the Markdown source; a segment is a share of the most shown.
    const shownMost = Math.max(0, ...samples.map((sample) => sample.len));
    /** Main-thread time per streamed tick while the shown reply was between these shares of the whole. */
    const segment = (from: number, to: number) => {
      const inside = samples.filter((sample) => sample.len >= from * shownMost && sample.len < to * shownMost + 1);
      if (inside.length < 2) return null;
      const [a, b] = [inside[0]!, inside.at(-1)!];
      const ticks = b.ticks - a.ticks;
      const frames = ux.loaf.filter((frame) => frame.start >= a.at && frame.start <= b.at).map((frame) => frame.duration).sort((x, y) => x - y);
      return {
        chars: [from * REPLY_CHARS, to * REPLY_CHARS], seconds: Number(((b.at - a.at) / 1000).toFixed(1)), ticks,
        mainThreadMsPerTick: ticks ? Number(((b.task - a.task) / ticks).toFixed(2)) : null,
        scriptMsPerTick: ticks ? Number(((b.script - a.script) / ticks).toFixed(2)) : null,
        layoutAndStyleMsPerTick: ticks ? Number(((b.layout - a.layout + b.style - a.style) / ticks).toFixed(2)) : null,
        longFrames: frames.length, longestFrameMs: frames.at(-1) ?? 0,
      };
    };
    const streamShifts = ux.shifts;
    const final = (await messages(perfChat)).filter((message) => message.role === "assistant").at(-1)?.text.length ?? 0;
    const perf = {
      replyChars: final, shownMost, small: segment(0, 0.1), large: segment(0.8, 1),
      cls: Number(cls(streamShifts).toFixed(4)), shifts: streamShifts.filter((shift) => shift.value > 0.001).slice(0, 20),
      // The reply calls no tools, so any update above it is a copy of the reply itself.
      copiesShown: Math.max(0, ...samples.map((sample) => sample.copies)),
      stayedAtBottom: samples.filter((sample) => sample.len >= 0).every((sample) => sample.following <= 4),
    };
    results.perf = perf;
    writeFileSync(join(OUT, `perf-${LABEL}.json`), `${JSON.stringify({ perf, samples }, null, 2)}\n`);
    await js(`(() => { const blocks = [...document.querySelectorAll('[data-role="assistant"] pre')]; blocks.at(-3)?.scrollIntoView({ block: "center" }); return true; })()`);
    await shot(`long-reply-${LABEL}.png`);
    if (final < REPLY_CHARS * 0.99) throw new Error(`the saved reply has ${final} characters`);
    return perf;
  });
  if (ONLY === "perf") throw "perf only";

  await step("streamStaysUnderTwoMsPerTick", async () => {
    // What this change controls is the work a tick asks of the page's script (parse and render); the layout and paint
    // that follow are reported beside it.
    const large = (results.perf as { large: { scriptMsPerTick: number; longFrames: number } | null } | undefined)?.large;
    if (!large || large.scriptMsPerTick >= 2 || large.longFrames) throw new Error(`per tick at 80-100k: ${JSON.stringify(large)}`);
    return large;
  });
  await step("noLayoutShiftWhileStreaming", async () => {
    const perf = results.perf as { cls: number; stayedAtBottom: boolean };
    if (perf.cls > 0.01) throw new Error(`CLS ${perf.cls}`);
    if ((perf as { copiesShown?: number }).copiesShown) throw new Error("the reply was shown twice while it streamed");
    if (!perf.stayedAtBottom) throw new Error("the page fell behind the reply while following it");
    return { cls: perf.cls };
  });

  // 2. An empty new chat: a greeting and suggestions to start from.
  await step("emptyNewChatHasSuggestions", async () => {
    await browser.send("Page.navigate", { url: `${BASE}/chat` });
    await until(() => js<boolean>(`document.body.innerText.includes("What would you like to get done?") && document.body.innerText.includes("Help me plan my day")`), "the new chat's suggestions", 30);
    await shot("state-empty-new-chat.png");
    return true;
  });

  // 3. The loading skeleton, shaped like messages, on a slow connection.
  await step("loadingSkeletonShapedLikeMessages", async () => {
    await browser.send("Network.enable");
    await browser.send("Network.emulateNetworkConditions", { offline: false, latency: 1500, downloadThroughput: -1, uploadThroughput: -1 });
    let shape: { bubbles: number; lines: number };
    try {
      await browser.send("Page.navigate", { url: `${BASE}/chat/${perfChat}` });
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-skeleton]'))`), "the skeleton", 30);
      shape = await js<{ bubbles: number; lines: number }>(`(() => { const s = document.querySelector('[data-skeleton]'); return { bubbles: s.querySelectorAll('.rounded-3xl').length, lines: s.querySelectorAll('.h-4').length }; })()`);
      await shot("state-loading-skeleton.png");
    } finally {
      await browser.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }
    await until(() => js<boolean>(`!document.querySelector('[data-skeleton]') && Boolean(document.querySelector('[data-role="assistant"]'))`), "the chat after the skeleton", 60);
    if (shape.bubbles < 3 || shape.lines < 6) throw new Error(JSON.stringify(shape));
    return shape;
  });

  // 4. Double Enter: one message.
  const chatA = await newChat("Keyboard and drafts");
  await step("doubleEnterSendsOnce", async () => {
    await openChat(chatA);
    await type("double enter check");
    await press("Enter");
    await press("Enter");
    await until(async () => await userCount(chatA, "double enter check") >= 1 && await idle(chatA), "the reply to the double Enter", 60);
    await sleep(1500);
    const count = await userCount(chatA, "double enter check");
    const rows = await js<number>(`[...document.querySelectorAll('[data-role="user"]')].filter(r => r.innerText.includes("double enter check")).length`);
    if (count !== 1 || rows !== 1) throw new Error(`server ${count}, shown ${rows}`);
    return { server: count, shown: rows };
  });

  // 5. The draft, and a file attached to it, survive switching chats and a reload.
  const chatB = await newChat("Somewhere else");
  await call("dashboard:sendChat", { key: KEY, id: chatB, text: "hello from the other chat" });
  await until(() => idle(chatB), "chat B's reply", 60);
  await step("draftSurvivesSwitchAndReload", async () => {
    const file = join(world, "notes.txt");
    writeFileSync(file, "a file attached to a draft\n");
    await openChat(chatA);
    await type("a draft that must survive");
    const { root } = await browser.send("DOM.getDocument") as { root: { nodeId: number } };
    const { nodeId } = await browser.send("DOM.querySelector", { nodeId: root.nodeId, selector: 'input[type="file"]' }) as { nodeId: number };
    await browser.send("DOM.setFileInputFiles", { nodeId, files: [file] });
    try {
      await until(() => js<boolean>(`document.body.innerText.includes("notes.txt")`), "the attached file", 10);
      await openChat(chatB);
      const elsewhere = await composerText();
      await openChat(chatA);
      const afterSwitch = await composerText();
      await sleep(500);
      await browser.send("Page.reload");
      await until(() => js<boolean>(`Boolean(document.querySelector('#composer')) && document.querySelector('#composer').innerText.includes("a draft that must survive")`), "the draft after a reload", 30);
      await until(() => js<boolean>(`document.body.innerText.includes("notes.txt")`), "the file after a reload", 15);
      await shot("draft-after-reload.png");
      const afterReload = await composerText();
      if (elsewhere.includes("must survive") || !afterSwitch.includes("must survive")) throw new Error(JSON.stringify({ elsewhere, afterSwitch }));
      return { afterSwitch, afterReload, file: "notes.txt" };
    } finally {
      // Leave chat A's composer empty for what follows, whatever happened above.
      await openChat(chatA).catch(() => { /* the next step reports a page that does not load */ });
      await type("").catch(() => { /* as above */ });
      await js(`(() => { for (const b of document.querySelectorAll('button[aria-label^="Remove notes.txt"]')) b.click(); return true; })()`).catch(() => { /* as above */ });
    }
  });

  // 6. Up arrow in the empty composer edits your last message.
  // A second message of yours puts the timeline rail (TimelineMinimap) beside the chat for the keyboard checks.
  await call("dashboard:sendChat", { key: KEY, id: chatA, text: "a second message for the rail" });
  await until(() => idle(chatA), "chat A's second reply", 60);
  await step("upArrowEditsLastMessage", async () => {
    await openChat(chatA);
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-testid="timeline-minimap"]'))`), "the timeline rail", 15);
    // Up edits only once the page itself shows the chat idle (no reply running, nothing pending): the server being
    // done first is not enough, and a single press while it still shows the reply is rightly ignored.
    await until(() => js<boolean>(`document.body.innerText.includes("Fake grok reply to: a second message for the rail") && !document.querySelector('[data-live-reply], [data-pending]')`), "the chat idle on the page", 20);
    await type("");
    const before = await js<unknown>(`({ focused: document.activeElement?.closest('#composer') ? "composer" : document.activeElement?.tagName, composer: document.querySelector('#composer')?.innerText, placeholder: document.querySelector('#composer [data-placeholder]')?.getAttribute('data-placeholder'), attachments: document.querySelectorAll('button[aria-label^="Remove "]').length })`);
    await press("ArrowUp");
    await until(() => js<boolean>(`Boolean(document.querySelector('#edit-composer'))`), `the message editor (pressed with ${JSON.stringify(before)})`, 10);
    const text = await js<string>(`document.querySelector('#edit-composer').innerText`);
    await shot("up-arrow-edit.png");
    await press("Escape");
    await until(() => js<boolean>(`!document.querySelector('#edit-composer')`), "the editor closed", 10);
    if (!text.includes("a second message for the rail")) throw new Error(text);
    return { editing: text.trim(), rail: true };
  });

  // 7. Scroll anchoring: following while it streams, staying put once the reader scrolls up, Jump to latest, and
  //    each chat's place kept when switching away and back.
  await step("scrollAnchoring", async () => {
    await openChat(perfChat);
    await type("SLOW");
    await press("Enter");
    await until(() => js<boolean>(`(document.querySelector('[data-live-reply] [data-cite-text]:not([data-commentary])')?.textContent.length ?? 0) > 20`), "the slow reply streaming", 60);
    const following = await scrollState();
    await browser.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 640, y: 300, deltaX: 0, deltaY: -1500 });
    await sleep(600);
    const released = await scrollState();
    await sleep(2500);
    const stillThere = await scrollState();
    await shot("scroll-jump-to-latest.png");
    await js(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('Jump to latest')).click(), true`);
    await sleep(800);
    const jumped = await scrollState();
    await until(() => idle(perfChat), "the slow reply", 60);
    // Read mid-history, then away and back: the same place.
    await browser.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 640, y: 300, deltaX: 0, deltaY: -4000 });
    await sleep(800);
    const left = await scrollState();
    await openChat(chatB);
    await openChat(perfChat);
    await sleep(800);
    const back = await scrollState();
    const problems = [
      following.fromBottom > 4 && "not at the end while following",
      !released.jump && "no Jump to latest after scrolling up",
      Math.abs(stillThere.top - released.top) > 4 && `moved while the reply grew (${released.top} → ${stillThere.top})`,
      jumped.fromBottom > 4 && "Jump to latest did not reach the end",
      // The same words in the same spot; the scroll offset may differ by what finished loading above them.
      (back.seen !== left.seen || Math.abs(back.y - left.y) > 4) && `place not kept (${JSON.stringify(left)} → ${JSON.stringify(back)})`,
    ].filter(Boolean);
    if (problems.length) throw new Error(problems.join("; "));
    return { following, released, stillThere, jumped, left, back };
  });

  // 8. Escape stops a reply: a quiet "Stopped" with Retry.
  await step("escapeStopsTheReply", async () => {
    await openChat(chatA);
    if (!await js<boolean>(`Boolean(document.querySelector('[data-testid="timeline-minimap"]'))`)) throw new Error("no timeline rail");
    await type("SLOW");
    await press("Enter");
    await until(() => js<boolean>(`(document.querySelector('[data-live-reply] [data-cite-text]:not([data-commentary])')?.textContent.length ?? 0) > 10`), "the reply streaming", 60);
    await js(`document.querySelector('#composer').focus(), true`);
    await press("Escape");
    await until(() => idle(chatA), "the stopped reply", 30);
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-run-interrupted]'))`), "the Stopped line", 15);
    const line = await js<string>(`document.querySelector('[data-run-interrupted]').innerText`);
    await js(`document.querySelector('[data-run-interrupted]').scrollIntoView({ block: "center" }), true`);
    await shot("state-stopped-turn.png");
    if (!line.includes("Stopped") || !line.includes("Retry")) throw new Error(line);
    return { line };
  });

  // 9. A failed turn says why and offers Retry.
  await step("failedTurnHasRetry", async () => {
    await openChat(chatA);
    await type("REJECT on purpose");
    await press("Enter");
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-turn-error-code]'))`), "the failed turn", 60);
    const text = await js<string>(`document.querySelector('[data-turn-error-code]').innerText`);
    await shot("state-failed-turn.png");
    if (!text.includes("Retry")) throw new Error(text);
    return { text: text.slice(0, 200) };
  });

  // 10. A command waiting for approval.
  await step("approvalWaitIsShown", async () => {
    await openChat(chatA);
    await type("RUN echo ux-chat-e2e");
    await press("Enter");
    try {
      await until(() => js<boolean>(`document.body.innerText.includes("needs your review") || document.body.innerText.includes("Waiting for your approval")`), "the approval", 60);
      await shot("state-approval-wait.png");
    } finally {
      const approval = (await call<Array<{ id: string }>>("approvals:pending", { key: KEY }).catch(() => []))[0];
      if (approval) await call("approvals:decide", { key: KEY, id: approval.id, approved: false }).catch(() => { /* resolving is cleanup only */ });
      await call("dashboard:stopChat", { key: KEY, id: chatA }).catch(() => { /* already stopped */ });
      // A chat that does not settle is reported by the steps that use it next; the step's own failure is kept.
      await until(() => idle(chatA), "the approval chat to settle", 60).catch(() => { /* as above */ });
    }
    return true;
  });

  // 11. Queued behind a full computer: "Waiting for a free slot", then the working time from 0.
  await step("queuedChatWaitsThenTimesFromZero", async () => {
    const busy = await newChat("Holding the only slot");
    const queued = await newChat("Waiting its turn");
    await call("dashboard:sendChat", { key: KEY, id: busy, text: "LINGER 60" });
    let header: string;
    try {
      await until(async () => app.turnsOf(busy).some((turn) => turn.status === "running"), "the first chat running", 60);
      await openChat(queued);
      await type("hello after the queue");
      await press("Enter");
      await until(() => js<boolean>(`Boolean(${headerStatus("queued")}) && Boolean(document.querySelector('[data-step="waiting-for-slot"]'))`), "Waiting for a free slot", 30);
      header = await js<string>(`${headerStatus("queued")}.innerText`);
      await shot("state-waiting-for-slot.png");
      await sleep(4000);
    } finally {
      // The only slot is given back whatever happened, so the steps after this one are not queued too.
      await call("dashboard:stopChat", { key: KEY, id: busy }).catch(() => { /* already stopped */ });
    }
    await until(() => js<boolean>(`Boolean(${headerStatus("running")})`), "the queued chat starting", 60);
    const first = await js<string>(`${headerStatus("running")}.innerText`);
    await until(() => idle(queued), "the queued chat's reply", 60);
    const seconds = Number(first.match(/(\d+)s/)?.[1] ?? NaN);
    if (!header.includes("Waiting for a free slot") || !(seconds <= 3)) throw new Error(JSON.stringify({ header, first }));
    return { header, firstWorkingLabel: first };
  });

  // 12. Offline: said with the time, a message sent meanwhile waits in the chat, and goes once — and only once — when
  //     Perry is back. Then an answer lost on the way back: the resend is matched to the first.
  await step("offlineSendThenReconnectNoDuplicate", async () => {
    await openChat(chatB);
    const online = () => browser.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    let unsent: string;
    try {
      await browser.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-offline]'))`), "the offline note", 30);
      await type("sent while offline");
      await press("Enter");
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-pending="failed"] [data-unsent]'))`), "the unsent message", 30);
      unsent = await js<string>(`document.querySelector('[data-unsent]').innerText`);
      await shot("state-offline-unsent.png");
    } finally {
      // What follows needs the network whatever happened here.
      await online();
    }
    await until(async () => await userCount(chatB, "sent while offline") >= 1 && await idle(chatB), "the message sent after reconnecting", 90);
    await sleep(3000);
    const count = await userCount(chatB, "sent while offline");
    const leftover = await js<number>(`document.querySelectorAll('[data-pending="failed"]').length`);
    if (count !== 1 || leftover) throw new Error(JSON.stringify({ count, leftover, unsent }));
    return { unsent, server: count };
  });
  await step("lostAnswerResendIsMatched", async () => {
    await openChat(chatB);
    // The server takes the send and its answer is cut off, twice: the page asks again with the same request id, then
    // checks its receipt. One message either way.
    let dropped = 0;
    const off = browser.on("Fetch.requestPaused", (event: { requestId: string; request: { postData?: string } }) => {
      const send = event.request.postData?.includes('"dashboard:sendChat"');
      if (send && dropped < 2) { dropped++; void browser.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "ConnectionReset" }).catch(() => {}); }
      else void browser.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => {});
    });
    await browser.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/backend/call*", requestStage: "Response" }] });
    try {
      await type("answer lost on the way back");
      await press("Enter");
      await until(async () => await userCount(chatB, "answer lost on the way back") >= 1 && await idle(chatB), "the message whose answer was lost", 60);
      await sleep(3000);
    } finally {
      off();
      await browser.send("Fetch.disable");
    }
    const count = await userCount(chatB, "answer lost on the way back");
    const leftover = await js<number>(`document.querySelectorAll('[data-pending="failed"]').length`);
    if (dropped < 2 || count !== 1 || leftover) throw new Error(JSON.stringify({ dropped, count, leftover }));
    return { droppedAnswers: dropped, server: count };
  });

  // 13. Very long user message and code: wraps, never scrolls the page sideways.
  await step("veryLongContentFits", async () => {
    await openChat(chatB);
    const long = `${"word ".repeat(600)}\n\n${"unbroken".repeat(80)}`;
    await call("dashboard:sendChat", { key: KEY, id: chatB, text: long });
    await until(() => idle(chatB), "the long message's reply", 60);
    await sleep(1000);
    const overflow = await js<{ page: number; content: number }>(`({ page: document.documentElement.scrollWidth - document.documentElement.clientWidth, content: (() => { const s = document.getElementById('content'); return s.scrollWidth - s.clientWidth; })() })`);
    await js(`[...document.querySelectorAll('[data-role="user"]')].at(-1).scrollIntoView({ block: "start" }), true`);
    await shot("state-very-long-message.png");
    if (overflow.page > 0 || overflow.content > 0) throw new Error(JSON.stringify(overflow));
    return overflow;
  });

  check("noPageErrors", browser.errors.length === 0, browser.errors.slice(0, 5));
} catch (error) {
  if (error !== "perf only") check("completed", false, String(error instanceof Error ? error.stack : error).slice(0, 1500));
} finally {
  // The runner is stopped first, so nothing still writes inside the world while it is deleted.
  const passed = await app.finish(results);
  rmSync(world, { recursive: true, force: true });
  process.exitCode = passed ? 0 : 1;
}
