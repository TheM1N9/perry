import { BrowserWindow, Menu, ipcMain, nativeImage, screen } from "electron";
import { join } from "node:path";
import { settingsPage } from "./listen.js";

/** A detected call asks this long, then leaves the owner be; the pointer resting on it pauses the count. */
const CALL_ASKS_MS = 20_000;
/** "Notes ready" stays this long. */
const READY_MS = 12_000;
/** A recording this short ("Started by mistake?") is offered for throwing away this long, then kept. */
const MISTAKE_MS = 15_000;
const MISTAKE_WORDS = 20;
/** After the pointer leaves, a paused card has at least this long left. */
const AFTER_HOVER_MS = 3_000;
const SNOOZE_MS = 2 * 60_000;
/** A discarded recording really goes only after this long, so Discard can be undone. */
const UNDO_DISCARD_MS = 6_000;
/**
 * The pill hangs 6pt under the menu bar (or the top of a Windows screen), centred. Its window is the widest
 * pill plus a see-through margin for the shadow; clicks on the margin go to whatever is behind (meeting-notice-page.js).
 */
const WINDOW_WIDTH = 452;
const WINDOW_HEIGHT = 92;
/** The window hides this long after its last card goes, so the pill can rise back into the menu bar first. */
const DISMISS_MS = 200;
const GONE_MS = 2 * 60_000;
/** Dropped this close to its home at the top centre, the pill goes back there. */
const SNAP_PT = 28;
/** A failed start or an early stop stays this long unless dismissed or retried. */
const FAILED_MS = 60_000;

/** A kept spot, if it is one: two finite numbers within reason. */
const sane = (at) => (at && Number.isFinite(at.x) && Number.isFinite(at.y) && Math.abs(at.x) < 20_000 && Math.abs(at.y) < 20_000 ? { x: at.x, y: at.y } : null);

/** Where a calendar link goes, said the way the owner knows it. */
const host = (url) => {
  try {
    const name = new URL(url).hostname;
    return /(^|\.)meet\.google\.com$/.test(name) ? "Google Meet" : /(^|\.)zoom\.us$/.test(name) ? "Zoom"
      : /(^|\.)teams\.(microsoft|live)\.com$/.test(name) ? "Teams" : /(^|\.)webex\.com$/.test(name) ? "Webex" : "";
  } catch { return ""; }
};

/**
 * One small native window survives pet page reloads; all calendar data is replaced on each heartbeat.
 * It shows one card at a time, as a pill at the top of the screen: a recording's timer, a question
 * ("On a call?", a calendar meeting, "Call ended", "Started by mistake?"), or "Notes ready".
 * The page draws it; this decides what it says and what each button does.
 */
