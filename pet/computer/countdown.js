import { BrowserWindow, globalShortcut, screen } from "electron";
import { fileURLToPath } from "node:url";

/** A separate non-activating card keeps the target app focused, even with the pet panel closed. */
export async function showCountdown(card, shown, signal) {
  signal.throwIfAborted();
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = 400;
  const panel = new BrowserWindow({
    width, height: 164, x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + 16,
    show: false, frame: false, focusable: false, resizable: false, skipTaskbar: true, acceptFirstMouse: true,
    webPreferences: { sandbox: true, contextIsolation: true, preload: fileURLToPath(new URL("./countdown.cjs", import.meta.url)) },
  });
  const page = panel.webContents;
  const { promise, resolve, reject } = Promise.withResolvers();
  const failure = new Error("Perry could not display the countdown. No desktop action was taken.");
  const unavailable = () => reject(failure);
  const cancel = () => resolve("cancel");
  const choose = (event, choice) => {
    if (event.senderFrame === page.mainFrame && ["now", "cancel", "elapsed"].includes(choice)) resolve(choice);
  };
  let escape = false;
  try {
    signal.addEventListener("abort", cancel, { once: true });
    panel.once("closed", unavailable);
    panel.once("hide", unavailable);
    page.once("render-process-gone", unavailable);
    page.ipc.on("countdown:choice", choose);
    panel.setAlwaysOnTop(true, "screen-saver");
    panel.setContentProtection(true);
    if (process.platform === "darwin") panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    const loaded = panel.loadFile(fileURLToPath(new URL("./countdown.html", import.meta.url)));
    await Promise.race([loaded, promise]);
    signal.throwIfAborted();
    escape = globalShortcut.register("Escape", cancel);
    page.send("countdown:card", { ...card, escape });
    panel.showInactive();
    if (!panel.isVisible() || !await shown()) throw failure;
    if (!panel.isDestroyed()) page.send("countdown:start");
    return await promise;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (escape) globalShortcut.unregister("Escape");
    panel.off("closed", unavailable);
    panel.off("hide", unavailable);
    if (!page.isDestroyed()) {
      page.off("render-process-gone", unavailable);
      page.ipc.off("countdown:choice", choose);
    }
    if (!panel.isDestroyed()) panel.destroy();
  }
}
