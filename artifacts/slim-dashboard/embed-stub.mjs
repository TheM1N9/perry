/**
 * Stands in for server/embed-worker.mjs (PERRY_EMBED_WORKER) so a measurement leaves the sentence model out
 * (issue #401 measures next-server without it) and downloads nothing. Same messages in and out; each text becomes a
 * unit vector of hashed words, so search by meaning still runs through next-server's vector code.
 */
const DIMENSIONS = 768;
const vector = (text) => {
  const out = new Array(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let hash = 2166136261;
    for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 16777619);
    out[(hash >>> 0) % DIMENSIONS] += 1;
  }
  const norm = Math.hypot(...out) || 1;
  return out.map((x) => x / norm);
};
process.on("message", ({ id, texts, drop }) => {
  process.send?.(drop ? { id } : { id, vectors: texts ? texts.map(vector) : undefined });
});
process.on("disconnect", () => process.exit(0));
