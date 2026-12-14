// What the desktop app's own screen (screen.html) may ask of it. The local Mac dashboard can also
// open a native chooser for bookmarks and history. The main process validates the caller and the chosen file.
const { contextBridge, ipcRenderer, webFrame } = require("electron");

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("perryDesktop", {
    state: () => ipcRenderer.invoke("desktop:screen"),
    onState: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("desktop:screen", handler);
      return () => ipcRenderer.off("desktop:screen", handler);
    },
    retry: () => ipcRenderer.invoke("desktop:retry"),
    pairAgain: () => ipcRenderer.invoke("desktop:pair-again"),
    pair: (address, code) => ipcRenderer.invoke("desktop:pair", String(address), String(code)),
    // `route`: "/settings/devices" for Moving to a new computer? (the dashboard opens there once Perry is set up); else the first page.
    setUp: (route) => ipcRenderer.invoke("desktop:setup", typeof route === "string" ? route : undefined),
    cancelSetup: () => ipcRenderer.invoke("desktop:setup-cancel"),
    leaveSetup: () => ipcRenderer.invoke("desktop:setup-back"),
    copy: (text) => ipcRenderer.invoke("desktop:copy", String(text)),
    // Permissions (permissions.js): each row's status ({ platform, rows: [{ id, status, restart? }] }); asking for one, with
    // `on` for the two switches (login, wake), answering { opened, rows }; and that one's page in the system's Settings.
    permissions: () => ipcRenderer.invoke("desktop:permissions"),
    askPermission: (id, on) => ipcRenderer.invoke("desktop:permission-ask", String(id), typeof on === "boolean" ? on : undefined),
    openPermissionSettings: (id) => ipcRenderer.invoke("desktop:permission-open", String(id)),
    // The Permissions step is showing while setup runs: the dashboard waits for the owner's Continue.
    setupHold: (on) => ipcRenderer.invoke("desktop:setup-hold", on === true),
    // An extra computer: about to pair (true) or not after all; its role; the devices of Perry's for the last step; and done.
    joinBegin: (on) => ipcRenderer.invoke("desktop:join-begin", on !== false),
    setRoles: (roles) => ipcRenderer.invoke("desktop:roles", { pet: roles?.pet === true }),
    devices: () => ipcRenderer.invoke("desktop:devices"),
    finish: () => ipcRenderer.invoke("desktop:finish"),
  });
}

const root = () => document.documentElement;
/** `mark` runs as the parser makes <html>, before anything of the page draws. */
const whenRoot = (mark) => {
  if (root()) mark();
  else new MutationObserver((_records, observer) => { if (root()) { observer.disconnect(); mark(); } }).observe(document, { childList: true });
};

/**
 * In the main window with no title bar (null anywhere else): `data-desktop` names the platform, so the page makes
 * room for the window's buttons and is dragged by its top bars; `data-desktop-fullscreen` while macOS hides them;
 * `--desktop-zoom` is the page's zoom, as they stay the same size at any. The window is told whether the page is
 * dark, for its caption buttons and background. All of it belongs to this page, and goes with it.
 */
const frame = /^(https?|file):$/.test(location.protocol) ? ipcRenderer.sendSync("desktop:frame") : null;
if (frame) {
  let zoom = 0;
  let dark = null;
  // The app's own screen is a sunlit scene, light in either theme, but for the skeleton of the dashboard it stands in for.
  const scene = location.protocol === "file:";
  const isDark = () => (!scene || root().dataset.scene === "skeleton") && (root().classList.contains("dark") || (!root().classList.contains("light") && matchMedia("(prefers-color-scheme: dark)").matches));
  const look = () => {
    const nowZoom = webFrame.getZoomFactor();
    const nowDark = isDark();
    if (nowZoom === zoom && nowDark === dark) return;
    if (nowZoom !== zoom) root().style.setProperty("--desktop-zoom", String(nowZoom));
    zoom = nowZoom;
    dark = nowDark;
    ipcRenderer.send("desktop:look", dark);
  };
  const mark = () => {
    root().dataset.desktop = frame.name;
    root().toggleAttribute("data-desktop-fullscreen", frame.fullscreen);
    look();
    // The dashboard's theme is a class on <html> (next-themes); the app's own screen follows the system's.
    new MutationObserver(look).observe(root(), { attributes: true, attributeFilter: ["class", "data-scene"] });
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", look);
    // A new zoom gives the page a new width.
    addEventListener("resize", look);
  };
  ipcRenderer.on("desktop:fullscreen", (_event, on) => {
    frame.fullscreen = on === true;
    root()?.toggleAttribute("data-desktop-fullscreen", frame.fullscreen);
  });
  whenRoot(mark);
}

/**
 * Back and forward, as T3 Code's app has them, in every window of the app that shows Perry's pages (the main one and
 * those it opens; not the app's own screen, the pet or the meeting pill, which have other preloads). The page's own
 * history (the Navigation API) says where it can go: only its own pages, so never back to the app's screen or the
 * blank page the app loads between two of Perry's. `data-desktop-app` on <html> shows the dashboard's buttons
 * (HistoryButtons in components/dashboard/history-buttons.tsx), which go the same way. The keys: ⌘[ and ⌘], and
 * ⌘← and ⌘→, on a Mac; Alt+← and Alt+→ on Windows and Linux; the arrows not while typing, where they move the caret.
 * The mouse's side buttons are heard here, where Chromium would otherwise go back through the window's whole history
 * (to the app's screen too). The window passes on `app-command` (Windows, Linux: those buttons again, or a keyboard's
 * Back key) and a Mac's `swipe` (historyGestures in window.js); a press heard both ways goes one step.
 * Everything here belongs to this page, and goes with it.
 */
