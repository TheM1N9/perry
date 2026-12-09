/**
 * The Notetaker's pill (meeting-notice.js decides what it says). It rests small while notes are taken
 * and opens when it needs an answer; between states the pill changes shape while the old contents fade
 * out and the new ones fade in. Everything here is text the page sets with textContent: calendar titles
 * and errors are never markup.
 */
const $ = (selector) => document.querySelector(selector);
const pill = $("#pill");
const clip = pill.querySelector(".clip");
const closeButton = $("#close");
const live = $("#live");
const RING = 53.41;
const OPEN_AFTER_MS = 150;
const CLOSE_AFTER_MS = 600;
const PERRY = '<svg class="perry" viewBox="44 40 152 152" aria-hidden="true"><rect x="44" y="40" width="152" height="152" rx="36" fill="#12302d"/><path d="M58 152c0-46 28-70 62-70s62 24 62 70v50H58z" fill="#26b5a9"/><ellipse cx="100" cy="116" rx="13" ry="15" fill="#fff"/><ellipse cx="140" cy="116" rx="13" ry="15" fill="#fff"/><circle cx="100" cy="119" r="5.6" fill="#101214"/><circle cx="140" cy="119" r="5.6" fill="#101214"/><path d="M70 148c0-12 24-17 50-17s50 5 50 17c0 15-22 21-50 21s-50-6-50-21z" fill="#f5a13a"/><g transform="rotate(-7 120 90)"><ellipse cx="120" cy="89" rx="72" ry="11" fill="#4b3326"/><path d="M84 89c2-26 14-38 26-35 6 2 14 2 20 0 12-3 24 9 26 35z" fill="#4b3326"/></g></svg>';
const ICONS = {
  stop: '<svg viewBox="0 0 14 14" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6" fill="currentColor"/></svg>',
  menu: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 5.5 7 9l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warning: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 2.2 14.3 13H1.7z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6.6v3.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.4" r=".9" fill="currentColor"/></svg>',
  ring: `<svg class="ring" viewBox="0 0 22 22" aria-hidden="true"><circle class="track" cx="11" cy="11" r="8.5"/><circle class="left" cx="11" cy="11" r="8.5" stroke-dashoffset="0"/></svg>`,
};

let current = null;
let layer = null;
let shownKey = null;
/** The recording pill opened by the pointer resting on it. */
let opened = false;
let openTimer = 0;
let closeTimer = 0;
let ticker = 0;
let meterTimer = 0;
/** A drag of the pill, from where the pointer went down; and whether it moved far enough to be one. */
let drag = null;
let dragFrame = 0;
let dragged = false;
const DRAG_PT = 4;
/** Short one-shot timers (contents fading out), all cleared with the page. */
const pending = new Set();
const later = (fn, ms) => {
  const id = setTimeout(() => { pending.delete(id); fn(); }, ms);
  pending.add(id);
};
const send = (name) => current && window.meetingNotice.action(name, current.id);

const elapsed = (ms) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
};
const recordingRest = (card) => card?.icon === "recording";
const variantOf = (card) => card.size === "open" || (recordingRest(card) && opened) ? "open" : "rest";
const node = (tag, className, html) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (html) element.innerHTML = html;
  return element;
};
const button = (choice, className, id) => {
  const element = node("button", className);
  element.type = "button";
  element.id = id;
  element.dataset.name = choice.name;
  element.textContent = choice.label;
  element.disabled = choice.disabled === true;
  return element;
};

/** The contents for one card in one shape; fill() then puts in what changes. */
function build(card, variant) {
  const element = node("div", `layer${variant === "open" ? " tall" : ""}${card.warning ? " warning" : ""}`);
  const icon = { perry: PERRY, recording: "", spinner: "", ring: ICONS.ring, warning: ICONS.warning }[card.icon];
  if (card.icon === "perry" || card.icon === "ring") element.insertAdjacentHTML("beforeend", icon);
  else if (card.icon === "recording") element.append(node("span", "dot"));
  else if (card.icon === "spinner") element.append(node("span", "spinner"));
  else if (card.icon === "warning") element.append(node("span", "warn", ICONS.warning));
  if (variant === "rest" && recordingRest(card)) {
    const timer = node("span", "timer");
    timer.dataset.timer = "";
    element.append(timer, card.warning ? node("span", "warn", ICONS.warning) : node("span", "meter", "<span></span><span></span><span></span>"));
  } else if (variant === "rest") {
    const title = node("span", "title");
    title.id = "title";
    element.append(title);
  } else {
    const copy = node("span", "copy");
    const title = node("span", "title");
    const detail = node("span", "detail");
    title.id = "title";
    detail.id = "detail";
    copy.append(title, detail);
    element.append(copy);
  }
  if (card.secondary) element.append(button(card.secondary, "", "secondary"));
  if (card.primary) {
    if (variant === "rest" && recordingRest(card)) {
      const stop = button(card.primary, "icon small", "primary");
      stop.innerHTML = ICONS.stop;
      stop.setAttribute("aria-label", "Stop notes");
      element.append(stop);
    } else element.append(button(card.primary, recordingRest(card) ? "stop" : card.primary.name === "stop" ? "" : "primary", "primary"));
  }
  if (card.menu && variant === "open") {
    const menu = node("button", "icon", ICONS.menu);
    menu.type = "button";
    menu.id = "menu";
    menu.dataset.name = "menu";
    menu.setAttribute("aria-label", "More");
    menu.setAttribute("aria-haspopup", "menu");
    element.append(menu);
  }
  return element;
}

