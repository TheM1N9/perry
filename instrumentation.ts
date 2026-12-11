/**
 * Runs once as the dashboard's server starts: Perry's backend starts with it,
 * in the same process (server/index.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // First, so what loads after it (the backend, and every page's code as it is first opened) is compiled once, not at every start.
  const { enableCompileCache, flushCompileCache } = await import("./pet/compile-cache.js");
  enableCompileCache();
  const { startBackend } = await import("./server/index");
  await startBackend();
  // Written now as well as at exit: it is what the next start reads, whether or not this one exits cleanly.
  flushCompileCache();
}
