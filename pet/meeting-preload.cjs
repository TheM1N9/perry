// What the page that hears a call (meeting-page.js) may ask of its window, and nothing more.
const { contextBridge, ipcRenderer } = require("electron");

const flag = (name) => process.argv.find((arg) => arg.startsWith(`--perry-${name}=`))?.split("=")[1];

contextBridge.exposeInMainWorld("perryMeeting", {
  /** Whether this computer can hear what it plays (Windows and a Mac; on Linux Electron cannot). */
  loopback: flag("loopback") === "1",
  screenAccess: flag("screen-access"),
  chunk: (chunk) => ipcRenderer.send("meeting:chunk", chunk),
  status: (status) => ipcRenderer.send("meeting:status", status),
  /** The live meter's levels, ten times a second, for the card that shows Perry is hearing. */
  level: (level) => ipcRenderer.send("meeting:level", level),
});
