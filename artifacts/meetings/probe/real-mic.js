import { spawnSync } from "node:child_process";
import { closeSync, constants, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

/**
 * A real default microphone for Linux CI: a PulseAudio or PipeWire pipe source, set as the system's default input and
 * fed in real time from a known recording. Nothing in Chromium is replaced, so the production getUserMedia call,
 * device choice, constraints, resampling, worklet, worker and backend all hear it. Silence is digital zeros, which is
 * what a muted or blocked microphone sends. It can be unplugged and plugged back in like a USB headset.
 */
export function realMicrophone({ dir, wav }) {
  if (process.platform !== "linux") throw new Error("The pipe-source microphone needs PulseAudio or PipeWire on Linux.");
  const { rate, channels, data } = readWave(wav);
  const fifo = join(dir, "perry-ci-mic.fifo");
  const tick = 100;
  const bytesPerTick = Math.round(rate * tick / 1000) * channels * 2;
  const silence = Buffer.alloc(bytesPerTick);
  const pactl = (...args) => {
    const ran = spawnSync("pactl", args, { encoding: "utf8", timeout: 10_000 });
    if (ran.error || ran.status !== 0) throw new Error(`pactl ${args[0]}: ${ran.error ?? ran.stderr}`);
    return ran.stdout.trim();
  };
  // The sound server makes the FIFO itself; one left behind by an earlier run would be in its way.
  rmSync(fifo, { force: true });
  let module = null;
  let fd = null;
  let pending = [];
  let written = 0;
  let dropped = 0;
  let waiters = [];
  const timer = setInterval(() => {
    if (fd === null) return;
    let chunk = silence;
    let speech = 0;
    if (pending.length) {
      chunk = pending[0].subarray(0, bytesPerTick);
      speech = chunk.length;
      if (chunk.length < bytesPerTick) chunk = Buffer.concat([chunk, silence.subarray(chunk.length)]);
    }
    // Speech leaves the queue only once the pipe has taken it; what it refused goes again on the next tick.
    let wrote = 0;
    try { wrote = writeSync(fd, chunk); }
    catch (error) { if (error.code === "EAGAIN") dropped += chunk.length; else throw error; }
    written += wrote;
    if (speech) {
      pending[0] = pending[0].subarray(Math.min(wrote, speech));
      if (!pending[0].length) pending.shift();
    }
    if (!pending.length && waiters.length) { for (const resolve of waiters) resolve(); waiters = []; }
  }, tick);
  const api = {
    name: "Perry-CI-microphone",
    /** Add the source and make it the default input, as plugging in a headset does. */
    plug() {
      module = pactl("load-module", "module-pipe-source", "source_name=perry_ci_mic", `file=${fifo}`, "format=s16le", `rate=${rate}`, `channels=${channels}`, `source_properties=device.description=${api.name}`);
      pactl("set-default-source", "perry_ci_mic");
      fd = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
    },
    /** Take the source away while it is in use. */
    unplug() {
      if (fd !== null) closeSync(fd);
      fd = null;
      if (module) pactl("unload-module", module);
      module = null;
    },
    /** Speak the recording once, after anything already queued; resolves when the last of it has been written. */
    say() {
      pending.push(data);
      return new Promise((resolve) => { waiters.push(resolve); });
    },
    stats: () => ({ written, dropped, rate, channels, seconds: data.length / (rate * channels * 2) }),
    dispose() {
      clearInterval(timer);
      for (const resolve of waiters) resolve();
      waiters = [];
      pending = [];
      try { api.unplug(); } catch (error) { console.error(`could not remove the CI microphone: ${error}`); }
      rmSync(fifo, { force: true });
    },
  };
  return api;
}

/** PCM16 samples, rate and channels from a WAV file. */
function readWave(path) {
  const wav = readFileSync(path);
  let format;
  let data;
  for (let at = 12; at + 8 <= wav.length;) {
    const size = wav.readUInt32LE(at + 4);
    const name = wav.toString("ascii", at, at + 4);
    if (name === "fmt ") format = wav.subarray(at + 8, at + 8 + size);
    if (name === "data") data = wav.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  if (!format || !data || format.readUInt16LE(0) !== 1 || format.readUInt16LE(14) !== 16) throw new Error("The CI microphone needs a PCM16 WAV file.");
  return { channels: format.readUInt16LE(2), rate: format.readUInt32LE(4), data };
}
