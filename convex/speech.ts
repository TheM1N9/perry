"use node";

import { readFile } from "node:fs/promises";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { speechWav } from "../lib/voice-note";
import { action, internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { transcribeWhatsAppVoice } from "../server/whatsapp-voice";
import { diarizePiece, type PieceSpeakers, type Turn } from "../server/meeting-piece";
import { withSpeakers } from "./lib/meetings";
import { downloadModel, modelState, transcribePiece, type DictationModel, type DictationOptions } from "../server/dictation";
import { hear, installLive, liveState, writeDown, type Heard } from "../server/live-dictation";
import { assertDashboardKey } from "./lib/auth";
import { ArgumentError } from "../server/validate";

/**
 * A voice note from WhatsApp, the web app or an app, transcribed on this computer
 * while its message is still being prepared. Stopped or paused, so is this.
 */
export const voiceNote = internalAction({
  /** Where the audio is: stored, or in this computer's uploads folder. */
  args: { turnId: v.id("codexTurns"), storageId: v.optional(v.id("_storage")), localPath: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ text?: string; error?: string }> => {
    const controller = new AbortController();
    let checking = false;
    let alive = 0;
    const check = async () => {
      if (checking || controller.signal.aborted) return;
      checking = true;
      try {
        if (!await ctx.runQuery(internal.codex.preparingMayRun, { turnId: args.turnId })) controller.abort();
        // A long note takes minutes: said so, recovery does not give its message up as stuck.
        else if (Date.now() - alive >= 30_000) { alive = Date.now(); await ctx.runMutation(internal.codex.preparingAlive, { id: args.turnId }); }
      }
      catch { controller.abort(); }
      finally { checking = false; }
    };
    await check();
    controller.signal.throwIfAborted();
    const timer = setInterval(() => void check(), 500);
    try {
      const gone = "The original voice note is no longer available.";
      const audio = args.storageId ? Buffer.from(await (await ctx.storage.get(args.storageId))?.arrayBuffer() ?? new ArrayBuffer(0))
        : args.localPath ? await readFile(args.localPath).catch(() => Buffer.alloc(0)) : Buffer.alloc(0);
      if (!audio.length) throw new Error(gone);
      const settings = (await ctx.runQuery(internal.installation.get, {}))?.meetingSpeech;
      const vocabulary = await ctx.runQuery(internal.writing.vocabularyPrompt, {});
      const text = await transcribeWhatsAppVoice(audio, controller.signal, { vocabulary, language: settings?.language ?? "auto", model: process.env.PERRY_VOICE_MODEL ?? `onnx-community/whisper-${settings?.model ?? "small"}` });
      controller.signal.throwIfAborted();
      return { text };
    } catch (error) {
      if (controller.signal.aborted) throw new Error("This voice request was stopped.");
      return { error: error instanceof Error ? error.message : "Local voice transcription is unavailable; the original note remains attached." };
    } finally { clearInterval(timer); }
  },
});

/** A piece's words as lines of about this many characters, cut at the end of a sentence, so each is a segment a screen can show. */
const PIECE_LINE = 700;
export function pieceSegments(text: string, piece: number, startMs: number, durationMs: number, first = 0): Array<{ seq: number; startMs: number; endMs: number; text: string }> {
  const words = text.replace(/\s+/g, " ").trim();
  if (!words) return [];
  const lines: string[] = [];
  let line = "";
  for (const sentence of words.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [words]) {
    if (line && line.length + sentence.length > PIECE_LINE) { lines.push(line.trim()); line = ""; }
    line += sentence;
  }
  if (line.trim()) lines.push(line.trim());
  // A line is placed in the piece in proportion to the words before it: where it was said is not known more closely.
  let before = 0;
  return lines.map((each, index) => {
    const from = startMs + Math.round(durationMs * before / words.length);
    before += each.length + 1;
    const to = startMs + Math.min(durationMs, Math.round(durationMs * before / words.length));
    return { seq: piece * 1000 + first + index, startMs: from, endMs: Math.max(from + 1, to), text: each };
  });
}

type Line = { seq: number; startMs: number; endMs: number; text: string; speaker?: string };

/** What each voice said in a piece that was written down turn by turn, as lines, each with its speaker. */
function linesOfTurns(turns: Turn[], piece: number, startMs: number): Line[] {
  const lines: Line[] = [];
  for (const turn of turns) {
    if (!turn.text.trim()) continue;
    for (const line of pieceSegments(turn.text, piece, startMs + turn.start * 1000, Math.max(1, (turn.end - turn.start) * 1000), lines.length)) lines.push({ ...line, ...(turn.speaker ? { speaker: turn.speaker } : {}) });
  }
  return lines;
}

/** The cloud's words (with their times in the piece) given to whoever was speaking then: the voice they overlap most, else the nearest. */
function linesByTime(said: Array<{ start: number; end: number; text: string }>, turns: Turn[], piece: number, startMs: number): Line[] {
  const voiced = turns.filter((turn) => turn.speaker);
  const lines: Line[] = [];
  for (const each of said) {
    const text = each.text.trim();
    if (!text) continue;
    let best: (typeof voiced)[number] | undefined;
    let most = 0;
    for (const turn of voiced) {
      const overlap = Math.min(each.end, turn.end) - Math.max(each.start, turn.start);
      if (overlap > most) { most = overlap; best = turn; }
    }
    if (!best) {
      const middle = (each.start + each.end) / 2;
      best = voiced.reduce<(typeof voiced)[number] | undefined>((near, turn) => !near || Math.abs((turn.start + turn.end) / 2 - middle) < Math.abs((near.start + near.end) / 2 - middle) ? turn : near, undefined);
    }
    const last = lines.at(-1);
    if (last && last.speaker === best?.speaker && last.text.length + text.length < PIECE_LINE) {
      last.text = `${last.text} ${text}`;
      last.endMs = Math.max(last.endMs, startMs + Math.round(each.end * 1000));
    } else lines.push({ seq: piece * 1000 + lines.length, startMs: startMs + Math.round(each.start * 1000), endMs: startMs + Math.max(Math.round(each.end * 1000), Math.round(each.start * 1000) + 1), text, ...(best?.speaker ? { speaker: best.speaker } : {}) });
  }
  return lines;
}

/**
 * One piece of a phone's recording (convex/meetings.ts addPhonePiece), written down in the background as the meeting's own
 * words: with Groq when the owner chose it for meetings, else on this computer. The upload is deleted either way: sound is
 * never kept, and a piece that could not be written down is counted as missing, not retried for ever.
 */
export const phonePiece = internalAction({
  args: { id: v.id("meetings"), piece: v.number(), startMs: v.number(), durationMs: v.number(), storageId: v.id("_storage") },
  handler: async (ctx, args): Promise<null> => {
    let segments: Line[] = [];
    let speakers: PieceSpeakers | undefined;
    let failed = false;
    try {
      const context = await ctx.runQuery(internal.meetings.phoneContext, { id: args.id });
      if (!context) return null;
      const stored = await ctx.storage.get(args.storageId);
      if (!stored) throw new Error("The recording piece is no longer stored.");
      const audio = Buffer.from(await stored.arrayBuffer());
      const speech = context.speech;
      const model = process.env.PERRY_VOICE_MODEL ?? `onnx-community/whisper-${speech.model}`;
      // Who said what is told apart on this computer, with the words from either model; without it, the words are the owner's, as before.
      const vocabulary = speech.provider === "local" ? await ctx.runQuery(internal.writing.vocabularyPrompt, {}) : undefined;
      const apart = process.env.PERRY_DIARIZE !== "0";
      const signal = new AbortController().signal;
      const inTurns = async (write: boolean) => {
        if (!apart) return null;
        try {
          const found = await diarizePiece(args.id, audio, signal, { vocabulary, language: speech.language, model, write, memory: context.memory });
          speakers = found.speakers;
          return found.parts;
        } catch (error) {
          console.error(`meeting piece ${args.piece}'s voices were not told apart: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        }
      };
      if (speech.provider === "groq") {
        const key = await ctx.runQuery(internal.secrets.get, { name: "GROQ_API_KEY" });
        if (!key) throw new Error("Add a Groq speech key in Settings → Perry, or select the local model.");
        const form = new FormData();
        form.set("file", new Blob([new Uint8Array(audio)], { type: "audio/mp4" }), "meeting.m4a");
        form.set("model", "whisper-large-v3");
        form.set("response_format", apart ? "verbose_json" : "json");
        if (speech.language !== "auto") form.set("language", speech.language);
        if (speech.vocabulary.trim()) form.set("prompt", speech.vocabulary.trim());
        const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(120_000) });
        if (!response.ok) throw new Error(`Groq transcription failed (${response.status}).`);
        const answer = await response.json();
        if (typeof answer.text !== "string") throw new Error("Groq returned no transcript.");
        const turns = Array.isArray(answer.segments) ? await inTurns(false) : null;
        segments = turns?.some((turn) => turn.speaker)
          ? linesByTime(answer.segments.filter((each: { start?: unknown; end?: unknown; text?: unknown }) => typeof each.start === "number" && typeof each.end === "number" && typeof each.text === "string"), turns, args.piece, args.startMs)
          : pieceSegments(answer.text, args.piece, args.startMs, args.durationMs);
      } else {
        const turns = await inTurns(true);
        segments = turns ? linesOfTurns(turns, args.piece, args.startMs) : pieceSegments(await transcribeWhatsAppVoice(audio, signal, { vocabulary, language: speech.language, model }), args.piece, args.startMs, args.durationMs);
      }
    } catch (error) {
      failed = true;
      console.error(`meeting piece ${args.piece} was not written down: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await ctx.storage.delete(args.storageId).catch(() => {});
    }
    await ctx.runMutation(internal.meetings.phonePieceDone, { id: args.id, piece: args.piece, segments, ...(speakers ? { speakers: Object.fromEntries(Object.entries(speakers).filter(([id]) => segments.some((line) => line.speaker === id))) } : {}), ...(failed ? { droppedMs: args.durationMs } : {}) });
    return null;
  },
});

export const context = internalQuery({
  args: { id: v.id("meetings"), device: v.optional(v.id("petDevices")), seq: v.number() },
  handler: async (ctx, args) => {
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.device !== args.device || meeting.status !== "listening") throw new Error("This computer isn't recording that meeting.");
    const settings = meeting.speech;
    if (settings?.provider !== "groq") throw new Error("Cloud transcription is off. Select Groq in speech settings before starting a new recording.");
    const saved = await ctx.db.query("meetingSegments").withIndex("by_meeting", (q) => q.eq("meetingId", args.id).eq("seq", args.seq)).first();
    return { settings, saved: saved ? { text: saved.text } : null };
  },
});

export const save = internalMutation({
  args: { id: v.id("meetings"), seq: v.number(), source: v.union(v.literal("you"), v.literal("them")), speaker: v.optional(v.string()), startMs: v.number(), endMs: v.number(), text: v.string() },
  handler: async (ctx, args) => {
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.status !== "listening") return;
    const existing = await ctx.db.query("meetingSegments").withIndex("by_meeting", (q) => q.eq("meetingId", args.id).eq("seq", args.seq)).first();
    if (existing) return;
    const { id, ...segment } = args;
    await ctx.db.insert("meetingSegments", { ...segment, meetingId: id });
    if (args.text) await ctx.db.patch(id, { segments: meeting.segments + 1, aliveAt: Date.now(), ...(args.speaker ? { speakers: withSpeakers(meeting.speakers, { [args.speaker]: { source: args.source } }) } : {}) });
  },
});

/** The key stays on Perry's server. A completed chunk is saved before its answer returns to the pet. */
export const transcribe = action({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), id: v.id("meetings"), seq: v.number(), source: v.union(v.literal("you"), v.literal("them")), speaker: v.optional(v.string()), startMs: v.number(), endMs: v.number(), audio: v.string() },
  handler: async (ctx, args): Promise<{ text: string }> => {
    assertDashboardKey(args.key);
    if (args.speaker !== undefined && !/^s\d{1,4}$/.test(args.speaker)) throw new Error("Invalid speech chunk.");
    if (!Number.isSafeInteger(args.seq) || args.seq < 0 || args.startMs < 0 || args.endMs <= args.startMs || args.endMs - args.startMs > 30_000 || args.audio.length > 1_400_000) throw new Error("Invalid speech chunk.");
    const { settings, saved } = await ctx.runQuery(internal.speech.context, { id: args.id, device: args.device, seq: args.seq });
    if (saved) return saved;
    const key = await ctx.runQuery(internal.secrets.get, { name: "GROQ_API_KEY" });
    if (!key) throw new Error("Add a Groq speech key in Settings → Perry, or select the local model.");
    const audio = Buffer.from(args.audio, "base64");
    const expectedBytes = Math.round((args.endMs - args.startMs) * 16) * 2;
    if (audio.length !== expectedBytes || audio.length < 2) throw new Error("Speech must be 16 kHz mono PCM16.");
    const wave = speechWav(audio);
    const form = new FormData();
    form.set("file", new Blob([wave], { type: "audio/wav" }), "speech.wav");
    form.set("model", "whisper-large-v3");
    form.set("response_format", "json");
    if (settings.language !== "auto") form.set("language", settings.language);
    if (settings.vocabulary.trim()) form.set("prompt", settings.vocabulary.trim());
    const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(response.status === 401 ? "Groq rejected the speech key. Update it in Settings." : response.status === 429 ? "Groq's speech limit was reached. The audio chunk will be retried." : `Groq transcription failed (${response.status}).`);
    const answer = await response.json();
    if (typeof answer.text !== "string") throw new Error("Groq returned no transcript.");
    const text = answer.text.trim().slice(0, 4000);
    await ctx.runMutation(internal.speech.save, { id: args.id, seq: args.seq, source: args.source, ...(args.speaker ? { speaker: args.speaker } : {}), startMs: args.startMs, endMs: args.endMs, text });
    return { text };
  },
});

