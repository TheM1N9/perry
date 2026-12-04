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
