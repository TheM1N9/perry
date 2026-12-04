const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("meetingNotice", {
  onState(listener) {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("meeting-notice:state", handler);
    return () => ipcRenderer.off("meeting-notice:state", handler);
  },
  action: (name, id) => ipcRenderer.send("meeting-notice:action", name, id),
  /** The live microphone and computer-sound levels while recording. */
  onLevel(listener) {
    const handler = (_event, levels) => listener(levels);
    ipcRenderer.on("meeting-notice:level", handler);
    return () => ipcRenderer.off("meeting-notice:level", handler);
  },
});