/**
 * Riff's dictation (components/notes/live-speech.ts): the speech model the
 * Transcription settings name, run on this computer whatever those settings send
 * meetings to, in the language they name.
 */
async function dictationOptions(ctx: ActionCtx, spoken?: string): Promise<DictationOptions & { label: string; locale: string | null }> {
  const settings = (await ctx.runQuery(internal.installation.get, {}))?.meetingSpeech;
  const size = settings?.model ?? "small";
  // Live dictation needs to know the language. Its country is the browser's, when that speaks the same one ("en-IN").
  const language = settings?.language ?? "en";
  const locale = language === "auto" ? null : spoken && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(spoken) && spoken.split("-")[0] === language ? spoken : language;
  return { locale, model: process.env.PERRY_VOICE_MODEL ?? `onnx-community/whisper-${size}`, language: settings?.language ?? "en", label: size === "small" ? "about 240 MB" : "about 1 GB" };
}

/** The owner's words, for the speech model to listen for. */
const spelled = (vocabulary: string) => {
  const words = vocabulary.split(", ").map((word) => word.trim()).filter(Boolean);
  return vocabulary.length >= 800 ? words.slice(0, -1) : words; // cut at 800 characters (writing.ts), so its last can be half a word
};

/**
 * Whether dictation can start: the model is here, downloading, or missing. `live`: words come as they are said
 * (server/live-dictation.ts). `warm` loads Whisper ahead of the first words, when it is Whisper that writes them.
 * `spoken` is the browser's language.
 */
