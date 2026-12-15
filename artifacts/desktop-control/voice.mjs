import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { desktopRunner } from "../../pet/computer/runner.js";
import { SETTLE_MS, voiceSteer } from "../../lib/voice-steer.ts";

// Perry Live end to end: a scripted transcript feed drives the dashboard's voice
// controller, sendChat, steering, MCP and the production pet runner. Only the
// microphone, the engine's choices and the fixture app's OS input are scripted.
export async function voice({ call, key, token, rt, sql, store, until, pending, results }) {
  await call("todos:presence", { key, desktop: { control: true, namedWindow: true, batch: true, point: true }, idleSeconds: 0 });
  await call("screen:setSetting", { key, enabled: true });
  await call("screen:setMouseSpeed", { key, speed: "slow" });
  const chat = await call("dashboard:createChat", { key });
  store.patch(chat, { access: "full" });
  const t0 = performance.now();
  const now = () => Math.round(performance.now() - t0);
  const holds = () => (store.get(chat).liveSpeech ?? []).filter(hold => hold.startedAt > Date.now() - 60_000).length;

  // The fixture app: two files and a Send button, at fixed screen points.
  const files = { "Q3 report": { x: 100, y: 100 }, "Q4 report": { x: 100, y: 140 } };
  const sendButton = { x: 300, y: 400 };
  const app = { front: null, selected: null, sent: false };
  const log = [];
  const owner = new EventEmitter();
  let controls, moving, countdowns = 0;
  const pet = desktopRunner({
    call: (name, args) => call(name, { key, ...args }),
    watch(signal, input) {
      owner.on("input", input);
      signal.addEventListener("abort", () => owner.off("input", input), { once: true });
    },
    panel(signal, resume, stop) {
      controls = { resume, stop, paused: false };
      signal.addEventListener("abort", () => { controls = null; }, { once: true });
      return { ready: Promise.resolve(), avoid() {}, update(paused) { if (controls) controls.paused = paused; } };
    },
    async showCountdown(_card, shown, signal) {
      assert.equal(await shown(), true);
      countdowns++;
      await wait(400, undefined, { signal });
      return "now";
    },
    async dispatch(step, signal) {
      if (step.action === "read_ui") {
        return { result: JSON.stringify({ nodes: [
          ...Object.entries(files).map(([name, at]) => ({ role: "row", name, ...at, selected: app.selected === name })),
          { role: "button", name: "Send", ...sendButton },
        ] }) };
      }
      // Speech must hold every input except opening the app.
      const entry = { action: step.action, at: now(), heldInput: holds() > 0 && step.action !== "open_app" };
      log.push(entry);
      if (step.action === "open_app") app.front = step.app;
      if (step.action === "type") await wait(3000, undefined, { signal });
      if (step.action === "click") {
        entry.frames = step.frames;
        moving = signal;
        // The slow pointer moves in 16 ms frames under the same abort signal.
        await wait(16 * (step.frames ?? 0), undefined, { signal });
        const file = Object.entries(files).find(([, at]) => at.x === step.x && at.y === step.y)?.[0];
        if (file) app.selected = file;
        if (step.x === sendButton.x && step.y === sendButton.y) app.sent = true;
      }
      entry.done = now();
      return { result: '{"ok":true}' };
    },
  });
  const seen = new Set();
  let petOn = true;
  const petLoop = (async () => {
    while (petOn) {
      const id = await pending();
      if (!id || seen.has(id)) { await wait(5); continue; }
      seen.add(id);
      const reply = await pet.perform(id).catch(error => ({ error: error.message }));
      if (reply) await call("screen:fulfil", { key, id, ...reply }).catch(() => {});
      pet.stop(id);
    }
  })();

  // The owner's microphone: scripted pieces through the same controller as Perry Live.
  let talking = false, pausedTurn;
  const sent = [];
  let outbox = Promise.resolve();
  const steer = voiceSteer({
    command: (id, command) => call("screen:voice", { key, chat, id, command }),
    send: (text, voice) => { outbox = outbox.then(() => deliver(text, voice)); },
    talking: () => talking,
    transcribing: () => false,
    paused: () => pausedTurn,
    failed: message => assert.fail(message),
    acting: () => store.all("codexTurns").some(row => row.conversationId === chat && row.status === "running"),
    id: randomUUID,
  });
  async function deliver(text, voice) {
    const at = now();
    await call("dashboard:sendChat", { key, id: chat, text, requestId: randomUUID(), ...voice });
    // brain.handleTurn's hand-off, without memory recall: the fixture has no embedding model.
    const job = sql.prepare("SELECT id, args FROM _scheduled WHERE name = 'brain:handleTurn'").get();
    sql.prepare("DELETE FROM _scheduled WHERE id = ?").run(job.id);
    const { preparingId, text: prompt } = JSON.parse(job.args);
    await call("codex:enqueueTurn", { conversationId: chat, runId: store.get(preparingId).runId, preparingId, prompt, engine: "codex", instructions: "Synthetic fixture only", policy: "steer" });
    sent.push({ text, prompt, ...voice, at });
  }
  const say = async (text, { more = false } = {}) => {
    talking = true;
    steer.voice();
    await wait(30);
    talking = more;
    steer.words(text);
  };

  // A scripted engine on the real runner protocol and MCP endpoint.
  let turn, grant;
  async function rpc(name, args) {
    const response = await rt.runHttp("/mcp", new Request("http://127.0.0.1:48689/mcp", {
      method: "POST", headers: { authorization: "Bearer " + token, "x-perry-turn": turn, "x-perry-grant": grant },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { why: "Perry Live fixture", ...args } } }),
    }));
    return (await response.json()).result.content.map(part => part.text ?? "").join("\n");
  }
  async function steered() {
    const [next] = await until(async () => { const list = await call("codex:pendingSteers", { token }); return list.length && list; });
    await call("codex:ackSteer", { token, id: next._id, applied: true });
    return next.prompt;
  }

  try {
    // 1. "Open Files and …": a preview starts the turn while the owner keeps talking.
    await say("Open Files and", { more: true });
    await until(() => sent.length === 1);
    assert.ok(sent[0].voicePreview && /Perry Live preview/.test(sent[0].prompt));
    turn = await until(() => store.all("codexTurns").find(row => row.conversationId === chat && row.status === "queued" && !row.preparing)?._id);
    ({ mcpGrant: grant } = await call("codex:claimTurn", { token, id: turn }));
    // Nothing but opening, reading or pointing runs on a preview.
    for (const [name, args] of [["click", { app: "Files", ...sendButton, sensitive: true }], ["type", { app: "Files", text: "Sam" }],
      ["key", { app: "Files", key: "cmd+enter" }], ["act", { app: "Files", steps: [{ action: "click", ...sendButton }] }], ["remember", { text: "x" }]]) {
      assert.match(await rpc(name, args), /still speaking/, name);
    }
    assert.match(await rpc("open_app", { app: "Files" }), /"ok":true/);
    const opened = log.find(entry => entry.action === "open_app").at;
    assert.equal(app.front, "Files");
    assert.ok(await call("screen:controllingTurn", { key, id: [...seen].at(-1) }), "speech must not end the pet session");

    // The rest of the sentence. The final transcript releases the hold with its send.
    await say("select the Q3 report");
    await until(() => sent.length === 2);
    const final = sent[1];
    assert.ok(final.voiceFinal && !/preview/.test(final.prompt) && final.text === "Open Files and select the Q3 report");
    assert.equal(holds(), 0);
    assert.ok(opened < final.at, "the first safe action must start before the final transcript");
    assert.match(await steered(), /Open Files and select the Q3 report/);
    results.push({ firstActionMs: opened, finalTranscriptMs: final.at, previewRefused: ["click", "type", "key", "act", "remember"] });

    // 2. Slow pointer to Q3, then "no, the other one" while it moves.
    assert.match(await rpc("read_ui", { app: "Files" }), /Q4 report/);
    const wrong = rpc("click", { app: "Files", ...files["Q3 report"] });
    await until(() => moving && !moving.aborted && log.at(-1)?.frames === 40);
    const spoke = performance.now();
    talking = true;
    steer.voice();
    await until(() => moving.aborted);
    const retargetAbortMs = Math.round(performance.now() - spoke);
    talking = false;
    steer.words("No, the other one.");
    assert.match(await wrong, /owner took over/);
    assert.equal(app.selected, null);
    assert.match(await steered(), /No, the other one/);
    assert.match(await rpc("click", { app: "Files", ...files["Q4 report"] }), /"ok":true/);
    assert.equal(app.selected, "Q4 report");
    results.push({ retargetAbortMs, selected: app.selected });

    // 3. A mid-task "stop" pauses like an owner takeover.
    const typing = rpc("type", { app: "Files", text: "Notes for Sam" });
    await until(() => log.at(-1)?.action === "type" && !log.at(-1).done);
    const stopAt = performance.now();
    await say("Stop.");
    await until(() => store.get(turn).desktopTakeover?.paused);
    const stopPausedMs = Math.round(performance.now() - stopAt);
    assert.ok(stopPausedMs < 300, `stop took ${stopPausedMs} ms`);
    assert.match(await typing, /owner took over/);
    assert.equal(log.at(-1).done, undefined);
    assert.equal(holds(), 0);
    assert.match(await rpc("click", { app: "Files", ...sendButton }), /owner took over/);
    await until(async () => (await call("screen:controllingTurn", { key, id: [...seen].at(-1) })) === "paused");
    await until(() => controls?.paused);
    pausedTurn = (await call("screen:voiceState", { key, chat })).paused;
    assert.equal(pausedTurn, turn);
    results.push({ stopPausedMs, typingCancelled: true, panelPaused: true });

    // 4. "Go on, send it to Sam": nothing sensitive runs until the utterance ends.
    await say("Go on.", { more: true });
    await until(() => !store.get(turn).desktopTakeover.paused);
    pausedTurn = undefined;
    await say("send it", { more: true });
    assert.match(await rpc("click", { app: "Files", ...sendButton, sensitive: true }), /still speaking/);
    await say("to Sam");
    await until(() => sent.at(-1).voiceFinal && sent.at(-1).text === "send it to Sam");
    const sendFinal = sent.at(-1).at;
    assert.match(await steered(), /^send it\s+<!-- Perry Live preview/);
    assert.equal(await steered(), "send it to Sam");
    assert.match(await rpc("read_ui", { app: "Files" }), /Send/);
    assert.match(await rpc("click", { app: "Files", ...sendButton, sensitive: true }), /"ok":true/);
    const send = log.findLast(entry => entry.action === "click");
    assert.ok(app.sent && send.at > sendFinal && countdowns === 1);
    assert.ok(!log.some(entry => entry.heldInput), JSON.stringify(log));
    results.push({ sensitiveAfterFinalMs: send.at - sendFinal, inputDuringSpeech: 0, countdownKept: true });

    // A request that starts with a command word is still a request.
    await say("Stop using the Q3 report");
    await until(() => sent.at(-1).text === "Stop using the Q3 report");
    assert.equal(await steered(), "Stop using the Q3 report");
    assert.ok(!store.get(turn).desktopTakeover.paused);
    results.push("stop inside a request is not a pause");

    // A piece that yields no words still releases its hold.
    talking = true;
    steer.voice();
    await until(() => holds() === 1);
    talking = false;
    await until(() => holds() === 0);
    results.push("wordless speech released its hold");

    // A lone "Wait." with no hold open still pauses, and "go on" resumes.
    await steer.words("Wait.");
    await until(() => store.get(turn).desktopTakeover.paused);
    pausedTurn = turn;
    steer.words("Go on.");
    await until(() => !store.get(turn).desktopTakeover.paused);
    pausedTurn = undefined;
    await until(() => holds() === 0);
    results.push("stop without a hold still paused");

    // 5. Muting mid-utterance releases the hold and drops unsent words.
    await say("and then", { more: true });
    await until(() => holds() === 1);
    steer.close();
    await until(() => holds() === 0);
    await wait(SETTLE_MS + 50);
    assert.ok(!sent.some(item => item.text === "and then" && item.voiceFinal));
    results.push({ muteReleasedHold: true, log });
  } finally {
    steer.close();
    petOn = false;
    await petLoop;
    pet.stop();
    await until(() => owner.listenerCount("input") === 0 || !controls).catch(() => {});
  }
}
