/**
 * Hold-to-talk: hold a global hotkey, speak, let go, and what was said goes to
 * the chat open in the desktop window, or a new one. A small pill at the bottom
 * of the screen shows the sound as it is heard, then "Transcribing…", then
 * where it went.
 *
 * Nothing here is a second way of doing anything Perry already does:
 *   keys        the pet's hotkey (../voice.js), a second one of it;
 *   microphone  the meetings' listening page (../meeting-page.js and its
 *               worklet), which the pill's page (talk.html) loads;
 *   words       the meetings' Whisper worker (../listen-worker.js), on this
 *               computer, in the owner's speech language and model;
 *   sending     the dashboard's own createChat and sendChat.
 * The recording is never written to disk, and is let go once its words are sent.
 *
 * Where the keys cannot work (Wayland), or only a tap can (no key hook), it is
 * click to talk: the tray item or a tap starts, and again, or the pill's tick,
 * sends.
 *
 * Each time of talking has a page of its own, made ready before it is wanted
 * and destroyed after, so nothing of one is left for the next.
 */

import { BrowserWindow, clipboard, ipcMain, screen, shell, utilityProcess } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { micTrouble, microphoneAllowed, settingsPage } from "../listen.js";
import { stopSpeechWorker } from "../transcriber.js";
import { hotkeys } from "../voice.js";
import { call, reachable } from "./server.js";
import { throttle } from "../throttle.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
/** As convex/lib/shortcuts.ts has it, until the dashboard says otherwise. */
export const DEFAULT_TALK_HOTKEY = "Control+Alt+Space";
/** Tried in turn when another app has the keys asked for and there are none to keep. */
const FALLBACK_HOTKEYS = [DEFAULT_TALK_HOTKEY, "Control+Alt+;", "Control+Alt+Shift+M"];
/** A shorter press than this is a slip of the keys: nothing is sent, nothing said. */
const SHORTEST_MS = 300;
/** Left listening this long, it sends what it has: a key whose release was missed does not record for ever. */
const LONGEST_MS = 5 * 60_000;
/** Heard a moment past letting go, so the end of the last word is in. */
const TAIL_MS = 150;
/** The listening page has this long to open the microphone, and to hand over its last words. */
const OPEN_MS = 15_000;
const CLOSE_MS = 3_000;
/** Nothing but digital silence this long: muted, blocked or the wrong device. */
const SILENT_MS = 2_500;
/** Listened at least this long with nothing at all arriving, letting go says so. */
const HEARD_NOTHING_MS = 1_000;
/** How long the pill stays: after sending, and after something went wrong (longer while there are words to retry). */
const SENT_MS = 3_000;
const NOTE_MS = 3_000;
const ERROR_MS = 20_000;
const UNSENT_MS = 5 * 60_000;
/** The model is let go of, and its memory with it, this long after it was last wanted. */
const IDLE_MS = 10 * 60_000;
const SPARE_MS = 60_000;
/** Whisper saying nothing this long (no words, no download) is stuck. */
const STUCK_MS = 120_000;
const SAMPLE_RATE = 16_000;
/** Whisper hears 30 seconds at a time, so what is said goes to it in pieces no longer than this. */
const PIECE = 28 * SAMPLE_RATE;
/** The pauses the listening page cuts out, put back short so words do not run together. */
const GAP = SAMPLE_RATE / 5;
/** The shortest word kept, in tenths of a second of sound: "yes" is about two. */
const SHORTEST_WORD = 2;
const MARGIN = 24;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** `promise`, or `fallback` once `ms` have passed. */
async function within(promise, ms, fallback) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

export function keysName(accelerator, platform = process.platform) {
  const mac = platform === "darwin";
  return accelerator.split("+").map((part) => ({ CommandOrControl: mac ? "Cmd" : "Ctrl", Control: "Ctrl", Alt: mac ? "Option" : "Alt", Super: mac ? "Cmd" : "Win" })[part] ?? part).join("+");
}

/** Global shortcuts do not reach an app on Wayland (nor does the key hook): the tray stands in for them. */
export const onWayland = (env = process.env, platform = process.platform) => platform === "linux" && (env.XDG_SESSION_TYPE === "wayland" || Boolean(env.WAYLAND_DISPLAY));

