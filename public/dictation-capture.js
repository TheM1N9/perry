// What the microphone hears, as 16 kHz mono PCM16, a sixth of a second at a time (components/notes/stream-speech.ts).
const RATE = 16_000;
const PIECE = 2_560;

registerProcessor("dictation-capture", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Int16Array(PIECE);
    this.filled = 0;
    // Each sample out is the mean of those it stands for, which is filter enough for speech.
    this.sum = 0;
    this.count = 0;
    this.due = 0;
    this.open = true;
    this.port.onmessage = () => { this.send(); this.port.postMessage(null); this.open = false; };
  }
  send() {
    if (!this.filled) return;
    const piece = this.piece.slice(0, this.filled);
    this.filled = 0;
    this.port.postMessage(piece, [piece.buffer]);
  }
  process([channels]) {
    const length = channels[0]?.length ?? 0;
    for (let at = 0; at < length; at++) {
      let sample = 0;
      for (const channel of channels) sample += channel[at] / channels.length;
      this.sum += sample;
      this.count++;
      this.due += RATE;
      if (this.due < sampleRate) continue;
      this.due -= sampleRate;
      this.piece[this.filled++] = Math.max(-32_768, Math.min(32_767, Math.round(this.sum / this.count * 32_767)));
      this.sum = this.count = 0;
      if (this.filled === PIECE) this.send();
    }
    return this.open;
  }
});
