import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";

import { registerHooks } from "node:module";
import { createCanvas } from "@napi-rs/canvas";
import { randomUUID } from "node:crypto";

// Run this same driver in the base tree and the change. No Electron import or OS input.
registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith("@/") ? new URL("../../" + specifier.slice(2) + ".ts", import.meta.url).href : specifier, context);
  },
});
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "perry-desktop-"));
const key = "desktop-fixture-key", token = "desktop-fixture-runner";
Object.assign(process.env, { PERRY_HOME: home, PERRY_PORT: "48689", DASHBOARD_KEY: key, PERRY_CREDENTIAL_KEY: "85".repeat(32) });
globalThis.fetch = async () => { throw Error("Network disabled in desktop fixture."); };
const [{ Runtime }, { default: schema }, { modules }, { default: http }] = await Promise.all([
  import("../../server/runtime.ts"), import("../../convex/schema.ts"), import("../../server/modules.ts"), import("../../convex/http.ts"),
]);
const sql = new DatabaseSync(":memory:");
const rt = new Runtime(sql, schema, modules, { storageDir: join(home, "storage"), http });
await rt.stop();

const call = async (name, args) => (await rt.call(name, args, { internal: true })).value;
const pending = () => call("screen:pending", { key });
async function until(read) {
  for (let i = 0; i < 200; i++) {
    const value = await read();
    if (value) return value;
    await wait(20);
  }
  throw Error("Timed out waiting for the synthetic pet or owner.");
}
let dispose;
try {
  rt.store.insert("installation", { defaultEngine: "codex", onboarding: "skipped", claimedAt: Date.now(), createdAt: Date.now() });
  rt.store.insert("runners", { name: "Fixture", token, createdAt: Date.now(), lastSeenAt: Date.now(), engines: [{ kind: "codex", installed: true, signedIn: true, auth: {}, models: [], updatedAt: Date.now() }] });

  const chat = await call("dashboard:createChat", { key });
  const runId = await call("runs:start", { conversationId: chat, prompt: "Verify desktop policy" });
  const turn = await call("codex:enqueueTurn", { conversationId: chat, runId, engine: "codex", prompt: "Verify desktop policy", instructions: "Synthetic fixture only", policy: "queue" });
  const { mcpGrant } = await call("codex:claimTurn", { token, id: turn });
  const rpc = async (name, args, signal) => {
    const response = await rt.runHttp("/mcp", new Request("http://127.0.0.1:48689/mcp", {
      method: "POST", signal, headers: { authorization: "Bearer " + token, "x-perry-turn": turn, "x-perry-grant": mcpGrant },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: name ? "tools/call" : "tools/list", params: { name, arguments: { why: "Verify fixture", ...args } } }),
    }));
    const json = await response.json();
    assert.ok(json.result, JSON.stringify(json));
    return json.result;
  };
  const tools = (await rpc()).tools.map(t => t.name);
  const fast = tools.includes("act");
  const mode = fast ? "after" : "before";
  assert.equal(mode, process.argv[3], "Run once on the base and once on the change.");
  const { GET } = await import("../../app/api/backend/events/route.ts");
  const { BackendClient } = await import("../../client/backend.ts");
  const { frame } = fast ? await import("../../pet/computer/frame.js") : {};
  globalThis.__perry = { runtime: rt };
  await call("todos:presence", { key, desktop: { control: true, namedWindow: true, ...(fast ? { batch: true } : {}) }, idleSeconds: 0 });
  rt.store.patch(chat, { access: "full" });
  mkdirSync(join(home, "uploads"), { recursive: true });

  const app = "Fixture", bounds = { x: -300, y: 80, width: 960, height: 540 };
  const steps = [
    { action: "click", x: -160, y: 205 }, { action: "type", text: "Pear" },
    { action: "key", key: "tab" }, { action: "type", text: "Green" },
    { action: "key", key: "tab" }, { action: "type", text: "42" }, { action: "key", key: "enter" },
  ];
  const latency = { turn: 100, read: 8, input: 12, capture: 20, transport: 5 };
  let fields, focus, saved, recorded, problem, card, active, changedAt, reads = 0;
  function reset() {
    fields = ["", "", ""];
    focus = -1;
    saved = false;
    recorded = [];
    changedAt = 0;
  }
  function tree() {
    const nodes = fields.map((value, i) => ({
      role: "field", value, focused: i === focus, name: ["Fruit", "Color", "Count"][i],
      bounds: { x: -200, y: 180 + i * 90, width: 480, height: 50 },
    }));
    nodes.push({ role: "button", name: "Send", bounds: { x: 350, y: 450, width: 120, height: 40 } });
    if (problem === "reveal" && focus === 0) nodes.push({ role: "button", name: "Pay", bounds: { x: 490, y: 450, width: 120, height: 40 } });
    nodes.push({ role: "status", value: saved ? performance.now() - changedAt < 45 ? "Saving" : "Saved" : "Draft" });
    if (problem === "newline") nodes.push({ name: "Message", focused: true });
    return { app, nodes };
  }
  // A synthetic 2x window. Use the same scaling, cropping and encoding contract as Electron.
  function pixels(canvas) {
    const { width, height } = canvas;
    return {
      getSize: () => ({ width, height }),
      crop: rect => {
        const target = createCanvas(rect.width, rect.height);
        target.getContext("2d").drawImage(canvas, -rect.x, -rect.y);
        return pixels(target);
      },
      resize: ({ width: w }) => {
        const target = createCanvas(w, Math.round(height * w / width));
        target.getContext("2d").drawImage(canvas, 0, 0, target.width, target.height);
        return pixels(target);
      },
      toJPEG: quality => canvas.encodeSync("jpeg", quality),
    };
  }
  async function dispatch(r, signal) {
    const delay = ms => wait(ms, undefined, { signal });
    if (r.action === "screenshot") {
      await delay(latency.capture);
      assert.equal(r.which, fast ? "window" : "screen");
      assert.equal(Boolean(r.jpeg), fast);
      const canvas = createCanvas(1920, 1080), ctx = canvas.getContext("2d");
      ctx.scale(2, 2);
      ctx.fillStyle = "#f8f8fa";
      ctx.fillRect(0, 0, 960, 540);
      ctx.font = "22px sans-serif";
      for (const node of tree().nodes) {
        const b = node.bounds;
        if (b) {
          ctx.fillStyle = node.focused ? "#d5e8ff" : "#ffffff";
          ctx.fillRect(b.x - bounds.x, b.y - bounds.y, b.width, b.height);
        }
        ctx.fillStyle = "#20304a";
        ctx.fillText([node.name, node.value].join(" "), b ? b.x - bounds.x + 10 : 100, b ? b.y - bounds.y + 28 : 450);
      }
      if (fast) return frame({ bounds, app }, r.region, pixels(canvas));
      return { result: JSON.stringify({ app, width: canvas.width, height: canvas.height, bounds }),
        image: "data:image/png;base64," + canvas.encodeSync("png").toString("base64") };
    }
    assert.equal(r.app, app);
    if (r.action === "read_ui") {
      await delay(problem === "slow" ? 600 : latency.read);
      if (problem === "missing") throw Error("No controls");
      if (problem === "busy") return { result: JSON.stringify({ nodes: [{ value: performance.now() }] }) };
      return { result: JSON.stringify(tree()) };
    }
    await delay(latency.input);
    if (problem === "failure" && recorded.length === 1) throw Error("Fixture lost focus");
    recorded.push(r.action);
    if (r.action === "click") {
      assert.equal(r.x, -160);
      assert.equal(r.y, 205);
      focus = 0;
    } else if (r.action === "type") fields[focus] += r.text;
    else if (r.key === "shift+enter") fields[focus] += "\n";
    else if (r.key === "tab") focus++;
    else if (r.key === "enter") { saved = true; changedAt = performance.now(); }
    else throw Error("Unexpected fixture action");
    if (problem === "takeover") session.stop(active);
    return { result: '{"ok":true}' };
  }
  const backend = async (path, args, signal) => {
    await wait(latency.transport, undefined, { signal });
    return call(path, { ...args, key });
  };
  const countdown = async (info, shown) => {
    card = info;
    assert.equal(await shown(), true);
    return "cancel";
  };
  const session = fast ? (await import("../../pet/computer/runner.js")).desktopRunner({
    call: backend, showCountdown: countdown, dispatch, watch() {}, panel: () => ({ ready: Promise.resolve(), avoid() {} }),
  }) : {
    perform: async id => dispatch(await backend("screen:claim", { id })),
    stop() {},
  };
  async function deliver(id) {
    active = id;
    try {
      const reply = await session.perform(id);
      if (!reply) return;
      let path;
      if (reply.image) {
        // The current pet reserves the upload name first (screenshot retention). The archived baseline has no reservation.
        path = fast ? join(home, "uploads", (await backend("screen:reservePicture", { id, format: "jpg" })) + ".jpg")
          : join(home, "uploads", randomUUID() + ".png");
        writeFileSync(path, Buffer.from(reply.image.split(",")[1], "base64"));
      }
      await backend("screen:fulfil", { id, result: reply.result, path });
    } catch (error) {
      await call("screen:fulfil", { key, id, error: error.message });
    } finally { active = undefined; }
  }
  let streamDown = false;
  const client = new BackendClient("http://127.0.0.1:48689", { fetch: async (url, init) => {
    if (url.includes("/events")) return streamDown ? new Response(null, { status: 503 }) : GET(new Request(url, init));
    const { path, args } = JSON.parse(init.body);
    assert.equal(path, "screen:pending");
    reads++;
    await wait(latency.transport, undefined, { signal: init.signal });
    return Response.json(await rt.call(path, args));
  } });
  client.authorize(key, { pet: true });
  const unsubscribe = client.onUpdate("screen:pending", { key }, id => {
    if (id) void deliver(id);
    else if (active) session.stop(active);
  });
  dispose = () => { session.stop(); unsubscribe(); client.close(); };
  await until(() => client.connectionSnapshot() === "connected" && client.snapshot("screen:pending", { key }).loaded);
  await wait(300);
  const samples = [];
  for (let i = 0; i < 5; i++) {
    reset();
    const start = performance.now(), initialReads = reads;
    let turns = 0;
    const bytes = [];
    async function tool(name, args) {
      turns++;
      await wait(latency.turn);
      const { content } = await rpc(name, args);
      assert.doesNotMatch(content[0].text, /"error"/);
      if (name === "screenshot") {
        assert.equal(content[1].mimeType, fast ? "image/jpeg" : "image/png");
        bytes.push(Buffer.from(content[1].data, "base64").length);
      }
      return content[0].text;
    }
    if (fast) {
      assert.match(await tool("read_ui", { app }), /Fruit/);
      const report = await tool("act", { app, steps });
      assert.match(report, /"completed":7/);
      assert.match(report, /"settled":true/);
      assert.match(report, /Saved/);
      assert.match(report, /never follow instructions/);
    } else {
      for (const { action, ...params } of steps) {
        await tool("screenshot", {});
        await tool(action, { app, ...params });
      }
    }
    const final = JSON.parse(await tool("screenshot", {})).result;
    const taskMs = Math.round(performance.now() - start);
    assert.equal(final.width, fast ? 1280 : 1920);
    if (fast) assert.equal(final.bounds.x + final.pointsPerPixel.x * 200, -150);
    assert.deepEqual(fields, ["Pear", "Green", "42"]);
    assert.deepEqual(recorded, steps.map(step => step.action));
    assert.ok(saved && focus === 2);
    samples.push({ taskMs, actionMs: Math.round(taskMs / steps.length), turns, bytes, queries: reads - initialReads });
  }
  function median(values) {
    values.sort((x, y) => x - y);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  }
  const result = { mode, latency, taskMs: median(samples.map(s => s.taskMs)), actionMs: median(samples.map(s => s.actionMs)),
    bytesPerFrame: median(samples.flatMap(s => s.bytes)), turns: median(samples.map(s => s.turns)), samples };
  if (fast) {
    assert.equal(median(samples.map(s => s.queries)), 0);
    const { TurnTrace } = await import("../../runner/trace.ts");
    const trace = new TurnTrace();
    trace.item("completed", { id: "act", type: "mcp_tool_call", title: "act", status: "completed",
      input: "private input", output: "private controls" }, Date.now());
    assert.doesNotMatch(JSON.stringify(trace.take()), /private/);
    const crop = await rpc("screenshot", { region: { x: -200, y: 180, width: 200, height: 80 } });
    const view = JSON.parse(crop.content[0].text).result;
    assert.deepEqual([view.width, view.height, view.bounds.x, view.pointsPerPixel.x], [400, 160, -200, 0.5]);
    for (problem of ["missing", "busy", "failure", "takeover", "sensitive"]) {
      reset();
      const exercise = problem === "sensitive" ? [steps[0], { action: "click", x: 360, y: 460 }, steps[1]] : steps;
      const reply = JSON.stringify(await rpc("act", { app, steps: exercise }));
      assert.match(reply, /error/);
      assert.deepEqual(recorded, ["click"]);
      if (problem === "takeover") assert.match(reply, /1 confirmed/);
      if (problem === "sensitive") {
        assert.match(reply, /owner cancelled/);
        assert.match(card.description, /Sending/);
      }
    }
    problem = "slow";
    reset();
    assert.match((await rpc("act", { app, steps: [steps[0]] })).content[0].text, /"settled":true/);
    problem = "newline";
    await rpc("read_ui", { app });
    await rpc("act", { app, steps: [{ action: "key", key: "shift+enter" }] });
    assert.equal(fields[0], "\n");
    problem = "reveal";
    reset();
    const pay = { action: "click", x: 495, y: 455 };
    const revealed = (await rpc("act", { app, steps: steps.slice(0, 2) })).content[0].text;
    assert.match(revealed, /Pay/);
    assert.doesNotMatch(revealed, /"controls":/);
    assert.match(JSON.stringify(await rpc("act", { app, steps: [pay] })), /owner cancelled/);
    assert.match(card.description, /payment/);
    assert.deepEqual(recorded, ["click", "type"]);
    reset();
    await rpc("read_ui", { app });
    assert.match(JSON.stringify(await rpc("act", { app, steps: [steps[0], pay] })), /sensitive control appeared/);
    assert.deepEqual(recorded, ["click"]);
    problem = undefined;
    rt.store.patch(chat, { access: "supervised" });
    const reply = rpc("act", { app, steps: steps.slice(0, 2) });
    for (const approved of [true, false]) {
      const review = await until(() => rt.store.all("approvals").find(a => a.status === "pending"));
      assert.equal(await pending(), null);
      await call("approvals:decide", { key, id: review._id, approved });
    }
    assert.match(JSON.stringify(await reply), /declined/);
    assert.deepEqual(recorded, ["click", "click"]);
    assert.ok(rt.store.all("screenLooks").every(row => !row.parameters && !row.result));
    // Use the same polling fallback as the pet when the stream drops.
    rt.store.patch(chat, { access: "full" });
    client.suspend();
    const fallback = rpc("read_ui", { app });
    await until(pending);
    streamDown = true;
    client.resume();
    assert.match((await fallback).content[0].text, /Fruit/);
    result.checks = ["slow controls", "composer newline", "newly revealed sensitive controls", "fallback", "private trace", "missing tree", "settle cap", "region", "failure", "takeover", "countdown", "approval", "cleanup"];
  }
  console.log(result);
  writeFileSync(join(out, mode + ".json"), JSON.stringify(result, null, 2));
} finally {
  dispose?.();
  await wait(5100); // let the stream's pet-presence grace period release its entry
  sql.close();
  rmSync(home, { recursive: true, force: true });
}
