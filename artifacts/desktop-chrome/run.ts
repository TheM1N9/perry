/**
 * The desktop app's window chrome on macOS, drawn in headless Chrome: see README.md.
 *   bun artifacts/desktop-chrome/run.ts <outDir>
 * With PERRY_CHROME_BASE and PERRY_CHROME_KEY it uses a Perry that is already running instead of starting one.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { perry, sleep } from "../engine-acp/harness";
import { openPhone, type Phone } from "../mobile-chats/phone";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: bun artifacts/desktop-chrome/run.ts <outDir>");

/** Where window.js puts macOS's buttons in a 48-point bar: 14 points across, 20 apart, the first 16 in, centred at 24. */
const LIGHTS = { left: 16, right: 70, top: 17, bottom: 31, middle: 24 };
const SCREENS = [
  { name: "chat", path: "/chat" },
  { name: "board", path: "/board" },
  { name: "todos", path: "/todos" },
  { name: "riff", path: "/live" },
  { name: "meetings", path: "/meetings" },
  { name: "library", path: "/library" },
  { name: "settings", path: "/settings" },
];
const FRAMES = ["open", "folded", "fullscreen"] as const;

const own = process.env.PERRY_CHROME_BASE ? null : await perry({ name: "desktop-chrome", outDir, engine: null, runnerEnv: () => ({}) });
const BASE = process.env.PERRY_CHROME_BASE ?? own!.BASE;
const KEY = process.env.PERRY_CHROME_KEY ?? own!.KEY;
const checks: Record<string, boolean> = {};
const notes: Record<string, unknown> = {};
const until = async (test: () => Promise<boolean> | boolean, what: string, seconds = 60) => {
  for (let i = 0; i < seconds * 4; i++) {
    if (await Promise.resolve().then(test).catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`timed out: ${what}`);
};
const step = async (name: string, run: () => Promise<unknown>) => {
  try { checks[name] = true; notes[name] = await run(); console.log(`ok   ${name}`); }
  catch (error) { checks[name] = false; notes[name] = String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 3000); console.log(`FAIL ${name}`); }
};

// What the app's preload does on a Mac (pet/desktop/preload.cjs), as each page starts: the frame named, full screen marked.
const PRELOAD = `(() => {
  const mark = () => {
    const frame = sessionStorage.getItem("e2e.frame");
    if (!frame) return;
    document.documentElement.dataset.desktop = "mac";
    document.documentElement.toggleAttribute("data-desktop-fullscreen", frame === "fullscreen");
  };
  if (document.documentElement) mark();
  else new MutationObserver((_records, observer) => { if (document.documentElement) { observer.disconnect(); mark(); } }).observe(document, { childList: true });
})()`;

/** Everything a person sees on the page, as boxes: text, icons, images, fields and controls. */
const PAINTED = `(() => {
  const boxes = [];
  const shown = (element) => { const style = getComputedStyle(element); return style.visibility !== "hidden" && Number(style.opacity) > 0.05 && !element.closest("[aria-hidden=true][data-e2e-lights], .sr-only, [hidden]"); };
  const add = (rect, element, what) => { if (rect.width < 1 || rect.height < 1 || rect.bottom <= 0 || rect.right <= 0) return; boxes.push({ what, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, label: (element.getAttribute?.("aria-label") || element.textContent || element.tagName).trim().slice(0, 40) }); };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode());) {
    if (!node.nodeValue.trim() || !node.parentElement || !shown(node.parentElement)) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    for (const rect of range.getClientRects()) add(rect, node.parentElement, "text");
  }
  for (const element of document.querySelectorAll("svg, img, canvas, video, input, textarea, select, button, a, [role=button], [role=tab], [data-slot=avatar]")) {
    if (!shown(element) || element.closest("[data-e2e-lights]")) continue;
    add(element.getBoundingClientRect(), element, element.tagName.toLowerCase());
  }
  return boxes;
})()`;

