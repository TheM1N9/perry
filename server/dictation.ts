import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { HOME } from "../runner/home";
import { killTree } from "../lib/kill-tree";

/**
 * Riff's dictation on this computer: short pieces of speech in, words out, by the
 * Whisper that voice notes and the pet already use (in ~/.perry/models). Nothing
 * goes to the browser's speech service, which in Chrome is Google's and in the
 * desktop app does not work at all.
 *
 * One worker (dictation-worker.mjs) holds the model while words keep coming and
 * goes after IDLE_MS without any, taking its memory with it. A missing model is
 * reported, never fetched, until the owner asks for the download (`download`).
 */

export type DictationOptions = { model: string; language: string };
export type DictationModel =
  | { state: "ready" | "missing" }
  | { state: "downloading"; progress: number }
  | { state: "failed"; error: string };

const IDLE_MS = 2 * 60_000;
/** A phrase normally takes a second or two; the first one waits for the model to load as well. */
const PIECE_MS = 60_000;
const MODELS = process.env.PERRY_MODELS_DIR ?? join(HOME, "models");

/** Whether a model's files are all on this computer (q8, as the workers load it). */
export function hasModel(model: string): boolean {
  const dir = join(MODELS, ...model.split("/"));
  try {
    const files = readdirSync(join(dir, "onnx"));
    return existsSync(join(dir, "config.json")) && existsSync(join(dir, "tokenizer.json"))
      // Exactly these (or their weights beside them): a download still running leaves "….onnx.tmp.…" files.
      && files.some((name) => /^encoder_model_quantized\.onnx(_data(_\d+)?)?$/.test(name)) && files.some((name) => /^decoder_model_merged_quantized\.onnx(_data(_\d+)?)?$/.test(name));
  } catch { return false; /* no folder: not downloaded */ }
}

type Waiting = { done: (text: string) => void; fail: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type Worker = { child: ChildProcess; options: DictationOptions; waiting: Map<number, Waiting>; next: number; idle?: ReturnType<typeof setTimeout>;
  loading?: { done: () => void; fail: (error: Error) => void; files: Map<string, { loaded: number; total: number }> } };
let worker: Worker | null = null;
/** The download the owner asked for; kept after it ends only to say how it went. */
let download: { model: string; promise: Promise<void>; files: Map<string, { loaded: number; total: number }>; error?: string } | null = null;

function stopWorker(current: Worker, why: string) {
  if (worker === current) worker = null;
  clearTimeout(current.idle);
  for (const [, waiting] of current.waiting) { clearTimeout(waiting.timer); waiting.fail(new Error(why)); }
  current.waiting.clear();
  current.loading?.fail(new Error(why));
  current.loading = undefined;
  if (current.child.exitCode === null) killTree(current.child);
}

function idle(current: Worker) {
  clearTimeout(current.idle);
  current.idle = setTimeout(() => { if (!current.waiting.size && !current.loading) stopWorker(current, "Dictation went idle."); }, IDLE_MS);
}

function workerFor(options: DictationOptions): Worker {
  if (worker && worker.options.model === options.model && worker.options.language === options.language && worker.child.exitCode === null) return worker;
  if (worker) stopWorker(worker, "Speech settings changed.");
  const child = fork(/*turbopackIgnore: true*/ process.env.PERRY_DICTATION_WORKER ?? resolve("server/dictation-worker.mjs"), [MODELS, options.language, options.model],
    { windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "json" });
  const current: Worker = { child, options, waiting: new Map(), next: 0 };
  worker = current;
  child.on("message", (message: { type?: string; id?: number; text?: string; error?: string; file?: string; loaded?: number; total?: number }) => {
    if (message.type === "progress" && message.file && current.loading) current.loading.files.set(message.file, { loaded: message.loaded ?? 0, total: message.total ?? 0 });
    else if (message.type === "ready" || (message.type === "failed" && message.id === undefined)) {
      const loading = current.loading;
      current.loading = undefined;
      if (message.type === "ready") loading?.done();
      else loading?.fail(new Error(message.error ?? "The speech model didn't load."));
      idle(current);
    } else if (message.id !== undefined) {
      const waiting = current.waiting.get(message.id);
      if (!waiting) { idle(current); return; } // a piece that already timed out
      current.waiting.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.type === "text") waiting.done(message.text ?? "");
      else waiting.fail(new Error(message.error ?? "Whisper couldn't write that down."));
      idle(current);
    }
  });
  child.once("error", (error) => stopWorker(current, error.message));
  child.once("exit", () => stopWorker(current, "Dictation stopped unexpectedly. Try again."));
  idle(current);
  return current;
}

/** Load the model into the worker, downloading it first when asked. */
function load(options: DictationOptions, downloadIt: boolean, files = new Map<string, { loaded: number; total: number }>()): Promise<void> {
  const current = workerFor(options);
  return new Promise<void>((done, fail) => {
    current.loading = { done, fail, files };
    current.child.send({ type: "load", download: downloadIt }, (error) => { if (error) stopWorker(current, error.message); });
  });
}

/** How the model stands; `warm` starts loading a model that is there, so the first words need not wait for it. */
export function modelState(options: DictationOptions, warm = false): DictationModel {
  if (download?.model === options.model && !download.error && !hasModel(options.model)) {
    const all = [...download.files.values()];
    return { state: "downloading", progress: all.reduce((sum, file) => sum + file.loaded, 0) / Math.max(1, all.reduce((sum, file) => sum + file.total, 0)) };
  }
  if (download?.model === options.model && download.error && !hasModel(options.model)) return { state: "failed", error: download.error };
  if (!hasModel(options.model)) return { state: "missing" };
  if (warm && (!worker || worker.options.model !== options.model || worker.options.language !== options.language)) void load(options, false).catch(() => { /* said again by the first piece */ });
  return { state: "ready" };
}

/** Fetch the model from Hugging Face into ~/.perry/models, once; asking again while it runs changes nothing. */
export function downloadModel(options: DictationOptions): DictationModel {
  if (hasModel(options.model)) return { state: "ready" };
  if (download?.model === options.model && !download.error) return modelState(options);
  const files = new Map<string, { loaded: number; total: number }>();
  const started = { model: options.model, files, promise: Promise.resolve() } as NonNullable<typeof download>;
  started.promise = load(options, true, files).catch((error: Error) => {
    started.error = /fetch|network|ENOTFOUND|EAI_AGAIN|ECONN/i.test(error.message)
      ? "Couldn't reach the download. Check this computer's internet connection, then try again."
      : `The download didn't finish: ${error.message}`;
  });
  download = started;
  return modelState(options);
}

/** What was said in one piece of speech: 16 kHz mono PCM16. Null when the model is not on this computer. */
export async function transcribePiece(pcm: Buffer, options: DictationOptions): Promise<string | null> {
  if (!hasModel(options.model)) return null;
  const current = workerFor(options);
  const id = current.next++;
  return await new Promise<string>((done, fail) => {
    const timer = setTimeout(() => {
      current.waiting.delete(id);
      // A worker stuck this long is ended, with what queued behind it: the next piece starts a fresh one.
      if (!current.waiting.size) idle(current);
      else stopWorker(current, "Writing that down took too long. Try again, or type it below.");
      fail(new Error("Writing that down took too long. Try again, or type it below."));
    }, PIECE_MS);
    current.waiting.set(id, { done, fail, timer });
    clearTimeout(current.idle);
    current.child.send({ type: "transcribe", id, audio: pcm.toString("base64") }, (error) => { if (error) stopWorker(current, error.message); });
  });
}
