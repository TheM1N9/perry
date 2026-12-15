/**
 * Perry Live with computer use: one utterance is one hold on desktop input.
 * Pieces heard while the owner keeps talking go out as previews, which may
 * only open an app, read or point. The whole utterance then goes out as the
 * final message, which releases the hold in the same server transaction.
 * "Stop" or "wait" pauses desktop control like an owner takeover.
 */
export type VoiceCommand = "start" | "finish" | "pause" | "resume";
export type VoiceSend = { voicePreview: string } | { voiceFinal: string };

/** Silence after a transcribed piece before the utterance counts as finished. */
export const SETTLE_MS = 450;
// Commands only on their own or before punctuation: "Stop." or "Wait, the
// other one", never "Stop using Gmail" or "Continue reading the article".
const STOP = /^\s*(?:stop|wait|hold on|pause)(?:\s+(?:please|perry))?\s*(?:$|[.,!?;:]+\s*)/i;
const RESUME = /^\s*(?:go on|go ahead|continue|resume|carry on|keep going)(?:\s+(?:please|perry))?\s*(?:$|[.,!?;:]+\s*)/i;

export function voiceSteer(io: {
  command(id: string, command: VoiceCommand): Promise<unknown>;
  send(text: string, voice: VoiceSend): void;
  /** A new piece with speech is being recorded right now. */
  talking(): boolean;
  /** A recorded piece is still being written down. */
  transcribing(): boolean;
  /** The running turn paused by the owner, if any. */
  paused(): string | undefined;
  /** A turn is running in this chat, so stop and go on are commands for it. */
  acting(): boolean;
  id(): string;
  /** A spoken stop could not reach the server. */
  failed(message: string): void;
}) {
  let current: { id: string; words: string[]; previewed: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  // Sends wait for the start command, so a preview never arrives before its hold.
  let started: Promise<unknown> = Promise.resolve();
  const send = (text: string, voice: VoiceSend) => {
    started = started.then(() => io.send(text, voice));
  };
  const fail = () => { /* The hold expires on the server; the final message still releases it. */ };

  const begin = () => {
    if (current) return current;
    current = { id: io.id(), words: [], previewed: 0 };
    const start = io.command(current.id, "start").catch(fail);
    started = started.then(() => start);
    return current;
  };
  const preview = () => {
    if (!current || current.previewed === current.words.length) return;
    send(current.words.slice(current.previewed).join(" "), { voicePreview: current.id });
    current.previewed = current.words.length;
  };
  const settle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!current) return;
      if (io.talking() || io.transcribing()) return settle();
      const { id, words } = current;
      current = null;
      if (words.length) send(words.join(" "), { voiceFinal: id });
      else void io.command(id, "finish").catch(fail);
    }, SETTLE_MS);
  };

  return {
    /** Speech started in a new recorded piece. */
    voice() {
      if (closed) return;
      begin();
      // The owner went on after a pause: what they said so far is a preview.
      preview();
      // A piece can end with no words (noise, a dropped recording, playback).
      // The settle check waits while speech or transcription continues.
      settle();
    },
    /** One recorded piece was written down. */
    words(text: string) {
      if (closed) return;
      let rest = text.trim();
      if (io.acting() && STOP.test(rest)) {
        rest = rest.replace(STOP, "");
        const id = current?.id ?? io.id();
        current = null;
        clearTimeout(timer);
        // Never let a stop fail silently: retry once, then tell the owner.
        void io.command(id, "pause").catch(() => io.command(id, "pause"))
          .catch(() => io.failed("Couldn’t pause Perry. Use Stop on the pet or press Esc twice."));
      } else if (io.paused() && RESUME.test(rest)) {
        rest = rest.replace(RESUME, "");
        void io.command(io.paused()!, "resume").catch(fail);
      }
      if (!rest && !current) return;
      const utterance = begin();
      if (rest) utterance.words.push(rest);
      if (io.talking()) preview();
      settle();
    },
    /** Mute, exit or unmount: release the hold now and drop unsent words. */
    close() {
      closed = true;
      clearTimeout(timer);
      if (current) void io.command(current.id, "finish").catch(fail);
      current = null;
    },
  };
}
