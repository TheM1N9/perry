// What the desktop app's own screen (screen.html) may ask of it. The dashboard, in the same window, gets nothing
// to call: only marks on its <html> saying the window has no title bar of its own (window.js).
const { contextBridge, ipcRenderer, webFrame } = require("electron");

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("perryDesktop", {
    state: () => ipcRenderer.invoke("desktop:screen"),
    onState: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("desktop:screen", handler);
      return () => ipcRenderer.off("desktop:screen", handler);
    },
    start: () => ipcRenderer.invoke("desktop:start"),
    retry: () => ipcRenderer.invoke("desktop:retry"),
    pairAgain: () => ipcRenderer.invoke("desktop:pair-again"),
    pair: (address, code) => ipcRenderer.invoke("desktop:pair", String(address), String(code)),
    setUp: () => ipcRenderer.invoke("desktop:setup"),
    cancelSetup: () => ipcRenderer.invoke("desktop:setup-cancel"),
    leaveSetup: () => ipcRenderer.invoke("desktop:setup-back"),
    copy: (text) => ipcRenderer.invoke("desktop:copy", String(text)),
  });
}

/**
 * In the main window with no title bar (null anywhere else): `data-desktop` names the platform, so the page makes
 * room for the window's buttons and is dragged by its top bars; `data-desktop-fullscreen` while macOS hides them;
 * `--desktop-zoom` is the page's zoom, as they stay the same size at any. The window is told whether the page is
 * dark, for its caption buttons and background. All of it belongs to this page, and goes with it.
 */
const frame = /^(https?|file):$/.test(location.protocol) ? ipcRenderer.sendSync("desktop:frame") : null;
if (frame) {
  const root = () => document.documentElement;
  let zoom = 0;
  let dark = null;
  const isDark = () => root().classList.contains("dark") || (!root().classList.contains("light") && matchMedia("(prefers-color-scheme: dark)").matches);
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
    new MutationObserver(look).observe(root(), { attributes: true, attributeFilter: ["class"] });
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", look);
    // A new zoom gives the page a new width.
    addEventListener("resize", look);
  };
  ipcRenderer.on("desktop:fullscreen", (_event, on) => {
    frame.fullscreen = on === true;
    root()?.toggleAttribute("data-desktop-fullscreen", frame.fullscreen);
  });
  // Marked as the parser makes <html>, before anything of the page draws.
  if (root()) mark();
  else new MutationObserver((_records, observer) => { if (root()) { observer.disconnect(); mark(); } }).observe(document, { childList: true });
}
