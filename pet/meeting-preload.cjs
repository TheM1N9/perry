// What the page that hears a call (meeting-page.js) may ask of its window, and nothing more.
const { contextBridge, ipcRenderer } = require("electron");

const flag = (name) => process.argv.find((arg) => arg.startsWith(`--perry-${name}=`))?.split("=")[1];

contextBridge.exposeInMainWorld("perryMeeting", {
  /**
   * How this computer's own sound is heard (listen.js loopbackMode): "display" (Windows) and "tap" (macOS 14.2+) through
   * getDisplayMedia, "monitor" (Linux) as sound the pet sends in below, or "" for not at all.
   */
  loopback: flag("loopback") ?? "",
  /** Sound the pet captured from the computer's output (Linux): float32 mono at 16 kHz. Returns what stops listening. */
  onSystemSound: (handler) => {
    const listener = (_event, samples) => handler(samples);
    ipcRenderer.on("meeting:system-pcm", listener);
    return () => ipcRenderer.off("meeting:system-pcm", listener);
  },
  chunk: (chunk) => ipcRenderer.send("meeting:chunk", chunk),
  status: (status) => ipcRenderer.send("meeting:status", status),
});