if (/^https?:$/.test(location.protocol)) {
  const mac = process.platform === "darwin";
  const SAME_PRESS_MS = 600;
  const go = (direction) => {
    const history = window.navigation;
    if (!history || !(direction === "back" ? history.canGoBack : history.canGoForward)) return false;
    const { committed, finished } = direction === "back" ? history.back() : history.forward();
    // Given up for a newer navigation: nothing to say.
    committed.catch(() => {});
    finished.catch(() => {});
    return true;
  };
  const typing = (target) => Boolean(target?.isContentEditable || target?.closest?.("input, textarea, select, [role='textbox']"));
  const keyDirection = (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.ctrlKey) return null;
    const arrow = event.key === "ArrowLeft" ? "back" : event.key === "ArrowRight" ? "forward" : null;
    if (mac) {
      if (!event.metaKey || event.altKey) return null;
      if (event.key === "[") return "back";
      if (event.key === "]") return "forward";
    } else if (!event.altKey || event.metaKey) return null;
    return arrow && !typing(event.target) ? arrow : null;
  };
  addEventListener("keydown", (event) => {
    const direction = keyDirection(event);
    if (direction && go(direction)) event.preventDefault();
  });
  /**
   * The last step from the mouse, heard by the page (`button`) or from the window (`window`): a side button can come
   * both ways, in either order, and is one step.
   */
  let last = { from: null, direction: null, at: -Infinity };
  const fromMouse = (from, direction) => {
    const now = performance.now();
    if (from !== last.from && direction === last.direction && now - last.at < SAME_PRESS_MS) {
      last = { from: null, direction: null, at: -Infinity };
      return;
    }
    last = { from, direction, at: now };
    go(direction);
  };
  // Buttons 3 and 4 are the mouse's back and forward.
  addEventListener("mouseup", (event) => {
    if (event.button !== 3 && event.button !== 4) return;
    event.preventDefault();
    fromMouse("button", event.button === 3 ? "back" : "forward");
  });
  ipcRenderer.on("desktop:history", (_event, direction) => {
    if (direction === "back" || direction === "forward") fromMouse("window", direction);
  });
  // The unlocked dashboard handles deep links in place. Older dashboards
  // can follow a sidebar link, or load the page in this signed-in window.
  ipcRenderer.on("desktop:navigate", (_event, route) => {
    if (typeof route !== "string" || !/^\/(?![/\\])/.test(route)) return;
    const target = new URL(route, location.href);
    if (target.origin !== location.origin) return;
    if (!window.dispatchEvent(new CustomEvent("perry:navigate", { detail: route, cancelable: true }))) return;
    const link = [...document.querySelectorAll("a[href]")].find((a) => a.getAttribute("href") === route);
    if (link) link.click();
    else ipcRenderer.send("desktop:load-route", route);
  });
  /**
   * A Mac's two-finger swipe (System Settings → Trackpad → More Gestures → Swipe between pages: "Scroll left or right with
   * two fingers"). Electron has no event for it (`swipe` is the three-finger one), so it is read here, as the page sees
   * it: a run of wheel events, a quarter of a second apart at most, that mostly go sideways. The page goes back when its
   * content is dragged to the right (as Safari does, whichever way the trackpad scrolls) and forward to the left, once
   * per run, so its tail of momentum does nothing. Not when the page took the wheel itself (the browser panel does), nor
   * when the pointer is over something that scrolls sideways: that scroll is the owner's. A run that begins in the first
   * moments of a page is the last swipe's momentum, arriving on the page it just went to: it does nothing either.
   */
  if (mac) {
    const SWIPE_PX = 120;
    const RUN_GAP_MS = 250;
    const SETTLE_MS = 600;
    const scrollsSideways = (target) => {
      if (target instanceof Element && target.closest("input, textarea")) return true;
      for (let node = target instanceof Element ? target : null; node && node !== document.documentElement; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return true;
      }
      return false;
    };
    let run = null;
    addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.deltaMode !== 0) return;
      if (!run || event.timeStamp - run.at > RUN_GAP_MS) run = { at: event.timeStamp, x: 0, y: 0, spent: event.timeStamp < SETTLE_MS, own: scrollsSideways(event.target) };
      run.at = event.timeStamp;
      run.x += event.deltaX;
      run.y += event.deltaY;
      if (run.spent || run.own || event.defaultPrevented) return;
      if (Math.abs(run.x) > SWIPE_PX && Math.abs(run.x) > 2 * Math.abs(run.y)) {
        run.spent = true;
        go(run.x < 0 ? "back" : "forward");
      }
    }, { passive: true });
  }
  // `data-desktop-links`: this app opens perry:// links (links.js), so a sign-in in the browser can come back to it
  // (components/dashboard/screens/connectors.tsx). An older app has the first mark and not this one.
  // `data-desktop-version`: which version of the app this is, for Settings ("development" from a checkout).
  const version = ipcRenderer.sendSync("desktop:version");
  if (mac && version && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) {
    contextBridge.exposeInMainWorld("chooseBrowserPages", (browser) => {
      if (!navigator.userActivation.isActive || !["Google Chrome", "Brave", "Safari"].includes(browser)) return null;
      return ipcRenderer.invoke("desktop:choose-browser-pages", browser);
    });
  }
  whenRoot(() => {
    root().dataset.desktopApp = "";
    root().dataset.desktopLinks = "";
    if (typeof version === "string" && version) root().dataset.desktopVersion = version;
  });
}