export const dictationModel = action({
  args: { key: v.string(), warm: v.optional(v.boolean()), spoken: v.optional(v.string()) },
  handler: async (ctx, args): Promise<DictationModel & { size: string; live?: true }> => {
    assertDashboardKey(args.key);
    const options = await dictationOptions(ctx, args.spoken);
    const whisper = modelState(options);
    const live = await liveState(options.locale, whisper.state !== "ready");
    if (live.state === "ready") return { state: "ready", size: "", live: true };
    if (whisper.state === "ready") {
      // Whisper writes until Apple's model is here. The owner took the bigger download already, so this one is fetched for them.
      if (live.state === "missing" && options.locale) void installLive(options.locale);
      return { ...modelState(options, args.warm === true), size: options.label };
    }
    // Nothing to write with yet: Apple's model is the one to fetch where it can be used, unless Whisper's is on its way.
    if (whisper.state === "missing" && (live.state === "downloading" || live.state === "failed")) return { ...live, size: "" };
    if (whisper.state === "missing" && live.state === "missing") return { state: "missing", size: "" };
    return { ...whisper, size: options.label };
  },
});

/** The owner asked for the speech model: fetched once, by macOS from Apple or from Hugging Face, then it runs offline. */
export const downloadDictationModel = action({
  args: { key: v.string(), spoken: v.optional(v.string()) },
  handler: async (ctx, args): Promise<DictationModel & { size: string }> => {
    assertDashboardKey(args.key);
    const options = await dictationOptions(ctx, args.spoken);
    const live = await liveState(options.locale, true);
    if (live.state === "ready") return { state: "ready", size: "" };
    if (live.state !== "none" && options.locale) {
      void installLive(options.locale);
      return { state: "downloading", progress: live.state === "downloading" ? live.progress : 0, size: "" };
    }
    return { ...downloadModel(options), size: options.label };
  },
});

