/**
 * Listening to a call: both sides of it, for the owner, with nothing added to
 * the call. Only the owner starts it (his bubble, the Listen hotkey, his tray,
 * the dashboard); Perry has no tool for it, so nothing said to him, or in a
 * page he read, can turn it on. While it runs he shows it. Sound is never kept:
 * words go to Perry's server as they are made, and a crash loses only what was
 * being said.
 *
 * Three parts, and each can go without the others noticing:
 *   the hidden window (meeting.html)  hears, and cuts what it hears into chunks;
 *   the worker (listen-worker.js)     makes the chunks into words, one at a time;
 *   this, in his window's process     queues the chunks, and sends the words.
 *
 * The hidden window is not his page, which is replaced each time it reloads
 * (main.js, makeWindow), when Perry's server updates for one: the call goes on.
 *
 * On Windows and a Mac (14.2 or later) Electron hears what the computer plays.
 * On Linux it cannot, so only the microphone is heard, and the owner is told.
 * A Mac that has not allowed "System Audio Recording" gets an audio track that
 * has already ended, with no error: meeting-page.js looks, and the owner is
 * told that too rather than getting half a transcript.
 *
 * The microphone comes first and alone. The system is asked whether Perry may
 * use it before anything opens (on a Mac, the first time, with its own prompt),
 * so a refusal is a sentence naming the setting, not a silent transcript. It
 * opens while Perry's server makes the meeting, and listening begins the moment
 * it does; what the computer plays is asked for after that and never holds the
 * microphone up. A track being open is not taken as hearing: the page reports
 * what actually arrives, and the owner sees it (`hearing`, and a live meter).
 */

import { BrowserWindow, ipcMain, session as sessions, systemPreferences, utilityProcess } from "electron";
import { execFile, spawn } from "node:child_process";
import { release as osRelease } from "node:os";
import { join } from "node:path";
import { accumulator } from "./diarize.js";
import { readVoices, rememberOwner, saveMeeting } from "./voices.js";
import { throttle } from "./throttle.js";
import { stopSpeechWorker } from "./transcriber.js";

/** With this much sound waiting to be written down, the others' chunks are not cut into turns until the worker has caught up. */
const TURNS_WHILE_BEHIND_MS = 45_000;
/** The cloud's turn-taking waits this long for the voice models before taking the chunk whole. */
const SPLIT_MS = 60_000;
/** More sound than this waiting to be written down (a slow computer), and the oldest goes, and the owner is told. */
const MOST_BEHIND_MS = 15 * 60_000;
/** Words that could not be sent are tried again this often: Perry's server may be restarting. */
const RETRY_MS = 5_000;
/** After this long trying, words still unsent are given up on, so a stopped meeting does not hold on for ever. */
const GIVE_UP_MS = 10 * 60_000;
/** A meeting says it is still being listened to this often; one that stops saying so was cut off (convex/meetings.ts). */
const ALIVE_MS = 30_000;
/** Whisper falling over this many times in one meeting, it stays down. */
const MOST_CRASHES = 3;
const BATCH = 40;
/** The page's last words on stopping, waited for this long. */
const LAST_PAGE_WORDS_MS = 3_000;
/**
 * The call app let go of the microphone. Like Wispr Flow, Perry confirms it (the call probe polls every 10 s, so a
 * flicker shows again by then), waits for nobody to be talking, then counts down where the owner can keep going.
 * Within the first two minutes, talking puts the countdown off; after that it runs anyway. "Talking" is words being
 * written down, not sound: music or a video playing after the call is no reason to keep taking notes.
 */
const CALL_GONE_CONFIRM_MS = 10_000;
/** Words written this recently mean someone is still talking; it allows for a phrase being cut and transcribed. */
const SPOKE_RECENTLY_MS = 8_000;
const TALK_VETO_MS = 2 * 60_000;
const ENDING_MS = 15_000;
/** A countdown paused under the pointer gets at least this long once the pointer leaves. */
const ENDING_AFTER_HOLD_MS = 3_000;
/** Nobody heard for this long, Perry asks "Meeting still going?" and stops after this countdown unless told otherwise. */
const QUIET_CHECK_MS = 10 * 60_000;
const QUIET_ENDING_MS = 30_000;
/** The microphone saying nothing this long while the other side talks is worth telling the owner. */
const MIC_QUIET_MS = 3 * 60_000;
/** Digital silence from the microphone this long: muted, switched off, blocked by the system, or the wrong device. */
const MIC_SILENT_MS = 5_000;
/** Nothing loud enough to be speech this long after the microphone opened: worth a gentle "say something". */
const MIC_WAITING_MS = 20_000;
/** Speech heard this recently: Perry says he is hearing you. */
const HEARING_MS = 2_500;
/** A muted track (the system took the microphone for a moment) is worth saying after this long. */
const MIC_MUTED_MS = 2_000;
/** The last words written down show on the card this long. */
const LAST_WORDS_MS = 30_000;
/** What the computer plays, asked for once the microphone is going, has this long to answer. */
const SYSTEM_START_MS = 20_000;

