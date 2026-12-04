// What the desktop app's own screen (screen.html) may ask of it. The dashboard, in the same window, gets nothing.
const { contextBridge, ipcRenderer } = require("electron");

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
  });
}