/** One piece of what the owner said: 16 kHz mono PCM16 of at most 30 seconds, base64. */
export const dictate = action({
  args: { key: v.string(), audio: v.string(), spoken: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ text: string } | { missing: true }> => {
    assertDashboardKey(args.key);
    // ArgumentError, so the dashboard shows these words rather than a generic failure.
    if (args.audio.length > 1_300_000) throw new ArgumentError("That piece of speech is too long. Pause now and then while you talk.");
    const pcm = Buffer.from(args.audio, "base64");
    if (pcm.length < 3_200 || pcm.length % 2) throw new ArgumentError("That piece of speech couldn't be read.");
    const options = await dictationOptions(ctx, args.spoken);
    const vocabulary = await ctx.runQuery(internal.writing.vocabularyPrompt, {});
    if (options.locale && (await liveState(options.locale, false)).state === "ready") {
      const text = await writeDown(pcm, { locale: options.locale, words: spelled(vocabulary) }).catch(() => null);
      if (text !== null) return { text: text.slice(0, 4_000) };
      // It failed: Whisper writes it, if it is here.
    }
    const text = await transcribePiece(pcm, options, vocabulary).catch((error: unknown) => { throw new ArgumentError(error instanceof Error ? error.message : String(error)); });
    return text === null ? { missing: true } : { text: text.slice(0, 4_000) };
  },
});

