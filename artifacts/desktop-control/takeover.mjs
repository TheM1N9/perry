import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { desktopRunner } from "../../pet/computer/runner.js";

// Drive the pet from real MCP requests. Only the OS boundary and panel are fake.
export async function takeover({ call, key, other, newTurn, store, until, pending, results }) {
  const owner = new EventEmitter();
  const dispatched = [];
  let controls, pausedAt, interrupted, failRead = false;
  let countdown, interruptBatch = false;
  const pet = desktopRunner({
    call: (name, args) => call(name, { key, ...args }),
    watch(signal, input) {
      owner.on("input", input);
      signal.addEventListener("abort", () => owner.off("input", input), { once: true });
    },
    panel(signal, resume, stop) {
      controls = { resume, stop, paused: false };
      signal.addEventListener("abort", () => { controls = null; }, { once: true });
      return { ready: Promise.resolve(), avoid() {}, update(paused) {
        controls.paused = paused;
        if (paused) pausedAt = performance.now();
      } };
    },
    async showCountdown(_card, shown, signal) {
      assert.equal(await shown(), true);
      owner.emit("input", "movement");
      if (countdown === "escape") owner.emit("input", "escape");
      else if (countdown !== "elapsed") owner.emit("input", "click");
      assert.equal(signal.aborted, countdown === "escape");
      return countdown === "escape" ? "cancel" : countdown;
    },
    async dispatch({ action, app }, signal) {
      assert.ok(controls && !controls.paused);
      // Explicit reads in this replay use the front app. Named reads sample the batch locally.
      if (action === "read_ui" && app) {
        if (interruptBatch && dispatched.at(-1) === "scroll") owner.emit("input", "movement");
        return { result: '{"nodes":[{"role":"field"}]}' };
      }
      dispatched.push(action);
      if (action === "type") {
        interrupted = signal;
        await wait(3000, undefined, { signal });
      }
      if (action === "read_ui" && failRead) throw new Error("Read failed");
      return { result: '{"ok":true}' };
    },
  });
  async function answer() {
    const id = await until(pending);
    const reply = await pet.perform(id).catch(error => ({ error: error.message }));
    if (interruptBatch) assert.match(reply.error, /1 confirmed step.*owner took over/);
    if (reply) await call("screen:fulfil", { key, id, ...reply });
    pet.stop(id); // renderer effect cleanup between actions
    return id;
  }
  try {
    const { turn, chat, rpc } = await newTurn();
    const type = rpc("type", { app: "Fixture", text: "synthetic" });
    const step = answer();
    await until(() => interrupted);
    const start = performance.now();
    owner.emit("input", "movement");
    const ms = pausedAt - start;
    assert.ok(controls.paused && interrupted.aborted && ms < 100);
    const anchor = await step;
    assert.match(JSON.stringify(await type), /owner took over/);
    assert.equal(await call("screen:takeover", { key, device: other, id: anchor, command: "resume" }), false);
    assert.match(JSON.stringify(await rpc("open_app", { app: "Fixture" })), /owner took over/);
    assert.equal(await pending(), null);
    assert.deepEqual(dispatched, ["type"]);
    results.push({ ownerPauseMs: ms, inFlightCancelled: true, blockedWhilePaused: true });

    const read = rpc("read_ui", {});
    await until(() => store.all("runSpans").some(s => s.name === "read_ui" && s.status === "running"));
    assert.equal(await pending(), null);
    failRead = true;
    controls.resume();
    owner.emit("input", "key");
    await wait(350);
    assert.ok(controls.paused);
    controls.resume();
    owner.emit("input", "movement");
    assert.ok(controls.paused);
    assert.equal(await pending(), null);
    await answer();
    assert.match(JSON.stringify(await read), /Read failed/);
    assert.match(JSON.stringify(await rpc("click", { app: "Fixture", x: 1, y: 1 })), /owner took over/);
    failRead = false;
    const fresh = rpc("read_ui", {});
    await answer();
    assert.match((await fresh).content[0].text, /"ok":true/);
    const click = rpc("click", { app: "Fixture", x: 10, y: 20 });
    await answer();
    assert.match((await click).content[0].text, /"ok":true/);
    assert.deepEqual(dispatched, ["type", "read_ui", "read_ui", "click"]);
    results.push({ afterResume: [...dispatched], failedReadBlockedInput: true });

    await call("todos:presence", { key, desktop: { control: true, namedWindow: true, batch: true, point: true }, idleSeconds: 0 });
    interruptBatch = true;
    const batch = { app: "Fixture", steps: [{ action: "scroll", x: 1, y: 1, lines: 1 }, { action: "click", x: 2, y: 2 }] };
    const beforeBatch = dispatched.length;
    const interruptedBatch = rpc("act", batch);
    await answer();
    assert.match(JSON.stringify(await interruptedBatch), /owner took over/);
    assert.deepEqual(dispatched.slice(beforeBatch), ["scroll"]);
    assert.ok(controls.paused);
    interruptBatch = false;
    controls.resume();
    await until(() => !store.get(turn).desktopTakeover.paused);
    assert.match(JSON.stringify(await rpc("act", batch)), /owner took over/);
    assert.equal(await pending(), null);
    const refreshed = rpc("read_ui", {});
    await answer();
    assert.match((await refreshed).content[0].text, /"ok":true/);
    const resumed = rpc("act", batch);
    await answer();
    assert.match((await resumed).content[0].text, /"completed":2/);
    assert.deepEqual(dispatched.slice(beforeBatch), ["scroll", "read_ui", "scroll", "click"]);
    results.push("batch stopped at first owner input, Resume required fresh read");

    const cleared = rpc("point", { kind: "clear" });
    await answer();
    assert.match((await cleared).content[0].text, /"cleared":true/);
    assert.equal(owner.listenerCount("input"), 1);
    await call("todos:presence", { key, desktop: { control: true, namedWindow: true }, idleSeconds: 0 });
    results.push("clear leaves owner watcher active");

    for (countdown of ["now", "cancel", "elapsed", "escape"]) {
      const before = dispatched.length;
      const result = rpc("click", { app: "Fixture", x: 10, y: 20, sensitive: true });
      await answer();
      assert.match((await result).content[0].text, countdown === "now" ? /"ok":true/ : /owner cancelled/);
      assert.equal(dispatched.length, before + Number(countdown === "now"));
      assert.equal(controls.paused, false);
      results.push("active countdown " + countdown);
    }

    // The countdown Escape must not count as the first key of the separate Esc Esc test.
    await wait(650);
    // A prompt already on screen before takeover must not become executable later.
    store.patch(chat, { access: "supervised" });
    const stale = rpc("key", { app: "Fixture", key: "enter" });
    const prompt = await until(() => store.all("approvals").find(a => a.status === "pending"));
    owner.emit("input", "click");
    assert.ok(controls.paused);
    controls.resume();
    await call("approvals:decide", { key, id: prompt._id, approved: true });
    assert.match(JSON.stringify(await stale), /owner took over/);
    assert.equal(await pending(), null);
    assert.equal(owner.listenerCount("input"), 1);
    owner.emit("input", "escape");
    assert.ok(controls.paused && !store.get(turn).stopRequested);
    await wait(40);
    owner.emit("input", "escape");
    await until(() => store.get(turn).stopRequested && !controls);
    assert.equal(owner.listenerCount("input"), 0);
    results.push("stale approval blocked", "Esc Esc stopped turn and removed watcher");

    for (const reason of ["complete", "Look", "Stop"]) {
      const next = await newTurn();
      const app = next.rpc("open_app", { app: "Fixture" });
      await answer();
      assert.match((await app).content[0].text, /"ok":true/);
      assert.equal(owner.listenerCount("input"), 1);
      if (reason === "complete") store.patch(next.turn, { status: "done" });
      if (reason === "Look") assert.ok(pet.stopTurn());
      if (reason === "Stop") controls.stop();
      await until(() => !controls && (reason === "complete" || store.get(next.turn).stopRequested));
      assert.equal(Boolean(store.get(next.turn).stopRequested), reason !== "complete");
      assert.equal(owner.listenerCount("input"), 0);
      assert.equal(pet.stopTurn(), false);
      results.push(reason + " cleaned up");
    }
  } finally { pet.stop(); }
}
