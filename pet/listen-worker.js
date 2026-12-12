/**
 * Writing down a call, in a process of its own (listen.js forks it). Whisper
 * holds the process it runs in for a second or more at a time, and for a call
 * that is hours of it: in his window's process that would drop the mouse hook
 * on Windows (main.js, applyMouse) and stall his tray. It goes when listening
 * ends, and the model's memory with it.
 *
 * One chunk at a time, as listen.js sends them: what was heard, by whom, and
 * it answers with the words. A chunk of the others on the call (`mode` "turns")
 * is cut into one voice's turns first, each written down on its own and matched to
 * the meeting's speakers by voice (diarize.js): the meeting's speakers so far
 * come with the chunk (`state`) and go back changed, so a worker that falls over
 * forgets nobody. The owner's own (`mode` "print") is written down whole, and its
 * voiceprint kept to know them by on a phone; "split" only cuts, for the cloud,
 * which writes the words down.
 */

import { clusterer, listen, loadDiarizer, voiceprint } from "./diarize.js";
import { transcribe, warmUp } from "./whisper.js";

const [modelsDir, language = "en", model = "small"] = process.argv.slice(2);
/** The people the owner has named, to know by voice (listen.js sends them once, as the worker starts). */
let people = [];
const progress = (event) => process.parentPort.postMessage({ type: "progress", ...event });
/** The voice models that would not load (no network, no disk): not asked again for a while, so each chunk does not wait on it. */
let brokenAt = 0;
const RETRY_AFTER_MS = 5 * 60_000;

/** True when the voice models are loaded, loading them (and downloading, the first time) if need be. */
async function voices() {
  if (brokenAt && Date.now() - brokenAt < RETRY_AFTER_MS) return false;
  try {
    await loadDiarizer(modelsDir, progress);
    brokenAt = 0;
    return true;
  } catch (error) {
    brokenAt = Date.now();
    console.error(`the voice models did not load: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}

process.parentPort.on("message", async ({ data }) => {
  // Hold-to-talk loads the model while the owner is still speaking (PERRY_VOICE_MODEL says which, set as it is forked).
  if (data.warm) return warmUp(modelsDir);
  if (data.configure) {
    people = (data.configure.people ?? []).map((person) => ({ name: person.name, vector: Float32Array.from(person.vector) }));
    return;
  }
  const started = Date.now();
  try {
    const options = { vocabulary: data.vocabulary, language: typeof data.language === "string" ? data.language : language, model: process.env.PERRY_VOICE_MODEL ?? `onnx-community/whisper-${model}` };
    const write = (samples) => transcribe(modelsDir, samples, progress, options);
    if (data.mode === "turns" || data.mode === "split") {
      const ready = await voices();
      const cluster = clusterer({ state: data.state, people });
      const { parts } = await listen(data.samples, data.mode === "split" ? async () => "" : write, { diarize: ready, cluster });
      // Without the voice models there is one part, the whole chunk: Whisper still hears it.
      const text = parts.map((part) => part.text).join(" ").trim();
      // Asked before the state is taken: a voice is named once, and the state remembers that it was.
      const found = cluster.recognise();
      process.parentPort.postMessage({ type: "done", seq: data.seq, text, parts, state: cluster.snapshot(), prints: cluster.prints(), found, ms: Date.now() - started });
      return;
    }
    const text = await write(data.samples);
    // The owner's own voice, for the phone to know them by; a chunk too short to tell leaves none.
    const print = data.mode === "print" && text && await voices() ? await voiceprint(data.samples).catch(() => null) : null;
    process.parentPort.postMessage({ type: "done", seq: data.seq, text, ms: Date.now() - started, ...(print ? { print } : {}) });
  } catch (error) {
    process.parentPort.postMessage({ type: "failed", seq: data.seq, error: error instanceof Error ? error.message : String(error) });
  }
});
