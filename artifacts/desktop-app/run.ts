/**
 * The desktop app, end to end: see README.md for what is checked and what it needs.
 *   bun artifacts/desktop-app/run.ts <outDir> [talk]
 * `talk` runs only hold-to-talk's checks (the steps whose names start with it).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request as forward, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { talkSteps } from "./talk";
import { desktopApps, electron, freePort, openRoom, SCREEN, type DesktopApp } from "./room";

const outDir = process.argv[2];
const only = process.argv[3];
if (!outDir) throw new Error("usage: bun artifacts/desktop-app/run.ts <outDir>");
if (process.platform !== "linux") throw new Error("This check is Linux only (see README.md).");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");

// --- A display, a session bus and a notification daemon of its own (room.ts) -------

const desktopRoom = await openRoom();
const { room, dirs, helpers, notes: notes_, shown, press } = desktopRoom;

// --- Perry --------------------------------------------------------------------------

const serverEnv = {
  PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
};
const app = await perry({
  name: "desktop-app", outDir, engine: "grok", env: serverEnv,
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
});
const PORT = new URL(app.BASE).port;
const { KEY, BASE } = app;
const writeEnv = (key: string) => writeFileSync(ENV_FILE, `# written by artifacts/desktop-app/run.ts, deleted when it ends\nDASHBOARD_KEY=${key}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
const healthy = () => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false);
let server: ChildProcess | null = null;
const startServer = async () => { server = app.start("server"); await app.until(healthy, "production server", 120); };
/** SIGTERM leaves `next start` serving whoever holds a connection open, so its exit is waited for, and forced. */
async function stopped(child: ChildProcess | null) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(5_000)]);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
  }
  await app.until(async () => !(await healthy()), "server stopped", 30);
}
const stopServer = async () => { await stopped(server); server = null; };

// --- The desktop app (room.ts) -------------------------------------------------------

const { launch, again, appEnv, output, running, processes, left, filesHolding, notification } = desktopApps(desktopRoom, app, outDir);
type App = DesktopApp;

