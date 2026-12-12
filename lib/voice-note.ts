/** Kept separate from voice-note.* files, which always go through transcription. */
export const LIVE_AUDIO_FILE = "Perry Live.wav";

/** Both the meeting service and direct voice prompts accept mono 16 kHz PCM16 in a WAV file. */
export function speechWav(audio: Uint8Array) {
  const wave = new Uint8Array(44 + audio.byteLength);
  const view = new DataView(wave.buffer);
  const ascii = new TextEncoder();
  wave.set(ascii.encode("RIFF"));
  view.setUint32(4, 36 + audio.byteLength, true);
  wave.set(ascii.encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wave.set(ascii.encode("data"), 36);
  view.setUint32(40, audio.byteLength, true);
  wave.set(audio, 44);
  return wave;
}

/**
 * A voice note recorded for Perry in the web app or an app: an audio file named
 * voice-note.m4a, .ogg or .webm. Perry transcribes it on this computer before the
 * turn it was sent with runs (convex/brain.ts).
 */
export function isVoiceNote(file: { fileName: string; contentType: string }): boolean {
  // Browsers call a .webm or .ogg picked from disk video, whatever is in it.
  return /^voice-note\.(m4a|ogg|webm)$/i.test(file.fileName) && /^(audio\/|video\/(webm|ogg)\b|application\/ogg\b)/i.test(file.contentType);
}

/** What a message carries once its voice note has been through transcription, whether or not that worked. */
export const VOICE_HEARD = /^Voice (note transcript \(automatic|transcription unavailable:)/m;

export function voiceTranscript(result: { text?: string; error?: string }): string {
  return result.text ? `Voice note transcript (automatic; verify names and numbers):\n${result.text}`
    : `Voice transcription unavailable: ${result.error ?? "No speech was recognized."} The playable original is attached. Do not claim to have heard it.`;
}
