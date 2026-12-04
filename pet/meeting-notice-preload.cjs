const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("meetingNotice", {
  onState(listener) {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("meeting-notice:state", handler);
    return () => ipcRenderer.off("meeting-notice:state", handler);
  },
  action: (name, id) => ipcRenderer.send("meeting-notice:action", name, id),
  /** Dragging the pill: "start", then "drag" and "end" with how far the pointer has moved on the screen. */
  move: (step, dx, dy) => ipcRenderer.send("meeting-notice:move", step, Number(dx), Number(dy)),
});