/** The app's windows but hold-to-talk's pill, which is kept ready and hidden. */
const WINDOWS = `electron.BrowserWindow.getAllWindows().filter((w) => w.getTitle() !== "Perry: talk")`;
/** A press and release of the left button at a point of the screen, through the X server (XTest), as from a mouse. */
const X_PRESS = `import ctypes, sys, time
x11, xtest = ctypes.CDLL("libX11.so.6"), ctypes.CDLL("libXtst.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(x11.XOpenDisplay(None))
xtest.XTestFakeMotionEvent(display, -1, int(sys.argv[1]), int(sys.argv[2]), 0); x11.XFlush(display); time.sleep(0.1)
for down in (1, 0): xtest.XTestFakeButtonEvent(display, 1, down, 0); x11.XFlush(display); time.sleep(0.05)
x11.XCloseDisplay(display)`;
/** A part of the screen, saved as a PNG. */
const X_SHOT = `import sys, gi
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk
x, y, width, height = map(int, sys.argv[1:5])
Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), x, y, width, height).savev(sys.argv[5], "png", [], [])`;
/** The window as the screen shows it, with what the window draws over the page (capturePage has only the page). */
async function xShot(one: App, name: string) {
  const at = await one.main<{ x: number; y: number; width: number; height: number }>(`return d.window().getBounds();`);
  const run = spawnSync("python3", ["-I", "-c", X_SHOT, String(at.x), String(at.y), String(at.width), String(at.height), join(outDir, name)], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
}

// --- Things that wait on the owner --------------------------------------------------

type Approval = { id: string; chat?: { id: string; title: string } };
const pending = () => app.call<Approval[]>("approvals:pending", { key: KEY });
/** A real approval: the agent asks to run a command in a new chat. */
async function askToRun(command: string) {
  const chat = await app.call<string>("dashboard:createChat", { key: KEY });
  await app.call("dashboard:sendChat", { key: KEY, id: chat, text: `RUN ${command}` });
  let approval: Approval | undefined;
  await app.until(async () => Boolean(approval = (await pending()).find((row) => row.chat?.id === chat)), "an approval", 60);
  return { chat, approval: approval! };
}
const decide = (approval: Approval) => app.call("approvals:decide", { key: KEY, id: approval.id, approved: true });
const paused = async () => Boolean((await app.call<unknown>("pause:status", { key: KEY }) as { paused?: unknown }).paused);

const step = async (name: string, run: () => Promise<unknown>) => {
  if (only && !name.startsWith(only)) return;
  try { app.check(name, true, await run()); }
  catch (error) { app.check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};

let desktop: App | null = null;
const homes: string[] = [app.home];
let proxy: ReturnType<typeof createServer> | null = null;
let rotated: ChildProcess | null = null;
let other: ChildProcess | null = null;
try {
  writeEnv(KEY);
  await startServer();
  app.start("runner");
  await app.until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "runner online with Grok", 120);
  await app.call("installation:setDefaultAccess", { access: "supervised" });

  const waitingBefore = await askToRun("echo waiting-before-the-app");
  desktop = await launch();
  let one = desktop;

  await step("opensSignedIn", async () => {
    await app.until(() => one.signedIn(), "a signed-in dashboard", 60);
    const now = (await one.state())!;
    assert.ok(!now.url.includes("key=") && !now.url.includes(KEY), "the key left the address");
    await one.shot("signed-in.png");
    return { path: new URL(now.url).pathname, bounds: now.bounds };
  });

  await step("theWindowDrawsNoTitleBarForThisDashboard", async () => {
    // What each platform's window is made with: macOS can't be drawn here, so its options are read from window.js.
    const options = await one.main<Record<string, unknown>>(`const { frameOptions } = d;
      return { darwin: frameOptions("darwin", false), win32: frameOptions("win32", false), win32Dark: frameOptions("win32", true), linux: frameOptions("linux", false) };`);
    const overlay = (symbolColor: string) => ({ titleBarStyle: "hidden", titleBarOverlay: { color: "#01000000", symbolColor, height: 48 } });
    assert.deepEqual(options, {
      darwin: { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 17 } },
      win32: overlay("#1d1d1f"), win32Dark: overlay("#f2f2f4"), linux: overlay("#1d1d1f"),
    });
    // This Perry says its dashboard makes room, so the window has none (it was made again before it was shown), and remembers it.
    assert.equal((await fetch(`${BASE}/api/version`).then((r) => r.json()) as { desktopFrame?: number }).desktopFrame, 1);
    assert.equal(JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")).ownFrame, true);
    const marks = await one.page<{ desktop: string | null; overlay: { visible: boolean; height: number } | null }>(`({
      desktop: document.documentElement.dataset.desktop ?? null,
      overlay: navigator.windowControlsOverlay ? { visible: navigator.windowControlsOverlay.visible, height: navigator.windowControlsOverlay.getTitlebarAreaRect().height } : null })`);
    assert.deepEqual(marks, { desktop: "linux", overlay: { visible: true, height: 48 } });
    // A page with no top bar (a new Perry opens on its welcome) is dragged by the window's top.
    assert.equal(await one.page<string>(`getComputedStyle(document.body, "::before").getPropertyValue("-webkit-app-region")`), "drag");
    await xShot(one, "welcome.png");
    await one.main(`await d.window().loadURL(${JSON.stringify(`${BASE}/chat`)}); return true;`);
    await app.until(() => one.page<boolean>(`Boolean(document.querySelector("header[data-desktop-bar]"))`), "New chat's top bar", 30);
    return { options, marks };
  });

  await step("theTopBarsAreWhereTheWindowIsDraggedFrom", async () => {
    // Each top bar drags the window, its buttons and links excepted, and keeps clear of the caption buttons.
    const bars = () => one.page<Array<{ bar: string; region: string; right: number; clear: number; controls: Array<{ what: string; region: string }> }>>(`(() => {
      const region = (el, pseudo) => getComputedStyle(el, pseudo).getPropertyValue("-webkit-app-region");
      const area = navigator.windowControlsOverlay.getTitlebarAreaRect();
      return [["body", document.body], ...[...document.querySelectorAll("[data-desktop-bar]")].map((el) => [el.dataset.desktopBar || el.tagName.toLowerCase(), el])].map(([bar, el]) => ({
        bar, region: bar === "body" ? region(el, "::before") : region(el),
        right: Math.round(el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight)), clear: Math.round(area.right),
        controls: bar === "body" ? [] : [...el.querySelectorAll("a, button, input")].map((c) => ({ what: c.getAttribute("aria-label") || c.textContent.trim().slice(0, 20) || c.tagName, region: region(c) })),
      }));
    })()`);
    const check = (seen: Awaited<ReturnType<typeof bars>>, expected: string[]) => {
      assert.deepEqual(seen.map((row) => row.bar), expected);
      for (const row of seen) {
        assert.equal(row.region, "drag", `${row.bar} drags the window`);
        assert.ok(row.controls.every((control) => control.region === "no-drag"), `${row.bar}'s buttons: ${JSON.stringify(row.controls)}`);
        // The main area's bars end where the caption buttons start.
        if (row.bar === "header") assert.ok(row.right <= row.clear, `${row.bar} reaches ${row.right}, past ${row.clear}`);
      }
    };
    const chat = await bars();
    check(chat, ["body", "sidebar", "header"]);
    await one.page(`document.querySelector('a[href="/board"]').click()`);
    await app.until(() => one.page<boolean>(`location.pathname === "/board" && Boolean(document.querySelector("header[data-desktop-bar] h1"))`), "the Board", 30);
    const board = await bars();
    check(board, ["body", "sidebar", "header"]);
    await one.page(`document.querySelector('a[href="/chat"]').click()`);
    await app.until(() => one.page<boolean>(`location.pathname === "/chat"`), "back on New chat", 30);

    // A real press through the X server: on the bar's empty middle it goes to the window, not the page; on the
    // sidebar toggle, to the button, which folds the sidebar.
    await one.page(`window.pressed = []; addEventListener("pointerdown", (event) => window.pressed.push(event.target.closest("button")?.dataset.slot ?? event.target.tagName), true); true`);
    const at = await one.main<{ x: number; y: number }>(`const b = d.window().getContentBounds(); return { x: b.x, y: b.y };`);
    const spot = await one.page<{ empty: [number, number]; toggle: [number, number] }>(`(() => {
      const bar = document.querySelector("header[data-desktop-bar]").getBoundingClientRect();
      const toggle = document.querySelector('header [data-slot="sidebar-trigger"]').getBoundingClientRect();
      return { empty: [Math.round(bar.left + bar.width / 2), Math.round(bar.top + bar.height / 2)], toggle: [Math.round(toggle.left + toggle.width / 2), Math.round(toggle.top + toggle.height / 2)] };
    })()`);
    const press = async ([x, y]: [number, number]) => {
      const run = spawnSync("python3", ["-I", "-c", X_PRESS, String(at.x + x), String(at.y + y)], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      await sleep(400);
      return one.page<string[]>(`window.pressed.splice(0)`);
    };
    const folded = () => one.page<string>(`document.querySelector('[data-slot="sidebar"]').dataset.state`);
    assert.deepEqual(await press(spot.empty), [], "the bar's middle went to the page");
    assert.equal(await folded(), "expanded");
    assert.deepEqual(await press(spot.toggle), ["sidebar-trigger"]);
    await app.until(async () => (await folded()) === "collapsed", "the sidebar folded", 5);
    assert.deepEqual(await press(spot.toggle), ["sidebar-trigger"]);
    await app.until(async () => (await folded()) === "expanded", "the sidebar open again", 5);
    return { chat, board };
  });

  await step("theCaptionButtonsFollowTheTheme", async () => {
    // What the window is asked to draw, as the dashboard turns dark and light again.
    await one.main(`globalThis.overlays = []; const w = d.window(); const set = w.setTitleBarOverlay.bind(w); w.setTitleBarOverlay = (o) => { globalThis.overlays.push(o.symbolColor); set(o); }; return true;`);
    const theme = async (name: string | null) => {
      await one.page(`${name ? `localStorage.setItem("perry.theme", "${name}")` : `localStorage.removeItem("perry.theme")`}; location.reload(); true`);
      await app.until(() => one.signedIn(), "the page again", 30);
      await app.until(() => one.page<boolean>(`Boolean(document.querySelector("header[data-desktop-bar]"))`), "its top bar", 30);
      await sleep(800);
    };
    await theme("dark");
    await xShot(one, "window-dark.png");
    const dark = await one.main<{ symbols: string[]; background: string }>(`return { symbols: globalThis.overlays.splice(0), background: d.window().getBackgroundColor() };`);
    await theme("light");
    await xShot(one, "window-light.png");
    const light = await one.main<{ symbols: string[]; background: string }>(`return { symbols: globalThis.overlays.splice(0), background: d.window().getBackgroundColor() };`);
    await theme(null);
    assert.equal(dark.symbols.at(-1), "#f2f2f4");
    assert.equal(dark.background.toLowerCase(), "#0c0c0e");
    assert.equal(light.symbols.at(-1), "#1d1d1f");
    assert.equal(light.background.toLowerCase(), "#ffffff");
    return { dark, light };
  });

  await step("macOSMakesRoomForTheTrafficLights", async () => {
    // Drawn here on a window without a frame, marked as the preload marks it on a Mac: the top bars clear of
    // the traffic lights (16 to 70 points), none of that in full screen, and the sidebar's row at the bars' height.
    const room = await one.main<Record<string, unknown>>(`
      const w = new electron.BrowserWindow({ x: 0, y: 0, width: 1100, height: 700, frame: false, webPreferences: { partition: "persist:perry-desktop" } });
      try {
        await w.loadURL(${JSON.stringify(`${BASE}/chat`)});
        const page = (script) => w.webContents.executeJavaScript(script);
        for (let i = 0; i < 100 && !(await page('Boolean(document.querySelector("header[data-desktop-bar]"))')); i++) await new Promise((done) => setTimeout(done, 200));
        const measure = () => page(\`(() => {
          const bar = document.querySelector('[data-desktop-bar="sidebar"]'), top = document.querySelector("header[data-desktop-bar]");
          const name = bar.querySelector("a").getBoundingClientRect(), barBox = bar.getBoundingClientRect();
          return { name: Math.round(name.left), nameMiddle: Math.round(name.top + name.height / 2), row: Math.round(barBox.height), topBar: Math.round(top.getBoundingClientRect().left + parseFloat(getComputedStyle(top).paddingLeft)) };
        })()\`);
        const shot = async (name) => (await w.webContents.capturePage()).toPNG().toString("base64");
        await page('localStorage.setItem("perry.theme", "light"); location.reload(); true');
        for (let i = 0; i < 100 && !(await page('Boolean(document.querySelector("header[data-desktop-bar]"))')); i++) await new Promise((done) => setTimeout(done, 200));
        await page('document.documentElement.dataset.desktop = "mac"; true');
        await new Promise((done) => setTimeout(done, 800));
        const open = await measure();
        const pictures = { light: await shot() };
        await page('document.querySelector("header [data-slot=sidebar-trigger]").click(); true');
        await new Promise((done) => setTimeout(done, 500));
        const folded = await measure();
        await page('document.documentElement.toggleAttribute("data-desktop-fullscreen", true); true');
        await new Promise((done) => setTimeout(done, 300));
        const fullscreen = await measure();
        await page('document.documentElement.removeAttribute("data-desktop-fullscreen"); document.querySelector("header [data-slot=sidebar-trigger]").click(); localStorage.setItem("perry.theme", "dark"); location.reload(); true');
        for (let i = 0; i < 100 && !(await page('Boolean(document.querySelector("header[data-desktop-bar]"))')); i++) await new Promise((done) => setTimeout(done, 200));
        await page('document.documentElement.dataset.desktop = "mac"; localStorage.removeItem("perry.theme"); true');
        await new Promise((done) => setTimeout(done, 800));
        pictures.dark = await shot();
        return { open, folded, fullscreen, pictures };
      } finally { w.destroy(); }`);
    const pictures = room.pictures as { light: string; dark: string };
    writeFileSync(join(outDir, "mac-layout-light.png"), Buffer.from(pictures.light, "base64"));
    writeFileSync(join(outDir, "mac-layout-dark.png"), Buffer.from(pictures.dark, "base64"));
    const { open, folded, fullscreen } = room as Record<"open" | "folded" | "fullscreen", { name: number; nameMiddle: number; row: number; topBar: number }>;
    assert.ok(open.name >= 72, `the name starts at ${open.name}, under the traffic lights`);
    assert.equal(open.row, 48);
    assert.equal(open.nameMiddle, 24, "the name sits level with the traffic lights");
    // Folded to icons, the sidebar's icons start below the traffic lights and the top bar after them.
    assert.ok(folded.nameMiddle > 48 && folded.topBar >= 72, JSON.stringify(folded));
    assert.ok(fullscreen.topBar < 72 && fullscreen.nameMiddle < 48, JSON.stringify(fullscreen));
    return { open, folded, fullscreen };
  });

  await step("aBrowserSeesTheDashboardAsBefore", async () => {
    // The same dashboard in a window without the app's preload, as in a browser: no marks, no drag, today's spacing.
    const seen = await one.main<Record<string, string | boolean>>(`
      const w = new electron.BrowserWindow({ width: 1100, height: 700, show: false, webPreferences: { partition: "persist:perry-desktop" } });
      try {
        await w.loadURL(${JSON.stringify(`${BASE}/chat`)});
        const page = (script) => w.webContents.executeJavaScript(script);
        for (let i = 0; i < 100 && !(await page('Boolean(document.querySelector("header[data-desktop-bar]"))')); i++) await new Promise((done) => setTimeout(done, 200));
        return await page(\`(() => {
          const top = getComputedStyle(document.querySelector("header[data-desktop-bar]")), side = getComputedStyle(document.querySelector('[data-desktop-bar="sidebar"]'));
          return { marked: document.documentElement.hasAttribute("data-desktop"), strip: getComputedStyle(document.body, "::before").content,
            topBar: top.padding, topBarRegion: top.getPropertyValue("-webkit-app-region"), sidebar: side.padding, sidebarRegion: side.getPropertyValue("-webkit-app-region") };
        })()\`);
      } finally { w.destroy(); }`);
    assert.deepEqual(seen, { marked: false, strip: "none", topBar: "0px 12px", topBarRegion: "none", sidebar: "8px 8px 0px", sidebarRegion: "none" });
    return seen;
  });

  await step("anOlderPerryKeepsTheTitleBar", async () => {
    // An older Perry says nothing of the frame in /api/version: the window is made again with its title bar,
    // its page unmarked; once it says so again, without. Each is remembered, so the next window is made right.
    const made = () => one.main<number>(`return globalThis.windowsMade;`);
    await one.main(`globalThis.windowsMade = 0; electron.app.on("browser-window-created", () => globalThis.windowsMade++);
      globalThis.realNetFetch = electron.net.fetch;
      electron.net.fetch = async (url, options) => {
        const answer = await globalThis.realNetFetch.call(electron.net, url, options);
        if (!globalThis.olderPerry || !String(url).endsWith("/api/version")) return answer;
        const { desktopFrame, ...body } = await answer.json();
        return new Response(JSON.stringify(body), { status: answer.status, headers: { "content-type": "application/json" } });
      };
      return true;`);
    const framed = () => one.page<{ desktop: string | null; overlay: boolean }>(`({ desktop: document.documentElement.dataset.desktop ?? null, overlay: navigator.windowControlsOverlay.visible })`);
    try {
      await one.main(`globalThis.olderPerry = true; globalThis.perryDesktop.reload(); return true;`);
      await app.until(async () => (await made()) === 1 && await one.signedIn(), "the window made again", 30);
      await app.until(async () => (await one.state())?.visible === true, "shown", 15);
      assert.deepEqual(await framed(), { desktop: null, overlay: false });
      assert.equal(JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")).ownFrame, false);
      await xShot(one, "older-perry.png");
      // Closed and opened again: made with its title bar straight away.
      await one.close();
      await app.until(async () => (await one.state()) === null, "closed", 10);
      await one.click("Open Perry");
      await app.until(() => one.signedIn(), "open again", 30);
      assert.equal(await made(), 2);
      assert.deepEqual(await framed(), { desktop: null, overlay: false });
    } finally {
      await one.main(`globalThis.olderPerry = false; electron.net.fetch = globalThis.realNetFetch; return true;`);
    }
    await one.main(`globalThis.perryDesktop.reload(); return true;`);
    await app.until(async () => (await made()) === 3 && await one.signedIn(), "the window made again without one", 30);
    assert.deepEqual(await framed(), { desktop: "linux", overlay: true });
    assert.equal(JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")).ownFrame, true);
  });

  await step("trayHasItsItemsAndTheCount", async () => {
    await app.until(async () => (await one.titles()).includes("Needs you (1)"), "Needs you (1)", 30);
    const titles = await one.titles();
    for (const label of ["Open Perry", "Needs you (1)", "Pause Perry", "Show pet", "Open at login", "Quit Perry"]) assert.ok(titles.includes(label), `missing: ${label}`);
    assert.ok(titles.some((title) => title.startsWith("Talk to Perry")), "missing: Talk to Perry");
    assert.equal(await one.main<boolean>(`return Boolean(d.tray()) && !d.tray().isDestroyed() && d.hasTray();`), true);
    return titles;
  });

  await step("nothingSaidForWhatWasAlreadyWaiting", async () => {
    await sleep(2_000);
    assert.deepEqual(shown(), []);
  });

  // The fake agent, like Grok, runs one turn at a time: each approval is answered before the next is asked for.
  const finished = (chat: string) => app.until(async () => !(await app.getChat(chat)).isRunning, "the reply finished", 60);

  await step("quietWhileTheOwnerLooks", async () => {
    await one.main(`d.window().focus(); return true;`);
    await app.until(async () => Boolean((await one.state())?.focused), "a focused window", 10);
    await decide(waitingBefore.approval);
    await finished(waitingBefore.chat);
    await app.until(async () => (await one.titles()).includes("Nothing needs you"), "nothing waiting", 30);
    const looked = await askToRun("echo while-looking");
    await app.until(async () => (await one.titles()).includes("Needs you (1)"), "Needs you (1)", 30);
    await sleep(1_000);
    await decide(looked.approval);
    await finished(looked.chat);
    await sleep(1_500);
    assert.deepEqual(shown(), []);
  });

  await step("closingKeepsTheAppInTheTray", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    await sleep(500);
    assert.equal(one.child.exitCode, null);
    assert.deepEqual(await one.main<string[]>(`return ${WINDOWS}.map((w) => w.webContents.getURL());`), []);
  });

  let clicked: { chat: string; approval: Approval } | null = null;
  await step("newApprovalNotifiesAndTheClickOpensIt", async () => {
    // Replies finished earlier are none of this step's business.
    const before = shown().length;
    // Named first, so the command is in the approval and not in the chat's title.
    const chat = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:renameChat", { key: KEY, id: chat, title: "Tidy up" });
    await app.call("dashboard:sendChat", { key: KEY, id: chat, text: "RUN echo SECRET-IN-COMMAND-1234" });
    let approval: Approval | undefined;
    await app.until(async () => Boolean(approval = (await pending()).find((row) => row.chat?.id === chat)), "an approval", 60);
    clicked = { chat, approval: approval! };
    const note = await notification(before, "Perry needs your approval");
    assert.equal(note.body, "A command is waiting in Tidy up.");
    await sleep(1_500);
    assert.equal(shown().slice(before).filter((n) => n.title === note.title).length, 1, "shown once");
    press(note);
    await app.until(async () => (await one.state())?.url === `${BASE}/chat/${clicked!.chat}` && one.signedIn(), "the approval's chat", 60);
    // The item itself, not only its address: the command is on the page, waiting to be answered.
    await app.until(() => one.page<boolean>(`document.body.innerText.includes("echo SECRET-IN-COMMAND-1234") && /approve|allow/i.test(document.body.innerText)`), "the approval on screen", 60);
    await sleep(500);
    await one.shot("approval-opened.png");
    const opened = new URL((await one.state())!.url).pathname;
    await one.close();
    await decide(clicked.approval);
    await finished(clicked.chat);
    await sleep(1_500);
    return { body: note.body, opened };
  });

  await step("answeredElsewhereTakesItsNotificationDown", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    const before = shown().length;
    const other = await askToRun("echo answered-elsewhere");
    const note = await notification(before, "Perry needs your approval");
    await decide(other.approval);
    await app.until(() => notes_.some((n) => n.event === "closed" && n.id === note.id), "the notification taken down", 30);
    const reply = await notification(before, "Perry replied");
    press(reply);
    await app.until(async () => (await one.state())?.url === `${BASE}/chat/${other.chat}`, "the reply's chat", 60);
    return { reply: reply.body };
  });

  await step("aQuestionNotifiesAndTheClickOpensItsChat", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    const chat = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:sendChat", { key: KEY, id: chat, text: "QUIET 45" });
    await app.until(() => app.turnsOf(chat).some((turn) => turn.status === "running"), "a running turn", 60);
    const before = shown().length;
    const { token } = JSON.parse(readFileSync(join(app.home, "runner.json"), "utf8")) as { token: string };
    await app.call("questions:request", { token, turnId: app.turnsOf(chat).find((turn) => turn.status === "running")!._id, nativeId: "desktop-e2e-question", questions: [{ id: "detail", header: "Detail", question: "How much detail would you like?", options: [{ label: "Brief", description: "A short answer" }] }] });
    const note = await notification(before, "Perry has a question");
    assert.equal(note.body, "How much detail would you like?");
    press(note);
    await app.until(async () => (await one.state())?.url === `${BASE}/chat/${chat}`, "the question's chat", 60);
  });

  await step("needsYouOpensTheBoard", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    await one.click((await one.titles()).find((title) => /needs you/i.test(title))!);
    await app.until(async () => (await one.state())?.url === `${BASE}/board?tab=needs+you`, "the Board", 60);
    assert.ok(await one.signedIn());
    await one.shot("needs-you.png");
  });

  await step("pauseAndResumeReachPerry", async () => {
    await one.click("Pause Perry");
    await app.until(paused, "paused", 15);
    await app.until(async () => (await one.titles()).includes("Resume Perry"), "the Resume item", 15);
    await app.call("pause:set", { key: KEY, paused: false, from: "web" });
    await app.until(async () => (await one.titles()).includes("Pause Perry"), "a pause ended elsewhere", 15);
  });

  await step("thePetIsAModeOfIt", async () => {
    const urls = () => one.main<string[]>(`return ${WINDOWS}.map((w) => w.webContents.getURL().split("#")[0]);`);
    assert.equal((await urls()).length, 1);
    await one.click("Show pet");
    await app.until(async () => (await urls()).includes(`${BASE}/pet`), "the pet's window", 45);
    const items = await one.menu();
    assert.ok(items.find((i) => i.label === "Pet")?.sub?.includes("Restart"));
    assert.equal(JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")).pet, true);
    await one.click("Show pet");
    await app.until(async () => (await urls()).length === 1, "only the dashboard's window", 15);
    assert.ok(!(await one.titles()).includes("Pet"));
    assert.equal(JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")).pet, false);
  });

  await step("aTalkAskedForWhileThePetIsAwayIsHeard", async () => {
    // What each window is told of talking, from the moment it is made; and each time a page starts listening.
    await one.main(`globalThis.talk = { sent: [], ready: 0 };
      globalThis.talk.spy = (_event, contents) => { const send = contents.send.bind(contents); contents.send = (channel, ...args) => { if (channel === "pet:voice") globalThis.talk.sent.push(args[0]); send(channel, ...args); }; };
      globalThis.talk.count = () => { globalThis.talk.ready++; };
      electron.app.on("web-contents-created", globalThis.talk.spy);
      electron.ipcMain.on("pet:voice-ready", globalThis.talk.count);
      return true;`);
    const talk = () => one.main<{ sent: string[]; ready: number }>(`return { sent: globalThis.talk.sent, ready: globalThis.talk.ready };`);
    const petOff = async () => {
      await one.main(`d.menu().find((item) => item.label === "Show pet").click({ checked: false }); return true;`);
      await app.until(() => one.main<boolean>(`return ${WINDOWS}.length === 0;`), "the pet gone", 15);
    };
    try {
      // The pet is off: the hotkey brings him back, and is heard once his page is there.
      await one.close();
      await one.main(`globalThis.perryFakeKeys.shortcut(); return true;`);
      await app.until(async () => (await talk()).sent.includes("start"), "the talk reaching his page", 45);
      assert.equal((await talk()).sent.filter((type) => type === "start").length, 1);
      await one.main(`globalThis.perryFakeKeys.escape(); return true;`);
      await petOff();
      // Sent home before his page is there: the talk is dropped, not kept for the next time.
      await sleep(1_000);
      const before = await talk();
      await one.main(`globalThis.perryFakeKeys.shortcut(); await new Promise((done) => setTimeout(done, 300));
        d.menu().find((item) => item.label === "Show pet").click({ checked: false }); return true;`);
      await one.click("Show pet");
      await app.until(async () => (await talk()).ready > before.ready, "his page again", 45);
      await sleep(1_500);
      assert.deepEqual((await talk()).sent, before.sent, "a dropped talk was started");
      await petOff();
      return before;
    } finally {
      await one.main(`electron.app.off("web-contents-created", globalThis.talk.spy); electron.ipcMain.off("pet:voice-ready", globalThis.talk.count); return true;`);
    }
  });

  await step("thePetsLinksOpenOnItsOwnPerry", async () => {
    // A pet paired (pet.json) with another Perry than the app's: its pages are not looked for in the app's window.
    const file = join(app.home, "pet.json");
    const before = readFileSync(file, "utf8");
    await one.main(`d.window()?.close(); globalThis.opened = []; globalThis.openExternal = electron.shell.openExternal; electron.shell.openExternal = async (url) => { globalThis.opened.push(url); }; return true;`);
    try {
      writeFileSync(file, JSON.stringify({ ...JSON.parse(before), server: "http://127.0.0.1:1", token: "pet_elsewhere" }));
      assert.equal(await again(["--hidden"]), 0);
      await one.click("Show pet");
      await app.until(async () => (await one.titles()).includes("Pet"), "the pet's items", 15);
      // The Notetaker's items are the app's own now, at the top of its menu, pet or no pet.
      await one.main(`d.menu().find((item) => item.label === "Meetings").click(); return true;`);
      assert.deepEqual(await one.main<string[]>(`return globalThis.opened;`), ["http://127.0.0.1:1/meetings"]);
      assert.equal(await one.state(), null);
    } finally {
      await one.main(`electron.shell.openExternal = globalThis.openExternal; d.menu().find((item) => item.label === "Show pet").click({ checked: false }); return true;`);
      writeFileSync(file, before);
      await again(["--hidden"]);
    }
  });

  await step("aDeletedChatsReplyNotificationComesDown", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    const before = shown().length;
    const { chat, approval } = await askToRun("echo deleted-chat");
    await decide(approval);
    const reply = await notification(before, "Perry replied");
    await finished(chat);
    await app.call("dashboard:deleteChat", { key: KEY, id: chat });
    await app.until(() => notes_.some((n) => n.event === "closed" && n.id === reply.id), "the notification taken down", 30);
  });

  await step("aWindowThatCannotBeSavedStopsNothing", async () => {
    await one.click("Open Perry");
    await app.until(async () => Boolean((await one.state())?.visible), "open", 30);
    // A folder where desktop.json is written first: every save fails.
    const blocked = join(app.home, "desktop.json.next");
    mkdirSync(blocked);
    try {
      await one.close();
      await app.until(async () => (await one.state()) === null, "closed", 10);
      await sleep(1_000);
      assert.equal(one.child.exitCode, null, "the app stopped");
      await one.click("Open Perry");
      await app.until(async () => Boolean((await one.state())?.visible), "open again", 30);
    } finally {
      rmSync(blocked, { recursive: true });
    }
  });

  await step("aDesktopAppThatFailsToStartCanBeStartedAgain", async () => {
    const result = await one.main<{ failed: string; enabled: boolean }>(`const desktop = globalThis.perryDesktop; desktop.dispose();
      const on = electron.screen.on; electron.screen.on = () => { throw new Error("synthetic start failure"); };
      let failed = "";
      try { await desktop.enable(); } catch (error) { failed = error.message; } finally { electron.screen.on = on; }
      return { failed, enabled: desktop.enabled() };`);
    assert.deepEqual(result, { failed: "synthetic start failure", enabled: false });
    assert.equal(await again(), 0);
    await app.until(() => one.signedIn(), "the window and the dashboard", 60);
    await app.until(() => one.main<boolean>(`const now = globalThis.perryDesktop.inspect(); return Boolean(now.tray()) && now.status() === "connected";`), "the tray and live updates", 30);
  });

  await step("openAtLoginIsWrittenAndRemoved", async () => {
    const autostart = join(dirs.config, "autostart");
    const entries = () => existsSync(autostart) ? readdirSync(autostart) : [];
    assert.deepEqual(entries(), []);
    await one.click("Open at login");
    await app.until(() => entries().length === 1, "an autostart entry", 10);
    const written = readFileSync(join(autostart, entries()[0]), "utf8");
    assert.match(written, /--desktop/);
    assert.match(written, /--hidden/);
    assert.ok(!written.includes(KEY));
    await one.click("Open at login");
    await app.until(() => entries().length === 0, "no autostart entry", 10);

    // Inside an AppImage the running program is in a mount that goes when it quits: the file itself is written.
    // An APPIMAGE inherited from another program (its APPDIR is elsewhere) is not this app, and is left alone.
    // A % is a field code in an Exec line, unless written twice.
    const appImage = join(room, "My Apps", "100%ready", "Perry.AppImage");
    const entryAs = async (appDir: string) => {
      await one.main(`process.env.APPIMAGE = ${JSON.stringify(appImage)}; process.env.APPDIR = ${appDir}; return true;`);
      await one.click("Open at login");
      await app.until(() => entries().length === 1, "an autostart entry", 10);
      const exec = readFileSync(join(autostart, entries()[0]), "utf8").split("\n").find((line) => line.startsWith("Exec="))!;
      await one.click("Open at login");
      await app.until(() => entries().length === 0, "no autostart entry", 10);
      return exec;
    };
    const program = await one.main<string>(`return process.execPath;`);
    const asAppImage = await entryAs(`process.execPath.slice(0, process.execPath.lastIndexOf("/"))`);
    const asWritten = appImage.replaceAll("%", "%%");
    assert.ok(asAppImage.includes(`"${asWritten}" `) && !asAppImage.includes(program), asAppImage);
    const inherited = await entryAs(JSON.stringify("/tmp/.mount_another"));
    assert.ok(inherited.includes(`"${program}" `) && !inherited.includes(asWritten), inherited);
    await one.main(`delete process.env.APPIMAGE; delete process.env.APPDIR; return true;`);
    return [written.split("\n").find((line) => line.startsWith("Exec="))!, asAppImage]
      .map((line) => line.replaceAll(REPO, "<repo>").replaceAll(room, "<tmp>").replaceAll(app.home, "<perry-home>"));
  });

  await step("openingAndClosingPilesNothingUp", async () => {
    const count = () => one.main<Record<string, number>>(`return { displayRemoved: electron.screen.listenerCount("display-removed"), activate: electron.app.listenerCount("activate"), look: electron.ipcMain.listenerCount("desktop:look"), windows: electron.BrowserWindow.getAllWindows().length };`);
    await one.close();
    await app.until(async () => (await one.state()) === null, "closed", 10);
    const before = await count();
    for (let i = 0; i < 8; i++) {
      await one.click("Open Perry");
      await app.until(async () => Boolean(await one.state()), "open", 10);
      await one.close();
      await app.until(async () => (await one.state()) === null, "closed", 10);
    }
    assert.deepEqual(await count(), before);
    return before;
  });

  await step("aSecondLaunchFocusesTheFirst", async () => {
    await sleep(500);
    assert.equal(await again(), 0);
    await app.until(async () => { const now = await one.state(); return Boolean(now?.visible && now.focused); }, "the first one's window in front", 30);
    assert.equal(await again(["--hidden"]), 0);
    await one.main(`d.window().minimize(); return true;`);
    assert.equal(await again(), 0);
    await app.until(async () => { const now = await one.state(); return Boolean(now?.visible); }, "the window back", 15);
    assert.equal(await one.main<number>(`return ${WINDOWS}.length;`), 1);
  });

  const wanted = { x: 140, y: 90, width: 900, height: 640 };
  await step("aRestartRestoresTheWindow", async () => {
    await app.until(async () => one.signedIn(), "signed in", 60);
    await one.main(`d.window().setBounds(${JSON.stringify(wanted)}); return true;`);
    await sleep(1_200);
    await one.click("Quit Perry");
    await one.gone();
    await app.until(() => !left(app.home), "no process left after Quit", 15);
    desktop = one = await launch();
    await app.until(async () => one.signedIn(), "signed in again", 60);
    assert.deepEqual((await one.state())!.bounds, wanted);
    return (await one.state())!.bounds;
  });

  await step("aWindowSavedOffScreenComesBackOnScreen", async () => {
    const seen = [];
    // A screen that is gone; and one wider than this screen, which only overlaps it until it is shrunk to fit.
    for (const saved of [{ x: 9000, y: 7000, width: 900, height: 640 }, { x: -(SCREEN.width + 100), y: 90, width: SCREEN.width + 300, height: 640 }]) {
      await one.quit();
      const file = join(app.home, "desktop.json");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), bounds: saved, maximized: false }));
      desktop = one = await launch();
      await app.until(async () => Boolean((await one.state())?.visible), "the window", 30);
      const { bounds } = (await one.state())!;
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= SCREEN.width && bounds.y + bounds.height <= SCREEN.height, JSON.stringify(bounds));
      seen.push(bounds);
    }
    return seen;
  });

  await step("aLoginStartOpensNoWindow", async () => {
    await one.quit();
    desktop = one = await launch(["--hidden"]);
    await app.until(async () => (await one.titles()).some((label) => label.startsWith("Needs you") || label === "Nothing needs you"), "the menu", 30);
    await sleep(2_000);
    assert.equal(await one.state(), null);
    assert.equal(await one.main<boolean>(`return Boolean(d.tray());`), true);
  });

  // Run from a checkout, as here, the app leaves starting Perry to whoever runs it (../apps-no-cli has the installed one).
  await step("aPerryThatWentIsFoundAgain", async () => {
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected", 30);
    await stopServer();
    await app.until(async () => one.main<boolean>(`return d.status() === "down";`), "the app noticing", 90);
    assert.ok(!(await one.titles()).some((label) => /is running|isn't running|Start Perry/.test(label)));
    await startServer();
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected again", 90);
  });

  await step("tryAgainStartsPerry", async () => {
    await one.quit();
    await stopServer();
    // Standing in for the `perry` command setup writes: the real one would install a service on this computer.
    mkdirSync(join(app.home, "bin"), { recursive: true });
    writeFileSync(join(app.home, "bin", "perry"), `#!/bin/sh\nif [ "$1" = running ]; then echo "{}"; exit 0; fi\necho "$1" >> "$PERRY_HOME/start-asked"\nif [ -f "$PERRY_HOME/start-hangs" ]; then rm "$PERRY_HOME/start-hangs"; sleep 8; echo late > "$PERRY_HOME/start-finished"; echo "synthetic late failure" >&2; exit 1; fi\nif [ -f "$PERRY_HOME/start-fails" ]; then echo "synthetic start failure" >&2; exit 1; fi\n`, { mode: 0o755 });
    writeFileSync(join(app.home, "start-fails"), "");
    // The port from .env.local, so that a change there is a change of Perry.
    desktop = one = await launch([], { PERRY_PORT: undefined });
    // What Perry's own commands printed is under "Details", closed (innerText leaves it out): read with the screen.
    const text = () => one.page<string>(`document.body.innerText + "\\n" + document.getElementById("details-text").textContent`);
    const tryAgain = () => one.page(`document.getElementById("retry").click(), true`);
    await app.until(async () => (await text()).includes("Perry couldn't open") && one.page<boolean>(`!document.getElementById("retry").hidden`), "the screen saying he couldn't open", 60);
    await one.shot("could-not-open.png");
    assert.ok(!existsSync(join(app.home, "start-asked")), "started without being asked");
    await tryAgain();
    // Tried three times, with a wait between.
    await app.until(async () => (await text()).includes("Perry couldn't open") && (await text()).includes("synthetic start failure"), "why it did not start", 90);
    rmSync(join(app.home, "start-fails"));
    const asked = () => readFileSync(join(app.home, "start-asked"), "utf8").trim().split("\n");
    assert.deepEqual(asked(), ["start", "start", "start"]);
    // The connection changes while a start is running: it is given up, and says nothing afterwards.
    writeFileSync(join(app.home, "start-hangs"), "");
    await tryAgain();
    await app.until(() => asked().length === 4, "perry start run again", 20);
    writeFileSync(ENV_FILE, `# written by artifacts/desktop-app/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=1\n`, { mode: 0o600 });
    await app.until(async () => (await text()).includes("Nothing answers at 127.0.0.1:1"), "the screen for the new address", 20);
    await sleep(9_000);
    assert.ok(!existsSync(join(app.home, "start-finished")), "the start was left running");
    assert.ok(!(await text()).includes("synthetic late failure"), "the old start wrote on the screen");
    writeEnv(KEY);
    await app.until(async () => (await one.main<{ base: string }>(`return d.connection();`)).base === BASE && (await text()).includes(`Nothing answers at ${new URL(BASE).host}`), "back on the first address", 30);
    await tryAgain();
    await app.until(() => asked().length === 5, "perry start run once more", 20);
    await startServer();
    await app.until(async () => one.signedIn(), "the dashboard once Perry is up", 90);
    assert.deepEqual(asked(), Array(5).fill("start"));
  });

  await step("aRotatedKeySignsInAgain", async () => {
    const next = "desktop-app-e2e-rotated-key";
    await stopServer();
    rotated = spawn("node", [join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", PORT], { cwd: REPO, env: { ...process.env, ...serverEnv, PERRY_HOME: app.home, PERRY_PORT: PORT, DASHBOARD_KEY: next, NODE_ENV: "production" }, stdio: "ignore" });
    try {
      await app.until(healthy, "the server with a new key", 90);
      writeEnv(next);
      await app.until(async () => one.signedIn(), "signed in with the new key", 90);
      await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected with the new key", 60);
    } finally {
      await stopped(rotated);
      writeEnv(KEY);
      await startServer();
    }
    await app.until(async () => one.signedIn(), "signed in with the first key again", 90);
  });

  await step("rotatingFromSettingsKeepsThisWindowSignedIn", async () => {
    const keyInFile = () => /^DASHBOARD_KEY=(.*)$/m.exec(readFileSync(ENV_FILE, "utf8"))![1];
    /** Words to the running app, as `perry pet reload` and `perry update` send them. */
    const send = async (command: string, args: string[]) => {
      const child = spawn(command, args, { cwd: REPO, env: appEnv(), stdio: "ignore" });
      await new Promise((done) => child.once("exit", done));
    };
    try {
      await one.main(`d.window().loadURL(${JSON.stringify(`${BASE}/settings/security`)}); return true;`);
      await app.until(async () => one.signedIn(), "Settings", 60);
      await one.page(`window.notReloaded = true`);
      await one.main(`globalThis.keyReloads = 0; electron.app.on("second-instance", (_e, _c, _d, data) => { if (data?.argv?.includes("--new-key")) globalThis.keyReloads++; }); return true;`);
      const reloads = () => one.main<number>(`return globalThis.keyReloads;`);
      assert.equal(await one.page<number>(`fetch("/api/session/rotate", { method: "POST" }).then((r) => r.status)`), 200);
      assert.notEqual(keyInFile(), KEY);
      // The tray's own reads move to the new key; the page, signed in by the rotation, is left as it is.
      await sleep(5_000);
      await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected with the new key", 60);
      // The server's own `perry pet reload`, and one more that surely arrives after the app read the new key.
      await app.until(async () => (await reloads()) === 1, "the server's reload", 30);
      await send(process.execPath, [join(REPO, "scripts", "perry.ts"), "pet", "reload"]);
      await app.until(async () => (await reloads()) === 2, "a late reload", 30);
      await sleep(5_000);
      assert.ok(await one.page<boolean>(`window.notReloaded === true`), "the page was reloaded");
      assert.ok(await one.signedIn());
      // `perry update`'s reload still loads the page again, on the new build.
      await send(electron, ["--ozone-platform=x11", join(REPO, "pet"), "--reload"]);
      await app.until(async () => (await one.signedIn()) && one.page<boolean>(`window.notReloaded === undefined`), "an update's reload", 60);
      // And when that reload is the first to see a new key (before the watch of .env.local does).
      await one.page(`window.notReloaded = true`);
      assert.equal(await one.page<number>(`fetch("/api/session/rotate", { method: "POST" }).then((r) => r.status)`), 200);
      await one.main(`electron.app.emit("second-instance", {}, [], "", { argv: ["--reload"] }); return true;`);
      await app.until(async () => (await one.signedIn()) && one.page<boolean>(`window.notReloaded === undefined`), "an update's reload with a new key", 60);
    } finally {
      // Back to the first key, also after a failure, as every later check uses it: this window's session
      // ends with the restart, and the app signs it in again.
      await stopServer();
      writeEnv(KEY);
      await startServer();
    }
    await app.until(async () => one.signedIn(), "signed in again", 120);
  });

  await step("withNoTrayTheWindowCarriesTheMenu", async () => {
    await one.quit();
    desktop = one = await launch(["--hidden"], { XDG_CURRENT_DESKTOP: "GNOME" });
    await app.until(async () => Boolean((await one.state())?.visible), "a window although started hidden", 30);
    assert.equal(await one.main<boolean>(`return d.hasTray();`), false);
    assert.equal(await one.main<boolean>(`return Boolean(d.tray());`), false);
    // Its menu is in a title bar, which the window keeps for a dashboard that makes room for none.
    await app.until(() => one.signedIn(), "signed in", 60);
    assert.equal(await one.main<boolean>(`return d.window().isMenuBarVisible();`), true);
    assert.deepEqual(await one.page(`[document.documentElement.dataset.desktop ?? null, navigator.windowControlsOverlay.visible]`), [null, false]);
    await one.close();
    await one.gone();
    desktop = null;
    await app.until(() => !left(app.home), "no process left once the window closed", 15);
  });

  // --- Installed, on Perry's own computer ---------------------------------------------

  await step("anInstalledAppFindsTheKeyThroughThePerryCommand", async () => {
    await desktop?.quit().catch(() => {});
    desktop = null;
    // As installed: pet/ alone in a resources folder, nowhere near a checkout, and opened as from an app launcher,
    // with no PERRY_HOME or PERRY_PORT. HOME is this check's own, so Perry's folder is <HOME>/.perry.
    const appDir = join(room, "installed", "resources", "app");
    cpSync(join(REPO, "pet"), appDir, { recursive: true, filter: (source) => !source.endsWith("node_modules") && !source.endsWith(".ts") && source !== join(REPO, "pet", "installer") });
    // The installed app starts at the installer's entry (pet/installer/build.mjs copies it in as packaged.js).
    cpSync(join(REPO, "pet", "installer", "entry.js"), join(appDir, "packaged.js"));
    writeFileSync(join(appDir, "package.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")), main: "packaged.js" }));
    symlinkSync(join(REPO, "pet", "node_modules"), join(appDir, "node_modules"));
    const home = join(dirs.home, ".perry");
    const installed = () => launch([], { PERRY_HOME: undefined, PERRY_PORT: undefined }, appDir);
    desktop = await installed();
    let one = desktop;
    // Perry not set up here yet: nothing names a checkout, so it offers pairing.
    await app.until(async () => (await one.page<string>(`document.body.innerText`)).includes("Let’s set you up"), "the welcome", 60);
    // The real `perry link`, which `perry setup` runs; the open app takes it from there.
    const linked = spawnSync(process.execPath, [join(REPO, "scripts", "perry.ts"), "link"], { cwd: REPO, env: { ...process.env, PERRY_HOME: home, PERRY_NO_PATH: "1" }, encoding: "utf8" });
    assert.equal(linked.status, 0, linked.stderr);
    await app.until(async () => one.signedIn(), "signed in with the key the checkout holds", 90);
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "live updates", 30);
    assert.deepEqual(await one.main(`return d.connection();`), { mode: "local", base: BASE });
    await one.shot("installed-signed-in.png");
    // The checkout's .env.local is watched, not the one beside the installed app.
    writeFileSync(ENV_FILE, `# written by artifacts/desktop-app/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=1\n`, { mode: 0o600 });
    await app.until(async () => (await one.main<{ base: string }>(`return d.connection();`)).base === "http://127.0.0.1:1", "the change read", 20);
    writeEnv(KEY);
    await app.until(async () => one.signedIn(), "back again", 60);
    await one.quit();
    // Started again, with the command already there.
    desktop = one = await installed();
    await app.until(async () => one.signedIn(), "signed in from the start", 90);
    await one.quit();
    desktop = null;
    await app.until(() => !processes(join(dirs.config, "perry-pet")), "no process left", 15);
    // The key stayed in the checkout: nothing the app keeps holds it.
    const holding = filesHolding(KEY, home, dirs.config, dirs.data, dirs.cache);
    assert.deepEqual(holding, []);
    return { launcher: readFileSync(join(home, "bin", "perry"), "utf8").split("\n")[1].replaceAll(REPO, "<repo>"), filesHoldingTheKey: holding };
  });

  // --- Hold-to-talk -------------------------------------------------------------------

  await talkSteps({
    step, app, outDir, key: KEY, room, left, stopServer, startServer,
    launch: (env) => launch([], env),
    quitCurrent: async () => { await desktop?.quit().catch(() => {}); desktop = null; },
    use: (next) => { desktop = next as App | null; },
  });

  // --- Another computer ---------------------------------------------------------------

  await step("anAddressKeepsThePortItNames", async () => {
    const { serverOrigin } = await import(join(REPO, "pet", "desktop", "server.js"));
    const typed = ["perry-box", "perry-box:80", "http://perry-box", "perry-box:7000", "[::1]:80", "https://name.ts.net"];
    assert.deepEqual(typed.map((address) => serverOrigin(address)), ["http://perry-box:7377", "http://perry-box", "http://perry-box", "http://perry-box:7000", "http://[::1]", "https://name.ts.net"]);
  });

  await step("anotherComputerPairsByCode", async () => {
    await desktop?.quit().catch(() => {});
    desktop = null;
    rmSync(ENV_FILE);
    const laptop = mkdtempSync(join(tmpdir(), "perry-desktop-laptop-"));
    const otherHome = mkdtempSync(join(tmpdir(), "perry-desktop-other-"));
    homes.push(laptop, otherHome);

    // The laptop's address for Perry: bytes passed on unchanged, and kept, so that what reaches which server can be
    // seen. It can be pointed at another real Perry, as an address given to another computer would be.
    const sent: Array<{ to: number; method: string; path: string; text: string }> = [];
    const streams = new Set<ServerResponse>();
    const drop = () => { for (const stream of streams) stream.destroy(); streams.clear(); };
    let upstream = Number(PORT);
    /** Faults put in on purpose: pairing requests kept waiting, one call that fails, streams that end after their headers. */
    let holding: Array<() => void> | null = null;
    let failOnce = "";
    let flapping = false;
    proxy = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const raw = Buffer.concat(chunks);
        sent.push({ to: upstream, method: incoming.method!, path: incoming.url!, text: `${JSON.stringify(incoming.headers)}\n${raw.toString("utf8")}` });
        if (flapping && incoming.url?.startsWith("/api/backend/events")) {
          outgoing.writeHead(200, { "content-type": "text/event-stream" });
          outgoing.flushHeaders();
          setTimeout(() => outgoing.destroy(), 100);
          return;
        }
        if (failOnce && incoming.url === "/api/backend/call" && raw.includes(`"${failOnce}"`)) {
          failOnce = "";
          outgoing.writeHead(500, { "content-type": "application/json" });
          outgoing.end(JSON.stringify({ error: "a synthetic failure" }));
          return;
        }
        const pass = () => {
          const onward = forward({ host: "127.0.0.1", port: upstream, path: incoming.url, method: incoming.method, headers: incoming.headers }, (answer) => {
            outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
            if (incoming.url?.startsWith("/api/backend/events")) streams.add(outgoing);
            answer.pipe(outgoing);
          });
          onward.on("error", () => outgoing.destroy());
          outgoing.on("close", () => { streams.delete(outgoing); onward.destroy(); });
          onward.end(raw.length ? raw : undefined);
        };
        if (holding && raw.includes('"devices:redeem"')) holding.push(pass);
        else pass();
      });
    });
    await new Promise<void>((done) => proxy!.listen(0, "127.0.0.1", done));
    const remote = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

    // A second real Perry, with its own folder and key.
    const otherPort = await freePort();
    other = spawn("node", [join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(otherPort)], { cwd: REPO, env: { ...process.env, ...serverEnv, PERRY_HOME: otherHome, PERRY_PORT: String(otherPort), DASHBOARD_KEY: "desktop-app-e2e-other-key", NODE_ENV: "production" }, stdio: "ignore" });
    const version = async (base: string) => await (await fetch(`${base}/api/version`)).json() as { apiVersion: number; serverId: string };
    await app.until(async () => Boolean((await version(`http://127.0.0.1:${otherPort}`)).serverId), "a second Perry", 90);
    const [mine, theirs] = [await version(BASE), await version(`http://127.0.0.1:${otherPort}`)];
    assert.notEqual(mine.serverId, theirs.serverId);

    const newCode = async () => (await app.call<{ code: string }>("devices:pairStart", { key: KEY, kind: "desktop" })).code;
    const listed = async () => (await app.call<{ devices: Array<{ id: string; name: string; kind: string; platform?: string; appVersion?: string }> }>("devices:list", { key: KEY })).devices;
    const installIdOf = (id: string) => app.rows("petDevices").find((row) => row._id === id)?.installId as string | undefined;

    desktop = await launch([], { PERRY_HOME: laptop });
    const one = desktop;
    const text = () => one.page<string>(`document.body.innerText`);
    const submit = (code: string) => one.page(`document.getElementById("address").value = ${JSON.stringify(remote)}; document.getElementById("code").value = ${JSON.stringify(code)}; document.getElementById("pairing").requestSubmit(), true`);
    // The first screen is the welcome: the pairing form is two presses on (welcome, then adding this computer to a Perry).
    const toPairing = () => one.page(`(async () => { for (const id of ["welcome-go", "pick-add", "start-go"]) { for (let i = 0; i < 50 && !document.getElementById(id); i++) await new Promise((r) => setTimeout(r, 100)); document.getElementById(id)?.click(); } return true; })()`);
    const file = join(laptop, "desktop.json");
    const saved = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, string | undefined>;
    const session = () => one.page<{ unlocked: boolean; device?: { id: string; name: string; kind: string } }>(`fetch("/api/session", { cache: "no-store" }).then((r) => r.json())`);

    await app.until(async () => (await text()).includes("Let’s set you up"), "the welcome", 60);
    await toPairing();
    await app.until(() => one.page<boolean>(`Boolean(document.getElementById("pairing"))`), "the pairing screen", 60);
    const code = await newCode();
    // Closed and opened again while a pairing is being asked for: still busy, and a second one is not sent.
    const held: Array<() => void> = [];
    holding = held;
    await submit("WRNG-CODE");
    await app.until(() => held.length === 1, "the pairing request", 10);
    await one.close();
    await app.until(async () => (await one.state()) === null, "closed", 10);
    await one.click("Open Perry");
    await app.until(() => one.page<boolean>(`document.getElementById("pair").disabled`), "the screen still busy", 10);
    await submit(code);
    await sleep(1_000);
    assert.equal(held.length, 1, "a second pairing was sent");
    holding = null;
    held[0]();
    await app.until(async () => (await text()).includes("That pairing code is wrong") && one.page<boolean>(`!document.getElementById("pair").disabled`), "why it did not pair", 30);
    await one.shot("pairing.png");
    await submit(code);
    await app.until(async () => one.signedIn(remote), "the dashboard on the paired computer", 90);

    const [device, ...others] = await listed();
    assert.deepEqual(others, []);
    assert.equal(device.kind, "desktop");
    assert.equal(device.platform, "linux");
    assert.ok(device.appVersion);
    const { installId, key: deviceKey } = saved() as { installId: string; key: string };
    assert.ok(deviceKey.startsWith("dev_"));
    assert.equal(installIdOf(device.id), installId);
    assert.equal(saved().serverId, mine.serverId);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    // The window holds a device session, not the owner's, and not the key.
    assert.deepEqual((await session()).device, { id: device.id, name: device.name, kind: "desktop" });
    assert.ok(sent.some((row) => row.method === "POST" && row.path === "/api/session" && row.text.includes(deviceKey)), "the key traded for a session");

    // Live updates and a call, both with the device key.
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "live updates", 30);
    await app.until(() => sent.some((row) => row.text.includes('"devices:checkIn"')), "a check-in", 15);
    // The window's own reads are left out of what follows. The read of the pause fails once, the stream still up: asked again.
    await one.close();
    await app.until(async () => (await one.state()) === null, "closed", 10);
    await sleep(2_000);
    failOnce = "pause:status";
    await app.call("pause:set", { key: KEY, paused: true, from: "web" });
    await app.until(async () => (await one.titles()).includes("Resume Perry"), "a pause made elsewhere, read at the second try", 20);
    assert.equal(failOnce, "", "no read failed");
    await one.click("Resume Perry");
    await app.until(async () => !(await paused()), "resumed from the laptop", 15);

    // A stream that ends right after its headers is waited on longer each time, not asked again every second.
    const flappedFrom = sent.length;
    flapping = true;
    drop();
    await sleep(12_000);
    flapping = false;
    const attempts = sent.slice(flappedFrom).filter((row) => row.path.startsWith("/api/backend/events")).length;
    assert.ok(attempts >= 2 && attempts <= 5, `${attempts} streams in 12 seconds`);
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected again", 60);

    // Another Perry at the same address: it is asked who it is, and sent neither the key nor the session.
    await one.close();
    await app.until(async () => (await one.state()) === null, "closed", 10);
    await sleep(1_500);
    upstream = otherPort;
    drop();
    await app.until(async () => (await one.titles()).includes("A different Perry answers"), "the tray saying so", 60);
    await one.click("Open Perry");
    await app.until(async () => (await text()).includes("This isn't your Perry"), "the screen saying so", 30);
    await sleep(5_000);
    // Talking, too: the other Perry is asked nothing but who it is, and sent no key.
    await one.click("Talk to Perry");
    await app.until(() => one.main<boolean>(`return d.talk()?.view()?.phase === "listening";`), "talking", 15);
    await sleep(2_500);
    const toOther = sent.filter((row) => row.to === otherPort);
    const asked = [...new Set(toOther.map((row) => row.path))].sort();
    // Who it is (its version, with its id), and at most whether it is up: nothing that carries the key.
    assert.ok(asked.includes("/api/version") && asked.every((path) => ["/api/backend/http/health", "/api/version"].includes(path)), JSON.stringify(asked));
    assert.ok(!toOther.some((row) => row.text.includes(deviceKey) || row.text.includes("perry_session=")), "a key or session sent to the other Perry");
    await one.click("Cancel talking");

    // The desktop pet is on the device key too: not loaded from the other Perry, loaded from its own, and taken
    // down when the other one answers again.
    const petPages = () => one.main<string[]>(`return electron.BrowserWindow.getAllWindows().map((w) => w.webContents.getURL().split("#")[0]).filter((url) => url.endsWith("/pet"));`);
    const petFrom = sent.length;
    await one.click("Show pet");
    await sleep(8_000);
    assert.deepEqual(await petPages(), []);
    assert.ok(!sent.slice(petFrom).some((row) => row.path.startsWith("/pet") || row.text.includes(deviceKey)), "the pet asked the other Perry for its page, or sent it the key");
    upstream = Number(PORT);
    await app.until(async () => (await petPages()).includes(`${remote}/pet`), "the pet from its own Perry", 60);
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "live updates from it", 60);
    upstream = otherPort;
    drop();
    await app.until(async () => (await petPages()).length === 0, "the pet taken down", 60);
    await one.main(`d.menu().find((item) => item.label === "Show pet").click({ checked: false }); d.window()?.close(); return true;`);
    await app.until(async () => (await one.state()) === null, "closed", 10);
    await one.click("Open Perry");
    await app.until(async () => (await text()).includes("This isn't your Perry"), "the screen saying so again", 30);

    // "Pair again" on its own Perry: the same install replaces its old row.
    await one.page(`document.getElementById("pair-again").click(), true`);
    await app.until(() => one.page<boolean>(`Boolean(document.getElementById("pairing"))`), "the pairing screen again", 30);
    upstream = Number(PORT);
    await submit(await newCode());
    await app.until(async () => one.signedIn(remote), "paired again", 90);
    const [again_, ...rest] = await listed();
    assert.deepEqual(rest, [], "one row for one install");
    assert.notEqual(again_.id, device.id);
    assert.equal(saved().installId, installId);
    assert.equal(installIdOf(again_.id), installId);
    assert.equal((await session()).device?.id, again_.id);
    const secondKey = saved().key!;
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "live updates", 30);
    await sleep(2_000);

    // Removed in Perry's Settings: the app hears of it on its own, wipes the key and asks to pair.
    await app.call("devices:remove", { key: KEY, id: again_.id });
    await app.until(async () => (await text()).includes("This computer was removed from Perry."), "back to pairing", 60);
    assert.equal(saved().key, undefined);
    assert.equal(saved().installId, installId);
    assert.deepEqual(filesHolding(KEY, laptop), [], "the owner key never came to this computer");
    assert.ok(![deviceKey, secondKey].some((key) => [output(), app.logs.server].some((out) => out.includes(key))), "a device key in the output");
    await one.quit();
    desktop = null;
    return { device: { kind: device.kind, platform: device.platform, appVersion: device.appVersion }, otherPerryWasAsked: asked };
  });

  await step("theKeyIsInNoOutputOrLog", async () => {
    const logs = join(app.home, "logs");
    const files = existsSync(logs) ? readdirSync(logs).map((name) => readFileSync(join(logs, name), "utf8")) : [];
    assert.ok(![output(), app.logs.server, app.logs.runner, ...files].some((text) => text.includes(KEY)));
  });
} catch (error) {
  app.notes.stoppedAt = String(error instanceof Error ? error.stack ?? error.message : error);
  app.check("ranToTheEnd", false);
} finally {
  await (desktop as App | null)?.quit().catch(() => {});
  for (const child of running) child.kill("SIGKILL");
  (rotated as ChildProcess | null)?.kill("SIGTERM");
  (other as ChildProcess | null)?.kill("SIGKILL");
  const passingOn = proxy as ReturnType<typeof createServer> | null;
  passingOn?.closeAllConnections();
  passingOn?.close();
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes("artifacts/desktop-app/run.ts")) rmSync(ENV_FILE);
  await sleep(1_000);
  app.check("noAppProcessLeft", homes.every((home) => !left(home)) && !processes(join(dirs.config, "perry-pet")));
  app.notes.appOutput = output().split("\n").filter(Boolean).slice(-60).map((line) => line.replaceAll(REPO, "<repo>"));
  app.notes.notifications = notes_.map((note) => ({ event: note.event, id: note.id, title: note.title }));
  for (const home of homes.slice(1)) rmSync(home, { recursive: true, force: true });
  const passed = await app.finish({ platform: process.platform });
  for (const child of helpers.reverse()) child.kill("SIGTERM");
  await sleep(500);
  rmSync(room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(passed ? 0 : 1);
}
