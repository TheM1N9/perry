// A phone recording's piece, told apart by voice, in a process of its own (server/meeting-piece.ts forks it): decoded
// by ffmpeg, cut into one voice's turns (pet/diarize.js), and, when `write` is set, each turn written down by the
// same Whisper as everything else (pet/whisper.js). It answers { seconds } once the sound is decoded, then
// { parts, found, state, prints }: each turn with the speaker it is, the meeting's speakers as they stand (to be
// given back with the next piece) and their voiceprints. Voiceprints are plain numbers; the sound itself goes nowhere.

import { spawn } from "node:child_process";

const [modelsDir, language, model] = process.argv.slice(2);
let decoder;
process.on("disconnect", () => { decoder?.kill(); process.exit(1); });
process.once("message", async ({ vocabulary, audio, write, state, people, owner }) => {
  try {
    const samples = await new Promise((done, fail) => {
      const ffmpeg = spawn(process.env.PERRY_FFMPEG ?? "ffmpeg", ["-v", "error", "-read_ahead_limit", "-1", "-i", "cache:pipe:0", "-t", "721", "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      decoder = ffmpeg;
      const chunks = [];
      ffmpeg.once("error", () => fail(new Error("Telling voices apart needs ffmpeg on this computer.")));
      ffmpeg.stdout.on("data", (chunk) => chunks.push(chunk));
      ffmpeg.stdin.on("error", () => {});
      ffmpeg.once("close", (code) => {
        if (code !== 0) return fail(new Error("The recording could not be decoded."));
        const pcm = Buffer.concat(chunks);
        if (!pcm.length || pcm.length % 4) return fail(new Error("The recording has no decodable sound."));
        done(new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)));
      });
      ffmpeg.stdin.end(Buffer.from(audio, "base64"));
    });
    process.send?.({ seconds: samples.length / 16000 });
    const { clusterer, listen, loadDiarizer } = await import("../pet/diarize.js");
    let ready = true;
    // The voice models are small and come once, the way Whisper's does; the speech model is only ever asked for here, never fetched.
    await loadDiarizer(modelsDir).catch((error) => { ready = false; console.error(`the voice models did not load: ${error instanceof Error ? error.message : error}`); });
    let writer = async () => "";
    if (write) {
      const { env } = await import("@huggingface/transformers");
      env.allowRemoteModels = false;
      const { transcribe } = await import("../pet/whisper.js");
      writer = (slice) => transcribe(modelsDir, slice, undefined, { language, model, vocabulary });
    }
    // The meeting's speakers so far, the people to know by voice, and (a phone has only the one microphone) the owner's own.
    const cluster = clusterer({ state, people: (people ?? []).map((person) => ({ name: person.name, vector: Float32Array.from(person.vector) })), owner: owner ? Float32Array.from(owner) : null, allowOwner: true });
    const { parts } = await listen(samples, writer, { diarize: ready, cluster });
    const found = cluster.recognise();
    process.send?.({ parts, found, state: cluster.snapshot(), prints: cluster.prints() }, () => process.exit(0));
  } catch (error) {
    process.send?.({ error: error instanceof Error ? error.message : String(error) }, () => process.exit(1));
  }
});
