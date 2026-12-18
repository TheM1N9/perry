import { fork, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { HOME } from "../../runner/home";

/**
 * Sentences to vectors on this computer, so memory can be searched by meaning
 * ("what do I eat?" finds "I'm vegetarian") and not only by the words it
 * shares with the question.
 *
 * A small multilingual sentence model, 8-bit, run by transformers.js on ONNX
 * Runtime, as the pet runs Whisper (pet/voice.js), in a process of its own
 * (server/embed-worker.mjs): started with the first search or line to embed,
 * and ended once nothing has been asked of it for IDLE_MS, so the GB or so
 * the model holds once it has run goes back to the computer (issue #401). It
 * is downloaded from Hugging Face the first time into ~/.perry/models; after
 * that nothing leaves the computer. Until it is ready, and if it cannot load,
 * memory search is by words alone.
 *
 * Which model was measured, not guessed (issue #220): on the synthetic three-year Brain's labelled questions, by
 * meaning alone, EmbeddingGemma-300m found 90.5% of answers in its top ten,
 * against bge-m3's 73.3%, multilingual-e5-small's 65.5% and the model before
 * it, paraphrase-multilingual-MiniLM-L12-v2's 56%; across Hindi and Telugu
 * 100% against 70, 60 and 30. It is slower (a question takes tens of
 * milliseconds more) and bigger (about 300 MB at 8 bits), which a computer
 * that keeps years of Brain can afford. It is Google's, under the Gemma Terms
 * of Use, downloaded from Hugging Face on first use and never shipped with
 * Perry; PERRY_EMBED_MODEL=Xenova/multilingual-e5-small picks the MIT model
 * instead. When the model changes, every line is embedded again in the
 * background (memories.embedMissing), and search uses both models' vectors
 * until it is done.
 */

export type EmbedModel = {
  id: string;
  /** What goes before a question, and before a line, as the model's card asks. */
  query: string;
  passage: string;
  /** Mean or CLS pooling of a feature-extraction model; "model" for one whose ONNX gives the sentence embedding itself. */
  pooling: "mean" | "cls" | "model";
  dimensions: number;
};

/** Models Perry knows how to run; another id from PERRY_EMBED_MODEL runs with mean pooling and no prefixes. */
const KNOWN: EmbedModel[] = [
  { id: "onnx-community/embeddinggemma-300m-ONNX", query: "task: search result | query: ", passage: "title: none | text: ", pooling: "model", dimensions: 768 },
  { id: "Xenova/multilingual-e5-small", query: "query: ", passage: "passage: ", pooling: "mean", dimensions: 384 },
  { id: "Xenova/paraphrase-multilingual-MiniLM-L12-v2", query: "", passage: "", pooling: "mean", dimensions: 384 },
  { id: "Xenova/bge-m3", query: "", passage: "", pooling: "cls", dimensions: 1024 },
];
export const modelInfo = (id: string): EmbedModel => KNOWN.find((model) => model.id === id) ?? { id, query: "", passage: "", pooling: "mean", dimensions: 0 };

/** Which model; PERRY_EMBED_MODEL picks another feature-extraction model on Hugging Face. */
export const EMBED_MODEL = process.env.PERRY_EMBED_MODEL ?? KNOWN[0].id;

/** The model's process, while it runs: what has been asked of it and not answered yet, and its idle timer. */
type Worker = { child: ChildProcess; pending: Map<number, { done: (vectors?: number[][]) => void; fail: (error: Error) => void }>; next: number; timer?: ReturnType<typeof setTimeout> };
type Global = { __perryEmbedWorker?: Worker; __perryEmbedders?: Map<string, Promise<void>>; __perryEmbeddersReady?: Set<string>; __perryEmbedderError?: string };
// Next can load this module more than once; one model process, and each model loaded once in it.
const box = globalThis as Global;
box.__perryEmbedders ??= new Map();
box.__perryEmbeddersReady ??= new Set();

/**
 * How long the model's process is kept after it was last asked anything (issues #401, #734). It holds ONNX Runtime and
 * the model, over a GB once it has embedded, which only ending it gives back; it starts again in a second or two,
 * which the next search waits for (readyWithin). A chat's turns and a run of embedding ask it again well within a
 * minute; an idle Perry holds none of it. PERRY_EMBED_IDLE_MS sets another time.
 */
const IDLE_MS = Number(process.env.PERRY_EMBED_IDLE_MS) || 60_000;

/** The model's process (server/embed-worker.mjs), started if it is not running. */
function worker(): Worker {
  if (box.__perryEmbedWorker) return box.__perryEmbedWorker;
  // Run as it ships, from the checkout Perry's server starts in, as the WhatsApp voice worker is.
  const child = fork(/*turbopackIgnore: true*/ process.env.PERRY_EMBED_WORKER ?? resolve("server/embed-worker.mjs"), [], { windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"], serialization: "json" });
  const state: Worker = { child, pending: new Map(), next: 0 };
  box.__perryEmbedWorker = state;
  child.on("message", (message: { id: number; vectors?: number[][]; error?: string }) => {
    const waiting = state.pending.get(message.id);
    if (!waiting) return;
    state.pending.delete(message.id);
    if (message.error !== undefined) waiting.fail(new Error(message.error));
    else waiting.done(message.vectors);
    idle(state);
  });
  const gone = (error: Error) => {
    retire(state);
    for (const waiting of state.pending.values()) waiting.fail(error);
    state.pending.clear();
  };
  child.once("error", gone);
  child.once("exit", (code, signal) => gone(new Error(`the sentence model's process ended (${signal ?? `code ${code}`})`)));
  return state;
}

/**
 * The process is no longer the one asked: the next request starts another, with no model loaded. Disconnected,
 * it ends itself (embed-worker.mjs), as it does when this server ends however it ends.
 */
function retire(state: Worker) {
  clearTimeout(state.timer);
  if (box.__perryEmbedWorker === state) {
    box.__perryEmbedWorker = undefined;
    box.__perryEmbedders!.clear();
    box.__perryEmbeddersReady!.clear();
  }
  if (state.child.connected) state.child.disconnect();
}

/** Asked nothing now: it ends IDLE_MS from now unless asked again, and meanwhile does not keep this process up. */
function idle(state: Worker) {
  if (state.pending.size) return;
  clearTimeout(state.timer);
  state.timer = setTimeout(() => { if (!state.pending.size) retire(state); }, IDLE_MS);
  state.timer.unref();
  state.child.unref();
  (state.child.channel as { unref?: () => void } | null | undefined)?.unref?.();
}

/** Send the model's process a request; its vectors, if texts were sent. */
function ask(request: { model: string; texts?: string[]; drop?: boolean }): Promise<number[][] | undefined> {
  const state = worker();
  clearTimeout(state.timer);
  state.child.ref();
  (state.child.channel as { ref?: () => void } | null | undefined)?.ref?.();
  const id = ++state.next;
  return new Promise((done, fail) => {
    state.pending.set(id, { done, fail });
    state.child.send({ id, ...request, pooling: modelInfo(request.model).pooling, cacheDir: join(HOME, "models") }, (error) => {
      if (error && state.pending.delete(id)) { fail(error); idle(state); }
    });
  });
}

function load(model: string): Promise<void> {
  const loaded = box.__perryEmbedders!.get(model);
  if (loaded) return loaded;
  const loading = ask({ model }).then(() => {
    box.__perryEmbeddersReady!.add(model);
    box.__perryEmbedderError = undefined;
  }, (error: Error) => {
    if (box.__perryEmbedders!.get(model) === loading) box.__perryEmbedders!.delete(model);
    box.__perryEmbedderError = error.message;
    throw error;
  });
  box.__perryEmbedders!.set(model, loading);
  return loading;
}

/** Whether vectors can be had now from a model, without waiting for a download. */
export const embedderReady = (model = EMBED_MODEL) => box.__perryEmbeddersReady!.has(model);

/** Why a model last failed to load, if one did. */
export const embedderError = () => box.__perryEmbedderError;

/** Unit-length vectors for each text, as questions or as lines, loading (and the first time, downloading) the model if need be. */
export async function embed(texts: string[], as: "query" | "passage" = "passage", model = EMBED_MODEL): Promise<number[][]> {
  if (texts.length === 0) return [];
  const info = modelInfo(model);
  await load(model);
  const prefix = as === "query" ? info.query : info.passage;
  return (await ask({ model, texts: texts.map((text) => prefix + text) }))!;
}

/** A model no longer needed (the one before, once every line has the new one's vectors) leaves memory. */
export async function unload(model: string) {
  if (!box.__perryEmbedders!.has(model) || model === EMBED_MODEL) return;
  box.__perryEmbedders!.delete(model);
  box.__perryEmbeddersReady!.delete(model);
  await ask({ model, drop: true }).catch(() => {});
}

/** Vectors are unit length, so their dot product is the cosine. */
export function similarity(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length && i < b.length; i++) sum += a[i] * b[i];
  return sum;
}

/** A vector kept inside a row before issue #220: base64 float32. */
export function unpackVector(packed: string): number[] {
  // Copied, since a Buffer's bytes need not start where a Float32Array can.
  return Array.from(new Float32Array(Uint8Array.from(Buffer.from(packed, "base64")).buffer));
}

/** Start loading the model in the background, when it is wanted but not needed yet. */
export function warmUp(model = EMBED_MODEL) {
  void load(model).catch(() => {});
}

/**
 * Whether the model is ready, waiting up to `ms` for it to load: a search
 * just after Perry starts waits the few seconds a model already downloaded
 * takes, rather than going by words alone. A first download is not waited for.
 */
export async function readyWithin(ms: number, model = EMBED_MODEL): Promise<boolean> {
  if (embedderReady(model)) return true;
  const loading = load(model).then(() => true, () => false);
  return await Promise.race([loading, new Promise<boolean>((done) => setTimeout(() => done(false), ms))]);
}
