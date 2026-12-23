import { randomUUID } from "@/lib/uuid";

/**
 * The microphone sent as it is heard, for words that come while they are said (server/live-dictation.ts). One request
 * at a time, each with all that was heard since the last, so a slow connection sends bigger pieces rather than more.
 */

export type Heard = { finals: string[]; draft: string };
type Send = (piece: { id: string; audio: Uint8Array; have: number; start: boolean; end: boolean }) => Promise<Heard>;

const BYTES_A_SECOND = 32_000;
/** What is kept to be written down another way if this fails: Whisper hears 30 seconds at most. */
const KEEP_BYTES = 28 * BYTES_A_SECOND;

function joined(pieces: Uint8Array[]) {
  const all = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) { all.set(piece, at); at += piece.length; }
  return all;
}

export type SpeechStream = { /** The microphone closed: settles once the last words have come, or could not. */ stop: () => Promise<void> };

/** `heard` gets the words as they come; `failed`, once, the sound whose words had not settled. Throws when the page cannot capture sound this way. */
export async function streamSpeech(context: AudioContext, source: AudioNode, send: Send, heard: (words: Heard) => void, failed: (audio: Uint8Array, cause: unknown) => void): Promise<SpeechStream> {
  await context.audioWorklet.addModule("/dictation-capture.js");
  const capture = new AudioWorkletNode(context, "dictation-capture", { numberOfOutputs: 0 });
  const id = randomUUID();
  let waiting: Uint8Array[] = [];
  let unsettled: Uint8Array[] = [];
  /** Bytes of `unsettled`. */
  let held = 0;
  let have = 0;
  let start = true;
  let busy = false;
  let closed = false;
  let over = false;
  let finish: () => void = () => {};
  const finished = new Promise<void>((done) => { finish = done; });

  const end = () => {
    over = true;
    capture.port.onmessage = null;
    source.disconnect(capture);
    waiting = unsettled = [];
    finish();
  };
  const pump = async () => {
    if (busy || over) return;
    busy = true;
    try {
      while (waiting.length || closed) {
        const last = closed;
        const audio = joined(waiting);
        waiting = [];
        unsettled.push(audio);
        held += audio.length;
        // Dictation can stay on in a quiet room for hours: what is older than could be written down again is let go.
        while (held - (unsettled[0]?.length ?? 0) >= KEEP_BYTES) held -= unsettled.shift()!.length;
        const words = await send({ id, audio, have, start, end: last });
        start = false;
        have += words.finals.length;
        // Settled words need their sound no more. What is being heard beside them began since the last answer, a moment before at most.
        if (words.finals.length) {
          unsettled = words.draft ? [joined(unsettled).slice(-(2 * BYTES_A_SECOND + audio.length))] : [];
          held = unsettled[0]?.length ?? 0;
        }
        heard(words);
        if (last) { end(); return; }
      }
    } catch (cause) {
      const left = joined([...unsettled, ...waiting]).slice(-KEEP_BYTES);
      end();
      failed(left, cause);
    } finally { busy = false; }
  };
  capture.port.onmessage = (event: MessageEvent<Int16Array | null>) => {
    if (event.data) waiting.push(new Uint8Array(event.data.buffer));
    else closed = true;
    void pump();
  };
  source.connect(capture);
  return {
    stop: () => {
      if (!over && !closed) {
        capture.port.postMessage("stop");
        // The audio thread may be gone already (the device went away): what was heard is still written down.
        setTimeout(() => { if (!closed) { closed = true; void pump(); } }, 300);
      }
      return finished;
    },
  };
}
