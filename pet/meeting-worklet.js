/**
 * The audio thread of the page that hears a call: the microphone (input 0) and
 * what the computer plays (input 1), block by block on one clock, so a moment
 * of one can be held up against the same moment of the other. Handed to the
 * page in tenths of a second. No outputs: nothing heard here is played.
 */

const BLOCK = 1600;
/** Sound sent in waits for this much (0.1 s at 16 kHz) before it plays, and is cut to this much (2 s) when it runs ahead. */
const FED_START = 1600;
const FED_MOST = 32_000;

class PerryMixer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mic = new Float32Array(BLOCK);
    this.system = new Float32Array(BLOCK);
    this.filled = 0;
    // Sound sent in as numbers (Linux's monitor, read by the pet), not as an input: a queue, played from once a
    // little is in it, so a late delivery is a gap and not a stutter, and never more than a couple of seconds.
    this.fed = [];
    this.fedAt = 0;
    this.fedLeft = 0;
    this.playing = false;
    this.port.onmessage = (event) => {
      const samples = event.data?.samples;
      if (!(samples instanceof Float32Array)) return;
      this.fed.push(samples);
      this.fedLeft += samples.length;
      while (this.fedLeft > FED_MOST && this.fed.length > 1) {
        const dropped = this.fed.shift();
        this.fedLeft -= dropped.length - this.fedAt;
        this.fedAt = 0;
      }
    };
  }

  /** The next sound sent in, or silence when none is waiting. */
  fedSample() {
    if (!this.playing) {
      if (this.fedLeft < FED_START) return 0;
      this.playing = true;
    }
    while (this.fed.length && this.fedAt >= this.fed[0].length) {
      this.fed.shift();
      this.fedAt = 0;
    }
    if (!this.fed.length) {
      this.playing = false;
      return 0;
    }
    this.fedLeft -= 1;
    return this.fed[0][this.fedAt++];
  }

  process(inputs) {
    const length = inputs[0]?.[0]?.length ?? inputs[1]?.[0]?.length ?? 128;
    for (let at = 0; at < length; at += 1) {
      this.mic[this.filled] = mono(inputs[0], at);
      this.system[this.filled] = mono(inputs[1], at) + this.fedSample();
      this.filled += 1;
      if (this.filled === BLOCK) {
        this.port.postMessage({ mic: this.mic, system: this.system }, [this.mic.buffer, this.system.buffer]);
        this.mic = new Float32Array(BLOCK);
        this.system = new Float32Array(BLOCK);
        this.filled = 0;
      }
    }
    return true;
  }
}

function mono(channels, at) {
  if (!channels?.length) return 0;
  let sum = 0;
  for (const channel of channels) sum += channel[at] ?? 0;
  return sum / channels.length;
}

registerProcessor("perry-mixer", PerryMixer);
