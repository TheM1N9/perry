import { setTimeout as delay } from "node:timers/promises";
import { safetyControls, newlySensitive } from "./controls.js";
import { isDeepStrictEqual } from "node:util";

// A fresh tree, never a screenshot behind the owner's back. A slow or inaccessible
// app must not leave a helper running, or turn a completed edit into a retry.
async function observe(app, dispatch, signal, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const reply = await dispatch({ action: "read_ui", app }, AbortSignal.any([signal, controller.signal]));
    const tree = JSON.parse(reply.result);
    if (Array.isArray(tree.nodes) && tree.nodes.length) return tree;
  } catch {
    signal.throwIfAborted();
  } finally { clearTimeout(timer); }
}

async function settle(app, dispatch, signal) {
  const start = performance.now();
  let deadline = start + 3000;
  let tree, since;
  while (performance.now() < deadline) {
    const next = await observe(app, dispatch, signal, deadline - performance.now());
    signal.throwIfAborted();
    if (!next) break;
    const now = performance.now();
    // Allow slow accessibility bridges time for a second sample. Keep the
    // shorter cap for a fast but continuously changing tree.
    if (!tree) deadline = start + Math.min(3000, Math.max(1200, 3 * (now - start) + 150));
    if (!isDeepStrictEqual(next, tree)) {
      tree = next;
      since = now;
    } else if (now - since >= 150) return { tree, settled: true };
    if (now < deadline) await delay(Math.min(75, 150 - (now - since), deadline - now), undefined, { signal });
  }
  return { tree, settled: false };
}

function changes(before, after) {
  if (!before || !after) return { unavailable: true, hint: "Check the result visually before continuing." };
  const changed = [];
  let total = 0;
  for (let index = 0; index < Math.max(before.length, after.length); index++) {
    if (isDeepStrictEqual(before[index], after[index])) continue;
    total++;
    if (changed.length < 20) changed.push({ index, node: after[index] ?? null });
  }
  return { changed, omitted: total - changed.length };
}

/** One claim, one abort signal for the whole sequence, no events pre-posted. */
export async function runSteps(request, signal, dispatch) {
  const { action, app } = request;
  signal.throwIfAborted();
  if (action === "read_ui" || action === "screenshot") return dispatch(request, signal);
  if (action !== "act" && !request.after) {
    const reply = await dispatch(request, signal);
    try {
      signal.throwIfAborted();
      await settle(app, dispatch, signal);
    } catch {
      throw new Error("Input was sent but the UI check was interrupted. Verify the result before continuing.");
    }
    return reply;
  }
  const before = await observe(app, dispatch, signal, 1500);
  const steps = request.steps ?? [request];
  let completed = 0, after;
  let controls = safetyControls(before);
  try {
    for (const step of steps) {
      signal.throwIfAborted();
      if (!step.sensitive && newlySensitive(step, controls)) {
        throw new Error("A sensitive control appeared. Use read_ui and request this step separately.");
      }
      const reply = await dispatch({ ...step, app }, signal);
      if (JSON.parse(reply.result).ok !== true) throw new Error("Input was not confirmed.");
      completed++;
      signal.throwIfAborted();
      after = await settle(app, dispatch, signal);
      if (!after.settled && completed < steps.length) throw new Error("Could not confirm stable controls.");
      controls = safetyControls(after.tree);
    }
  } catch (error) {
    const reason = signal.aborted ? "Desktop control interrupted." : error.message;
    throw new Error(`Stopped after ${completed} confirmed step${completed === 1 ? "" : "s"}. ${reason} Verify the result before continuing.`);
  }
  return { result: JSON.stringify({ completed, settled: after.settled, controls,
    ...changes(before?.nodes, after.tree?.nodes) }) };
}
