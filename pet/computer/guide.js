// The native watcher uses the same desktop coordinates as click/read_ui.
// Only a screenshot needs conversion. Its image may have been downsampled.
function target({ app, element, screenshot, x, y }) {
  if (element) return { app, ...element };
  if (screenshot) {
    const { bounds, width, height } = screenshot;
    x = bounds.x + x * bounds.width / width;
    y = bounds.y + y * bounds.height / height;
  }
  return { app, x: Math.round(x) - 12, y: Math.round(y) - 12, width: 24, height: 24 };
}

// One current instruction. An ordinary hint can outlive the RPC that showed
// it. A teaching hint must disappear as soon as its pending ID is withdrawn.
export function guide({ watch, draw, call }) {
  let active, capturing = 0;
  function clear() { active?.abort(); }

  // Electron's Look shortcut can run independently of the MCP queue.
  // Keep hints out of captures even on systems without content protection.
  async function capture(take) {
    clear();
    capturing++;
    try { return await take(); }
    finally { capturing--; }
  }

  async function show(request, id, step) {
    clear();
    if (request.kind === "clear") return { result: '{"cleared":true}' };
    if (capturing) throw new Error("Wait for the screenshot to finish before pointing.");
    const rect = target(request);
    const controller = active = new AbortController();
    const { signal } = controller;
    let shown = false, clicked = false, timer, expiry;
    const close = () => controller.abort();
    const ended = new Promise(resolve => signal.addEventListener("abort", () => {
      clearTimeout(timer);
      clearTimeout(expiry);
      step.removeEventListener("abort", close);
      if (active === controller) active = null;
      resolve();
    }, { once: true }));
    step.addEventListener("abort", close, { once: true });

    // Ordinary hints have no pending subscription once acknowledged.
    async function verify() {
      try {
        if (!await call("screen:controllingTurn", { id }, AbortSignal.any([signal, AbortSignal.timeout(2000)]))) return close();
        if (!signal.aborted) timer = setTimeout(verify, 1000);
      } catch { close(); }
    }

    try {
      await watch(signal, event => {
        if (signal.aborted || event === "movement" || event === "miss") return;
        clicked = shown && event === "hit";
        close();
      }, close, rect);
      signal.throwIfAborted();
      await draw(rect, request, signal, close);
      signal.throwIfAborted();
      shown = true;
      if (!request.teach) {
        step.removeEventListener("abort", close);
        expiry = setTimeout(close, 15000);
        timer = setTimeout(verify, 1000);
        return { result: '{"shown":true}' };
      }
      await ended;
      if (!clicked) throw new Error("Hint dismissed or target changed. Do not advance. Check the screen again if the owner wants to continue.");
      return { result: '{"clicked":true}' };
    } catch (error) {
      close();
      throw error;
    }
  }
  return { clear, show, capture };
}
