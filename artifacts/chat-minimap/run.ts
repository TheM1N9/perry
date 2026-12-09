/**
 * The chat's timeline minimap against one throwaway Perry: chats of 1, 5, 40 and 500 turns written straight into
 * its history, the real dashboard in headless Chrome, and every behaviour the rail has. See README.md.
 *   bun artifacts/chat-minimap/run.ts <outDir>
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { perry, REPO, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "chat-minimap"));
mkdirSync(OUT, { recursive: true });

const app = await perry({ name: "chat-minimap", outDir: OUT, engine: "grok", host: "127.0.0.1", runnerEnv: () => ({}), env: { PERRY_WAKE_DISABLED: "1" } });
const { BASE, KEY, check, until, notes } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

const only = process.argv.includes("--only") ? new Set(process.argv[process.argv.indexOf("--only") + 1].split(",")) : null;
const step = async (name: string, run: () => Promise<unknown>) => {
  if (only && !only.has(name)) return true;
  try { check(name, true, await run()); return true; }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    return false;
  }
};
const expect = (ok: boolean, what: string, seen?: unknown) => { if (!ok) throw new Error(`${what}: ${JSON.stringify(seen)}`); };

const userText = (turn: number) => `Turn ${turn}: **check** the \`build-${turn}\` step and [the log](https://example.com/log/${turn})`;
const userPlain = (turn: number) => `Turn ${turn}: check the build-${turn} step and the log`;
const replyText = (turn: number) => [
  `## Result ${turn}`, "", `The build for turn ${turn} passed. Here is what changed:`, "", `- the first fix for turn ${turn}`, "- the second fix", "",
  ...Array.from({ length: (turn % 4) + 1 }, () => "A paragraph of reply text long enough to wrap onto more than one line in the chat column, so turns differ in height the way real ones do."),
].join("\n");
const replyPlain = (turn: number) => `Result ${turn} The build for turn ${turn} passed. Here is what changed: the first fix for turn ${turn} the second fix`;

async function seed(title: string, turns: number) {
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id, title });
  const { threadId } = await call<{ threadId: string }>("conversations:getById", { id });
  const messages = Array.from({ length: turns }, (_, index) => [
    { role: "user", content: userText(index + 1) },
    { role: "assistant", content: replyText(index + 1) },
  ]).flat();
  for (let from = 0; from < messages.length; from += 200) await call("agentStore:saveMessages", { threadId, messages: messages.slice(from, from + 200) });
  return id;
}

type Browser = Awaited<ReturnType<typeof app.openBrowser>>;
let browser!: Browser;
const js = <T = any>(expression: string): Promise<T> => browser.evaluate(expression);
const shot = async (name: string, clip?: { x: number; y: number; width: number; height: number }) => {
  const image = await browser.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }) as { data: string };
  writeFileSync(join(OUT, name), Buffer.from(image.data, "base64"));
  return name;
};
const viewport = (width: number, height: number) => browser.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
const mouse = (type: "mouseMoved" | "mousePressed" | "mouseReleased", x: number, y: number, buttons = 0) =>
  browser.send("Input.dispatchMouseEvent", { type, x, y, buttons, ...(type === "mouseMoved" ? (buttons ? { button: "left" } : {}) : { button: "left", clickCount: 1 }) });
const key = async (name: string) => {
  const codes: Record<string, number> = { ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, Enter: 13, Escape: 27 };
  for (const type of ["rawKeyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: codes[name] });
};

const MINIMAP = `document.querySelector('[data-testid="timeline-minimap"]')`;
const RAIL_BUTTON = `${MINIMAP}?.querySelector('button[aria-label^="Jump to message"]')`;
/** The rail, its strips, the preview, and where each message row sits against the chat. */
const state = () => js<{
  present: boolean; display: string; opacity: string; persistent: string | null; rail: { left: number; top: number; width: number; height: number } | null;
  railPointerEvents: string | null; strips: Array<{ inView: boolean; scale: number }>; preview: { user: string; reply: string } | null; label: string | null;
  rows: Array<{ top: number; bottom: number }>; view: { top: number; bottom: number }; scrollTop: number; atEnd: boolean;
}>(`(() => {
  const minimap = ${MINIMAP};
  const button = ${RAIL_BUTTON};
  const scroller = document.getElementById("content");
  const view = scroller.getBoundingClientRect();
  const userRows = [...scroller.querySelectorAll('[data-role="user"][data-message-id]')];
  const preview = minimap?.querySelector("[data-minimap-preview]");
  return {
    present: Boolean(minimap),
    display: minimap ? getComputedStyle(minimap).display : "none",
    opacity: minimap ? getComputedStyle(minimap).opacity : "0",
    persistent: minimap?.dataset.persistentGutter ?? null,
    rail: button ? (({ left, top, width, height }) => ({ left, top, width, height }))(button.getBoundingClientRect()) : null,
    railPointerEvents: button ? getComputedStyle(button.parentElement).pointerEvents : null,
    strips: [...(minimap?.querySelectorAll("[data-minimap-strip]") ?? [])].map((strip) => ({ inView: strip.dataset.inView === "true", scale: Number(getComputedStyle(strip).scale.split(" ")[0]) || 1 })),
    preview: preview ? { user: preview.firstElementChild.children[0]?.textContent ?? "", reply: preview.firstElementChild.children[1]?.textContent ?? "" } : null,
    label: button?.getAttribute("aria-label") ?? null,
    rows: userRows.map((row) => { const r = row.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }),
    view: { top: view.top, bottom: view.top + scroller.clientHeight },
    scrollTop: scroller.scrollTop,
    atEnd: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1,
  };
})()`);
/** Where item `index` of `count` sits on the rail. */
const railPoint = (rail: { left: number; top: number; height: number }, index: number, count: number) => ({ x: rail.left + 6, y: rail.top + (count > 1 ? (index / (count - 1)) * rail.height : 0) });
/** Wait until the chat stops scrolling. */
const settle = async () => {
  let last = -1;
  for (let i = 0; i < 60; i++) {
    const now = await js<number>(`document.getElementById("content").scrollTop`);
    if (Math.abs(now - last) < 0.5) return now;
    last = now;
    await sleep(100);
  }
  return last;
};
/** The user rows in view by geometry, as the rail should flag them (a turn spans its message up to the next one). */
const turnsInView = (s: Awaited<ReturnType<typeof state>>) => s.rows.map((row, index) => row.top < s.view.bottom && (s.rows[index + 1]?.top ?? Infinity) > s.view.top);
const offsetOf = (s: Awaited<ReturnType<typeof state>>, index: number) => Math.round(s.rows[index].top - s.view.top);

