/**
 * The sentence model's own process (convex/lib/embed.ts, issue #401): Perry's
 * server starts it with the first search or line to embed, sends it texts, and
 * stops it once it has had nothing to do for a while, so ONNX Runtime and the
 * model's few hundred MB leave memory whole, as they do not from inside a
 * process that keeps running. It ends by itself when the server does.
 *
 * Plain JavaScript run by Node as it is, never bundled: Next would bundle it
 * into the server otherwise.
 *
 * Messages in: { id, model, pooling, cacheDir, texts? } — load `model` (and
 * embed `texts`, prefixes already on them); { id, model, drop: true } — let a
 * model no longer needed go. Out: { id, vectors? } or { id, error }.
 */
const loaded = new Map();

function load(model, pooling, cacheDir) {
  let loading = loaded.get(model);
  if (loading) return loading;
  loading = (async () => {
    const { AutoModel, AutoTokenizer, pipeline, env } = await import("@huggingface/transformers");
    env.cacheDir = cacheDir;
    if (pooling === "model") {
      // Its ONNX has the pooling and projection in it: the sentence embedding comes out as it is.
      const tokenizer = await AutoTokenizer.from_pretrained(model);
      const network = await AutoModel.from_pretrained(model, { dtype: "q8" });
      return {
        embed: async (texts) => {
          const { sentence_embedding } = await network(await tokenizer(texts, { padding: true, truncation: true }));
          return sentence_embedding.tolist().map((vector) => { const norm = Math.hypot(...vector) || 1; return vector.map((x) => x / norm); });
        },
        dispose: () => network.dispose(),
      };
    }
    const pipe = await pipeline("feature-extraction", model, { dtype: "q8" });
    return { embed: async (texts) => (await pipe(texts, { pooling, normalize: true })).tolist(), dispose: () => pipe.dispose() };
  })();
  loaded.set(model, loading);
  loading.catch(() => loaded.delete(model));
  return loading;
}

process.on("message", async (message) => {
  const { id, model, pooling, cacheDir, texts, drop } = message;
  try {
    if (drop) {
      const loading = loaded.get(model);
      loaded.delete(model);
      await (await loading?.catch(() => null))?.dispose().catch(() => {});
      process.send?.({ id });
      return;
    }
    const extractor = await load(model, pooling, cacheDir);
    process.send?.({ id, vectors: texts ? await extractor.embed(texts) : undefined });
  } catch (error) {
    process.send?.({ id, error: error instanceof Error ? error.message : String(error) });
  }
});

// The server went away, however it went: nothing is left running for it.
process.on("disconnect", () => process.exit(0));
