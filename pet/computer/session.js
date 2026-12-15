/** Only this pet's live, released request can reach the native adapter. */
export function desktopSession(call, showCountdown, dispatch) {
  let current;
  function stop(id) {
    if (current && (!id || current.id === id)) current.controller.abort();
  }
  async function perform(id) {
    if (typeof id !== "string" || !id || id.length > 200) throw new Error("Invalid request.");
    stop();
    const controller = new AbortController();
    current = { id, controller };
    const signal = controller.signal;
    // Leave a second for fulfil within the server's 40 s desktop request window.
    const deadline = setTimeout(() => controller.abort(), 39000);
    let timer;
    try {
      let request = await call("screen:claim", { id, canCountDown: true }, signal).catch(error => {
        // Only an older server's argument validator can reject this before running the claim.
        if (error.message !== "Unexpected argument canCountDown.") throw error;
        return call("screen:claim", { id }, signal);
      });
      if (!request || signal.aborted) return null;
      // The live subscription normally cancels immediately. Fail closed if the pet loses its server mid-action.
      const verify = async () => {
        try {
          if (await call("screen:pending", {}, AbortSignal.any([signal, AbortSignal.timeout(1200)])) !== id) return controller.abort();
          if (!signal.aborted) timer = setTimeout(verify, 300);
        } catch { controller.abort(); }
      };
      timer = setTimeout(verify, 300);
      if (request.countdown) {
        const { token, ...card } = request.countdown;
        const decide = decision => call("screen:countdown", { id, token, decision }, signal);
        const decision = await showCountdown(card, () => decide("shown"), signal);
        signal.throwIfAborted();
        request = await decide(decision);
        if (!request || signal.aborted || decision === "cancel") return null;
      }
      return await dispatch(request, signal);
    } finally {
      clearTimeout(deadline);
      clearTimeout(timer);
      controller.abort();
      if (current?.controller === controller) current = null;
    }
  }
  return { stop, perform };
}
