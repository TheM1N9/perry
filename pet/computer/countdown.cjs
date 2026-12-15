const { ipcRenderer } = require("electron");
const controller = new AbortController();
const { signal } = controller;
let timer;
let seconds;
function choose(choice) {
  if (signal.aborted) return;
  controller.abort();
  clearTimeout(timer);
  ipcRenderer.send("countdown:choice", choice);
}
function tick() {
  document.querySelector("output").textContent = seconds + " s";
  timer = setTimeout(() => {
    if (--seconds > 0) tick();
    else choose("elapsed");
  }, 1000);
}
function card(_event, data) {
  seconds = data.seconds;
  document.querySelector("p").textContent = data.description;
  document.querySelector("output").textContent = seconds + " s";
  if (!data.escape) document.querySelector("kbd").hidden = true;
  document.querySelector("#cancel").addEventListener("click", () => choose("cancel"), { signal });
  document.querySelector("#now").addEventListener("click", () => choose("now"), { signal });
}
function start() {
  if (!signal.aborted && seconds > 0) tick();
}
ipcRenderer.once("countdown:card", card);
ipcRenderer.once("countdown:start", start);
window.addEventListener("pagehide", () => {
  controller.abort();
  clearTimeout(timer);
  ipcRenderer.off("countdown:card", card);
  ipcRenderer.off("countdown:start", start);
}, { once: true });
