/**
 * Perry on the desktop: a small window on top of everything that shows the
 * pet page from Perry's own server (app/pet), where the platypus stands with
 * the owner's to-do list. The window is transparent and lets clicks through,
 * except where the page says there is something to click; it sits in a
 * corner of the screen and goes where it is dragged; dragged onto the circle
 * that appears at the bottom middle of the screen, he hides. A tray icon
 * shows, hides, restarts and quits it.
 *
 * `perry pet` installs Electron here (pnpm, in this folder), starts this, and
 * has it start at login; `perry pet off` stops both. On the owner's other
 * computers, the installer's pet-only mode does the same, and connect.js pairs
 * him with Perry's server over the network. Everything the pet knows comes
 * from the server, so this file keeps only where the window stands, and on
 * another computer which server and its key for him.
 *
 * Run again while running, it acts on the one already there: --quit quits it,
 * --reload reloads its page (after `perry update`; with --new-key, after the
 * dashboard key changed), anything else shows it.
 *
 * With --desktop (`perry desktop`, or Perry.app) this is also the Perry
 * desktop app (pet/desktop): the dashboard in a window, a tray,
 * notifications and hold-to-talk, with him an optional window of it ("Show
 * pet"). The Notetaker, its calendar heads-ups and Perry's knowing this
 * computer is there then run here (duties.js), whether or not he is on
 * screen. One process: whoever holds the lock is told what a later start
 * asked for, and says who it is in desktop.json (`holder`), so `perry start`
 * can see the app is running and start nothing more (scripts/pet.ts).
 */

import { app, autoUpdater, BrowserWindow, Menu, Notification, Tray, ipcMain, nativeTheme, net, powerMonitor, screen, shell } from "electron";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { computer } from "./computer/index.js";
import { SCREEN_RECORDING_SETTINGS, capture, lookKey } from "./look.js";
import { DEFAULT_HOTKEY, hotkeys } from "./voice.js";
import { transcriber } from "./transcriber.js";
import { watchPower } from "./power.js";
import { diagnostics } from "./diagnostics.js";
import { listener, settingsPage } from "./listen.js";
import { noticeCalls } from "./notice-calls.js";
import { macHelper } from "./computer/helper.js";
import { meetingNotice } from "./meeting-notice.js";
import { trayImage } from "./tray-icon.js";
import { createDesktop } from "./desktop/index.js";
import { linkIn } from "./desktop/links.js";
import { contextMenu } from "./desktop/context-menu.js";
import { appDuties } from "./duties.js";
import { desktopState, reachable, readSettings, settingsFile } from "./desktop/server.js";
import { watchPath } from "./desktop/watch.js";
import { clearHolder, holderOf, recordHolder, recordInstalled } from "./holder.js";
import { throttle } from "./throttle.js";
import { keepHomePrivate } from "./private.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const HOME = process.env.PERRY_HOME ?? join(homedir(), ".perry");
const ISSUE_URL = "https://github.com/TheM1N9/perry/issues/new";
const STATE = join(HOME, "pet.json");
const LOG_DIR = join(HOME, "logs");
const ERROR_LOG = join(LOG_DIR, "pet.log");
/** A talk asked for while he had no page to hear it is started only this soon after: not a microphone out of nowhere. */
const VOICE_WAIT_MS = 15_000;

function reportPetError(operation, error) {
  try {
    // Error messages can contain keyed URLs or request contents. Keep the type and call site.
    const name = error instanceof Error && /^[A-Za-z0-9_]{1,40}$/.test(error.name) ? ` (${error.name})` : "";
    const frames = error instanceof Error && typeof error.stack === "string" ? error.stack.split("\n").slice(1).filter(line => /^\s+at /.test(line)).slice(0, 8)
      .map(line => line.replace(/https?:\/\/[^\s)]+/gi, "[url]").slice(0, 300)) : [];
    mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
    const size = statSync(ERROR_LOG, { throwIfNoEntry: false })?.size ?? 0;
    writeFileSync(ERROR_LOG, [`${new Date().toISOString()} ${operation}${name}`, ...frames, ""].join("\n"), { flag: size < 256 * 1024 ? "a" : "w", mode: 0o600 });
  } catch { /* Reporting must never interrupt the pet. */ }
}

const fatalPetError = (error) => { reportPetError("Pet main process stopped", error); app.exit(1); };
process.on("uncaughtException", fatalPetError);
process.on("unhandledRejection", (error) => reportPetError("Unhandled pet operation", error));
const openExternal = (url) => { void shell.openExternal(url).catch(error => reportPetError("Could not open link", error)); };
/** Where the voice model is kept once downloaded. */
const MODELS = process.env.PERRY_MODELS_DIR ?? join(HOME, "models");
/**
 * His window as it was first: room for the platypus and his panel at its first size. His spot (pet.json) is
 * still the top-left corner of a window this size with him in its bottom-right one, however big his panel
 * is now (see frame), so a spot kept before the panel could be resized still puts him where he was.
 */
const SIZE = { width: 404, height: 620 };
/** His panel's size: where it starts, and how small and how big it may be made. What the window has around it is CHROME. */
const PANEL = { start: { width: 372, height: 480 }, min: { width: 340, height: 420 }, max: { width: 720, height: 900 } };
const CHROME = { width: SIZE.width - PANEL.start.width, height: SIZE.height - PANEL.start.height };
/** What a window hanging below him needs over CHROME for the same panel: the room under his body, where the panel starts (page: Stage). */
const BELOW_EXTRA = 38;
/** The part of the window he stands in, at its bottom-right corner away from the edges of the screen. */
const BODY = { width: 150, height: 170 };
/**
 * Dragged onto this, he goes: a circle at the bottom middle of the screen,
 * there only while he is being dragged. He is hidden, not quit, so the
 * hotkey, his tray icon or `perry pet` bring him back, to where he was.
 */
const DISMISS = { size: 220, reach: 70 };
/**
 * The circle's page, in Perry's colours (app/globals.css: popover, foreground,
 * border, destructive, and the overlay shadow), light or dark as his theme is:
 * nativeTheme, from pet.json, is what this page sees as the system's. It is a
 * data: URL, made before Perry's server may be up (at login, or restarting to
 * update), so it cannot load the app's font; two words in the system's own
 * font, rather than a circle that waits on the server.
 */
const DISMISS_PAGE = `<!doctype html><html><head><title>Perry: drop here to hide</title><meta name="color-scheme" content="light dark"><style>
:root{--popover:#ffffff;--foreground:#1d1d1f;--border:#e5e5ea;--destructive:#c4221a;--on-destructive:#ffffff}
@media (prefers-color-scheme:dark){:root{--popover:#18181b;--foreground:#f2f2f4;--border:rgb(255 255 255/.09);--destructive:#ff7a70;--on-destructive:#0c0c0e}}
body{margin:0;height:100vh;display:grid;place-items:center;background:transparent;font:600 12px system-ui,sans-serif}
#all{display:grid;justify-items:center;gap:12px;margin-top:32px;opacity:0;transition:opacity .12s}
#ring,#label{background:var(--popover);color:var(--foreground);border:1px solid var(--border);box-shadow:0 16px 40px -12px rgb(0 0 0/.38)}
#ring{width:110px;height:110px;box-sizing:border-box;border-radius:50%;display:grid;place-items:center;transition:transform .15s,background .15s,color .15s}
#label{padding:4px 8px;border-radius:99px}
body.armed #ring{transform:scale(1.2);background:var(--destructive);color:var(--on-destructive);border-color:transparent}
</style></head><body>
<div id="all"><div id="ring"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></div>
<div id="label">Hide Perry</div></div>
<script>window.shown=(on)=>{all.style.opacity=on?"1":"0";};window.arm=(on)=>{document.body.classList.toggle("armed",on);label.textContent=on?"Let go to hide him":"Hide Perry";}</script>
</body></html>`;

/** The checkout's .env.local, or a prebuilt Perry's settings.env, where the dashboard key and any PERRY_PORT live. */
const envFile = () => readSettings(settingsFile({ repo: REPO, home: HOME }));

/**
 * Whether `perry pet` had him start at every login on this computer (scripts/pet.ts writes the entry): the
 * owner had him on, so the desktop app shows him the first time it starts here, rather than taking him away.
 */
function petAtLogin() {
  const own = process.env.PERRY_HOME ? `-${createHash("sha256").update(process.env.PERRY_HOME).digest("hex").slice(0, 8)}` : "";
  if (process.platform === "darwin") return existsSync(join(homedir(), "Library", "LaunchAgents", `com.perry.pet${own}.plist`));
  if (process.platform === "win32") return false;
  return existsSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", `perry-pet${own}.desktop`));
}

function readState() {
  try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return {}; }
}

/**
 * Which Perry he shows, and with what key. On Perry's own computer, the
 * checkout's .env.local: the dashboard key, and the port. On another
 * computer, paired from Perry's Settings → Desktop pet (connect.js), pet.json:
 * the server's address and this computer's own key, which opens only what
 * his page needs. Read again when he is started again (a new pairing).
 */
function connection() {
  const env = envFile();
  const { server, token } = readState();
  if (!process.env.DASHBOARD_KEY && typeof server === "string" && typeof token === "string") return { base: server.replace(/\/+$/, ""), key: token, paired: true };
  // A computer paired by the desktop app and not as a pet: he uses its key.
  const device = desktopState(HOME).read();
  if (!process.env.DASHBOARD_KEY && !env.DASHBOARD_KEY && typeof device.server === "string" && typeof device.key === "string") return { base: device.server, key: device.key, paired: true, serverId: device.serverId };
  return {
    base: process.env.PERRY_URL ?? `http://127.0.0.1:${process.env.PERRY_PORT ?? env.PERRY_PORT ?? 7377}`,
    // The file first: Settings can rotate the key while he runs, and `perry pet reload` has him read it again.
    key: env.DASHBOARD_KEY || process.env.DASHBOARD_KEY || "",
    paired: false,
  };
}
let { base: BASE, key: KEY, paired: PAIRED, serverId: SERVER_ID } = connection();

