/**
 * Back and forward on the system it runs on (macOS, Windows or Linux), in a real Electron window with the desktop
 * app's own preload (pet/desktop/preload.cjs) and mouse wiring (historyGestures in pet/desktop/window.js), over a
 * page that moves the way the dashboard's router does (history.pushState). See README.md.
 *
 *   pnpm --dir pet exec electron ../artifacts/desktop-history/platform.mjs <outDir>
 *
 * Writes <outDir>/platform-<system>.json, every check and what it saw, and exits 1 if one failed.
 */
import { app, BrowserWindow, ipcMain } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { historyGestures, openedWindowOptions } from "../../pet/desktop/window.js";

const outDir = process.argv.find((arg, index) => index > 1 && !arg.startsWith("-") && !arg.endsWith(".mjs"));
if (!outDir) throw new Error("usage: electron artifacts/desktop-history/platform.mjs <outDir>");
const PRELOAD = fileURLToPath(new URL("../../pet/desktop/preload.cjs", import.meta.url));
const mac = process.platform === "darwin";

// Links move with history.pushState, as Next's router does; Back and Forward come back as popstate.
const PAGE = `<!doctype html><meta charset="utf-8"><title>/</title>
<nav><a href="/one">one</a> <a href="/two">two</a> <a href="/three">three</a></nav><input id="field" aria-label="field">
<script>
  document.addEventListener("click", (event) => {
    const link = event.target.closest("a");
    if (!link) return;
    event.preventDefault();
    history.pushState(null, "", link.getAttribute("href"));
  });
</script>`;
const server = createServer((_request, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end(PAGE); });

const checks = {};
const seen = {};
let failed = false;
const check = (name, ok, saw) => {
  checks[name] = ok;
  seen[name] = saw;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` (${JSON.stringify(saw)})`}`);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Electron's ready waits for the main module to finish: no top-level await before it.
app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});

async function main() {
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const BASE = `http://127.0.0.1:${server.address().port}`;
const win = new BrowserWindow({
  width: 900, height: 600, show: true,
  webPreferences: { preload: PRELOAD, partition: "perry-history-e2e", contextIsolation: true, sandbox: true },
});
historyGestures(win);
// Answer both synchronous preload requests, including on reload and in the child window.
const onFrame = (event) => { event.returnValue = null; };
const onVersion = (event) => {
  event.returnValue = event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame ? "development" : null;
};
ipcMain.on("desktop:frame", onFrame);
ipcMain.on("desktop:version", onVersion);
const children = [];
win.webContents.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: openedWindowOptions(undefined) }));
win.webContents.on("did-create-window", (child) => { children.push(child); historyGestures(child); });

/** Constant scripts only: nothing here is built from a value. */
const SCRIPTS = {
  path: "location.pathname",
  state: "({ path: location.pathname, back: navigation.canGoBack, forward: navigation.canGoForward, marked: document.documentElement.hasAttribute('data-desktop-app') })",
  one: "document.querySelector('a[href=\"/one\"]').click()",
  two: "document.querySelector('a[href=\"/two\"]').click()",
  three: "document.querySelector('a[href=\"/three\"]').click()",
  focusField: "document.getElementById('field').focus(); document.activeElement.id",
  blur: "document.activeElement.blur(); true",
  hearShift: "addEventListener('keydown', (event) => { if (event.key === 'Shift') window.shiftHeard = true; }); true",
  shiftHeard: "window.shiftHeard === true",
  openChild: "window.open('/child', '_blank', 'width=600,height=400'); true",
};
const run = (contents, script) => contents.executeJavaScript(SCRIPTS[script], true);
const state = (contents = win.webContents) => run(contents, "state");
const until = async (test, ms = 4000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await test().catch(() => false)) return true;
  return false;
};
/** Waits for `path`, then (so a second, doubled step would show) a moment more. */
const landsOn = async (path, contents = win.webContents) => {
  await until(async () => (await run(contents, "path")) === path);
  await sleep(400);
  return state(contents);
};
const key = (contents, keyCode, modifiers) => {
  contents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
  contents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
};
/** A window that has only just opened drops the keys sent to it: Shift, which means nothing here, until one arrives. */
const hearsKeys = async (contents) => {
  await run(contents, "hearShift");
  return until(async () => {
    key(contents, "Shift", []);
    await sleep(100);
    return run(contents, "shiftHeard");
  }, 15_000);
};
/** A real press of the mouse's side button, through the renderer's input (DevTools' Input domain). */
const sideButton = async (contents, button) => {
  if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await contents.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: 300, y: 300, button, buttons: 0, clickCount: 1 });
  }
};