/**
 * What the microphone heard since the last call, while the owner speaks: 16 kHz mono PCM16, base64, a fraction of a
 * second of it. Answers with the words settled after the first `have` and those still being heard; `end` closes it.
 */
export const dictateLive = action({
  args: { key: v.string(), id: v.string(), audio: v.string(), have: v.number(), start: v.optional(v.boolean()), end: v.optional(v.boolean()), spoken: v.optional(v.string()) },
  handler: async (ctx, args): Promise<Heard> => {
    assertDashboardKey(args.key);
    if (!/^[\w-]{16,64}$/.test(args.id) || !Number.isSafeInteger(args.have) || args.have < 0 || args.audio.length > 1_300_000) throw new ArgumentError("That piece of speech couldn't be read.");
    const options = await dictationOptions(ctx, args.spoken);
    if (!options.locale) throw new ArgumentError("Live dictation needs a language. Choose one in Settings → Meetings.");
    const words = !args.start ? [] : spelled(await ctx.runQuery(internal.writing.vocabularyPrompt, {}));
    return await hear(args.id, { locale: options.locale, words }, Buffer.from(args.audio, "base64"), args.have, args.start === true, args.end === true)
      .catch((error: unknown) => { throw new ArgumentError(error instanceof Error ? error.message : String(error)); });
  },
});
