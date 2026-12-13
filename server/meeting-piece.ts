import { fork } from "node:child_process";
import { join, resolve } from "node:path";
import { HOME } from "../runner/home";
import { killTree } from "../lib/kill-tree";
import { readMeeting, readVoices, saveMeeting, voicesDir } from "../pet/voices.js";

/**
 * Who said what in a phone's recording (convex/speech.ts phonePiece): the piece is cut into one voice's turns on this
 * computer (meeting-piece-worker.mjs), and the voices are matched to the speakers of the pieces before it, and to the
 * people Perry remembers (pet/voices.js). The sound is only ever in that worker's memory.
 */

/** One turn of the piece, in seconds from its start; `speaker` is the meeting's id for the voice ("s1"), when voices were told apart. */
export type Turn = { start: number; end: number; text: string; speaker?: string };
/** What each voice of the piece turned out to be: a remembered person (`name`) or the owner (`you`); `{}` is only "a voice". */
export type PieceSpeakers = Record<string, { name?: string; you?: boolean; recognised?: boolean }>;

const MODELS = process.env.PERRY_MODELS_DIR ?? join(HOME, "models");
const DIR = process.env.PERRY_VOICES_DIR ?? voicesDir(HOME);

type Answer = { seconds: number; parts: Turn[]; found: Array<{ id: string; name?: string; you?: boolean }>; state: unknown; prints: Record<string, { vector: number[]; seconds: number }> };
type Given = { state?: unknown; people: Array<{ name: string; vector: number[] }>; owner: number[] | null };

function runWorker(audio: Buffer, signal: AbortSignal, options: { language: string; model: string; vocabulary?: string; write: boolean }, given: Given): Promise<Answer> {
  signal.throwIfAborted();
  return new Promise((done, fail) => {
    const child = fork(/*turbopackIgnore: true*/ process.env.PERRY_MEETING_PIECE_WORKER ?? resolve("server/meeting-piece-worker.mjs"), [MODELS, options.language, options.model], { windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "json" });
    let seconds = 0;
    let result: Omit<Answer, "seconds"> | undefined;
    let failure: Error | undefined;
    const abort = () => { failure = new Error("Telling voices apart was stopped."); killTree(child); };
    const timeout = () => { failure = new Error("Telling voices apart took too long."); killTree(child); };
    // Decoded: the piece gets a few seconds for each second of it.
    let timer = setTimeout(timeout, 120_000);
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); };
    signal.addEventListener("abort", abort, { once: true });
    child.once("error", (error) => { failure = error; cleanup(); fail(error); });
    child.on("message", (message: { seconds?: number; error?: string } & Partial<Answer>) => {
      if (typeof message.seconds === "number") { seconds = message.seconds; clearTimeout(timer); timer = setTimeout(timeout, 120_000 + message.seconds * (options.write ? 2_000 : 500)); }
      else if (message.parts) result = { parts: message.parts, found: message.found ?? [], state: message.state, prints: message.prints ?? {} };
      else if (typeof message.error === "string") failure = new Error(message.error);
    });
    child.once("exit", () => {
      cleanup();
      if (failure) fail(failure);
      else if (!result) fail(new Error("Telling voices apart ended without an answer."));
      else done({ seconds, ...result });
    });
    if (signal.aborted) abort();
    else child.send({ vocabulary: options.vocabulary, audio: audio.toString("base64"), write: options.write, ...given }, (error) => { if (error) { failure = error; killTree(child); } });
  });
}

/** Pieces of one recording are done one at a time, in the order they get here, or two would both make a "s1". Gone from here when its turn is over. */
const turns = new Map<string, Promise<unknown>>();

/**
 * A piece cut into turns by voice, each with the speaker it is: a new "s2", or the one it matches from the pieces before,
 * which this meeting's file on this computer holds. `write`: each turn written down too (local Whisper). `memory`: whether
 * Perry may also know the people it was told the names of, and the owner's own voice, from what it kept before. Fails when it
 * could not be done (no ffmpeg, no models); the caller then writes the piece down as before.
 */
export function diarizePiece(meetingId: string, audio: Buffer, signal: AbortSignal, options: { language: string; model: string; vocabulary?: string; write: boolean; memory: boolean }): Promise<{ parts: Turn[]; speakers: PieceSpeakers }> {
  const run = async () => {
    const kept = readMeeting(DIR, meetingId);
    const known = options.memory ? readVoices(DIR) : { people: {} as Record<string, { vector: number[] }>, owner: undefined };
    const answer = await runWorker(audio, signal, options, {
      state: kept?.cluster,
      people: Object.entries(known.people).map(([name, print]) => ({ name, vector: print.vector })),
      owner: known.owner?.vector ?? null,
    });
    // What the meeting's speakers sound like is only kept, to name them from later, when the owner lets Perry remember voices.
    saveMeeting(DIR, meetingId, { cluster: answer.state, ...(options.memory ? { speakers: answer.prints } : {}) });
    const speakers: PieceSpeakers = {};
    for (const part of answer.parts) if (part.speaker) speakers[part.speaker] ??= {};
    for (const found of answer.found) speakers[found.id] = found.name ? { name: found.name, recognised: true } : { you: true, recognised: true };
    return { parts: answer.parts, speakers };
  };
  const before = turns.get(meetingId) ?? Promise.resolve();
  const next = before.catch(() => {}).then(run);
  turns.set(meetingId, next);
  // Settled and nobody queued behind it: nothing to remember.
  const forget = () => { if (turns.get(meetingId) === next) turns.delete(meetingId); };
  void next.then(forget, forget);
  return next;
}
