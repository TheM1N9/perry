// Riff's dictation, in a process of its own (server/dictation.ts forks it): Whisper holds the process it runs in
// for a second or more at a time, which Perry's server must not. It stays while words keep coming, so each phrase
// does not load the model again, and goes when they stop, the model's memory with it.
//
// The same Whisper as talking to the pet and voice notes (pet/whisper.js: transformers.js, q8, on the CPU, kept
// in ~/.perry/models), loaded here rather than through that file so the download switch below is the one its
// library reads. One message at a time: { type: "load", download } and { type: "transcribe", id, audio }, where
// audio is 16 kHz mono PCM16, base64.

import { env, pipeline } from "@huggingface/transformers";

const [modelsDir, language, model] = process.argv.slice(2);
process.on("disconnect", () => process.exit(0));
env.cacheDir = modelsDir;
env.allowRemoteModels = false;

let recognizer = null;
const load = () => recognizer ??= pipeline("automatic-speech-recognition", model, {
  dtype: "q8",
  device: process.env.PERRY_VOICE_DEVICE ?? "cpu",
  progress_callback: (event) => {
    if (event.status === "progress" && event.total) process.send?.({ type: "progress", file: event.file, loaded: event.loaded, total: event.total });
  },
}).catch((error) => { recognizer = null; throw error; });

let queue = Promise.resolve();
process.on("message", (message) => {
  queue = queue.then(() => handle(message)).catch(() => { /* handle answers its own failures */ });
});

async function handle(message) {
  if (message?.type === "load") {
    // Only an asked-for download may reach Hugging Face; otherwise a missing model is said, not fetched.
    env.allowRemoteModels = message.download === true;
    try {
      await load();
      process.send?.({ type: "ready" });
    } catch (error) {
      process.send?.({ type: "failed", error: error instanceof Error ? error.message : String(error) });
    } finally { env.allowRemoteModels = false; }
    return;
  }
  if (message?.type !== "transcribe") return;
  try {
    const bytes = Buffer.from(message.audio, "base64");
    const samples = new Float32Array(Math.floor(bytes.length / 2));
    for (let index = 0; index < samples.length; index++) samples[index] = bytes.readInt16LE(index * 2) / 32_768;
    const whisper = await load();
    const { text } = await whisper(samples, { ...(language === "auto" ? {} : { language }), task: "transcribe" });
    // Whisper names silence and noise rather than leaving them out (as pet/whisper.js strips them).
    process.send?.({ type: "text", id: message.id, text: text.replace(/\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]|\((silence|music|noise)\)/gi, "").trim() });
  } catch (error) {
    process.send?.({ type: "failed", id: message.id, error: error instanceof Error ? error.message : String(error) });
  }
}
