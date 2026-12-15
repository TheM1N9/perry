// Authenticated desktop requests, a simulated pet, real chat, disk, export and restart.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { exportStream } from "../../server/export.ts";

export async function retention({ out, home, key, token, database, restart, call, pending, capture, pixel, until, runtime }) {
  const checks = [];
  const sweep = () => call("media:sweepScreenshots", {});
  const pin = id => call("media:keepScreenshot", { key, id });
  const local = id => call("media:localAttachment", { key, id });
  const messages = async id => (await call("dashboard:getChatMessages", { key, id, paginationOpts: { cursor: null, numItems: 50 } })).page;
  const now = Date.now;
  let offset = 0;
  Date.now = () => now() + offset;
  async function task(retention) {
    runtime().store.patch(runtime().store.all("runners")[0]._id, { lastSeenAt: Date.now() });
    if (retention) await call("media:setScreenshotRetention", { key, retention });
    assert.equal(await call("media:screenshotRetention", { key }), retention ?? "off");
    await call("todos:presence", { key, desktop: { control: true, namedWindow: true }, idleSeconds: 0 });
    const chat = await call("dashboard:createChat", { key });
    runtime().store.patch(chat, { access: "full", pendingTurns: 1 });
    const prompt = "Check the fixture window";
    const runId = await call("runs:start", { conversationId: chat, prompt });
    const id = await call("codex:enqueueTurn", { conversationId: chat, runId, engine: "codex", prompt, instructions: "Fixture", policy: "queue" });
    const { mcpGrant } = await call("codex:claimTurn", { token, id });
    await call("codex:setResume", { token, id, cursor: "fixture-" + id });
    async function frame(target, interrupt = false) {
      const abort = new AbortController();
      const reply = runtime().runHttp("/mcp", new Request("http://127.0.0.1:48689/mcp", {
        method: "POST", signal: abort.signal, headers: { authorization: "Bearer " + token, "x-perry-turn": id, "x-perry-grant": mcpGrant },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {
          name: "screenshot", arguments: { app: "Fixture", target, why: "Check the composer" },
        } }),
      }));
      const request = await until(pending);
      assert.equal((await call("screen:claim", { key, id: request })).action, "screenshot");
      const path = await capture(request);
      if (interrupt) {
        abort.abort();
        await reply;
        return { path };
      }
      const result = JSON.stringify({ app: "Fixture", name: "#design", value: "private field" });
      await assert.rejects(call("screen:fulfil", { key, id: request, result, path: join(home, "uploads", "owner.png") }), /reserved/);
      await call("screen:fulfil", { key, id: request, path, result });
      const response = (await (await reply).json()).result;
      assert.equal(response.content[1].data, pixel.toString("base64"));
      assert.ok(!response.content[0].text.includes(path));
      const live = (await call("dashboard:getChat", { key, id: chat })).screenshot;
      assert.equal(live.screenshot.id, request);
      assert.equal((await local(live.id)).localPath, path);
      return { path, request, attachment: live.id };
    }
    async function finish() {
      await call("codex:finishTurn", { token, id, response: "Checked" });
      await call("codex:finalizeTurn", { id });
    }
    return { frame, finish, chat, id, runId };
  }
  try {
    const first = await task();
    const owner = join(home, "uploads", "owner.png");
    writeFileSync(owner, pixel);
    const look = await call("dashboard:registerAttachment", { key, conversationId: first.chat, messageKey: "owner",
      from: "pet", localPath: owner, fileName: "screen-2026-01-01-00-00-00.png", size: pixel.length, contentType: "image/png" });
    const a = await first.frame("Message composer");
    const b = await first.frame("Send button");
    const c = await first.frame("Channel");
    const d = await first.frame("Sidebar");
    assert.deepEqual(await call("codex:sharedFiles", { token, id: first.id }), []);
    await pin(b.request);
    await sweep();
    assert.ok(existsSync(a.path));
    await first.finish();
    assert.equal(runtime().store.get(first.chat).resume, undefined);
    await sweep();
    await pin(c.request);
    const copy = await call("dashboard:createChat", { key });
    await call("conversations:copyAttachments", { sourceId: first.chat, targetId: copy, messageKeys: ["codex-" + first.id] });
    offset += 61_000;
    // A locked file can fail to unlink. Simulate with a directory at that path.
    rmSync(d.path);
    mkdirSync(d.path);
    await sweep();
    assert.ok(runtime().store.get(d.request).path);
    rmSync(d.path, { recursive: true });
    writeFileSync(d.path, pixel);
    await sweep();
    assert.ok(!existsSync(a.path) && !existsSync(d.path));
    assert.ok(existsSync(b.path) && existsSync(c.path));
    assert.equal(await local(a.attachment), null);
    await assert.rejects(pin(a.request), /no longer/);
    assert.equal((await local(look)).localPath, owner);
    assert.ok(existsSync(owner));
    const files = (await messages(first.chat)).flatMap(message => message.attachments);
    assert.equal(files.filter(file => file.removed && !file.url).length, 2);
    const summaries = files.filter(file => file.removed).map(file => file.screenshot.summary);
    assert.match(summaries.join(" "), /Fixture, #design, Message composer/);
    assert.ok(!summaries.join(" ").includes("private field"));
    assert.equal(files.filter(file => file.screenshot.kept).length, 2);
    assert.ok(!runtime().store.all("chatAttachments").some(file => file.localPath === a.path));
    const log = await call("dashboard:runTrace", { key, runId: first.runId });
    assert.ok(log.some(step => step.startedAt && step.name === "screenshot" && step.desktop.app === "Fixture" && step.desktop.target === "Message composer"));
    checks.push("live MCP and chat", "default summaries", "pin during and after", "Look preserved", "action log", "unlink retry", "copy and session cleanup");
    const archive = join(home, "export.zip");
    const zipped = Buffer.from(await new Response(exportStream(database, new AbortController().signal, () => {})).arrayBuffer());
    writeFileSync(archive, zipped);
    const contents = unzipText(zipped);
    for (const value of [basename(a.path), a.attachment, pixel.toString("base64")]) {
      assert.ok(!contents.includes(value));
      for (const table of ["memories", "notes", "agentMessages"]) assert.ok(!JSON.stringify(runtime().store.all(table)).includes(value));
    }
    checks.push("export and brain clean");
    const keep = await task("keep");
    const kept = [await keep.frame("First"), await keep.frame("Second")];
    await keep.finish();
    const day = await task("day");
    const timed = await day.frame("Temporary");
    await day.finish();
    offset += 23 * 3600_000;
    await sweep();
    assert.ok(existsSync(timed.path));
    offset += 2 * 3600_000;
    await sweep();
    assert.ok(!existsSync(timed.path));
    assert.ok(kept.every(file => existsSync(file.path)));
    checks.push("24-hour expiry", "Keep survives expiry");
    // Prior versions promoted a local capture to a second, stored Library copy.
    const legacy = await task("off");
    const old = await legacy.frame("Old frame");
    runtime().store.patch(old.request, { attachmentId: undefined });
    runtime().store.patch(old.attachment, { screenshot: undefined });
    await call("library:indexAttachment", { id: old.attachment });
    const storageId = await runtime().storeFile(new Blob([pixel], { type: "image/png" }));
    await call("codex:finishTurn", { token, id: legacy.id, response: "Done", media: [
      { storageId, localPath: old.path, fileName: basename(old.path), contentType: "image/png" },
    ] });
    assert.ok(existsSync(runtime().storagePath(storageId)));
    const done = await task("off");
    const finished = await done.frame("Finished");
    await done.finish();
    const crash = await task("off");
    const running = await crash.frame("Interrupted");
    const upload = await crash.frame("Before fulfil", true);
    offset += 16 * 60_000;
    await restart();
    await sweep();
    assert.ok(!existsSync(finished.path) && !existsSync(upload.path));
    assert.ok(!existsSync(old.path) && !existsSync(runtime().storagePath(storageId)));
    assert.equal(await local(old.attachment), null);
    assert.ok(!runtime().store.all("library").some(item => item.storageId === storageId));
    checks.push("legacy storage and Library cleanup");
    await call("recovery:sweep", { only: crash.chat });
    assert.equal(runtime().store.get(crash.id).status, "error");
    await call("codex:finalizeTurn", { id: crash.id });
    offset += 61_000;
    await sweep();
    assert.ok(!existsSync(running.path));
    assert.ok((await messages(crash.chat)).some(message => message.attachments.some(file => file.removed && file.screenshot.summary.includes("Interrupted"))));
    assert.ok(existsSync(b.path) && existsSync(c.path) && kept.every(file => existsSync(file.path)));
    checks.push("startup cleanup", "abandoned upload", "crash recovery", "pins and Keep survive restart");
    writeFileSync(join(out, "retention.json"), JSON.stringify({ checks, summaries }, null, 2));
    console.log(checks);
  } finally { Date.now = now; }
}

/** Every entry's text, read from the central directory with zlib (Windows has no unzip tool). */
function unzipText(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, "export is not a zip");
  const texts = [];
  for (let at = zip.readUInt32LE(end + 16), left = zip.readUInt16LE(end + 10); left > 0; left--) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    texts.push((method === 8 ? inflateRawSync(data) : data).toString("utf8"));
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return texts.join("\n");
}
