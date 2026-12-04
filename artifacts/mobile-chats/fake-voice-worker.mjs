// Stands in for server/whatsapp-voice-worker.mjs: no ffmpeg, no Whisper. Slow on purpose, so "Transcribing…" can be seen.
process.on("disconnect", () => process.exit(1));
process.once("message", ({ audio }) => {
  const bytes = Buffer.from(audio, "base64").length;
  setTimeout(() => process.send({ text: `fake transcript of ${bytes > 0 ? "a voice note" : "nothing"}: please water the plants` }, () => process.exit(0)), 5000);
});
