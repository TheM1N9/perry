import { BrowserWindow, screen } from "electron";
import { fileURLToPath } from "node:url";

// Keep Stop in exactly the same place as the pointer approaches and triggers Pause.
// Own the panel from the pet, even when its normal page is click-through or hidden.
export function controlPanel(parent, signal, resume, stop) {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = 348;
  const win = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2), y: area.y + 10, width, height: 46,
    title: "Perry desktop control", show: false, frame: false, resizable: false, minimizable: false,
    skipTaskbar: true, focusable: false, acceptFirstMouse: true, alwaysOnTop: true, backgroundColor: "#212421",
    ...(process.platform === "darwin" ? { type: "panel" } : {}),
    webPreferences: { sandbox: true, contextIsolation: true, preload: fileURLToPath(new URL("panel.cjs", import.meta.url)) },
  });
  const page = win.webContents;
  const { ipc } = page;
  const command = (_event, action) => {
    if (action === "stop") stop();
    if (action === "resume") resume();
  };
  function close() {
    signal.removeEventListener("abort", close);
    parent?.off("closed", close);
    win.off("closed", close);
    page.off("render-process-gone", close);
    ipc.off("control", command);
    if (!win.isDestroyed()) win.destroy();
    if (!signal.aborted) stop();
  }
  signal.addEventListener("abort", close, { once: true });
  // Bind lifetime only. Native child windows also follow a hidden or moving pet.
  parent?.once("closed", close);
  win.once("closed", close);
  page.once("render-process-gone", close);
  ipc.on("control", command);
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  let paused = false;
  const ready = win.loadFile(fileURLToPath(new URL("panel.html", import.meta.url))).then(() => {
    signal.throwIfAborted();
    page.send("paused", paused);
    win.showInactive();
  });
  return { ready, update(value) {
    paused = value;
    if (!win.isDestroyed() && !page.isLoading()) page.send("paused", paused);
  } };
}