/**
 * `state` is desktop.json; `connection()` which Perry and key; `openRoute()` the
 * dashboard page on screen, or null; `open(route)` shows one; `microphone()` the
 * one the owner chose, by name; `onChange()` when the tray's items would differ.
 */
export function createTalk({ petDir, models, state, fetch, connection, openRoute, open, microphone, reportError, onChange }) {
  let disposed = false;
  /** The one being talked into, transcribed or sent, or still showing how it went. */
  let current = null;
  /** The page for the next time, loaded already so the pill and the microphone come at once. */
  let spare = null;
  let counter = 0;

  // --- The pill and its page ---------------------------------------------------

  function makePage() {
    const win = new BrowserWindow({
      width: 260, height: 60, show: false, frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
      // It never takes the keyboard from what the owner is in.
      focusable: false, title: "Perry: talk",
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: {
        preload: join(HERE, "talk-preload.cjs"), sandbox: true, contextIsolation: true, partition: "perry-talk",
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    if (process.platform === "darwin") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    const page = { win, ready: win.loadFile(join(HERE, "talk.html")) };
    page.ready.catch((error) => { if (!disposed && !win.isDestroyed()) reportError("Could not load the talk pill", error); });
    win.webContents.on("render-process-gone", (_event, { reason }) => {
      if (reason === "clean-exit") return;
      reportError(`Talk pill renderer exited (${reason})`);
      if (spare === page) spare = null;
      if (current?.page === page) end(current);
      else if (!win.isDestroyed()) win.destroy();
    });
    return page;
  }
  /** The spare page is a whole renderer held ready (tens of MB): kept for this long after it was last made ready, then let go; the next talk makes one on the spot. */
  let spareTimer = null;
  const dropSpare = () => {
    clearTimeout(spareTimer);
    spareTimer = null;
    if (spare && !spare.win.isDestroyed()) spare.win.destroy();
    spare = null;
  };
  const prepare = () => {
    if (disposed || connection().mode === "unpaired") return;
    if (!spare || spare.win.isDestroyed()) spare = makePage();
    clearTimeout(spareTimer);
    spareTimer = setTimeout(dropSpare, SPARE_MS);
  };
  const takePage = () => {
    const page = spare && !spare.win.isDestroyed() ? spare : makePage();
    clearTimeout(spareTimer);
    spareTimer = null;
    spare = null;
    return page;
  };

  /** At the bottom middle of the screen the pointer is on, as big as the pill says it is. */
  function place(session, width, height) {
    const { win } = session.page;
    if (win.isDestroyed()) return;
    const area = session.area;
    win.setBounds({ x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + area.height - height - MARGIN), width, height });
  }

  /** What the pill shows. */
  const view = (session) => ({
    phase: session.phase,
    mode: session.mode,
    target: session.targetName,
    text: session.text ?? "",
    detail: session.detail ?? "",
    silent: Boolean(session.silent),
    reconnecting: Boolean(session.reconnecting),
    progress: session.progress ?? null,
    nudged: Boolean(session.nudged),
    buttons: session.buttons ?? [],
  });
  const render = (session) => {
    if (session.over || current !== session || session.page.win.isDestroyed()) return;
    session.page.win.webContents.send("talk:state", view(session));
  };
  const set = (session, patch) => {
    if (session.over) return;
    const before = session.phase;
    Object.assign(session, patch);
    render(session);
    if (session.phase !== before) onChange();
  };

  const run = (session, script) => session.page.win.isDestroyed()
    ? Promise.reject(new Error("The pill closed."))
    : session.page.win.webContents.executeJavaScript(script, true);

  // --- Whisper -----------------------------------------------------------------

  let worker = null;
  let workerFor = "";
  let job = null;
  const queue = [];
  let idleTimer = null;
  let stuckTimer = null;
  const files = new Map();

  function killWorker() {
    const gone = worker;
    worker = null;
    clearTimeout(stuckTimer);
    files.clear();
    stopSpeechWorker(gone);
  }
  const idleLater = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!job && !queue.length) killWorker(); }, IDLE_MS);
  };
  /** The worker for these speech settings, forked if need be. Not asked while it is writing something down. */
  function speaker(speech) {
    const key = `${speech.model}/${speech.language}`;
    if (worker && workerFor !== key) killWorker();
    if (!worker) {
      const forked = utilityProcess.fork(join(petDir, "listen-worker.js"), [models, speech.language, speech.model], {
        serviceName: "Perry talk", stdio: "ignore", allowLoadingUnsignedLibraries: true,
        env: { ...process.env, PERRY_VOICE_MODEL: process.env.PERRY_VOICE_MODEL ?? `onnx-community/whisper-${speech.model}` },
      });
      forked.on("message", (message) => { if (worker === forked) heardBack(message); });
      forked.once("error", () => reportError("The talk transcription worker failed"));
      forked.on("exit", () => {
        if (worker !== forked) return;
        worker = null;
        finishJob(null, new Error("Writing it down stopped unexpectedly."));
      });
      worker = forked;
      workerFor = key;
    }
    idleLater();
    return worker;
  }
  const watchForStuck = () => {
    clearTimeout(stuckTimer);
    stuckTimer = setTimeout(() => {
      killWorker();
      finishJob(null, new Error("Writing it down took too long."));
    }, STUCK_MS);
  };
  function finishJob(text, error) {
    const done = job;
    job = null;
    clearTimeout(stuckTimer);
    if (done) error ? done.reject(error) : done.resolve(text);
    pump();
    // Nothing left to write down: the worker goes after a while, even if the timer ran out while it was busy.
    if (worker && !job && !disposed) idleLater();
  }
  function heardBack(message) {
    if (!job) return;
    if (message.type === "progress") {
      watchForStuck();
      files.set(message.file, message);
      const all = [...files.values()];
      const progress = all.reduce((sum, file) => sum + file.loaded, 0) / Math.max(1, all.reduce((sum, file) => sum + file.total, 0));
      if (current === job.session) set(current, { progress: progress < 1 ? progress : null });
      return;
    }
    if (message.seq !== job.seq) return;
    if (message.type === "done") finishJob(message.text);
    else finishJob(null, new Error("The voice model couldn't be loaded or run. Perry downloads it once, so check the internet connection."));
  }
  function pump() {
    if (job || !queue.length || disposed) return;
    const next = queue.shift();
    if (next.session.over) {
      next.resolve("");
      return pump();
    }
    job = next;
    try {
      speaker(job.speech).postMessage({ seq: job.seq, samples: job.samples });
      watchForStuck();
    } catch (error) {
      finishJob(null, error instanceof Error ? error : new Error(String(error)));
    }
  }
  async function transcribe(session, samples) {
    const speech = await session.speech;
    // Disposed or over while the settings were asked: nothing would ever take it from the queue.
    if (disposed || session.over) return "";
    return await new Promise((resolve, reject) => {
      queue.push({ session, samples, speech, seq: ++counter, resolve, reject });
      pump();
    });
  }

  /** The pieces heard, with short pauses between them, as one piece for Whisper. */
  function stitch(chunks) {
    const samples = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length + GAP, 0));
    let at = 0;
    for (const chunk of chunks) {
      samples.set(chunk, at);
      at += chunk.length + GAP;
    }
    return samples;
  }
  /** What is waiting goes to be written down; its words are collected on letting go. */
  function piece(session) {
    if (!session.waiting.length) return;
    const samples = stitch(session.waiting);
    session.waiting = [];
    session.waitingLength = 0;
    session.pieces.push(samples);
    const words = transcribe(session, samples);
    // Looked at once all is said; a failure before then is not unhandled.
    words.catch(() => {});
    session.words.push(words);
  }

  // --- Perry -------------------------------------------------------------------

  /** One call to Perry. Nothing is sent, and no key with it, until the address is known to be this computer's Perry. */
  const ask = async (session, path, args) => {
    const found = await session.reach;
    if (found !== "ok") throw new Error(found === "other" ? "A different Perry answers, so nothing was sent." : "Perry isn't running. Start it, then try again.");
    return (await call(fetch, session.connection, path, args, session.abort.signal)).value;
  };
  const reach = (session) => { session.reach = reachable(fetch, session.connection, session.abort.signal).catch(() => "down"); };

  /** The chat on screen in the desktop window, when it is one the owner writes in; otherwise a new one. */
  async function findTarget(session) {
    const match = /^\/chat\/([^/?#]+)/.exec(openRoute() ?? "");
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    try {
      const chat = await ask(session, "dashboard:getChat", { id });
      return chat && !chat.contact ? { id, title: chat.title } : null;
    } catch {
      // Perry can't be asked just now: it is still the chat on screen, and sending will say if it can't.
      return { id, title: "the open chat" };
    }
  }

  const speechSettings = async (session) => {
    const speech = (await ask(session, "meetings:settings", {}).catch(() => null))?.speech;
    return { model: speech?.model ?? "small", language: speech?.language ?? "en" };
  };

  async function send(session) {
    set(session, { phase: "sending", buttons: [], detail: "" });
    // Asked again now: Perry may have stopped, or another taken its address, since the talking began.
    reach(session);
    const target = await session.target;
    session.chatId ??= target?.id ?? await ask(session, "dashboard:createChat", { requestId: session.requestId });
    // Ended while the chat was made (another Perry or key): what was said is not sent there.
    if (session.over) return;
    await ask(session, "dashboard:sendChat", { id: session.chatId, text: session.said, requestId: session.requestId });
  }

  /** Write down what was heard (once), and send it. Also what "Try again" does. */
  async function deliver(session) {
    clearTimeout(session.hideTimer);
    try {
      if (!session.said) {
        set(session, { phase: "transcribing", buttons: ["cancel"], detail: "" });
        // Asked again after a failure: every piece again.
        const words = session.words.length ? session.words : session.pieces.map((samples) => transcribe(session, samples));
        session.words = [];
        const said = (await Promise.all(words)).map((text) => text.trim()).filter(Boolean).join(" ");
        if (session.over) return;
        if (!said) return note(session, "Didn't catch anything. Try again.");
        session.said = said;
        session.pieces = [];
      }
      await send(session);
      if (session.over) return;
      const name = (await session.target)?.title ?? "a new chat";
      set(session, { phase: "sent", text: `Sent to ${name}`, detail: session.said, buttons: ["open"], progress: null });
      session.hideTimer = setTimeout(() => end(session), SENT_MS);
      prepare();
    } catch (error) {
      if (session.over) return;
      session.words = [];
      fail(session, error instanceof Error ? error.message : String(error), { retry: true });
    }
  }

  // --- One time of talking -----------------------------------------------------

  /** Stop hearing; the pill stays to say how it went. */
  const closeMicrophone = (session) => {
    if (!session.listening) return;
    session.listening = false;
    void run(session, "window.perryListen?.stop()").catch(() => {});
  };
  const clearTimers = (session) => {
    clearTimeout(session.longestTimer);
    clearTimeout(session.silentTimer);
    clearTimeout(session.hideTimer);
    clearTimeout(session.nudgeTimer);
  };
  /**
   * Over: the page goes, and with it the microphone and anything not yet sent. `keysGoOn` when this makes way for
   * another that the keys have just started.
   */
  function end(session, { keysGoOn = false } = {}) {
    if (session.over) return;
    session.over = true;
    session.abort.abort();
    clearTimers(session);
    session.closed?.();
    session.waiting = [];
    session.pieces = [];
    session.words = [];
    if (!session.page.win.isDestroyed()) session.page.win.destroy();
    if (current === session) {
      current = null;
      if (!keysGoOn) keys?.done();
    }
    prepare();
    onChange();
  }

  function note(session, text) {
    closeMicrophone(session);
    clearTimers(session);
    set(session, { phase: "note", text, detail: "", buttons: ["close"], progress: null });
    session.hideTimer = setTimeout(() => end(session), NOTE_MS);
    prepare();
  }

  function fail(session, message, { fix, retry } = {}) {
    if (session.over) return;
    closeMicrophone(session);
    clearTimers(session);
    keys?.done();
    session.fix = fix && settingsPage(fix) ? fix : null;
    const canRetry = Boolean(retry && (session.said || session.pieces.length));
    set(session, {
      phase: "error", text: message, detail: session.said ?? "", progress: null,
      buttons: [...(session.fix ? ["fix"] : []), ...(canRetry ? ["retry"] : []), ...(session.said ? ["copy"] : []), "close"],
    });
    session.hideTimer = setTimeout(() => end(session), canRetry || session.said ? UNSENT_MS : ERROR_MS);
    prepare();
  }

  /** A second press while the last one is on its way: it says so, and nothing is recorded. */
  function nudge(session) {
    clearTimeout(session.nudgeTimer);
    set(session, { nudged: true });
    session.nudgeTimer = setTimeout(() => set(session, { nudged: false }), 1_500);
  }

  /** Start listening. `mode`: "hold" (letting go sends) or "toggle" (a second tap or click sends). */
  async function begin(mode) {
    if (disposed) return;
    if (current) {
      if (current.phase === "opening" || current.phase === "listening") return;
      if (current.phase === "transcribing" || current.phase === "sending") {
        keys?.done();
        return nudge(current);
      }
      end(current, { keysGoOn: true });
    }
    const page = takePage();
    // The page that listens runs at full speed for as long as this talk lasts; the spare one waits throttled. It goes
    // with the page, which end() destroys.
    throttle(page.win).hold("talking");
    const session = current = {
      phase: "opening", mode, page, connection: connection(), startedAt: Date.now(), over: false, listening: false,
      area: screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
      abort: new AbortController(), reach: null, requestId: randomUUID(), targetName: "", target: null, speech: null,
      waiting: [], waitingLength: 0, pieces: [], words: [], said: "", chatId: null,
      stopAsked: false, micAt: 0, signal: false, silent: false, reconnecting: false,
      longestTimer: null, silentTimer: null, hideTimer: null, nudgeTimer: null, closed: null,
    };
    session.buttons = ["cancel", ...(mode === "toggle" ? ["send"] : [])];
    onChange();
    try {
      await session.page.ready;
      if (session.over) return;
      place(session, 260, 60);
      session.page.win.showInactive();
      render(session);
      if (session.connection.mode === "unpaired") return fail(session, "Pair this computer with your Perry first, from the Perry window.");
      reach(session);
      session.speech = speechSettings(session);
      // The model loads while the owner is speaking, not after.
      void session.speech.then((speech) => { if (!session.over && !job) speaker(speech).postMessage({ warm: true }); }).catch((error) => reportError("Could not load the voice model", error));
      session.target = findTarget(session);
      void session.target.then((target) => set(session, { targetName: target?.title ?? "New chat" }));
      let asked = false;
      const allowed = await microphoneAllowed((asking) => {
        if (!asking) return;
        asked = true;
        set(session, { detail: "Choose Allow in the macOS prompt." });
      });
      if (session.over) return;
      if (asked && allowed && session.stopAsked) {
        keys?.done();
        return note(session, "The microphone is allowed now. Talk again.");
      }
      if (!allowed) {
        const trouble = micTrouble("blocked");
        return fail(session, trouble.error, trouble);
      }
      session.listening = true;
      const options = JSON.stringify({ microphone: microphone(), shortest: SHORTEST_WORD });
      const opened = await within(run(session, `window.perryListen.start(${options})`), OPEN_MS, { mic: "TimeoutError: the microphone did not open" });
      if (session.over) return;
      if (opened.mic !== "live") {
        const trouble = micTrouble(opened.mic);
        return fail(session, trouble.error, trouble);
      }
      session.micAt = Date.now();
      set(session, { phase: "listening", detail: "" });
      session.longestTimer = setTimeout(() => void finish(), LONGEST_MS);
      session.silentTimer = setTimeout(() => { if (!session.signal) set(session, { silent: true }); }, SILENT_MS);
      if (session.stopAsked) void finish();
    } catch (error) {
      if (session.over) return;
      reportError("Could not start listening", error);
      fail(session, "Perry couldn't start listening. Try again.");
    }
  }

  /** Let go (or the tick): stop listening, write it down and send it. */
  async function finish() {
    const session = current;
    if (!session || (session.phase !== "opening" && session.phase !== "listening")) return;
    keys?.done();
    if (Date.now() - session.startedAt < SHORTEST_MS) return end(session);
    // Still opening: it is stopped as soon as it has opened.
    if (session.phase === "opening") {
      session.stopAsked = true;
      return;
    }
    clearTimers(session);
    set(session, { phase: "transcribing", buttons: ["cancel"], silent: false, reconnecting: false });
    try {
      await wait(TAIL_MS);
      if (session.over) return;
      session.listening = false;
      // Its last words come on the same pipe, before it says it has closed.
      const closed = new Promise((resolve) => { session.closed = resolve; });
      void run(session, "window.perryListen.stop()").catch(() => session.closed?.());
      await within(closed, CLOSE_MS);
      if (session.over) return;
      session.closed = null;
      piece(session);
      if (!session.pieces.length) {
        if (!session.signal && Date.now() - session.micAt >= HEARD_NOTHING_MS) {
          const fix = process.platform === "darwin" || process.platform === "win32" ? "privacy" : "sound";
          return fail(session, "The microphone sent only silence. It may be muted, the wrong one, or blocked in your system's settings.", { fix });
        }
        return note(session, "Didn't hear anything. Try again.");
      }
      // The next one is made ready while this one is written down.
      prepare();
      await deliver(session);
    } catch (error) {
      if (session.over) return;
      reportError("Could not finish listening", error);
      fail(session, "Perry couldn't finish listening. Try again.");
    }
  }

  /** Esc, the cross, or the tray: nothing more is done with it. One already on its way cannot be called back. */
  function cancel() {
    if (current && current.phase !== "sending") end(current);
  }

  // --- What the pill asks --------------------------------------------------------

  const from = (event) => current && !current.page.win.isDestroyed() && event.sender === current.page.win.webContents ? current : null;
  const heard = (event, chunk) => {
    const session = from(event);
    if (!session || !(chunk?.samples instanceof Float32Array) || !["opening", "listening", "transcribing"].includes(session.phase)) return;
    session.signal = true;
    if (session.waitingLength + chunk.samples.length > PIECE) piece(session);
    session.waiting.push(chunk.samples);
    session.waitingLength += chunk.samples.length + GAP;
  };
  const status = (event, report) => {
    const session = from(event);
    if (!session) return;
    if (report?.signal?.mic) {
      session.signal = true;
      if (session.silent) set(session, { silent: false });
    }
    if (report?.mic && session.phase === "listening") set(session, { reconnecting: report.mic === "reconnecting" });
    if (report?.closed) session.closed?.();
  };
  const act = (event, name) => {
    const session = from(event);
    if (session) perform(session, name);
  };
  function perform(session, name) {
    if (session.over) return;
    if (name === "cancel") cancel();
    else if (name === "close") end(session);
    else if (name === "send") void finish();
    else if (name === "retry" && session.phase === "error") {
      session.connection = connection();
      void deliver(session);
    } else if (name === "copy" && session.said) {
      clipboard.writeText(session.said);
      end(session);
    } else if (name === "fix" && session.fix) {
      void shell.openExternal(settingsPage(session.fix)).catch((error) => reportError("Could not open the settings page", error));
    } else if (name === "open" && session.chatId) {
      open(`/chat/${encodeURIComponent(session.chatId)}`);
      end(session);
    }
  }
  const size = (event, width, height) => {
    const session = from(event);
    if (session && Number.isFinite(width) && Number.isFinite(height)) place(session, Math.round(Math.min(Math.max(width, 80), 480)), Math.round(Math.min(Math.max(height, 40), 240)));
  };
  ipcMain.on("talk:chunk", heard);
  ipcMain.on("talk:status", status);
  ipcMain.on("talk:action", act);
  ipcMain.on("talk:size", size);
  ipcMain.handle("talk:state", (event) => {
    const session = from(event);
    return session ? view(session) : null;
  });

  // --- The keys ------------------------------------------------------------------

  const wayland = onWayland();
  /** Set while the tray item starts it through the keys, so that Esc cancels it too. */
  let clicked = false;
  const keys = wayland ? null : hotkeys((type) => {
    if (type === "start") void begin(!clicked && keys.hold() === null ? "hold" : "toggle");
    else if (type === "stop") void finish();
    else cancel();
  }, { holdMs: SHORTEST_MS, tap: "cancel", fakeName: "perryFakeTalkKeys" });
  /** The keys asked for last (Settings), and whether another app had them. */
  let asked = null;
  let taken = false;

  function setHotkey(wanted) {
    if (!keys || disposed || typeof wanted !== "string" || wanted === asked) return;
    asked = wanted;
    // Kept for the next launch; a desktop.json that can't be written still gets the keys now.
    try {
      if (state.read().talkHotkey !== wanted) state.save({ talkHotkey: wanted });
    } catch (error) {
      reportError("Could not save the talk keys", error);
    }
    taken = Boolean(keys.change(wanted).error);
    if (!keys.current()) FALLBACK_HOTKEYS.find((other) => keys.change(other).hotkey);
    onChange();
  }

  /** The tray's item: talk, or if already listening, send. */
  function click() {
    if (current?.phase === "opening" || current?.phase === "listening") return void finish();
    if (!keys?.current()) return void begin("toggle");
    clicked = true;
    try {
      // As a tap of the keys, where Esc cancels; keys that still think they are listening are told otherwise first.
      keys.done();
      keys.start();
    } finally {
      clicked = false;
    }
  }

  /** What stands in the way of holding the keys, for the tray to say. */
  function trouble() {
    if (wayland) return "No hotkey on Wayland: click Talk to Perry";
    const on = keys.current();
    if (!on) return "Talk's keys are taken: change them in Settings";
    if (taken) return `${keysName(asked)} is taken: using ${keysName(on)}`;
    const hold = keys.hold();
    if (hold === "access") return "Holding the keys needs Accessibility for Electron";
    if (hold) return "Can't hear keys come up here: tap, then tap again";
    return null;
  }

  function menu() {
    if (current?.phase === "opening" || current?.phase === "listening") {
      return [{ label: "Send what you said", click: () => void finish() }, { label: "Cancel talking", click: cancel }];
    }
    if (current?.phase === "transcribing" || current?.phase === "sending") return [{ label: "Talk to Perry: sending…", enabled: false }];
    // The pill takes no focus, so what it offers after a failure is here too, for the keyboard.
    const session = current;
    const recover = session?.phase === "error" ? [
      ...(session.buttons.includes("retry") ? [{ label: "Try sending again", click: () => perform(session, "retry") }] : []),
      ...(session.buttons.includes("copy") ? [{ label: "Copy what you said", click: () => perform(session, "copy") }] : []),
    ] : [];
    const on = keys?.current();
    const why = trouble();
    return [
      { label: `Talk to Perry${on ? ` (${keys.hold() ? "tap" : "hold"} ${keysName(on)})` : ""}`, enabled: connection().mode !== "unpaired", click },
      ...(why ? [{ label: why, enabled: false }] : []),
      ...recover,
    ];
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (current) end(current);
    dropSpare();
    clearTimeout(idleTimer);
    killWorker();
    job?.resolve("");
    job = null;
    for (const waiting of queue.splice(0)) waiting.resolve("");
    keys?.dispose();
    ipcMain.off("talk:chunk", heard);
    ipcMain.off("talk:status", status);
    ipcMain.off("talk:action", act);
    ipcMain.off("talk:size", size);
    ipcMain.removeHandler("talk:state");
  }

  setHotkey(state.read().talkHotkey ?? DEFAULT_TALK_HOTKEY);
  prepare();

  return {
    menu,
    click,
    cancel,
    setHotkey,
    dispose,
    /** Whether what the owner is saying, or has said and not yet sent, would be lost now. */
    talking: () => ["opening", "listening", "transcribing", "sending"].includes(current?.phase),
    /** Another Perry or key: what was being said was for the one before. */
    reset: () => {
      // Unlike Esc, also one on its way: what it has not yet asked of the old Perry is not asked.
      if (current) end(current);
      dropSpare();
      prepare();
    },
    /** For the end-to-end check (artifacts/desktop-app). */
    inspect: () => ({
      view: () => current ? view(current) : null,
      pill: () => current?.page.win ?? null,
      spare: () => spare?.win ?? null,
      worker: () => worker?.pid ?? null,
      hotkey: () => keys?.current() ?? null,
      hold: () => keys?.hold() ?? null,
      chatId: () => current?.chatId ?? null,
    }),
  };
}
