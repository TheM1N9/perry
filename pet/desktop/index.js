/**
 * The Perry desktop app: the pet's Electron process (pet/main.js), grown a
 * main window with the dashboard, a tray, and notifications for what waits on
 * the owner. Turned on by `--desktop` (`perry desktop`); the pet is then a
 * mode of it, on or off from the tray.
 *
 * `host` is what pet/main.js lends it: where things are, the pet (isOn, setOn,
 * menu), the app's own items for the menu (the Notetaker: `items`), quit, error
 * reporting, a callback for a changed connection, and `perryChanged`, told what
 * the stream read each time, which runs what the pet's page used to (pet/duties.js).
 * Everything made here is taken down by dispose().
 */

import { app, clipboard, ipcMain, Menu, nativeImage, net, Notification, shell, Tray } from "electron";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, unwatchFile, watchFile } from "node:fs";
import { join, sep } from "node:path";
import { alertTracker, needsYouCount, routes } from "./alerts.js";
import { watchPerry } from "./live.js";
import { opensAtLogin, setOpenAtLogin } from "./login.js";
import { dashboardPages } from "./pages.js";
import { reports } from "./report.js";
import { setupFlow } from "./setup.js";
import { call, checkoutOf, desktopState, healthy, launcherFile, locate, moveTo, pair, perryCommand, resolveConnection, runPerry, serverVersion, startPerry, unencrypted, unpair } from "./server.js";
import { frameOptions, mainWindow, SCREEN_FILE } from "./window.js";

/** The most notifications kept clickable; the oldest is taken down for a newer one. */
const NOTIFICATIONS_KEPT = 20;
/** How long after `perry start` returns Perry is waited for. */
const UP_WAIT_MS = 60_000;
/** A signed-out page is asked again after this: Rotate key may be mid-way, the server on the new key and the page's new cookie not yet in. */
const SIGNED_OUT_AGAIN_MS = 2000;
/** On Perry's computer, how long after its key is refused it is tried again: the server may not have restarted yet. */
const REFUSED_RETRY_MS = 30_000;
/** `perry update` pulls, installs and rebuilds: it is given this long. */
const UPDATE_TIMEOUT_MS = 30 * 60_000;
/** How often Perry's folder is looked in for the dashboard asking for a restart (restart-perry-request.json). */
const RESTART_ASKED_POLL_MS = 2000;
/** A restart asked for longer ago than this was meant for an app that wasn't open then: left alone. */
const RESTART_ASKED_TTL_MS = 2 * 60_000;
/** What the tray's chores say while they run. */
const CHORES = { stopping: "Stopping Perry…", restarting: "Restarting Perry…", updating: "Updating Perry…", checking: "Checking Perry…", logs: "Reading Perry's logs…" };

/** GNOME shows no tray icons without an AppIndicator extension; everywhere else has somewhere to put one. */
function trayAvailable() {
  if (process.platform !== "linux" || !/gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? "")) return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile("gdbus", ["call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.NameHasOwner", "org.kde.StatusNotifierWatcher"],
      { timeout: 3000 }, (error, stdout) => resolve(!error && stdout.includes("true")));
  });
}

