/**
 * Back and forward in the real desktop app on Linux, against a throwaway Perry, with real X input: see README.md.
 *   bun artifacts/desktop-history/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { perry, REPO, sleep } from "../engine-acp/harness";
import { desktopApps, openRoom, type DesktopApp } from "../desktop-app/room";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: bun artifacts/desktop-history/run.ts <outDir>");
if (process.platform !== "linux") throw new Error("This check is Linux only; platform.mjs runs on every system (see README.md).");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");

const room = await openRoom();
const app = await perry({ name: "desktop-history", outDir, engine: null, runnerEnv: () => ({}) });
const { KEY, BASE } = app;
const healthy = () => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false);
let server: ChildProcess | null = null;
const startServer = async () => { server = app.start("server"); await app.until(healthy, "production server", 120); };
async function stopServer() {
  const child = server;
  server = null;
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(5_000)]);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
  }
  await app.until(async () => !(await healthy()), "server stopped", 30);
}
const { launch, output, running } = desktopApps(room, app, outDir);

/**
 * Real input through the X server (XTest), as from a keyboard and mouse: `click x y button` (8 and 9 are a mouse's
 * back and forward), `keys Alt_L Left` (held in order, let go in reverse).
 */
const X_INPUT = `import ctypes, sys, time
x11, xtest = ctypes.CDLL("libX11.so.6"), ctypes.CDLL("libXtst.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XStringToKeysym.restype = ctypes.c_ulong
display = ctypes.c_void_p(x11.XOpenDisplay(None))
def flush(): x11.XFlush(display); time.sleep(0.05)
if sys.argv[1] == "click":
    xtest.XTestFakeMotionEvent(display, -1, int(sys.argv[2]), int(sys.argv[3]), 0); flush(); time.sleep(0.1)
    for down in (1, 0): xtest.XTestFakeButtonEvent(display, int(sys.argv[4]), down, 0); flush()
else:
    codes = [x11.XKeysymToKeycode(display, ctypes.c_ulong(x11.XStringToKeysym(name.encode()))) for name in sys.argv[2:]]
    for code in codes: xtest.XTestFakeKeyEvent(display, code, 1, 0); flush()
    for code in reversed(codes): xtest.XTestFakeKeyEvent(display, code, 0, 0); flush()
x11.XCloseDisplay(display)`;
const xInput = (...args: string[]) => {
  const run = spawnSync("python3", ["-I", "-c", X_INPUT, ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
};
/** The window as the screen shows it, cropped to its top left (the title bar), saved as a PNG. */
const X_SHOT = `import sys, gi
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk
x, y, width, height = map(int, sys.argv[1:5])
Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), x, y, width, height).savev(sys.argv[5], "png", [], [])`;

const titleBarShot = (at: { x: number; y: number }, name: string) => {
  const run = spawnSync("python3", ["-I", "-c", X_SHOT, String(at.x), String(at.y), "720", "160", join(outDir, name)], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
};

type Seen = { path: string; back: boolean | null; forward: boolean | null; shown: boolean; canGoBack: boolean; canGoForward: boolean; marked: boolean };
/** Constant scripts only (nothing built from a value): what each window's page says, and the links clicked. */
const SEEN = `(() => {
  const button = (name) => [...document.querySelectorAll('[data-history-buttons] button')].find((b) => b.getAttribute('aria-label') === name);
  const back = button('Back'), forward = button('Forward');
  return { path: location.pathname, back: back ? !back.disabled : null, forward: forward ? !forward.disabled : null,
    shown: Boolean(back && back.checkVisibility() && forward.checkVisibility()), canGoBack: navigation.canGoBack, canGoForward: navigation.canGoForward,
    marked: document.documentElement.hasAttribute('data-desktop-app') };
})()`;
const LINKS = {
  board: `document.querySelector('[data-sidebar="sidebar"] a[href^="/board"]').click(); true`,
  todos: `document.querySelector('[data-sidebar="sidebar"] a[href^="/todos"]').click(); true`,
  library: `document.querySelector('[data-sidebar="sidebar"] a[href^="/library"]').click(); true`,
};
/** Where on the screen a button of the sidebar's header is, from the window's content bounds and the page's layout. */
const BUTTON_AT = {
  Back: `(() => { const r = document.querySelector('[data-history-buttons] button[aria-label="Back"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  Forward: `(() => { const r = document.querySelector('[data-history-buttons] button[aria-label="Forward"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
};
/** Marked as the preload does on a Mac: where the buttons are then, and whether the name is all shown. */
const AS_ON_A_MAC = `(() => {
  document.documentElement.dataset.desktop = 'mac';
  const buttons = document.querySelector('[data-history-buttons]'), r = buttons.getBoundingClientRect();
  const name = buttons.parentElement.querySelector('span.truncate');
  return { left: r.left, right: r.right, middle: r.top + r.height / 2, name: name.scrollWidth <= name.clientWidth, sidebar: buttons.closest('[data-sidebar="sidebar"]').getBoundingClientRect().right };
})()`;
const AS_ON_LINUX = `document.documentElement.dataset.desktop = 'linux'; true`;
const FOCUS_FIELD = `(() => { const field = document.querySelector('textarea, [contenteditable="true"], input[type="text"], input:not([type])'); field?.focus(); return Boolean(field) && document.activeElement === field; })()`;
const BLUR = `document.activeElement?.blur(); true`;
const OPEN_CHILD = `window.open('/todos', '_blank', 'width=1100,height=700'); true`;

const step = async (name: string, run: () => Promise<unknown>) => {
  try { app.check(name, true, await run()); }
  catch (error) { app.check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};

let desktop: DesktopApp | null = null;
try {
  writeFileSync(ENV_FILE, `# written by artifacts/desktop-history/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${new URL(BASE).port}\n`, { mode: 0o600 });
  await startServer();
  // Past the welcome page a new Perry opens on, which has no sidebar.
  await app.call("dashboard:skipOnboarding", { key: KEY });
  desktop = await launch();
  const one = desktop;
  /** What the page in the main window (or the first window it opened, `child`) says. */
  const seen = (child = false) => one.main<Seen>(`const w = ${child ? "d.pages().children()[0]" : "d.window()"}; return await w.webContents.executeJavaScript(${JSON.stringify(SEEN)});`);
  const run = (script: string, child = false) => one.main<unknown>(`return await (${child ? "d.pages().children()[0]" : "d.window()"}).webContents.executeJavaScript(${JSON.stringify(script)});`);
  /** Waits for the page to be on `path`, then a moment more, so a second, doubled step would show. */
  const landsOn = async (path: string, child = false) => {
    try {
      await app.until(async () => (await seen(child)).path === path, `the page on ${path}`, 15);
    } catch {
      throw new Error(`not on ${path}: ${JSON.stringify(await seen(child).catch(String))} at ${await one.main<string>(`return d.window().webContents.getURL();`)}`);
    }
    await sleep(700);
    return seen(child);
  };
  const focus = (child = false) => one.main(`const w = ${child ? "d.pages().children()[0]" : "d.window()"}; w.show(); w.focus(); w.webContents.focus(); return true;`);
  const screenPoint = async (name: keyof typeof BUTTON_AT) => {
    const at = await run(BUTTON_AT[name]) as { x: number; y: number };
    const content = await one.main<{ x: number; y: number }>(`return d.window().getContentBounds();`);
    return [String(Math.round(content.x + at.x)), String(Math.round(content.y + at.y))];
  };

  await app.until(() => one.signedIn(), "the dashboard signed in", 90);
  await app.until(async () => (await seen()).shown, "the sidebar's header", 30);
  await focus();

  await step("buttonsInTheTitleBarDisabledAtFirst", async () => {
    const now = await seen();
    assert.equal(now.marked, true);
    assert.equal(now.shown, true);
    assert.deepEqual([now.back, now.forward], [false, false], JSON.stringify(now));
    return now;
  });
  const start = (await seen()).path;

  await step("routerStepsMoveTheButtons", async () => {
    const trail = [];
    for (const [link, path] of [["board", "/board"], ["todos", "/todos"], ["library", "/library"]] as const) {
      await run(LINKS[link]);
      const now = await landsOn(path);
      assert.deepEqual([now.back, now.forward], [true, false], JSON.stringify(now));
      trail.push(now.path);
    }
    return trail;
  });

  // The title bar as it is now, Back on and Forward off, for the pull request.
  const bounds = await one.main<{ x: number; y: number }>(`return d.window().getContentBounds();`);
  titleBarShot(bounds, "title-bar.png");

  // The same page laid out as on a Mac, where the traffic lights take the row's first 78 points (app/globals.css).
  await step("fitsBesideTheTrafficLights", async () => {
    const at = await run(AS_ON_A_MAC) as { left: number; right: number; middle: number; name: boolean; sidebar: number };
    await sleep(500);
    titleBarShot(bounds, "title-bar-mac.png");
    await run(AS_ON_LINUX);
    assert.ok(at.left >= 78 && at.right <= at.sidebar && Math.abs(at.middle - 24) <= 1 && at.name, JSON.stringify(at));
    return at;
  });

  await step("backButtonClick", async () => {
    xInput("click", ...(await screenPoint("Back")), "1");
    const now = await landsOn("/todos");
    assert.deepEqual([now.back, now.forward], [true, true], JSON.stringify(now));
    return now;
  });
  await step("forwardButtonClick", async () => {
    xInput("click", ...(await screenPoint("Forward")), "1");
    const now = await landsOn("/library");
    assert.deepEqual([now.back, now.forward], [true, false], JSON.stringify(now));
    return now;
  });
  await run(BLUR);
  await focus();
  await step("altLeftAndRight", async () => {
    xInput("keys", "Alt_L", "Left");
    const back = await landsOn("/todos");
    xInput("keys", "Alt_L", "Right");
    const forward = await landsOn("/library");
    return { back: back.path, forward: forward.path };
  });
  await step("mouseSideButtonsOneStepEach", async () => {
    // The window hears these as `app-command` and the page as buttons 3 and 4: one step, not two.
    const [x, y] = await screenPoint("Back");
    xInput("click", x, String(Number(y) + 200), "8");
    const back = await landsOn("/todos");
    xInput("click", x, String(Number(y) + 200), "8");
    const again = await landsOn("/board");
    xInput("click", x, String(Number(y) + 200), "9");
    const forward = await landsOn("/todos");
    return [back.path, again.path, forward.path];
  });
  /** The page has drawn its sidebar's header (the buttons are in it even where the sidebar is folded, as on Board). */
  const drawn = async (child = false) => (await seen(child)).back !== null;
  await step("reloadKeepsThem", async () => {
    await one.main(`d.window().webContents.reload(); return true;`);
    await app.until(() => drawn(), "the page again", 60);
    const now = await seen();
    assert.equal(now.path, "/todos");
    assert.deepEqual([now.back, now.forward], [true, true], JSON.stringify(now));
    return now;
  });
  await step("stopsAtTheFirstPage", async () => {
    await focus();
    for (const path of ["/board", start]) {
      xInput("keys", "Alt_L", "Left");
      await landsOn(path);
    }
    // Once more, by key, by mouse and by the system's own command: still the dashboard's first page.
    xInput("keys", "Alt_L", "Left");
    const [x, y] = await screenPoint("Back");
    xInput("click", x, String(Number(y) + 200), "8");
    await one.main(`d.window().emit("app-command", {}, "browser-backward"); return true;`);
    await sleep(1500);
    const now = await seen();
    const url = await one.main<string>(`return d.window().webContents.getURL();`);
    assert.ok(url.startsWith(`${BASE}${start}`), url);
    assert.deepEqual([now.back, now.forward], [false, true], JSON.stringify(now));
    return { url: url.replace(BASE, "<base>"), now };
  });
  await step("arrowsLeftToAField", async () => {
    assert.equal(await run(FOCUS_FIELD), true, `no field to type in on ${start}`);
    xInput("keys", "Alt_L", "Right");
    await sleep(800);
    const now = await seen();
    assert.equal(now.path, start);
    await run(BLUR);
    return now.path;
  });

  await step("afterTheDashboardRestarts", async () => {
    await run(LINKS.library);
    const before = await landsOn("/library");
    assert.deepEqual([before.back, before.forward], [true, false], JSON.stringify(before));
    await stopServer();
    await sleep(5_000);
    const whileDown = (await one.state())?.url.split(/[?#]/)[0].replace(BASE, "<base>").replace(/^file:.*\//, "file:");
    await startServer();
    await app.until(() => one.signedIn(), "the dashboard again", 120);
    await app.until(() => drawn(), "the sidebar again", 60);
    const now = await seen();
    // Either the same page, its history kept, or a fresh load with nothing behind it (not the app's screen).
    const kept = now.path === "/library" && now.back === true && now.forward === false;
    const fresh = now.back === false && now.forward === false;
    assert.ok(kept || fresh, JSON.stringify(now));
    await focus();
    xInput("keys", "Alt_L", "Left");
    if (kept) await landsOn(start);
    else await sleep(1200);
    const url = await one.main<string>(`return d.window().webContents.getURL();`);
    assert.ok(url.startsWith(BASE), url);
    return { whileDown, after: now, kept, url: url.replace(BASE, "<base>") };
  });

  await step("aWindowItOpens", async () => {
    await run(OPEN_CHILD);
    await app.until(async () => (await one.main<number>(`return d.pages().children().length;`)) === 1, "the opened window", 30);
    await app.until(() => drawn(true), "the opened window's page", 60);
    const first = await seen(true);
    assert.equal(first.marked, true);
    assert.equal(first.shown, true, "the buttons in the opened window");
    assert.deepEqual([first.back, first.forward], [false, false], JSON.stringify(first));
    await run(LINKS.library, true);
    const moved = await landsOn("/library", true);
    assert.deepEqual([moved.back, moved.forward], [true, false], JSON.stringify(moved));
    await focus(true);
    xInput("keys", "Alt_L", "Left");
    const back = await landsOn("/todos", true);
    assert.deepEqual([back.back, back.forward], [false, true], JSON.stringify(back));
    await one.main(`d.pages().children()[0].emit("app-command", {}, "browser-forward"); return true;`);
    const forward = await landsOn("/library", true);
    await one.main(`d.pages().children()[0].close(); return true;`);
    return [first.path, moved.path, back.path, forward.path];
  });

  await step("oneListenerEachPerWindow", async () => {
    const counts = await one.main<number[]>(`const w = d.window(); return [w.listenerCount("app-command"), w.listenerCount("swipe")];`);
    assert.deepEqual(counts, [1, 0]);
    return counts;
  });
} catch (error) {
  app.notes.stoppedAt = String(error instanceof Error ? error.stack ?? error.message : error);
  app.check("ranToTheEnd", false);
  // Where it stopped: the window, and what its page says.
  await desktop?.shot("stopped.png").catch(() => {});
  app.notes.stoppedOn = await desktop?.main(`return await d.window().webContents.executeJavaScript(${JSON.stringify(SEEN)});`).catch(String);
} finally {
  await desktop?.quit().catch(() => {});
  for (const child of running) child.kill("SIGKILL");
  await stopServer().catch(() => {});
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes("artifacts/desktop-history/run.ts")) rmSync(ENV_FILE);
  app.notes.appOutput = output().split("\n").filter(Boolean).slice(-40).map((line) => line.replaceAll(REPO, "<repo>"));
  const passed = await app.finish({ platform: process.platform });
  for (const child of room.helpers.reverse()) child.kill("SIGTERM");
  await sleep(500);
  rmSync(room.room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(passed ? 0 : 1);
}
