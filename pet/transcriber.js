import { utilityProcess } from "electron";
import { join } from "node:path";

/**
 * What he is told, as text (talking to him: pet:transcribe), run by listen-worker.js in a process of its own that goes
 * when nothing was asked for a while, and the model's memory with it. Whisper used to be loaded into the main process
 * (whisper.js there), which held a few hundred MB of model for as long as he ran, and stalled the process for a second or
 * more at a time (on Windows that drops the mouse hook; see main.js applyMouse).
 *
 * One request at a time, in order. `warm()` loads the model ahead of the words (hold-to-talk calls it as the key goes down).
 */
const IDLE_MS = 90_000;
/** A warm-up may be the first download of the model (hundreds of MB, nothing reports it): the worker is left this long to finish it. */
const WARM_IDLE_MS = 15 * 60_000;
/** A request that has not been answered or made progress for this long has stalled (a first download can be slow, but it reports). */
const STUCK_MS = 120_000;

/** Electron cannot kill a utility process until it has a PID. A cancelled
 * recording may already be gone by the time its worker actually starts. */
export function stopSpeechWorker(worker) {
  if (!worker) return;
  if (worker.pid !== undefined) {
    worker.kill();
    return;
  }
  const stop = () => worker.kill();
  worker.once("spawn", stop);
  // A failed launch can exit without ever spawning.
  worker.once("exit", () => worker.off("spawn", stop));
}

export function transcriber({ here, models, onStalled = () => {} }) {
  let worker = null;
  let idle = null;
  let seq = 0;
  /** What is being written down: its sequence number, who waits, who hears the download. */
  let job = null;
  const queue = [];
  let stuck = null;
  let disposed = false;

  const kill = () => {
    const gone = worker;
    worker = null;
    clearTimeout(idle);
    clearTimeout(stuck);
    stopSpeechWorker(gone);
  };
  const later = (ms = IDLE_MS) => {
    clearTimeout(idle);
    idle = setTimeout(() => { if (!job && !queue.length) kill(); }, ms);
  };
  const finish = (error, text) => {
    const done = job;
    job = null;
    clearTimeout(stuck);
    if (done) { if (error) done.reject(error); else done.resolve(text); }
    pump();
    if (worker && !job && !disposed) later();
  };
  const watch = () => {
    clearTimeout(stuck);
    stuck = setTimeout(() => {
      kill();
      onStalled();
      finish(new Error("Writing it down took too long."));
    }, STUCK_MS);
  };
  function start() {
    if (worker) return worker;
    const forked = utilityProcess.fork(join(here, "listen-worker.js"), [models, process.env.PERRY_VOICE_LANGUAGE ?? "english"], {
      serviceName: "Perry voice", stdio: "ignore", allowLoadingUnsignedLibraries: true,
      env: { ...process.env, PERRY_VOICE_MODEL: process.env.PERRY_VOICE_MODEL ?? "onnx-community/whisper-small" },
    });
    forked.on("message", (message) => {
      if (worker !== forked || !job) return;
      if (message.type === "progress") {
        watch();
        job.progress?.({ file: message.file, loaded: message.loaded, total: message.total });
      } else if (message.seq === job.seq) {
        if (message.type === "done") finish(null, message.text ?? "");
        else finish(new Error(message.error ?? "The voice model couldn't be loaded or run. Perry downloads it once, so check the internet connection."));
      }
    });
    forked.once("error", () => { if (worker === forked) { kill(); finish(new Error("The voice worker failed.")); } });
    forked.on("exit", () => {
      if (worker !== forked) return;
      worker = null;
      clearTimeout(idle);
      finish(new Error("Writing it down stopped unexpectedly."));
    });
    worker = forked;
    return forked;
  }
  function pump() {
    if (job || !queue.length || disposed) return;
    job = queue.shift();
    try {
      start().postMessage({ seq: job.seq, samples: job.samples, vocabulary: job.vocabulary, mode: "plain", ...(job.language ? { language: job.language } : {}) });
      watch();
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  }
  return {
    /** What was said, as text; `progress` hears how the model's first download goes. */
    transcribe: (samples, progress, language, vocabulary) => new Promise((resolve, reject) => {
      if (disposed) return reject(new Error("Perry is closing."));
      queue.push({ seq: ++seq, samples, progress, language, vocabulary, resolve, reject });
      pump();
    }),
    /** Load the model ahead of the words, and let the worker go again if none come. */
    warm() {
      if (disposed) return;
      try { start().postMessage({ warm: true }); later(WARM_IDLE_MS); } catch { /* The first words will say what is wrong. */ }
    },
    dispose() {
      disposed = true;
      kill();
      for (const waiting of queue.splice(0)) waiting.reject(new Error("Perry is closing."));
      job?.reject(new Error("Perry is closing."));
      job = null;
    },
  };
}
