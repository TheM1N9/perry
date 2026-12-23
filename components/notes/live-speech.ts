"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { useAction } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { errorText } from "@/lib/format";
import { streamSpeech, type SpeechStream } from "./stream-speech";

/**
 * Riff's dictation, written down by Perry's own Whisper on his computer
 * (convex/speech.ts, dictate; server/dictation.ts), the one voice notes and the
 * pet use. Not the browser's speech recognition: in Chrome that streams the voice
 * to Google, and in the desktop app, which has no Google key, it always fails.
 *
 * Where that computer can write words down as they are said (a Mac's own speech
 * recognition, server/live-dictation.ts), the microphone is sent as it is heard
 * (stream-speech.ts): `interim` is what is being said, and words are given on
 * once they have settled. Everywhere else, and in a conversation (`live`):
 *
 * The microphone is recorded in pieces (MediaRecorder), cut where the speaker
 * pauses, so each phrase is written down while the next is being said. Pieces
 * are written down one at a time, in order; a piece that fails is kept to try
 * again. Everything opened here (the microphone, its meter, the recorder, the
 * timers) is closed by `stop`, and by unmounting, mid-recording too.
 */

export type DictationModel = { state: "ready" | "missing" | "downloading" | "failed"; progress?: number; error?: string; size: string; live?: boolean };

/** What goes between words already there and the next: nothing before punctuation that ends them ("…tomorrow" ". Then"). */
export const between = (before: string, text: string) => (!before || /\s$/.test(before) || /^[.,!?;:…।]/.test(text) ? "" : " ");
/** The browser's language, for its country: a Mac hears "en-IN" and "en-US" differently. */
const spoken = () => navigator.language;
export type SpeechPhase = "off" | "starting" | "listening" | "stopping";

/** How often the meter is read to find pauses. */
const TICK_MS = 50;
/** A pause this long after speech ends a piece. */
const PAUSE_MS = 650;
/** A piece shorter than this waits for more, however long the pause. */
const SHORTEST_MS = 700;
/** A piece this long is cut at the next quiet moment; Whisper hears 30 seconds at most. */
const LONG_MS = 14_000;
const LONGEST_MS = 24_000;
/** Silence alone for this long is let go of, so a quiet room does not pile up audio. */
const QUIET_MS = 8_000;
/** RMS above the room's own noise by this much, and above FLOOR, is speech. */
const FLOOR = 0.008;
const OVER_NOISE = 2.5;
const PEAK_SHARE = 0.12;
const SAMPLE_RATE = 16_000;
/** Failed pieces kept to try again: about 10 minutes of speech at most, let go of after half an hour. */
const KEEP_FAILED = 40;
const KEEP_FAILED_MS = 30 * 60_000;

type Piece = { recorder: MediaRecorder; chunks: Blob[]; startedAt: number; speech: boolean; peak: number };
type Session = {
  stream: MediaStream; context: AudioContext; analyser: AnalyserNode; timer: number;
  piece: Piece | null; streaming: SpeechStream | null; closed: boolean; cancelled: boolean;
  noise: number; lastVoice: number;
};

function rms(wave: Float32Array) {
  let squares = 0;
  for (const value of wave) squares += value * value;
  return Math.sqrt(squares / wave.length);
}

function base64(bytes: Uint8Array) {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** A recorded piece as 16 kHz mono PCM16; null when there is nothing in it worth writing down. */
async function pcmOf(blob: Blob): Promise<Uint8Array | null> {
  const audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await blob.arrayBuffer());
  const length = Math.min(audio.length, SAMPLE_RATE * 29);
  if (length < SAMPLE_RATE / 4) return null;
  const pcm = new Int16Array(length);
  let loudest = 0;
  for (let index = 0; index < length; index++) {
    let sample = 0;
    for (let channel = 0; channel < audio.numberOfChannels; channel++) sample += audio.getChannelData(channel)[index] / audio.numberOfChannels;
    if (!Number.isFinite(sample)) return null;
    loudest = Math.max(loudest, Math.abs(sample));
    pcm[index] = Math.max(-32_768, Math.min(32_767, Math.round(sample * 32_767)));
  }
  // Whisper makes words up out of silence ("Thank you."): a piece with nothing loud in it is not sent.
  if (loudest < FLOOR * 2) return null;
  return new Uint8Array(pcm.buffer);
}