/**
 * Whether the key may be sent. The desktop app's is for the one Perry it paired
 * with: another answering at that address is not given it. His own pairing and
 * this computer's key are not tied to an id. "ok" | "down" | "other"
 */
const whoAnswers = async (signal) => SERVER_ID
  ? reachable((url, options) => net.fetch(url, options), { mode: "paired", base: BASE, serverId: SERVER_ID }, signal)
  : "ok";

function saveState(patch) {
  try {
    mkdirSync(HOME, { recursive: true, mode: 0o700 });
    writeFileSync(STATE, JSON.stringify({ ...readState(), ...patch }, null, 2), { mode: 0o600 });
  } catch (error) {
    console.error(`could not save where the pet is: ${error}`);
  }
}

/** The part of the screen he stands on that windows may use, for his spot. */
const areaOf = (x, y) => screen.getDisplayNearestPoint({ x: x + SIZE.width - BODY.width / 2, y: y + SIZE.height - BODY.height / 2 }).workArea;
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/**
 * Where he may stand: anywhere, so long as he is on a screen. His spot is
 * where his window would be with him in its bottom-right corner, as it is
 * away from the edges; it is what pet.json keeps.
 */
function keepOnScreen(x, y) {
  const area = areaOf(x, y);
  return {
    x: Math.round(clamp(x, area.x - (SIZE.width - BODY.width), area.x + area.width - SIZE.width)),
    y: Math.round(clamp(y, area.y - (SIZE.height - BODY.height), area.y + area.height - SIZE.height)),
  };
}

/**
 * His window, for him at a spot: always wholly on his screen, so his bubble
 * and panel are too. Near the top of the screen it hangs below him, and they
 * open under him, unless there is more room above; near the left edge he
 * stands further left in it, and they open over to his right. He is not
 * moved: his page is told where he is in the window (`place`: how far up and
 * left of its bottom-right corner, and whether they open below him).
 */
function frame(spot, panel, pinned) {
  const area = areaOf(spot.x, spot.y);
  // His body's bottom-right corner on the screen: the window grows from it, whatever size his panel is.
  const right = spot.x + SIZE.width;
  const bottom = spot.y + SIZE.height;
  // His panel, no bigger than his screen has room for.
  const fit = { width: Math.min(panel.width, area.width - CHROME.width), height: Math.min(panel.height, area.height - CHROME.height - BELOW_EXTRA) };
  const above = bottom - BODY.height - area.y;
  const under = area.y + area.height - bottom;
  // Held while the panel is being resized, so it does not flip over to the other side of him under the pointer.
  const below = pinned?.below ?? (above < fit.height + CHROME.height - BODY.height && under > above);
  // Below him, the panel starts under him, so the window has that much more for it to be the size it is above him.
  const size = { width: fit.width + CHROME.width, height: fit.height + CHROME.height + (below ? BELOW_EXTRA : 0) };
  const x = clamp(right - size.width, area.x, area.x + area.width - size.width);
  const y = clamp(below ? bottom - BODY.height : bottom - size.height, area.y, area.y + area.height - size.height);
  // Where the panel may grow to from here, on the side it grows toward: up (or down, below him), and left (or right, once the window meets the left edge).
  const toRight = pinned?.toRight ?? right - size.width < area.x;
  const room = {
    width: toRight ? area.width - CHROME.width : right - area.x - CHROME.width,
    height: below ? area.y + area.height - (bottom - BODY.height) - CHROME.height - BELOW_EXTRA : bottom - area.y - CHROME.height,
  };
  // x and y: how far up and left of the window's bottom-right corner he stands in a window this size; spot: where his spot is from the window's top-left, for dragging him.
  return {
    bounds: { x, y, ...size },
    place: { x: right - (x + size.width), y: bottom - (y + size.height), spot: { x: spot.x - x, y: spot.y - y }, below, panel: fit, toRight, room },
  };
}

/**
 * His window while nothing but he is shown: just his body, at the same place on the screen. The clear space round him, where
 * his bubble and panel open, is not part of it, so the pointer's moves over it reach nothing: on a Mac, Chromium hears every
 * move inside a window even while it lets clicks through. Where he is in it, and where his bubble and panel would open, are
 * said as they are for the whole window (frame), less the offset: he stands in its bottom-right corner.
 */
function compactFrame(spot, whole) {
  const bounds = { x: spot.x + SIZE.width - BODY.width, y: spot.y + SIZE.height - BODY.height, width: BODY.width, height: BODY.height };
  return { bounds, place: { ...whole.place, x: 0, y: 0, below: false, spot: { x: spot.x - bounds.x, y: spot.y - bounds.y } } };
}

const keepPanel = (panel) => ({
  width: Math.round(clamp(Number(panel?.width) || PANEL.start.width, PANEL.min.width, PANEL.max.width)),
  height: Math.round(clamp(Number(panel?.height) || PANEL.start.height, PANEL.min.height, PANEL.max.height)),
});

function startingPlace(saved = readState()) {
  if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) return keepOnScreen(saved.x, saved.y);
  const area = screen.getPrimaryDisplay().workArea;
  const left = saved.corner === "bottom-left" || saved.corner === "top-left";
  const top = saved.corner === "top-right" || saved.corner === "top-left";
  return { x: area.x + (left ? BODY.width : area.width) - SIZE.width, y: area.y + (top ? BODY.height : area.height) - SIZE.height };
}

if (process.platform === "linux") app.commandLine.appendSwitch("enable-transparent-visuals");
// It holds this computer's key, with or without a Perry running here.
keepHomePrivate(HOME);
// One pet per Perry: a Perry with its own PERRY_HOME (another checkout, or a test) keeps his lock (one of him at
// a time) and his page's storage there, so its pet never answers for, or quits, the one in ~/.perry.
// Preserve Chromium's profile across the product name change.
app.setPath("userData", process.env.PERRY_HOME ? join(HOME, "pet-window") : join(app.getPath("appData"), "perry-pet"));
// For looking inside his page with DevTools, as the end-to-end check does (artifacts/desktop-pet).
if (process.env.PERRY_PET_DEVTOOLS_PORT) app.commandLine.appendSwitch("remote-debugging-port", process.env.PERRY_PET_DEVTOOLS_PORT);
// A recording in place of the microphone, for the same check: it plays once, each time he listens.
if (process.env.PERRY_PET_FAKE_MIC) {
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-file-for-fake-audio-capture", `${process.env.PERRY_PET_FAKE_MIC}%noloop`);
}

const argv = process.argv.slice(1);
/**
 * --restart (with --quit, which every version of him obeys): a pet on new
 * code takes over from the one running (`perry update` after his own files
 * changed). The running one quits; this one starts again as --takeover until
 * it gets his lock, a few seconds at most. With none running, nothing starts.
 */
const TAKEOVER_TRIES = 40;
const takeover = Number(argv.find((arg) => arg.startsWith("--takeover="))?.split("=")[1] ?? 0);
const startAgain = (n) => {
  app.relaunch({ args: [...argv.filter((arg) => arg !== "--quit" && arg !== "--restart" && !arg.startsWith("--takeover=")), `--takeover=${n}`] });
  app.exit(0);
};
/**
 * The installed app (Perry.app) opened while Electron from Perry's checkout runs him (`perry pet` at login): that
 * one hands over and quits (second-instance, below), and this one takes over, as after an update. One app, the
 * one with the owner's permissions on a Mac, rather than the desktop app running inside the checkout's Electron.
 */