export function meetingNotice({ here, start, stop, keepGoing, holdEnding, forget, discard, dismiss, open, react, place, onError, microphones, useMicrophone, fix }) {
  let window = null;
  let config = null;
  let receivedAt = 0;
  let call = { active: false };
  let callId = 0;
  let phase = "off";
  let listening = null;
  let callHidden = false;
  let hidden = [];
  let prompt = null;
  let busy = false;
  let error = "";
  /** Whether the start that failed was to join the call too, so Try again does the same. */
  let errorJoined = false;
  let disposed = false;
  /** The screen the pill came up on; it stays there until it goes, so it never jumps while the owner reaches for it. */
  let displayId = null;
  let hideTimer = null;
  /** Whether the page last said the pointer is on the pill (hover): the window takes clicks then. */
  let solid = false;
  /** On Windows, while a card shows: a quarter-second tick whose gaps say the pointer's hook may have gone (applyMouse). */
  let pointerTimer = null;
  /** Linux: the window's shape (reshape), and the timer that shrinks it once the pill has. */
  let shaped = null;
  let shapeTimer = null;
  /**
   * Where the owner dragged the pill, kept by `place` (pet/main.js keeps it with his other settings): the window's
   * middle from the screen's middle, and its top from the top of the screen's work area. Null is home, top centre.
   */
  let spot = sane(place?.read?.());
  /** The window where a drag began, while it goes on. */
  let dragFrom = null;
  /** What the pet was last told the pill shows (react), so he reacts once to each new thing. */
  let reacted = null;
  /** Snoozed prompts by id, until when. Few, and pruned on every render. */
  let snoozed = new Map();
  /** Meetings this pet recorded, so only those say their notes are ready; and the ones already said. Both capped. */
  let recorded = [];
  let announced = [];
  let ready = null;
  /** The recording just discarded, while that can still be undone, and when it really goes (whatever card is showing by then). */
  let undoing = null;
  let undoTimer = null;
  /** A card's own clock: when it goes, or how long it had left while the pointer rests on it. */
  let expiry = null;
  let expiryTimer = null;
  /** The failure last put aside, so it is not shown again. */
  let failureSeen = null;
  const eventKey = (event) => `${event.eventId}:${event.startsAt}`;
  const position = () => {
    if (!window || window.isDestroyed()) return;
    const displays = screen.getAllDisplays();
    let display = displays.find((item) => item.id === displayId);
    if (!display) {
      display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      displayId = display.id;
    }
    // workArea starts under the menu bar, which on a Mac with a notch is as deep as the notch; the page sets the pill 6pt below it.
    window.setBounds({ ...placed(display.workArea, spot), width: WINDOW_WIDTH, height: WINDOW_HEIGHT });
  };
  /** The window's corner for a spot on a screen, kept inside the screen however it has changed since. */
  const placed = (area, at) => ({
    x: Math.round(Math.min(area.x + area.width - WINDOW_WIDTH, Math.max(area.x, area.x + (area.width - WINDOW_WIDTH) / 2 + (at?.x ?? 0)))),
    y: Math.round(Math.min(area.y + area.height - WINDOW_HEIGHT, Math.max(area.y, area.y + (at?.y ?? 0)))),
  });
  /** The page moving the pill: "start", then "drag" with how far the pointer has gone, then "end". */
  const move = (event, step, dx, dy) => {
    if (event.sender !== window?.webContents || !prompt || window.isDestroyed()) return;
    if (step === "start") { dragFrom = window.getBounds(); return; }
    if (!dragFrom || !Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 20_000 || Math.abs(dy) > 20_000) return;
    window.setPosition(Math.round(dragFrom.x + dx), Math.round(dragFrom.y + dy));
    if (step !== "end") return;
    dragFrom = null;
    const bounds = window.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const area = display.workArea;
    // From the corner the pill has at home, rounded as placed() rounds it, so a spot comes back to the same pixel.
    const home = placed(area, null);
    const at = { x: bounds.x - home.x, y: bounds.y - home.y };
    spot = Math.abs(at.x) <= SNAP_PT && at.y <= SNAP_PT ? null : { x: Math.round(at.x), y: Math.round(at.y) };
    displayId = display.id;
    position();
    place?.save?.(spot);
  };
  const displaysChanged = () => {
    if (displayId !== null && !screen.getAllDisplays().some((item) => item.id === displayId)) displayId = null;
    if (prompt) position();
  };
  // A screen is picked when a card shows: one picked while none does would stick for the next.
  const metricsChanged = () => { if (prompt) position(); };
  /**
   * Only the pill takes clicks; elsewhere they go through, while the pointer's moves still reach the page (forward),
   * so it can say when the pointer comes onto the pill. Linux forwards no moves, so there the window takes clicks
   * while a card shows, as the old card did. On Windows the moves come through one low-level hook shared by every
   * forwarding window, which Windows drops when this process stalls, and which comes back only once no window
   * forwards (pet/main.js applyMouse): so this window forwards only while a card shows, puts the hook back after a
   * stall, and lets the pet's own repair take it along (reforward).
   */
  const applyMouse = () => {
    if (!window || window.isDestroyed()) return;
    if (process.platform === "linux" || (solid && prompt)) return window.setIgnoreMouseEvents(false);
    window.setIgnoreMouseEvents(true, { forward: false });
    if (prompt) window.setIgnoreMouseEvents(true, { forward: true });
  };
  /**
   * Linux takes clicks over the whole window (applyMouse), so there the window is cut to the pill (its close badge
   * and some of its shadow) and the clear margin lets clicks through. It grows at once, and shrinks once the pill's
   * 340 ms morph is over, so the pill is never clipped on the way.
   */
  const reshape = (event, width, height) => {
    if (process.platform !== "linux" || event.sender !== window?.webContents || !Number.isFinite(width) || !Number.isFinite(height)) return;
    const size = { width: Math.min(WINDOW_WIDTH, Math.max(0, Math.round(width)) + 12), height: Math.min(WINDOW_HEIGHT, Math.max(0, Math.round(height)) + 22) };
    const cut = (to) => {
      if (!window || window.isDestroyed()) return;
      shaped = to;
      window.setShape([{ x: Math.round((WINDOW_WIDTH - to.width) / 2), y: 0, width: to.width, height: to.height }]);
    };
    clearTimeout(shapeTimer);
    cut({ width: Math.max(size.width, shaped?.width ?? 0), height: Math.max(size.height, shaped?.height ?? 0) });
    if (shaped && (shaped.width !== size.width || shaped.height !== size.height)) shapeTimer = setTimeout(() => cut(size), 360);
  };
  const watchPointer = () => {
    if (prompt && !pointerTimer && process.platform === "win32") {
      let tick = Date.now();
      pointerTimer = setInterval(() => {
        const now = Date.now();
        if (now - tick > 500) applyMouse();
        tick = now;
      }, 250);
    } else if (!prompt && pointerTimer) {
      clearInterval(pointerTimer);
      pointerTimer = null;
    }
  };
  const send = () => {
    if (!window || window.isDestroyed()) return;
    window.webContents.send("meeting-notice:state", prompt);
    clearTimeout(hideTimer);
    if (prompt) window.showInactive();
    else {
      hideTimer = setTimeout(() => {
        if (prompt || !window || window.isDestroyed()) return;
        window.hide();
        displayId = null;
        // A renderer kept for a pill that is not there: gone after a while, made again with the next card.
        hideTimer = setTimeout(() => {
          if (prompt || !window || window.isDestroyed()) return;
          window.destroy();
          window = null;
        }, GONE_MS);
      }, DISMISS_MS);
    }
  };
  const elapsedOf = (ms) => {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = String(seconds % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
  };
  /** A settings page fixes it, on this computer: the pill offers to open it. */
  const fixButton = (problem) => problem && settingsPage(problem) ? { name: `fix:${problem}`, label: "Fix" } : undefined;
  /** What the microphone is doing, worst first, from what actually arrives (listen.js hearing), and the page that would help. */
  const micProblem = (state) => {
    const device = state.device ?? "your mic";
    if (state.micError) return { text: state.micError, fix: state.fix };
    if (state.hearing === "reconnecting") return { text: "Mic disconnected · reconnecting…" };
    if (state.hearing === "silent") return { text: `No sound from ${device} · muted or blocked?`, fix: state.fix };
    if (state.hearing === "muted") return { text: `${device} was paused by the system`, fix: state.fix };
    if (state.hearing === "waiting") return { text: `Can't hear you yet · ${device}`, fix: state.fix };
    return null;
  };
  const recordingCard = (now) => {
    const id = `recording:${listening.id ?? "starting"}`;
    const title = listening.title ?? "New meeting";
    const menu = { kind: "recording", speech: listening.speech };
    if (phase === "starting") {
      if (listening.asking === "microphone") {
        return { id: `${id}:asking`, size: "open", icon: "spinner", title: "Perry needs the microphone", detail: "Choose Allow in the macOS prompt to start the notes", primary: { name: "stop", label: "Cancel" } };
      }
      if (listening.error) return { id: `${id}:error`, size: "open", icon: "warning", title: "Starting notes…", detail: listening.error, warning: true, primary: { name: "stop", label: "Cancel" } };
      if (listening.progress !== undefined) return { id, size: "rest", icon: "ring", progress: listening.progress, title: `Getting ready · ${Math.round(listening.progress * 100)}%`, label: "Downloading the speech model. This happens once.", primary: { name: "stop", label: "Cancel" } };
      return { id, size: "rest", icon: "spinner", title: "Opening microphone…", primary: { name: "stop", label: "Cancel" } };
    }
    if (phase === "stopping") return { id, size: "rest", icon: "spinner", title: "Finishing transcript…" };
    if (listening.endingAt || listening.endingLeft) {
      const quiet = listening.ending === "quiet";
      const total = quiet ? 30_000 : 15_000;
      return { id: `${id}:ending`, size: "open", icon: "ring", hover: "ending", title: quiet ? "Still in the meeting?" : "Call ended",
        before: quiet ? "Quiet 10 min · stops in" : "Notes stop in",
        countdown: listening.endingAt ? { at: listening.endingAt, total } : { left: listening.endingLeft, total },
        secondary: { name: "stop", label: "Stop now" }, primary: { name: "keep-going", label: "Keep going" } };
    }
    // What is wrong with what it hears comes before what it is using to hear; the owner's own voice first.
    const mic = micProblem(listening);
    const warning = listening.error ? listening.error
      : mic ? mic.text
      : listening.mic && !["live", "reconnecting"].includes(listening.mic) ? "Can't hear your mic"
      : listening.system && !["live", "starting"].includes(listening.system) ? (listening.systemError ?? "Can't hear the other side")
      : listening.micQuietMs ? `No sound from your mic for ${Math.floor(listening.micQuietMs / 60_000)} min` : "";
    const behind = !warning && listening.behindMs > 15_000 ? `Transcript ${Math.ceil(listening.behindMs / 1000)}s behind` : "";
    // Said only from what arrives: an open microphone that carries nothing is not "hearing you".
    const device = listening.device ? `${listening.device}${listening.fallback ? " (your chosen mic isn't connected)" : ""}` : "";
    const fine = [listening.hearing === "hearing" ? (listening.system === "live" ? "Hearing you and the call" : "Hearing you") : "Listening", device].filter(Boolean).join(" · ");
    const systemLost = listening.system && !["live", "starting"].includes(listening.system);
    const micLost = listening.mic && !["live", "reconnecting"].includes(listening.mic);
    // The Fix button belongs to the warning shown: a lost microphone with no fix of its own gets none.
    const fixing = listening.error ? undefined : mic ? fixButton(mic.fix) : micLost ? undefined : systemLost ? fixButton(listening.systemFix) : undefined;
    return { id, size: "rest", icon: "recording", title, startedAt: listening.startedAt ?? now, level: listening.level ?? 0, menu,
      ...(fixing ? { secondary: fixing } : {}),
      warning: Boolean(warning), detail: warning || behind || fine,
      label: `Recording ${title}, ${elapsedOf(now - (listening.startedAt ?? now))}`, primary: { name: "stop", label: "Stop" } };
  };
  const askCard = (now, event, detected) => {
    if (error) return { id: event ? eventKey(event) : `call:${callId}`, size: "open", icon: "perry", title: "Couldn't start notes", detail: error, event, menu: { kind: "ask", joinUrl: event?.joinUrl },
      closable: true, ...(fixButton(listening?.fix) ? { secondary: { ...fixButton(listening.fix), label: "Open Settings" } } : {}), primary: errorJoined && event?.joinUrl ? { name: "join", label: "Try again" } : { name: "start", label: "Try again" } };
    const where = event?.joinUrl ? host(event.joinUrl) : "";
    const minutes = event ? Math.round((event.startsAt - now) / 60_000) : 0;
    const when = !event ? "" : minutes > 0 ? `Starts in ${minutes} min` : minutes === 0 ? "Starting now" : `Started ${-minutes} min ago`;
    return {
      id: event ? eventKey(event) : `call:${callId}`, size: "open", icon: "perry",
      title: event?.title ?? (call.app ? `${call.app} call` : "On a call?"),
      detail: event ? [when, where].filter(Boolean).join(" · ") : "Perry can take notes.",
      detected: Boolean(detected), event, closable: true, menu: { kind: "ask", joinUrl: event?.joinUrl },
      // A calendar meeting is worth asking about until it starts; a call the probe guessed is not worth nagging about.
      ...(event ? {} : { timeoutMs: CALL_ASKS_MS, timeoutAction: "dismiss" }),
      primary: event?.joinUrl ? { name: "join", label: "Join and take notes" } : { name: "start", label: "Take notes" },
    };
  };
  const render = () => {
    if (disposed) return;
    const hadCard = Boolean(prompt);
    const previous = JSON.stringify(prompt);
    const now = Date.now();
    for (const [id, until] of snoozed) if (until <= now) snoozed.delete(id);
    // A call recorded, however the recording started, is answered: stopping the notes mid-call must not ask again.
    if (phase !== "off" && call.active) callHidden = true;
    const enabled = config && !config.paused && now - receivedAt < 90_000 && phase === "off";
    const detected = enabled && config.notice && call.active && !callHidden && !snoozed.has(`call:${callId}`);
    const event = enabled && config.headsUp ? config.upcoming.filter((item) =>
      !hidden.includes(eventKey(item)) && !snoozed.has(eventKey(item)) && now >= item.startsAt - 120_000 && now < item.endsAt &&
      (now <= item.startsAt + 600_000 || detected)).sort((a, b) => Math.abs(a.startsAt - now) - Math.abs(b.startsAt - now))[0] : undefined;
    const ended = phase === "off" && listening?.ended && listening.ended.words < MISTAKE_WORDS && now - listening.ended.at < MISTAKE_MS + 60_000 ? listening.ended : null;
    // A start that failed, or notes that stopped early, from the tray or a shortcut: said here too, as the pet may be off. One the pill started says so itself (askCard).
    const failure = phase === "off" && !error && !busy && listening?.error && failureSeen !== (listening.failedAt ?? listening.error) && now - (listening.failedAt ?? now) < FAILED_MS ? listening : null;
    if (listening && phase !== "off") prompt = recordingCard(now);
    else if (undoing) {
      prompt = { id: `undo:${undoing}`, undoing, size: "open", title: "Recording discarded", detail: "Its notes won't be written.", closable: true,
        primary: { name: "undo", label: "Undo" } };
    } else if (failure) {
      // Before the short-recording question: a failure says why, with Try again; that question can follow it.
      const fixing = fixButton(failure.fix);
      prompt = { id: `failed:${failure.failedAt ?? failure.error}`, failed: true, size: "open", icon: "warning", warning: true, closable: true,
        title: failure.ended ? "Notes stopped" : "Couldn't start notes", detail: failure.error, timeoutMs: FAILED_MS, timeoutAction: "dismiss",
        primary: fixing ? { ...fixing, label: "Open Settings" } : { name: "retry", label: "Try again" }, ...(fixing ? { secondary: { name: "retry", label: "Try again" } } : {}) };
    } else if (ended) {
      prompt = { id: `mistake:${ended.id}`, ended: ended.id, size: "open", icon: "ring", title: "Started by mistake?", closable: true, timeoutMs: MISTAKE_MS, timeoutAction: "keep",
        detail: ended.words === 0 ? "Nothing was heard." : `Only ${ended.words} word${ended.words === 1 ? " was" : "s were"} heard.`,
        secondary: { name: "discard", label: "Discard" }, primary: { name: "keep", label: "Keep" } };
    } else if (ready && !config?.paused) {
      prompt = { id: `ready:${ready.id}`, meeting: ready.id, size: "open", icon: "perry", title: "Notes ready", detail: ready.title, closable: true, body: "view",
        timeoutMs: READY_MS, timeoutAction: "dismiss", primary: { name: "view", label: "View notes" } };
    } else if (enabled && !busy && (event || detected)) prompt = askCard(now, event, detected);
    else prompt = null;
    if (prompt?.id !== expiry?.id) {
      clearTimeout(expiryTimer);
      expiry = prompt?.timeoutMs ? { id: prompt.id, at: now + prompt.timeoutMs } : null;
      if (expiry) expiryTimer = setTimeout(expire, prompt.timeoutMs);
    }
    // The page draws a card's own countdown (Started by mistake?) from when it goes, or how long it had left.
    if (prompt?.timeoutAction === "keep" && expiry) prompt.countdown = expiry.at ? { at: expiry.at, total: MISTAKE_MS } : { left: expiry.left, total: MISTAKE_MS };
    // Each new card is news to the pet, a second question or Notes ready too.
    const kind = showing();
    const seen = kind && `${kind}:${prompt?.id}`;
    if (seen !== reacted) { reacted = seen; react?.(kind); }
    if (JSON.stringify(prompt) === previous) return;
    // A card that goes while the pointer is on it may never hear the pointer leave: the window lets clicks through again.
    if (!prompt) solid = false;
    if (Boolean(prompt) !== hadCard) { applyMouse(); watchPointer(); }
    if (window && prompt && !hadCard) position();
    if (prompt && !window) {
      window = new BrowserWindow({ width: WINDOW_WIDTH, height: WINDOW_HEIGHT, show: false, frame: false, transparent: true, resizable: false, movable: false,
        minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false, skipTaskbar: true, alwaysOnTop: true,
        webPreferences: { preload: join(here, "meeting-notice-preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
      // Meeting titles and the fact of recording are not for whoever the owner is sharing their screen with.
      window.setContentProtection(true);
      // Only the pill takes the pointer; the page says when it is over it.
      applyMouse();
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      if (process.platform === "darwin") window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      window.webContents.on("did-finish-load", send);
      window.on("close", (event) => { if (!disposed) { event.preventDefault(); act("dismiss"); } });
      window.on("closed", () => { window = null; });
      position();
      const target = window;
      void target.loadFile(join(here, "meeting-notice.html")).catch(error => {
        if (window !== target || disposed || target.isDestroyed()) return;
        onError?.("Could not load the meeting notice", error);
        target.destroy();
      });
    } else send();
  };
  /** The card's time is up: it does what its timeout says, as though clicked. */
  const expire = () => {
    if (!prompt || prompt.id !== expiry?.id) return;
    expiry = null;
    act(prompt.timeoutAction);
  };
  const hover = (resting) => {
    if (prompt?.hover === "ending") { holdEnding?.(resting); return; }
    if (!expiry || expiry.id !== prompt?.id) return;
    // Only a pause or a resume touches the clock: a leave that heard no hover on this card (it came in under a resting pointer) leaves it running.
    if (resting && expiry.at) {
      clearTimeout(expiryTimer);
      expiry = { id: expiry.id, left: Math.max(0, expiry.at - Date.now()) };
    } else if (!resting && expiry.left !== undefined) {
      clearTimeout(expiryTimer);
      const left = Math.max(expiry.left, AFTER_HOVER_MS);
      expiry = { id: expiry.id, at: Date.now() + left };
      expiryTimer = setTimeout(expire, left);
    }
    render();
  };
  const hidePrompt = () => {
    const event = prompt?.event;
    if (event) {
      hidden = [...hidden.filter((id) => id !== eventKey(event)), eventKey(event)].slice(-20);
      void dismiss(event.eventId).catch((error) => console.warn("Meeting dismissal wasn't saved:", error.message));
    }
    if (call.active) callHidden = true;
    error = "";
    render();
  };
  const snooze = () => {
    if (!prompt || !asking(prompt)) return;
    // The 15 s heartbeat brings it back once the snooze is over.
    snoozed.set(prompt.event ? eventKey(prompt.event) : `call:${callId}`, Date.now() + SNOOZE_MS);
    render();
  };
  const begin = async (joinCall = false) => {
    if (!prompt || busy) return;
    const event = prompt.event;
    busy = true;
    error = "";
    errorJoined = joinCall;
    render();
    try {
      const result = await start(event ? { title: event.title, eventId: event.eventId, ...(joinCall && event.joinUrl ? { joinUrl: event.joinUrl } : {}) } : {});
      // The failure is said on this question, so it is not said again once the question goes.
      if (result?.error) { error = result.error; failureSeen = listening?.failedAt ?? listening?.error ?? null; }
      else {
        if (call.active) callHidden = true;
        if (event) hidden = [...hidden, eventKey(event)].slice(-20);
      }
    } catch { error = "Couldn't reach Perry. Is it running?"; }
    finally { busy = false; render(); }
  };
  const discardNow = () => {
    clearTimeout(undoTimer);
    if (!undoing) return;
    const id = undoing;
    undoing = null;
    void discard?.(id).catch((error) => console.warn("The meeting wasn't discarded:", error.message));
  };
  const asking = (card) => card.icon === "perry" && !card.meeting;
  const recording = (card) => card.id.startsWith("recording:");
  /** What the pill is showing, for the pet, who looks up at a question and nods at notes ready. */
  const showing = () => !prompt ? null : prompt.meeting ? "ready" : asking(prompt) ? "ask" : recording(prompt) ? "recording" : "other";
  /** What each button, key and timeout does, for the card on screen now. */
  const act = (name) => {
    if (!prompt || typeof name !== "string") return;
    const card = prompt;
    if ((name === "start" || name === "join") && asking(card)) void begin(name === "join");
    else if (name === "stop" && recording(card) && (card.primary?.name === "stop" || card.hover === "ending")) void stop?.();
    else if (name === "keep-going" && card.hover === "ending") keepGoing?.();
    else if (name === "keep" && card.ended) forget?.();
    else if (name === "discard" && card.ended) {
      discardNow();
      undoing = card.ended;
      undoTimer = setTimeout(() => { discardNow(); render(); }, UNDO_DISCARD_MS);
      forget?.();
      render();
    } else if (name === "undo" && card.undoing) {
      clearTimeout(undoTimer);
      undoing = null;
      render();
    } else if (name === "dismiss" && card.undoing) {
      discardNow();
      render();
    } else if (name === "view" && card.meeting) { ready = null; open(`/meetings/${card.meeting}`); render(); }
    else if (name === "view" && recording(card)) open(listening?.id ? `/meetings/${listening.id}` : "/meetings");
    else if (name === "dismiss" && card.ended) forget?.();
    else if (name.startsWith("fix:") && (recording(card) || card.failed || asking(card))) fix?.(name.slice(4));
    else if (name === "retry" && card.failed) { failureSeen = listening?.failedAt ?? listening?.error ?? null; void start({}); render(); }
    else if (name === "dismiss" && card.failed) { failureSeen = listening?.failedAt ?? listening?.error ?? null; render(); }
    else if (name === "dismiss" && card.meeting) { ready = null; render(); }
    else if (name === "dismiss" && asking(card)) hidePrompt();
  };
  const action = (event, name, id) => {
    if (event.sender !== window?.webContents) return;
    // The page says when the pointer is over the pill: only then does the window take clicks.
    if (name === "hover" || name === "leave") { solid = name === "hover"; applyMouse(); }
    if (!prompt || id !== prompt.id) return;
    if (name === "hover" || name === "leave") hover(name === "hover");
    else if (name === "menu") {
      const card = prompt;
      if (card.menu?.kind !== "ask") {
        void recordingMenu(id);
        return;
      }
      Menu.buildFromTemplate([
        ...(card.menu.joinUrl ? [{ label: "Take notes without joining", click: () => { if (prompt?.id === id) void begin(false); } }] : []),
        { label: "Snooze for 2 min", click: () => { if (prompt?.id === id) snooze(); } },
        { label: "Open Meetings", click: () => open("/meetings") },
        { type: "separator" },
        { label: "Not now", click: () => { if (prompt?.id === id) hidePrompt(); } },
      ]).popup({ window });
    } else act(name);
  };
  /** While recording: the speech model, the microphones there are (to switch to one at once), and the live notes. */
  const recordingMenu = async (id) => {
    const card = prompt;
    const mics = phase === "listening" ? await microphones?.().catch(() => null) : null;
    if (!window || window.isDestroyed() || prompt?.id !== id) return;
    const choose = (name) => () => { void useMicrophone?.(name); };
    Menu.buildFromTemplate([
      ...(card.menu?.speech ? [{ label: card.menu.speech, enabled: false }, { type: "separator" }] : []),
      ...(mics ? [
        { label: "Microphone", enabled: false },
        { label: "Computer's default", type: "radio", checked: !mics.preferred, click: choose("") },
        ...mics.names.map((name) => ({ label: name, type: "radio", checked: mics.preferred === name, click: choose(name) })),
        { type: "separator" },
      ] : []),
      { label: "Open live notes", click: () => open(listening?.id ? `/meetings/${listening.id}` : "/meetings") },
    ]).popup({ window });
  };
  ipcMain.on("meeting-notice:action", action);
  ipcMain.on("meeting-notice:move", move);
  ipcMain.on("meeting-notice:shape", reshape);
  screen.on("display-metrics-changed", metricsChanged);
  screen.on("display-removed", displaysChanged);
  const timer = setInterval(render, 15_000);
  return {
    configure(next) {
      if (!next || !Array.isArray(next.upcoming)) return;
      config = { paused: next.paused === true, headsUp: next.headsUp === true, notice: next.notice === true,
        upcoming: next.upcoming.filter((event) => typeof event.eventId === "string" && typeof event.title === "string" && Number.isFinite(event.startsAt) && Number.isFinite(event.endsAt)).slice(0, 20) };
      receivedAt = Date.now();
      hidden = hidden.filter((id) => config.upcoming.some((event) => eventKey(event) === id));
      render();
    },
    call(next) { if (!next.active) callHidden = false; if (next.active && !call.active) callId++; call = next; render(); },
    listening(state) {
      phase = state.phase;
      listening = state;
      if (state.id && !recorded.includes(state.id)) recorded = [...recorded, state.id].slice(-10);
      render();
    },
    /** The pet's repair of the pointer's hook on Windows (pet/main.js applyMouse): it comes back only once no window forwards. */
    reforward(between) {
      const forwarding = Boolean(window && !window.isDestroyed() && prompt && !solid && process.platform !== "linux");
      if (forwarding) window.setIgnoreMouseEvents(true, { forward: false });
      between();
      if (forwarding) window.setIgnoreMouseEvents(true, { forward: true });
    },
    /** The Notetaker shortcut, pressed while a question is up: it answers the question, keeping the calendar meeting's title. */
    answer() {
      if (!prompt || !asking(prompt)) return false;
      void begin(false);
      return true;
    },
    /** The pet's page saw a meeting's notes written: said once, and only for one this pet recorded. */
    written(next) {
      if (!next || typeof next.id !== "string" || typeof next.title !== "string") return;
      if (!recorded.includes(next.id) || announced.includes(next.id)) return;
      announced = [...announced, next.id].slice(-20);
      ready = { id: next.id, title: next.title };
      render();
    },
    dispose() {
      discardNow();
      disposed = true;
      clearInterval(timer);
      clearTimeout(expiryTimer);
      clearTimeout(hideTimer);
      clearInterval(pointerTimer);
      clearTimeout(shapeTimer);
      ipcMain.off("meeting-notice:shape", reshape);
      ipcMain.off("meeting-notice:action", action);
      ipcMain.off("meeting-notice:move", move);
      screen.off("display-metrics-changed", metricsChanged);
      screen.off("display-removed", displaysChanged);
      window?.destroy();
      window = null;
      config = null;
      hidden = [];
      snoozed = new Map();
      recorded = [];
      announced = [];
    },
  };
}

/**
 * The tray icon with a red dot in its lower right corner, for while notes are being taken; a transparent ring round
 * the dot keeps it apart from the icon. Made from each of the icon's resolutions (icon.png and icon@2x.png).
 */
export function recordingTrayIcon(path) {
  const icon = nativeImage.createFromPath(path);
  const marked = nativeImage.createEmpty();
  for (const scaleFactor of icon.getScaleFactors()) {
    const pixels = Buffer.from(icon.toBitmap({ scaleFactor }));
    // The bitmap is in pixels; getSize answers in points on some versions. Take the one the bitmap's length agrees with.
    const points = icon.getSize();
    const { width, height } = [icon.getSize(scaleFactor), { width: Math.round(points.width * scaleFactor), height: Math.round(points.height * scaleFactor) }]
      .find((size) => size.width * size.height * 4 === pixels.length) ?? {};
    if (!width) continue;
    const radius = width * 0.22;
    const cut = radius + width * 0.09;
    const cx = width - radius - width * 0.02;
    const cy = height - radius - height * 0.02;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (distance > cut) continue;
        const at = (y * width + x) * 4;
        // Chromium's bitmaps are BGRA, alpha premultiplied: #FF3B30, or nothing in the ring.
        if (distance <= radius) pixels.set([0x30, 0x3b, 0xff, 0xff], at);
        else pixels.set([0, 0, 0, 0], at);
      }
    }
    marked.addRepresentation({ scaleFactor, width, height, buffer: pixels });
  }
  // No resolution could be read: the plain icon, rather than none in the tray.
  return marked.isEmpty() ? icon : marked;
}
