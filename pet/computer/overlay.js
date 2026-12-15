import { BrowserWindow, screen } from "electron";
import { fileURLToPath } from "node:url";

const file = name => fileURLToPath(new URL(name, import.meta.url));

// AX and ScreenCaptureKit already use points. Windows and X11 report
// physical pixels, including on mixed-scale desktops.
export async function drawHint(rect, { kind, label, style }, signal, close, desktop = screen, Window = BrowserWindow) {
  const dip = (x, y) => process.platform === "darwin" ? { x: Math.round(x), y: Math.round(y) }
    : desktop.screenToDipPoint({ x: Math.round(x), y: Math.round(y) });
  const center = dip(rect.x + rect.width / 2, rect.y + rect.height / 2);
  const { bounds, scaleFactor } = desktop.getDisplayNearestPoint(center);
  const x = center.x - bounds.x, y = center.y - bounds.y;
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) throw new Error("That point is off screen.");
  const scale = process.platform === "darwin" ? 1 : scaleFactor;
  const win = new Window({
    ...bounds, title: "Perry hint", show: false, transparent: true, frame: false, hasShadow: false,
    focusable: false, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true,
    enableLargerThanScreen: true, ...(process.platform === "darwin" && { type: "panel" }),
    webPreferences: { sandbox: true, contextIsolation: true, preload: file("overlay.cjs") },
  });
  const page = win.webContents;
  const { ipc } = page;
  function dispose() {
    desktop.off("display-removed", close);
    desktop.off("display-metrics-changed", close);
    win.off("closed", close);
    page.off("render-process-gone", close);
    if (!win.isDestroyed()) win.destroy();
  }
  signal.addEventListener("abort", dispose, { once: true });
  desktop.on("display-removed", close);
  desktop.on("display-metrics-changed", close);
  win.once("closed", close);
  page.once("render-process-gone", close);
  win.setIgnoreMouseEvents(true, { forward: true });
  if (process.platform !== "linux") win.setContentProtection(true);
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  await win.loadFile(file("overlay.html"));
  signal.throwIfAborted();
  // macOS may constrain a frameless window to the menu bar.
  const origin = win.getContentBounds();
  await new Promise((resolve, reject) => {
    const abort = () => { ipc.off("drawn", ready); reject(signal.reason); };
    const ready = () => { signal.removeEventListener("abort", abort); resolve(); };
    signal.addEventListener("abort", abort, { once: true });
    ipc.once("drawn", ready);
    page.send("draw", { kind, label, style, x: center.x - origin.x, y: center.y - origin.y,
      width: rect.width / scale, height: rect.height / scale });
  });
  signal.throwIfAborted();
  win.showInactive();
}