/** The top bars' first rows: each control and line of words in them, by its middle. */
const BARS = `(() => {
  const rows = [];
  const bars = [...document.querySelectorAll("[data-desktop-bar]")].filter((bar) => { const r = bar.getBoundingClientRect(); return r.width > 0 && r.top < 1 && r.height > 0; });
  for (const bar of bars) {
    const top = bar.getBoundingClientRect().top;
    const middles = [];
    for (const element of bar.querySelectorAll("button, a, h1, [data-slot=sidebar-trigger]")) {
      const r = element.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.top - top >= 48 || getComputedStyle(element).visibility === "hidden") continue;
      middles.push({ label: (element.getAttribute("aria-label") || element.textContent || element.tagName).trim().slice(0, 30), middle: r.top + r.height / 2 });
    }
    // Words, by the middle of their glyphs' line box.
    const walk = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT);
    for (let node; (node = walk.nextNode());) {
      if (!node.nodeValue.trim() || node.parentElement.closest(".sr-only")) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.height === 0 || r.top - top >= 48) continue;
      middles.push({ label: node.nodeValue.trim().slice(0, 30), middle: r.top + r.height / 2, text: true });
    }
    rows.push({ bar: bar.getAttribute("data-desktop-bar") || bar.tagName.toLowerCase(), middles });
  }
  return rows;
})()`;

/** The rail's divider and the colours under and beside the traffic lights, read from a screenshot of the page. */
async function surfaces(page: Phone) {
  const shot = (await page.send("Page.captureScreenshot", { format: "png" })).data as string;
  return await page.js(`(async () => {
    const container = [...document.querySelectorAll('[data-slot="sidebar-container"]')].find((e) => e.getBoundingClientRect().width > 0);
    const edge = container ? container.getBoundingClientRect().right : 0;
    const image = new Image(); image.src = "data:image/png;base64,${shot}"; await image.decode();
    const scale = image.naturalWidth / innerWidth;
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const at = (x, y) => [...context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data.slice(0, 3)];
    const rows = [];
    for (let y = 2; y < 46; y += 4) rows.push({ y, divider: at(edge - 0.5, y), rail: at(Math.max(1, edge - 10), y), page: at(Math.min(innerWidth - 1, Math.max(edge, ${LIGHTS.right}) + 6), y) });
    return { edge, rows };
  })()`) as { edge: number; rows: Array<{ y: number; divider: number[]; rail: number[]; page: number[] }> };
}
const same = (a: number[], b: number[]) => a.every((value, i) => Math.abs(value - b[i]) <= 3);

/** The traffic lights, drawn where macOS draws them, for the screenshots only (the page never has them). */
const DRAW_LIGHTS = `(() => {
  document.querySelector("[data-e2e-lights]")?.remove();
  if (document.documentElement.hasAttribute("data-desktop-fullscreen")) return true;
  const lights = document.createElement("div");
  lights.setAttribute("data-e2e-lights", ""); lights.setAttribute("aria-hidden", "true");
  lights.style.cssText = "position:fixed;left:${LIGHTS.left}px;top:${LIGHTS.top}px;display:flex;gap:6px;z-index:2147483647;pointer-events:none";
  for (const color of ["#ff5f57", "#febc2e", "#28c840"]) { const dot = document.createElement("span"); dot.style.cssText = "width:14px;height:14px;border-radius:50%;box-sizing:border-box;border:0.5px solid rgb(0 0 0 / 0.15);background:" + color; lights.append(dot); }
  document.body.append(lights);
  return true;
})()`;