try {
  // The app's own screen comes before the dashboard in the window's history: never somewhere to go back to.
  await win.loadURL("about:blank");
  await win.loadURL(`${BASE}/`);
  let now = await state();
  check("markedAsTheApp", now.marked === true, now);
  check("nothingBehindTheFirstPage", now.back === false && now.forward === false && win.webContents.navigationHistory.canGoBack(), { page: now, windowCanGoBack: win.webContents.navigationHistory.canGoBack() });

  for (const step of ["one", "two", "three"]) {
    await run(win.webContents, step);
    await until(async () => (await run(win.webContents, "path")) === `/${step}`);
  }
  now = await state();
  // Keys go to the focused page.
  if (mac) app.focus({ steal: true });
  win.focus();
  win.webContents.focus();
  await until(async () => win.webContents.isFocused());
  check("keysReachThePage", await hearsKeys(win.webContents), null);
  check("routerStepsAreHistory", now.path === "/three" && now.back === true && now.forward === false, now);

  // The keys of this system, from /three: back and back again, then forward to /three.
  const keys = mac
    ? [["[", ["meta"], "/two"], ["Left", ["meta"], "/one"], ["]", ["meta"], "/two"], ["Right", ["meta"], "/three"]]
    : [["Left", ["alt"], "/two"], ["Right", ["alt"], "/three"]];
  for (const [code, modifiers, path] of keys) {
    key(win.webContents, code, modifiers);
    now = await landsOn(path);
    check(`key ${modifiers.join("+")}+${code}`, now.path === path, now);
  }
  key(win.webContents, mac ? "[" : "Left", mac ? ["meta"] : ["alt"]);
  now = await landsOn("/two");
  check("atTheMiddle", now.path === "/two" && now.back && now.forward, now);

  // The other system's keys, and Ctrl, do nothing here.
  for (const [code, modifiers] of mac ? [["Left", ["alt"]], ["[", ["control"]]] : [["[", ["control"]], ["Left", ["control"]], ["Left", ["meta"]]]) {
    key(win.webContents, code, modifiers);
    await sleep(500);
    now = await state();
    check(`notAKey ${modifiers.join("+")}+${code}`, now.path === "/two", now);
  }

  // Typing, the arrows move the caret; ⌘[ still goes back on a Mac.
  check("fieldFocused", (await run(win.webContents, "focusField")) === "field", null);
  key(win.webContents, "Left", mac ? ["meta"] : ["alt"]);
  await sleep(500);
  now = await state();
  check("arrowsLeftToAField", now.path === "/two", now);
  if (mac) {
    key(win.webContents, "[", ["meta"]);
    now = await landsOn("/one");
    check("bracketGoesBackFromAField", now.path === "/one", now);
    key(win.webContents, "]", ["meta"]);
    now = await landsOn("/two");
  }
  await run(win.webContents, "blur");

  // The mouse's side buttons, a real press through the renderer's input: one step each.
  await sideButton(win.webContents, "back");
  now = await landsOn("/one");
  check("sideButtonBack", now.path === "/one", now);
  await sideButton(win.webContents, "forward");
  now = await landsOn("/two");
  check("sideButtonForward", now.path === "/two", now);
  // The same press heard again from the system (`app-command`, or a Mac mouse driver's swipe): still one step.
  const gesture = (target, direction) => target.emit(mac ? "swipe" : "app-command", {}, mac ? (direction === "back" ? "left" : "right") : `browser-${direction === "back" ? "backward" : "forward"}`);
  await sideButton(win.webContents, "back");
  gesture(win, "back");
  now = await landsOn("/one");
  check("onePressOneStep", now.path === "/one", now);
  await sleep(700);
  // On its own, from the system: a step.
  gesture(win, "forward");
  now = await landsOn("/two");
  check(mac ? "swipeRightGoesForward" : "appCommandForward", now.path === "/two", now);
  gesture(win, "back");
  now = await landsOn("/one");
  check(mac ? "swipeLeftGoesBack" : "appCommandBackward", now.path === "/one", now);
  gesture(win, "forward");
  now = await landsOn("/two");
  // A reload keeps the history, and what the page says of it.
  win.webContents.reload();
  await until(async () => !win.webContents.isLoading() && (await state()).marked);
  now = await state();
  check("reloadKeepsBoth", now.path === "/two" && now.back && now.forward, now);

  // Back to the first page: there it stops, though the window's own history goes further.
  key(win.webContents, mac ? "[" : "Left", mac ? ["meta"] : ["alt"]);
  now = await landsOn("/one");
  key(win.webContents, mac ? "[" : "Left", mac ? ["meta"] : ["alt"]);
  now = await landsOn("/");
  key(win.webContents, mac ? "[" : "Left", mac ? ["meta"] : ["alt"]);
  await sleep(600);
  now = await state();
  check("stopsAtTheFirstPage", now.path === "/" && now.back === false && win.webContents.getURL().startsWith(BASE), { page: now, url: win.webContents.getURL() });
  gesture(win, "back");
  await sleep(600);
  check("gestureStopsAtTheFirstPage", win.webContents.getURL() === `${BASE}/`, win.webContents.getURL());
  // Chromium's own step for the side button would go on, to the blank page before.
  await sideButton(win.webContents, "back");
  await sleep(800);
  check("sideButtonStopsAtTheFirstPage", win.webContents.getURL() === `${BASE}/`, win.webContents.getURL());
  if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();

  // A window the page opens has it all too.
  await run(win.webContents, "openChild");
  await until(async () => children.length === 1 && !children[0].webContents.isLoading());
  const child = children[0];
  await until(async () => (await state(child.webContents)).marked);
  now = await state(child.webContents);
  check("childMarked", now.marked === true && now.back === false && child.webContents.session === win.webContents.session, { ...now, sameSession: child.webContents.session === win.webContents.session });
  check("keysReachTheChild", await hearsKeys(child.webContents), null);
  await run(child.webContents, "one");
  await until(async () => (await run(child.webContents, "path")) === "/one");
  key(child.webContents, mac ? "[" : "Left", mac ? ["meta"] : ["alt"]);
  now = await landsOn("/child", child.webContents);
  check("childBackKey", now.path === "/child" && now.forward === true, now);
  gesture(child, "forward");
  now = await landsOn("/one", child.webContents);
  check("childForwardGesture", now.path === "/one", now);
} catch (error) {
  check("ranToTheEnd", false, String(error?.stack ?? error));
} finally {
  ipcMain.off("desktop:frame", onFrame);
  ipcMain.off("desktop:version", onVersion);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `platform-${process.platform}.json`), JSON.stringify({ platform: process.platform, electron: process.versions.electron, ok: !failed, checks, seen }, null, 2));
server.close();
app.exit(failed ? 1 : 0);
}
