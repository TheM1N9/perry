/**
 * The Perry desktop app: the pet's Electron process (pet/main.js), grown a
 * main window with the dashboard, a tray, notifications for what waits on
 * the owner, and hold-to-talk (talk.js). Turned on by `--desktop` (`perry desktop`); the pet is then a
 * mode of it, on or off from the tray.
 *
 * `host` is what pet/main.js lends it: where things are, the speech models and
 * the chosen microphone (for hold-to-talk), the pet (isOn, setOn, menu), the
 * app's own items for the menu (the Notetaker: `items`), quit, error
 * reporting, a callback for a changed connection, and `perryChanged`, told what
 * the stream read each time, which runs what the pet's page used to (pet/duties.js).
 * Everything made here is taken down by dispose().
 */

import { app, clipboard, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, shell, Tray } from "electron";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, sep } from "node:path";
import { alertTracker, needsYouCount, routes } from "./alerts.js";
import { watchPerry } from "./live.js";
import { opensAtLogin, setOpenAtLogin } from "./login.js";
import { dashboardPages } from "./pages.js";
import { reports } from "./report.js";
import { bundledPerry } from "./release.js";
import { oldSetupInUse, releaseMoveDue, removeOldSetup, setupFlow } from "./setup.js";
import { appUpdates } from "./updater.js";
import { call, desktopState, healthy, launcherFile, locate, moveTo, pair, perryCommand, resolveConnection, runPerry, serverVersion, settingsFile, startPerry, unencrypted, unpair } from "./server.js";
import { createTalk } from "./talk.js";
import { watchPath } from "./watch.js";
import { coverWhileLoading } from "./cover.js";
import { frameOptions, mainWindow, SCREEN_FILE, windowBackground } from "./window.js";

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
/** Idle this long, a focused window is not someone at the desk (E48): what is new is notified after all. */
const DESK_IDLE_S = 60;
/** More new things than this at once become one notification saying what they are. */
const AT_ONCE = 3;
/** A look at Perry made as the pointer comes onto the tray icon is used by an open this soon after. */
const WARM_MS = 10_000;
/** Cmd/Ctrl+1 to 6: the dashboard's places, as its sidebar lists them. */
const PLACES = [["Chats", "/chat"], ["Board", "/board"], ["To-dos", "/todos"], ["Riff", "/live"], ["Meetings", "/meetings"], ["Library", "/library"]];
/** What the tray's chores say while they run. */
const CHORES = { stopping: "Stopping Perry…", restarting: "Restarting Perry…", updating: "Updating Perry…", checking: "Checking Perry…", logs: "Reading Perry's logs…", linking: "Adding the perry command…" };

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
  /**
   * The settings being watched: a checkout's .env.local, which an installed app learns from the launcher, or a
   * prebuilt Perry's settings.env (server.js, settingsFile). Watched, not polled (watch.js).
   */
  let envPath = null;
  let envWatch = null;
  let launcherWatch = null;

  let enabled = false;
  let connection = null;
  let win = null;
  /** The windows its dashboard opens, and its downloads (pages.js). */
  let pages = null;
  let tray = null;
  /** Hold-to-talk (talk.js), while the app is on. */
  let talk = null;
  /** The app's own updates (updater.js), while it is on: null for an app with no update feed. */
  let updates = null;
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
  /**
   * Perry, set up on this computer and not running, is started as the installed app opens: at the first look only, so
   * a Perry the owner stopped stays stopped.
   */
  let startedOnOpen = false;
  /** A tray chore running on Perry's computer (CHORES): which, and how to end it. One at a time. */
  let chore = null;
  /** Which turn on of the app this is: dispose() moves it on, so work begun before then stops at its next step. */
  let life = 0;
  let shown = null;
  /** A pairing asked for and not answered yet: kept here, as the window it was asked in can close and open again. */
  let pairing = false;
  /** Setting Perry up on this computer (setup.js), once asked for: kept, as the window can close and open again meanwhile. */
  let setup = null;
  /** Whether the move onto the carried release (setup.js: from the old setup, or onto a newer release) was started this launch (load). */
  let moveAsked = false;
  /** Whether what a move left behind was looked for this launch (load): once, and only with no move due. */
  let tidied = false;
  let crashTimer = null;
  let retryTimer = null;
  let signInTimer = null;
  /** The key was refused, so the window may be signed out once it works again. */
  let wasRefused = false;
  /** By what it is about, so a newer one replaces it; capped, so days of them do not pile up. */
  const notifications = new Map();
  /** Approvals being sent from a notification, by what they approve: a second press waits for the first. Emptied as each ends. */
  const acting = new Set();
  /** Notifications whose typed reply is on its way, each its own (a newer one for the same chat is another). Emptied as each ends. */
  const replying = new Set();
  /** A look at Perry begun as the pointer came onto the tray icon (WARM_MS), for the open that may follow. */
  let warm = null;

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
  /** Takes the skeleton laid over the loading dashboard off (cover.js). */
  let uncover = null;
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
    // Setup's settings, once written, make this Perry's own: its checklist stays up until it is done.
    if (setup?.state().running) return showScreen("setup", { setup: setup.state() });
    // What this app's setup left before it carried Perry (his source, on Bun), or an older release than the one it
    // carries now, moves onto that release, his data, settings and engines kept: on the first look of each launch,
    // rather than started as he was.
    if (!setup && !moveAsked && !chore && !starting && connection.mode === "local" && movable()) {
      moveAsked = true;
      return void setUp();
    }
    // Moved before, what a removal then couldn't take (a file held on Windows) goes now.
    if (!setup && !tidied && app.isPackaged && bundledPerry({ packaged: true }) && !movable()) {
      tidied = true;
      void removeOldSetup(home);
    }
    const fresh = warm && warm.connection === connection && Date.now() - warm.at < WARM_MS ? warm.found : null;
    warm = null;
    const found = await (fresh ?? locate(fetch, connection));
    if (ask !== loads || window.isDestroyed()) return;
    if (found.state === "ok" && found.base !== connection.base) return moved(found.base);
    // Installed, the app is how Perry is used: one that isn't running is started, rather than asked about.
    const firstLook = !startedOnOpen;
    startedOnOpen = true;
    if (firstLook && found.state === "down" && connection.mode === "local" && app.isPackaged && !starting && !chore && perryCommand({ repo, home })) return start();
    if (found.state !== "ok") return showScreen(found.state, found.reason ? { reason: found.reason } : {});
    // No title bar of its own when this Perry's dashboard makes room for the window's buttons (an older one does
    // not). Window-only, its menu is in the title bar, which keeps it.
    const own = hasTray !== false && (await serverVersion(fetch, connection.base))?.desktopFrame === 1;
    if (ask !== loads || window.isDestroyed()) return;
    const before = window;
    window = win.frame(own);
    // Made again: the window-only menu goes on the new one, and the windows and downloads its pages start are watched there.
    if (window !== before) {
      pages.watch(window);
      watchRoute(window);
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
      // The dashboard is empty until it has signed in and read its first data: the skeleton stays over it till then.
      uncover?.();
      uncover = coverWhileLoading(window, SCREEN_FILE, windowBackground());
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
      watchRoute(window);
      // Shown at once, shaped like the dashboard, while Perry is looked for: never a blank window, nor one that
      // appears only seconds later.
      if (connection.mode !== "unpaired") showScreen("loading");
      // Where it was left, unless asked for somewhere.
      void load(route ?? savedRoute());
    }
    else if (route && !(onDashboard() && currentRoute() === route)) void go(route);
    return window;
  }

  /** The page the window was last on, kept for the next time it opens (desktop.json). Only a dashboard path. */
  const savedRoute = () => {
    const route = state.read().route;
    return typeof route === "string" && route.startsWith("/") && !route.startsWith("//") && !route.startsWith("/pet") ? route : "/";
  };
  /** The keys of the app's menu, on Windows and Linux, where its bar is hidden (see appMenu). */
  const onKey = (event, input) => {
    if (process.platform === "darwin" || input.type !== "keyDown" || !input.control || input.alt || input.meta || input.shift) return;
    const key = String(input.key).toLowerCase();
    const place = /^[1-9]$/.test(key) ? PLACES[Number(key) - 1] : null;
    const action = key === "n" ? () => go("/chat") : key === "," ? () => go("/settings") : key === "w" ? () => win?.window()?.close()
      : key === "q" && hasTray !== false ? () => host.quit() : place ? () => go(place[1]) : null;
    if (!action) return;
    event.preventDefault();
    void action();
  };
  const watchRoute = (window) => {
    window.webContents.on("before-input-event", onKey);
    const keep = () => {
      if (win?.window() !== window || !onDashboard()) return;
      const route = currentRoute();
      if (route === state.read().route) return;
      try {
        state.save({ route });
      } catch (error) {
        onErrorOnce("Could not save the window's page", error);
      }
    };
    window.webContents.on("did-navigate", keep);
    window.webContents.on("did-navigate-in-page", keep);
  };
  let errorSaid = false;
  const onErrorOnce = (what, error) => {
    if (errorSaid) return;
    errorSaid = true;
    reportError(what, error);
  };

  /**
   * To a page of the dashboard as its own links go, without loading it all again: through the sidebar's link to
   * it where there is one. Otherwise (or on the app's own screen) it is loaded.
   */
  async function go(route) {
    // No window yet: it opens on that page, with one look for Perry (the tray hover's, when there was one).
    const existing = win?.window();
    const window = open(existing ? undefined : route);
    if (!window || !existing) return;
    if (onDashboard() && signedIn) {
      const followed = await window.webContents.executeJavaScript(`(() => {
        const link = [...document.querySelectorAll("a[href]")].find((a) => a.getAttribute("href") === ${JSON.stringify(route)});
        if (!link) return false;
        link.click();
        return true;
      })()`).catch(() => false);
      if (followed) return;
    }
    void load(route);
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

  /** Typing a reply in the notification itself is macOS's and Windows'. */
  const canReply = process.platform === "darwin" || process.platform === "win32";

  function notify(alert) {
    if (!Notification.isSupported()) return;
    dismiss(alert.id);
    const reply = Boolean(alert.reply) && canReply;
    const notification = new Notification({
      title: alert.title, body: alert.body, icon: process.platform === "darwin" ? undefined : icon, silent: alert.silent === true,
      // Approvals with approvals, replies with replies, in Notification Center and Action Center.
      ...(alert.group ? { groupId: `perry-${alert.group}` } : {}),
      ...(alert.approve ? { actions: [{ type: "button", text: "Approve" }] } : {}),
      ...(reply ? { hasReply: true, replyPlaceholder: "Reply to Perry" } : {}),
    });
    notification.on("click", () => open(alert.route));
    if (alert.approve) notification.on("action", (details, index) => { if ((details?.actionIndex ?? index) === 0) void approveFrom(alert); });
    if (reply) notification.on("reply", (details, text) => void replyFrom(alert, details?.reply ?? text, notification));
    notification.on("failed", () => reportError("A notification could not be shown"));
    notifications.set(alert.id, notification);
    while (notifications.size > NOTIFICATIONS_KEPT) dismiss(notifications.keys().next().value);
    notification.show();
  }

  /**
   * Approve from the notification. Pressed twice, or already answered on the phone or in the dashboard, it is
   * one approval: the server settles each once (approvals:decide), and a press while one is on its way waits.
   */
  async function approveFrom(alert) {
    if (acting.has(alert.id) || connection.mode === "unpaired") return;
    acting.add(alert.id);
    const mine = life;
    try {
      const { value } = await call(fetch, connection, "approvals:decide", { id: alert.approve, approved: true });
      if (mine !== life) return;
      dismiss(alert.id);
      // A quiet "done", as the end of what was asked; nothing when someone else had answered it.
      if (value) notify({ id: `done:${alert.id}`, title: "Approved", body: alert.body, route: alert.route, group: alert.group, silent: true });
    } catch {
      if (mine === life) notify({ id: alert.id, title: "Couldn't approve that", body: "Open Perry to approve it there.", route: alert.route, group: alert.group });
    } finally {
      acting.delete(alert.id);
    }
  }

  /** A reply typed into the notification, sent to its chat once: the same request id however often it arrives. */
  async function replyFrom(alert, text, shown) {
    const words = String(text ?? "").trim();
    // Per notification: a newer one for the same chat takes its own reply while this one's is on its way.
    if (!words || replying.has(shown) || connection.mode === "unpaired") return;
    replying.add(shown);
    const mine = life;
    try {
      await call(fetch, connection, "dashboard:sendChat", { id: alert.reply, text: words, requestId: `desktop-notification:${alert.id}:${alert.at ?? 0}`.slice(0, 128) });
      // Only the notification replied to: a newer one under the same id (another reply meanwhile) stays.
      if (mine === life && notifications.get(alert.id) === shown) dismiss(alert.id);
    } catch {
      // Said either way; under an id of its own when a newer notification for the chat is up, which stays.
      if (mine === life) notify({ id: notifications.get(alert.id) === shown ? alert.id : `failed:${alert.id}`, title: "Couldn't send your reply", body: "Open the chat to send it there.", route: alert.route, group: alert.group });
    } finally {
      replying.delete(shown);
    }
  }

  /** Several new at once: one notification saying what they are, rather than a stack of them. */
  function summarize(fresh) {
    const count = (group) => fresh.filter((alert) => alert.group === group).length;
    const parts = [[count("approvals"), "approval"], [count("questions"), "question"], [count("replies"), "reply"]]
      .filter(([n]) => n > 0).map(([n, word]) => `${n} ${n === 1 ? word : word === "reply" ? "replies" : `${word}s`}`);
    const waiting = count("approvals") + count("questions") > 0;
    notify({ id: "summary", title: `${fresh.length} new from Perry`, body: parts.join(", "), route: waiting ? routes.needsYou : "/chat", group: "summary" });
    // A newer summary replaces the last: it counts only what it says.
    summarized.clear();
    for (const alert of fresh) summarized.add(alert.id);
  }
  /** What the summary notification counts: it comes down once each has been answered, read or gone. */
  const summarized = new Set();

  /** Someone is at the desk: the window has the focus, and the computer was used in the last minute (E48). */
  const atDesk = () => Boolean(win?.window()?.isFocused()) && powerMonitor.getSystemIdleTime() < DESK_IDLE_S;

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
    if (next.talkHotkey) talk?.setHotkey(next.talkHotkey);
    if (wasRefused) {
      wasRefused = false;
      void signInAgain();
    }
    const { fresh, gone } = tracker(next);
    for (const id of gone) dismiss(id);
    if (summarized.size) {
      const before = summarized.size;
      for (const id of gone) summarized.delete(id);
      if (summarized.size === 0 && before > 0) dismiss("summary");
    }
    // Looking at the window, the owner sees it there; a window left with the focus while they are away is not looking.
    if (!atDesk()) {
      const at = Date.now();
      if (fresh.length > AT_ONCE) summarize(fresh);
      else for (const alert of fresh) notify({ ...alert, at });
    }
    tellHost();
    refreshMenu();
  }

  /** What the stream read, and whether it is up, for what runs with the pet's window off (pet/duties.js). */
  const tellHost = () => host.perryChanged?.({ ...snapshot, connected: status === "connected" });

  function onStatus(next, reason) {
    status = next;
    downReason = next === "down" ? reason : undefined;
    // The screen saying Perry can't be reached says why, as that changes.
    if (next === "down" && screenState?.view === "down" && !starting && screenState.reason !== reason && win?.window() && !onDashboard()) {
      showScreen("down", reason ? { reason } : {});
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
    summarized.clear();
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
    talk?.reset();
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
    const file = settingsFile({ repo, home });
    if (file === envPath) return;
    envWatch?.close();
    envPath = file;
    envWatch = watchPath(envPath, readAgain);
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
    // Not while setup runs, which starts Perry itself.
    if (starting || (chore && !inChore) || connection.mode !== "local" || setup?.state().running) return;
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
    if (!up) return showScreen("down", result.needs ? { needs: result.needs } : { reason: "Perry didn't start.", details: result.output || undefined });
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

  /** `perry stop`, leaving this app (the pet's own process) running; opening the window then leaves him stopped. */
  const stopPerry = () => setup?.state().running ? null : runChore("stopping", ["stop", "--keep-pet"], {}, (result) => {
    startedOnOpen = true;
    // Now, rather than when the stream next notices.
    connect();
    if (win?.window()) showScreen("down", result.ok ? {} : { reason: "Perry didn't stop cleanly.", details: result.output });
    return result.ok;
  });

  /** Stop, then start, as one chore: nothing else from the menu runs between the two. Not while setup runs, which
   * starts Perry itself and would leave him stopped. */
  async function restart() {
    if (connection.mode !== "local" || setup?.state().running) return;
    wantedRoute = currentRoute();
    await runChore("restarting", ["stop", "--keep-pet"], {}, async (result, gone) => {
      connect();
      if (!result.ok) {
        if (win?.window()) showScreen("down", { reason: "Perry didn't restart.", details: result.output });
        return;
      }
      if (!gone()) await start({ inChore: true });
    });
  }

  /**
   * Update Perry. A Perry that updates himself (he runs in the background, and is new enough to say so) does it
   * from Settings → General → Updates, which waits until he is free and goes back if it fails. Otherwise `perry
   * update` is run here, and Perry started again on the new version, all one chore.
   */
  async function update() {
    if (connection.mode !== "local" || chore || starting || !enabled || setup?.state().running) return;
    const mine = life;
    try {
      if (status === "connected") {
        const { value } = await call(fetch, connection, "updates:status");
        if (mine !== life) return;
        if (value?.supervised) {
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
    if (win?.window()) showScreen("updating");
    await runChore("updating", ["update"], { timeoutMs: UPDATE_TIMEOUT_MS, lines: 12 }, async (result, gone) => {
      const up = await healthy(fetch, connection.base);
      if (gone()) return;
      if (!result.ok) {
        notify({ id: "update", title: "Perry didn't update", body: result.output.split("\n").at(-1) || "Show logs says why.", route: "/settings/general" });
        // `perry update` leaves Perry as he was when a step fails; he is shown as he is.
        if (up) {
          connect();
          void load(wantedRoute);
        } else if (win?.window()) showScreen("down", result.needs ? { needs: result.needs } : { reason: "Perry didn't update, and isn't running.", details: result.output });
        return;
      }
      notify({ id: "update", title: "Perry is up to date", body: result.output.split("\n").filter(Boolean).at(-1) ?? "", route: "/settings/general" });
      if (up) {
        connect();
        void load(wantedRoute);
      } else await start({ inChore: true });
    });
  }

  /** `perry link`: the perry command in Perry's folder, on the owner's PATH, for a new terminal. */
  const addCommand = () => runChore("linking", ["link"], {}, (result) => {
    notify(result.ok
      ? { id: "command", title: "The perry command is ready", body: "Open a new terminal to use it.", route: "/" }
      : { id: "command", title: "The perry command wasn't added", body: result.output.split("\n").at(-1) || "Show logs says why.", route: "/" });
    return result.ok;
  });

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
    return [appProgram(), ...(app.isPackaged ? [] : [petDir]), "--desktop", "--hidden"];
  }

  /**
   * The app's own menu, as desktop apps have one (Jakob's law): Settings on Cmd+, , New Chat on Cmd+N, Close
   * Window on Cmd+W, the sidebar's places on Cmd+1 to 6. macOS shows it in its menu bar. On Windows and Linux the
   * window keeps its bar hidden (Alt shows it), so its keys are heard from the page instead (onKey), once.
   */
  function appMenu() {
    const mac = process.platform === "darwin";
    const keys = (accelerator) => ({ accelerator, ...(mac ? {} : { registerAccelerator: false }) });
    const settings = { label: mac ? "Settings…" : "Settings", ...keys("CmdOrCtrl+,"), click: () => void go("/settings") };
    return [
      ...(mac ? [{ label: "Perry", submenu: [
        { role: "about" }, { type: "separator" }, settings, { type: "separator" },
        { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" },
        { label: "Quit Perry", accelerator: "Cmd+Q", click: () => host.quit() },
      ] }] : []),
      // Window-only, the tray's menu is here instead.
      ...(hasTray === false ? [{ label: "Perry", submenu: menuItems() }] : []),
      { label: "File", submenu: [
        { label: "New Chat", ...keys("CmdOrCtrl+N"), click: () => void go("/chat") },
        ...(mac ? [] : [settings]),
        { type: "separator" },
        // The window the owner is in (a log, a page opened from the dashboard), else the dashboard's.
        { label: "Close Window", ...keys("CmdOrCtrl+W"), click: (_item, focused) => (focused ?? win?.window())?.close() },
        ...(mac || hasTray === false ? [] : [{ label: "Quit Perry", ...keys("CmdOrCtrl+Q"), click: () => host.quit() }]),
      ] },
      { role: "editMenu" },
      { label: "Go", submenu: [
        ...PLACES.map(([label, route], index) => ({ label, ...keys(`CmdOrCtrl+${index + 1}`), click: () => void go(route) })),
        { type: "separator" },
        { label: "Needs you", click: () => void go(routes.needsYou) },
      ] },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ];
  }
  /** The menu there was before the app's, put back when it is turned off (the pet alone keeps Electron's). */
  let menuBefore;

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
    // Setup starts Perry itself: Start, Restart, Stop and Update wait for it.
    const canRun = free && !setup?.state().running;
    const here = local ? [
      ...(chore ? [{ label: CHORES[chore.what], enabled: false }] : starting ? [{ label: "Starting Perry…", enabled: false }] : connected ? [{ label: "Perry is running", enabled: false }] : []),
      ...(status === "down" ? [{ label: "Start Perry", enabled: canRun, click: () => void start() }] : []),
      ...(connected ? [
        { label: "Restart Perry", enabled: canRun, click: () => void restart() },
        { label: "Stop Perry", enabled: canRun, click: () => void stopPerry() },
        { label: "Open in browser", click: openInBrowser },
      ] : []),
      { label: "Update Perry…", enabled: canRun, click: () => void update() },
      { label: "Check Perry for problems", enabled: free, click: () => void report("doctor") },
      { label: "Show logs", enabled: free, click: () => void report("logs") },
      // Perry's command in a terminal, for whoever wants one: setup adds it; this puts it back if it went.
      ...(existsSync(launcher) ? [] : [{ label: "Add the perry command to the terminal", enabled: free, click: () => void addCommand() }]),
    ] : [];
    // Most used first: open, what waits, a new chat; then talking, pausing and the pet; Perry's own chores; the rest.
    // A group with nothing in it (a paired computer has no Perry to run) leaves one line, not two.
    return [
      { label: "Open Perry", click: () => open() },
      { label: count ? `Needs you (${count})` : "Nothing needs you", enabled: connected, click: () => open(routes.needsYou) },
      { label: "New chat", enabled: connection.mode !== "unpaired", click: () => void go("/chat") },
      ...(trouble ? [{ label: downReason && status === "down" ? `${trouble}: ${downReason}`.slice(0, 120) : trouble, enabled: false }] : []),
      ...(plain ? [{ label: plain, enabled: false }] : []),
      { type: "separator" },
      // Hold-to-talk's own items: Talk to Perry, and while it records, send or cancel.
      ...(talk?.menu() ?? []),
      { label: snapshot.paused ? "Resume Perry" : "Pause Perry", enabled: connected && snapshot.paused !== undefined, click: togglePause },
      ...(host.items?.() ?? []),
      { type: "separator" },
      // As the Codex app names its floating pet: an optional window of this app, which keeps working without it.
      { label: "Show pet", type: "checkbox", checked: host.pet.isOn(), click: (item) => { host.pet.setOn(item.checked); refreshMenu(); } },
      ...(host.pet.isOn() ? [{ label: "Pet", submenu: host.pet.menu() }] : []),
      { type: "separator" },
      ...here,
      { type: "separator" },
      ...(updates?.menuItem() ? [updates.menuItem()] : []),
      { label: "Open at login", type: "checkbox", checked: atLogin, click: (item) => setLogin(item.checked) },
      { label: "Quit Perry", click: () => host.quit() },
    ].filter((item, index, items) => item.type !== "separator" || items[index - 1]?.type !== "separator");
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
    window.setMenu(Menu.buildFromTemplate(appMenu()));
    window.autoHideMenuBar = false;
    window.setMenuBarVisibility(true);
  };

  /** What the menu says, to rebuild it only when that changes: rebuilding closes an open one. */
  const describe = (items) => items.map((item) => [item.label, item.type, item.checked, item.enabled, item.accelerator, item.submenu ? describe(item.submenu) : 0]);

  function refreshMenu() {
    if (!enabled || hasTray === null) return;
    const items = menuItems();
    const count = needsYouCount(snapshot);
    const now = JSON.stringify(describe(items));
    if (now === menuShown && (tray || hasTray === false)) return;
    menuShown = now;
    if (tray) {
      tray.setContextMenu(Menu.buildFromTemplate(items));
      // The app's own icon, or the Notetaker's while it records (pet/main.js).
      if (host.trayIcon) tray.setImage(host.trayIcon());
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
    /**
     * Back from a setup that is not running: to pairing, or, once its settings made this Perry the one connected to,
     * to him. What it got so far stays, for next time.
     */
    "desktop:setup-back": () => {
      if (setup?.state().running) return;
      if (connection.mode === "unpaired") showScreen("pair");
      else if (connection.mode === "local") void load(wantedRoute);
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
        if (enabled) showScreen("pair", { reason: error instanceof Error ? error.message : "Pairing didn't work. Check the code and try again." });
        return;
      }
      pairing = false;
      if (!enabled) return;
      wantedRoute = "/";
      use(resolveConnection({ repo, home }));
    },
  };

  /** This app's own program, for Perry to run on as Node: an AppImage's file, not its mount, which goes when it quits. */
  function appProgram() {
    const { APPIMAGE, APPDIR } = process.env;
    return APPIMAGE && APPDIR && process.execPath.startsWith(join(APPDIR, sep)) ? APPIMAGE : process.execPath;
  }

  /**
   * Installed, with what this app's setup left before it carried Perry still in use, or an older release than the one
   * this app carries (it updated itself): a move is due.
   */
  function movable() {
    const bundled = app.isPackaged ? bundledPerry({ packaged: true }) : null;
    return bundled !== null && (oldSetupInUse(home) || releaseMoveDue(home, bundled));
  }

  /** Set Perry up on this computer, or go on where it stopped. Once he runs, the launcher it wrote is how he is found. */
  async function setUp() {
    // An unfinished setup goes on (Try again) even once its settings made this Perry the one connected to; a Perry the
    // old setup left is moved onto the carried release.
    if ((connection.mode !== "unpaired" && !setup && !movable()) || pairing) return;
    setup ??= setupFlow({
      fetch, home, onError: reportError,
      // Installed, the Perry the app carries: nothing to download. Run from a checkout, his channel's newest is.
      bundled: bundledPerry({ packaged: app.isPackaged }), execPath: appProgram(),
      onChange: (next) => {
        if (!enabled) return;
        if (screenState?.view === "setup" || next.running) showScreen("setup", { setup: next });
        // Start, Restart, Stop and Update are held while it runs (unchanged, the menu is left as it is).
        refreshMenu();
      },
    });
    showScreen("setup", { setup: setup.state() });
    const ok = await setup.run();
    if (!ok || !enabled) return;
    setup.dispose();
    setup = null;
    wantedRoute = "/";
    readAgain();
    // Found mid-way (its settings written), this Perry is already the one connected to: its dashboard, now.
    if (connection.mode !== "unpaired") void load(wantedRoute);
    // Set up, but not found by the launcher (an unwritable home): said, rather than left on a finished checklist.
    if (connection.mode === "unpaired") showScreen("pair", { reason: "Perry was set up, but this app can't find him. Quit Perry and open it again." });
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
    launcherWatch = watchPath(launcher, readAgain);
    windowsShortcut();
    // macOS asks about notifications as the first one is shown: once, now, rather than at the first approval.
    if (process.platform === "darwin" && !state.read().notificationsAsked && Notification.isSupported()) {
      state.save({ notificationsAsked: true });
      notify({ id: "welcome", title: "Perry", body: "Approvals, questions and finished replies will show up here.", route: "/" });
    }
    connect();
    talk = createTalk({
      petDir, models: host.models, state, fetch, microphone: host.microphone, reportError, onChange: refreshMenu, open,
      connection: () => connection,
      // The dashboard page on screen: what is said while it shows a chat goes into that chat.
      openRoute: () => {
        const window = win?.window();
        return window?.isVisible() && !window.isMinimized() && onDashboard() ? currentRoute() : null;
      },
    });
    updates = appUpdates({
      onError: reportError,
      onChange: ({ version, ready }) => {
        refreshMenu();
        if (ready) notify({ id: "app-update", title: `Perry ${version} is ready`, body: "It goes in when you quit Perry, or now from Perry's menu.", route: "/" });
      },
    });
    const available = await trayAvailable();
    if (!enabled) return;
    hasTray = available;
    if (available) {
      tray = new Tray(nativeImage.createFromPath(join(petDir, "icon.png")));
      tray.on("click", () => open());
      // The pointer on the icon (macOS, Windows) is often a click on its way: Perry is looked for now, so the
      // window that opens skips that wait. Only a look, and only with no window up.
      tray.on("mouse-enter", () => {
        if (win?.window() || connection.mode === "unpaired" || (warm && Date.now() - warm.at < WARM_MS)) return;
        warm = { at: Date.now(), connection, found: locate(fetch, connection).catch(() => ({ state: "down", base: connection.base })) };
      });
    }
    // With a tray, the app's menu is the application's (macOS's menu bar; Alt on the others). Window-only, it is the window's.
    menuBefore = Menu.getApplicationMenu();
    if (available) Menu.setApplicationMenu(Menu.buildFromTemplate(appMenu()));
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
    startedOnOpen = false;
    setup?.dispose();
    setup = null;
    chore?.abort.abort();
    chore = null;
    shown?.dispose();
    shown = null;
    clearTimeout(crashTimer);
    clearTimeout(retryTimer);
    clearTimeout(signInTimer);
    uncover?.();
    uncover = null;
    watcher?.close();
    watcher = null;
    clearNotifications();
    talk?.dispose();
    talk = null;
    envWatch?.close();
    envWatch = null;
    envPath = null;
    launcherWatch?.close();
    launcherWatch = null;
    updates?.dispose();
    updates = null;
    app.off("activate", onActivate);
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    tray?.destroy();
    tray = null;
    if (menuBefore !== undefined) Menu.setApplicationMenu(menuBefore);
    menuBefore = undefined;
    warm = null;
    acting.clear();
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
      /** The app's own screen as it shows `view` (artifacts/ux-desktop photographs each), and whether the owner counts as at the desk. */
      showScreen: (view, extra) => showScreen(view, extra), atDesk, appMenu,
      talk: () => talk?.inspect() ?? null,
    }),
  };
}
