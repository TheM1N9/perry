// What the talk pill (talk.html) may ask of its window: the listening page's bridge (../meeting-page.js, which it
// loads), whose levels stay here to draw the waveform, and the pill's own.
const { contextBridge, ipcRenderer } = require("electron");

if (location.protocol === "file:") {
  let meter = null;
  let sounded = false;
  contextBridge.exposeInMainWorld("perryMeeting", {
    // Only the microphone: the computer's own sound is never asked for.
    loopback: false,
    chunk: (chunk) => ipcRenderer.send("talk:chunk", chunk),
    status: (status) => ipcRenderer.send("talk:status", status),
    level: (level) => {
      const mic = Number(level?.mic) || 0;
      // Told once, at the first sound that is not digital silence: the page's own reports come only each second.
      if (!sounded && mic > 1e-7) {
        sounded = true;
        ipcRenderer.send("talk:status", { signal: { mic: 1 } });
      }
      meter?.(mic);
    },
  });
  contextBridge.exposeInMainWorld("perryTalk", {
    state: () => ipcRenderer.invoke("talk:state"),
    onState: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("talk:state", handler);
      return () => ipcRenderer.off("talk:state", handler);
    },
    onLevel: (listener) => { meter = listener; },
    act: (name) => ipcRenderer.send("talk:action", String(name)),
    size: (width, height) => ipcRenderer.send("talk:size", Number(width), Number(height)),
  });
}
