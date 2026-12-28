/*
 * The desktop app's own screen (../screen.html), driven by `render(state)` from the main process (index.js, showScreen).
 *
 *   pair view     the welcome, how you are starting, and (an extra computer) finding your Perry
 *   setup view    the download checklist and a tour, then Permissions while it finishes
 *   join view     an extra computer, paired: its role, Permissions, and the devices it joined
 *   down, other, updating   plain cards in the same scene; loading and starting show the dashboard's skeleton
 *
 * Only a step's contents swap; the card, the stage and the phase bar persist. Every listener, timer, observer and
 * animation frame belongs to a scope that ends with its step, or with the page (pagehide). With no bridge (cover.js lays
 * this page over a loading dashboard) it is the skeleton and nothing else.
 */
(() => {
  "use strict";
  const bridge = window.perryDesktop;
  const BRANDS = window.PERRY_BRANDS ?? {};
  const doc = document;
  const root = doc.documentElement;
  const $ = (selector, from = doc) => from.querySelector(selector);
  const $$ = (selector, from = doc) => [...from.querySelectorAll(selector)];
  const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
  const reduced = () => reducedQuery.matches;

  /** An address as a person reads it: its host, without the scheme or port. */
  const host = (address) => { try { return new URL(address).hostname; } catch { return address ?? ""; } };

  // ------------------------------------------------------------------ scopes: what ends with a step, or with the page

  /** Listeners, timers, frames and animations that one thing started; `dispose()` ends all of them. */
  function makeScope() {
    const undo = new Set();
    const add = (fn) => { undo.add(fn); return () => { if (undo.delete(fn)) fn(); }; };
    return {
      on(target, type, fn, options) { target.addEventListener(type, fn, options); return add(() => target.removeEventListener(type, fn, options)); },
      timeout(fn, ms) {
        let off = () => {};
        const id = setTimeout(() => { undo.delete(off); fn(); }, ms);
        off = add(() => clearTimeout(id));
        return off;
      },
      interval(fn, ms) { const id = setInterval(fn, ms); return add(() => clearInterval(id)); },
      frame(fn) {
        let off = () => {};
        const id = requestAnimationFrame((time) => { undo.delete(off); fn(time); });
        off = add(() => cancelAnimationFrame(id));
        return off;
      },
      animation(animation) { return add(() => animation.cancel()); },
      add,
      dispose() { for (const fn of [...undo]) { undo.delete(fn); fn(); } },
    };
  }
  /** The page's own: ended by `pagehide`. */
  const page = makeScope();

  // ------------------------------------------------------------------ small pieces

  const I = {
    mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/>',
    screen: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    keys: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    wave: '<path d="M2 12h2M6 8v8M10 4v16M14 7v10M18 10v4"/>',
    notes: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    laptop: '<rect x="4" y="4" width="16" height="11" rx="1.5"/><path d="M2 19h20"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  };
  const ic = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${I[name]}</svg>`;
  const brand = (name, size = 19) => BRANDS[name] ? `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path fill="${BRANDS[name].color}" d="${BRANDS[name].path}"/></svg>` : "";
  /** One sticker of objects.webp (3 x 2: laptop, desktop, phone, notebook, calendar, bell), `w` wide; `scaled` follows the welcome's scale. */
  const obj = (i, w, style = "", scaled = false) => {
    const col = (i - 1) % 3;
    const row = Math.floor((i - 1) / 3);
    const size = (px) => scaled ? `calc(${px}px * var(--s))` : `${px}px`;
    return `<div class="obj" aria-hidden="true" style="width:${size(w)};height:${size(Math.round(w * .85))};background-position:${col * 50}% ${row * 100}%;${style}"></div>`;
  };
  const img = (name, style = "") => `<img class="perry-art" src="onboarding/perry-${name}.webp" alt="" draggable="false" style="${style}">`;
  const lead = (title, sub, delay = 0) => `<h1 class="serif r" id="title" style="--d:${delay}ms;--y:16px">${title}</h1><p class="sub r" id="text" style="--d:${delay + 70}ms;--y:10px;--x:0px">${sub ?? ""}</p>`;
  const foot = (primary, extra = "", back = "") => `<div class="foot r" style="--d:200ms;--y:6px;--x:0px">${back}<span class="grow"></span>${extra}${primary}</div>`;
  const backButton = (id) => `<button class="btn link" type="button" id="${id}">Back</button>`;
  const tickIcon = ic("check");

  const platformName = () => ({ darwin: "Mac", win32: "PC" })[ui.platform] ?? "computer";
  const thisComputer = () => `this ${platformName()}`;

  // ------------------------------------------------------------------ the scene: pose, bubble, phases

  const ui = {
    state: null,
    view: null,
    step: null,
    dir: 1,
    platform: null,
    /** Which way Perry is being set up here, as picked on How are you starting. */
    choice: "first",
    /** Where Permissions came from: "new" (setup running behind it) or "extra" (an extra computer). */
    permsFrom: "new",
    pairSig: "",
    held: false,
    roles: { pet: true, meetings: false },
  };
  /** The step on screen: { id, def, scope, api, el }. */
  let current = null;

  let poseNow = "";
  function setPose(name) {
    if (!name || name === poseNow) return;
    poseNow = name;
    const poser = $("#poser");
    for (const old of $$(".pose:not(.out)", poser)) {
      old.classList.add("out");
      page.timeout(() => old.remove(), 180);
    }
    const next = doc.createElement("div");
    next.className = "pose in";
    next.innerHTML = img(name);
    poser.append(next);
  }

  let bubbleOff = null;
  function say(text, delay = 0) {
    bubbleOff?.();
    const bubble = $("#bubble");
    const show = () => {
      bubble.replaceChildren(Object.assign(doc.createElement("span"), { textContent: text }));
      bubble.classList.add("on");
    };
    if (delay) bubbleOff = page.timeout(show, delay);
    else show();
  }
  function hush() {
    bubbleOff?.();
    $("#bubble").classList.remove("on");
  }

  /**
   * The path as a few named phases, not a count of screens: the current one dark, the ones ahead grey, finished ones teal
   * with a tick, an optional one labelled. The later phases of a new Perry belong to the dashboard (its welcome).
   */
  const PHASES = {
    new: [["Set up", ["start", "setup", "perms"]], ["Brain", []], ["Make it yours", [], true], ["Say hello", []]],
    extra: [["Find your Perry", ["start", "find"]], ["This computer", ["role"]], ["Permissions", ["perms"]]],
  };
  const ORDER = { new: ["welcome", "start", "setup", "perms"], extra: ["welcome", "start", "find", "role", "perms", "joined"] };
  function drawPhases(id) {
    const bar = $("#stp");
    const flow = ["find", "role", "joined"].includes(id) || (id === "start" && ui.choice === "add") || (id === "perms" && ui.permsFrom === "extra") ? "extra" : "new";
    const list = PHASES[flow];
    const order = ORDER[flow];
    const at = order.indexOf(id);
    const rows = list.map(([name, steps, optional]) => {
      const doneCount = steps.filter((step) => order.indexOf(step) < at).length;
      const here = steps.includes(id);
      const done = steps.length > 0 && doneCount === steps.length && !here || id === "joined" && steps.length > 0;
      const fraction = steps.length === 0 ? 0 : done ? 1 : (doneCount + (here ? .5 : 0)) / steps.length;
      return { name, optional, done, here, fraction };
    });
    if ($$(".seg", bar).length !== rows.length || bar.dataset.flow !== flow) {
      bar.dataset.flow = flow;
      bar.replaceChildren(...rows.map((row) => {
        const seg = doc.createElement("div");
        seg.className = "seg";
        seg.setAttribute("role", "listitem");
        seg.innerHTML = `<div class="bar"><i></i></div><div class="lab"></div>${row.optional ? '<div class="optl">Optional</div>' : ""}`;
        return seg;
      }));
    }
    $$(".seg", bar).forEach((seg, i) => {
      const row = rows[i];
      seg.className = `seg ${row.done ? "done" : row.here ? "now" : ""}`;
      seg.setAttribute("aria-current", row.here ? "step" : "false");
      $(".bar i", seg).style.transform = `scaleX(${row.fraction})`;
      const label = $(".lab", seg);
      const html = `${row.done ? tickIcon.replace('class="ic"', 'class="ic" style="width:10px;height:10px;stroke-width:3"') : ""}${esc(row.name)}`;
      if (label.dataset.k !== html) { label.dataset.k = html; label.innerHTML = html; }
    });
  }

  // ------------------------------------------------------------------ the steps

  const STEPS = {};

  /** Port of the old screen's wording: what each state of the setup says. */
  function setupWords(setup) {
    if (setup?.moving) {
      if (setup.done) return ["Perry is up to date", "Opening your dashboard…"];
      if (setup.error) return ["Updating Perry stopped", setup.error.retry === false ? "Your chats and settings are kept." : "Your chats and settings are kept. Try again."];
      return ["Updating Perry", "Your chats, settings and engines stay as they are. This takes a minute."];
    }
    if (setup?.done) return ["Perry is set up", "Opening your dashboard…"];
    if (setup?.blocked) return ["One thing Perry can't do himself", ""];
    if (setup?.error) return ["Setup stopped", ""];
    return ["Moving in…", "Everything goes in Perry's own folder. Keep going while he unpacks."];
  }
  /** The last word of a title in the accent, as every heading has one. */
  const accent = (title) => {
    const at = title.lastIndexOf(" ");
    return at < 0 ? `<i>${esc(title)}</i>` : `${esc(title.slice(0, at))} <i>${esc(title.slice(at + 1))}</i>`;
  };

  // ---- welcome: the landing page's hero, as the app's first screen

  STEPS.welcome = () => ({
    full: true,
    html: `<div class="hero-fade"></div>
    <div class="at deco" data-depth="-14" style="left:9%;top:26%"><div class="r" style="--d:520ms;--y:26px">${obj(1, 130, "rotate:-10deg", true)}</div></div>
    <div class="at deco" data-depth="-18" style="right:11%;top:25%"><div class="r" style="--d:600ms;--y:26px">${obj(5, 112, "rotate:9deg", true)}</div></div>
    <div class="at deco" data-depth="-10" style="left:15%;top:47%"><div class="r" style="--d:680ms;--y:20px">${obj(3, 70, "rotate:12deg", true)}</div></div>
    <div class="at deco" data-depth="-12" style="right:16%;top:46%"><div class="r" style="--d:740ms;--y:20px">${obj(6, 76, "rotate:-8deg", true)}</div></div>
    <div class="at deco" data-depth="22" style="left:4%;top:11%"><div class="drift" style="--t:9s"><div class="glass mini r" style="--d:820ms;--y:22px;width:calc(200px * var(--s));rotate:-6deg"><p class="t">${brand("whatsapp", 13)}Perry<span class="when">now</span></p><p style="margin-top:3px">Done. 212 files sorted, nothing deleted.</p></div></div></div>
    <div class="at deco" data-depth="26" style="left:5%;top:66%"><div class="drift" style="--t:8s;--p:-2s"><div class="note-card mini r" style="--d:880ms;--y:22px;width:calc(190px * var(--s));rotate:5deg"><p style="font-size:10.5px;font-weight:700;letter-spacing:.06em;color:var(--amber)">NEEDS YOU</p><p style="font-weight:600;margin-top:2px">Send the reply to Dana?</p><div style="display:flex;gap:5px;margin-top:8px;font-size:11.5px;font-weight:600"><span style="background:var(--ink);color:#fff;border-radius:7px;padding:3px 9px">Allow</span><span style="background:rgb(0 0 0 / .06);border-radius:7px;padding:3px 8px">Edit</span></div></div></div></div>
    <div class="at deco" data-depth="24" style="right:4%;top:12%"><div class="drift" style="--t:8.5s;--p:-1s"><span class="glass r" style="--d:940ms;--y:20px;display:inline-flex;gap:7px;align-items:center;rotate:6deg;border-radius:99px;padding:7px 12px;font-size:12px;font-weight:600">${brand("googlecalendar", 13)}Thu 14:00 · Dana</span></div></div>
    <div class="at deco" data-depth="28" style="right:5%;top:64%"><div class="drift" style="--t:9.5s;--p:-3s"><div class="meet-card mini r" style="--d:1000ms;--y:22px;width:calc(196px * var(--s));rotate:-4deg"><p class="t">${brand("googlemeet", 13)}Launch sync · notes</p><p style="margin-top:4px;line-height:1.5">☐ Sam: QA plan by Fri<br>☐ Dana: press note</p></div></div></div>
    <div style="position:absolute;left:0;right:0;top:27%;display:flex;justify-content:center">
      <div style="position:relative">
        <h1 class="wordmark r" id="title" style="--d:120ms;--y:40px;--b:12px">Perry</h1>
        <div class="at" data-depth="10" style="left:-3%;top:-88%;width:44%"><div class="r" style="--d:380ms;--y:-60px">${img("wave", "width:100%;display:block;animation:bob 5.6s ease-in-out infinite")}</div></div>
      </div>
    </div>
    <div class="hero-copy">
      <p class="tag r" id="text" style="--d:300ms">Your computer, now taking requests.</p>
      <p class="more r" style="--d:380ms">Perry lives on ${thisComputer()}, thinks with the AI plan you already have, and reaches you anywhere.</p>
      <button class="btn primary r" id="welcome-go" type="button" style="--d:460ms">Let’s set you up ${ic("arrow")}</button>
    </div>`,
    mount(el, scope) {
      const go = $("#welcome-go", el);
      scope.on(go, "click", () => enter("start", 1));
      go.focus({ preventScroll: true });
      // Everything leans toward the pointer on a spring, and settles when the pointer does. Decorative, so it follows neither
      // reduced motion nor a touch screen.
      const items = $$("[data-depth]", el).map((node) => ({ node, depth: Number(node.dataset.depth) }));
      const motion = { tx: 0, ty: 0, x: 0, y: 0, vx: 0, vy: 0, off: null };
      const step = () => {
        motion.off = null;
        // A spring toward the pointer, a little under-damped.
        motion.vx = (motion.vx + (motion.tx - motion.x) * .05) * .84;
        motion.vy = (motion.vy + (motion.ty - motion.y) * .05) * .84;
        motion.x += motion.vx;
        motion.y += motion.vy;
        for (const { node, depth } of items) node.style.transform = `translate3d(${(motion.x * depth).toFixed(2)}px, ${(motion.y * depth).toFixed(2)}px, 0)`;
        const resting = Math.abs(motion.tx - motion.x) + Math.abs(motion.ty - motion.y) + Math.abs(motion.vx) + Math.abs(motion.vy) < .002;
        if (!resting && !doc.hidden) motion.off = scope.frame(step);
      };
      const lean = (x, y) => { motion.tx = x; motion.ty = y; if (!motion.off) motion.off = scope.frame(step); };
      scope.on(doc.getElementById("app"), "pointermove", (event) => {
        if (reduced() || !finePointer.matches) return;
        lean(event.clientX / innerWidth - .5, event.clientY / innerHeight - .5);
      });
      scope.on(doc.documentElement, "pointerleave", () => lean(0, 0));
      scope.on(doc, "visibilitychange", () => { if (!doc.hidden) lean(motion.tx, motion.ty); });
    },
  });

  // ---- how are you starting

  STEPS.start = () => ({
    pose: () => ui.choice === "add" ? "detective" : "wave",
    phase: "start",
    html: lead("How are you <i>starting?</i>", "Perry lives on one computer. Your other computers and your phone connect to it.") +
      `<div class="opts">
        <button class="opt r" id="pick-first" type="button" style="--d:130ms;--y:12px" data-pick="first" aria-pressed="false">
          <div class="art">${obj(1, 104, "position:absolute;left:0")}${img("wave", "position:absolute;left:78px;bottom:0;width:84px")}</div>
          <b>This is my first Perry</b><span class="small">He’ll live on ${thisComputer()}. Chats, memory and files stay here.</span>
          <span class="pill ok">Most people</span>
        </button>
        <button class="opt r" id="pick-add" type="button" style="--d:180ms;--y:12px" data-pick="add" aria-pressed="false">
          <div class="art">${obj(2, 108, "position:absolute;left:0")}${obj(1, 76, "position:absolute;left:92px")}</div>
          <b>Add this computer to my Perry</b><span class="small">Perry already runs on another computer. Join him from here.</span>
        </button>
      </div>
      <button class="btn link moving r" id="moving" type="button" aria-expanded="false" style="--d:240ms;--y:6px;--x:0px"><u>Moving to a new computer?</u></button>
      <div class="explain" id="explain" hidden>
        <b>Bring your Perry with you.</b>
        <p class="small" style="margin-top:4px">Perry is set up here first. Then Settings › Devices opens: choose “Join with a code” under Sync. On your old computer, open the same place and choose “Show a code for another computer”. Your chats, memory and files come over; anything already on ${thisComputer()} is backed up first.</p>
        <div class="acts"><button class="btn primary sm" id="move-go" type="button">Set up and bring my Perry</button><button class="btn link sm" id="move-no" type="button">Not now</button></div>
      </div>` +
      foot('<button class="btn primary" id="start-go" type="button">Continue</button>', "", backButton("start-back")),
    mount(el, scope) {
      const mark = () => {
        for (const option of $$("[data-pick]", el)) {
          const on = option.dataset.pick === ui.choice;
          option.setAttribute("aria-pressed", String(on));
          const tick = $(".tick", option);
          if (on && !tick) option.insertAdjacentHTML("beforeend", `<span class="tick" aria-hidden="true">${tickIcon}</span>`);
          if (!on) tick?.remove();
        }
      };
      mark();
      const line = () => say(ui.choice === "add" ? "Let’s go find your Perry." : "Hi! I’m Perry. Let’s move me in.");
      for (const option of $$("[data-pick]", el)) {
        scope.on(option, "click", () => {
          if (ui.choice === option.dataset.pick) return;
          ui.choice = option.dataset.pick;
          mark();
          setPose(ui.choice === "add" ? "detective" : "wave");
          drawPhases("start");
          line();
        });
      }
      const explain = $("#explain", el);
      const moving = $("#moving", el);
      const toggle = (open) => { explain.hidden = !open; moving.setAttribute("aria-expanded", String(open)); if (open) explain.animate?.([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(.23,1,.32,1)" }); };
      scope.on(moving, "click", () => toggle(explain.hidden));
      scope.on($("#move-no", el), "click", () => toggle(false));
      // Perry is set up here first (the existing setup), then Settings → Devices opens, where Sync's "Join with a code" is.
      scope.on($("#move-go", el), "click", () => { ui.choice = "first"; void bridge.setUp("/settings/devices"); });
      scope.on($("#start-back", el), "click", () => enter("welcome", -1));
      scope.on($("#start-go", el), "click", () => {
        if (ui.choice === "add") { void bridge.joinBegin(true); enter("find", 1); }
        else void bridge.setUp();
      });
      scope.timeout(line, 650);
    },
  });

  // ---- setting up

  const TOUR = [
    ["googlemeet", "Perry takes your meeting notes", "When Zoom or Meet turns on your mic, he asks whether to take notes, then writes them up.", 5],
    ["whatsapp", "Message him from anywhere", "WhatsApp, Telegram or the phone app. The work still happens on this computer.", 3],
    ["googlecalendar", "He works while you’re away", "Schedules, watches and reminders that follow you from desk to phone.", 5],
    ["github", "You stay in charge", "Anything risky waits for your OK, on your phone or here.", 6],
  ];
  const MARK = { done: tickIcon, failed: "!", blocked: "!" };
  const MB = /([\d.]+) MB of ([\d.]+) MB/;

  STEPS.setup = () => ({
    pose: "laptop",
    phase: "setup",
    html: `<h1 class="serif r" id="title" style="--d:0ms;--y:16px"></h1><p class="sub r" id="text" style="--d:70ms;--y:10px;--x:0px"></p>
      <div class="setup-cols">
        <ol id="steps" class="r" style="--d:130ms;--y:10px" aria-label="What Perry is doing"></ol>
        <div class="tour r" id="tour" style="--d:180ms;--y:10px" aria-hidden="true"></div>
      </div>
      <div class="blocked" id="blocked" hidden>
        <p id="blocked-text"></p>
        <code id="blocked-command"></code>
        <div class="acts"><button class="btn sm" id="copy" type="button">Copy command</button><button class="btn primary sm" id="done-that" type="button">I've done it</button></div>
      </div>
      <p class="problem" id="error" role="alert" hidden></p>
      <details class="more" id="details" hidden><summary>Details</summary><pre id="details-text"></pre></details>
      <div class="foot r" style="--d:200ms;--y:6px;--x:0px">
        <button class="btn link" id="setup-back" type="button" hidden>Back</button>
        <button class="btn link" id="setup-stop" type="button" hidden>Stop</button>
        <span class="grow"></span>
        <button class="btn primary" id="setup-retry" type="button" hidden>Try again</button>
        <button class="btn primary" id="setup-go" type="button" hidden>Continue while it finishes</button>
      </div>`,
    mount(el, scope) {
      const rows = new Map();
      const list = $("#steps", el);
      const draw = (setup) => {
        if (!setup) return;
        const [title, text] = setupWords(setup);
        const heading = $("#title", el);
        if (heading.dataset.k !== title) { heading.dataset.k = title; heading.innerHTML = accent(title); }
        $("#text", el).textContent = text;
        for (const step of setup.steps) {
          let row = rows.get(step.id);
          if (!row) {
            const li = doc.createElement("li");
            li.dataset.step = step.id;
            li.innerHTML = '<span class="mark" aria-hidden="true"></span><span class="label"></span><span class="detail"></span><span class="track" hidden><i></i></span>';
            list.append(li);
            row = { li, state: null, mark: $(".mark", li), label: $(".label", li), detail: $(".detail", li), track: $(".track", li) };
            rows.set(step.id, row);
          }
          if (row.state !== step.state) {
            row.state = step.state;
            row.li.dataset.state = step.state;
            const mark = MARK[step.state] ?? "";
            if (mark.startsWith("<")) row.mark.innerHTML = mark; else row.mark.textContent = mark;
            const said = { done: "done", running: "in progress", failed: "failed", blocked: "waiting for you", todo: "to do" }[step.state];
            row.li.setAttribute("aria-label", `${step.label}: ${said}`);
          }
          if (row.label.textContent !== step.label) row.label.textContent = step.label;
          if (row.detail.textContent !== step.detail) row.detail.textContent = step.detail;
          // A download's own numbers, as a bar.
          const bytes = MB.exec(step.detail ?? "");
          row.track.hidden = !(bytes && step.state === "running");
          if (bytes) row.track.style.setProperty("--p", String(Math.min(1, Number(bytes[1]) / Number(bytes[2]))));
        }
        const blocked = $("#blocked", el);
        blocked.hidden = !setup.blocked;
        if (setup.blocked) {
          $("#blocked-text", el).textContent = setup.blocked.text;
          $("#blocked-command", el).hidden = $("#copy", el).hidden = !setup.blocked.command;
          $("#blocked-command", el).textContent = setup.blocked.command ?? "";
        }
        const problem = setup.error?.message;
        $("#error", el).hidden = !problem;
        $("#error", el).textContent = problem ?? "";
        const details = setup.error?.details;
        $("#details", el).hidden = !details;
        $("#details-text", el).textContent = details ?? "";
        $("#setup-stop", el).hidden = !setup.running;
        $("#setup-retry", el).hidden = setup.running || setup.done || Boolean(setup.blocked) || setup.error?.retry === false;
        $("#setup-back", el).hidden = setup.running || setup.done;
        // The rest can go on while it runs: Permissions, with the dashboard waiting for the owner. Not an update (nothing to ask).
        $("#setup-go", el).hidden = !setup.running || Boolean(setup.moving);
        $("#tour", el).hidden = Boolean(setup.moving) || Boolean(problem) || Boolean(setup.blocked);
      };
      draw(ui.state?.setup);
      scope.on($("#setup-retry", el), "click", () => void bridge.setUp());
      scope.on($("#done-that", el), "click", () => void bridge.setUp());
      scope.on($("#setup-stop", el), "click", () => void bridge.cancelSetup());
      scope.on($("#setup-back", el), "click", () => void bridge.leaveSetup());
      scope.on($("#setup-go", el), "click", () => { ui.permsFrom = "new"; setHold(true); enter("perms", 1); });
      scope.on($("#copy", el), "click", () => {
        const button = $("#copy", el);
        void bridge.copy($("#blocked-command", el).textContent).then(() => {
          button.textContent = "Copied";
          scope.timeout(() => { button.textContent = "Copy command"; }, 1500);
        });
      });

      // The tour: one card every 3.4 seconds, risen out of a slight blur, as the landing page swaps its own.
      const tour = $("#tour", el);
      let at = 0;
      const show = () => {
        const [name, heading, text, sticker] = TOUR[at % TOUR.length];
        const card = doc.createElement("div");
        card.className = "swap in";
        card.innerHTML = `<div class="art">${obj(sticker, 96)}<span class="brand">${brand(name)}</span></div><div class="body"><p class="kick">While you wait · ${at % TOUR.length + 1} of ${TOUR.length}</p><h3></h3><p class="small" style="margin-top:4px"></p><div class="dots">${TOUR.map((_, i) => `<i class="${i === at % TOUR.length ? "on" : ""}"></i>`).join("")}</div></div>`;
        $("h3", card).textContent = heading;
        $(".small", card).textContent = text;
        tour.replaceChildren(card);
        at++;
      };
      show();
      scope.interval(() => { if (!doc.hidden && !tour.hidden) show(); }, 3400);
      say("Unpacking my things…", 600);
      return { update: (state) => draw(state.setup) };
    },
  });

  // ---- permissions

  const PERMS = {
    microphone: { icon: "mic", title: "Microphone", desc: "Talk to Perry and take meeting notes.", say: "I can hear you now." },
    accessibility: { icon: "keys", title: "Accessibility", desc: "Talk with ⌥ Space. Let Perry read apps, click, type and scroll.", say: "Hold ⌥ Space anywhere. Try it soon!", how: true },
    screen: { icon: "screen", title: "Screen & system audio", desc: "Let Perry take screenshots in chat. Restart to apply.", say: "Screenshots appear in your chat." },
    notifications: { icon: "bell", title: "Notifications", desc: "Know when Perry needs you.", say: "I’ll tap you on the shoulder." },
    login: { icon: "power", title: "Open at login", desc: "Back after a restart; schedules keep running.", say: "I’ll be here when you get back.", toggle: true },
    wake: { icon: "clock", title: "Wake for scheduled work", desc: "Wakes this computer for a schedule or reminder.", say: "I’ll wake you for what’s due.", toggle: true },
  };
  /** Where each is switched, for the sheet; and what its row says on Windows. */
  const WHERE = {
    darwin: { microphone: "Privacy & Security › Microphone", accessibility: "Privacy & Security › Accessibility", screen: "Privacy & Security › Screen & System Audio Recording", notifications: "Notifications › Perry", login: "General › Login Items" },
    win32: { microphone: "Privacy & security › Microphone", notifications: "System › Notifications › Perry", login: "Apps › Startup", wake: "System › Power & battery" },
  };
  const SETTINGS_NAME = { darwin: "System Settings", win32: "Settings" };

  /** The rows an extra computer needs for what it was given (role), the main one for everything. */
  const rowsFor = (rows) => {
    if (ui.permsFrom !== "extra") return rows;
    const need = new Set(["notifications", "login"]);
    if (ui.roles.pet) { need.add("microphone"); need.add("accessibility"); need.add("screen"); }
    if (ui.roles.meetings) { need.add("microphone"); need.add("screen"); }
    return rows.filter((row) => need.has(row.id));
  };

  STEPS.perms = () => ({
    pose: "key",
    phase: "perms",
    html: lead(ui.platform === "darwin" ? "Let Perry <i>hear and see</i>" : "Let Perry <i>reach you</i>", ui.platform === "darwin" ? "All optional. Ask and Auto check with you before each desktop action. Full acts directly. Stop ends control." : "All optional. He says what stops working without each one.") +
      `<div class="list perm-list r" id="perms" style="--d:130ms;--y:10px"></div>
      <div class="still r" id="still" style="--d:160ms;--y:6px;--x:0px" hidden><span class="spin"></span><span class="small" id="still-text"></span><span class="track"><i></i></span></div>` +
      foot('<button class="btn primary" id="perms-go" type="button">Continue</button>', "", backButton("perms-back")),
    mount(el, scope) {
      const list = $("#perms", el);
      const card = $("#card");
      const rows = new Map();
      /** The last status of each row, to see what just flipped. */
      const last = new Map();
      const pending = new Set();
      let snapshot = null;

      const where = () => WHERE[ui.platform] ?? {};
      const rowEnd = (def, row) => {
        if (def.toggle) return `<button class="toggle" role="switch" aria-label="${esc(def.title)}" aria-checked="${row.status === "granted"}" ${pending.has(row.id) ? "disabled" : ""} data-act="toggle"></button>`;
        if (pending.has(row.id)) return '<span class="small" style="display:flex;gap:6px;align-items:center"><span class="spin"></span>Waiting…</span>';
        if (row.status === "granted") return `<span class="pill ok" data-pop>${tickIcon} Allowed</span>${row.restart ? '<span class="pill warn">Restart to finish</span>' : ""}`;
        const how = def.how || row.status === "denied" || row.status === "restricted";
        return `<button class="btn sm ${def.how ? "primary" : ""}" type="button" data-act="ask">${how ? "Show me how" : "Allow"}</button>`;
      };
      const draw = (flipped) => {
        if (!snapshot) return;
        const wanted = rowsFor(snapshot.rows).filter((row) => PERMS[row.id]);
        // Rows that are no longer asked about (a role switched off) leave.
        for (const [id, entry] of rows) if (!wanted.some((row) => row.id === id)) { entry.el.remove(); rows.delete(id); }
        for (const row of wanted) {
          const def = { ...PERMS[row.id] };
          if (row.id === "login" && ui.platform === "win32") def.title = "Start with Windows";
          if (row.id === "screen" && row.restart) def.desc = "Allowed. Perry can look after he restarts.";
          let entry = rows.get(row.id);
          if (!entry) {
            const div = doc.createElement("div");
            div.dataset.perm = row.id;
            div.innerHTML = `<span class="tile">${ic(def.icon)}</span><div style="flex:1;min-width:0"><h3></h3><p class="small"></p></div><div class="row-end"></div>`;
            $("h3", div).textContent = def.title;
            list.append(div);
            entry = { el: div, key: "", desc: $(".small", div), end: $(".row-end", div) };
            rows.set(row.id, entry);
          }
          if (entry.desc.textContent !== def.desc) entry.desc.textContent = def.desc;
          const key = `${row.status}|${pending.has(row.id)}|${row.restart ?? false}`;
          if (entry.key !== key) {
            entry.key = key;
            entry.end.innerHTML = rowEnd(def, row);
            const pop = $("[data-pop]", entry.end);
            // Just allowed: the pill lands with a spring, and the row flashes teal once.
            if (pop && flipped.has(row.id)) {
              pop.classList.add("pop");
              entry.el.classList.remove("flash");
              void entry.el.offsetWidth;
              entry.el.classList.add("flash");
            }
          }
        }
      };
      const apply = (answer) => {
        if (!answer?.rows) return;
        ui.platform = answer.platform ?? ui.platform;
        snapshot = answer;
        const flipped = new Set();
        for (const row of answer.rows) {
          if (last.get(row.id) && last.get(row.id) !== "granted" && row.status === "granted" && !PERMS[row.id]?.toggle) {
            flipped.add(row.id);
            say(PERMS[row.id].say);
            if (sheetFor === row.id) closeSheet();
          }
          last.set(row.id, row.status);
        }
        draw(flipped);
      };

      // ---- the sheet: System Settings drawn, with a cursor that shows the one switch to turn on
      const scrim = doc.createElement("div");
      scrim.className = "scrim";
      const sheet = doc.createElement("div");
      sheet.className = "sheet";
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("aria-label", "How to allow it");
      sheet.setAttribute("aria-hidden", "true");
      card.append(scrim, sheet);
      scope.add(() => { scrim.remove(); sheet.remove(); });
      let sheetFor = null;
      let opener = null;
      let cursorAnimation = null;
      let sheetScope = null;
      const openSheet = (id, from) => {
        const system = SETTINGS_NAME[ui.platform] ?? "Settings";
        const path = where()[id] ?? "";
        const name = PERMS[id].title;
        sheetScope?.dispose();
        sheetScope = makeScope();
        sheetFor = id;
        opener = from ?? null;
        sheet.innerHTML = `<div class="grab" aria-hidden="true"></div><div class="cols"><div>
            <h3>${esc(system)} is open</h3>
            <p class="small" style="margin-top:5px">${esc(path)}. Turn on <b style="color:var(--ink)">Perry</b>, then come back. He notices by himself.</p>
            <p class="small waiting"><span class="spin"></span>Waiting for ${esc(name)}…</p>
            <div class="acts"><button class="btn sm" type="button" data-close>Close</button></div>
          </div>
          <div class="sysset" aria-hidden="true"><div class="head">${esc(path.split(" › ").pop())}</div>
            ${["Terminal", "Perry", "Raycast"].map((app) => `<div class="app"><i class="${app === "Perry" ? "me" : ""}"></i><span>${app}</span><span class="toggle" ${app === "Perry" ? 'id="sys-on"' : ""} aria-checked="${app === "Terminal"}"></span></div>`).join("")}
            <svg class="cursor" viewBox="0 0 24 24"><path d="M4 2l14 9-6 1.5L9 19z" fill="#111" stroke="#fff" stroke-width="1.3"/></svg>
          </div></div>`;
        sheet.setAttribute("aria-hidden", "false");
        sheet.classList.add("open");
        scrim.classList.add("on");
        $("[data-close]", sheet).focus({ preventScroll: true });
        sheetScope.on($("[data-close]", sheet), "click", closeSheet);
        sheetScope.on(scrim, "click", closeSheet);
        sheetScope.on(doc, "keydown", (event) => { if (event.key === "Escape") closeSheet(); });
        dragToClose(sheetScope);
        // Shown once per opening: the cursor glides to Perry's switch and flips it. Under reduced motion it is simply flipped.
        const toggle = $("#sys-on", sheet);
        const cursor = $(".cursor", sheet);
        const frame = $(".sysset", sheet).getBoundingClientRect();
        const target = toggle.getBoundingClientRect();
        const dx = target.left - frame.left + 8;
        const dy = target.top - frame.top + 2;
        const flip = () => toggle.setAttribute("aria-checked", "true");
        if (reduced()) { cursor.style.transform = `translate(${dx}px, ${dy - 74}px)`; flip(); return; }
        cursorAnimation = cursor.animate([{ transform: "translate(0, 0)" }, { transform: `translate(${dx}px, ${dy - 74}px)` }], { duration: 1000, delay: 600, easing: "cubic-bezier(.77,0,.175,1)", fill: "forwards" });
        sheetScope.animation(cursorAnimation);
        cursorAnimation.onfinish = flip;
      };
      function closeSheet() {
        if (!sheetFor) return;
        sheetFor = null;
        sheetScope?.dispose();
        sheetScope = null;
        sheet.classList.remove("open");
        sheet.style.transform = "";
        scrim.classList.remove("on");
        sheet.setAttribute("aria-hidden", "true");
        opener?.focus?.({ preventScroll: true });
        opener = null;
      }
      /** Dragged down, the sheet follows the finger 1:1; let go, a flick or past a third of it closes, else it springs back. */
      function dragToClose(sheetScoped) {
        let drag = null;
        sheetScoped.on(sheet, "pointerdown", (event) => {
          if (event.button !== 0 || drag || event.target.closest("button")) return;
          drag = { id: event.pointerId, y0: event.clientY, dy: 0, samples: [{ y: event.clientY, t: performance.now() }] };
          sheet.setPointerCapture(event.pointerId);
          sheet.dataset.dragging = "";
        });
        sheetScoped.on(sheet, "pointermove", (event) => {
          if (!drag || event.pointerId !== drag.id) return;
          const raw = event.clientY - drag.y0;
          // Up past the top: resisted, not stopped.
          drag.dy = raw < 0 ? -Math.sqrt(-raw) * 2 : raw;
          sheet.style.transform = `translateY(${drag.dy}px)`;
          drag.samples.push({ y: event.clientY, t: performance.now() });
          if (drag.samples.length > 5) drag.samples.shift();
        });
        const release = (event) => {
          if (!drag || event.pointerId !== drag.id) return;
          const first = drag.samples[0];
          const lastSample = drag.samples.at(-1);
          const velocity = (lastSample.y - first.y) / Math.max(1, lastSample.t - first.t);
          const far = drag.dy > sheet.offsetHeight / 3;
          drag = null;
          delete sheet.dataset.dragging;
          if (far || velocity > .5) closeSheet();
          else sheet.style.transform = "";
        };
        sheetScoped.on(sheet, "pointerup", release);
        sheetScoped.on(sheet, "pointercancel", release);
      }

      // ---- asking
      const ask = async (id, on, from) => {
        if (pending.has(id)) return;
        pending.add(id);
        draw(new Set());
        try {
          const answer = await bridge.askPermission(id, on);
          pending.delete(id);
          apply(answer);
          if (answer?.opened && !PERMS[id].toggle) openSheet(id, from);
        } catch {
          pending.delete(id);
          draw(new Set());
        }
      };
      scope.on(list, "click", (event) => {
        const button = event.target.closest("[data-act]");
        const id = button?.closest("[data-perm]")?.dataset.perm;
        if (!id) return;
        if (button.dataset.act === "toggle") {
          const row = snapshot?.rows.find((r) => r.id === id);
          void ask(id, row?.status !== "granted", button);
        } else {
          // The system's own prompt where there is one; where there is only a Settings page, that, and the illustration of the one switch.
          void ask(id, undefined, button);
        }
      });

      // ---- live status: every 1.5 s while this step is on screen and the window is, never two at once
      let polling = false;
      const poll = async () => {
        if (polling || doc.hidden) return;
        polling = true;
        try { apply(await bridge.permissions()); } catch { /* the app is closing */ } finally { polling = false; }
      };
      void poll();
      scope.interval(poll, 1500);
      scope.on(doc, "visibilitychange", () => { if (!doc.hidden) void poll(); });

      // ---- going on
      const go = $("#perms-go", el);
      const still = $("#still", el);
      const setGo = (state) => {
        if (ui.permsFrom === "extra") {
          go.textContent = "Continue";
          go.disabled = false;
          still.hidden = true;
          return;
        }
        const setup = state?.setup;
        const done = setup?.done === true;
        go.disabled = !done;
        go.innerHTML = done ? "Open Perry" : '<span class="spin"></span>Waiting for Perry…';
        still.hidden = done || !setup;
        if (setup && !done) {
          const total = setup.steps.length;
          const finished = setup.steps.filter((step) => step.state === "done").length;
          const running = setup.steps.find((step) => step.state === "running");
          $("#still-text", el).textContent = running ? `${running.label}…` : "Getting ready…";
          $(".still .track i", el).style.setProperty("--p", String(finished / total));
        }
      };
      setGo(ui.state);
      scope.on(go, "click", () => {
        if (ui.permsFrom === "extra") enter("joined", 1);
        else setHold(false);
      });
      scope.on($("#perms-back", el), "click", () => {
        if (ui.permsFrom === "extra") enter("role", -1);
        else { setHold(false); enter("setup", -1); }
      });
      say("These help me help you. All optional.", 650);
      return {
        update(state) {
          // A setup that stopped brings the owner back to what it says.
          if (ui.permsFrom === "new" && state.setup?.error) { setHold(false); enter("setup", -1); return; }
          setGo(state);
        },
        destroy() { closeSheet(); },
      };
    },
  });

  // ---- an extra computer: find your Perry

  STEPS.find = () => ({
    pose: "detective",
    phase: "find",
    html: lead("Find your <i>Perry</i>", "He’s on another of your computers. Paste the pairing link from his Settings › Devices, or type his code.") +
      `<div class="find-art r" id="radar" style="--d:130ms;--y:10px" aria-hidden="true"><span class="radar" style="--k:.5"></span><span class="radar" style="--p:.8s;--k:.8"></span><span class="radar" style="--p:1.6s;--k:1.1"></span>${obj(1, 70, "position:absolute")}</div>
      <form id="pairing" novalidate>
        <div class="or r" style="--d:220ms;--y:6px;--x:0px"><i></i><span id="or-text">type the code from Perry › Settings › Devices</span><i></i></div>
        <div class="boxes r" id="boxes" style="--d:250ms;--y:6px;--x:0px"><div class="b-row" id="b-row" style="display:flex;gap:6px;align-items:center"></div><input id="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Pairing code or link" aria-describedby="text"></div>
        <details class="addr r" id="addr" style="--d:280ms;--y:6px;--x:0px"><summary>Enter its address</summary><label class="field-label" for="address" style="margin-top:10px">Address of Perry's computer</label><input class="field" id="address" autocomplete="off" spellcheck="false" placeholder="http://192.168.1.20:7377"></details>
        <p class="problem" id="error" role="alert" hidden></p>
        <div class="foot r" style="--d:200ms;--y:6px;--x:0px">${backButton("find-back")}<span class="grow"></span><button class="btn primary" id="pair" type="submit">Connect</button></div>
      </form>`,
    mount(el, scope) {
      const code = $("#code", el);
      const address = $("#address", el);
      const row = $("#b-row", el);
      const radar = $("#radar", el);
      const draw = () => {
        const text = code.value;
        const link = /^\s*perry:/i.test(text);
        if (link) {
          row.innerHTML = `<span class="link-chip">${tickIcon}Pairing link pasted</span>`;
          return;
        }
        const plain = text.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 8);
        const focused = doc.activeElement === code;
        const boxes = Array.from({ length: 8 }, (_, i) => `<span class="b ${plain[i] ? "has" : ""} ${focused && i === Math.min(plain.length, 7) ? "now" : ""}">${esc(plain[i] ?? "")}</span>${i === 3 ? '<span class="sep">–</span>' : ""}`).join("");
        // Only what changed is drawn again, so the box just typed into is the one that taps.
        if (row.dataset.k !== boxes) { row.dataset.k = boxes; row.innerHTML = boxes; }
      };
      const normalise = () => {
        if (/^\s*perry:/i.test(code.value)) return;
        const plain = code.value.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 8);
        if (plain !== code.value) code.value = plain;
      };
      draw();
      scope.on(code, "input", () => { normalise(); draw(); });
      scope.on(code, "focus", draw);
      scope.on(code, "blur", draw);
      const hint = (text) => { const error = $("#error", el); error.hidden = !text; error.textContent = text ?? ""; };
      scope.on($("#pairing", el), "submit", (event) => {
        event.preventDefault();
        const typed = address.value.trim();
        const link = /^\s*perry:\/\//i.test(code.value) || /^\s*perry:\/\//i.test(typed);
        // A plain code needs the address it belongs to: the answer comes back from there.
        if (!link && !typed) {
          $("#addr", el).open = true;
          address.focus();
          hint("Add the address too: it's next to the code in Perry › Settings › Devices.");
          return;
        }
        hint(null);
        void bridge.pair(address.value, code.value);
      });
      scope.on($("#find-back", el), "click", () => { void bridge.joinBegin(false); enter("start", -1); });
      const update = (state) => {
        const busy = Boolean(state.busy);
        $("#pair", el).disabled = busy;
        $("#pair", el).innerHTML = busy ? '<span class="spin"></span>Connecting…' : "Connect";
        radar.classList.toggle("busy", busy);
        for (const ring of $$(".radar", radar)) ring.classList.toggle("live", busy);
        if (state.address && !address.value) { address.value = state.address; $("#addr", el).open = true; }
        const sub = [state.notice].filter(Boolean).join(" ");
        if (sub) $("#text", el).textContent = sub;
        // Why it didn't pair, from the app; the hint to add an address is the page's own, and stays until it is added.
        if (state.reason) hint(state.reason);
        else if (busy || address.value.trim()) hint(null);
        $("#or-text", el).textContent = busy ? "looking for your Perry…" : "type the code from Perry › Settings › Devices";
      };
      update(ui.state);
      say(ui.state?.busy ? "Looking for your Perry…" : "Let’s go find your Perry.", 600);
      return { update };
    },
  });

  // ---- an extra computer: what it does

  STEPS.role = () => ({
    pose: "laptop",
    phase: "role",
    html: lead("What should <i>this computer</i> do?", "It joins your Perry. Choose what it adds.") +
      `<div class="list roles r" style="--d:130ms;--y:10px">
        <div><span class="tile">${ic("chat")}</span><div style="flex:1"><h3>Chats and dashboard</h3><p class="small">Your Perry, in a window here.</p></div><span class="pill">Always on</span></div>
        <div><span class="tile">${ic("folder")}</span><div style="flex:1"><h3>Let Perry work on this computer</h3><p class="small">Its files, apps and terminal. Risky things wait for you.</p></div><span class="pill">Coming soon</span><button class="toggle" role="switch" aria-checked="false" aria-label="Let Perry work on this computer" disabled></button></div>
        <div><span class="tile">${ic("wave")}</span><div style="flex:1"><h3>Desktop pet and voice</h3><p class="small">${ui.platform === "darwin" ? "Hold ⌥ Space here to talk to Perry." : "Talk to Perry from here."}</p></div><button class="toggle" role="switch" aria-checked="${ui.roles.pet}" aria-label="Desktop pet and voice" data-role="pet"></button></div>
        <div><span class="tile">${ic("notes")}</span><div style="flex:1"><h3>Meeting notes</h3><p class="small">Record and transcribe calls on this computer.</p></div><button class="toggle" role="switch" aria-checked="${ui.roles.meetings}" aria-label="Meeting notes" data-role="meetings"></button></div>
      </div>
      <p class="small r" style="--d:200ms;--y:4px;--x:0px;margin-top:12px">Chats and memory stay on your main computer. Change this later in Settings › Computers.</p>` +
      foot('<button class="btn primary" id="role-go" type="button">Continue</button>'),
    mount(el, scope) {
      const lines = { pet: "I’ll pop up here too.", meetings: "Notes on this computer, got it." };
      for (const toggle of $$("[data-role]", el)) {
        scope.on(toggle, "click", () => {
          const on = toggle.getAttribute("aria-checked") !== "true";
          toggle.setAttribute("aria-checked", String(on));
          ui.roles[toggle.dataset.role] = on;
          if (on) say(lines[toggle.dataset.role]);
        });
      }
      scope.on($("#role-go", el), "click", () => {
        void bridge.setRoles({ pet: ui.roles.pet });
        ui.permsFrom = "extra";
        enter("perms", 1);
      });
      say("What should I do on this one?", 600);
    },
  });

  // ---- an extra computer: joined

  const DEVICE_ICON = { phone: "phone" };
  STEPS.joined = () => ({
    pose: "cheer",
    phase: "joined",
    html: lead("This computer <i>joined</i> your Perry", "Same Perry, same chats, one more place to reach him.") +
      `<div class="list devs r" id="devs" style="--d:130ms;--y:10px" aria-live="polite"></div>` +
      foot('<button class="btn primary" id="open-perry" type="button">Open Perry</button>'),
    mount(el, scope) {
      const list = $("#devs", el);
      const row = (icon, name, note, pill, pop) => {
        const div = doc.createElement("div");
        div.innerHTML = `<span class="tile">${ic(icon)}</span><div style="flex:1;min-width:0"><h3></h3><p class="small"></p></div>${pill ? `<span class="pill ${pop ? "ok pop" : ""}" ${pop ? 'style="animation-delay:300ms"' : ""}></span>` : ""}`;
        $("h3", div).textContent = name;
        $(".small", div).textContent = note;
        if (pill) $(".pill", div).textContent = pill;
        return div;
      };
      list.replaceChildren(row("laptop", "This computer", "Joining…", ""));
      let gone = false;
      scope.add(() => { gone = true; });
      void bridge.devices().then((answer) => {
        if (gone) return;
        const rows = [];
        if (answer?.main) rows.push(row("laptop", answer.main, "Where Perry lives", "Main"));
        const mine = answer?.devices?.find((device) => device.you);
        rows.push(row("laptop", mine?.name || "This computer", "This computer · works here", "New", true));
        for (const device of answer?.devices ?? []) {
          if (device.you) continue;
          rows.push(row(DEVICE_ICON[device.kind] ?? "laptop", device.name, device.kind === "phone" ? "Phone" : device.platform ?? "", ""));
        }
        list.replaceChildren(...rows);
        $("h1", el).innerHTML = `${esc(mine?.name || "This computer")} <i>joined</i> your Perry`;
      }, () => {});
      scope.on($("#open-perry", el), "click", () => void bridge.finish());
      say("Two computers, one Perry. 🎉", 500);
    },
  });

  // ---- the plainer views: down, other, updating

  STEPS.plain = () => ({
    pose: () => ({ other: "detective" })[ui.state?.view] ?? "laptop",
    html: `<h1 class="serif r" id="title" style="--d:0ms;--y:16px"></h1><p class="sub r" id="text" style="--d:70ms;--y:10px;--x:0px"></p>
      <div class="actions r" style="--d:130ms;--y:10px;display:flex;gap:8px;flex-wrap:wrap;margin-top:22px">
        <button class="btn primary" id="retry" type="button" hidden>Try again</button>
        <button class="btn" id="pair-again" type="button" hidden>Pair again</button>
      </div>
      <p class="problem" id="error" role="alert" hidden></p>
      <details class="more" id="details" hidden><summary>Details</summary><pre id="details-text"></pre></details>`,
    mount(el, scope) {
      const draw = (state) => {
        const paired = state.mode === "paired";
        const [title, text] = {
          down: paired ? ["Can't reach Perry", `Your Perry at ${host(state.address)} didn't answer. Check that its computer is on, and that this one is on the same network.`] : ["Perry couldn't open", ""],
          updating: ["Updating Perry…", "Perry opens again by itself when it's done. This can take a few minutes."],
          other: ["This isn't your Perry", `The Perry at ${host(state.address)} isn't the one this computer is paired with, so nothing was sent to it. Pair again to use it.`],
        }[state.view] ?? ["Opening Perry…", ""];
        $("#title", el).innerHTML = accent(title);
        $("#text", el).textContent = [state.notice, state.reason, text].filter(Boolean).join(" ");
        const down = state.view === "down";
        const other = state.view === "other";
        const retry = $("#retry", el);
        const again = $("#pair-again", el);
        retry.hidden = !(down || other);
        retry.className = other ? "btn" : "btn primary";
        again.hidden = !(paired && (down || other));
        again.className = other ? "btn primary" : "btn";
        $("#error", el).hidden = true;
        const details = state.details;
        $("#details", el).hidden = !details;
        $("#details-text", el).textContent = details ?? "";
      };
      draw(ui.state);
      scope.on($("#retry", el), "click", () => void bridge.retry());
      scope.on($("#pair-again", el), "click", () => void bridge.pairAgain());
      return { update: draw };
    },
  });

  // ------------------------------------------------------------------ entering and leaving a step

  /** Shows a step. `dir` is the way the owner is going: forward enters from the right, back from the left. */
  function enter(id, dir = 1) {
    if (current?.id === id) return;
    ui.dir = dir;
    const def = STEPS[id]();
    const previous = current;
    if (previous) {
      previous.scope.dispose();
      previous.api?.destroy?.();
      // Its ids go with it at once: the next step has the same ones (title, text), and a script finds the new.
      const old = previous.el;
      for (const node of $$("[id]", old)) node.removeAttribute("id");
      old.classList.add("leaving");
      old.style.setProperty("--ox", `${-14 * dir}px`);
      page.timeout(() => old.remove(), 190);
    }
    const scope = makeScope();
    const scene = $("#scene");
    const full = $("#full");
    // The welcome sits over the scene and crossfades with it; the others swap what is in the card.
    scene.toggleAttribute("data-full", Boolean(def.full));
    let container;
    if (def.full) {
      hush();
      $("#stp").replaceChildren();
      container = doc.createElement("div");
      container.style.cssText = "position:absolute;inset:0";
      container.innerHTML = def.html;
      full.append(container);
    } else {
      const pose = typeof def.pose === "function" ? def.pose() : def.pose;
      setPose(pose);
      hush();
      container = doc.createElement("div");
      container.className = "content";
      container.style.setProperty("--x", `${18 * dir}px`);
      container.innerHTML = def.html;
      $("#slot").append(container);
      if (def.phase) drawPhases(id);
      else $("#stp").replaceChildren();
    }
    current = { id, def, scope, el: container, api: null };
    ui.step = id;
    current.api = def.mount?.(container, scope) ?? null;
    // Welcome has no card to focus into; the others leave focus where the step set it, or on the heading's first control.
    if (!def.full && !container.contains(doc.activeElement)) $("button:not([disabled]), input", container)?.focus({ preventScroll: true });
  }

  /** Setup waits for the owner on Permissions (the dashboard opens over it otherwise): said to the app only when it changes. */
  function setHold(on) {
    if (ui.held === on) return;
    ui.held = on;
    void bridge.setupHold(on);
  }

  // ------------------------------------------------------------------ what the app says to show

  function srMessage(title, text) {
    let message = $("#message");
    if (!title) { message?.remove(); return; }
    if (!message) {
      message = doc.createElement("main");
      message.id = "message";
      message.className = "sr";
      message.innerHTML = '<h1 id="title" aria-live="polite"></h1><p id="text"></p>';
      doc.body.prepend(message);
    }
    $("#title", message).textContent = title;
    $("#text", message).textContent = text;
  }

  function render(state) {
    if (!state) return;
    ui.platform = state.platform ?? ui.platform;
    const view = state.view;
    const before = ui.view;
    ui.state = state;
    ui.view = view;

    if (view === "loading" || view === "starting" || !STEP_FOR[view]) {
      root.dataset.scene = "skeleton";
      $("#note").hidden = view !== "starting";
      srMessage(view === "starting" ? "Starting Perry…" : "Opening Perry…", "");
      return;
    }
    root.dataset.scene = "scene";
    srMessage(null);

    const target = STEP_FOR[view](state, before);
    if (target === current?.id) { current.api?.update?.(state); return; }
    enter(target, ui.dir);
  }

  /** Which step each of the app's views is: the pair view's own steps are the owner's to move between. */
  const STEP_FOR = {
    pair(state, before) {
      // Back from a setup that stopped: the ways to start again.
      if (before === "setup") { ui.pairSig = ""; ui.dir = -1; return "start"; }
      const sig = [state.reason ?? "", state.notice ?? "", state.busy ? "busy" : ""].join("|");
      const first = before !== "pair";
      const changed = sig !== ui.pairSig;
      ui.pairSig = sig;
      // Why a pairing didn't work, a pairing under way, or the address this computer had: the form, not the welcome.
      if (!state.canSetUp || ((first || changed) && (sig !== "||" || state.address))) {
        if (current?.id !== "find") ui.dir = 1;
        if (state.canSetUp) ui.choice = "add";
        return "find";
      }
      return ["welcome", "start", "find"].includes(current?.id) ? current.id : "welcome";
    },
    setup() {
      ui.pairSig = "";
      // Permissions releases the dashboard before returning to the checklist on failure.
      if (current?.id === "perms" && ui.permsFrom === "new") return "perms";
      if (current?.id !== "setup") ui.dir = 1;
      return "setup";
    },
    join() {
      ui.permsFrom = "extra";
      return ["role", "perms", "joined"].includes(current?.id) ? current.id : "role";
    },
    down: () => "plain",
    other: () => "plain",
    updating: () => "plain",
  };

  // ------------------------------------------------------------------ the page itself

  if (!bridge) {
    // Laid over the loading dashboard (cover.js), with no bridge: the skeleton, and nothing to press.
    render({ view: "loading" });
  } else {
    // Hidden, the loops stop; the welcome's scale follows the window.
    page.on(doc, "visibilitychange", () => root.toggleAttribute("data-hidden", doc.hidden));
    const fit = () => root.style.setProperty("--s", String(Math.max(.55, Math.min(1.45, Math.min(innerWidth / 960, innerHeight / 600)))));
    fit();
    page.on(window, "resize", fit);
    page.add(bridge.onState((state) => render(state)));
    void bridge.state().then(render);
    addEventListener("pagehide", () => {
      // The dashboard no longer waits for a step nobody is on.
      if (ui.held) void bridge.setupHold(false);
      current?.scope.dispose();
      current?.api?.destroy?.();
      current = null;
      page.dispose();
    }, { once: true });
  }
})();
