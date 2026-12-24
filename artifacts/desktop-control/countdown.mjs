import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { desktopRunner } from "../../pet/computer/runner.js";

export async function countdownReplay({ call, rpc, key, chat, other, store, until, pending, results }) {
  const app = "Slack";
  const send = { app, x: 15, y: 25 };
  const bounds = { x: 10, y: 20, width: 50, height: 30 };
  const ui = { app: "com.tinyspeck.slackmacgap", appName: app, nodes: [
    { role: "AXButton", label: "Send message", bounds },
    { role: "AXTextArea", value: "private contents" },
  ] };
  const set = seconds => call("screen:setCountdown", { key, seconds });
  assert.equal(await call("screen:getCountdown", { key }), 3);
  for (const invalid of [-1, 11, 1.5]) await assert.rejects(set(invalid), /0 to 10/);

  let backend, show, dispatch;
  const session = desktopRunner({
    call: (...args) => backend(...args), showCountdown: (...args) => show(...args),
    panel: () => ({ ready: Promise.resolve(), avoid() {} }), watch() {},
    dispatch: request => dispatch(request),
  });
  async function replay(action, input, decision, description, access = "full") {
    store.patch(chat, { access });
    const response = rpc(action, input);
    if (access !== "full") {
      const approval = await until(() => store.all("approvals").find(a => a.status === "pending"));
      assert.equal(await pending(), null);
      await call("approvals:decide", { key, id: approval._id, approved: true });
    }
    const id = await until(pending);
    const seconds = await call("screen:getCountdown", { key });
    const dispatched = [];
    let card, token, signal;
    backend = async (path, args, abort) => {
      abort.throwIfAborted();
      const result = await call(path, { ...args, key });
      if (result?.countdown) {
        assert.deepEqual(Object.keys(result), ["countdown"]);
        token = result.countdown.token;
      }
      return result;
    };
    show = async (info, shown, abort) => {
      card = info;
      signal = abort;
      assert.deepEqual(card, { description, seconds });
      assert.equal(dispatched.length, 0);
      const decide = (decision, device) => call("screen:countdown", { key, id, token, decision, device });
      assert.equal(await decide("now"), null);
      assert.equal(await shown(), true);
      if (action === "screenshot") await assert.rejects(call("screen:reservePicture", { key, id }), /ended/);
      assert.equal(await decide("now", other), null);
      assert.equal(await decide("elapsed"), null);
      assert.equal(await call("screen:claim", { key, id, canCountDown: true }), null);
      if (decision === "elapsed") {
        // A Node timer can wake before the server's wall-clock deadline. Send "elapsed" only once.
        const deadline = Date.now() + seconds * 1000;
        let remaining = seconds * 1000;
        while (remaining > 0) {
          await wait(remaining, undefined, { signal });
          remaining = deadline - Date.now();
        }
      }
      if (decision === "revoke") {
        await call("screen:setSetting", { key, enabled: false });
        await call("screen:setSetting", { key, enabled: true });
        return "now";
      }
      return decision;
    };
    dispatch = async request => {
      if (request.action === "read_ui" && action !== "read_ui") return { result: JSON.stringify(ui) };
      dispatched.push(request);
      return { result: JSON.stringify(action === "read_ui" ? ui : { ok: true }) };
    };
    if (decision) await assert.rejects(call("screen:claim", { key, id }), /Update the desktop pet/);
    const start = performance.now();
    const reply = await session.perform(id);
    const ms = Math.round(performance.now() - start);
    if (reply) await call("screen:fulfil", { key, id, ...reply });
    const outcome = (await response).content[0].text;
    assert.equal(Boolean(card), Boolean(decision));
    if (card) {
      assert.ok(signal.aborted);
      assert.equal(await call("screen:countdown", { key, id, token, decision: "now" }), null);
      assert.equal(store.get(id).countdown, undefined);
    }
    if (decision === "cancel" || decision === "revoke") {
      assert.equal(dispatched.length, 0);
      if (action === "screenshot") {
        await assert.rejects(call("screen:reservePicture", { key, id }), /ended/);
        assert.equal(store.get(id).path, undefined);
      }
      assert.match(outcome, decision === "cancel" ? /owner cancelled/ : /interrupted/);
    } else {
      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].action, action);
      if (action === "click") assert.equal(dispatched[0].x, input.x);
      assert.match(outcome, action === "read_ui" ? /Send message/ : /"ok":true/);
    }
    if (decision === "now") assert.ok(ms < seconds * 1000);
    if (decision === "elapsed") assert.ok(ms >= seconds * 1000);
    results.push({ action, access, seconds, description: card?.description, decision: decision ?? "no countdown", ms, dispatches: dispatched.length });
  }
  try {
    await replay("read_ui", { app });
    assert.ok(!JSON.stringify(store.all("petPresence")).includes("private contents"));
    const message = "Sending the message in Slack";
    await replay("click", send, "cancel", message);
    await replay("click", send, "now", message);
    await replay("click", { ...send, x: 90 });
    await set(0);
    await replay("click", send);
    await set(1);
    await replay("click", send, "elapsed", message);
    await replay("key", { app, key: "cmd+enter" }, "cancel", message, "supervised");
    await replay("key", { app: "Finder", key: "cmd+backspace" }, "cancel", "Deleting the selection in Finder", "auto");
    await replay("key", { app: "Finder", key: "shift+cmd+backspace" }, "cancel", "Emptying the trash in Finder");
    await replay("key", { app: "Finder", key: "alt+cmd+backspace" }, "cancel", "Deleting the selection in Finder");
    await replay("type", { app, text: "Draft\n" }, "cancel", message);
    await replay("key", { app: "net.whatsapp.WhatsApp", key: "enter" }, "cancel", "Sending the message in WhatsApp");
    await replay("key", { app: ui.app, key: "enter" }, "cancel", message);
    await replay("type", { app: "com.apple.mail", text: "Dear team,\n" });
    await set(10);
    const why = "Changing the account address";
    await replay("click", { app: "Fixture", x: 90, y: 90, sensitive: true, why }, "cancel", why);
    const capture = "Checking a private window";
    await replay("screenshot", { app: "Fixture", target: "Private window", sensitive: true, why: capture }, "cancel", capture);
    await replay("click", send, "revoke", message);
    await set(3);
  } finally { session.stop(); }
}
