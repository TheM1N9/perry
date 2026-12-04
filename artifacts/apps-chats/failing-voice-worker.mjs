// Stands in for server/whatsapp-voice-worker.mjs, and fails: the voice note's message must keep its audio and tell Perry (E39).
process.on("disconnect", () => process.exit(1));
process.once("message", () => {
  setTimeout(() => process.send({ error: "the stand-in worker hears nothing" }, () => process.exit(0)), 3000);
});