/** What changes within one shape: the words and button labels. The clock and countdown are tick()'s. */
function fill(element, card) {
  const title = element.querySelector(".title");
  if (title) { title.textContent = card.title; title.title = card.title; }
  const detail = element.querySelector(".detail");
  if (detail && !card.before && !recordingRest(card)) { detail.textContent = card.detail ?? ""; detail.title = card.detail ?? ""; }
  for (const [id, choice] of [["#primary", card.primary], ["#secondary", card.secondary]]) {
    const target = element.querySelector(id);
    if (!target || !choice) continue;
    target.dataset.name = choice.name;
    target.disabled = choice.disabled === true;
    if (!target.classList.contains("icon")) target.textContent = choice.label;
  }
}

function tick() {
  if (!current || !layer) return;
  const now = Date.now();
  if (current.startedAt) {
    const clock = elapsed(now - current.startedAt);
    for (const timer of layer.querySelectorAll("[data-timer]")) timer.textContent = clock;
    const detail = layer.querySelector(".detail");
    if (detail && recordingRest(current)) detail.textContent = `${clock} · ${current.detail}`;
  }
  const ring = layer.querySelector(".ring .left");
  if (current.countdown) {
    const left = current.countdown.at ? Math.max(0, current.countdown.at - now) : current.countdown.left;
    ring?.setAttribute("stroke-dashoffset", (RING * (1 - left / current.countdown.total)).toFixed(2));
    const detail = layer.querySelector(".detail");
    if (detail && current.before) detail.textContent = `${current.before} ${Math.max(1, Math.ceil(left / 1000))}s${current.countdown.at ? "" : " · paused"}`;
  } else if (current.progress !== undefined) ring?.setAttribute("stroke-dashoffset", (RING * (1 - current.progress)).toFixed(2));
  fit();
}

/** Layout width, not the painted box: the pill is still scaled while it appears (and while dragged), which would shrink the measure. */
const widthOf = (element) => Math.min(420, Math.ceil(parseFloat(getComputedStyle(element).width)));

/** The pill is as wide as what it says (up to 420pt), and follows it as the words change: 9:59 becoming 10:00, say. */
function fit() {
  if (!layer || pill.classList.contains("gone")) return;
  const width = widthOf(layer);
  if (Math.abs(width - parseFloat(pill.style.width || "0")) < 1) return;
  pill.style.width = `${width}px`;
  window.meetingNotice.shape(width, parseFloat(pill.style.height || "36"));
}

/** The three bars move only with what was heard in the last second (the recorder's level), and lie flat in silence. */
function meter() {
  const bars = layer?.querySelectorAll(".meter span") ?? [];
  const level = current?.level ?? 0;
  for (const bar of bars) bar.style.transform = `scaleY(${level > 0.04 ? Math.min(1, 0.25 + level * (0.35 + Math.random() * 0.65)).toFixed(2) : 0.25})`;
}

function clocks() {
  clearInterval(ticker);
  clearInterval(meterTimer);
  ticker = meterTimer = 0;
  if (!current) return;
  tick();
  if (current.startedAt || current.countdown?.at) ticker = setInterval(tick, 250);
  if (layer?.querySelector(".meter")) {
    meter();
    if ((current.level ?? 0) > 0.04) meterTimer = setInterval(meter, 110);
  }
}