/** Open a chat with every turn loaded: the chat reads 50 messages at a time, and the rail maps the turns that are loaded. */
async function openChatPage(id: string, turns: number) {
  await browser.send("Page.navigate", { url: `${BASE}/chat/${id}` });
  await until(() => js<boolean>(`document.querySelectorAll('[data-role="user"][data-message-id]').length >= ${Math.min(turns, 25)}`), `chat ${id} rendered`, 60);
  await sleep(800);
  if (turns <= 40) await loadEverything(turns);
}
async function loadEverything(turns: number) {
  for (let i = 0; i < 40; i++) {
    const count = await js<number>(`document.querySelectorAll('[data-role="user"][data-message-id]').length`);
    if (count >= turns) return count;
    await js(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Load earlier messages"))?.click(); true`);
    await until(() => js<boolean>(`document.querySelectorAll('[data-role="user"][data-message-id]').length > ${count}`), "an earlier page", 30);
  }
  throw new Error("history never finished loading");
}
const setTheme = async (theme: "light" | "dark") => {
  await js(`localStorage.setItem("perry.theme", "${theme}"); true`);
  await browser.send("Page.reload");
  await sleep(1500);
};

const ids: Record<string, string> = {};
const metrics = async (): Promise<{ JSEventListeners: number; Nodes: number }> => {
  await browser.send("HeapProfiler.collectGarbage");
  const { metrics: list } = await browser.send("Performance.getMetrics") as { metrics: Array<{ name: string; value: number }> };
  const value = (name: string) => list.find((m) => m.name === name)?.value ?? Number.NaN;
  return { JSEventListeners: value("JSEventListeners"), Nodes: value("Nodes") };
};
const windowListeners = async () => {
  const { result } = await browser.send("Runtime.evaluate", { expression: "window" }) as { result: { objectId: string } };
  const { listeners } = await browser.send("DOMDebugger.getEventListeners", { objectId: result.objectId }) as { listeners: Array<{ type: string }> };
  const counts: Record<string, number> = {};
  for (const listener of listeners) if (["mousemove", "mouseup", "pointerdown", "keydown", "wheel", "scroll"].includes(listener.type)) counts[listener.type] = (counts[listener.type] ?? 0) + 1;
  return counts;
};
const clickLink = (id: string) => js(`(() => { const link = document.querySelector('a[href="/chat/${id}"]'); link.click(); return Boolean(link); })()`);

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  await call("dashboard:skipOnboarding", { key: KEY });
  ids.one = await seed("One turn", 1);
  ids.five = await seed("Five turns", 5);
  ids.forty = await seed("Forty turns", 40);
  ids.many = await seed("Five hundred turns", 500);
  browser = await app.openBrowser();
  await browser.send("Performance.enable");
  await setTheme("light");
  await viewport(1440, 900);
  notes.pointerFine = await js(`matchMedia("(pointer: fine)").matches`);

  await step("belowMinimumHasNoRail", async () => {
    await openChatPage(ids.one, 1);
    const s = await state();
    expect(!s.present && s.rows.length === 1, "a one-turn chat shows no rail", s);
    return { rows: s.rows.length, rail: s.present };
  });

  await step("oneStripPerTurn", async () => {
    await openChatPage(ids.five, 5);
    const five = await state();
    expect(five.present && five.display === "block" && five.strips.length === 5 && five.persistent === "true", "five strips, always visible in a wide gutter", five);
    await openChatPage(ids.forty, 40);
    const forty = await state();
    expect(forty.strips.length === 40 && Math.round(forty.rail!.height) === 39 * 8, "forty strips 8px apart", { strips: forty.strips.length, rail: forty.rail });
    await shot("rail-40-light-1440.png");
    return { five: five.strips.length, forty: forty.strips.length, railHeight: forty.rail!.height };
  });

  await step("groupedWhenTheRailIsShort", async () => {
    await openChatPage(ids.many, 500);
    const loaded = await loadEverything(500);
    await sleep(500);
    const s = await state();
    const capacity = Math.floor(s.rail!.height / 5) + 1;
    expect(loaded === 500 && s.strips.length === Math.min(500, Math.max(2, capacity)) && s.strips.length < 500, "500 turns share the strips that fit", { loaded, strips: s.strips.length, capacity, rail: s.rail });
    return { turns: loaded, strips: s.strips.length, railHeight: Math.round(s.rail!.height) };
  });

  await step("inViewFlagsFollowScrolling", async () => {
    const seen = [];
    for (const fraction of [0, 0.37, 0.71, 1]) {
      await js(`(() => { const s = document.getElementById("content"); s.scrollTop = (s.scrollHeight - s.clientHeight) * ${fraction}; return true; })()`);
      await sleep(250);
      const s = await state();
      const truth = turnsInView(s);
      // Each strip is lit when any of the turns it stands for is on screen.
      const expected = s.strips.map((_, mark) => truth.some((inView, item) => inView && Math.round((item / (truth.length - 1)) * (s.strips.length - 1)) === mark));
      const lit = s.strips.map((strip) => strip.inView);
      expect(JSON.stringify(lit) === JSON.stringify(expected), `in-view strips at ${fraction}`, { lit: lit.flatMap((v, i) => v ? [i] : []), expected: expected.flatMap((v, i) => v ? [i] : []) });
      seen.push({ fraction, lit: lit.flatMap((v, i) => v ? [i] : []) });
    }
    return seen;
  });

  await step("scrollingCostsNoLongTasksOrRowRenders", async () => {
    const measured = await js(`new Promise((resolve) => {
      const scroller = document.getElementById("content");
      const lane = scroller.firstElementChild;
      const longTasks = [];
      const observer = new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((entry) => Math.round(entry.duration))));
      observer.observe({ type: "longtask" });
      let rowMutations = 0;
      const mutations = new MutationObserver((records) => { rowMutations += records.length; });
      mutations.observe(lane, { subtree: true, childList: true, attributes: true, characterData: true });
      const original = Element.prototype.getBoundingClientRect;
      let reads = 0, maxReads = 0, frames = 0;
      Element.prototype.getBoundingClientRect = function () { reads++; return original.call(this); };
      scroller.scrollTop = 0;
      const start = performance.now();
      const frameTimes = [];
      let last = start;
      const tick = (now) => {
        frameTimes.push(now - last); last = now;
        maxReads = Math.max(maxReads, reads); reads = 0; frames++;
        scroller.scrollTop += 60;
        if (now - start < 4000) requestAnimationFrame(tick);
        else {
          Element.prototype.getBoundingClientRect = original;
          observer.disconnect(); mutations.disconnect();
          frameTimes.sort((a, b) => a - b);
          resolve({ frames, longTasks, rowMutations, maxRectReadsPerFrame: maxReads, p95FrameMs: Math.round(frameTimes[Math.floor(frameTimes.length * 0.95)] * 10) / 10 });
        }
      };
      requestAnimationFrame(tick);
    })`);
    expect(measured.longTasks.length === 0 && measured.rowMutations === 0 && measured.maxRectReadsPerFrame <= 40, "no long tasks, no row re-renders, O(log n) reads", measured);
    return measured;
  });

  await step("hoverPreviewAndFisheye", async () => {
    await openChatPage(ids.five, 5);
    const before = await state();
    const point = railPoint(before.rail!, 2, 5);
    await mouse("mouseMoved", point.x, point.y);
    await sleep(400);
    const s = await state();
    expect(s.preview?.user === userPlain(3), "the preview names the hovered message", s.preview);
    expect(Boolean(s.preview?.reply.startsWith(replyPlain(3))), "and starts Perry's reply", s.preview);
    const scales = s.strips.map((strip) => Math.round(strip.scale * 1000) / 1000);
    expect(JSON.stringify(scales) === JSON.stringify([0.417, 0.667, 1, 0.667, 0.417]), "the fisheye scales strips by distance", scales);
    expect(s.label === `Jump to message: ${userPlain(3)}`, "the rail's label names the message", s.label);
    await shot("hover-five-light-1440.png");
    await mouse("mouseMoved", point.x, before.rail!.top);
    await sleep(400);
    const atTop = (await state()).strips.map((strip) => Math.round(strip.scale * 1000) / 1000);
    expect(JSON.stringify(atTop) === JSON.stringify([1, 0.667, 0.417, 0.333, 0.333]), "a far strip shrinks to a third", atTop);
    await mouse("mouseMoved", 700, 400);
    await sleep(300);
    expect((await state()).preview === null, "leaving the rail hides the preview", null);
    return { preview: s.preview, scales, atTop };
  });

  await step("clickJumpsToTheTargetOffset", async () => {
    await openChatPage(ids.forty, 40);
    const s = await state();
    const point = railPoint(s.rail!, 9, 40);
    await mouse("mouseMoved", point.x, point.y);
    await js(`(() => { window.__scrolls = []; document.getElementById("content").addEventListener("scroll", (e) => window.__scrolls.push(Math.round(e.target.scrollTop))); return true; })()`);
    await mouse("mousePressed", point.x, point.y, 1);
    await mouse("mouseReleased", point.x, point.y);
    const right = await js<number>(`document.getElementById("content").scrollTop`);
    await settle();
    const after = await state();
    const scrolls = await js<number[]>(`window.__scrolls.filter((_, i, a) => i % 5 === 0 || i === a.length - 1)`);
    expect(Math.abs(offsetOf(after, 9) - 24) <= 2, "turn 10 sits 24px below the top", { offset: offsetOf(after, 9), before: s.scrollTop, rightAfterClick: right, settled: after.scrollTop, scrolls, rows: after.rows.length });
    return { offset: offsetOf(after, 9) };
  });

  await step("chevronsStepATurn", async () => {
    const press = async (label: string) => {
      const rect = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector('button[aria-label="${label}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await mouse("mouseMoved", rect.x, rect.y);
      await sleep(700);
      const tooltip = await js<string>(`document.querySelector('[data-slot="tooltip-content"]')?.textContent ?? ""`);
      await mouse("mousePressed", rect.x, rect.y, 1);
      await mouse("mouseReleased", rect.x, rect.y);
      await settle();
      return tooltip;
    };
    const nextTip = await press("Next turn");
    const afterNext = await state();
    expect(Math.abs(offsetOf(afterNext, 10) - 24) <= 2 && nextTip === "Next turn", "Next turn lands turn 11 at the offset, with its tooltip", { offset: offsetOf(afterNext, 10), nextTip });
    const previousTip = await press("Previous turn");
    const afterPrevious = await state();
    expect(Math.abs(offsetOf(afterPrevious, 9) - 24) <= 2 && previousTip === "Previous turn", "Previous turn goes back to turn 10", { offset: offsetOf(afterPrevious, 9), previousTip });
    await js(`(() => { const s = document.getElementById("content"); s.scrollTop = s.scrollHeight; return true; })()`);
    await sleep(300);
    const disabled = await js<boolean>(`document.querySelector('button[aria-label="Next turn"]').disabled`);
    expect(disabled, "Next turn is off at the end of the chat", disabled);
    return { next: offsetOf(afterNext, 10), previous: offsetOf(afterPrevious, 9), nextOffAtEnd: disabled };
  });

  await step("keyboard", async () => {
    await js(`${RAIL_BUTTON}.focus(); true`);
    await sleep(150);
    const focused = (await state()).preview?.user;
    await key("ArrowUp");
    const up = (await state()).preview?.user;
    await key("Home");
    const home = (await state()).preview?.user;
    await key("ArrowDown");
    const down = (await state()).preview?.user;
    await key("End");
    const end = (await state()).preview?.user;
    await key("Escape");
    const escaped = (await state()).preview;
    await key("Home");
    await key("Enter");
    await settle();
    const jumped = await state();
    // Focus starts on the current turn: the first message on screen at the end of the chat.
    const current = Number(/^Turn (\d+):/.exec(focused ?? "")?.[1]);
    expect(current >= 30 && up === userPlain(current - 1) && home === userPlain(1) && down === userPlain(2) && end === userPlain(40) && escaped === null, "arrows, Home, End and Escape move and dismiss the preview", { focused, up, home, down, end, escaped });
    expect(Math.abs(offsetOf(jumped, 0) - 24) <= 2, "Enter jumps to the first turn", { offset: offsetOf(jumped, 0) });
    return { focused, up, home, down, end, escaped, enterOffset: offsetOf(jumped, 0) };
  });

  await step("wheelOverTheRailScrollsTheChat", async () => {
    const s = await state();
    const point = railPoint(s.rail!, 20, 40);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY: 400 });
    const after = await settle();
    expect(after - s.scrollTop > 300, "the chat scrolled", { before: s.scrollTop, after });
    return { before: Math.round(s.scrollTop), after: Math.round(after) };
  });

  await step("textSelectionDragPassesThrough", async () => {
    await openChatPage(ids.forty, 40);
    await js(`(() => { const s = document.getElementById("content"); s.scrollTop = (s.scrollHeight - s.clientHeight) / 2; return true; })()`);
    await sleep(300);
    const s = await state();
    const start = await js<{ x: number; y: number }>(`(() => { const p = [...document.querySelectorAll('[data-role="assistant"] p')].find((p) => { const r = p.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 250; }); const r = p.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 8 }; })()`);
    await mouse("mouseMoved", start.x, start.y);
    await mouse("mousePressed", start.x, start.y, 1);
    const railMiddle = s.rail!.top + s.rail!.height / 2;
    for (const [x, y] of [[start.x - 150, start.y], [start.x - 300, railMiddle], [s.rail!.left + 20, railMiddle], [s.rail!.left + 6, railMiddle]]) await mouse("mouseMoved", x, y, 1);
    const during = await state();
    await mouse("mouseMoved", 4, start.y - 60, 1);
    await mouse("mouseReleased", 4, start.y - 60);
    await sleep(100);
    const selected = await js<number>(`getSelection().toString().length`);
    const after = await state();
    expect(during.railPointerEvents === "none" && during.preview === null && selected > 20 && after.railPointerEvents === "auto", "the drag keeps selecting through the rail, which comes back after", { during: during.railPointerEvents, preview: during.preview, selected, after: after.railPointerEvents });
    await js(`getSelection().removeAllRanges(); true`);
    return { duringDrag: during.railPointerEvents, selectedCharacters: selected, afterDrag: after.railPointerEvents };
  });

  await step("noListenersLeftAfterLeaving", async () => {
    /** Open the forty-turn chat from the one-turn chat, use the rail, and leave mid-press. */
    const cycle = async () => {
      await clickLink(ids.forty);
      await until(() => js<boolean>(`Boolean(${RAIL_BUTTON})`), "the forty-turn rail", 30);
      await sleep(500);
      const s = await state();
      const point = railPoint(s.rail!, 5, s.strips.length);
      await mouse("mouseMoved", point.x, point.y);
      await browser.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY: 120 });
      // Leave mid-press: the rail is watching for the button's release when it unmounts.
      await mouse("mousePressed", point.x, point.y, 1);
      const pressed = await windowListeners();
      await clickLink(ids.one);
      await until(() => js<boolean>(`!${MINIMAP} && document.querySelectorAll('[data-role="user"][data-message-id]').length === 1`), "back in the one-turn chat", 30);
      await sleep(500);
      const left = { ...(await metrics()), window: await windowListeners() };
      await mouse("mouseReleased", point.x, point.y);
      return { pressed, left };
    };
    await openChatPage(ids.one, 1);
    // The first visit loads the chat's other components once; the count is taken after it.
    await cycle();
    const baseline = { ...(await metrics()), window: await windowListeners() };
    const cycles = [await cycle(), await cycle(), await cycle()];
    expect(cycles.every(({ pressed }) => (pressed.mouseup ?? 0) > (baseline.window.mouseup ?? 0)), "each press added a release watch", { baseline: baseline.window, pressed: cycles.map((c) => c.pressed) });
    expect(cycles.every(({ left }) => left.JSEventListeners <= baseline.JSEventListeners && JSON.stringify(left.window) === JSON.stringify(baseline.window)), "leaving the chat removes every listener the rail added", { baseline, left: cycles.map((c) => c.left) });
    return { baseline, whilePressed: cycles[0].pressed, afterEachLeave: cycles.map((c) => c.left) };
  });

  await step("reducedMotion", async () => {
    await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await openChatPage(ids.forty, 40);
    const s = await state();
    // The dashboard's reduced-motion policy (app/globals.css): colour and opacity may still fade, nothing moves,
    // grows or scrolls smoothly. So a strip may keep an opacity transition, but none on its transform or size.
    const transition = await js<string>(`getComputedStyle(${MINIMAP}.querySelector("[data-minimap-strip]")).transitionProperty`);
    const scrollBehavior = await js<string>(`getComputedStyle(document.getElementById("content")).scrollBehavior`);
    /** Animations running now on the rail or in the chat that move something: a transition of a moving property, or a keyframe animation on the rail. */
    const moving = () => js<string[]>(`(() => {
      const minimap = ${MINIMAP}; const scroller = document.getElementById("content");
      const MOVES = /^(all|transform|translate|scale|rotate|top|left|right|bottom|inset|width|height|margin)/;
      return document.getAnimations().flatMap((animation) => {
        const target = animation.effect?.target;
        if (!(target instanceof Element) || !(minimap?.contains(target) || scroller.contains(target))) return [];
        if (animation.transitionProperty) return MOVES.test(animation.transitionProperty) ? ["transition " + animation.transitionProperty] : [];
        return minimap?.contains(target) ? ["animation " + (animation.animationName ?? "?")] : [];
      });
    })()`);
    const point = railPoint(s.rail!, 4, 40);
    await mouse("mouseMoved", point.x, point.y);
    await sleep(30);
    const onHover = await moving();
    await mouse("mousePressed", point.x, point.y, 1);
    await mouse("mouseReleased", point.x, point.y);
    await sleep(50);
    const onJump = await moving();
    const at = offsetOf(await state(), 4);
    await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    const result = { transition, scrollBehavior, onHover, onJump, offsetAfter50ms: at };
    const movingTransition = transition.split(",").map((name) => name.trim()).some((name) => /^(all|transform|translate|scale|rotate|width|height)/.test(name));
    expect(!movingTransition && scrollBehavior !== "smooth" && onHover.length === 0 && onJump.length === 0 && Math.abs(at - 24) <= 2,
      "nothing moves (fades may stay), and the jump lands at once", result);
    return result;
  });

  await step("coarsePointerHidesTheRail", async () => {
    await browser.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await openChatPage(ids.forty, 40);
    const coarse = await js<boolean>(`matchMedia("(pointer: coarse)").matches`);
    const s = await state();
    await browser.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    expect(coarse && s.display === "none", "a touch screen gets no rail", { coarse, display: s.display });
    return { coarse, display: s.display };
  });

  await step("gutterRules", async () => {
    const seen: Record<string, unknown> = {};
    for (const [name, width, height] of [["desktop", 1440, 900], ["desktopApp", 1280, 840], ["noGutter", 1000, 800]] as const) {
      await viewport(width, height);
      await openChatPage(ids.forty, 40);
      const s = await state();
      const gutter = await js<number>(`Math.floor(document.getElementById("content").firstElementChild.getBoundingClientRect().left - document.getElementById("content").getBoundingClientRect().left)`);
      seen[name] = { width, height, gutter, persistent: s.persistent, opacity: s.opacity, railWidth: s.rail?.width, pointerEvents: s.railPointerEvents };
      if (gutter >= 48) expect(s.persistent === "true" && s.opacity === "1", `${name}: a wide gutter keeps the rail visible`, seen[name]);
      if (gutter < 1) expect(s.persistent === "false" && s.railPointerEvents === "none", `${name}: no gutter, no hover target`, seen[name]);
    }
    // A gutter under 46px: an 8px hover target at the edge, revealed on hover.
    let narrow: { width: number; gutter: number } | null = null;
    for (let width = 1200; width >= 900 && !narrow; width -= 10) {
      await viewport(width, 800);
      await sleep(150);
      const gutter = await js<number>(`Math.floor(document.getElementById("content").firstElementChild.getBoundingClientRect().left - document.getElementById("content").getBoundingClientRect().left)`);
      if (gutter >= 10 && gutter < 46) narrow = { width, gutter };
    }
    expect(narrow !== null, "found a narrow gutter", narrow);
    await sleep(300);
    const hidden = await state();
    await mouse("mouseMoved", hidden.rail!.left + 3, hidden.rail!.top + hidden.rail!.height / 2);
    await sleep(400);
    const revealed = await state();
    expect(hidden.persistent === "false" && hidden.opacity === "0" && Math.round(hidden.rail!.width) === 8 && revealed.opacity === "1" && revealed.preview !== null, "the narrow gutter reveals the rail on hover", { narrow, hidden: hidden.opacity, revealed: revealed.opacity, railWidth: hidden.rail!.width });
    await mouse("mouseMoved", 700, 300);
    seen.narrow = { ...narrow, hiddenOpacity: hidden.opacity, revealedOpacity: revealed.opacity, railWidth: hidden.rail!.width };
    return seen;
  });

  await step("lightAndDarkAtTwoWidths", async () => {
    const shots: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      for (const [label, width, height] of [["1440", 1440, 900], ["desktop-app-1280x840", 1280, 840]] as const) {
        await viewport(width, height);
        await setTheme(theme);
        await openChatPage(ids.forty, 40);
        await sleep(500);
        const s = await state();
        const point = railPoint(s.rail!, 20, 40);
        await mouse("mouseMoved", point.x, point.y);
        await sleep(400);
        const hovered = await state();
        expect(hovered.preview?.user === userPlain(21), `${theme} ${label}: the preview`, hovered.preview);
        shots.push(await shot(`hover-${theme}-${label}.png`));
        shots.push(await shot(`hover-${theme}-${label}-rail.png`, { x: Math.round(s.rail!.left - 40), y: Math.max(0, point.y - 160), width: 480, height: 320 }));
        await mouse("mouseMoved", width - 100, 300);
      }
    }
    await setTheme("light");
    return shots;
  });

  await step("hoverFisheyeRecording", async () => {
    await viewport(1440, 900);
    await openChatPage(ids.forty, 40);
    const s = await state();
    const frames = join(OUT, "frames");
    rmSync(frames, { recursive: true, force: true });
    mkdirSync(frames);
    let saved = 0;
    const clip = { x: Math.round(s.rail!.left - 40), y: Math.round(s.rail!.top - 120), width: 480, height: Math.round(s.rail!.height + 240) };
    const sweep = [...Array.from({ length: 40 }, (_, i) => i), ...Array.from({ length: 40 }, (_, i) => 39 - i)];
    for (const index of sweep) {
      const point = railPoint(s.rail!, index, 40);
      await mouse("mouseMoved", point.x, point.y);
      for (const delay of [30, 60]) {
        await sleep(delay);
        const image = await browser.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } }) as { data: string };
        writeFileSync(join(frames, `${String(saved++).padStart(4, "0")}.png`), Buffer.from(image.data, "base64"));
      }
    }
    const ffmpeg = process.env.PERRY_E2E_FFMPEG ?? "ffmpeg";
    const made = spawnSync(ffmpeg, ["-y", "-loglevel", "error", "-framerate", "20", "-i", join(frames, "%04d.png"), "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", join(OUT, "hover-fisheye.mp4")], { encoding: "utf8" });
    const contact = spawnSync(ffmpeg, ["-y", "-loglevel", "error", "-i", join(frames, "%04d.png"), "-vf", "select=not(mod(n\\,16)),scale=240:-1,tile=5x2", "-frames:v", "1", join(OUT, "hover-fisheye-contact.png")], { encoding: "utf8" });
    const count = readdirSync(frames).length;
    if (made.status === 0) rmSync(frames, { recursive: true, force: true });
    expect(count > 100, "frames captured", count);
    return { frames: count, video: made.status === 0 ? "hover-fisheye.mp4" : `ffmpeg failed: ${made.stderr || made.error}`, contactSheet: contact.status === 0 ? "hover-fisheye-contact.png" : "none" };
  });

  notes.browserErrors = browser.errors.slice(0, 20);
} catch (error) {
  check("run", false, String(error instanceof Error ? error.stack : error).slice(0, 2000));
}
process.exit((await app.finish({ chats: ids })) ? 0 : 1);