/** Where each operating system keeps what stops Perry hearing: its microphone permission, and its sound input. */
const SETTINGS = {
  privacy: { darwin: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone", win32: "ms-settings:privacy-microphone" },
  sound: { darwin: "x-apple.systempreferences:com.apple.preference.sound?input", win32: "ms-settings:sound" },
  // macOS 14.2+: "Screen & System Audio Recording", whose "System Audio Recording Only" list is where Perry's computer-sound permission lives.
  systemAudio: { darwin: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture" },
};
/** The page to open for a problem, on this computer, if it has one. */
export const settingsPage = (fix) => SETTINGS[fix]?.[process.platform] ?? null;

/** Why the microphone would not open, as something the owner can act on, and which settings page fixes it. */
export function micTrouble(raw, platform = process.platform) {
  const name = /^(\w+Error)/.exec(raw ?? "")?.[1] ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || raw === "blocked") {
    return { error: platform === "darwin" ? "macOS isn't letting Perry use the microphone. Open System Settings → Privacy & Security → Microphone, turn on Electron, then start again."
      : platform === "win32" ? "Windows is blocking the microphone. Open Settings → Privacy & security → Microphone, turn on Microphone access and Let desktop apps access your microphone, then start again."
      : "The microphone was refused. Check that Perry may use it, then start again.", fix: "privacy" };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return { error: "No microphone was found. Plug one in or turn it on in your sound settings, then start again.", fix: "sound" };
  if (name === "NotReadableError" || name === "AbortError" || name === "TrackStartError") {
    return { error: platform === "win32" ? "Windows couldn't open the microphone. Another app may hold it in exclusive mode, or privacy settings block desktop apps. Check Settings → Privacy & security → Microphone, and the device's Advanced properties in Sound settings."
      : "The microphone couldn't be opened. Another app may be holding it, or it was just unplugged. Check your sound settings, then start again.", fix: platform === "win32" ? "privacy" : "sound" };
  }
  return { error: `The microphone couldn't be opened (${raw}).`, fix: "sound" };
}

/**
 * How the computer's sound can be heard, per system, from what Electron 44 / Chromium 148 can do (checked in its binaries):
 *  - Windows: WASAPI loopback through getDisplayMedia (`audio: "loopback"`, with the picture Chromium insists on).
 *  - macOS 14.2+: Chromium's CoreAudio tap, through the same call and the same handler, but audio only: it needs the
 *    "System Audio Recording" permission and no Screen Recording. Older macOS has no such API. Electron 44 has none of
 *    the ScreenCaptureKit flags (MacLoopbackAudioForScreenShare, MacSckSystemAudioLoopbackOverride), and the tap is on by default.
 *  - Linux: Chromium has no loopback (its PulseaudioLoopbackForScreenShare feature isn't in Electron's build), and hides
 *    the PulseAudio/PipeWire "monitor" sources from getUserMedia. Perry reads the default sink's monitor with `parec`
 *    instead (listenToMonitor), which PulseAudio and PipeWire's PulseAudio server both answer.
 * "tap" and "display" are for the page (getDisplayMedia); "monitor" is for this process; "" is none.
 */
export function loopbackMode(platform = process.platform, release = osRelease()) {
  if (platform === "win32") return "display";
  if (platform === "linux") return "monitor";
  if (platform !== "darwin") return "";
  // Darwin 23.2 is macOS 14.2, the first with the audio tap.
  const [major, minor] = release.split(".").map(Number);
  return major > 23 || (major === 23 && minor >= 2) ? "tap" : "";
}

/**
 * Why the computer's sound was not captured, as a code the dashboard and phone turn into words (heard.systemWhy), the
 * sentence for the pill, and which settings page helps. `raw` is what the page or capture said.
 */
export function systemTrouble(raw, platform = process.platform, mode = loopbackMode(platform)) {
  const name = /^(\w+Error)/.exec(raw ?? "")?.[1] ?? "";
  if (platform === "darwin" && !mode) return { why: "old-os", error: "The computer's sound needs macOS 14.2 or newer. Only your microphone is being recorded." };
  if (platform === "linux" && raw === "missing-tool") return { why: "missing-tool", error: "To record the computer's sound Perry needs `parec` (PulseAudio or PipeWire's pulseaudio-utils). Only your microphone is being recorded." };
  if (platform === "darwin" && (raw === "no audio" || name === "NotAllowedError" || name === "SecurityError")) {
    return { why: "permission", fix: "systemAudio", error: "macOS isn't letting Perry hear the computer's sound. Open System Settings → Privacy & Security → Screen & System Audio Recording, turn on Perry (or Electron) under System Audio Recording Only, then start again. Only your microphone is being recorded." };
  }
  if (platform === "win32" && name === "NotAllowedError") return { why: "windows-permission", error: "Windows wouldn't let Perry capture the computer's sound. Only your microphone is being recorded." };
  return { why: raw === "unsupported" ? "unsupported" : "failed", error: `The computer's sound couldn't be captured${raw && raw !== "unsupported" ? ` (${raw})` : ""}. Only your microphone is being recorded.` };
}

/** The monitor of the sound server's default output (`<sink>.monitor`), or PulseAudio's own alias when `pactl` can't say. */
function defaultMonitor() {
  return new Promise((resolve) => {
    execFile("pactl", ["info"], { timeout: 3000, env: { ...process.env, LC_ALL: "C" } }, (error, out) => {
      const sink = error ? null : /^Default Sink: (\S+)/m.exec(out)?.[1];
      resolve(sink ? `${sink}.monitor` : "@DEFAULT_MONITOR@");
    });
  });
}

/** A block's RMS as 0 to 1: the speech floor (-54 dBFS, meeting-page.js) is 0, ordinary talking (-20 dBFS) is 1. */
const soundLevel = (rms) => (rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 54) / 34)) : 0);

/**
 * Whether the system lets Perry use the microphone. A Mac asks the owner the first time, with its own prompt, which
 * `asking(true)` says is up; Windows has one switch for every desktop app. Elsewhere there is nothing to ask.
 */
export async function microphoneAllowed(asking = () => {}) {
  if (process.platform === "darwin") {
    let status = systemPreferences.getMediaAccessStatus("microphone");
    if (status === "not-determined") {
      asking(true);
      status = await systemPreferences.askForMediaAccess("microphone").then((granted) => granted ? "granted" : "denied", () => "denied");
      asking(false);
    }
    return status === "granted" || status === "unknown";
  }
  if (process.platform === "win32") return systemPreferences.getMediaAccessStatus("microphone") !== "denied";
  return true;
}

/**
 * `call(path, args)` calls Perry's server as his page does. `tell(state)` hears
 * each change: { phase: "off" | "starting" | "listening" | "stopping", id, title,
 * startedAt, mic, system, behindMs, droppedMs, progress, error }.
 */
