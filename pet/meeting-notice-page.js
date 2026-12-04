let current = null;
const panel = document.querySelector("main");
const $ = (selector) => document.querySelector(selector);
const send = (name) => current && window.meetingNotice.action(name, current.id);
const off = window.meetingNotice.onState((state) => {
  current = state;
  panel.hidden = !state;
  if (!state) return;
  $("h1").textContent = state.title;
  $("h1").title = state.title;
  $("#detail").textContent = state.detail;
  $("#detail").title = state.detail;
  $("#start-label").textContent = state.primary?.label ?? "";
  $("#start").disabled = state.primary?.disabled === true;
  // The waveform belongs to starting the notetaker, not to Stop, Keep going or View notes.
  $("#start svg").style.display = state.primary?.name === "start" ? "" : "none";
  $("#second").hidden = !state.secondary;
  $("#second").textContent = state.secondary?.label ?? "";
  $("#menu").hidden = !state.menu;
  $("#close").hidden = !state.closable;
  panel.dataset.recording = String(Boolean(state.recording));
  panel.dataset.warning = String(Boolean(state.warning));
  panel.dataset.hearing = state.hearing ?? "";
  $(".meter").hidden = !state.recording;
  $("#words").hidden = !state.words;
  $("#words").textContent = state.words ?? "";
  $("#words").title = state.words ?? "";
  if (!state.recording) meter(0);
});
// The live meter: the microphone's level, as bars that rise at once and fall gently, so the owner sees Perry hears them.
const bars = [...document.querySelectorAll(".meter i")];
const SHAPE = [0.55, 0.8, 1, 0.8, 0.55];
let shown = 0;
function meter(value) {
  shown = value >= shown ? value : shown * 0.6 + value * 0.4;
  bars.forEach((bar, index) => { bar.style.height = `${Math.max(12, Math.round(shown * SHAPE[index] * 100))}%`; });
}
// -60 dBFS (a quiet room) to -10 dBFS (close speech) fills the bars.
const offLevel = window.meetingNotice.onLevel((levels) => meter(Math.max(0, Math.min(1, (20 * Math.log10(Math.max(Number(levels?.mic) || 0, 1e-6)) + 60) / 50))));
$("#start").onclick = () => current?.primary && send(current.primary.name);
$("#second").onclick = () => current?.secondary && send(current.secondary.name);
$("#menu").onclick = () => send("menu");
$("#close").onclick = () => send("dismiss");
// Resting the pointer on the card pauses whatever it is counting down.
panel.addEventListener("mouseenter", () => send("hover"));
panel.addEventListener("mouseleave", () => send("leave"));
document.onkeydown = (event) => { if (event.key === "Escape" && current?.closable) send("dismiss"); };
window.addEventListener("pagehide", () => { off(); offLevel(); }, { once: true });