function show(state) {
  current = state;
  if (!state) {
    pill.classList.add("gone");
    opened = false;
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    closeButton.hidden = true;
    clocks();
    return;
  }
  const variant = variantOf(state);
  // A new shape (another icon, a warning, other buttons) is built afresh and morphed to; the same one only has its words changed.
  const key = [state.id, variant, state.icon, Boolean(state.warning), state.primary?.name, state.secondary?.name, Boolean(state.menu)].join("|");
  const appearing = pill.classList.contains("gone");
  if (key === shownKey && layer && !appearing) { fill(layer, state); fit(); }
  else {
    const old = layer;
    const next = build(state, variant);
    fill(next, state);
    next.classList.add("in");
    clip.append(next);
    // The clock and countdown are in place before the width is taken.
    layer = next;
    tick();
    const width = widthOf(next);
    const height = variant === "open" ? 56 : 36;
    const sameSize = Math.abs(pill.offsetWidth - width) < 2 && pill.offsetHeight === height;
    if (appearing) pill.classList.add("instant");
    pill.style.width = `${width}px`;
    pill.style.height = `${height}px`;
    pill.classList.toggle("tall", height === 56);
    window.meetingNotice.shape(width, height);
    if (old) {
      // Leaving contents keep no ids or focus, so nothing (a click, a check) reaches them while they fade.
      old.inert = true;
      for (const element of old.querySelectorAll("[id]")) element.removeAttribute("id");
      if (appearing) old.remove();
      else {
        old.classList.add("out");
        later(() => old.remove(), 120);
      }
    }
    if (appearing) {
      void pill.offsetWidth;
      pill.classList.remove("instant", "gone");
      next.classList.remove("in");
    } else later(() => next.classList.remove("in"), sameSize ? 0 : 120);
    layer = next;
    shownKey = key;
    live.textContent = [state.title, state.detail].filter(Boolean).join(". ");
  }
  closeButton.hidden = !state.closable;
  pill.setAttribute("aria-label", state.label ?? state.title);
  clocks();
}

const off = window.meetingNotice.onState(show);
clip.addEventListener("click", (event) => {
  const target = event.target.closest("button[data-name]");
  if (target && !target.disabled) send(target.dataset.name);
});
closeButton.onclick = () => send("dismiss");
// Clicking the pill itself: "Notes ready" opens them; the recording opens its live notes.
pill.addEventListener("click", (event) => {
  if (dragged) { dragged = false; return; }
  if (!current || event.target.closest("button")) return;
  if (current.body) send(current.body);
  else if (recordingRest(current)) send("view");
});
// Resting the pointer on the pill pauses whatever it is counting down, and lets the window take clicks.
// On the recording pill, resting a moment opens it to show the meeting; passing over on the way to the menu bar does not.
pill.addEventListener("mouseenter", () => {
  clearTimeout(closeTimer);
  send("hover");
  if (recordingRest(current) && !opened) openTimer = setTimeout(() => { opened = true; if (current) show(current); }, OPEN_AFTER_MS);
});
pill.addEventListener("mouseleave", () => {
  clearTimeout(openTimer);
  send("leave");
  if (opened) closeTimer = setTimeout(() => { opened = false; if (current) show(current); }, CLOSE_AFTER_MS);
});
// The pill can be dragged anywhere by any part that is not a button; the window follows the pointer.
pill.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || event.target.closest("button") || !current) return;
  drag = { id: event.pointerId, x: event.screenX, y: event.screenY, moving: false, dx: 0, dy: 0 };
  dragged = false;
  try { pill.setPointerCapture(event.pointerId); } catch { /* a pointer the page cannot hold still drags while over the pill */ }
});
const sendDrag = () => {
  dragFrame = 0;
  if (drag?.moving) window.meetingNotice.move("drag", drag.dx, drag.dy);
};
pill.addEventListener("pointermove", (event) => {
  if (!drag || event.pointerId !== drag.id) return;
  drag.dx = event.screenX - drag.x;
  drag.dy = event.screenY - drag.y;
  if (!drag.moving && Math.hypot(drag.dx, drag.dy) < DRAG_PT) return;
  if (!drag.moving) {
    drag.moving = true;
    clearTimeout(openTimer);
    pill.classList.add("dragging");
    window.meetingNotice.move("start", 0, 0);
  }
  if (!dragFrame) dragFrame = requestAnimationFrame(sendDrag);
});
const endDrag = (event) => {
  if (!drag || event.pointerId !== drag.id) return;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  if (drag.moving) {
    // The click that ends a drag is not a click on the pill.
    dragged = true;
    later(() => { dragged = false; }, 0);
    window.meetingNotice.move("end", event.screenX - drag.x, event.screenY - drag.y);
  }
  pill.classList.remove("dragging");
  drag = null;
};
pill.addEventListener("pointerup", endDrag);
pill.addEventListener("pointercancel", endDrag);
document.onkeydown = (event) => { if (event.key === "Escape" && current?.closable) send("dismiss"); };
window.addEventListener("pagehide", () => {
  off();
  clearInterval(ticker);
  clearInterval(meterTimer);
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  cancelAnimationFrame(dragFrame);
  for (const id of pending) clearTimeout(id);
  pending.clear();
}, { once: true });
