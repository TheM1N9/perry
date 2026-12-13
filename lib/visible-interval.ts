/**
 * `run` every `ms` while the page is shown, and not at all while it is hidden: no timer is left to wake a tab nobody is
 * looking at. Shown again, it runs once at once (what the missed ticks would have shown) and the interval starts over.
 * Returns what stops it, which also takes off its one `visibilitychange` listener.
 */
export function visibleInterval(run: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => { clearInterval(timer); timer = undefined; };
  const start = () => { timer ??= setInterval(run, ms); };
  const onChange = () => {
    if (document.hidden) { stop(); return; }
    if (timer !== undefined) return;
    run();
    start();
  };
  if (!document.hidden) start();
  document.addEventListener("visibilitychange", onChange);
  return () => { stop(); document.removeEventListener("visibilitychange", onChange); };
}
