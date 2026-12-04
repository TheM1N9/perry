// Perry's UI foundations, checked in the built dashboard: tokens, motion, numerals, layout shift. Failure inventory: README.md.
// Run `pnpm build` first.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { perry, REPO, sleep } from "../engine-acp/harness";

const output = resolve(process.argv[2] ?? "node_modules/.cache/ux-foundations");

// ---------------------------------------------------------------------------------------------------------------
// 1. Stray values: in the source that owns them, and in what the build ships.
// ---------------------------------------------------------------------------------------------------------------

const walk = (dir: string, keep: (file: string) => boolean): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path, keep) : keep(path) ? [path] : [];
});

/** A literal where a token belongs. Each pattern is what a token replaces; `allow` is what may stay, and why. */
const SOURCE_PATTERNS: Array<{ kind: string; pattern: RegExp }> = [
  { kind: "hex colour", pattern: /(?<![\w&/-])#[0-9a-fA-F]{3,8}\b(?![\w-])/g },
  { kind: "raw duration", pattern: /\bduration-(?:\d+|\[[^\]]+\])/g },
  { kind: "raw easing", pattern: /\bease-\[[^\]]+\]|cubic-bezier\([^)]*\)/g },
  { kind: "raw radius", pattern: /\brounded(?:-[a-z]{1,2})?-\[(?:\d+(?:\.\d+)?px|min\([^\]]*\))\]/g },
  { kind: "raw shadow", pattern: /\bshadow-\[[^\]]+\]/g },
];
/** Lines that may keep a literal: token definitions, and art whose colours are the drawing itself. */
const SOURCE_ALLOW: Array<{ file: RegExp; line?: RegExp; why: string }> = [
  { file: /app\/globals\.css$/, line: /^\s*--|cubic-bezier\(0\.(23|55|77|32)/, why: "the token definitions themselves" },
  { file: /app\/control-utilities\.css$/, why: "vendored shadcn utilities (scroll fades use #000 as a mask, not a colour)" },
  { file: /app\/layout\.tsx$/, line: /color: "#/, why: "the browser's theme-color, which takes a literal" },
  { file: /lib\/motion\.ts$/, why: "the motion tokens for the motion library" },
  { file: /components\/dashboard\/platypus-art\.tsx$/, why: "the mascot's own drawing" },
  { file: /components\/dashboard\/provider-icon\.tsx$/, why: "other companies' logo colours" },
  { file: /components\/ui\/code-block\.tsx$/, line: /#/, why: "Shiki's theme colours" },
  { file: /app\/ux-gallery\//, why: "the gallery" },
  { file: /components\/ui\/tooltip\.tsx$/, line: /rounded-\[2px\]/, why: "the tooltip's arrow, a drawing detail" },
  { file: /components\/ui\/sidebar\.tsx$/, line: /shadow-\[0_0_0_1px_var\(--sidebar-/, why: "the outline variant's 1px ring, in token colours" },
];

/**
 * CLS as web-vitals defines it: shifts are grouped into session windows (a gap over 1 s, or a window over 5 s, starts
 * a new one), and the score is the largest window's sum, not the sum of every shift.
 */
function sessionWindowCls(shifts: Array<{ at: number; value: number }>) {
  let largest = 0, sum = 0, first = -Infinity, last = -Infinity;
  for (const { at, value } of [...shifts].sort((a, b) => a.at - b.at)) {
    if (at - last > 1000 || at - first > 5000) { sum = 0; first = at; }
    sum += value; last = at;
    largest = Math.max(largest, sum);
  }
  return largest;
}

function scanSource() {
  const files = [...walk(join(REPO, "components"), (f) => /\.(tsx?|css)$/.test(f)), ...walk(join(REPO, "app"), (f) => /\.(tsx?|css)$/.test(f))];
  const found: Array<{ file: string; line: number; kind: string; value: string }> = [];
  for (const path of files) {
    const file = relative(REPO, path).replaceAll("\\", "/"); // Windows separators, so the slash-based allowlists match.
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((text, index) => {
      // Comments and URLs carry # without being colours (an issue number, an anchor).
      if (/^\s*(\*|\/\*|\/\/)/.test(text)) return;
      const code = text.replace(/\/\/.*$|\/\*.*?\*\/|https?:\/\/\S+|&#\w+;/g, "");
      for (const { kind, pattern } of SOURCE_PATTERNS) {
        for (const match of code.matchAll(pattern)) {
          if (SOURCE_ALLOW.some((allow) => allow.file.test(file) && (!allow.line || allow.line.test(text)))) continue;
          found.push({ file, line: index + 1, kind, value: match[0] });
        }
      }
    });
  }
  const area = (file: string) => file.startsWith("components/ui/") || file === "app/globals.css" ? "foundations" : file.split("/").slice(0, 3).join("/");
  const byArea: Record<string, Record<string, number>> = {};
  for (const item of found) {
    const bucket = (byArea[area(item.file)] ??= {});
    bucket[item.kind] = (bucket[item.kind] ?? 0) + 1;
  }
  return { found, byArea, foundations: found.filter((item) => area(item.file) === "foundations") };
}

/** The shipped CSS: every duration, easing, radius and colour literal, outside the custom properties that define tokens. */
function scanBuild() {
  const cssFiles = walk(join(REPO, ".next", "static"), (f) => f.endsWith(".css"));
  const jsFiles = walk(join(REPO, ".next", "static"), (f) => f.endsWith(".js"));
  const css = cssFiles.map((f) => readFileSync(f, "utf8")).join("\n");
  const durations: Record<string, number> = {};
  const easings: Record<string, number> = {};
  const radii: Record<string, number> = {};
  const colours: Record<string, number> = {};
  const count = (into: Record<string, number>, value: string) => { into[value] = (into[value] ?? 0) + 1; };
  for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/g)) {
    if (property.startsWith("--")) continue;
    if (/^(transition|animation)/.test(property)) {
      for (const [d] of value.matchAll(/(?<![\w.-])\d*\.?\d+m?s\b/g)) count(durations, d);
      for (const [e] of value.matchAll(/cubic-bezier\([^)]*\)|\b(?:ease-in-out|ease-in|ease-out|linear|ease)\b(?![-\w])/g)) count(easings, e.replace(/\s+/g, ""));
    }
    if (/radius$/.test(property)) for (const [r] of value.matchAll(/(?<![\w.-])\d*\.?\d+(?:px|rem)\b/g)) count(radii, r);
    if (!/^(mask|-webkit-mask)/.test(property)) for (const [c] of value.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) count(colours, c.toLowerCase());
  }
  const js = jsFiles.map((f) => readFileSync(f, "utf8")).join("\n");
  const jsBeziers: Record<string, number> = {};
  for (const [b] of js.matchAll(/cubic-bezier\([^)]*\)/g)) count(jsBeziers, b.replace(/\s+/g, ""));
  const tokens = {
    easeOut: /--ease-out:\s*cubic-bezier\(0?\.23,\s*1,\s*0?\.32,\s*1\)/.test(css),
    easeIn: /--ease-in:\s*cubic-bezier\(0?\.55,\s*0,\s*1,\s*0?\.45\)/.test(css),
  };
  // Classes only the landing page (site/), the film or the pet's standalone pages use: Tailwind must not be reading them.
  const foreignClasses = ["bg-\\[\\#1b1c1e\\]", "text-\\[\\#7cc4ff\\]", "text-\\[\\#ff8ab8\\]", "hover\\:bg-\\[\\#0a6a61\\]"].filter((cls) => css.includes(`.${cls}`));
  return { cssFiles: cssFiles.length, jsFiles: jsFiles.length, durations, easings, radii, colours, jsBeziers, tokens, foreignClasses };
}

/** Durations that are tokens (or a token's 1ms stand-in for scroll-driven animations, or no time at all). */
const TOKEN_DURATIONS = new Set(["0s", "0ms", "1ms", ".1s", "0.1s", "100ms", ".15s", "0.15s", "150ms", ".2s", "0.2s", "200ms", ".3s", "0.3s", "300ms"]);
/** Durations a library ships that Perry doesn't set: Tailwind's spin, ping and pulse loops, and xterm's scrollbar fade. */
const LIBRARY_DURATIONS = new Set(["1s", "2s", ".8s", "0.8s"]);
/** Durations still written raw in files other agents own, each handed off in the PR. A new one fails the check. */
const HANDED_OFF_DURATIONS: Record<string, string> = {
  ".5s": "components/dashboard/chat/panel/details.tsx duration-500 (chat, B)",
  "75ms": "components/pet/voice.tsx duration-75 (desktop, F)",
};

// ---------------------------------------------------------------------------------------------------------------
// 2. The dashboard in headless Chrome.
// ---------------------------------------------------------------------------------------------------------------

const app = await perry({ name: "ux-foundations", outDir: output, engine: null, runnerEnv: () => ({}),
  env: { PERRY_WAKE_DISABLED: "1", PERRY_UX_GALLERY: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" } });
const { BASE, KEY, check, notes, call, until } = app;

app.start("server");
let passed = false;
try {
  // Inside the try, so a missing build is recorded and finish() still removes the temporary home.
  const source = scanSource();
  const build = scanBuild();
  notes.sourceStrays = { byArea: source.byArea, foundations: source.foundations, all: source.found };
  notes.build = build;
  check("components/ui and globals.css carry no stray colour, duration, easing, radius or shadow", source.foundations.length === 0, source.foundations);
  const strayDurations = Object.keys(build.durations).filter((d) => !TOKEN_DURATIONS.has(d) && !LIBRARY_DURATIONS.has(d) && !(d in HANDED_OFF_DURATIONS));
  check("every duration in the built CSS is a token, a library default, or handed off", strayDurations.length === 0,
    { strayDurations, handedOff: Object.fromEntries(Object.entries(HANDED_OFF_DURATIONS).filter(([d]) => d in build.durations)), all: build.durations });
  check("the built CSS defines the motion tokens", build.tokens.easeOut && build.tokens.easeIn, build.tokens);
  check("the built CSS carries no class from the landing page, the film or the pet's own pages", build.foreignClasses.length === 0, build.foreignClasses);

  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok), "production server");
  await call("dashboard:skipOnboarding", { key: KEY });
  const chat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: chat, title: "Foundations probe" });
  const thread = (await call<{ threadId: string }>("conversations:getById", { id: chat })).threadId;
  await call("agentStore:saveMessages", { threadId: thread, messages: [
    { role: "user", content: "How many receipts did I file in November?" },
    { role: "assistant", content: "You filed 1,111 receipts, £4,280.00 in all." },
  ] });
  await call("tasks:queueFromDashboard", { key: KEY, title: "Sort the receipts", prompt: "File each receipt by month." });

  // Layout shifts, recorded from the very start of every page.
  const browser = await app.openBrowser();
  const evaluate = browser.evaluate as (expression: string, timeout?: number) => Promise<any>;
  const send = browser.send as (method: string, params?: object) => Promise<any>;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__shifts = []; window.__fcp = 0;
    new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__shifts.push({ at: Math.round(e.startTime), value: e.value, input: e.hadRecentInput,
      sources: (e.sources || []).map((s) => { const n = s.node; if (!n || !n.tagName) return String(n && n.nodeName); return n.tagName.toLowerCase() + (n.id ? "#" + n.id : "") + (n.getAttribute("data-slot") ? "[data-slot=" + n.getAttribute("data-slot") + "]" : "") + (typeof n.className === "string" && n.className ? "." + n.className.split(" ").slice(0, 3).join(".") : ""); }) }); })
      .observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (e.name === "first-contentful-paint") window.__fcp = Math.round(e.startTime); }).observe({ type: "paint", buffered: true });
  ` });
  const media = async (scheme: "light" | "dark", reduce = false) => send("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }] });
  /** Runs a function in the page with values passed as arguments, never spliced into the code. */
  const inPage = async (fn: string, ...args: unknown[]): Promise<any> => {
    const { result: page } = await send("Runtime.evaluate", { expression: "globalThis" });
    const { result, exceptionDetails } = await send("Runtime.callFunctionOn", { objectId: page.objectId, functionDeclaration: fn,
      arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const go = async (path: string, ready: string) => {
    await send("Page.navigate", { url: `${BASE}${path}` });
    await until(() => inPage(`(ready) => document.readyState === "complete" && Boolean(document.querySelector(ready))`, ready), `${path} ready`, 30);
  };
  const rect = (selector: string) => inPage(`(selector) => { const el = document.querySelector(selector); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }`, selector);
  const click = async (selector: string) => {
    const r = await rect(selector);
    if (!r) throw new Error(`not found: ${selector}`);
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const key = async (name: string, code: number) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, ...(name === "Enter" ? { text: "\r" } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
  };
  const escape = () => key("Escape", 27);
  const clickAt = async (x: number, y: number) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const shot = async (name: string, fullPage = false) => {
    let clip: object | undefined;
    if (fullPage) {
      const { width, height } = await evaluate(`({ width: document.documentElement.clientWidth, height: Math.min(document.documentElement.scrollHeight, 4000) })`);
      clip = { x: 0, y: 0, width, height, scale: 1 };
    }
    const image = await send("Page.captureScreenshot", { format: "png", ...(clip ? { clip, captureBeyondViewport: true } : {}) }) as { data: string };
    writeFileSync(join(output, `${name}.png`), Buffer.from(image.data, "base64"));
  };
  /** Where a popup's transform-origin falls on the screen, once it has settled. */
  const originOnScreen = (popup: string) => inPage(`(popup) => { const el = document.querySelector(popup); if (!el) return null;
    const [x, y] = getComputedStyle(el).transformOrigin.split(" ").map(parseFloat); const r = el.getBoundingClientRect();
    return { x: r.left + x, y: r.top + y, origin: getComputedStyle(el).transformOrigin }; }`, popup);
  /** The animations running on a popup, and whether each is a CSS transition (which reverses when interrupted) or a keyframe animation (which doesn't). */
  const animationsOf = (selector: string) => inPage(`(selector) => { const el = document.querySelector(selector); if (!el) return null;
    return el.getAnimations().map((a) => { const t = a.effect.getTiming(); const k = a.effect.getKeyframes()[0];
      return { kind: a.constructor.name, property: a.transitionProperty ?? a.animationName, easing: t.easing !== "linear" ? t.easing : (k && k.easing) || t.easing, duration: t.duration }; }); }`, selector);

  // -- Motion: transform-origin, interruptibility, enter and exit curves --------------------------------------------
  await media("light");
  await go("/ux-gallery", "[data-gallery=popups]");
  await sleep(800);
  const MENU = "[data-slot=dropdown-menu-content]";
  const POPOVER = "[data-slot=popover-content]";
  const DIALOG = "[data-slot=dialog-content]";

  await click("[data-gallery-part=menu-trigger]");
  await sleep(30);
  const menuEntering = await animationsOf(MENU);
  await sleep(600);
  const menuTrigger = await rect("[data-gallery-part=menu-trigger]");
  const menuOrigin = await originOnScreen(MENU);
  await clickAt(1100, 60); // Outside the menu: a pointer dismissal, which animates.
  await sleep(20);
  const menuLeaving = await animationsOf(MENU);
  await sleep(500);
  // Opened from the keyboard and closed with Escape, Base UI marks it data-instant: keyboard users get no motion.
  await evaluate(`document.querySelector("[data-gallery-part=menu-trigger]").focus(); true`);
  await key("Enter", 13);
  await sleep(30);
  const keyboardOpening = await animationsOf(MENU);
  await sleep(300);
  await escape();
  await sleep(20);
  const escapeClosing = await animationsOf(MENU);
  await sleep(300);
  notes.menu = { trigger: menuTrigger, origin: menuOrigin, entering: menuEntering, leaving: menuLeaving, keyboardOpening, escapeClosing };
  check("a menu opened from the keyboard and closed with Escape doesn't animate (frequent, keyboard)",
    Array.isArray(keyboardOpening) && keyboardOpening.length === 0 && (escapeClosing === null || escapeClosing.length === 0), { keyboardOpening, escapeClosing });
  check("a menu grows from its trigger (transform-origin on the trigger's edge)", Boolean(menuOrigin && menuTrigger
    && menuOrigin.x >= menuTrigger.left - 2 && menuOrigin.x <= menuTrigger.right + 2 && Math.abs(menuOrigin.y - menuTrigger.bottom) <= 8), notes.menu);
  check("a menu opens with CSS transitions only (interruptible), on the ease-out token",
    Array.isArray(menuEntering) && menuEntering.length > 0 && menuEntering.every((a: any) => a.kind === "CSSTransition" && a.easing === "cubic-bezier(0.23, 1, 0.32, 1)"), menuEntering);
  check("a menu leaves faster than it came, on the ease-in token",
    Array.isArray(menuLeaving) && menuLeaving.length > 0 && menuLeaving.every((a: any) => a.kind === "CSSTransition" && a.easing === "cubic-bezier(0.55, 0, 1, 0.45)" && a.duration < 200), menuLeaving);

  // Closed halfway through opening: it turns round from where it is (a transition), rather than finishing first.
  // The page waits, frame by frame, until the menu is partway in (the starting style lands a frame or two after the click).
  await click("[data-gallery-part=menu-trigger]");
  const opacityMidOpen = Number(await inPage(`(menu) => new Promise((done) => {
    const until = performance.now() + 400;
    const tick = () => {
      const el = document.querySelector(menu);
      const opacity = el ? Number(getComputedStyle(el).opacity) : -1;
      if ((opacity > 0.05 && opacity < 0.9) || performance.now() > until) done(opacity); else requestAnimationFrame(tick);
    };
    tick();
  })`, MENU));
  await clickAt(1100, 60);
  // The close lands a render later, so the page waits for the ending style, then samples the next frames: they must
  // start below fully open (it didn't finish opening first), above 0 (it didn't snap shut), and only go down.
  const closing = await inPage(`(menu) => new Promise((done) => {
    const until = performance.now() + 500, samples = [];
    const tick = () => {
      const el = document.querySelector(menu);
      if (el && el.hasAttribute("data-ending-style")) samples.push(Math.round(Number(getComputedStyle(el).opacity) * 1000) / 1000);
      if (samples.length >= 5 || !el || performance.now() > until) done(samples); else requestAnimationFrame(tick);
    };
    tick();
  })`, MENU) as number[];
  await sleep(500);
  notes.interrupt = { opacityMidOpen, closing };
  check("a menu closed while opening reverses from where it was", opacityMidOpen > 0 && opacityMidOpen < 0.9 && closing.length >= 2
    && closing[0] > 0 && closing[0] < 0.98 && closing.every((o, i) => i === 0 || o <= closing[i - 1]) && closing.at(-1)! < closing[0], notes.interrupt);

  await click("[data-gallery-part=popover-trigger]");
  await sleep(600);
  const popoverTrigger = await rect("[data-gallery-part=popover-trigger]");
  const popoverOrigin = await originOnScreen(POPOVER);
  notes.popover = { trigger: popoverTrigger, origin: popoverOrigin };
  check("a popover above its trigger grows from the trigger's top edge", Boolean(popoverOrigin && popoverTrigger
    && popoverOrigin.x >= popoverTrigger.left - 2 && popoverOrigin.x <= popoverTrigger.right + 2 && Math.abs(popoverOrigin.y - popoverTrigger.top) <= 8), notes.popover);
  await escape();
  await sleep(500);

  await click("[data-gallery-part=dialog-trigger]");
  await sleep(600);
  const dialogTrigger = await rect("[data-gallery-part=dialog-trigger]");
  const dialogOrigin = await originOnScreen(DIALOG);
  notes.dialog = { trigger: dialogTrigger, origin: dialogOrigin };
  check("a dialog grows from the button that opened it", Boolean(dialogOrigin && dialogTrigger
    && Math.abs(dialogOrigin.x - (dialogTrigger.left + dialogTrigger.width / 2)) <= 3 && Math.abs(dialogOrigin.y - (dialogTrigger.top + dialogTrigger.height / 2)) <= 3), notes.dialog);
  await shot("gallery-dialog-light");
  await escape();
  await sleep(500);

  // -- Frequency-gated motion -------------------------------------------------------------------------------------
  const tabDuration = await evaluate(`getComputedStyle(document.querySelector("[data-slot=tabs-trigger]")).transitionDuration`);
  check("switching tabs doesn't animate", tabDuration.split(",").every((d: string) => parseFloat(d) === 0), tabDuration);

  // -- Numerals --------------------------------------------------------------------------------------------------
  const numerals = await evaluate(`(() => {
    const read = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).fontVariantNumeric : null; };
    const width = (text, numeric) => { const s = document.createElement("span"); s.textContent = text; s.style.fontVariantNumeric = numeric; s.style.position = "absolute"; document.body.append(s); const w = s.getBoundingClientRect().width; s.remove(); return w; };
    return { time: read("[data-gallery-part=time]"), count: read("[data-gallery-part=count]"), kbd: read("[data-gallery=numbers] kbd"),
      tabular: { ones: width("1111", "tabular-nums"), zeros: width("0000", "tabular-nums") }, proportional: { ones: width("1111", "normal"), zeros: width("0000", "normal") } };
  })()`);
  notes.numerals = numerals;
  check("times, counts and keys use tabular figures", ["time", "count", "kbd"].every((k) => String(numerals[k]).includes("tabular-nums")), numerals);
  check("the font's tabular figures are one width (and its default ones aren't, so the setting matters)",
    Math.abs(numerals.tabular.ones - numerals.tabular.zeros) < 0.5 && Math.abs(numerals.proportional.ones - numerals.proportional.zeros) >= 0.5, numerals);

  // -- Undo toast and Retry --------------------------------------------------------------------------------------
  const toastText = () => evaluate(`[...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.innerText.replace(/\\s+/g, " ").trim())`);
  // Timed in the page, from the click (which runs the action) to the toast with Undo appearing, so polling and DevTools round trips don't count.
  await evaluate(`(() => {
    const timing = window.__undoTiming = { pressed: 0, shown: 0 };
    document.querySelector("[data-gallery-part=undo-ok]").addEventListener("click", () => { timing.pressed = performance.now(); }, { once: true, capture: true });
    const seen = new MutationObserver(() => {
      const shown = [...document.querySelectorAll("[data-sonner-toast]")].some((t) => t.textContent.includes("Archived “Trip plan”") && t.textContent.includes("Undo"));
      if (shown && timing.pressed) { timing.shown = performance.now(); seen.disconnect(); }
    });
    seen.observe(document.body, { childList: true, subtree: true, characterData: true });
    return true;
  })()`);
  await click("[data-gallery-part=undo-ok]");
  await until(() => evaluate(`window.__undoTiming.shown > 0`), "the undo toast", 5);
  const toastAfterMs = Math.round(await evaluate(`window.__undoTiming.shown - window.__undoTiming.pressed`));
  await until(() => evaluate(`document.querySelector("[data-gallery-part=archived]").innerText.startsWith("1 archived")`), "the archive to land", 5);
  await shot("gallery-undo-toast-light");
  const toastTiming = await evaluate(`(() => { const t = getComputedStyle(document.querySelector("[data-sonner-toast]")); return { duration: t.transitionDuration, easing: t.transitionTimingFunction }; })()`);
  check("toasts move on the 200 ms drawer token, not sonner's 400 ms", toastTiming.duration.split(",").every((d: string) => d.trim() === "0.2s")
    && toastTiming.easing.includes("cubic-bezier(0.32, 0.72, 0, 1)"), toastTiming);
  await click("[data-sonner-toast] [data-button][data-action]");
  await until(async () => (await toastText()).some((t: string) => t.includes("Undone")), "Undone", 5);
  const countAfterUndo = await evaluate(`document.querySelector("[data-gallery-part=archived]").innerText`);
  await click("[data-sonner-toast] [data-button][data-action]").catch(() => undefined); // A second press: the toast no longer offers Undo.
  await sleep(500);
  const countAfterSecondPress = await evaluate(`document.querySelector("[data-gallery-part=archived]").innerText`);
  notes.undo = { toastAfterMs, countAfterUndo, countAfterSecondPress };
  check("Undo is offered at once (within 400 ms), takes the change back, and runs once", toastAfterMs <= 400
    && countAfterUndo.startsWith("0 archived") && countAfterSecondPress.startsWith("0 archived"), notes.undo);
  await click("[data-gallery-part=undo-fail]");
  await until(async () => (await toastText()).some((t: string) => t.includes("Couldn't archive “Old notes”") && t.includes("Retry")), "the failure toast", 5);
  notes.undoFailure = await toastText();
  await shot("gallery-undo-failed-light");
  check("an undoable action that fails says so, with Retry", true, notes.undoFailure);
  await evaluate(`(() => { for (const b of document.querySelectorAll("[data-sonner-toast] [data-close-button]")) b.click(); return true; })()`);

  await click("[data-gallery=error] button");
  await sleep(100);
  const busy = await evaluate(`document.querySelector("[data-gallery=error] button").getAttribute("aria-busy")`);
  await sleep(1200);
  const idle = await evaluate(`document.querySelector("[data-gallery=error] button").getAttribute("aria-busy")`);
  check("Retry is busy while it runs, then ready again", busy === "true" && idle === null, { busy, idle });

  // -- Reduced motion --------------------------------------------------------------------------------------------
  const skeletonMoving = await animationsOf("[data-slot=skeleton]");
  await media("light", true);
  await go("/ux-gallery", "[data-gallery=popups]");
  await sleep(800);
  const reduced = {
    skeleton: await animationsOf("[data-slot=skeleton]"),
    spinner: await animationsOf("[data-slot=spinner]"),
    all: await evaluate(`document.getAnimations().filter((a) => a.playState === "running").map((a) => ({ kind: a.constructor.name, name: a.animationName ?? a.transitionProperty, target: a.effect.target?.getAttribute?.("data-slot") }))`),
  } as Record<string, any>;
  await click("[data-gallery-part=menu-trigger]");
  await sleep(30);
  reduced.menuOpening = await animationsOf(MENU);
  await escape();
  await sleep(500);
  notes.reducedMotion = { ...reduced, skeletonMoving };
  check("without reduced motion, a skeleton breathes", Array.isArray(skeletonMoving) && skeletonMoving.length === 1, skeletonMoving);
  check("with reduced motion, a skeleton is still", Array.isArray(reduced.skeleton) && reduced.skeleton.length === 0, reduced.skeleton);
  check("with reduced motion, a spinner still turns (it says work is going on)", Array.isArray(reduced.spinner) && reduced.spinner.length === 1, reduced.spinner);
  check("with reduced motion, nothing but spinners runs on an idle page", reduced.all.every((a: any) => a.target === "spinner"), reduced.all);
  check("with reduced motion, a menu fades but doesn't grow", Array.isArray(reduced.menuOpening) && reduced.menuOpening.length >= 1
    && reduced.menuOpening.every((a: any) => a.property === "opacity"), reduced.menuOpening);
  await media("light");

  // -- Layout shift on the main routes ---------------------------------------------------------------------------
  const ROUTES: Array<[string, string]> = [
    ["/chat", "main"], [`/chat/${chat}`, "main"], ["/board", "main"], ["/todos", "main"], ["/brain", "main"],
    ["/meetings", "main"], ["/library", "main"], ["/settings/general", "main"], ["/ux-gallery", "[data-gallery]"],
  ];
  const cls: Record<string, { cls: number; fcp: number; shifts: unknown[] }> = {};
  const errorsByRoute: Record<string, string[]> = {};
  for (const [path, ready] of ROUTES) {
    const errorsBefore = browser.errors.length;
    await go(path, ready);
    await sleep(4000);
    if (browser.errors.length > errorsBefore) errorsByRoute[path] = browser.errors.slice(errorsBefore).map((e: string) => e.split("\n")[0]);
    const { shifts, fcp } = await evaluate(`({ shifts: window.__shifts, fcp: window.__fcp })`);
    const counted = (shifts as Array<{ at: number; value: number; input: boolean }>).filter((s) => !s.input);
    cls[path === `/chat/${chat}` ? "/chat/[id]" : path] = { cls: Math.round(sessionWindowCls(counted) * 10000) / 10000, fcp, shifts: counted };
  }
  notes.cls = cls;
  notes.errorsByRoute = errorsByRoute;
  // The primitives, fonts and icons alone must not move anything. The screens are held to the "good" bound (0.1), and every
  // shift they still have is kept with the elements that moved, as hand-offs to the areas that own those screens.
  const { "/ux-gallery": gallery, ...screens } = cls;
  check("no layout shift after first paint from the primitives, fonts or icons (/ux-gallery)", gallery?.cls === 0, gallery);
  for (const [route, value] of Object.entries(screens)) check(`layout shift on ${route} is within the "good" bound (CLS < 0.1)`, value.cls < 0.1, value);

  // -- Photographs -----------------------------------------------------------------------------------------------
  for (const scheme of ["light", "dark"] as const) {
    await media(scheme);
    await go("/ux-gallery", "[data-gallery]");
    await inPage(`(scheme) => { localStorage.setItem("perry.theme", scheme); return true; }`, scheme);
    await go("/ux-gallery", "[data-gallery]");
    await sleep(800);
    await shot(`gallery-${scheme}`, true);
    await click("[data-gallery-part=menu-trigger]");
    await sleep(500);
    await shot(`gallery-menu-${scheme}`);
    await escape();
    await sleep(300);
    for (const [label, path] of [["chat", `/chat/${chat}`], ["board", "/board"], ["settings", "/settings/general"]] as const) {
      await go(path, "main");
      await sleep(1500);
      await shot(`${label}-${scheme}`);
    }
  }
  await evaluate(`localStorage.removeItem("perry.theme"); true`);
  await media("light");

  // -- A rail icon's tooltip repeats its label, so it shows only while the label is hidden ------------------------
  // Last, because folding the sidebar is remembered and would change the screens above.
  const tooltips = `[...document.querySelectorAll("[data-slot=tooltip-content]")].filter((t) => !t.hidden && getComputedStyle(t).visibility !== "hidden").map((t) => t.innerText.trim())`;
  const hover = async (selector: string) => {
    const r = await rect(selector);
    if (!r) throw new Error(`not found: ${selector}`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.left + r.width / 2, y: r.top + r.height / 2 });
    await sleep(1000); // The peek waits 150 ms, a tooltip 400 ms.
  };
  const away = () => send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 500 });
  await go("/board", "main");
  await sleep(1000);
  await hover(`[data-slot=sidebar] a[href="/todos"]`);
  const peekRail = { peeking: await evaluate(`Boolean(document.querySelector("[data-slot=sidebar][data-peek]"))`), tooltips: await evaluate(tooltips) };
  await away();
  await go("/todos", "main");
  await click("[data-sidebar=trigger]");
  await sleep(600);
  await hover(`[data-slot=sidebar] a[href="/board"]`);
  const foldedRail = { collapsed: await evaluate(`document.querySelector("[data-slot=sidebar]").dataset.state`), tooltips: await evaluate(tooltips) };
  await away();
  await click("[data-sidebar=trigger]");
  await sleep(600);
  notes.railTooltip = { peekRail, foldedRail };
  check("a rail icon shows no tooltip while the sidebar peeks and shows its label", peekRail.peeking && peekRail.tooltips.length === 0, peekRail);
  check("a rail icon shows its tooltip while the sidebar is folded to icons", foldedRail.collapsed === "collapsed"
    && foldedRail.tooltips.some((t: string) => t.startsWith("Board")), foldedRail);
  notes.browserErrors = browser.errors;
} catch (error) {
  check("ran", false, String(error));
} finally {
  passed = await app.finish();
}
process.exit(passed ? 0 : 1);