let page: Phone | null = null;
try {
  if (own) {
    own.start("server");
    await own.until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "production server", 120);
    // A few chats, so the sidebar has rows.
    for (const title of ["Plan the week", "Draft the launch post", "Fix the flaky upload"]) {
      const id = await own.call<string>("dashboard:createChat", { key: KEY });
      await own.call("dashboard:renameChat", { key: KEY, id, title }).catch(() => undefined);
    }
  }
  page = await openPhone({ origin: BASE, outDir, until, args: ["--window-size=1280,800", ...(process.platform === "darwin" ? ["--use-mock-keychain"] : [])] });
  const p = page;
  await p.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: PRELOAD });
  const size = (width: number, height = 800) => p.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  await size(1280);
  await p.send("Page.navigate", { url: BASE });
  await until(() => p.js("document.readyState === 'complete'"), "the first page");
  await p.js(`localStorage.setItem("perry.dashboard.key", ${JSON.stringify(KEY)}); true`);

  const open = async (path: string) => {
    await p.send("Page.navigate", { url: `${BASE}${path}` });
    await until(() => p.js(`Boolean(document.querySelector("main [data-slot=sidebar-trigger], [data-desktop-bar] [data-slot=sidebar-trigger]")) && !document.querySelector('[data-slot="skeleton"]:not([data-keep])')`), `${path} loaded`, 60).catch(() => undefined);
    await until(() => p.js(`Boolean(document.querySelector("[data-desktop-bar] [data-slot=sidebar-trigger]"))`), `${path}'s top bar`, 60);
    await sleep(400);
  };
  const sidebar = async (want: "expanded" | "collapsed") => {
    for (let i = 0; i < 3; i++) {
      const state = await p.js(`document.querySelector('[data-slot="sidebar"][data-state]')?.dataset.state`);
      if (state === want) break;
      await p.js(`document.querySelector("[data-desktop-bar] [data-slot=sidebar-trigger]").click(); true`);
      await sleep(450);
    }
    // Out of the way: a pointer resting on the rail would peek it open on the Board.
    await p.mouse("mouseMoved", 1270, 790);
    await sleep(300);
  };
  const frame = async (value: "mac" | "fullscreen" | "") => {
    await p.js(`sessionStorage.setItem("e2e.frame", ${JSON.stringify(value)}); document.documentElement.dataset.desktop = "mac"; document.documentElement.toggleAttribute("data-desktop-fullscreen", ${JSON.stringify(value)} === "fullscreen"); true`);
    await sleep(250);
  };

  const pictures: string[] = [];
  const failures: string[] = [];
  const measured: Record<string, unknown> = {};
  for (const theme of ["light", "dark"] as const) {
    await p.js(`localStorage.setItem("perry.theme", ${JSON.stringify(theme)}); true`);
    for (const screen of SCREENS) {
      await frame("mac");
      await open(screen.path);
      for (const state of FRAMES) {
        const label = `${theme}-${screen.name}-${state}`;
        await frame(state === "fullscreen" ? "fullscreen" : "mac");
        await sidebar(state === "open" ? "expanded" : "collapsed");
        const lightsShown = state !== "fullscreen";
        // 1. Nothing is drawn under the traffic lights (2 points of air around them).
        if (lightsShown) {
          const under = (await p.js(PAINTED) as Array<{ what: string; left: number; right: number; top: number; bottom: number; label: string }>)
            .filter((box) => box.left < LIGHTS.right + 2 && box.right > LIGHTS.left - 2 && box.top < LIGHTS.bottom + 2 && box.bottom > LIGHTS.top - 2);
          if (under.length) failures.push(`${label}: under the traffic lights: ${JSON.stringify(under.slice(0, 4))}`);
        }
        // 2. The rail's divider never runs through them; the rail's top is the bar's surface.
        const surface = await surfaces(p);
        if (lightsShown && surface.edge > 0 && surface.edge < LIGHTS.right + 8) {
          const crossing = surface.rows.filter((row) => row.y <= LIGHTS.bottom + 8 && (!same(row.divider, row.page) || !same(row.rail, row.page)));
          if (crossing.length) failures.push(`${label}: the rail's divider or colour reaches the traffic lights: ${JSON.stringify(crossing.slice(0, 3))}`);
        }
        // 3. Every top bar's first row is level with the lights: each control and line of words centred on 24.
        const bars = await p.js(BARS) as Array<{ bar: string; middles: Array<{ label: string; middle: number }> }>;
        const off = bars.flatMap((bar) => bar.middles.filter((item) => Math.abs(item.middle - LIGHTS.middle) > 1).map((item) => `${bar.bar}: ${item.label} at ${item.middle.toFixed(1)}`));
        if (off.length) failures.push(`${label}: off the lights' line: ${off.slice(0, 6).join("; ")}`);
        if (!bars.some((bar) => bar.middles.length)) failures.push(`${label}: no top bar found`);
        measured[label] = { edge: surface.edge, bars: bars.map((bar) => ({ bar: bar.bar, middles: bar.middles.map((item) => Math.round(item.middle * 10) / 10) })) };
        await p.js(DRAW_LIGHTS);
        await p.shot(label);
        pictures.push(`${label}.png`);
        await p.js(`document.querySelector("[data-e2e-lights]")?.remove(); true`);
      }
    }
  }
  notes.measured = measured;
  await step("windowChromeOnEveryScreen", async () => {
    assert.deepEqual(failures, []);
    return { screens: SCREENS.length, frames: FRAMES, themes: 2, pictures: pictures.length };
  });

  await step("narrowWindowKeepsClearOfTheLights", async () => {
    // Under 48rem the sidebar is a sheet: the top bar alone clears the lights.
    await size(700);
    await frame("mac");
    const seen: Record<string, unknown> = {};
    for (const path of ["/chat", "/board"]) {
      await open(path);
      const under = (await p.js(PAINTED) as Array<{ left: number; right: number; top: number; bottom: number; label: string }>)
        .filter((box) => box.left < LIGHTS.right + 2 && box.right > LIGHTS.left - 2 && box.top < LIGHTS.bottom + 2 && box.bottom > LIGHTS.top - 2);
      assert.deepEqual(under, [], `${path}: under the lights`);
      const bars = await p.js(BARS) as Array<{ middles: Array<{ label: string; middle: number }> }>;
      const off = bars.flatMap((bar) => bar.middles.filter((item) => Math.abs(item.middle - LIGHTS.middle) > 1));
      assert.deepEqual(off, [], `${path}: off the lights' line`);
      await p.js(DRAW_LIGHTS);
      await p.shot(`narrow-${path.slice(1)}`);
      seen[path] = bars;
    }
    await size(1280);
    return seen;
  });

  await step("focusRingsForTheKeyboardOnly", async () => {
    await p.js(`localStorage.setItem("perry.theme", "dark"); true`);
    await frame("mac");
    const ring = `(() => { const e = document.querySelector(":focus-visible"); if (!e) return null; const s = getComputedStyle(e);
      return { label: (e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 30), shadow: s.boxShadow, outline: s.outlineStyle === "none" ? "none" : s.outlineWidth }; })()`;
    const clickAt = async (selector: string) => {
      const { x, y } = await p.center(selector);
      // A person's pointer rests a moment: long enough for the Board's rail to peek open under it.
      await p.mouse("mouseMoved", x, y); await sleep(400);
      await p.mouse("mousePressed", x, y); await sleep(60);
      await p.mouse("mouseReleased", x, y);
    };
    const seen: Record<string, unknown> = {};
    // From the open sidebar to the Board, which folds it to icons as it opens.
    await open("/chat");
    await sidebar("expanded");
    await clickAt('[data-slot="sidebar"] a[href="/board"]');
    await until(() => p.js(`location.pathname === "/board"`), "the Board");
    await sleep(1200);
    seen.clickedBoardInTheOpenSidebar = await p.js(ring);
    await p.mouse("mouseMoved", 1270, 790);
    await sleep(400);
    // Peeking open over the Board, the rail's rows stay where their icons were: nothing moves under the pointer.
    const rows = `[...document.querySelectorAll('[data-slot="sidebar"] [data-sidebar="menu-button"]')].filter((e) => e.getBoundingClientRect().height > 0).slice(0, 8).map((e) => ({ label: (e.getAttribute("aria-label") || e.textContent).trim().slice(0, 20), top: Math.round(e.getBoundingClientRect().top * 2) / 2 }))`;
    for (const full of [false, true]) {
      await frame(full ? "fullscreen" : "mac");
      const folded = await p.js(rows) as Array<{ label: string; top: number }>;
      const { x: rx, y: ry } = await p.center('[data-slot="sidebar"] a[href="/todos"]');
      await p.mouse("mouseMoved", rx, ry);
      await until(() => p.js(`document.querySelector('[data-slot="sidebar"]')?.hasAttribute("data-peek")`), "the rail peeking open", 10);
      await sleep(400);
      const peeking = await p.js(rows) as Array<{ label: string; top: number }>;
      seen[full ? "peekPointerFullscreen" : "peekPointer"] = await p.js(`({ hovered: [...document.querySelectorAll(":hover")].at(-1)?.textContent?.trim().slice(0, 30) ?? null, focused: document.activeElement?.textContent?.trim().slice(0, 30) ?? null, tooltips: [...document.querySelectorAll('[data-slot="tooltip-content"]')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim()) })`);
      await p.js(DRAW_LIGHTS);
      await p.shot(full ? "peek-fullscreen" : "peek");
      await p.mouse("mouseMoved", 1270, 790);
      await until(() => p.js(`!document.querySelector('[data-slot="sidebar"]')?.hasAttribute("data-peek")`), "the rail folding back", 10);
      await sleep(300);
      seen[full ? "peekRowsFullscreen" : "peekRows"] = { folded, peeking };
      const moved = folded.filter((row) => Math.abs(row.top - (peeking.find((other) => other.label === row.label)?.top ?? -99)) > 1);
      assert.deepEqual(moved, [], `rows moved when the rail peeked open${full ? " in full screen" : ""}: ${JSON.stringify({ folded, peeking })}`);
    }
    await frame("mac");
    // In the folded rail, from the Board to To-dos and back.
    await clickAt('[data-slot="sidebar"] a[href="/todos"]');
    await until(() => p.js(`location.pathname === "/todos"`), "To-dos");
    await sleep(800);
    seen.clickedTodosInTheRail = await p.js(ring);
    await clickAt('[data-slot="sidebar"] a[href="/board"]');
    await until(() => p.js(`location.pathname === "/board"`), "the Board again");
    await sleep(1200);
    seen.clickedBoardInTheRail = await p.js(ring);
    seen.focusedAfterClick = await p.js(`document.activeElement === document.body ? "body" : (document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName)`);
    // The ⌘K palette, opened and closed from the keyboard, hands focus back to what had it: after the key presses
    // Chromium draws the keyboard's ring there, so a rail icon the pointer left focused would wear one.
    const mod = await p.js(`/Mac/.test(navigator.platform) ? 4 : 2`) as number;
    const paletteRoundTrip = async () => {
      await p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: mod });
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: mod });
      await until(() => p.js(`Boolean(document.querySelector('[role="dialog"]'))`), "the palette", 20);
      await sleep(300);
      await p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await until(() => p.js(`!document.querySelector('[role="dialog"]')`), "the palette closed", 20);
      await sleep(400);
      return await p.js(ring);
    };
    seen.afterThePaletteClosed = await paletteRoundTrip();
    await p.js(DRAW_LIGHTS);
    await p.shot("focus-after-palette");
    // How it went before: a press on the icon that ends off it focuses the link without following it (as every
    // click did), and the palette's round trip then puts the ring on it. Recorded, not asserted.
    const { x: bx, y: by } = await p.center('[data-slot="sidebar"] a[href="/board"]');
    await p.mouse("mouseMoved", bx, by); await p.mouse("mousePressed", bx, by);
    await p.mouse("mouseMoved", 700, 500); await p.mouse("mouseReleased", 700, 500);
    await sleep(300);
    seen.mechanismPointerFocusedLinkThenPalette = await paletteRoundTrip();
    await p.js(`document.activeElement?.blur(); true`);
    // The keyboard: Tab moves focus and it shows.
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await sleep(300);
    seen.afterTab = await p.js(ring);
    await p.js(DRAW_LIGHTS);
    await p.shot("focus-after-tab");
    assert.equal(seen.clickedBoardInTheOpenSidebar, null, "a ring after clicking Board in the open sidebar");
    assert.equal(seen.clickedTodosInTheRail, null, "a ring after clicking To-dos in the rail");
    assert.equal(seen.clickedBoardInTheRail, null, "a ring after clicking Board in the rail");
    assert.equal(seen.afterThePaletteClosed, null, "a ring after the palette closed");
    const tabbed = seen.afterTab as { shadow: string; outline: string } | null;
    assert.ok(tabbed && (tabbed.shadow !== "none" || tabbed.outline !== "none"), "no ring after Tab");
    return seen;
  });
  notes.pageErrors = p.pageErrors.slice(-10);
} finally {
  await page?.close();
  const passed = Object.keys(checks).length > 0 && Object.values(checks).every(Boolean);
  // The throwaway Perry's own result.json (its logs) is replaced with this check's.
  if (own) await own.finish();
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), base: own ? "throwaway Perry" : "given Perry", checks, notes, passed }, null, 2)}\n`);
  console.log(JSON.stringify({ checks, passed }, null, 2));
  process.exitCode = passed ? 0 : 1;
}
