/**
 * Stands in for the sentence model's process (server/embed-worker.mjs) where there must be no model: the
 * replays CI runs (scripts/ci-replays.ts) set PERRY_EMBED_WORKER to this file. Memory search would otherwise
 * fork the real one, which downloads the model from Hugging Face: outside network, and minutes on a slow runner.
 * Every request fails as a model that cannot load does, so search goes by words alone (convex/lib/embed.ts).
 */
process.on("message", (message) => process.send?.({ id: message.id, error: "No sentence model here: this is a replay." }));
process.on("disconnect", () => process.exit(0));