export function createDesktop(host) {
  const { petDir, repo, home, reportError } = host;
  const state = desktopState(home);
  const icon = join(petDir, "icon@2x.png");
  const fetch = (url, options) => net.fetch(url, options);
  const launcher = launcherFile(home);
  /** The .env.local being watched: the checkout's, which an installed app learns from the launcher. */
  let envPath = null;

  let enabled = false;
  let connection = null;
  let win = null;
  /** The windows its dashboard opens, and its downloads (pages.js). */
  let pages = null;
  let tray = null;
  /** Null until known; false is window-only mode, with the menu in the window. */
  let hasTray = null;
  let watcher = null;
  let tracker = alertTracker();
  let snapshot = {};
  let status = null;
  /** Why Perry can't be reached, when the last look could tell (DNS, a sign-in page, Tailscale off). */
  let downReason = undefined;
  let atLogin = false;
  let menuShown = "";
  let screenState = null;
  let wantedRoute = "/";
  let signedIn = false;
  let loads = 0;
  let starting = null;
  /** A tray chore running on Perry's computer (CHORES): which, and how to end it. One at a time. */
  let chore = null;
  /** Which turn on of the app this is: dispose() moves it on, so work begun before then stops at its next step. */
  let life = 0;
  let shown = null;
  /** A pairing asked for and not answered yet: kept here, as the window it was asked in can close and open again. */
  let pairing = false;
  /** Setting Perry up on this computer (setup.js), once asked for: kept, as the window can close and open again meanwhile. */
  let setup = null;
  let crashTimer = null;
  let restartAskedTimer = null;
  let retryTimer = null;
  let signInTimer = null;
  /** The key was refused, so the window may be signed out once it works again. */
  let wasRefused = false;
  /** By what it is about, so a newer one replaces it; capped, so days of them do not pile up. */
  const notifications = new Map();

  const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
  const onDashboard = () => {
    const url = win?.window()?.webContents.getURL();
    return Boolean(url && connection?.base && originOf(url) === originOf(connection.base));
  };
  const currentRoute = () => {
    if (!onDashboard()) return wantedRoute;
    const url = new URL(win.window().webContents.getURL());
    return `${url.pathname}${url.search}`;
  };

  // --- The window -------------------------------------------------------------

  const showScreen = (view, extra = {}) => {
    screenState = {
      view, mode: connection.mode, address: connection.base,
      canStart: connection.mode === "local" && Boolean(perryCommand({ repo, home })),
      // Nothing to talk to yet: Perry can be set up here instead of paired with (setup.js).
      canSetUp: connection.mode === "unpaired",
      busy: view === "pair" && pairing,
      ...extra,
    };
    const window = win?.window();
    if (!window) return;
    signedIn = false;
    if (window.webContents.getURL().startsWith("file:") && !window.webContents.isLoadingMainFrame()) window.webContents.send("desktop:screen", screenState);
    // The page asks for what to show as it loads.
    else void window.loadFile(SCREEN_FILE).catch((error) => { if (error?.code !== "ERR_ABORTED" && !window.isDestroyed()) reportError("Could not show the desktop screen", error); });
  };

  /** A page of the dashboard, signed in; or the screen saying why not. The latest ask wins. */
  async function load(route) {
    wantedRoute = route;
    const ask = ++loads;
    let window = win?.window();
    if (!window) return;
    // What the pairing screen was told while the window was closed (why this computer was unpaired, the address
    // it had) still shows when the window opens.
    if (connection.mode === "unpaired") {
      if (setup && (screenState?.view === "setup" || setup.state().running)) return showScreen("setup", { setup: setup.state() });
      return showScreen("pair", screenState?.view === "pair" ? { notice: screenState.notice, address: screenState.address } : {});
    }
    const found = await locate(fetch, connection);
    if (ask !== loads || window.isDestroyed()) return;
    if (found.state === "ok" && found.base !== connection.base) return moved(found.base);
    if (found.state !== "ok") return showScreen(found.state, found.reason ? { error: found.reason } : {});
    // No title bar of its own when this Perry's dashboard makes room for the window's buttons (an older one does
    // not). Window-only, its menu is in the title bar, which keeps it.
    const own = hasTray !== false && (await serverVersion(fetch, connection.base))?.desktopFrame === 1;
    if (ask !== loads || window.isDestroyed()) return;
    const before = window;
    window = win.frame(own);
    // Made again: the window-only menu goes on the new one, and the windows and downloads its pages start are watched there.
    if (window !== before) {
      pages.watch(window);
      if (hasTray === false) setWindowMenu();
    }
    // The key goes in the fragment, which no server sees: the dashboard trades it for a session (or, on an
    // older Perry, keeps it as `perry open` has it do) and takes it out of the address. A link to a part of a
    // page keeps its anchor once the window is signed in.
    const [page, anchor] = route.split("#");
    const hash = anchor && signedIn ? anchor : `key=${encodeURIComponent(connection.key)}`;
    const url = `${connection.base}${page}#${hash}`;
    try {
      // A new fragment alone does not load the page again, and the dashboard reads the key as it loads.
      if (hash.startsWith("key=") && window.webContents.getURL().split("#")[0] === new URL(url).href.split("#")[0]) {
        await window.loadURL("about:blank");
        if (ask !== loads || window.isDestroyed()) return;
      }
      await window.loadURL(url);
      if (ask === loads) signedIn = true;
    } catch (error) {
      // ERR_ABORTED: a newer navigation. Anything else is shown by did-fail-load.
      if (error?.code === undefined) reportError("Could not load the dashboard", error);
    }
  }

  const showDock = (visible) => {
    if (process.platform !== "darwin") return;
    app.setActivationPolicy(visible ? "regular" : "accessory");
    if (visible) void app.dock?.show();
    else app.dock?.hide();
  };

  /** Show the window, on `route` if one is given; without one, whatever it shows already. */
  function open(route) {
    if (!enabled) return;
    const existing = win.window();
    const window = win.ensure();
    showDock(true);
    if (hasTray === false) setWindowMenu();
    if (existing) {
      win.reveal();
      if (process.platform === "darwin") app.focus({ steal: true });
    }
    if (!existing) {
      pages.watch(window);
      void load(route ?? "/");
    }
    else if (route && !(onDashboard() && currentRoute() === route)) void load(route);
    return window;
  }

  const onClosed = () => {
    pages?.closeAll();
    showDock(false);
    signedIn = false;
    // With no tray and no pet there would be nothing left to reach it by.
    if (hasTray === false && !host.pet.isOn()) host.quit();
  };

  // --- Perry -------------------------------------------------------------------

  const dismiss = (id) => {
    notifications.get(id)?.close();
    notifications.delete(id);
  };
  const clearNotifications = () => { for (const id of [...notifications.keys()]) dismiss(id); };

  function notify(alert) {
    if (!Notification.isSupported()) return;
    dismiss(alert.id);
    const notification = new Notification({ title: alert.title, body: alert.body, icon: process.platform === "darwin" ? undefined : icon });
    notification.on("click", () => open(alert.route));
    notification.on("failed", () => reportError("A notification could not be shown"));
    notifications.set(alert.id, notification);
    while (notifications.size > NOTIFICATIONS_KEPT) dismiss(notifications.keys().next().value);
    notification.show();
  }

  /**
   * Sign the window in again, only once the page on it is signed out and stays so: Settings' Rotate key keeps its
   * own browser signed in, and its page is never loaded again under the owner.
   */
  async function signInAgain(askedBefore = false) {
    clearTimeout(signInTimer);
    const window = win?.window();
    if (!window || !onDashboard()) return;
    const still = await window.webContents
      .executeJavaScript(`fetch("/api/session", { cache: "no-store" }).then((answer) => answer.json()).then((body) => body.unlocked === true)`)
      // An older Perry has no sessions: its page is loaded again with the key.
      .catch(() => false);
    if (still || win?.window() !== window || !onDashboard()) return;
    if (!askedBefore) {
      clearTimeout(signInTimer);
      signInTimer = setTimeout(() => void signInAgain(true), SIGNED_OUT_AGAIN_MS);
      return;
    }
    signedIn = false;
    void load(currentRoute());
  }

  function onData(next) {
    snapshot = next;
    if (wasRefused) {
      wasRefused = false;
      void signInAgain();
    }
    const { fresh, gone } = tracker(next);
    for (const id of gone) dismiss(id);
    // Looking at the window, the owner sees it there.
    if (!win?.window()?.isFocused()) for (const alert of fresh) notify(alert);
    tellHost();
    refreshMenu();
  }

  /** What the stream read, and whether it is up, for what runs with the pet's window off (pet/duties.js). */
  const tellHost = () => host.perryChanged?.({ ...snapshot, connected: status === "connected" });

  function onStatus(next, reason) {
    status = next;
    downReason = next === "down" ? reason : undefined;
    // The screen saying Perry can't be reached says why, as that changes.
    if (next === "down" && screenState?.view === "down" && !starting && screenState.error !== reason && win?.window() && !onDashboard()) {
      showScreen("down", reason ? { error: reason } : {});
    }
    // His page, if it is up on a key for the Perry that was there, goes too.
    if (next === "other") host.otherPerry();
    if (next === "connected" && screenState && ["down", "other"].includes(screenState.view) && win.window() && !onDashboard() && !starting) void load(wantedRoute);
    tellHost();
    refreshMenu();
  }

  function connect() {
    clearTimeout(retryTimer);
    watcher?.close();
    watcher = null;
    tracker = alertTracker();
    snapshot = {};
    status = null;
    clearNotifications();
    if (connection.mode !== "unpaired") {
      watcher = watchPerry({ fetch, connection, onData, onStatus, onRefused, onMoved: moved, onError: reportError });
    }
    refreshMenu();
  }

  /** Another key or server: everything starts over on it, the pet too. `reload` loads its page even if signed in. */
  function use(next, { reload = false } = {}) {
    // A `perry start` is for the Perry connected to when it was asked for: for another, it is given up.
    if (starting && (next.mode !== "local" || next.base !== connection.base)) {
      starting.abort();
      starting = null;
    }
    // A tray chore too: what follows it (connecting, starting) was for the Perry that was here.
    if (chore && (next.mode !== "local" || next.base !== connection.base)) {
      chore.abort.abort();
      chore = null;
    }
    const route = currentRoute();
    const samePlace = next.mode === connection.mode && next.base === connection.base && onDashboard();
    connection = next;
    screenState = null;
    connect();
    host.connectionChanged();
    if (!win.window()) signedIn = false;
    else if (samePlace && !reload) void signInAgain();
    else {
      signedIn = false;
      void load(route);
    }
  }

  const changed = (next) => next.mode !== connection.mode || next.base !== connection.base || next.key !== connection.key;
  const watchEnv = () => {
    const file = join(checkoutOf({ repo, home }), ".env.local");
    if (file === envPath) return;
    if (envPath) unwatchFile(envPath, readAgain);
    envPath = file;
    watchFile(envPath, { interval: 2000 }, readAgain);
  };
  /** .env.local or the launcher changed: the key was rotated, or Perry was set up or moved. */
  const readAgain = () => {
    if (!enabled) return;
    watchEnv();
    const next = resolveConnection({ repo, home });
    if (changed(next)) use(next);
  };

  /** A paired Perry answers at another of its addresses: kept as the one to try first, and everything goes on over it (E4). */
  function moved(base) {
    if (connection.mode !== "paired" || base === connection.base) return;
    moveTo(home, base);
    use(resolveConnection({ repo, home }));
  }

  /** Perry no longer takes the key. */
  function onRefused() {
    if (connection.mode === "paired") {
      const address = connection.base;
      unpair(home);
      use(resolveConnection({ repo, home }));
      if (connection.mode === "unpaired") showScreen("pair", { notice: "This computer was removed from Perry.", address });
      return;
    }
    wasRefused = true;
    const next = resolveConnection({ repo, home });
    if (changed(next)) return use(next);
    // The same key, refused: wait for .env.local to change, or for Perry to restart with it.
    watcher?.close();
    watcher = null;
    status = "down";
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, REFUSED_RETRY_MS);
    refreshMenu();
  }

  /** `inChore`: a tray chore (restart, update) starting Perry as its last step, holding the menu until it is done. */
  async function start({ inChore = false } = {}) {
    if (starting || (chore && !inChore) || connection.mode !== "local") return;
    const abort = starting = new AbortController();
    refreshMenu();
    showScreen("starting");
    const result = await startPerry({ repo, home, signal: abort.signal });
    // `perry start` returning is not quite Perry answering.
    const until = Date.now() + (result.ok ? UP_WAIT_MS : 0);
    let up = await healthy(fetch, connection.base, abort.signal);
    while (!up && !abort.signal.aborted && Date.now() < until) {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); abort.signal.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, 1000);
        abort.signal.addEventListener("abort", done, { once: true });
      });
      up = await healthy(fetch, connection.base, abort.signal);
    }
    if (abort.signal.aborted || starting !== abort) return;
    starting = null;
    refreshMenu();
    if (!up) return showScreen("down", { error: result.output || "Perry didn't start. Show logs, in Perry's menu, says why." });
    // Now, rather than when the stream's next retry comes round.
    connect();
    void load(wantedRoute);
  }

  // --- Perry's own commands, from the tray (Perry's computer only) --------------

  /**
   * One of Perry's commands, with the tray saying so meanwhile. `after` is what follows it (looking at Perry,
   * starting him again), run while the chore is still held, so Stop or Restart can't land in the middle. Null when
   * another chore is running, or it was given up (the app turned off, or the connection changed).
   */
  async function runChore(what, args, options = {}, after = (result) => result) {
    if (chore || starting || connection.mode !== "local" || !enabled) return null;
    const abort = new AbortController();
    const mine = life;
    const gone = () => abort.signal.aborted || mine !== life;
    chore = { what, abort };
    refreshMenu();
    try {
      const result = await runPerry({ repo, home, args, signal: abort.signal, ...options });
      if (gone()) return null;
      return await after(result, gone);
    } finally {
      if (chore?.abort === abort) chore = null;
      if (enabled) refreshMenu();
    }
  }

  /** `perry stop`, leaving this app (the pet's own process) running. */
  const stopPerry = () => runChore("stopping", ["stop", "--keep-pet"], {}, (result) => {
    // Now, rather than when the stream next notices.
    connect();
    if (win?.window()) showScreen("down", result.ok ? {} : { error: result.output });
    return result.ok;
  });

  /** Stop, then start, as one chore: nothing else from the menu runs between the two. */
  async function restart() {
    if (connection.mode !== "local") return;
    wantedRoute = currentRoute();
    await runChore("restarting", ["stop", "--keep-pet"], {}, async (result, gone) => {
      connect();
      if (!result.ok) {
        if (win?.window()) showScreen("down", { error: result.output });
        return;
      }
      if (!gone()) await start({ inChore: true });
    });
  }

  /**
   * The dashboard's "Restart Perry to finish updating" (convex/updates.ts restartPerry): a `perry run` older than
   * the rest of Perry can't replace itself, so this app restarts him, as its menu's Restart Perry, from outside.
   * Left for later while another chore or a start is running.
   */
  function restartIfAsked() {
    const file = join(home, "restart-perry-request.json");
    if (!enabled || connection?.mode !== "local" || chore || starting || !existsSync(file)) return;
    let at = 0;
    try { at = Number(JSON.parse(readFileSync(file, "utf8")).at) || 0; } catch { /* unreadable: dropped below, as one too old */ }
    rmSync(file, { force: true });
    if (Date.now() - at < RESTART_ASKED_TTL_MS) void restart();
  }

  /**
   * Update Perry. A Perry that updates himself (he runs in the background, and is new enough to say so) does it
   * from Settings → General → Updates, which waits until he is free and goes back if it fails. Otherwise `perry
   * update` is run here, and Perry started again on the new version, all one chore. A `perry run` older than the
   * rest of Perry (supervisorBehind) can't replace itself after the update, so it is updated that way too, which
   * restarts all of Perry; with nothing new to update to, Perry is only restarted, which finishes the last update.
   */
  async function update() {
    if (connection.mode !== "local" || chore || starting || !enabled) return;
    const mine = life;
    try {
      if (status === "connected") {
        const { value } = await call(fetch, connection, "updates:status");
        if (mine !== life) return;
        if (value?.supervisorBehind && !value.behind) {
          await restart();
          return;
        }
        if (value?.supervised && !value.supervisorBehind) {
          open("/settings/general");
          await call(fetch, connection, "updates:check").catch((error) => reportError("Could not look for an update", error));
          return;
        }
      }
    } catch {
      // An older Perry, or one that stopped answering: updated with his own command instead.
    }
    // Turned off (or off and on again) while Perry was asked: this update is not the new app's to run.
    if (mine !== life || !enabled) return;
    if (win?.window()) showScreen("starting", { notice: "Updating Perry: getting the latest version and building it." });
    await runChore("updating", ["update"], { timeoutMs: UPDATE_TIMEOUT_MS, lines: 12 }, async (result, gone) => {
      const up = await healthy(fetch, connection.base);
      if (gone()) return;
      if (!result.ok) {
        notify({ id: "update", title: "Perry didn't update", body: result.output.split("\n").at(-1) || "Show logs says why.", route: "/settings/general" });
        // `perry update` leaves Perry as he was when a step fails; he is shown as he is.
        if (up) {
          connect();
          void load(wantedRoute);
        } else if (win?.window()) showScreen("down", { error: result.output });
        return;
      }
      notify({ id: "update", title: "Perry is up to date", body: result.output.split("\n").filter(Boolean).at(-1) ?? "", route: "/settings/general" });
      if (up) {
        connect();
        void load(wantedRoute);
      } else await start({ inChore: true });
    });
  }

  /** What `perry doctor` or `perry logs` says, in a window of its own. */
  async function report(kind) {
    const doctor = kind === "doctor";
    const result = await runChore(doctor ? "checking" : "logs", doctor ? ["doctor"] : ["logs", "--no-follow"], { lines: 400, kept: 256 * 1024, timeoutMs: 120_000 });
    if (!result || !enabled) return;
    shown ??= reports({ icon });
    shown.show(kind, doctor ? (result.ok ? "Perry check: all good" : "Perry check: something needs fixing") : "Perry's logs", result.output);
  }

  /** The dashboard in the owner's own browser, signed in, as `perry open` did: the key in the fragment, which no server sees. */
  function openInBrowser() {
    if (connection.mode !== "local" || !connection.key) return;
    const base = connection.base.replace("//127.0.0.1:", "//localhost:");
    void shell.openExternal(`${base}/#key=${encodeURIComponent(connection.key)}`).catch((error) => reportError("Could not open the browser", error));
  }

  // --- The tray, or in window-only mode the window's menu ----------------------

  const togglePause = () => {
    void call(fetch, connection, "pause:set", { paused: !snapshot.paused, from: "web" }).catch((error) => reportError("Could not pause or resume Perry", error));
  };

  function loginCommand() {
    // An AppImage runs from a mount that goes when it quits, so the file itself is what opens at login. Only for
    // this app's own AppImage (APPDIR is its mount): one inherited from whatever started it is another program.
    const { APPIMAGE, APPDIR } = process.env;
    const program = APPIMAGE && APPDIR && process.execPath.startsWith(join(APPDIR, sep)) ? APPIMAGE : process.execPath;
    return [program, ...(app.isPackaged ? [] : [petDir]), "--desktop", "--hidden"];
  }

  function menuItems() {
    const connected = status === "connected";
    const count = needsYouCount(snapshot);
    const trouble = connection.mode === "unpaired" ? "Not paired yet"
      : status === "other" ? "A different Perry answers"
      : status === "down" ? (connection.mode === "paired" ? "Can't reach Perry" : "Perry isn't running")
      : null;
    // Plain HTTP across a local network: said where it stays in view (E21).
    const plain = connection.mode === "paired" && unencrypted(connection.base) ? "Not encrypted: local network (http)" : null;
    const local = connection.mode === "local";
    const free = !chore && !starting;
    const here = local ? [
      { type: "separator" },
      ...(chore ? [{ label: CHORES[chore.what], enabled: false }] : starting ? [{ label: "Starting Perry…", enabled: false }] : connected ? [{ label: "Perry is running", enabled: false }] : []),
      ...(status === "down" ? [{ label: "Start Perry", enabled: free, click: () => void start() }] : []),
      ...(connected ? [
        { label: "Restart Perry", enabled: free, click: () => void restart() },
        { label: "Stop Perry", enabled: free, click: () => void stopPerry() },
        { label: "Open in browser", click: openInBrowser },
      ] : []),
      { label: "Update Perry…", enabled: free, click: () => void update() },
      { label: "Check Perry for problems", enabled: free, click: () => void report("doctor") },
      { label: "Show logs", enabled: free, click: () => void report("logs") },
    ] : [];
    return [
      { label: "Open Perry", click: () => open() },
      { label: count ? `Needs you (${count})` : "Nothing needs you", enabled: connected, click: () => open(routes.needsYou) },
      ...(trouble ? [{ label: downReason && status === "down" ? `${trouble}: ${downReason}`.slice(0, 120) : trouble, enabled: false }] : []),
      ...(plain ? [{ label: plain, enabled: false }] : []),
      { type: "separator" },
      { label: snapshot.paused ? "Resume Perry" : "Pause Perry", enabled: connected && snapshot.paused !== undefined, click: togglePause },
      // Hold-to-talk gives the host a `talk`; until then the item says where it will be.
      { label: "Talk to Perry", enabled: Boolean(host.talk), click: () => host.talk?.() },
      ...(host.items?.() ?? []),
      { type: "separator" },
      // As the Codex app names its floating pet: an optional window of this app, which keeps working without it.
      { label: "Show pet", type: "checkbox", checked: host.pet.isOn(), click: (item) => { host.pet.setOn(item.checked); refreshMenu(); } },
      ...(host.pet.isOn() ? [{ label: "Pet", submenu: host.pet.menu() }] : []),
      { type: "separator" },
      ...here,
      { type: "separator" },
      { label: "Open at login", type: "checkbox", checked: atLogin, click: (item) => setLogin(item.checked) },
      { label: "Quit Perry", click: () => host.quit() },
    ];
  }

  function setLogin(on) {
    try {
      if (!setOpenAtLogin(on, loginCommand())) reportError("Could not change whether Perry opens at login");
    } catch (error) {
      reportError("Could not change whether Perry opens at login", error);
    }
    atLogin = opensAtLogin();
    refreshMenu();
  }

  const setWindowMenu = () => {
    const window = win.window();
    if (!window) return;
    window.setMenu(Menu.buildFromTemplate([{ label: "Perry", submenu: menuItems() }, { role: "editMenu" }, { role: "viewMenu" }]));
    window.autoHideMenuBar = false;
    window.setMenuBarVisibility(true);
  };

  /** What the menu says, to rebuild it only when that changes: rebuilding closes an open one. */
  const describe = (items) => items.map((item) => [item.label, item.type, item.checked, item.enabled, item.submenu ? describe(item.submenu) : 0]);

  function refreshMenu() {
    if (!enabled || hasTray === null) return;
    const items = menuItems();
    const count = needsYouCount(snapshot);
    const now = JSON.stringify(describe(items));
    if (now === menuShown && (tray || hasTray === false)) return;
    menuShown = now;
    if (tray) {
      tray.setContextMenu(Menu.buildFromTemplate(items));
      tray.setToolTip(count ? `Perry: ${count} need${count === 1 ? "s" : ""} you` : "Perry");
      if (process.platform === "darwin") tray.setTitle(count ? String(count) : "");
    } else setWindowMenu();
  }

  // --- What the app's own screen asks ------------------------------------------

  const fromScreen = (event) => {
    const window = win?.window();
    return Boolean(window && event.sender === window.webContents && event.senderFrame?.url.startsWith("file:"));
  };
  const handlers = {
    "desktop:screen": () => screenState,
    "desktop:retry": () => load(wantedRoute),
    "desktop:start": () => start(),
    "desktop:pair-again": () => {
      if (connection.mode !== "paired") return;
      const address = connection.base;
      unpair(home);
      use(resolveConnection({ repo, home }));
      if (connection.mode === "unpaired") showScreen("pair", { address });
    },
    "desktop:setup": () => setUp(),
    "desktop:setup-cancel": () => setup?.cancel(),
    /** Back to pairing from a setup that is not running: what it got so far stays, for next time. */
    "desktop:setup-back": () => {
      if (connection.mode !== "unpaired" || setup?.state().running) return;
      showScreen("pair");
    },
    /** A command from the setup's checklist, for the owner to paste (Linux build tools). */
    "desktop:copy": (text) => { if (typeof text === "string" && text.length <= 500) clipboard.writeText(text); },
    "desktop:pair": async (address, code) => {
      if (connection.mode !== "unpaired" || pairing || setup?.state().running) return;
      pairing = true;
      showScreen("pair");
      try {
        await pair(fetch, home, { address, code, appVersion: app.getVersion() });
      } catch (error) {
        pairing = false;
        if (enabled) showScreen("pair", { error: error instanceof Error ? error.message : "Pairing failed." });
        return;
      }
      pairing = false;
      if (!enabled) return;
      wantedRoute = "/";
      use(resolveConnection({ repo, home }));
    },
  };

  /** The commit of Perry's source this app was built from (pet/installer/build.mjs), for setup to download. */
  function sourceCommit() {
    try {
      return JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")).perrySource?.commit ?? null;
    } catch {
      // Run from a checkout: no commit, so setup takes the latest.
      return null;
    }
  }

  /** Set Perry up on this computer, or go on where it stopped. Once he runs, the launcher it wrote is how he is found. */
  async function setUp() {
    if (connection.mode !== "unpaired" || pairing) return;
    setup ??= setupFlow({
      fetch, home, commit: sourceCommit(), onError: reportError,
      onChange: (next) => { if (enabled && connection.mode === "unpaired" && (screenState?.view === "setup" || next.running)) showScreen("setup", { setup: next }); },
    });
    showScreen("setup", { setup: setup.state() });
    const ok = await setup.run();
    if (!ok || !enabled) return;
    setup.dispose();
    setup = null;
    wantedRoute = "/";
    readAgain();
    // Set up, but not found by the launcher (an unwritable home): said, rather than left on a finished checklist.
    if (connection.mode === "unpaired") showScreen("pair", { error: "Perry was set up, but this app can't find him. Quit Perry and open it again." });
  }

  // --- On and off ---------------------------------------------------------------

  /** Windows shows a toast only for an app with a Start menu shortcut naming its id (set in main.js). */
  function windowsShortcut() {
    if (process.platform !== "win32" || process.env.PERRY_HOME || app.isPackaged) return;
    try {
      const link = join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "Perry.lnk");
      shell.writeShortcutLink(link, "replace", { target: process.execPath, args: `"${petDir}" --desktop`, appUserModelId: "Perry", description: "Perry" })
        || shell.writeShortcutLink(link, "create", { target: process.execPath, args: `"${petDir}" --desktop`, appUserModelId: "Perry", description: "Perry" });
    } catch (error) {
      reportError("Could not add Perry to the Start menu", error);
    }
  }

  const onActivate = () => open();

  /** Turn the desktop app on; `hidden` (at login) leaves the window closed when there is a tray to reach it by. */
  async function enable({ hidden = false } = {}) {
    if (enabled) {
      if (!hidden) open();
      return;
    }
    enabled = true;
    life++;
    try {
      await bringUp(hidden);
    } catch (error) {
      // Left half up, the next `perry desktop` would take it for running: taken down, so that one starts over.
      dispose();
      throw error;
    }
  }

  async function bringUp(hidden) {
    connection = resolveConnection({ repo, home });
    atLogin = opensAtLogin();
    pages = dashboardPages({ base: () => connection.base, icon, onError: reportError });
    win = mainWindow({
      state, icon, base: () => connection.base, onError: reportError, onClosed,
      onLoadFailed: () => { if (connection.mode !== "unpaired") showScreen("down"); },
      onCrashed: (reason) => {
        reportError(`Desktop window renderer exited (${reason})`);
        clearTimeout(crashTimer);
        crashTimer = setTimeout(() => void load(wantedRoute), 1000);
      },
    });
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.handle(channel, (event, ...args) => fromScreen(event) ? handler(...args) ?? null : null);
    }
    app.on("activate", onActivate);
    watchEnv();
    watchFile(launcher, { interval: 2000 }, readAgain);
    restartAskedTimer = setInterval(restartIfAsked, RESTART_ASKED_POLL_MS);
    windowsShortcut();
    // macOS asks about notifications as the first one is shown: once, now, rather than at the first approval.
    if (process.platform === "darwin" && !state.read().notificationsAsked && Notification.isSupported()) {
      state.save({ notificationsAsked: true });
      notify({ id: "welcome", title: "Perry", body: "Approvals, questions and finished replies will show up here.", route: "/" });
    }
    connect();
    const available = await trayAvailable();
    if (!enabled) return;
    hasTray = available;
    if (available) {
      tray = new Tray(nativeImage.createFromPath(join(petDir, "icon.png")));
      tray.on("click", () => open());
    }
    refreshMenu();
    // Window-only, hidden would be nowhere at all.
    if (!hidden || (!available && !host.pet.isOn())) open();
  }

  function dispose() {
    if (!enabled) return;
    enabled = false;
    life++;
    ++loads;
    starting?.abort();
    starting = null;
    setup?.dispose();
    setup = null;
    chore?.abort.abort();
    chore = null;
    shown?.dispose();
    shown = null;
    clearTimeout(crashTimer);
    clearInterval(restartAskedTimer);
    restartAskedTimer = null;
    clearTimeout(retryTimer);
    clearTimeout(signInTimer);
    watcher?.close();
    watcher = null;
    clearNotifications();
    if (envPath) unwatchFile(envPath, readAgain);
    envPath = null;
    unwatchFile(launcher, readAgain);
    app.off("activate", onActivate);
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    tray?.destroy();
    tray = null;
    hasTray = null;
    menuShown = "";
    pages?.dispose();
    pages = null;
    win?.dispose();
    win = null;
  }

  return {
    enable,
    dispose,
    open,
    refreshMenu,
    enabled: () => enabled,
    /** Whether its window shows the Perry at this address. */
    serves: (base) => enabled && connection.mode !== "unpaired" && originOf(base) === originOf(connection.base),
    /**
     * `--reload`, after `perry update`: the page is loaded again, on the new build, a new key or not. With `newKey` (`perry pet reload`,
     * which Settings' Rotate key runs) it is left alone while its session works, whether this or the watch of
     * .env.local saw the key first.
     */
    reload: ({ newKey = false } = {}) => {
      if (!enabled) return;
      const next = resolveConnection({ repo, home });
      if (changed(next)) use(next, { reload: !newKey });
      else if (newKey) void signInAgain();
      else if (win.window()) void load(currentRoute());
    },
    /** For the end-to-end check (artifacts/desktop-app): what the tray offers and what is up, as the owner would see them. */
    inspect: () => ({
      menu: menuItems, notifications, window: () => win?.window(), pages: () => pages, tray: () => tray, hasTray: () => hasTray,
      status: () => status, screen: () => screenState, connection: () => ({ mode: connection.mode, base: connection.base }), frameOptions,
      setup: () => setup?.state() ?? null,
      reports: () => shown?.windows() ?? new Map(), chore: () => chore?.what ?? null,
    }),
  };
}
