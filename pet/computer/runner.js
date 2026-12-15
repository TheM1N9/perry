import { runSteps } from "./steps.js";
import { guide } from "./guide.js";

// One watcher for the whole controlling turn, including gaps between MCP calls.
// The action's AbortController is shorter lived: a renderer can withdraw one ID.
export function desktopRunner({ call, dispatch, watch, panel, draw, showCountdown }) {
  const hints = guide({ watch, draw, call });
  let current, session, stoppedTurn;

  function end(task) {
    if (session !== task) return;
    session = null;
    clearTimeout(task.timer);
    clearTimeout(task.resumeTimer);
    task.controller.abort();
    if (current?.turnId === task.turnId) current.controller.abort();
  }

  function stop(id) {
    if (!id) hints.clear();
    if (current && (!id || current.id === id)) current.controller.abort();
    // Lock, suspend or loss of the pet must not leave an unwatched turn.
    if (!id && session) stopTurn();
  }

  function stopTurn() {
    const task = session;
    if (!task) return false;
    // Tear down now, even if the server is unreachable. Remember the stopped
    // turn locally so a reconnect cannot dispatch a late step for it.
    stoppedTurn = task.turnId;
    // A card is released without a turn ID. Explicit Stop cancels it too,
    // but retiring a stale session must leave a successor's card alone.
    if (current?.card) current.controller.abort();
    end(task);
    void call("screen:takeover", { id: task.id, command: "stop" }, AbortSignal.timeout(4000))
      .catch(() => { /* Local stop still holds if the connection was lost. */ });
    return true;
  }

  function start(id, turnId) {
    const task = { id, turnId, controller: new AbortController(), paused: false, changes: Promise.resolve() };
    session = task;
    const { signal } = task.controller;
    let lastEscape = -Infinity;
    // A voice pause or Resume can originate in another renderer. Never
    // overwrite a local takeover or Resume made while this query was in flight.
    task.sync = async () => {
      const changes = task.changes;
      await changes;
      const live = await call("screen:controllingTurn", { id }, AbortSignal.any([signal, AbortSignal.timeout(3000)]));
      if (!live) return end(task);
      if (!signal.aborted && changes === task.changes && !task.resumeTimer && task.paused !== (live === "paused")) {
        task.paused = live === "paused";
        if (task.paused) current?.controller.abort();
        controls.update(task.paused);
      }
    };
    const verify = async () => {
      try {
        await task.sync();
        if (!signal.aborted) task.timer = setTimeout(verify, 1000);
      } catch { stopThis(); }
    };
    const stopThis = () => { if (session === task) stopTurn(); };
    // Never wait for a server round trip to close the local dispatch gate.
    const change = paused => {
      if (signal.aborted || task.paused === paused) return;
      task.paused = paused;
      if (paused) current?.controller.abort();
      controls.update(paused);
      const command = paused ? "pause" : "resume";
      task.changes = task.changes.then(async () => {
        if (signal.aborted) return;
        if (!await call("screen:takeover", { id, command }, AbortSignal.any([signal, AbortSignal.timeout(4000)]))) end(task);
      }).catch(stopThis);
    };
    // Keep the gate closed until the pointer settles after the Resume click.
    // A new click or key cancels Resume. Never ignore movement while acting.
    const resume = () => {
      if (signal.aborted || !task.paused) return;
      clearTimeout(task.resumeTimer);
      task.resumeTimer = setTimeout(() => {
        task.resumeTimer = null;
        change(false);
      }, 300);
    };
    const input = event => {
      if (task.resumeTimer) {
        if (event === "movement") return resume();
        clearTimeout(task.resumeTimer);
        task.resumeTimer = null;
      }
      if (event === "escape") {
        const now = performance.now();
        if (now - lastEscape <= 600) return stopThis();
        lastEscape = now;
      }
      // The countdown owns its buttons and Escape. Movement must not
      // dispatch an unattended action if the owner leaves the card alone.
      if (current?.card) {
        current.card.touched = true;
        if (event === "escape") current.card.controller.abort();
        return;
      }
      change(true);
    };
    task.timer = setTimeout(verify, 1000);
    let controls;
    task.ready = (async () => {
      const deadline = setTimeout(stopThis, 28000);
      try {
        controls = panel(signal, resume, stopThis);
        await Promise.all([controls.ready, watch(signal, input, stopThis)]);
        signal.throwIfAborted();
        return controls;
      } catch (error) {
        end(task);
        throw error;
      } finally {
        clearTimeout(deadline);
      }
    })();
    return task;
  }

  async function perform(id) {
    if (typeof id !== "string" || !id || id.length > 200) throw new Error("Invalid request.");
    current?.controller.abort();
    const controller = new AbortController();
    const step = current = { id, controller };
    const signal = controller.signal;
    let deadline = setTimeout(() => controller.abort(), 39000);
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
          if (!signal.aborted) timer = setTimeout(verify, 150);
        } catch { controller.abort(); }
      };
      timer = setTimeout(verify, 150);
      if (request.countdown) {
        const { token, ...card } = request.countdown;
        const decide = decision => call("screen:countdown", { id, token, decision }, signal);
        const choice = step.card = { controller: new AbortController(), touched: false };
        let decision;
        try {
          decision = await showCountdown(card, () => decide("shown"), AbortSignal.any([signal, choice.controller.signal]));
        } catch (error) {
          if (!choice.controller.signal.aborted) throw error;
          decision = "cancel";
        } finally {
          step.card = null;
        }
        signal.throwIfAborted();
        if (choice.controller.signal.aborted || (choice.touched && decision === "elapsed")) decision = "cancel";
        request = await decide(decision);
        if (!request || signal.aborted || decision === "cancel") return null;
      }
      const { turnId, ...action } = request;
      if (session && session.turnId !== turnId) {
        const previous = session;
        if (await call("screen:controllingTurn", { id: previous.id }, signal)) throw new Error("Another chat is controlling this computer.");
        end(previous);
      }
      signal.throwIfAborted();
      if (turnId && turnId === stoppedTurn) throw new Error("The owner stopped desktop control.");
      if (action.action === "point") {
        if (session?.paused) throw new Error("The owner took over. Wait for Resume.");
        if (session && !action.teach && action.kind !== "clear") throw new Error("Use teach mode or start a new turn to point after controlling an app.");
        if (action.teach) {
          // The server has locked this turn against further input. Hand off
          // its watcher before attaching this step to the turn.
          if (session) end(session);
          clearTimeout(deadline);
          deadline = setTimeout(() => controller.abort(), 118000);
        }
        return await hints.show(action, id, signal);
      }
      step.turnId = turnId;
      const controls = !["read_ui", "screenshot"].includes(action.action);
      if (controls) hints.clear();
      if (controls && !turnId) throw new Error("Update Perry to enable desktop takeover.");
      const task = session ?? (controls ? start(id, turnId) : null);
      let livePanel;
      if (task) {
        livePanel = await task.ready;
        await task.changes;
        // Resumed by voice since the last poll: check before refusing the step.
        if (task.paused) await task.sync().catch(() => { /* stays paused */ });
        if (task.paused) throw new Error("The owner took over. Check the screen after Resume.");
        // The claim can predate watcher startup or a quick pause/resume.
        if (await call("screen:pending", {}, signal) !== id) return null;
      }
      signal.throwIfAborted();
      if (action.action === "screenshot") return await hints.capture(() => dispatch(action, signal));
      return await runSteps(action, signal, (step, abort) => {
        if (step.action === "click" || step.action === "scroll") {
          livePanel.avoid(step);
          // The helper moves in 16 ms increments under this same abort signal.
          const frames = action.mouseSpeed === "slow" ? 40 : action.mouseSpeed === "normal" ? 15 : 0;
          if (frames) return dispatch({ ...step, frames }, abort);
        }
        return dispatch(step, abort);
      });
    } catch (error) {
      if (session?.paused && step.turnId === session.turnId && signal.aborted) {
        throw new Error(`${error.message} The owner took over. Call read_ui or screenshot to wait for Resume.`);
      }
      throw error;
    } finally {
      clearTimeout(deadline);
      clearTimeout(timer);
      controller.abort();
      if (current === step) current = null;
    }
  }
  return { stop, stopTurn, perform, capture: hints.capture };
}