/** Why the microphone would not open, and what to do next, in this browser or the desktop app. */
function cannotHear(cause: unknown): string {
  const name = cause instanceof DOMException ? cause.name : "";
  const desktop = typeof document !== "undefined" && document.documentElement.dataset.desktop !== undefined;
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  if (name === "NotAllowedError" || name === "SecurityError") {
    if (desktop && mac) return "Perry can't use the microphone. Turn on Perry in System Settings → Privacy & Security → Microphone, then try again.";
    if (desktop) return "Perry can't use the microphone. Allow microphone access for apps in your system's privacy settings, then try again.";
    return "Perry can't use the microphone. Allow it for this site (the icon at the left of the address bar), then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found. Plug one in, then try again.";
  if (name === "NotReadableError" || name === "AbortError") return "Another app is using the microphone. Close it, then try again.";
  return `Couldn't open the microphone: ${errorText(cause)}`;
}

export function useLiveSpeech(onWords: (text: string) => void, meter?: RefObject<HTMLElement | null>, live?: {
  onVoice: () => void;
  pauseCapture: () => boolean;
  onAudio?: (pcm: Uint8Array) => void;
}) {
  const { dashboardKey: key } = useSession();
  const dictate = useAction(api.speech.dictate);
  const dictateLive = useAction(api.speech.dictateLive, { refresh: false });
  const checkModel = useAction(api.speech.dictationModel);
  const fetchModel = useAction(api.speech.downloadDictationModel);
  const [supported, setSupported] = useState(false);
  const [phase, setPhase] = useState<SpeechPhase>("off");
  const [writing, setWriting] = useState(0);
  const [interim, setInterim] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState("");
  const [model, setModel] = useState<DictationModel | null>(null);
  const [failed, setFailed] = useState(0);
  const session = useRef<Session | null>(null);
  const opening = useRef<{ cancelled: boolean } | null>(null);
  const mounted = useRef(true);
  /** Pieces are written down one after another, so their words land in the order they were said. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const kept = useRef<string[]>([]);
  /** Bumped by `abandon`: words written down for a piece cut (or kept) before it are dropped, not given to `onWords`. */
  const epoch = useRef(0);
  const keptTimer = useRef<number>(0);
  const polling = useRef<number>(0);
  /** Hide was pressed on the download's row: it stays away until the download ends or the owner asks again. */
  const hidden = useRef(false);
  const words = useRef(onWords);
  words.current = onWords;

  const settle = () => {
    if (!mounted.current) return;
    setWriting(pending.current);
    if (!session.current && !opening.current) setPhase(pending.current ? "stopping" : "off");
  };

  /** Close everything a session opened. Its last piece is written down unless `keep` is false. */
  const close = (current: Session, keep: boolean) => {
    if (current.closed) return;
    current.closed = true;
    if (session.current === current) session.current = null;
    window.clearInterval(current.timer);
    const piece = current.piece;
    current.piece = null;
    if (piece) finish(piece, keep && piece.speech);
    // Its last words are on their way: written down before anything said later.
    // Asked for the last of the sound now, while its audio thread still runs, which ends with the context.
    const last = current.streaming?.stop();
    if (last) enqueue(async () => { await last; if (mounted.current) { setStreaming(false); setInterim(""); } });
    for (const track of current.stream.getTracks()) { track.onended = null; track.stop(); }
    void Promise.resolve(last).then(() => current.context.close()).catch(() => { /* already closed */ });
    if (meter?.current) {
      meter.current.style.transform = "";
      meter.current.style.removeProperty("--voice-level");
    }
    settle();
  };

  /** The page-hide and unmount handlers are set up once; they call the close of the latest render. */
  const closer = useRef(close);
  closer.current = close;

  const keep = (audio: string) => {
    kept.current = [...kept.current, audio].slice(-KEEP_FAILED);
    window.clearTimeout(keptTimer.current);
    keptTimer.current = window.setTimeout(() => { kept.current = []; if (mounted.current) setFailed(0); }, KEEP_FAILED_MS);
    if (mounted.current) setFailed(kept.current.length);
  };

  /** A failure ends dictation, including one still opening: what is said next would only wait behind it. */
  const halt = () => {
    if (opening.current) { opening.current.cancelled = true; opening.current = null; }
    if (session.current) close(session.current, true);
  };

  /** Send one piece to be written down. After a failure, the pieces after it wait with it, in order. */
  const send = async (pcm: string, tag: number) => {
    if (tag !== epoch.current) return;
    if (kept.current.length) { keep(pcm); return; }
    try {
      const result = await dictate({ key, audio: pcm, spoken: spoken() });
      if (!mounted.current || tag !== epoch.current) return;
      if ("missing" in result) {
        keep(pcm);
        setModel((was) => ({ state: "missing", size: was?.size ?? "" }));
        halt();
        return;
      }
      if (result.text) words.current(result.text);
    } catch (cause) {
      if (!mounted.current || tag !== epoch.current) return;
      keep(pcm);
      setError(`Couldn't write down what you said: ${errorText(cause)}`);
      halt();
    }
  };

  /** Run one step of writing down, after those before it, so the words land in the order they were said. */
  const enqueue = (step: () => Promise<void>) => {
    pending.current++;
    settle();
    queue.current = queue.current.then(step).finally(() => {
      pending.current--;
      settle();
    });
  };

  /** Write one piece down, after those before it. */
  const write = (audio: Promise<Uint8Array | null>, tag: number) => enqueue(async () => {
    let pcm: Uint8Array | null;
    try { pcm = await audio; }
    catch {
      // One piece the browser can't read is skipped; dictation goes on with the next.
      if (mounted.current) setError("Part of what you said couldn't be read, so it was left out.");
      return;
    }
    if (!pcm || !mounted.current || tag !== epoch.current) return;
    if (live?.onAudio) live.onAudio(pcm);
    else await send(base64(pcm), tag);
  });

  /** Stop a piece's recorder; what it recorded is written down when `keep`. */
  const finish = (piece: Piece, keepIt: boolean) => {
    if (piece.recorder.state === "inactive") return;
    // Tagged now, as the piece is cut: an `abandon` straight after the stop must still reach it.
    const tag = epoch.current;
    piece.recorder.onstop = keepIt ? () => write(pcmOf(new Blob(piece.chunks, { type: piece.recorder.mimeType })), tag) : null;
    piece.recorder.stop();
  };

  const record = (stream: MediaStream): Piece => {
    const recorder = new MediaRecorder(stream);
    const piece: Piece = { recorder, chunks: [], startedAt: performance.now(), speech: false, peak: 0 };
    recorder.ondataavailable = (event) => { if (event.data.size) piece.chunks.push(event.data); };
    recorder.onerror = () => {
      const current = session.current;
      if (!current || current.piece !== piece) return;
      if (mounted.current) setError("The microphone stopped recording. Check it, then try again.");
      close(current, true);
    };
    recorder.start();
    return piece;
  };

  /** Words as they are said, instead of pieces. False when this browser can't capture sound that way. */
  const stream = async (current: Session, source: AudioNode): Promise<boolean> => {
    const tag = epoch.current;
    const wanted = () => mounted.current && tag === epoch.current;
    try {
      current.streaming = await streamSpeech(current.context, source,
        ({ audio, ...piece }) => dictateLive({ key, ...piece, audio: base64(audio), spoken: spoken() }),
        ({ finals, draft }) => {
          if (!wanted()) return;
          for (const text of finals) if (text.trim()) words.current(text.trim());
          setInterim(draft.trim());
        },
        (audio) => {
          // Not said yet: what was heard is written down as one piece first, which keeps it to try again if that fails too.
          current.streaming = null;
          if (mounted.current) { setStreaming(false); setInterim(""); }
          if (audio.length >= SAMPLE_RATE / 2 && wanted()) enqueue(() => send(base64(audio), tag));
          // Still speaking: the rest is recorded in pieces.
          if (!current.closed && wanted()) current.piece = record(current.stream);
        });
      setStreaming(true);
      return true;
    } catch { return false; }
  };

  /** The next piece starts before this one stops, so no word falls between them. */
  const cut = (current: Session, keepIt: boolean) => {
    const piece = current.piece;
    if (!piece) return;
    current.piece = record(current.stream);
    finish(piece, keepIt);
  };

  const tick = (current: Session, wave: Float32Array<ArrayBuffer>) => {
    if (current.closed) return;
    // Never feed loudspeaker audio back as a user turn. Drop this piece, including any playback
    // captured between ticks, and start a fresh recorder when the output has gone quiet.
    if (live?.pauseCapture()) {
      if (current.piece) finish(current.piece, false);
      current.piece = null;
      return;
    }
    if (current.streaming) {
      if (meter?.current && current.context.state === "running") {
        current.analyser.getFloatTimeDomainData(wave);
        meter.current.style.transform = `scale(${1 + Math.min(0.35, rms(wave) * 6)})`;
      }
      return;
    }
    if (!current.piece) current.piece = record(current.stream);
    // A meter that never started (the page had no gesture to start audio with) hears nothing, so it can't find the
    // pauses: every piece then counts as speech, cut by length alone.
    if (current.context.state !== "running") {
      current.piece.speech = true;
      if (performance.now() - current.piece.startedAt >= LONG_MS) cut(current, true);
      return;
    }
    current.analyser.getFloatTimeDomainData(wave);
    const level = rms(wave);
    const now = performance.now();
    const piece = current.piece;
    // Speech is well above the room's noise, and once a phrase has begun, a fair share of how loud it got: a
    // room's hum (or a microphone's own gain lifting it between words) is not taken for more words.
    const speaking = level > Math.max(FLOOR, current.noise * OVER_NOISE, piece.peak * PEAK_SHARE);
    piece.peak = Math.max(piece.peak, level);
    // The room's noise follows the quiet moments, slowly, so a fan or a hum is not taken for speech.
    if (!speaking) current.noise = current.noise * 0.95 + level * 0.05;
    if (meter?.current) {
      if (live) meter.current.style.setProperty("--voice-level", String(Math.min(1, level * 14)));
      else meter.current.style.transform = `scale(${1 + Math.min(0.35, level * 6)})`;
    }
    const age = now - piece.startedAt;
    if (speaking) {
      if (!piece.speech) live?.onVoice();
      current.lastVoice = now;
      piece.speech = true;
    }
    const paused = now - current.lastVoice;
    if (piece.speech ? (paused >= PAUSE_MS && age >= SHORTEST_MS) || (age >= LONG_MS && paused >= 150) || age >= LONGEST_MS : age >= QUIET_MS) cut(current, piece.speech);
  };

  const stopPolling = () => { window.clearTimeout(polling.current); polling.current = 0; };
  const watchDownload = () => {
    stopPolling();
    polling.current = window.setTimeout(async () => {
      polling.current = 0;
      try {
        const next = await checkModel({ key, spoken: spoken() });
        if (!mounted.current) return;
        if (next.state !== "downloading" || !hidden.current) setModel(next);
        if (next.state === "downloading") watchDownload();
        else if (next.state === "ready") {
          toast.success("The speech model is ready. Dictate whenever you like.");
          if (kept.current.length) setError("Some of what you said wasn't written down yet.");
        }
      } catch (cause) {
        if (mounted.current) setModel((was) => ({ state: "failed", error: errorText(cause), size: was?.size ?? "" }));
      }
    }, 1_000);
  };

  useEffect(() => {
    mounted.current = true;
    setSupported(Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined" && typeof OfflineAudioContext !== "undefined");
    const hidden = () => {
      if (!document.hidden) return;
      if (opening.current) { opening.current.cancelled = true; opening.current = null; }
      if (session.current) closer.current(session.current, true);
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", hidden);
      if (opening.current) opening.current.cancelled = true;
      const current = session.current;
      if (current) { current.cancelled = true; closer.current(current, false); }
      window.clearTimeout(keptTimer.current);
      stopPolling();
      kept.current = [];
    };
  }, []);

  const start = async () => {
    if (session.current || opening.current || !supported) return;
    const request = { cancelled: false };
    opening.current = request;
    setError("");
    setPhase("starting");
    let microphone: MediaStream | undefined;
    // Made now, in the click or key press: a page may only start audio while the person's gesture is fresh, and the
    // checks below can outlast it. Its meter is what finds the pauses.
    let context: AudioContext;
    try { context = new AudioContext(); }
    catch (cause) {
      if (opening.current === request) opening.current = null;
      setError(`Couldn't start dictation: ${errorText(cause)}`);
      settle();
      return;
    }
    let opened = false;
    let asSaid = false;
    try {
      if (!live?.onAudio) {
        // The model first: without it there is nothing to write the words down with. Asking also loads it, so the
        // first phrase need not wait.
        const status = await checkModel({ key, warm: true, spoken: spoken() });
        if (request.cancelled || !mounted.current) return;
        hidden.current = false;
        setModel(status);
        if (status.state === "downloading") watchDownload();
        if (status.state !== "ready") return;
        // In a conversation the pauses are what matter, so it keeps to pieces.
        asSaid = Boolean(status.live) && !live;
        // What failed before is written down first, so the new words land after it.
        if (kept.current.length) retry();
      }
      // As voice.tsx does (from OpenWhispr): the browser's filters blur words, and Whisper copes with a room.
      // During a conversation the device is also playing replies. Remove those from the microphone input.
      microphone = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: Boolean(live), noiseSuppression: Boolean(live), autoGainControl: false } });
      if (request.cancelled || !mounted.current) { for (const track of microphone.getTracks()) track.stop(); return; }
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      const source = context.createMediaStreamSource(microphone);
      source.connect(analyser);
      if (context.state === "suspended") await context.resume().catch(() => { /* the meter only; the recorder still records */ });
      if (request.cancelled || !mounted.current) { for (const track of microphone.getTracks()) track.stop(); return; }
      const current: Session = { stream: microphone, context, analyser, timer: 0, piece: null, streaming: null, closed: false, cancelled: false, noise: FLOOR / 2, lastVoice: performance.now() };
      if (!asSaid || context.state !== "running" || !await stream(current, source)) current.piece = record(microphone);
      if (request.cancelled || !mounted.current) {
        current.closed = true;
        void current.streaming?.stop();
        if (mounted.current) { setStreaming(false); setInterim(""); }
        if (current.piece) finish(current.piece, false);
        for (const track of microphone.getTracks()) track.stop();
        return;
      }
      const wave = new Float32Array(analyser.fftSize);
      current.timer = window.setInterval(() => tick(current, wave), TICK_MS);
      // The microphone ending on its own (unplugged, taken by the system) ends dictation, and says so.
      for (const track of microphone.getAudioTracks()) track.onended = () => {
        if (current.closed) return;
        if (mounted.current) setError("The microphone was disconnected. Check it, then try again.");
        close(current, true);
      };
      session.current = current;
      opened = true;
      setPhase("listening");
    } catch (cause) {
      if (microphone) for (const track of microphone.getTracks()) track.stop();
      if (mounted.current && !request.cancelled) setError(cause instanceof DOMException ? cannotHear(cause) : `Couldn't start dictation: ${errorText(cause)}`);
    } finally {
      if (!opened) void context.close().catch(() => { /* never started */ });
      if (opening.current === request) opening.current = null;
      settle();
    }
  };

  const stop = () => {
    if (opening.current) { opening.current.cancelled = true; opening.current = null; }
    if (session.current) close(session.current, true);
    else settle();
  };

  /**
   * Stop, and drop the words of everything said so far that is not yet written down: they were for a message
   * that has gone (sent) or a chat that has gone. What failed to be written down stays for Try again, unless `forget`.
   */
  const abandon = (forget = false) => {
    stop();
    epoch.current++;
    setInterim("");
    if (forget) discard();
  };

  /** Ask for the speech model; dictation can start once it is in. */
  const download = async () => {
    try {
      const next = await fetchModel({ key, spoken: spoken() });
      if (!mounted.current) return;
      hidden.current = false;
      setModel(next);
      if (next.state === "downloading") watchDownload();
    } catch (cause) {
      if (mounted.current) setModel((was) => ({ state: "failed", error: errorText(cause), size: was?.size ?? "" }));
    }
  };

  /** Write down again what failed, in the order it was said. */
  const retry = () => {
    setFailed(0);
    setError("");
    // Taken from inside the queue: pieces still ahead of this step join what failed first, and keep their order.
    const tag = epoch.current;
    enqueue(async () => {
      const pieces = kept.current;
      kept.current = [];
      window.clearTimeout(keptTimer.current);
      if (mounted.current) setFailed(0);
      for (const pcm of pieces) if (mounted.current) await send(pcm, tag);
    });
  };
  const discard = () => {
    kept.current = [];
    window.clearTimeout(keptTimer.current);
    setFailed(0);
    setError("");
  };

  /** Stop, and wait for the last words. False when some could not be written down. */
  const settled = async () => {
    stop();
    while (pending.current) await queue.current;
    return !kept.current.length;
  };

  /** Read at the moment of asking, not from the last render: a voice session steers between frames. */
  // A meter that never started counts every piece as speech, so it cannot tell.
  const talking = () => session.current?.context.state === "running" && Boolean(session.current.piece?.speech);
  const transcribing = () => pending.current > 0;
  return { supported, phase, interim, streaming, settled, writing: writing > 0, talking, transcribing, error, model, failed, start, stop, abandon, download, retry, discard, clearModel: () => { hidden.current = true; setModel(null); }, clearError: () => setError("") };
}
