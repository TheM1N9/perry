import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { desktopRunner } from "../../pet/computer/runner.js";

// The same watcher interface as takeover. Only a hit/miss flag crosses
// the OS boundary. Keep synthetic click coordinates inside this fixture.
export function ownerInput(owner) {
  return (signal, input, lost, rect) => {
    const click = (x, y) => {
      const hit = x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      input(hit ? "hit" : "miss");
      if (hit) input("input"); // A second byte already buffered in the same watcher message.
    };
    owner.on("click", click).on("input", input).on("closed", lost);
    signal.addEventListener("abort", () => owner.off("click", click).off("input", input).off("closed", lost), { once: true });
  };
}

export async function pointing({ call, key, newTurn, store, until, pending, results }) {
  const { rpc, turn } = await newTurn();
  const element = { x: -440, y: 209, width: 80, height: 42 };
  const step = { app: "Fixture", kind: "box", element, label: "Next", teach: true };
  assert.ok((await rpc()).tools.some(t => t.name === "point"));
  assert.match(JSON.stringify(await rpc("point", step)), /updated desktop pet/);
  await call("todos:presence", { key, desktop: { control: true, namedWindow: true, point: true }, idleSeconds: 0 });
  await call("screen:setPointStyle", { key, color: "#2244aa", size: 24 });
  const owner = new EventEmitter();
  let visible;
  const pet = desktopRunner({
    call: (name, args) => call(name, { key, ...args }),
    watch: ownerInput(owner),
    draw(rect, request, signal) {
      assert.deepEqual(request.style, { color: "#2244aa", size: 24 });
      visible = { rect, request };
      signal.addEventListener("abort", () => { visible = null; }, { once: true });
    },
    dispatch() { assert.fail("Teach mode must never dispatch input"); },
  });
  async function answer() {
    const id = await until(pending);
    const reply = await pet.perform(id).catch(error => ({ error: error.message }));
    if (reply) await call("screen:fulfil", { key, id, ...reply });
    pet.stop(id);
  }
  try {
    for (const args of [{ ...step, x: 1 }, { ...step, kind: "text", label: "" }, { ...step, kind: "clear" }]) {
      await rpc("point", args);
      assert.equal(await pending(), null);
    }
    for (const x of [-440, -310]) {
      const result = rpc("point", { ...step, element: { ...element, x } });
      const task = answer();
      await until(() => visible);
      assert.equal(visible.rect.x, x);
      owner.emit("input", "movement");
      owner.emit("click", x - 2, 220);
      assert.ok(visible && await pending());
      owner.emit("click", x + 4, 220);
      await task;
      assert.match(JSON.stringify(await result), /clicked/);
      assert.equal(owner.eventNames().length, 0);
      assert.equal(visible, null);
    }
    assert.equal(store.get(turn).desktopTeaching, true);
    assert.match(JSON.stringify(await rpc("click", { app: "Fixture", x: 10, y: 20 })), /owner does the clicking/);
    const hint = rpc("point", { ...step, teach: false });
    await answer();
    assert.match(JSON.stringify(await hint), /shown/);
    assert.ok(visible);
    const clear = rpc("point", { kind: "clear" });
    await answer();
    assert.match(JSON.stringify(await clear), /cleared/);
    assert.equal(visible, null);
    const cancelled = rpc("point", step);
    const task = answer();
    await until(() => visible);
    await call("screen:setSetting", { key, enabled: false });
    await task;
    assert.doesNotMatch(JSON.stringify(await cancelled), /clicked/);
    assert.equal(visible, null);
    assert.deepEqual(owner.eventNames(), []);
    results.push({ teachSteps: 2, missesIgnored: true, writesBlocked: true, clear: true, revoked: true });
  } finally { pet.stop(); }
}