const handingOver = () => {
  if (!app.isPackaged || takeover > 0) return false;
  const holder = holderOf(HOME);
  return Boolean(holder && holder.packaged === false);
};
if (!app.requestSingleInstanceLock({ argv, packaged: app.isPackaged })) {
  // The one already running was told (second-instance, below). Taking over from it, try again in a moment, once it has gone.
  if (argv.includes("--restart") || handingOver()) setTimeout(() => startAgain(1), 500);
  else if (takeover > 0 && takeover < TAKEOVER_TRIES) setTimeout(() => startAgain(takeover + 1), 250);
  else app.quit();
} else if (argv.includes("--quit") || argv.includes("--reload")) {
  // Asked to act on a pet that was not running: there is nothing to quit or reload.
  app.quit();
} else {
  let win = null;
  let tray = null;
  let quitting = false;
  /** When the app goes without Perry (leave). */
  let leaving = false;
  /**
   * Notes with words not yet saved, before his window closes for a quit or an update (the page asks nothing then, see
   * will-prevent-unload): the page is asked to save, once, and waited for at most this long, so a server that does
   * not answer never holds up either.
   */
  const NOTES_WAIT_MS = 2000;
  let notesSaved = false;
  const saveNotes = () => new Promise((resolve) => {
    notesSaved = true;
    const page = win && !win.isDestroyed() ? win.webContents : null;
    if (!page || page.isDestroyed()) return resolve();
    // Whatever the page could not send is on this computer (autosave.ts keeps a copy): written to disk before the window goes.
    const finish = () => { clearTimeout(timer); ipcMain.off("pet:flush-notes-done", heard); try { page.session.flushStorageData(); } catch { /* Going anyway. */ } resolve(); };
    const heard = (event) => { if (event.sender === page) finish(); };
    const timer = setTimeout(finish, NOTES_WAIT_MS);
    ipcMain.on("pet:flush-notes-done", heard);
    try { page.send("pet:flush-notes"); } catch { finish(); }
  });
  /** The desktop app (pet/desktop), made below; and whether, as a mode of it, he is off: no window at all. */
  let desktop = null;
  let petAway = false;
  const desktopFile = desktopState(HOME);
  const liveWindow = () => win && !win.isDestroyed() ? win : null;
  const petPage = () => {
    const contents = liveWindow()?.webContents;
    return contents && !contents.isDestroyed() && !contents.isCrashed() ? contents : null;
  };
  const sendToPet = (channel, ...args) => petPage()?.send(channel, ...args);
  const healthStartedAt = Date.now();
  let healthLabel = "Starting Perry…";
  const refreshHealth = () => {
    if (PAIRED) return;
    let label = Date.now() - healthStartedAt > 90_000 ? "Perry is unavailable" : "Starting Perry…";
    try {
      const status = JSON.parse(readFileSync(join(HOME, "service", "status.json"), "utf8"));
      if (Date.now() - status.at < 15_000 && Number.isSafeInteger(status.pid) && status.pid > 0) {
        process.kill(status.pid, 0);
        label = status.state === "ready" ? "Perry is ready" : status.state === "starting" ? "Starting Perry…" : "Perry is unavailable";
      } else label = "Perry is unavailable";
    } catch { if (existsSync(join(HOME, "service", "status.json"))) label = "Perry is unavailable"; }
    if (label !== healthLabel) { healthLabel = label; refreshMenu(); }
  };
  /**
   * Perry's health shows only in his own tray (not the desktop app's, nor a paired pet's): looked at only while
   * that tray is there, rather than every 3 seconds for as long as the app runs.
   */
  let healthTimer = null;
  const watchHealth = () => {
    const shown = Boolean(tray) && !PAIRED && !quitting;
    if (shown && !healthTimer) {
      refreshHealth();
      healthTimer = setInterval(refreshHealth, 3000);
    } else if (!shown && healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
  };
  /** Ghost: every click goes through him, even on him. */
  let ghost = Boolean(readState().ghost);
  /** What the computer is doing as it bears on him (power.js): locked, asleep, on battery, hot, and the owner's profile. */
  let power = null;
  const away = () => { const state = power?.state(); return Boolean(state && (state.locked || state.suspended)); };
  /** Whether his page last said the pointer is on him (pet:solid): his window takes clicks then. */
  let solid = false;
  /**
   * His window lets clicks through, or takes them, as ghost and his page say.
   * While it lets them through it forwards nothing (setIgnoreMouseEvents' forward), so no hook of Windows' is needed
   * for him: it is silently removed when this process is too busy to answer it in time (loading the voice model holds
   * it for a second or more, longer at login). Instead cursorWatch looks at where the pointer is a few times a second,
   * and asks his page (pet:probe) only while it is inside his window; his page says if it is on something to click
   * (pet:solid). On a Mac, Chromium hears every move inside a window even while it lets clicks through, and each one
   * wakes his page, so his window is only as big as him while he shows nothing else (compactFrame). The Notetaker's
   * pill still forwards while a card shows, and its hook is put back by turning that off and on again (reforward),
   * wherever it may have gone (see the ticks below).
   */
  const applyMouse = () => {
    if (!win || win.isDestroyed()) return;
    // Locked or asleep, hidden or let through, nobody is pointing at him: nothing is watched.
    const watched = !ghost && win.isVisible() && !away();
    if (!watched) {
      clearTimeout(cursorTimer);
      cursorTimer = null;
      return win.setIgnoreMouseEvents(true);
    }
    if (solid) win.setIgnoreMouseEvents(false);
    else {
      probed = null;
      if (probing) {
        win.setIgnoreMouseEvents(true);
        // The Notetaker's pill forwards, and its hook is put back by turning that off and on again.
        meetingPrompt?.reforward(() => {});
      } else {
        // A page from before cursorWatch (this pet paired with an older Perry) answers no probe: it hears the pointer only if its moves are forwarded.
        win.setIgnoreMouseEvents(true, { forward: false });
        if (meetingPrompt) meetingPrompt.reforward(() => win.setIgnoreMouseEvents(true, { forward: true }));
        else win.setIgnoreMouseEvents(true, { forward: true });
      }
    }
    if (!probing) {
      clearTimeout(cursorTimer);
      cursorTimer = null;
    } else if (!cursorTimer) cursorTimer = setTimeout(cursorWatch, CURSOR_MS.far);
  };
  /**
   * Where the pointer is, a few times a second, while he is on screen (applyMouse starts it and says when to stop):
   * quickly while it is in his window or just by it, slowly elsewhere. In his window, and not on something to click,
   * his page is asked what is under it. On something to click, his window takes the pointer, and it is his page that
   * hears when it leaves; this only notices the pointer having left his window without his page hearing, and says so
   * (not while he is being dragged or his panel resized, when his window trails the pointer).
   */
  let cursorTimer = null;
  /** Whether his page answers probes (pet:probing): one from before does not, and has his window forward the pointer's moves instead. */
  let probing = false;
  const CURSOR_MS = { far: 250, near: 150, inside: 100 };
  /** Where in his window the pointer was when his page was last asked, so a pointer that has not moved is not asked about again. */
  let probed = null;
  const CURSOR_NEAR = 40;
  function cursorWatch() {
    cursorTimer = null;
    const target = liveWindow();
    if (quitting || !probing || !target || !target.isVisible() || ghost || away()) return;
    const point = screen.getCursorScreenPoint();
    const box = target.getBounds();
    const [dx, dy] = [point.x - box.x, point.y - box.y];
    const inside = dx >= 0 && dy >= 0 && dx < box.width && dy < box.height;
    const near = dx >= -CURSOR_NEAR && dy >= -CURSOR_NEAR && dx < box.width + CURSOR_NEAR && dy < box.height + CURSOR_NEAR;
    if (inside && !solid) {
      if (probed?.x !== dx || probed?.y !== dy) { probed = { x: dx, y: dy }; sendToPet("pet:probe", dx, dy); }
    } else if (solid && !near && !dragging && !resizing) {
      // The pointer is gone and his page did not hear it: it is told, or it would think it is still on him and not say so when it comes back.
      solid = false;
      sendToPet("pet:probe", null, null);
      // applyMouse schedules the next far check itself.
      return applyMouse();
    }
    cursorTimer = setTimeout(cursorWatch, inside ? CURSOR_MS.inside : near ? CURSOR_MS.near : CURSOR_MS.far);
  }
  /**
   * His two ticks, which run only while he is on screen (his window's show and hide, and its going, call this):
   * other windows asking to be on top do not push him under for long; and on Windows, where the hook that brings
   * him the pointer may silently go (applyMouse), a gap in the quarter-second tick (this process too busy, a
   * sleep) puts it back. Elsewhere there is no such hook, so no quarter-second tick at all.
   */
  let topTimer = null;
  let stallTimer = null;
  let stallUntil = 0;
  /**
   * Windows only. The hook may have gone while this process was too busy to answer it (see applyMouse). It used to be put
   * back by a quarter-second tick that ran for as long as he was on screen. Now it is put back when something that may have
   * stalled the process has happened (waking, unlocking, a screen change, his start, a late top check), and a 2 s tick that
   * looks for a stall runs only for a short while after such a thing, then stops.
   */
  const watchStall = (ms = 30_000) => {
    if (process.platform !== "win32" || quitting) return;
    stallUntil = Math.max(stallUntil, Date.now() + ms);
    if (stallTimer) return;
    let tick = Date.now();
    stallTimer = setInterval(() => {
      const now = Date.now();
      if (now - tick > 3_000) { applyMouse(); stallUntil = Math.max(stallUntil, now + 30_000); }
      tick = now;
      if (now > stallUntil || quitting || !liveWindow()?.isVisible()) { clearInterval(stallTimer); stallTimer = null; }
    }, 2_000);
  };
  const watchPet = () => {
    const onScreen = !quitting && Boolean(liveWindow()?.isVisible());
    if (onScreen && !topTimer) {
      let last = Date.now();
      topTimer = setInterval(() => {
        const now = Date.now();
        // Later than it was due by a good while: this process was stalled (or asleep) and the hook may have gone.
        if (now - last > 16_500) { applyMouse(); watchStall(); }
        last = now;
        const window = liveWindow();
        if (!window?.isVisible()) return;
        // Not while he cannot be seen: locked or asleep.
        if (away()) return;
        window.setAlwaysOnTop(true, "floating");
        window.moveTop();
      }, 15_000);
      watchStall(60_000);
    } else if (!onScreen && topTimer) {
      clearInterval(topTimer);
      clearInterval(stallTimer);
      topTimer = null;
      stallTimer = null;
    }
  };
  /** pet.json, watched for his theme. */
  let themeWatch = null;
  let saveTimer = null;
  /** Where he stands (see keepOnScreen), and his window for it (frame). */
  let spot = null;
  /** His whole window (frame), and the one he has now: his body only (compactFrame) until his page says it has a bubble or panel to show (pet:room). */
  let whole = null;
  let framed = null;
  let roomy = true;
  /** His panel's size, as the owner last made it (pet.json), and while it is being made (pet:resize): which way it grows, held until it is let go. */
  let panel = keepPanel(readState().panel);
  let resizing = null;
  /** He stands at a spot: his window goes where it keeps all of him on screen, and his page hears where he is in it. */
  const standAt = (to) => {
    spot = to;
    whole = frame(spot, panel, resizing);
    framed = roomy ? whole : compactFrame(spot, whole);
    // The size is set with the place each time: on a scaled screen, moving alone can grow a window a pixel at a time.
    liveWindow()?.setBounds(framed.bounds);
    sendToPet("pet:place", framed.place);
  };
  /** Where his body's middle is on the screen, for the screen he is on. */
  const bodyPoint = () => ({ x: spot.x + SIZE.width - BODY.width / 2, y: spot.y + SIZE.height - BODY.height / 2 });
  /** While he is dragged: the circle to drop him on, whether he is over it, where he came from, and where his body is from his spot. */
  let dismiss = null;
  /** The drop target needs its own renderer only during a drag and the fade out that follows it. */
  let dismissRest = null;
  const closeDismiss = () => {
    clearTimeout(dismissRest);
    dismiss?.destroy();
    dismiss = null;
  };
  const restDismiss = () => {
    clearTimeout(dismissRest);
    dismissRest = setTimeout(closeDismiss, 400);
  };
  let dragging = false;
  let armed = false;
  let dragFrom = null;
  let body = null;
  const clearDrag = () => {
    dragging = false;
    armed = false;
    dragFrom = null;
    body = null;
    if (dismiss && !dismiss.isDestroyed()) {
      void dismiss.webContents.executeJavaScript("arm(false); shown(false)").catch(() => {});
      restDismiss();
    }
  };
  /** Whether the owner wants him on screen; the tray's Hide says no. */
  let wanted = true;
  /**
   * The hotkey that talks to him: the one last set (Settings → Desktop pet →
   * Keyboard shortcuts, kept in pet.json so it works before his page loads),
   * or the default. `hotkeyError` says why he does not have the one asked for.
   */
  let voice = null;
  let recheckHold = null;
  /** Speech to text, in a process of its own that exits when idle (transcriber.js): the model is never held by this one. */
  let voiceModel = null;
  let hotkeyError = null;
  /** The hotkey that shows him the screen (look.js), and why he does not have the one asked for. */
  let look = null;
  let lookError = null;
  let meetings = null;
  let listenKeys = null;
  let pasteKeys = null;
  /** The last thing said to him, for pasting into another app. Replaced each time; never written to disk. */
  let lastHeard = "";
  let stopNoticing = null;
  let presenceNow = () => ({ idleSeconds: 0 });
  let meetingPrompt = null;
  const callBackend = async (path, args, signal = AbortSignal.timeout(30_000)) => {
    if (await whoAnswers(signal) !== "ok") throw new Error("The Perry this computer paired with didn't answer.");
    const response = await net.fetch(`${BASE}/api/backend/call`, {
      method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, args: { ...args, key: KEY } }), signal,
    });
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.error ?? `Perry's server answered ${response.status}`);
    return answer.value;
  };
  const listenNow = async (ask = {}) => {
    // He comes up for it, unless he was turned off in the desktop app: the recording card and the app's menu show it then.
    if (!petAway) show();
    if (meetings?.state().phase !== "off") return meetings?.state();
    // An invite can only open a known meeting host. Never allow an arbitrary URL from calendar text.
    if (ask.joinUrl) {
      let url;
      try { url = new URL(ask.joinUrl); } catch { return { phase: "off", error: "That meeting link is invalid." }; }
      if (url.protocol !== "https:" || url.username || url.password || !/(^|\.)(meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com)$/i.test(url.hostname)) return { phase: "off", error: "That meeting link isn't supported." };
      try { await shell.openExternal(url.href); }
      catch { return { phase: "off", error: "The meeting link couldn't be opened. Join the call yourself, then choose Take notes." }; }
    }
    return meetings.start(ask);
  };
  /** When a talk was asked for that no page of his heard yet (he was away), or 0; and the page that listens (pet:voice-ready). */
  let talkAsked = 0;
  let voicePage = null;
  const forgetTalk = () => {
    if (!talkAsked) return;
    talkAsked = 0;
    voice?.done();
  };
  const voiceTo = (type) => {
    // Let go, or cancelled, before he could hear: nothing is left to start.
    if (type !== "start" && talkAsked) { talkAsked = 0; return; }
    if (type === "start") {
      // Talking to him brings him back if he was hidden, without taking the focus from what you are in.
      if (!liveWindow()?.isVisible()) show();
      // His window is still being made: said once its page listens.
      if (!petPage() || petPage() !== voicePage) { talkAsked = Date.now(); return; }
    }
    sendToPet("pet:voice", type);
  };

  /**
   * A picture of the window the owner is in and of the screen (look.js), for
   * the owner (`byOwner`: the Look hotkey, his chat's button) or for Perry. While
   * macOS does not allow it, the first time is macOS's own question; after
   * that, the owner asking opens System Settings where they allow it. Whether
   * it has asked is kept in pet.json: macOS tells an app only yes or no.
   */
  const shoot = async (byOwner, primary = false, request) => {
    // Electron capture (including macOS 13) has no application exclusion
    // filter. Remove the hint before enumerating sources.
    const shot = await desktopActions.capture(() => capture([win, dismiss], primary ? null : bodyPoint(), request)).catch((error) => ({ error: String(error) }));
    if (shot.needs === "screen-recording") {
      if (!readState().screenRecordingAsked) saveState({ screenRecordingAsked: true });
      else if (byOwner) openExternal(SCREEN_RECORDING_SETTINGS);
    }
    return shot;
  };

  const desktopActions = computer(HOME, callBackend, shoot, liveWindow);

  /** A picture of the window the owner is in and of the screen, into his chat to ask about; he comes up, ready for the question. */
  const lookNow = async () => {
    const target = win;
    if (!target || target.isDestroyed()) return;
    const shot = await shoot(true);
    if (quitting || win !== target || target.isDestroyed()) return;
    show();
    target.webContents.send("pet:look", shot);
    target.focus();
  };

  /**
   * His window, new for each page he loads. On Windows, Electron forwards the
   * pointer's moves to the child window Chromium makes for a window's first
   * page, and only that one; a page loaded again in the same window (a reload,
   * a retry after a failed load, a page after a crash) brings a new child, the
   * moves go nowhere, his page never hears the pointer come onto him, and every
   * click goes through him (issue #191; electron/electron#15376 and #49982).
   * Hidden until its page is there; the one before goes.
   */
  function makeWindow() {
    desktopActions.stop();
    const old = win;
    solid = false;
    // A new page has nothing to show yet, and says when it has (pet:room), and whether it answers probes (pet:probing).
    roomy = true;
    probing = false;
    // A page that was resizing his panel is gone: its end will not come.
    if (resizing) { resizing = null; }
    standAt(spot);
    clearDrag();
    const self = new BrowserWindow({
      ...framed.bounds,
      title: "Perry Pet",
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: join(HERE, "preload.cjs"),
        additionalArguments: desktopActions.flags,
        contextIsolation: true,
        sandbox: true,
      },
    });
    win = self;
    contextMenu(self.webContents);
    // A page that asks before it closes (notes with words not yet saved) must not hold up quitting or an update: it saves on the way out.
    self.webContents.on("will-prevent-unload", event => event.preventDefault());
    // An update closes his window itself (before-quit-for-update), without before-quit: it waits here for the notes.
    self.on("close", (event) => {
      if (!leaving || quitting || notesSaved) return;
      event.preventDefault();
      void saveNotes().then(() => { if (!self.isDestroyed()) self.close(); });
    });
    // His timers run only while he is on screen, and he hears the pointer only then (applyMouse). While he is on
    // screen his page keeps counting down at full speed, and the system slows it again once he is hidden.
    self.on("show", () => { throttle(self).hold("on-screen"); watchPet(); applyMouse(); });
    self.on("hide", () => { throttle(self).release("on-screen"); watchPet(); applyMouse(); });
    self.setAlwaysOnTop(true, "floating");
    // skipTransformProcessType: otherwise macOS turns him back into a regular app for this, and his Dock icon comes back.
    self.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
    // Clicks pass through until the page says the pointer is on him (pet:solid); cursorWatch has it asked.
    applyMouse();

    // He appears once his page is there, without taking the focus from what the owner is doing.
    self.webContents.on("did-finish-load", () => {
      if (quitting || win !== self || self.isDestroyed()) return;
      failedLoads = 0;
      if (wanted && !self.isVisible()) self.showInactive();
      applyMouse();
    });
    // Perry's server went away between asking and loading: out of sight, try again until it is back.
    self.webContents.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
      if (code === -3 || !mainFrame || quitting || liveWindow() !== self) return;
      dropWindow();
      loadLater();
    });
    const navigating = (event) => {
      if (event.isMainFrame && !event.isSameDocument && liveWindow() === self) desktopActions.stop();
    };
    const contents = self.webContents;
    contents.on("did-start-navigation", navigating);
    contents.once("destroyed", () => contents.off("did-start-navigation", navigating));
    self.webContents.on("render-process-gone", (_event, { reason }) => {
      if (quitting || liveWindow() !== self) return;
      desktopActions.stop();
      reportPetError(`Pet window renderer exited (${reason})`);
      self.hide();
      loadLater(1000);
    });
    self.on("closed", () => {
      if (win !== self) return;
      desktopActions.stop();
      win = null;
      solid = false;
      clearDrag();
      watchPet();
      if (!quitting) loadLater(1000);
    });
    // A successful navigation can still be an HTTP error while the server starts. Never show that page.
    // His page loaded again in this window (it reloaded itself): it goes into a new one, as above.
    let pages = 0;
    self.webContents.on("did-navigate", (_event, _url, status) => {
      if (quitting || win !== self) return;
      if (status < 200 || status >= 300) {
        dropWindow();
        loadLater();
      } else if (++pages > 1) void load();
    });
    // The page stays the pet; any link opens in the browser.
    self.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) openExternal(url);
      return { action: "deny" };
    });
    self.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(`${BASE}/pet`)) {
        event.preventDefault();
        if (/^https?:/.test(url)) openExternal(url);
      }
    });
    if (old && !old.isDestroyed()) old.destroy();
    watchPet();
  }

  let loads = 0;
  let failedLoads = 0;
  const retryMs = [250, 500, 1000, 2000, 3000];
  let loadTimer = null;
  let loadRequest = null;
  const loadLater = (ms) => {
    if (quitting || petAway || loadTimer) return;
    // A service starting alongside the pet deserves a quick retry. A missing service backs off as before.
    loadTimer = setTimeout(load, ms ?? retryMs[Math.min(failedLoads++, retryMs.length - 1)]);
  };
  /**
   * His page, in a new window, once Perry's server answers: at login he may
   * start before it, and an update restarts it. Until then nothing is loaded,
   * so no failed load leaves a page in his window; asked again, the last ask wins.
   */
  async function load(connected = false) {
    clearTimeout(loadTimer);
    loadTimer = null;
    if (quitting || petAway) return;
    const ask = ++loads;
    loadRequest?.abort();
    const request = loadRequest = new AbortController();
    // The desktop's stream, dashboard and pet start together. One pending health or identity check
    // suffices. Keep the standalone preflight and don't replace an existing page until its successor is up.
    const probe = desktop.locating(BASE, SERVER_ID);
    const checked = probe ? await probe.catch(() => ({ state: "down", base: BASE })) : null;
    const found = checked ? (checked.base === BASE ? checked.state : "down") : await whoAnswers(request.signal);
    if (quitting || ask !== loads) return;
    const fresh = connected || (!failedLoads && (checked || SERVER_ID));
    const up = found === "ok" && ((fresh && !liveWindow()) ||
      await net.fetch(`${BASE}/pet`, { method: "HEAD", signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]) }).then((response) => response.ok, () => false));
    if (loadRequest === request) loadRequest = null;
    if (quitting || ask !== loads) return;
    // Another Perry there: a page of his still up with the key goes.
    if (found === "other") dropWindow();
    if (!up) return loadLater();
    clearTimeout(loadTimer);
    loadTimer = null;
    try {
      makeWindow();
      await win.loadURL(`${BASE}/pet#key=${encodeURIComponent(KEY)}`);
    } catch (error) {
      if (quitting || ask !== loads || error?.code === "ERR_ABORTED") return;
      if (error?.code === undefined) reportPetError("Could not load the pet window", error);
      loadLater();
    }
  }
  /**
   * A page of the dashboard in the owner's browser, unlocked as `perry open`
   * does; only this server's own pages. Paired from another computer, his key
   * opens only his own page, so the dashboard asks for its key there, once.
   */
  const dashboardPath = (path) => typeof path === "string" && /^\/(?![/\\])/.test(path) ? path : "/";
  const openInApp = (path) => {
    // Its window only for the Perry he is on (or with no key of his own): paired apart, the page is on his.
    if (!desktop.enabled() || (KEY && !desktop.serves(BASE))) return false;
    // Reveal an open dashboard or restore the last page. Navigating to "/" instead
    // would reload the app and repeat the session exchange.
    const page = dashboardPath(path);
    desktop.open(page === "/" ? undefined : page);
    return true;
  };
  const openDashboard = (path) => {
    if (openInApp(path)) return;
    const page = dashboardPath(path);
    openExternal(PAIRED ? `${BASE}${page}` : `${BASE}${page}#key=${encodeURIComponent(KEY)}`);
  };

  const show = () => {
    wanted = true;
    if (petAway) {
      petAway = false;
      desktopFile.save({ pet: true });
    }
    const window = liveWindow();
    if (!window || !petPage()) void load();
    else if (!window.isVisible()) { window.showInactive(); applyMouse(); }
    refreshMenu();
  };
  const hide = () => { wanted = false; forgetTalk(); liveWindow()?.hide(); refreshMenu(); };
  const dropWindow = () => {
    desktopActions.stop();
    clearDrag();
    const gone = win;
    win = null;
    solid = false;
    gone?.destroy();
    watchPet();
  };
  /** Off, from the desktop app: his windows go, rather than staying loaded out of sight. */
  const sendHome = () => {
    wanted = false;
    petAway = true;
    ++loads;
    loadRequest?.abort();
    clearTimeout(loadTimer);
    forgetTalk();
    dropWindow();
    closeDismiss();
  };

  function dismissWindow() {
    const area = screen.getPrimaryDisplay().workArea;
    const target = new BrowserWindow({
      x: Math.round(area.x + (area.width - DISMISS.size) / 2), y: area.y + area.height - DISMISS.size - 8,
      width: DISMISS.size, height: DISMISS.size, frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false,
      resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    target.setAlwaysOnTop(true, "floating");
    target.setIgnoreMouseEvents(true);
    target.webContents.once("did-finish-load", () => {
      if (quitting || dismiss !== target || !dragging || target.isDestroyed()) return;
      target.showInactive();
      liveWindow()?.moveTop();
    });
    void target.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(DISMISS_PAGE)}`).catch(error => {
      if (!quitting && !target.isDestroyed()) reportPetError("Could not load the drag target", error);
    });
    return target;
  }

  /** Where the memory and the processor go, process by process and window by window (diagnostics.js): written to the logs folder and opened. */
  const showDiagnostics = async () => {
    try {
      const file = join(LOG_DIR, "diagnostics.txt");
      mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
      const { text } = diagnostics();
      writeFileSync(file, `${text}\n`, { mode: 0o600 });
      console.log(text);
      if (await shell.openPath(file)) reportPetError("Could not open the diagnostics");
    } catch (error) { reportPetError("Could not write the diagnostics", error); }
  };
  /** His own items, in his tray's menu, and in the desktop app's under Pet (which has its own Open Perry and Quit). */
  function petItems(openPerry = [], inApp = false) {
    return [
      { label: "Let clicks through him", type: "checkbox", checked: ghost, click: (item) => {
        ghost = item.checked;
        saveState({ ghost });
        applyMouse();
        refreshMenu();
      } },
      { type: "separator" },
      voice?.current()
        ? { label: `Talk to him (${voice.current().replace("CommandOrControl", process.platform === "darwin" ? "Cmd" : "Ctrl")})`, click: () => voice.start() }
        : { label: "Talk to him: his keys are taken by another app", enabled: false },
      { label: `Show him the screen${look?.current() ? ` (${look.current().replace("CommandOrControl", process.platform === "darwin" ? "Cmd" : "Ctrl")})` : ""}`, click: () => void lookNow() },
      ...(inApp ? [] : notetakerItems()),
      { label: "Keyboard shortcuts…", click: () => openDashboard("/settings/desktop-pet#shortcuts") },
      { label: "Report a problem…", click: () => openExternal(ISSUE_URL) },
      ...openPerry,
      { label: "Diagnostics…", click: () => void showDiagnostics() },
      { label: "Open logs", click: async () => {
        try {
          mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
          if (await shell.openPath(LOG_DIR)) reportPetError("Could not open the log folder");
        } catch (error) { reportPetError("Could not open the log folder", error); }
      } },
      { label: "Put him back in the corner", click: () => {
        clearTimeout(saveTimer);
        saveTimer = null;
        saveState({ x: undefined, y: undefined });
        standAt(startingPlace());
      } },
      { type: "separator" },
      // Starting again is what a permission given on a Mac (Screen Recording, for looking at the screen) needs.
      { label: "Restart", click: () => {
        if (desktop.enabled()) desktopFile.save({ resume: true });
        startAgain(1);
      } },
    ];
  }

  /** The tray's icon: with a red dot while notes are being taken. Each kind is made once. */
  const trayIcons = new Map();
  function trayIcon(path) {
    const recording = meetings?.state().phase === "listening";
    const key = `${path}:${recording}`;
    if (!trayIcons.has(key)) trayIcons.set(key, trayImage(recording));
    return trayIcons.get(key);
  }

  /** Start or stop the Notetaker, and its notes: in his tray, or as the desktop app at the top of its menu. */
  function notetakerItems() {
    const state = meetings?.state() ?? { phase: "off" };
    // macOS menus are in title case, Windows ones in sentence case. The shortcut is the one set in Settings, shown, not registered here.
    const mac = process.platform === "darwin";
    const words = (text) => (mac ? text.replace(/\b(notes|meeting|live|transcript)\b/g, (word) => word[0].toUpperCase() + word.slice(1)) : text);
    const keys = listenKeys?.current() ? { accelerator: listenKeys.current(), registerAccelerator: false } : {};
    if (state.phase === "off") return [
      { label: words("Take meeting notes"), enabled: Boolean(meetings), click: () => void listenNow(), ...keys },
      { label: mac ? "Meetings…" : "Meetings", click: () => openDashboard("/meetings") },
    ];
    return [
      // No running time here: a label that changes rebuilds the menu, which closes it under the pointer.
      ...(state.phase === "listening" ? [{ label: `● Recording · ${state.title ?? "New meeting"}`, enabled: false }] : []),
      state.phase === "starting" ? { label: words("Cancel notes"), click: () => void meetings.stop() }
        : state.phase === "stopping" ? { label: words("Finishing transcript…"), enabled: false }
        : { label: words("Stop notes"), click: () => void meetings.stop(), ...keys },
      { label: words("Open live notes"), click: () => openDashboard(state.id ? `/meetings/${state.id}` : "/meetings") },
    ];
  }

  function refreshMenu() {
    // As the desktop app, its tray is the only one, and his items are in it.
    if (desktop?.enabled()) return desktop.refreshMenu();
    if (!tray) return;
    tray.setToolTip(PAIRED ? "Perry Pet" : healthLabel);
    tray.setImage(trayIcon(join(HERE, "icon.png")));
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: PAIRED ? "Perry Pet" : healthLabel, enabled: false },
      { type: "separator" },
      wanted ? { label: "Hide", click: hide } : { label: "Show", click: show },
      ...petItems([{ label: "Open Perry", click: () => openDashboard("/") }]),
      { label: "Quit", click: () => app.quit() },
    ]));
  }

  /** Paired again (connect.js, or the desktop app): another server or key, and his page from it. Whether it changed. */
  const reconnect = () => {
    const now = connection();
    const changed = now.base !== BASE || now.key !== KEY;
    if (changed) meetings?.quit();
    ({ base: BASE, key: KEY, paired: PAIRED, serverId: SERVER_ID } = now);
    // Paired or unpaired just now: the tray's health check runs only for a computer that is not paired.
    watchHealth();
    return changed;
  };

  /**
   * The app goes, and Perry stays as he is: another takes over, it starts again on an update, its window closed with no
   * tray to keep it, or the computer is shutting down or the owner logging out, which nothing may hold up.
   */
  const leave = () => {
    leaving = true;
    app.quit();
  };

  desktop = createDesktop({
    petDir: HERE, repo: REPO, home: HOME, reportError: reportPetError, quit: () => app.quit(), leave,
    // For hold-to-talk: the same speech models, and the microphone chosen for him and for meetings.
    models: MODELS, microphone: () => readState().meetingMicrophone ?? "",
    connectionChanged: () => { if (reconnect()) void load(); },
    perryReady: (base, id) => {
      if (loadTimer && BASE === base && (SERVER_ID ?? null) === (id ?? null)) void load(true);
    },
    otherPerry: () => { if (SERVER_ID) void load(); },
    pet: {
      isOn: () => wanted,
      setOn: (on) => {
        desktopFile.save({ pet: on });
        if (on) show();
        else sendHome();
      },
      menu: () => petItems([], true),
    },
    items: () => notetakerItems(),
    trayIcon: () => trayIcon(join(HERE, "icon.png")),
    perryChanged: (snapshot) => {
      if (!desktop.enabled()) return;
      startDuties();
      duties?.update(snapshot);
    },
  });
  /**
   * The desktop app is up: holder.js says so, and the installed app says where it is, so `perry start` opens it
   * (in the tray) rather than starting Electron from the checkout as well.
   */
  const desktopUp = () => {
    try {
      recordHolder(HOME, { packaged: app.isPackaged, desktop: true });
      if (!app.isPackaged) return;
      const { APPIMAGE, APPDIR } = process.env;
      const program = APPIMAGE && APPDIR && process.execPath.startsWith(join(APPDIR, sep)) ? APPIMAGE : process.execPath;
      const bundle = process.platform === "darwin" ? process.execPath.match(/^(.*\.app)\/Contents\/MacOS\//)?.[1] : undefined;
      recordInstalled(HOME, { program, args: ["--desktop", "--hidden"], ...(bundle ? { bundle } : {}) });
    } catch (error) { reportPetError("Could not note that the desktop app is running", error); }
  };
  /** What runs while the desktop app is on, pet or no pet (duties.js); made once the Notetaker is. */
  let duties = null;
  /** The call detector's last word (notice-calls.js), for duties started after it. */
  let callNow = false;
  function startDuties() {
    if (duties || !meetings || !meetingPrompt || !listenKeys || quitting) return;
    duties = appDuties({
      call: callBackend, meetings, notice: meetingPrompt, start: listenNow, listenKeys, onError: reportPetError,
      // The tray shows the shortcut beside Take meeting notes.
      saveListenHotkey: (hotkey) => { saveState({ listenHotkey: hotkey }); refreshMenu(); },
      // His page checks in itself while it is up, and says when the owner is talking to him.
      pageUp: () => Boolean(petPage()),
      presence: () => presenceNow(),
      callActive: () => callNow,
    });
  }
  const stopDuties = () => { duties?.dispose(); duties = null; };
  // For the end-to-end check (artifacts/desktop-app), which asks for DevTools.
  if (process.env.PERRY_PET_DEVTOOLS_PORT) {
    globalThis.perryDesktop = desktop;    // And for artifacts/one-app: what runs with the pet off, and the Notetaker.
    globalThis.perryOneApp = { duties: () => duties?.inspect() ?? null, meeting: () => meetings?.state() ?? null, petOn: () => !petAway };
  }

  // A perry:// link the system opened (Windows and Linux hand it over in the command line, below; a Mac, here, even
  // before the app is ready): the desktop app comes to the page it means (links.js). Held until it is up.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    desktop.link(url);
  });
  // Opened by one: its page is shown once the desktop app starts (below).
  const startedWith = argv.includes("--quit") ? null : linkIn(argv);
  if (startedWith) desktop.link(startedWith);

  app.on("second-instance", (_event, _commandLine, _cwd, data) => {
    const args = data?.argv ?? [];
    // The installed app opened: it takes over from this one (handingOver, above), with him as he is now.
    if (data?.packaged === true && !app.isPackaged) {
      if (!desktop.enabled()) desktopFile.save({ pet: wanted });
      return leave();
    }
    // A perry:// link opened it (Windows and Linux): the window comes to the page it means. Before the app is up it
    // is held, and the `--desktop` below starts it there.
    const opened = args.includes("--quit") ? null : linkIn(args);
    if (opened && desktop.link(opened) && desktop.enabled()) return;
    // `perry stop` or `perry pet off` (--keep-app): the desktop app stays, as it starts and stops Perry itself; off, he goes.
    if (args.includes("--quit") && args.includes("--keep-app") && desktop.enabled()) {
      if (args.includes("--pet-off") && !petAway) { desktopFile.save({ pet: false }); sendHome(); refreshMenu(); }
      return;
    }
    // `perry update` has nothing new for the installed app, which is not run from the checkout: its pages load again.
    if (args.includes("--quit") && args.includes("--restart") && app.isPackaged && desktop.enabled()) {
      reconnect();
      void load();
      return desktop.reload();
    }
    if (args.includes("--quit")) {
      // Taking over (`perry update`): the one that replaces this is the desktop app too.
      if (args.includes("--restart") && desktop.enabled()) desktopFile.save({ resume: true });
      return leave();
    }
    const changed = reconnect();
    if (args.includes("--reload") || changed) void load();
    if (args.includes("--desktop")) {
      // His own tray goes once the desktop app is up; one that could not start leaves him it.
      return void desktop.enable({ hidden: args.includes("--hidden") }).then(
        () => { tray?.destroy(); tray = null; watchHealth(); desktopUp(); },
        (error) => { stopDuties(); reportPetError("Could not start the desktop app", error); refreshMenu(); },
      );
    }
    if (args.includes("--reload")) desktop.reload({ newKey: args.includes("--new-key") });
    // `perry start` (--resume): the desktop app already running keeps him as the owner left him.
    else if (args.includes("--resume") && desktop.enabled()) return;
    else show();
  });

  app.whenReady().then(() => {
    // Who runs Perry's app here, for `perry start` and for the installed app taking over (holder.js).
    try { recordHolder(HOME, { packaged: app.isPackaged, desktop: false }); }
    catch (error) { reportPetError("Could not note that the app is running", error); }
    // One name for the system's notifications.
    if (process.platform === "win32") app.setAppUserModelId("Perry");
    // On a Mac, no Dock icon or app switcher entry: he is a helper on the screen, not an app you switch to.
    if (process.platform === "darwin") app.setActivationPolicy("accessory");
    app.dock?.hide();

    // His theme, light, dark or the system's, from pet.json, where the dashboard saves it (Settings → Desktop pet).
    // It is what his page sees as the system's, so it follows as soon as it changes, without a reload.
    // And the power profile, which is there too (Settings → Desktop pet → Power).
    power = watchPower({
      profile: () => readState().power,
      changed: (state) => {
        if (state.locked || state.suspended) desktopActions.stop();
        sendToPet("pet:power", state);
        applyMouse();
        // Waking or unlocking: the Windows mouse hook may have gone with the sleep.
        if (!state.locked && !state.suspended) { watchStall(); voice?.recheck(); }
      },
    });
    const applyTheme = () => {
      const saved = readState();
      const theme = saved.theme;
      if (spot && saved.corner && saved.x === undefined && !dragging && !resizing && !saveTimer) {
        const to = startingPlace(saved);
        if (spot.x !== to.x || spot.y !== to.y) standAt(to);
      }
      nativeTheme.themeSource = theme === "light" || theme === "dark" ? theme : "system";
      power?.refresh();
    };
    applyTheme();
    themeWatch = watchPath(STATE, applyTheme);

    // Started as the desktop app, or taking over from one: he is on if he was last left on there.
    const resumed = takeover > 0 && desktopFile.read().resume === true;
    if (desktopFile.read().resume) desktopFile.save({ resume: undefined });
    const asDesktop = argv.includes("--desktop") || resumed;
    if (asDesktop) {
      // Show pet: as last left in the app; the first time, on if the owner already had him (petAtLogin).
      const chosen = desktopFile.read().pet;
      petAway = typeof chosen === "boolean" ? !chosen : !petAtLogin();
      if (typeof chosen !== "boolean") desktopFile.save({ pet: !petAway });
      wanted = !petAway;
    }

    spot = startingPlace();
    whole = frame(spot, panel, null);
    framed = whole;
    // A screen unplugged may take him with it; one changed (its size, its scale, the taskbar) may leave less room around him.
    const restand = () => { standAt(keepOnScreen(spot.x, spot.y)); applyMouse(); };
    screen.on("display-added", applyMouse);
    screen.on("display-removed", restand);
    screen.on("display-metrics-changed", restand);
    powerMonitor.on("resume", applyMouse);
    powerMonitor.on("unlock-screen", applyMouse);
    // His page asks where he is in his window, and hears each time that changes (pet:place).
    ipcMain.handle("pet:place", () => framed.place);

    ipcMain.on("pet:solid", (event, on) => {
      if (!ownPage(event)) return;
      solid = Boolean(on);
      applyMouse();
    });
    ipcMain.on("pet:probing", (event, on) => {
      if (!ownPage(event) || probing === Boolean(on)) return;
      probing = Boolean(on);
      applyMouse();
    });
    // His page has a bubble or panel to show (or has none): his window is the whole of it, or only his body.
    ipcMain.on("pet:room", (event, on) => {
      if (!ownPage(event) || roomy === Boolean(on)) return;
      roomy = Boolean(on);
      standAt(spot);
    });
    ipcMain.on("pet:move", (event, x, y) => {
      if (!ownPage(event) || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const place = keepOnScreen(x, y);
      standAt(place);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveTimer = null; saveState(place); }, 500);
      if (dragging && body && dismiss && !dismiss.isDestroyed()) {
        const [cx, cy] = [place.x + body.x, place.y + body.y];
        const target = dismiss.getBounds();
        const over = Math.hypot(cx - (target.x + target.width / 2), cy - (target.y + target.height / 2)) < DISMISS.reach;
        if (over !== armed) {
          armed = over;
          void dismiss.webContents.executeJavaScript(`arm(${armed})`).catch(() => {});
          sendToPet("pet:armed", armed);
        }
      }
    });
    // His panel is resized from its free corner: "start" holds which way it grows, "move" asks for a size (kept within his screen and his limits), "end" lets go and keeps it, and a size of null puts it back to where it started.
    ipcMain.on("pet:resize", (event, phase, width, height) => {
      if (!ownPage(event)) return;
      if (phase === "start") {
        resizing = { below: whole.place.below, toRight: whole.place.toRight };
        return;
      }
      if (phase === "end") {
        resizing = null;
      } else if (phase === "move" || phase === "reset") {
        const room = whole.place.room;
        const asked = phase === "reset" ? PANEL.start : { width: Number(width), height: Number(height) };
        if (!Number.isFinite(asked.width) || !Number.isFinite(asked.height)) return;
        panel = keepPanel({
          width: Math.min(asked.width, Math.max(PANEL.min.width, room.width)),
          height: Math.min(asked.height, Math.max(PANEL.min.height, room.height)),
        });
      } else return;
      standAt(spot);
      if (phase === "move") return;
      const kept = readState().panel;
      const keeps = panel.width === PANEL.start.width && panel.height === PANEL.start.height ? undefined : panel;
      if (JSON.stringify(kept) !== JSON.stringify(keeps)) saveState({ panel: keeps });
    });
    // A drag starts: the circle appears at the bottom middle of his screen. It ends: over the circle, he goes.
    ipcMain.on("pet:drag", (event, phase, bodyX, bodyY) => {
      const target = liveWindow();
      if (!ownPage(event) || !target) return;
      if (phase === "start") {
        if (!dismiss || dismiss.isDestroyed()) dismiss = dismissWindow();
        dragFrom = spot;
        // The page says where his body is in his window; taken from his spot, it holds however the window is placed.
        body = Number(bodyX) && Number(bodyY)
          ? { x: Number(bodyX) - framed.place.spot.x, y: Number(bodyY) - framed.place.spot.y }
          : { x: SIZE.width - 68, y: SIZE.height - 69 };
        const area = screen.getDisplayNearestPoint({ x: dragFrom.x + body.x, y: dragFrom.y + body.y }).workArea;
        dismiss.setBounds({ x: Math.round(area.x + (area.width - DISMISS.size) / 2), y: area.y + area.height - DISMISS.size - 8, width: DISMISS.size, height: DISMISS.size });
        armed = false;
        // A second drag may start before the first fade or even the first load has finished.
        clearTimeout(dismissRest);
        throttle(dismiss).hold("dragging");
        void dismiss.webContents.executeJavaScript("arm(false); shown(true)").catch(() => {});
        dragging = true;
        if (!dismiss.isVisible() && !dismiss.webContents.isLoading()) dismiss.showInactive();
        dismiss.moveTop();
        target.moveTop();
        return;
      }
      if (!dragging) return;
      dragging = false;
      // Commit the final spot on release. A delayed write must not undo a later corner choice.
      if (saveTimer && !armed) {
        clearTimeout(saveTimer);
        saveTimer = null;
        saveState(spot);
      }
      if (dismiss && !dismiss.isDestroyed()) void dismiss.webContents.executeJavaScript("shown(false)").catch(() => {});
      restDismiss();
      if (armed && dragFrom) {
        armed = false;
        sendToPet("pet:armed", false);
        hide();
        // Back to where he was, for when he is shown again.
        clearTimeout(saveTimer);
        saveTimer = null;
        standAt(dragFrom);
        saveState(dragFrom);
        if (Notification.isSupported()) {
          const keys = voice?.current()?.replace("CommandOrControl", process.platform === "darwin" ? "Cmd" : "Ctrl");
          new Notification({ title: "Perry is out of sight", body: `${keys ? `Press ${keys}, or click` : "Click"} his icon in the tray, to bring him back.`, silent: true }).show();
        }
      }
      dragFrom = null;
    });
    ipcMain.handle("pet:idle", () => powerMonitor.getSystemIdleTime());
    // What the computer is doing, as it bears on how hard he works (power.js); changes come as pet:power.
    ipcMain.handle("pet:power", () => power?.state() ?? null);
    // What was said, as text: the page records, this listens.
    ipcMain.handle("pet:transcribe", async (event, samples, options) => {
      try {
        // The end-to-end check's stand-ins for a slow or failing model (PERRY_PET_FAKE_KEYS is set only for it).
        const stand = process.env.PERRY_PET_FAKE_KEYS ? globalThis.perryFakeTranscribe : null;
        if (stand?.delayMs) await new Promise((resolve) => setTimeout(resolve, stand.delayMs));
        if (stand?.fail > 0) { stand.fail -= 1; return { error: "a stand-in failure" }; }
        const language = typeof options?.language === "string" && /^[a-z]{2,20}$/.test(options.language) ? options.language : undefined;
        if (stand) stand.language = language;
        const speech = await callBackend("writing:speech", {}, AbortSignal.timeout(1500)).catch(() => null);
        const text = await voiceModel.transcribe(samples, (progress) => { if (ownPage(event)) sendToPet("pet:voice-progress", progress); }, language ?? speech?.language, speech?.vocabulary);
        if (text) lastHeard = text;
        return { text };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    });
    ipcMain.on("pet:voice-done", () => voice?.done());
    ipcMain.on("pet:voice-ready", (event) => {
      if (!ownPage(event)) return;
      voicePage = event.sender;
      if (!talkAsked) return;
      if (Date.now() - talkAsked >= VOICE_WAIT_MS) return forgetTalk();
      talkAsked = 0;
      event.sender.send("pet:voice", "start");
    });
    // Told to his page when holding to talk starts or stops working (Accessibility given, say), so it need not ask again and again.
    voice = hotkeys(voiceTo, { changed: () => sendToPet("pet:hotkey-state", standing()) });
    // Coming back to him is when Accessibility may just have been given: ask once, here, not on a timer in his page.
    recheckHold = () => voice?.recheck();
    app.on("browser-window-focus", recheckHold);
    const take = (accelerator) => {
      const result = voice.change(accelerator);
      hotkeyError = result.error ?? null;
      if (result.hotkey) saveState({ hotkey: result.hotkey });
      refreshMenu();
      return standing();
    };
    // The page asks for the keys the dashboard has; he answers with the ones he holds, and why not, if not; and why only tapping works, if so.
    const standing = () => ({ hotkey: voice.current(), error: hotkeyError, hold: voice.hold() });
    ipcMain.handle("pet:hotkey", standing);
    /** A check-in from the app with his page down (duties.js): as his page's, with the keys this process holds. */
    presenceNow = () => {
      const talk = standing();
      const key = (held, error) => ({ ...(held ? { hotkey: held } : {}), ...(error ? { error } : {}) });
      return {
        idleSeconds: powerMonitor.getSystemIdleTime(),
        ...(talk.hotkey ? { hotkey: talk.hotkey } : {}), ...(talk.error ? { hotkeyError: talk.error } : {}), ...(talk.hold ? { hotkeyHold: talk.hold } : {}),
        keys: { look: key(look?.current(), lookError), listen: key(listenKeys?.current()), paste: key(pasteKeys?.current()) },
      };
    };
    ipcMain.handle("pet:set-hotkey", (_event, accelerator) => typeof accelerator === "string" ? take(accelerator) : standing());
    const saved = readState().hotkey ?? process.env.PERRY_PET_HOTKEY ?? DEFAULT_HOTKEY;
    if (take(saved).error && saved !== DEFAULT_HOTKEY) take(DEFAULT_HOTKEY);
    voiceModel = transcriber({ here: HERE, models: MODELS, onStalled: () => reportPetError("The voice worker stalled") });
    ipcMain.on("pet:open", (_event, path) => openDashboard(path));
    ipcMain.handle("pet:open-in-app", (event, path) => ownPage(event) && openInApp(path));
    meetings = listener({ here: HERE, models: MODELS, voices: join(HOME, "voices"), call: callBackend, onError: reportPetError, tell: (state) => {
      sendToPet("pet:meeting", state);
      meetingPrompt?.listening(state);
      duties?.calling();
      refreshMenu();
    },
    // The microphone chosen in his menu or on the card, by name: device ids differ between his page and the listening one.
    microphone: () => readState().meetingMicrophone ?? "",
    saveMicrophone: (name) => saveState({ meetingMicrophone: name || undefined }) });
    meetingPrompt = meetingNotice({ here: HERE, start: listenNow, onError: reportPetError,
      stop: () => meetings.stop(),
      keepGoing: () => meetings.keepGoing(), holdEnding: (held) => meetings.holdEnding(held), forget: () => meetings.forgetEnded(),
      microphones: () => meetings.microphones(), useMicrophone: (name) => meetings.useMicrophone(name),
      fix: (problem) => { const page = settingsPage(problem); if (page) openExternal(page); },
      discard: (id) => callBackend("meetings:discard", { id }),
      // The pill is at the top of the screen; he looks up at its questions and nods when notes are ready.
      react: (kind) => sendToPet("pet:meeting-notice", kind),
      // Wherever the owner drags it, until dragged back home.
      place: { read: () => readState().noticeSpot, save: (spot) => saveState({ noticeSpot: spot ?? undefined }) },
      dismiss: (eventId) => callBackend("meetings:dismissUpcoming", { eventId }), open: openDashboard });
    listenKeys = lookKey(() => {
      // With a question up, the shortcut answers it, keeping the calendar meeting's title.
      if (meetings.state().phase === "off") { if (!meetingPrompt.answer()) void listenNow(); }
      else void meetings.stop();
    });
    // Option+N (Alt+N elsewhere) until the dashboard says otherwise: convex/lib/shortcuts.ts has the same.
    listenKeys.change(readState().listenHotkey ?? "Alt+N");
    const pasteLast = () => {
      if (!lastHeard) return sendToPet("pet:pasted", "nothing");
      void voice.paste(lastHeard).then((how) => sendToPet("pet:pasted", how), () => sendToPet("pet:pasted", "failed"));
    };
    pasteKeys = lookKey(pasteLast);
    if (globalThis.perryFakeKeys) globalThis.perryFakeKeys.paste = pasteLast;
    pasteKeys.change(readState().pasteHotkey ?? "CommandOrControl+Alt+Shift+V");
    const ownPage = (event) => event.sender === petPage();
    // Both hotkey and panel recordings start the worker once the microphone is active.
    const warmVoice = (event) => { if (ownPage(event) && !quitting) voiceModel?.warm(); };
    ipcMain.on("pet:voice-warm", warmVoice);
    const renderError = (event) => { if (ownPage(event)) reportPetError("Pet page render failed"); };
    ipcMain.on("pet:render-error", renderError);
    ipcMain.handle("pet:meeting-state", (event) => ownPage(event) ? meetings.state() : null);
    ipcMain.handle("pet:meeting-start", (event, ask) => {
      if (!ownPage(event)) return null;
      // A listening request is the app's to answer while it runs (duties.js), so it is never started twice.
      if (duties && typeof ask?.askedId === "string") return meetings.state();
      return listenNow(ask ?? {});
    });
    ipcMain.handle("pet:meeting-stop", (event) => ownPage(event) ? meetings.stop() : null);
    ipcMain.on("pet:show", (event) => { if (ownPage(event)) show(); });
    // The app keeps the card's calendar settings itself (duties.js): his page going (paused) must not switch them off.
    ipcMain.on("pet:meeting-suggestions", (event, config) => { if (ownPage(event) && !duties) meetingPrompt.configure(config); });
    ipcMain.on("pet:meeting-written", (event, meeting) => { if (ownPage(event)) meetingPrompt.written(meeting); });
    ipcMain.handle("pet:set-listen-hotkey", (event, accelerator) => {
      if (!ownPage(event) || typeof accelerator !== "string") return { hotkey: null, error: "invalid" };
      const result = listenKeys.change(accelerator);
      if (result.hotkey) { saveState({ listenHotkey: result.hotkey }); refreshMenu(); }
      return { hotkey: listenKeys.current(), error: result.error ?? null };
    });
    ipcMain.on("pet:last-heard", (event, text) => { if (ownPage(event) && typeof text === "string") lastHeard = text.slice(0, 50_000); });
    // The microphone chosen in his menu, by name, so meetings hear the one his dictation does.
    ipcMain.on("pet:microphone", (event, name) => { if (ownPage(event) && typeof name === "string") saveState({ meetingMicrophone: name.slice(0, 200) || undefined }); });
    ipcMain.handle("pet:set-paste-hotkey", (event, accelerator) => {
      if (!ownPage(event) || typeof accelerator !== "string") return { hotkey: null, error: "invalid" };
      const result = pasteKeys.change(accelerator);
      if (result.hotkey) saveState({ pasteHotkey: result.hotkey });
      return { hotkey: pasteKeys.current(), error: result.error ?? null };
    });
    stopNoticing = noticeCalls((call) => {
      meetingPrompt.call(call);
      meetings.callActive(call.active);
      callNow = call.active === true;
      duties?.calling();
      sendToPet("pet:call-active", call.active);
    }, undefined, { helper: () => macHelper(HOME, AbortSignal.timeout(60_000)) });
    const fromPet = event => ownPage(event) && event.senderFrame === event.sender.mainFrame
      && event.senderFrame.url.split(/[?#]/, 1)[0] === new URL("/pet", BASE).href;
    const cancelDesktop = (event, id) => { if (fromPet(event)) desktopActions.stop(id); };
    ipcMain.on("pet:cancel-desktop", cancelDesktop);
    ipcMain.handle("pet:desktop", (event, id) => {
      if (!fromPet(event)) return null;
      if (away()) throw new Error("Unlock this computer first.");
      return desktopActions.perform(id);
    });
    // The shortcut and tray share directly through lookNow. Older pet pages must respect the chat switch too.
    ipcMain.handle("pet:look", async (event, byOwner) => {
      if (!fromPet(event) || !await callBackend("screen:getSetting", {}).catch(() => false)) return { error: "Screen access is off." };
      return await shoot(byOwner === true);
    });
    look = lookKey(() => { if (!desktopActions.stopTurn()) void lookNow(); });
    ipcMain.handle("pet:set-look-hotkey", (_event, accelerator) => {
      if (typeof accelerator === "string") {
        const result = look.change(accelerator);
        lookError = result.error ?? null;
        refreshMenu();
      }
      return { hotkey: look.current(), error: lookError };
    });

    // icon.png is 16 points; Electron takes icon@2x.png beside it on a scaled screen.
    if (!asDesktop) {
      tray = new Tray(trayIcon(join(HERE, "icon.png")));
      tray.setToolTip("Perry Pet");
      tray.on("click", () => (wanted ? hide() : show()));
      refreshMenu();
    }

    watchHealth();
    autoUpdater.once("before-quit-for-update", () => { leaving = true; });
    // macOS and Linux say so before they end a session (Windows sends no before-quit then). One called off is a while ago.
    let endingAt = 0;
    powerMonitor.on("shutdown", () => { endingAt = Date.now(); });
    if (process.platform !== "win32") for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(signal, leave);
    // `kill -USR2 <pid>` writes the diagnostics file (logs/diagnostics.txt) without opening it, for measuring from a script.
    const writeDiagnostics = () => { try { mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 }); writeFileSync(join(LOG_DIR, "diagnostics.txt"), `${diagnostics().text}\n`, { mode: 0o600 }); } catch (error) { reportPetError("Could not write the diagnostics", error); } };
    if (process.platform !== "win32") process.on("SIGUSR2", writeDiagnostics);
    const beforeQuit = (event) => {
      // Words not yet saved are saved first (a moment at most), while Perry is still up (mayQuit stops him); then the quit goes on.
      if (!notesSaved) {
        event.preventDefault();
        void saveNotes().then(() => app.quit());
        return;
      }
      if (!leaving && Date.now() - endingAt > 60_000 && !desktop.mayQuit(() => app.quit())) {
        notesSaved = false; // Asked first, and maybe declined: a later quit saves again.
        return event.preventDefault();
      }
      app.off("before-quit", beforeQuit);
      quitting = true;
      ++loads;
      loadRequest?.abort();
      clearTimeout(loadTimer);
      clearTimeout(saveTimer);
      closeDismiss();
      watchPet();
      watchHealth();
      themeWatch?.close();
      themeWatch = null;
      try { clearHolder(HOME); } catch { /* Quitting anyway; a stale record names a process that is gone, which holderOf ignores. */ }
      desktopActions.stop();
      ipcMain.removeHandler("pet:desktop");
      ipcMain.removeHandler("pet:look");
      ipcMain.off("pet:cancel-desktop", cancelDesktop);
      ipcMain.off("pet:render-error", renderError);
      ipcMain.off("pet:voice-warm", warmVoice);
      ipcMain.removeHandler("pet:open-in-app");
      screen.off("display-added", applyMouse);
      screen.off("display-removed", restand);
      screen.off("display-metrics-changed", restand);
      powerMonitor.off("resume", applyMouse);
      powerMonitor.off("unlock-screen", applyMouse);
      process.off("SIGUSR2", writeDiagnostics);
      power?.dispose();
      power = null;
      if (recheckHold) app.off("browser-window-focus", recheckHold);
      clearTimeout(cursorTimer);
      cursorTimer = null;
      clearInterval(stallTimer);
      stallTimer = null;
      voiceModel?.dispose();
      stopNoticing?.();
      stopDuties();
      meetingPrompt.dispose();
      meetings.dispose();
      for (const keys of [listenKeys, pasteKeys, look]) keys?.dispose();
      desktop.dispose();
    };
    app.on("before-quit", beforeQuit);
    if (asDesktop) void desktop.enable({ hidden: resumed || argv.includes("--hidden") }).then(desktopUp, error => { stopDuties(); reportPetError("Could not start the desktop app", error); });
    void load();
  }).catch(fatalPetError);

  // He lives in the tray: closing his window is not quitting.
  app.on("window-all-closed", () => {});
}