export function listener({ here, models, voices = join(models, "..", "voices"), call, tell, onError, microphone, saveMicrophone }) {
  let current = null;
  let otherCall = null;
  /** Why the last one ended early, until the next begins; `fix` names the settings page that would help. */
  let lastError = null;
  let lastFix = null;
  let lastErrorAt = 0;
  /** The meeting that just ended, with how many words it heard, until the next begins. */
  let lastEnded = null;

  const view = () => current
    ? { phase: current.phase, id: current.id, title: current.title, startedAt: current.startedAt, mic: current.mic, system: current.system, behindMs: behind(current), droppedMs: current.droppedMs, callActive: otherCall, words: current.words, level: current.level ?? 0, speech: current.speech?.provider === "groq" ? "Whisper Large v3 · Cloud" : current.speech?.model === "large-v3-turbo" ? "Whisper Large v3 Turbo · Local" : "Whisper Small · Local", ...(current.speechError ? { error: current.speechError } : {}), ...(current.progress ? { progress: current.progress } : {}), ...(micQuiet(current) ? { micQuietMs: micQuiet(current) } : {}), ...(current.endingAt ? { endingAt: current.endingAt, ending: current.endingWhy } : current.endingLeft ? { endingLeft: current.endingLeft, ending: current.endingWhy } : {}),
      ...(current.asking ? { asking: current.asking } : {}), ...(current.micDevice ? { device: current.micDevice } : {}), ...(current.micFallback ? { fallback: true } : {}),
      ...(current.micError ? { micError: current.micError, fix: current.micFix } : {}), ...(current.systemError ? { systemError: current.systemError, systemFix: current.systemFix } : {}), ...hearing(current), ...(lastWords(current) ? { lastWords: lastWords(current) } : {}) }
    : { phase: "off", callActive: otherCall, ...(lastError ? { error: lastError, failedAt: lastErrorAt, ...(lastFix ? { fix: lastFix } : {}) } : {}), ...(lastEnded ? { ended: lastEnded } : {}) };
  /**
   * Whether Perry is actually hearing the microphone, from what arrives rather than from the track being open:
   * "hearing" (speech just now), "listening" (sound, no speech), "waiting" (nothing like speech since it opened),
   * "silent" (digital silence: muted, off, blocked or the wrong device), "muted" (the system paused the track),
   * "reconnecting" (the device went; another is being opened). `fix` names the settings page that would help.
   */
  function hearing(session) {
    if (session.phase !== "listening" || !session.micOpenedAt) return session.mic === "reconnecting" ? { hearing: "reconnecting" } : {};
    if (session.mic === "reconnecting") return { hearing: "reconnecting" };
    if (session.mic !== "live") return {};
    const now = Date.now();
    const since = session.micOpenedAt;
    if (session.micMuted && now - session.micMuted >= MIC_MUTED_MS) return { hearing: "muted", fix: "sound" };
    if (now - Math.max(since, session.signal?.mic ?? 0) >= MIC_SILENT_MS) return { hearing: "silent", fix: process.platform === "darwin" || process.platform === "win32" ? "privacy" : "sound" };
    const heard = session.heard?.mic ?? 0;
    if (now - heard < HEARING_MS) return { hearing: "hearing" };
    if (heard < since && now - since >= MIC_WAITING_MS) return { hearing: "waiting", fix: "sound" };
    return { hearing: "listening" };
  }
  /** The last words written down, while they are recent: the near-live transcript the card shows. */
  const lastWords = (session) => session.lastWords && Date.now() - session.lastWords.at < LAST_WORDS_MS ? { source: session.lastWords.source, text: session.lastWords.text } : null;
  /** How long the microphone has heard nothing while the computer's sound has, when that is long enough to say. */
  const micQuiet = (session) => {
    if (session.phase !== "listening" || session.mic !== "live" || session.system !== "live" || !session.heard) return 0;
    const now = Date.now();
    const mic = now - Math.max(session.startedAt, session.heard.mic ?? 0);
    return mic >= MIC_QUIET_MS && now - (session.heard.system ?? 0) < MIC_QUIET_MS ? mic : 0;
  };
  const report = () => tell(view());
  const behind = (session) => session.queue.reduce((sum, chunk) => sum + chunk.endMs - chunk.startMs, 0);

  function forkWorker(session) {
    const worker = utilityProcess.fork(join(here, "listen-worker.js"), [models, session.speech?.language ?? "en", session.speech?.model ?? "small"], {
      serviceName: "Perry listening", stdio: "ignore",
      // Electron's own .app on a Mac is signed ad hoc, and ONNX Runtime's library is not signed at all.
      allowLoadingUnsignedLibraries: true,
    });
    worker.on("message", (message) => onWorker(session, message));
    if (session.people?.length) worker.postMessage({ configure: { people: session.people } });
    // Electron emits exit after this event. The existing exit handler owns recovery.
    worker.once("error", () => onError?.("Pet transcription worker exited"));
    worker.on("exit", () => {
      if (session.worker !== worker) return;
      session.worker = null;
      if (current !== session) return;
      for (const answer of session.splits.values()) answer(null);
      session.splits.clear();
      session.crashes += 1;
      // The cloud writes the words down; this worker only tells the voices apart. Without it the words are the same, undivided.
      if (session.speech?.provider === "groq") {
        if (session.crashes > MOST_CRASHES) session.cluster = false;
        return;
      }
      // Fallen over, with a chunk in its hands: that one goes back first, and it starts again.
      if (session.writing) session.queue.unshift(session.writing);
      session.writing = null;
      if (session.crashes > MOST_CRASHES) {
        void end(session, "Perry's ears stopped working, so he stopped listening. What he wrote down so far is kept.");
        return;
      }
      forkWorker(session);
      pump(session);
    });
    session.worker = worker;
  }

  function onWorker(session, message) {
    if (current !== session || session.released) return;
    if (message.type === "progress") {
      session.files.set(message.file, message);
      const all = [...session.files.values()];
      session.progress = all.reduce((sum, file) => sum + file.loaded, 0) / Math.max(1, all.reduce((sum, file) => sum + file.total, 0));
      if (session.progress >= 1) delete session.progress;
      report();
      return;
    }
    // The cloud's chunk only asked where the voices change: its words come from the cloud, one call a turn.
    if (session.speech?.provider === "groq") {
      // Everything this worker answers is a split. One that came after its wait ended has nobody waiting: not a chunk's words.
      const asked = session.splits.get(message.seq);
      session.splits.delete(message.seq);
      if (message.type === "done" && message.state) learn(session, message);
      asked?.(message.type === "done" ? message : null);
      return;
    }
    onTranscript(session, message);
  }

  /** Local Whisper and the cloud both complete a chunk here. A speaker split alone never advances the queue. */
  function onTranscript(session, message) {
    if (current !== session || session.released) return;
    const chunk = session.writing;
    session.writing = null;
    if (message.type === "failed") {
      session.speechError = message.error;
      // Not this chunk's fault if it never got a model: then none will work, and it should say so.
      session.failures += 1;
      if (chunk) session.droppedMs += chunk.endMs - chunk.startMs;
      if (session.failures >= 3 && !session.wrote) {
        session.droppedMs += behind(session);
        session.queue.length = 0;
        const worker = session.worker;
        session.worker = null;
        stopSpeechWorker(worker);
        void end(session, `Perry couldn't start writing things down: ${message.error}`);
        return;
      }
    } else {
      session.speechError = null;
      session.wrote = true;
      session.spentMs += message.ms;
      session.heardMs += chunk ? chunk.endMs - chunk.startMs : 0;
      if (message.print && chunk) gatherOwner(session, chunk, message.print);
      if (message.state) learn(session, message);
      if (message.text && chunk) {
        session.unsent.push(...segmentsFrom(session, chunk, message));
        session.words += message.text.split(/\s+/).filter(Boolean).length;
        session.spokeAt = Date.now();
        session.lastWords = { source: chunk.source, text: message.text.slice(-160), at: session.spokeAt };
        if (session.unsent.length > 2_000) void end(session, "Perry's server has been unavailable too long. The saved transcript may contain gaps.");
        void flush(session);
      }
    }
    pump(session);
    settle(session);
  }

  /** The voices the owner has named, to know them by; none when the file is missing or damaged. */
  function remembered() {
    try {
      return Object.entries(readVoices(voices).people).map(([name, print]) => ({ name, vector: print.vector }));
    } catch (error) {
      console.error(`could not read the remembered voices: ${error}`);
      return [];
    }
  }

  /** The next chunk to the worker, when it has none. */
  function pump(session) {
    // Chunks heard before Perry's server answered wait for it: it says how they are to be written down.
    if (session.released || !session.id || session.writing || session.speechRetry || !session.queue.length) return;
    if (session.speech?.provider === "groq") {
      const chunk = session.writing = session.queue.shift();
      const started = Date.now();
      void writeInCloud(session, chunk).then((text) => {
        onTranscript(session, { type: "done", text, ms: Date.now() - started, segments: chunk.plan.filter((part) => part.text).map(({ seq, startMs, endMs, text, speaker }) => ({ seq, source: chunk.source, startMs, endMs, text, ...(speaker ? { speaker } : {}) })) });
      }, (error) => {
        if (session.released || current !== session) return;
        session.writing = null;
        const message = String(error?.message ?? error);
        if (/Add a Groq speech key|rejected the speech key|Cloud transcription is off|isn't recording that meeting|Groq transcription failed \(4(?!29)\d{2}\)/.test(message)) {
          session.speechBlocked = true;
          session.speechError = session.endError = message;
          session.droppedMs += behind(session) + chunk.endMs - chunk.startMs;
          session.queue.length = 0;
          void end(session, message);
          settle(session);
          return;
        }
        if (/Invalid speech chunk|16 kHz mono/.test(message)) {
          session.droppedMs += chunk.endMs - chunk.startMs;
          session.speechError = message;
          report();
          pump(session);
          settle(session);
          return;
        }
        session.queue.unshift(chunk);
        session.speechError = message;
        session.speechRetry = setTimeout(() => { session.speechRetry = null; pump(session); }, RETRY_MS);
        report();
        settle(session);
      });
      return;
    }
    if (!session.worker) return;
    session.writing = session.queue.shift();
    // The others on the call are cut into one voice's turns; the owner's own voice is only learned, for a phone to know them by.
    // Writing each turn on its own costs Whisper more than the chunk whole: a computer falling behind goes back to whole chunks.
    const mode = !session.cluster ? undefined : session.writing.source === "them" ? (behind(session) < TURNS_WHILE_BEHIND_MS ? "turns" : undefined) : session.memory ? "print" : undefined;
    session.worker.postMessage({ ...session.writing, mode, state: session.state, vocabulary: session.speech?.vocabulary });
  }

  /**
   * One chunk in the cloud's Whisper: the whole of it, or, for the others on the call, a call for each voice's turn
   * (the worker tells where the voices change, and who each is). A turn already answered is not asked again when the
   * chunk is retried. Gives the chunk's words; `chunk.plan` has each turn's.
   */
  async function writeInCloud(session, chunk) {
    chunk.plan ??= await planTurns(session, chunk);
    for (const part of chunk.plan) {
      if (session.released) return "";
      if (part.text !== undefined) continue;
      const audio = Buffer.alloc(part.samples.length * 2);
      for (let i = 0; i < part.samples.length; i++) audio.writeInt16LE(Math.round(Math.max(-1, Math.min(1, part.samples[i])) * 32767), i * 2);
      const { text } = await call("speech:transcribe", { id: session.id, seq: part.seq, source: chunk.source, startMs: part.startMs, endMs: part.endMs, audio: audio.toString("base64"), ...(part.speaker ? { speaker: part.speaker } : {}) });
      part.text = text;
    }
    return chunk.plan.map((part) => part.text).join(" ").trim();
  }

  /** A chunk's turns, each with its sound, time and speaker; the chunk whole, with none, when the voices cannot be told. */
  async function planTurns(session, chunk) {
    const whole = [{ seq: chunk.seq * 1000, startMs: chunk.startMs, endMs: chunk.endMs, samples: chunk.samples }];
    if (chunk.source !== "them" || !session.cluster) return whole;
    // A cloud meeting only needs a local worker once there are other voices.
    if (!session.worker) {
      try { forkWorker(session); } catch (error) {
        session.cluster = false;
        onError?.(`Could not start speaker detection: ${error}`);
        return whole;
      }
    }
    const answer = await new Promise((resolve) => {
      const timer = setTimeout(() => { session.splits.delete(chunk.seq); resolve(null); }, SPLIT_MS);
      session.splits.set(chunk.seq, (message) => { clearTimeout(timer); resolve(message); });
      session.worker.postMessage({ ...chunk, mode: "split", state: session.state });
    });
    if (!answer?.parts?.length) return whole;
    const length = chunk.endMs - chunk.startMs;
    const plan = [];
    for (const part of answer.parts) {
      const from = Math.max(0, Math.round(part.start * 1000));
      const to = Math.min(length, Math.round(part.end * 1000));
      // 16 samples a millisecond, exactly: the cloud checks the length against the times.
      if (to - from < 200) continue;
      const samples = new Float32Array((to - from) * 16);
      samples.set(chunk.samples.subarray(from * 16, to * 16));
      plan.push({ seq: chunk.seq * 1000 + plan.length, startMs: chunk.startMs + from, endMs: chunk.startMs + to, samples, ...(part.speaker ? { speaker: part.speaker } : {}) });
    }
    return plan.length ? plan : whole;
  }

  /** The meeting's speakers as the worker has them now: kept for the next chunk, and any new ones (or names found for them) told to the server. */
  function learn(session, message) {
    session.state = message.state;
    session.speakerPrints = message.prints;
    session.printsChanged = true;
    for (const part of message.parts ?? []) if (part.speaker && !session.known.has(part.speaker)) { session.known.add(part.speaker); session.introduced[part.speaker] = {}; }
    for (const found of message.found ?? []) if (found.name) session.introduced[found.id] = { name: found.name, recognised: true };
  }

  /** What a chunk's words are as segments: a turn each when its voices were told apart. */
  function segmentsFrom(session, chunk, message) {
    if (message.segments) return message.segments;
    const whole = () => [{ seq: chunk.seq * 1000, source: chunk.source, startMs: chunk.startMs, endMs: chunk.endMs, text: message.text }];
    if (chunk.source !== "them" || !message.parts?.length) return whole();
    const length = chunk.endMs - chunk.startMs;
    const segments = [];
    for (const part of message.parts) {
      const text = part.text?.trim();
      if (!text) continue;
      const from = Math.max(0, Math.round(part.start * 1000));
      segments.push({ seq: chunk.seq * 1000 + segments.length, source: "them", startMs: chunk.startMs + from, endMs: chunk.startMs + Math.max(from + 1, Math.min(length, Math.round(part.end * 1000))), text, ...(part.speaker ? { speaker: part.speaker } : {}) });
    }
    return segments.length ? segments : whole();
  }

  /** The owner's own voice, from what their microphone heard; a voice far from the rest (someone beside them) is left out. */
  function gatherOwner(session, chunk, print) {
    session.owner?.add(print, (chunk.endMs - chunk.startMs) / 1000);
  }

  /** Voiceprints kept for naming speakers later, and the owner's own voice, when the owner allows it. */
  function keepVoices(session) {
    // A meeting the owner deleted takes its voiceprints with it.
    if (!session.memory || !session.id || session.gone) return;
    try {
      if (session.speakerPrints && session.printsChanged) saveMeeting(voices, session.id, { speakers: session.speakerPrints });
      const owner = session.owner?.take();
      if (owner) rememberOwner(voices, owner);
      session.printsChanged = false;
    } catch (error) {
      console.error(`could not keep this meeting's voices: ${error}`);
    }
  }

  /** Send what is written; `gone` means the owner deleted the meeting while it ran, and that ends it. */
  async function flush(session) {
    if (session.flushing || session.released) return;
    session.flushing = true;
    clearTimeout(session.retry);
    try {
      while (session.unsent.length && !session.released) {
        const batch = session.unsent.slice(0, BATCH);
        const speakers = { ...session.introduced };
        const { gone } = await call("meetings:appendSegments", { id: session.id, segments: batch, droppedMs: session.droppedMs, ...(Object.keys(speakers).length ? { speakers } : {}) });
        session.unsent.splice(0, batch.length);
        // Told once: a name found later is another entry, and the owner's correction is not undone by sending the first again.
        for (const id of Object.keys(speakers)) if (session.introduced[id] === speakers[id]) delete session.introduced[id];
        if (gone) {
          session.unsent.length = 0;
          session.queue.length = 0;
          session.gone = true;
          if (current === session) void end(session);
          break;
        }
      }
    } catch (error) {
      if (!session.released) session.retry = setTimeout(() => { void flush(session); }, RETRY_MS);
      console.error(`could not send what was said yet: ${error}`);
    } finally {
      session.flushing = false;
    }
    settle(session);
  }

  /** Stopped, and everything heard is written and sent: the meeting is over. */
  function settle(session) {
    if (session.released || session.phase !== "stopping" || session.finishing || !session.pageStopped) return;
    const waiting = session.queue.length || session.writing || session.unsent.length;
    if (waiting && Date.now() - session.stoppedAt < GIVE_UP_MS) return;
    if (waiting) session.endError = "Transcription or saving fell behind. The transcript contains gaps.";
    session.finishing = true;
    void finish(session);
  }

  async function finish(session) {
    const deadline = Date.now() + GIVE_UP_MS;
    while (!session.gone && !session.released) {
      try {
        await call("meetings:finish", { id: session.id, droppedMs: session.droppedMs, ...(session.endError ? { error: session.endError } : {}) });
        break;
      } catch (error) {
        if (Date.now() >= deadline) {
          console.error(`could not close the meeting: ${error}`);
          break;
        }
        await new Promise((resolve) => { session.finishResolve = resolve; session.finishWait = setTimeout(resolve, RETRY_MS); });
      }
    }
    keepVoices(session);
    release(session);
    if (current === session) current = null;
    lastError = session.endError ?? null;
    lastFix = null;
    lastErrorAt = Date.now();
    if (!session.gone && session.id) lastEnded = { id: session.id, words: session.words, at: Date.now() };
    report();
  }

  /** Everything a session holds: the window and with it both ears, the worker, and its timers. */
  function release(session) {
    session.released = true;
    clearInterval(session.alive);
    clearTimeout(session.retry);
    clearTimeout(session.speechRetry);
    clearTimeout(session.finishWait);
    clearTimeout(session.stopDeadline);
    clearTimeout(session.lastWordsTimer);
    clearTimeout(session.systemTimer);
    session.monitor?.kill();
    session.monitor = null;
    session.finishResolve?.();
    session.closedPage?.();
    for (const answer of session.splits.values()) answer(null);
    session.splits.clear();
    closeWindow(session);
    const { worker } = session;
    session.worker = null;
    stopSpeechWorker(worker);
    session.queue.length = 0;
    session.unsent.length = 0;
    session.files.clear();
  }

  function closeWindow(session) {
    const win = session.window;
    session.window = null;
    if (win && !win.isDestroyed()) win.destroy();
    if (!current || current === session) sessions.fromPartition("perry-listening").setDisplayMediaRequestHandler(null);
  }

  async function openWindow(session, allowed) {
    const partition = "perry-listening";
    const hearing = sessions.fromPartition(partition);
    const mode = loopbackMode();
    // What Chromium asks for with the sound. Windows insists on a picture, so it gets the hidden page's own, and the
    // screen is never touched. The macOS tap asks for audio alone: no Screen Recording, no screen source to pick.
    hearing.setDisplayMediaRequestHandler((request, callback) => {
      if (request.frame !== session.window?.webContents.mainFrame) return callback({});
      callback(request.videoRequested ? { video: request.frame, audio: "loopback" } : { audio: "loopback" });
    });
    const win = new BrowserWindow({
      show: false, title: "Perry is listening", skipTaskbar: true,
      webPreferences: {
        preload: join(here, "meeting-preload.cjs"), sandbox: true, contextIsolation: true, partition,
        autoplayPolicy: "no-user-gesture-required",
        additionalArguments: [`--perry-loopback=${mode}`],
      },
    });
    session.window = win;
    // Hidden, and heard all the same: its page runs at full speed while it listens, and goes with the window (closeWindow).
    throttle(win).hold("listening");
    win.webContents.on("render-process-gone", () => {
      if (current === session && session.phase === "listening") void end(session, "Perry stopped hearing the call, because the page that listens crashed. What he wrote down so far is kept.");
    });
    await win.loadFile(join(here, "meeting.html"));
    if (current !== session || session.released) throw new Error("Listening was cancelled.");
    const options = { microphone: microphone?.() ?? "", blocked: !allowed };
    return await win.webContents.executeJavaScript(`window.perryListen.start(${JSON.stringify(options)})`, true);
  }

  /** Tell the server which sides are heard, and why not the computer's. */
  const reportHeard = (session) => {
    if (!session.id || session.phase !== "listening") return;
    void call("meetings:heard", { id: session.id, mic: session.mic === "live", system: session.system === "live",
      ...(session.systemWhy && session.system !== "live" ? { systemWhy: session.systemWhy } : {}) }).catch(() => {});
  };

  /**
   * Linux: the default output's "monitor" through `parec`, as float32 at the page's 16 kHz, sent on to the page's mixer
   * (the sound server does the resampling). Resolves "live" once sound (or silence) arrives, else why not. The child
   * dies with the session (release).
   */
  async function listenToMonitor(session) {
    // Named outright: with `@DEFAULT_MONITOR@` PulseAudio leaves the stream following the default *source*, so a
    // microphone made the default would be recorded as "the computer's sound".
    const device = await defaultMonitor();
    if (session.released) return "ended";
    return new Promise((resolve) => {
      const child = spawn("parec", [`--device=${device}`, "--format=float32le", "--rate=16000", "--channels=1", "--latency-msec=50"], { stdio: ["ignore", "pipe", "pipe"] });
      session.monitor = child;
      let live = false;
      let spare = Buffer.alloc(0);
      let said = "";
      child.stderr.on("data", (text) => { said = (said + text).slice(-300); });
      child.stdout.on("data", (data) => {
        const win = session.window;
        if (!win || win.isDestroyed()) return;
        const bytes = spare.length ? Buffer.concat([spare, data]) : data;
        const whole = bytes.length - (bytes.length % 4);
        spare = bytes.subarray(whole);
        if (!whole) return;
        const samples = new Float32Array(whole / 4);
        Buffer.from(samples.buffer).set(bytes.subarray(0, whole));
        win.webContents.send("meeting:system-pcm", samples);
        if (!live) { live = true; resolve("live"); }
      });
      child.on("error", (error) => { if (session.monitor === child) session.monitor = null; if (!live) resolve(error.code === "ENOENT" ? "missing-tool" : String(error.message)); });
      child.on("close", (code) => {
        if (session.monitor === child) session.monitor = null;
        if (!live) return resolve(said.trim().split("\n").pop() || `parec stopped (${code})`);
        // It ran and then went (the sound server restarted): that side is lost, the microphone carries on.
        if (current === session && !session.released && session.phase === "listening") receiveStatus({ sender: session.window?.webContents }, { system: "ended" });
      });
    });
  }

  /** What the computer plays, once the microphone is going: its own time, never the microphone's. */
  async function listenToComputer(session) {
    const win = session.window;
    if (!win || win.isDestroyed()) return session.system;
    const mode = loopbackMode();
    session.system = "starting";
    report();
    let result;
    if (!mode) result = { system: "unsupported" };
    else {
      // As though from a click: Chromium allows getDisplayMedia only after one.
      const asking = mode === "monitor" ? listenToMonitor(session) : win.webContents.executeJavaScript("window.perryListen.listenToComputer()", true);
      result = await Promise.race([
        mode === "monitor" ? asking.then((system) => ({ system })) : asking,
        new Promise((resolve) => { session.systemTimer = setTimeout(() => resolve({ system: "The computer's sound didn't start in time." }), SYSTEM_START_MS); }),
      ]).catch((error) => ({ system: String(error?.message ?? error) }));
    }
    clearTimeout(session.systemTimer);
    if (current !== session || session.released || session.phase === "stopping") return result.system;
    session.system = result.system;
    if (result.system === "live") { session.systemWhy = null; session.systemError = null; session.systemFix = null; }
    else {
      const trouble = systemTrouble(result.system, process.platform, mode);
      Object.assign(session, { systemWhy: trouble.why, systemError: trouble.error, systemFix: trouble.fix ?? null });
      session.monitor?.kill();
    }
    reportHeard(session);
    report();
    return session.system;
  }

  /** The microphone's answer, from opening or switching: open (and which), or why not, said so the owner can act. */
  function micAnswer(session, status) {
    session.mic = status.mic === "live" ? "live" : status.mic;
    if (status.mic === "live") {
      if (status.device !== session.micDevice || !session.micOpenedAt) session.micOpenedAt = Date.now();
      session.micDevice = status.device ?? null;
      session.micFallback = Boolean(status.fallback);
      const trouble = status.error ? micTrouble(status.error) : null;
      session.micError = trouble?.error ?? null;
      session.micFix = trouble?.fix ?? null;
    } else {
      const trouble = micTrouble(status.mic);
      session.micError = trouble.error;
      session.micFix = trouble.fix;
    }
  }

  const receiveChunk = (event, chunk) => {
    const session = current;
    if (!session || session.released || event.sender !== session.window?.webContents) return;
    if (session.speechBlocked) {
      session.droppedMs += chunk.endMs - chunk.startMs;
      return;
    }
    session.queue.push(chunk);
    while (behind(session) > MOST_BEHIND_MS) {
      const dropped = session.queue.shift();
      session.droppedMs += dropped.endMs - dropped.startMs;
    }
    pump(session);
  };
  const receiveStatus = (event, status) => {
    const session = current;
    if (!session || event.sender !== session.window?.webContents) return;
    const was = { mic: session.mic === "live", system: session.system === "live" };
    if (status.mic) {
      if (status.mic === "live" && session.mic !== "live") session.micOpenedAt = Date.now();
      session.mic = status.mic;
      if (status.mic === "live") session.micError = null;
    }
    if (typeof status.device === "string") session.micDevice = status.device;
    if (typeof status.fallback === "boolean") session.micFallback = status.fallback;
    if (typeof status.muted === "boolean") session.micMuted = status.muted ? session.micMuted || Date.now() : 0;
    if (status.system) {
      session.system = status.system;
      if (status.system !== "live") {
        const ended = status.system === "ended";
        const trouble = ended ? { why: "ended", error: "The computer's sound stopped. Only your microphone is being recorded." } : systemTrouble(status.system);
        Object.assign(session, { systemWhy: trouble.why, systemError: trouble.error, systemFix: trouble.fix ?? null });
      }
    }
    if (status.heard) session.heard = { mic: status.heard.mic, system: status.heard.system };
    if (status.signal) session.signal = { mic: status.signal.mic, system: status.signal.system };
    // For the pill's sound meter: the loudest either side was in the last second, from silence (0) to talking (1).
    if (status.peak) session.level = soundLevel(Math.max(status.peak.mic ?? 0, status.peak.system ?? 0));
    const now = { mic: session.mic === "live", system: session.system === "live" };
    if (now.mic !== was.mic || now.system !== was.system) reportHeard(session);
    if (session.phase === "listening" && status.runningMs) {
      const spokeAt = Math.max(session.startedAt, session.spokeAt ?? 0);
      const silentFor = Date.now() - spokeAt;
      // A microphone being opened again, or the computer's sound still starting, is not yet a source lost.
      if (!["live", "reconnecting"].includes(session.mic) && !["live", "starting"].includes(session.system)) void end(session, "Both audio sources disconnected. The transcript so far is kept.");
      else if (status.runningMs >= 4 * 60 * 60_000) void end(session);
      else stillGoing(session, silentFor, spokeAt);
    }
    // On the same pipe as the chunks, so after the last of them.
    if (status.closed) session.closedPage?.();
    report();
  };
  /** Long quiet: "Meeting still going?", answered by anyone speaking or by the owner; unanswered, the notes stop. */
  function stillGoing(session, silentFor, spokeAt) {
    if (session.endingWhy === "quiet" && silentFor < SPOKE_RECENTLY_MS) Object.assign(session, { endingAt: null, endingLeft: null, endingWhy: null });
    if (session.endingAt && Date.now() >= session.endingAt) { void end(session); return; }
    if (!session.endingAt && !session.endingLeft && silentFor >= QUIET_CHECK_MS && session.quietKept !== spokeAt) {
      Object.assign(session, { endingAt: Date.now() + QUIET_ENDING_MS, endingWhy: "quiet" });
      return;
    }
    if (session.endingWhy !== "quiet") endingCall(session, silentFor);
  }

  /** The call ended: confirm it, wait for quiet, count down, stop. Talking, or the owner, puts it off. */
  function endingCall(session, silentFor) {
    if (!session.callEndedAt || session.keptGoing || otherCall !== false) return;
    const now = Date.now();
    const talking = silentFor < SPOKE_RECENTLY_MS && now - session.callEndedAt < TALK_VETO_MS;
    if (session.endingAt && talking) session.endingAt = null;
    else if (session.endingAt && now >= session.endingAt) void end(session);
    else if (!session.endingAt && !session.endingLeft && !talking && now - session.callEndedAt >= CALL_GONE_CONFIRM_MS) Object.assign(session, { endingAt: now + ENDING_MS, endingWhy: "call" });
  }

  ipcMain.on("meeting:chunk", receiveChunk);
  ipcMain.on("meeting:status", receiveStatus);

  /** Close up: stop hearing, then write down what is waiting, then finish. Safe to ask twice. */
  async function end(session, error) {
    if (session.phase === "stopping") return;
    session.phase = "stopping";
    session.stoppedAt = Date.now();
    session.stopDeadline = setTimeout(() => settle(session), GIVE_UP_MS);
    if (error) session.endError = error;
    report();
    clearInterval(session.alive);
    const win = session.window;
    if (win && !win.isDestroyed()) {
      await Promise.race([
        new Promise((resolve) => { session.closedPage = resolve; void win.webContents.executeJavaScript("window.perryListen?.stop()").catch(resolve); }),
        new Promise((resolve) => { session.lastWordsTimer = setTimeout(resolve, LAST_PAGE_WORDS_MS); }),
      ]);
    }
    clearTimeout(session.lastWordsTimer);
    if (session.released) return;
    session.pageStopped = true;
    closeWindow(session);
    if (session.worker || session.speech?.provider === "groq") pump(session);
    else session.queue.length = 0;
    if (session.crashes > MOST_CRASHES) { session.queue.length = 0; session.writing = null; }
    settle(session);
    void flush(session);
  }

  return {
    state: view,
    /** Start listening, unless already. `ask`: { title?, eventId?, joinUrl?, askedId? }. */
    async start(ask = {}) {
      if (current) return view();
      lastError = null;
      lastFix = null;
      const session = current = {
        phase: "starting", id: null, title: ask.title ?? "Call", startedAt: Date.now(), mic: "off", system: "off",
        worker: null, window: null, queue: [], writing: null, unsent: [], flushing: false, retry: null, alive: null,
        crashes: 0, failures: 0, wrote: false, spentMs: 0, heardMs: 0, droppedMs: 0, words: 0, files: new Map(), hadCall: otherCall === true,
        callEndedAt: null, endingAt: null, endingLeft: null, endingWhy: null, keptGoing: false, quietKept: null, spokeAt: 0,
        asking: null, micOpenedAt: 0, micDevice: null, micFallback: false, micError: null, micFix: null, micMuted: 0, lastWords: null,
        systemWhy: null, systemError: null, systemFix: null, monitor: null,
        splits: new Map(), cluster: false, people: [], state: undefined, speakerPrints: undefined, owner: null, memory: false, introduced: {}, known: new Set(), printsChanged: false,
      };
      lastEnded = null;
      report();
      try {
        const allowed = await microphoneAllowed((asking) => {
          session.asking = asking ? "microphone" : null;
          if (asking) report();
        });
        if (current !== session || session.released) return view();
        // The microphone opens while Perry's server makes the meeting: neither waits for the other.
        const [made, opened] = await Promise.allSettled([call("meetings:start", ask), openWindow(session, allowed)]);
        if (made.status === "fulfilled" && (current !== session || session.released)) {
          await call("meetings:abandon", { id: made.value.id }).catch(() => {});
          return view();
        }
        if (made.status === "rejected") throw made.reason;
        const meeting = made.value;
        session.id = meeting.id;
        session.title = meeting.title;
        session.startedAt = meeting.startedAt;
        session.speech = meeting.speech;
        // Who said what: on unless Perry's server says otherwise, and without the models it does nothing.
        if (meeting.speakers?.diarize !== false && process.env.PERRY_DIARIZE !== "0") {
          session.memory = meeting.speakers?.memory === true;
          session.cluster = true;
          session.people = session.memory ? remembered() : [];
          if (session.memory) session.owner = accumulator();
        }
        if (session.speech?.provider !== "groq") forkWorker(session);
        if (opened.status === "rejected") throw opened.reason;
        if (current !== session || session.released) return view();
        micAnswer(session, opened.value);
        // Without the microphone, the computer's sound is still worth having; with it, that comes in its own time.
        if (session.mic !== "live") {
          const system = await listenToComputer(session);
          if (current !== session || session.released) return view();
          if (system !== "live") {
            lastFix = session.micFix;
            throw new Error(session.micError ?? `Perry can't hear anything: the computer's sound says ${system}.`);
          }
        }
        session.phase = "listening";
        pump(session);
        reportHeard(session);
        session.alive = setInterval(() => {
          void call("meetings:alive", { id: session.id }).then(({ gone }) => { if (gone) { session.gone = true; void end(session); } }, () => {});
          keepVoices(session);
        }, ALIVE_MS);
        if (session.mic === "live") void listenToComputer(session);
      } catch (error) {
        const cancelled = session.released;
        release(session);
        if (session.id) await call("meetings:abandon", { id: session.id }).catch(() => {});
        if (current === session) current = null;
        if (!cancelled) {
          lastError = error instanceof Error ? error.message.replace(/^Error invoking remote method.*?: /, "") : String(error);
          lastErrorAt = Date.now();
        }
        else lastFix = null;
      }
      report();
      return view();
    },
    /** The microphones the listening page can see, by name, and which is in use: for the card's menu. */
    async microphones() {
      const win = current?.window;
      if (!win || win.isDestroyed() || current.phase !== "listening") return null;
      return await win.webContents.executeJavaScript("window.perryListen.microphones()").catch(() => null);
    },
    /** Hear this microphone ("" for the computer's default), now and in meetings to come. */
    async useMicrophone(name) {
      const session = current;
      saveMicrophone?.(typeof name === "string" ? name : "");
      const win = session?.window;
      if (!session || !win || win.isDestroyed() || session.phase !== "listening") return view();
      const status = await win.webContents.executeJavaScript(`window.perryListen.useMicrophone(${JSON.stringify(typeof name === "string" ? name : "")})`).catch((error) => ({ mic: String(error?.message ?? error) }));
      if (current !== session || session.released) return view();
      micAnswer(session, status);
      report();
      return view();
    },
    /** Stop listening. What was heard is still written down, and then the meeting is written up. */
    async stop() {
      if (current?.phase === "listening") await end(current);
      else if (current?.phase === "starting") {
        const session = current;
        release(session);
        current = null;
        if (session.id) await call("meetings:abandon", { id: session.id }).catch(() => {});
        report();
      }
      return view();
    },
    callActive(active) {
      otherCall = active;
      const session = current;
      if (!session) return;
      if (active) Object.assign(session, { hadCall: true, callEndedAt: null, endingAt: null, endingLeft: null, endingWhy: null, keptGoing: false });
      else if (session.hadCall) session.callEndedAt ??= Date.now();
      report();
    },
    /** "Keep going": this call's end, or this quiet, no longer stops the notes; a new call ending, or new quiet, can. */
    keepGoing() {
      if (!current || current.phase !== "listening") return;
      if (current.endingWhy === "quiet") current.quietKept = Math.max(current.startedAt, current.spokeAt ?? 0);
      else current.keptGoing = true;
      Object.assign(current, { endingAt: null, endingLeft: null, endingWhy: null });
      report();
    },
    /** The pointer is over the countdown: it waits, as the owner reads it. */
    holdEnding(held) {
      const session = current;
      if (!session || session.phase !== "listening") return;
      if (held && session.endingAt) Object.assign(session, { endingLeft: Math.max(0, session.endingAt - Date.now()), endingAt: null });
      else if (!held && session.endingLeft) Object.assign(session, { endingAt: Date.now() + Math.max(session.endingLeft, ENDING_AFTER_HOLD_MS), endingLeft: null });
      else return;
      report();
    },
    /** The owner chose to keep, or throw away, what just ended: either way it is no longer offered. */
    forgetEnded() { lastEnded = null; report(); },
    /** How fast Whisper is going, as seconds of writing for each second heard. */
    pace: () => (current?.heardMs ? current.spentMs / current.heardMs : null),
    /** He is quitting: nothing is held up for it; Perry's server finds a meeting that stopped saying it is alive. */
    quit() {
      if (current) release(current);
      current = null;
    },
    dispose() {
      this.quit();
      ipcMain.off("meeting:chunk", receiveChunk);
      ipcMain.off("meeting:status", receiveStatus);
    },
  };
}
