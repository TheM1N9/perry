const { ipcRenderer } = require("electron");

window.addEventListener("DOMContentLoaded", () => {
  const resume = document.getElementById("resume");
  const stop = document.getElementById("stop");
  const label = document.querySelector("span");
  const update = (_event, paused) => {
    label.textContent = paused ? "Paused, you took over" : "Perry is using your computer";
    resume.hidden = !paused;
  };
  ipcRenderer.on("paused", update);
  resume.onclick = () => ipcRenderer.send("control", "resume");
  stop.onclick = () => ipcRenderer.send("control", "stop");
  window.addEventListener("pagehide", () => {
    ipcRenderer.off("paused", update);
    resume.onclick = stop.onclick = null;
  }, { once: true });
}, { once: true });
