/**
 * Push to the phone app and its Needs you screen, end to end (the apps plan's E40–E48 and C10–C11), against one
 * throwaway Perry, the phone app's web export in headless Chrome, a stand-in Expo push service and a stand-in
 * Telegram. See README.md for each check and what stands in for what.
 *   bun artifacts/apps-push/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as forward, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "apps-push"));
mkdirSync(OUT, { recursive: true });
const WEB = resolve(webExport(REPO, join(OUT, "web")));

// --- Stand-in Expo: records each message; a token can be made "gone" when sent, or in its receipt (E42) -------------

type Pushed = {
  to: string; title: string; body: string; data: Record<string, string>; categoryId?: string; collapseId: string; tag: string; threadId: string;
  priority?: string; interruptionLevel?: string; ttl?: number; at: number;
};
const pushed: Pushed[] = [];
const goneAtSend = new Set<string>();
const goneAtReceipt = new Set<string>();
const ticketsOf = new Map<string, string>();
const receiptAsks: string[][] = [];
let tickets = 0;
const readBody = (req: IncomingMessage) => new Promise<string>((done) => { const chunks: Buffer[] = []; req.on("data", (c: Buffer) => chunks.push(c)); req.on("end", () => done(Buffer.concat(chunks).toString())); });
const expo = createServer((req, res) => void readBody(req).then((raw) => {
  const body = JSON.parse(raw || "null");
  res.writeHead(200, { "content-type": "application/json" });
  if (req.url?.endsWith("/send")) {
    const messages = body as Pushed[];
    res.end(JSON.stringify({ data: messages.map((message) => {
      pushed.push({ ...message, at: Date.now() });
      if (goneAtSend.has(message.to)) return { status: "error", message: `"${message.to}" is not a registered push notification recipient`, details: { error: "DeviceNotRegistered" } };
      const id = `ticket-${++tickets}`;
      ticketsOf.set(id, message.to);
      return { status: "ok", id };
    }) }));
  } else {
    const ids = (body as { ids: string[] }).ids;
    receiptAsks.push(ids);
    res.end(JSON.stringify({ data: Object.fromEntries(ids.map((id) => [id, goneAtReceipt.has(ticketsOf.get(id) ?? "")
      ? { status: "error", message: "The device is gone.", details: { error: "DeviceNotRegistered" } }
      : { status: "ok" }])) }));
  }
}));
await new Promise<void>((done) => expo.listen(0, "127.0.0.1", done));
const EXPO = `http://127.0.0.1:${(expo.address() as { port: number }).port}`;

// --- Stand-in Telegram: the owner's messaging channel, to see what push replaces there ------------------------------

const telegramSent: Array<{ method: string; text: string; at: number }> = [];
let messageIds = 100;
const telegram = createServer((req, res) => void readBody(req).then(async (raw) => {
  const method = (req.url ?? "").split("/").pop() ?? "";
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(raw || "{}"); } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
  res.writeHead(200, { "content-type": "application/json" });
  if (method === "getUpdates") { await sleep(1_000); res.end(JSON.stringify({ ok: true, result: [] })); return; }
  if (method === "getMe") { res.end(JSON.stringify({ ok: true, result: { id: 1, is_bot: true, first_name: "Perry", username: "perry_e2e_bot" } })); return; }
  if (/^send/.test(method) || method === "editMessageText") {
    telegramSent.push({ method, text: String(body.text ?? body.caption ?? ""), at: Date.now() });
    res.end(JSON.stringify({ ok: true, result: { message_id: ++messageIds, chat: { id: 42 }, date: Math.floor(Date.now() / 1000) } }));
    return;
  }
  res.end(JSON.stringify({ ok: true, result: true }));
}));
await new Promise<void>((done) => telegram.listen(0, "127.0.0.1", done));
const TELEGRAM = `http://127.0.0.1:${(telegram.address() as { port: number }).port}`;

// --- The runner's world: only the fake Grok agent ------------------------------------------------------------------

const world = mkdtempSync(join(tmpdir(), "apps-push-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "apps-push", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_WAKE_DISABLED: "1", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
    // Never the real services: both stand-ins are on loopback.
    PERRY_EXPO_PUSH_URL: EXPO, PERRY_EXPO_RECEIPT_MS: "2000",
    TELEGRAM_API_BASE: TELEGRAM, TELEGRAM_BOT_TOKEN: "apps-push-e2e-bot",
  },
});
const { BASE, KEY, check, until, notes, rows, sql } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
/** A public call, as the apps make it: with a paired device's own key, or none (pairing). */
const publicCall = async <T = unknown>(path: string, args: Record<string, unknown>): Promise<T> => {
  const response = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, args }) });
  const body = await response.json() as { value?: T; error?: string };
  if (body.error) throw new Error(`${path}: ${body.error}`);
  return body.value as T;
};
const deviceCall = <T = unknown>(key: string, path: string, args: Record<string, unknown> = {}) => publicCall<T>(path, { ...args, key });
/** A phone or desktop app paired by code, as the pair screen does it. */
const pairDevice = async (kind: "phone" | "desktop", name: string) => {
  const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind });
  return await publicCall<{ key: string; device: string }>("devices:redeem", { code, name, kind, platform: kind === "phone" ? "android" : "linux" });
};

// --- The app and Perry on one origin, as a browser needs; the calls are recorded -----------------------------------

const calls: Array<{ path: string; status?: number; at: number; answer?: string }> = [];
const proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/api/")) { serveExport(WEB, url.pathname, res); return; }
  void readBody(req).then((raw) => {
    let path = url.pathname;
    if (path === "/api/backend/call") try { path = String(JSON.parse(raw).path); } catch { /* not JSON: kept under its address */ }
    const row: { path: string; status?: number; at: number; answer?: string } = { path, at: Date.now() };
    calls.push(row);
    const onward = forward(`${BASE}${req.url}`, { method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => {
      row.status = answer.statusCode;
      if (path === "approvals:pending") answer.on("data", (chunk: Buffer) => { row.answer = `${row.answer ?? ""}${chunk}`; });
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    onward.on("error", () => { try { res.writeHead(502); res.end(); } catch { res.destroy(); } });
    res.on("close", () => onward.destroy());
    onward.end(raw.length ? raw : undefined);
  });
});
await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
const ORIGIN = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

let phone: Phone | null = null;
/** PERRY_E2E_ONLY=E46,E48 runs pairing and the checks whose names start with these, for a quicker look at a few. */
const ONLY = process.env.PERRY_E2E_ONLY?.split(",").map((name) => name.trim()).filter(Boolean) ?? [];
const step = async (name: string, run: () => Promise<unknown>) => {
  if (ONLY.length && name !== "pairAndRegister" && !ONLY.some((prefix) => name.startsWith(prefix))) return true;
  try { check(name, true, await run()); return true; }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    console.log(`     ${String(error instanceof Error ? error.message : error).slice(0, 400)}`);
    if (phone) { notes[`${name}:page`] = await phone.diagnose().catch(() => null); await phone.shot(`failed-${name}`).catch(() => {}); }
    return false;
  }
};

/** Pushes after a moment, of a kind, about one thing. */
const pushesSince = (from: number, test: (m: Pushed) => boolean = () => true) => pushed.slice(from).filter(test);
const waitPush = async (from: number, test: (m: Pushed) => boolean, what: string, seconds = 60) => {
  let found: Pushed | undefined;
  await until(() => Boolean(found = pushed.slice(from).find(test)), what, seconds);
  return found!;
};
/** Nothing of the kind arrives in this long. */
const noPush = async (from: number, test: (m: Pushed) => boolean, seconds: number, what: string) => {
  await sleep(seconds * 1000);
  const got = pushed.slice(from).filter(test);
  assert.equal(got.length, 0, `${what}: ${JSON.stringify(got.map((m) => [m.title, m.data]))}`);
};

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });
  // The owner talks to Perry on Telegram too: what push stands in for there (C11).
  const install = rows("installation")[0];
  sql(`UPDATE "doc_installation" SET doc = json_set(doc, '$.claimedAt', ?, '$.ownerChannel', 'telegram', '$.ownerExternalId', '42') WHERE _id = ?`, [Date.now(), install._id]);
  // A saved secret, hidden in what a notification says as everywhere else (E47).
  const SECRET = "hunter2-apps-push-e2e-secret";
  await call("vault:save", { label: "E2E site", value: SECRET, by: "owner" });
  const runnerToken = String(rows("runners")[0]?.token ?? "");
  assert.ok(runnerToken, "no runner token");
  const timezone = await call<string>("jobs:ownerTimezone", {});

  // --- The phone ---------------------------------------------------------------------------------------------------
  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until });
  const p = phone;
  // The app's web stand-in for the phone's notifications (mobile/src/push/device.web.ts), set anew on each load from
  // what the check left in localStorage: permission, the token the phone would give, what is in its notification list.
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__perryPhone = Object.assign({ presented: [] }, JSON.parse(localStorage.getItem("e2e.phone") || "{}"));` });
  const T1 = "ExponentPushToken[apps-push-e2e-one]";
  const T2 = "ExponentPushToken[apps-push-e2e-two]";
  /** The token the phone gives now: T2 from E41 on. */
  let TOKEN = T1;
  /** Relaunch the app as a phone in this state. */
  const launch = async (state: { permission?: string; token?: string }, path = "/") => {
    // localStorage is the origin's: about:blank has none.
    if (await p.js(`location.origin`) !== ORIGIN) {
      await p.send("Page.navigate", { url: `${ORIGIN}/__blank` });
      await until(async () => await p.js(`location.origin`) === ORIGIN, "the app's origin", 30);
    }
    await p.js(`localStorage.setItem("e2e.phone", ${JSON.stringify(JSON.stringify(state))})`);
    await p.send("Page.navigate", { url: `${ORIGIN}${path}` });
  };
  const stored = async () => JSON.parse(await p.js(`localStorage.getItem("perry.server")`) as string ?? "null") as { key: string; deviceId: string } | null;
  const onScreen = (words: string | RegExp, seconds = 30) => until(async () => typeof words === "string" ? (await p.text()).includes(words) : words.test(await p.text()), `${words} on the phone`, seconds);
  const tokensOf = (device: string) => rows("pushTokens").filter((t) => t.device === device);
  const registers = () => calls.filter((c) => c.path === "push:register" && c.status === 200).length;
  const tap = (data: Record<string, string>, action = "open", id = "push-tap") =>
    p.js(`(() => { const phone = window.__perryPhone; if (typeof phone?.tap !== "function") return false; phone.tap({ id: ${JSON.stringify(id)}, action: ${JSON.stringify(action)}, data: ${JSON.stringify(data)} }); return true; })()`);
  let device = "";

  await step("pairAndRegister", async () => {
    await launch({ permission: "granted", token: T1 });
    await until(() => p.visible('input[aria-label="Pairing code"]'), "the pair screen", 60);
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    await p.type('input[aria-label="Pairing code"]', code);
    await p.type(`input[aria-label="Perry's address"]`, ORIGIN);
    await p.tapText("Pair");
    await until(() => p.visible('[aria-label="New chat"]'), "the chat list", 60);
    device = (await stored())!.deviceId;
    await until(() => tokensOf(device).some((t) => t.token === T1), "push:register on connecting", 30);
    return { tokens: tokensOf(device).map((t) => ({ provider: t.provider, platform: t.platform, failures: t.failures })) };
  });

  await step("E41_registeredOnEachLaunchDedupedByToken", async () => {
    const before = registers();
    for (let i = 0; i < 2; i++) {
      const at = registers();
      await launch({ permission: "granted", token: T1 });
      await until(() => registers() > at, `push:register on launch ${i + 1}`, 60);
    }
    assert.deepEqual(rows("pushTokens").filter((t) => t.token === T1).map((t) => t.device), [device], "the same token kept twice");
    // The phone's push service gave it a new token: the old one goes, one token a phone.
    await launch({ permission: "granted", token: T2 });
    await until(() => tokensOf(device).length === 1 && tokensOf(device)[0].token === T2, "the new token in place of the old", 60);
    assert.equal(rows("pushTokens").filter((t) => t.token === T1).length, 0);
    // Another phone registering the same token takes it: a token is one phone's.
    const other = await pairDevice("phone", "Second phone");
    assert.ok(other.key.startsWith("dev_"), "the second phone did not pair");
    await deviceCall(other.key, "push:register", { token: T2, platform: "android" });
    assert.deepEqual(rows("pushTokens").filter((t) => t.token === T2).map((t) => t.device), [other.device]);
    // This phone's next launch takes it back.
    await launch({ permission: "granted", token: T2 });
    await until(() => rows("pushTokens").filter((t) => t.token === T2).map((t) => t.device).join() === device, "the token back with this phone", 60);
    await call("devices:remove", { key: KEY, id: other.device });
    TOKEN = T2;
    return { registersOnLaunch: registers() - before, rows: rows("pushTokens").length };
  });

  // --- C11: the five kinds ------------------------------------------------------------------------------------------
  const newChat = async (title: string) => {
    const id = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:renameChat", { key: KEY, id, title });
    return id;
  };
  const running = (chat: string) => app.turnsOf(chat).find((turn) => turn.status === "running");
  let approvalPush: Pushed | undefined;
  let approvalId = "";
  /** The desktop app's key, paired in E45 and at the desk in E48. */
  let deskKey = "";

  await step("C11_approvalPushed", async () => {
    const chat = await newChat("Approval chat");
    const from = pushed.length;
    await call("dashboard:sendChat", { key: KEY, id: chat, text: "RUN echo apps-push-e2e-cmd" });
    await until(async () => Boolean(approvalId = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chat)?.id ?? ""), "the approval", 60);
    approvalPush = await waitPush(from, (m) => m.data.approvalId === approvalId, "the approval's push");
    assert.equal(approvalPush.to, TOKEN);
    assert.equal(approvalPush.data.kind, "approval");
    assert.equal(approvalPush.categoryId, "perry_approval");
    assert.equal(approvalPush.collapseId, `approval-${approvalId}`);
    assert.equal(approvalPush.threadId, `chat-${chat}`);
    assert.equal(approvalPush.priority, "high");
    // Never the command (E47).
    assert.ok(!JSON.stringify(approvalPush).includes("apps-push-e2e-cmd"), "the command in the push");
    // Push stands in for Telegram here: nothing about it went there.
    assert.ok(!telegramSent.some((m) => m.text.includes("apps-push-e2e-cmd")), "the approval went to Telegram too");
    return { title: approvalPush.title, body: approvalPush.body };
  });

  await step("E45_answeredElsewhereSaysWho", async () => {
    assert.ok(approvalPush);
    await call("approvals:decide", { key: KEY, id: approvalId, approved: true });
    await until(() => rows("approvals").find((a) => a._id === approvalId)?.decidedBy === "dashboard", "answered from the dashboard", 20);
    // Tapping the notification opens it, and says who answered.
    assert.equal(await tap(approvalPush.data), true, "the app does not listen for taps");
    await onScreen("Already answered from the dashboard: approved.");
    await p.shot("e45-tapped-after-dashboard");
    // Approve on the notification itself: the same, clearly.
    assert.equal(await tap(approvalPush.data, "approve"), true);
    await onScreen("Already answered from the dashboard: approved.");
    // Answered on a desktop app: it says so too.
    const desktop = await pairDevice("desktop", "Desk");
    deskKey = desktop.key;
    const chat = await newChat("Desktop answer chat");
    const from = pushed.length;
    await call("dashboard:sendChat", { key: KEY, id: chat, text: "RUN echo apps-push-e2e-desk" });
    let id = "";
    await until(async () => Boolean(id = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chat)?.id ?? ""), "the second approval", 60);
    const second = await waitPush(from, (m) => m.data.approvalId === id, "the second approval's push");
    await deviceCall(desktop.key, "approvals:decide", { id, approved: false });
    await until(() => rows("approvals").find((a) => a._id === id)?.decidedBy === "desktop", "answered in the desktop app", 20);
    await tap(second.data);
    await onScreen("Already answered in the desktop app: declined.");
    await p.shot("e45-tapped-after-desktop");
    return { dashboard: "Already answered from the dashboard: approved.", desktop: "Already answered in the desktop app: declined." };
  });

  /** A question asked by the runner in a turn that is still going, as an engine's native question is (C11). */
  const ask = async (chat: string, question: string, seconds = 45) => {
    await call("dashboard:sendChat", { key: KEY, id: chat, text: `QUIET ${seconds}` });
    let turn: ReturnType<typeof running>;
    await until(() => Boolean(turn = running(chat)), "the turn running", 60);
    const id = await call<string>("questions:request", { token: runnerToken, turnId: turn!._id, nativeId: `q-${Date.now()}`, questions: [{ id: "q1", header: "Check", question, options: [{ label: "Yes", description: "Go ahead" }, { label: "No", description: "Hold off" }] }] });
    return { id, turn: turn!._id as string };
  };

  await step("C11_questionPushed_E47_secretHidden", async () => {
    const chat = await newChat("Question chat");
    const from = pushed.length;
    const sentBefore = telegramSent.length;
    const asked = await ask(chat, `Use the password ${SECRET} for the staging site?`);
    const push = await waitPush(from, (m) => m.data.questionId === asked.id, "the question's push");
    assert.equal(push.data.kind, "question");
    assert.equal(push.data.chatId, chat);
    assert.ok(!JSON.stringify(push).includes(SECRET), "the saved secret in the push");
    assert.match(push.body, /\[saved in Logins & secrets\]/);
    assert.ok(push.body.length <= 140, "a long preview");
    // On Telegram it would have gone to the owner's chat: push stands in for it.
    await sleep(2_000);
    assert.ok(!telegramSent.slice(sentBefore).some((m) => /staging site/.test(m.text)), "the question went to Telegram too");
    await call("dashboard:stopChat", { key: KEY, id: chat }).catch(() => {});
    return { body: push.body };
  });

  await step("C11_slowReplyPushedCollapsedPerChat", async () => {
    const chat = await newChat("Slow reply chat");
    let from = pushed.length;
    // Over 20 seconds, in a chat nobody is looking at.
    await call("dashboard:sendChat", { key: KEY, id: chat, text: "QUIET 25" });
    const first = await waitPush(from, (m) => m.data.kind === "reply" && m.data.chatId === chat, "the slow reply's push", 90);
    assert.equal(first.collapseId, `chat-${chat}`);
    assert.equal(first.threadId, `chat-${chat}`);
    assert.equal(first.title, "Slow reply chat");
    assert.match(first.body, /Done after 25 quiet seconds/);
    // Another in the same chat replaces it on the phone: the same collapse id.
    from = pushed.length;
    await call("dashboard:sendChat", { key: KEY, id: chat, text: "QUIET 25" });
    const second = await waitPush(from, (m) => m.data.kind === "reply" && m.data.chatId === chat, "the second slow reply's push", 90);
    assert.equal(second.collapseId, first.collapseId);
    // A quick reply is not pushed.
    from = pushed.length;
    await app.exchange(chat, "hello there");
    await noPush(from, (m) => m.data.kind === "reply", 8, "a quick reply was pushed");
    // A slow reply in the chat open on the phone is not pushed: it is seen there.
    const watched = await newChat("Watched chat");
    await p.send("Page.navigate", { url: `${ORIGIN}/chat/${watched}` });
    await until(async () => (await p.text()).includes("Watched chat") || (await p.count("textarea")) > 0, "the watched chat open", 60);
    from = pushed.length;
    await call("dashboard:sendChat", { key: KEY, id: watched, text: "QUIET 25" });
    await until(async () => !(await app.getChat(watched)).isRunning && app.turnsOf(watched).some((t) => t.status === "done"), "the watched reply", 90);
    await noPush(from, (m) => m.data.kind === "reply" && m.data.chatId === watched, 10, "a reply in the open chat was pushed");
    await p.send("Page.navigate", { url: `${ORIGIN}/` });
    return { title: first.title, body: first.body };
  });

  let todoPush: Pushed | undefined;
  await step("C11_todoReminderPushed", async () => {
    const from = pushed.length;
    const sentBefore = telegramSent.length;
    const todo = await call<string>("todos:add", { key: KEY, title: "Call the plumber", dueAt: Date.now() });
    await call("todos:remind", { id: todo });
    todoPush = await waitPush(from, (m) => m.data.todoId === todo, "the to-do's push", 30);
    assert.equal(todoPush.data.kind, "todo");
    assert.equal(todoPush.body, "Call the plumber");
    await sleep(2_000);
    // Push replaces the Telegram reminder.
    assert.ok(!telegramSent.slice(sentBefore).some((m) => m.text.includes("Call the plumber")), "the reminder went to Telegram too");
    return { title: todoPush.title, body: todoPush.body };
  });

  await step("C11_meetingNotesPushed", async () => {
    const from = pushed.length;
    const meeting = await call<string | { id: string }>("meetings:start", { key: KEY, title: "Budget sync" });
    const id = typeof meeting === "string" ? meeting : meeting.id;
    await call("meetings:appendSegments", { key: KEY, id, segments: [{ seq: 0, source: "them", startMs: 0, endMs: 4000, text: "We agreed to keep the budget at five thousand." }] });
    await call("meetings:finish", { key: KEY, id });
    // The writer is a runner with a quick-turn engine; the fake Grok has none, so the check writes it up as one would.
    const claim = await call<{ claim: string } | null>("meetings:claimNotes", { token: runnerToken, id });
    assert.ok(claim, "the notes could not be claimed");
    await call("meetings:finishNotes", { token: runnerToken, id, claim: claim.claim, title: "Budget sync", markdown: "## Decisions\n\nBudget stays at five thousand." });
    const push = await waitPush(from, (m) => m.data.meetingId === id, "the meeting's push", 30);
    assert.equal(push.data.kind, "meeting");
    assert.equal(push.title, "Meeting notes ready");
    return { body: push.body };
  });

  // --- E47: previews off ---------------------------------------------------------------------------------------------
  await step("E47_previewsOffHidesEverything", async () => {
    await launch({ permission: "granted", token: TOKEN }, "/settings/notifications");
    await until(() => p.visible('[aria-label="Show previews in notifications"]'), "the previews switch", 60);
    await p.tap('[aria-label="Show previews in notifications"]');
    await until(() => rows("petDevices").find((d) => d._id === device)?.notify?.previews === false, "previews off in Perry", 20);
    await p.shot("e47-previews-off");
    const chat = await newChat("Private chat title");
    let from = pushed.length;
    const asked = await ask(chat, "Should I email the secret proposal to Dana?");
    const question = await waitPush(from, (m) => m.data.questionId === asked.id, "the question's push");
    await call("dashboard:stopChat", { key: KEY, id: chat }).catch(() => {});
    from = pushed.length;
    const todo = await call<string>("todos:add", { key: KEY, title: "Renew the private passport", dueAt: Date.now() });
    await call("todos:remind", { id: todo });
    const reminder = await waitPush(from, (m) => m.data.todoId === todo, "the to-do's push", 30);
    for (const push of [question, reminder]) {
      assert.ok(!/proposal|Dana|passport|Private chat/.test(JSON.stringify(push)), `content with previews off: ${push.title} / ${push.body}`);
      assert.deepEqual(Object.keys(push.data).filter((k) => !/^(kind|\w+Id)$/.test(k)), [], "more than ids in data");
    }
    assert.deepEqual([question.title, question.body], ["Perry has a question", "Open Perry to answer it."]);
    assert.deepEqual([reminder.title, reminder.body], ["To-do due", "Open Perry to see it."]);
    await p.tap('[aria-label="Show previews in notifications"]');
    await until(() => rows("petDevices").find((d) => d._id === device)?.notify?.previews === true, "previews on again", 20);
    return { question: [question.title, question.body], reminder: [reminder.title, reminder.body] };
  });

  // --- E42: Expo says the phone is gone ------------------------------------------------------------------------------
  await step("E42_deviceNotRegisteredDeletesToken", async () => {
    goneAtSend.add(TOKEN);
    let from = pushed.length;
    let todo = await call<string>("todos:add", { key: KEY, title: "Gone at send", dueAt: Date.now() });
    await call("todos:remind", { id: todo });
    await waitPush(from, (m) => m.data.todoId === todo, "the push Expo refuses", 30);
    await until(() => tokensOf(device).length === 0, "the token deleted on DeviceNotRegistered in the ticket", 20);
    goneAtSend.delete(TOKEN);
    // The phone's next launch registers again.
    await launch({ permission: "granted", token: TOKEN });
    await until(() => tokensOf(device).length === 1, "registered again", 60);
    // Taken at sending, refused in the receipt Expo gives later.
    goneAtReceipt.add(TOKEN);
    from = pushed.length;
    todo = await call<string>("todos:add", { key: KEY, title: "Gone at receipt", dueAt: Date.now() });
    await call("todos:remind", { id: todo });
    await waitPush(from, (m) => m.data.todoId === todo, "the push Expo takes", 30);
    await until(() => tokensOf(device).length === 0, "the token deleted on DeviceNotRegistered in the receipt", 90);
    goneAtReceipt.delete(TOKEN);
    await launch({ permission: "granted", token: TOKEN });
    await until(() => tokensOf(device).length === 1, "registered again", 60);
    return { receiptAsks: receiptAsks.length };
  });

  // --- E44: storms ---------------------------------------------------------------------------------------------------
  /** A new approval in a chat of its own; its id. */
  const approval = async (word: string) => {
    const chat = await newChat(`Storm ${word}`);
    await call("dashboard:sendChat", { key: KEY, id: chat, text: `RUN echo ${word}` });
    let id = "";
    await until(async () => Boolean(id = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chat)?.id ?? ""), `the approval for ${word}`, 60);
    return { id, chat };
  };
  const clock = (offsetMinutes: number) => new Date(Date.now() + offsetMinutes * 60_000).toLocaleTimeString("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false });

  await step("E44_onePerItemQuietHoursDailyLimit", async () => {
    // One per item: the same item asked to be pushed again says nothing new.
    assert.ok(todoPush);
    const pushedTodo = todoPush.data.todoId;
    const already = pushesSince(0, (m) => m.data.todoId === pushedTodo).length;
    await call("notify:app", { kind: "todo", id: pushedTodo, askedAt: todoPush.at - 5_000 });
    await sleep(3_000);
    assert.equal(pushesSince(0, (m) => m.data.todoId === pushedTodo).length, already, "the same to-do pushed twice");

    // Quiet hours: held, then sent once they end.
    await call("installation:setManners", { setting: "quietHours", quietHours: { start: clock(-60), end: clock(60) } });
    let from = pushed.length;
    const quiet = await approval("apps-push-quiet");
    await noPush(from, (m) => m.data.approvalId === quiet.id, 8, "pushed in quiet hours");
    // A due to-do still goes, as a reminder does anywhere.
    const todo = await call<string>("todos:add", { key: KEY, title: "Due in quiet hours", dueAt: Date.now() });
    await call("todos:remind", { id: todo });
    await waitPush(from, (m) => m.data.todoId === todo, "the to-do in quiet hours", 30);
    await call("installation:setManners", { setting: "quietHours" });
    const afterQuiet = await waitPush(from, (m) => m.data.approvalId === quiet.id, "the held approval once quiet hours end", 90);
    await call("approvals:decide", { key: KEY, id: quiet.id, approved: false });

    // The day's limit: past it, held; lifted, sent.
    await call("installation:setManners", { setting: "dailyLimit", dailyLimit: 1 });
    from = pushed.length;
    const limited = await approval("apps-push-limit");
    await noPush(from, (m) => m.data.approvalId === limited.id, 8, "pushed past the daily limit");
    await call("installation:setManners", { setting: "dailyLimit" });
    await waitPush(from, (m) => m.data.approvalId === limited.id, "the held approval once the limit is lifted", 90);
    await call("approvals:decide", { key: KEY, id: limited.id, approved: false });
    // Each item once, whatever waited.
    assert.equal(pushesSince(0, (m) => m.data.approvalId === quiet.id).length, 1);
    assert.equal(pushesSince(0, (m) => m.data.approvalId === limited.id).length, 1);
    return { heldThenSent: afterQuiet.title };
  });

  // --- E46: expired ---------------------------------------------------------------------------------------------------
  await step("E46_expiredNotificationReplaced", async () => {
    let from = pushed.length;
    const asked = await approval("apps-push-expire");
    const push = await waitPush(from, (m) => m.data.approvalId === asked.id, "the approval's push");
    // In the phone's notification list while the app is closed; then it runs out unanswered.
    await p.js(`(() => { window.__perryPhone.presented = [{ id: "expiring", data: ${JSON.stringify(push.data)} }]; return true; })()`);
    // The app has it among those waiting, as it would through the ten minutes before it runs out.
    await until(() => calls.some((c) => c.path === "approvals:pending" && c.at >= push.at && c.answer?.includes(asked.id)), "the approval among the phone's pending ones", 30);
    from = pushed.length;
    sql(`UPDATE "doc_approvals" SET doc = json_set(doc, '$.createdAt', ?) WHERE _id = ?`, [Date.now() - 11 * 60_000, asked.id]);
    await call("approvals:expireUnanswered", { id: asked.id });
    await until(() => rows("approvals").find((a) => a._id === asked.id)?.status === "expired", "the approval expired", 20);
    const replaced = await waitPush(from, (m) => m.data.approvalId === asked.id, "the expired notice", 30);
    assert.equal(replaced.collapseId, push.collapseId, "not replacing the notification");
    assert.equal(replaced.title, "Approval expired");
    assert.equal(replaced.categoryId, undefined, "Approve and Deny still on it");
    assert.equal(replaced.interruptionLevel, "passive");
    // The app, open, takes it out of the notification list.
    await until(async () => (await p.js(`window.__perryPhone.presented.length`)) === 0, "the notification dismissed by the app", 30);
    await tap(push.data);
    await onScreen("That approval expired: nobody answered in time, so it was declined.");
    await p.shot("e46-expired");
    return { replacedWith: [replaced.title, replaced.body] };
  });

  // --- E40: refused ---------------------------------------------------------------------------------------------------
  await step("E40_refusedBannerNeedsYouStillWorks", async () => {
    await launch({ permission: "denied", token: TOKEN }, "/needs-you");
    await onScreen("Notifications are off for Perry", 60);
    await onScreen("Open phone settings");
    // A token Perry still held would stand in for Telegram, for pushes the phone never shows.
    await until(() => tokensOf(device).length === 0, "the token unregistered", 30);
    const from = pushed.length;
    const asked = await approval("apps-push-refused");
    await onScreen("echo apps-push-refused", 40);
    await p.shot("e40-refused-banner");
    assert.equal(pushesSince(from).length, 0, "pushed to a phone that refused");
    await call("approvals:decide", { key: KEY, id: asked.id, approved: false });
    // Not asked yet: the offer, and turning it on registers.
    await launch({ permission: "undetermined", token: TOKEN }, "/needs-you");
    await onScreen("Turn on notifications", 60);
    await p.tapText("Turn on notifications");
    await until(() => tokensOf(device).length === 1, "registered once allowed", 30);
    return { banner: "Notifications are off for Perry. Turn them on in this phone's settings to hear when Perry needs you." };
  });

  // --- E43: a build that can't have push ------------------------------------------------------------------------------
  await step("E43_noPushBuildSaysWhy", async () => {
    // No token to give, as an iPhone build made with PERRY_IOS_PUSH=off: no permission asked, Settings says why.
    await launch({ permission: "undetermined" }, "/needs-you");
    await until(async () => /Nothing needs you|Needs you|Working|Up next|Done today/.test(await p.text()), "the Board", 60);
    await sleep(2_000);
    assert.doesNotMatch(await p.text(), /Turn on notifications/);
    await until(() => tokensOf(device).length === 0, "no token kept", 30);
    await p.send("Page.navigate", { url: `${ORIGIN}/settings/notifications` });
    await onScreen("can't receive them", 60);
    await onScreen("The Board still works.");
    await p.shot("e43-settings-why");
    const said = (await p.text()).match(/This build[^\n]*/)?.[0];
    await launch({ permission: "granted", token: TOKEN });
    await until(() => tokensOf(device).length === 1, "registered again", 60);
    return { settings: said };
  });

  // --- C11: push replaces Telegram unless both are chosen -------------------------------------------------------------
  await step("C11_pushReplacesTelegramUnlessBoth", async () => {
    // Escalated to Telegram after its two minutes, as when the owner is away: replaced by push.
    let sentBefore = telegramSent.length;
    const alone = await approval("apps-push-escalate-alone");
    await call("approvals:escalate", { id: alone.id, late: true });
    await sleep(3_000);
    assert.ok(!telegramSent.slice(sentBefore).some((m) => m.text.includes("apps-push-escalate-alone")), "escalated to Telegram with push working");
    await call("approvals:decide", { key: KEY, id: alone.id, approved: false });
    // "Telegram and WhatsApp too".
    await launch({ permission: "granted", token: TOKEN }, "/settings/notifications");
    await until(() => p.visible('[aria-label="Telegram and WhatsApp too"]'), "the both switch", 60);
    await p.tap('[aria-label="Telegram and WhatsApp too"]');
    await until(() => rows("petDevices").find((d) => d._id === device)?.notify?.alsoChannels === true, "both on in Perry", 20);
    sentBefore = telegramSent.length;
    let from = pushed.length;
    const both = await approval("apps-push-escalate-both");
    await call("approvals:escalate", { id: both.id, late: true });
    await until(() => telegramSent.slice(sentBefore).some((m) => m.text.includes("apps-push-escalate-both")), "the approval on Telegram too", 20);
    await waitPush(from, (m) => m.data.approvalId === both.id, "and pushed", 30);
    await call("approvals:decide", { key: KEY, id: both.id, approved: false });
    from = pushed.length;
    const todo = await call<string>("todos:add", { key: KEY, title: "Both places reminder", dueAt: Date.now() });
    await call("todos:remind", { id: todo });
    await waitPush(from, (m) => m.data.todoId === todo, "the to-do pushed", 30);
    await until(() => telegramSent.slice(sentBefore).some((m) => m.text.includes("Both places reminder")), "the reminder on Telegram too", 20);
    await p.tap('[aria-label="Telegram and WhatsApp too"]');
    await until(() => rows("petDevices").find((d) => d._id === device)?.notify?.alsoChannels === false, "both off again", 20);
    await p.send("Page.navigate", { url: `${ORIGIN}/` });
    return { telegram: telegramSent.slice(sentBefore).map((m) => m.text.split("\n")[0].slice(0, 80)) };
  });

  // --- E48: at the desk -----------------------------------------------------------------------------------------------
  await step("E48_quietWhileAtTheDesk", async () => {
    if (!deskKey) deskKey = (await pairDevice("desktop", "Desk")).key;
    // The desktop app's window is the dashboard, signed in as the desktop device: it says the owner is there.
    const desk = setInterval(() => { void deviceCall(deskKey, "push:active").catch(() => {}); }, 30_000);
    try {
      await deviceCall(deskKey, "push:active");
      const from = pushed.length;
      // A slow reply finished while at the desk is never pushed: it is read there.
      const slow = await newChat("Desk slow chat");
      await call("dashboard:sendChat", { key: KEY, id: slow, text: "QUIET 25" });
      await until(() => app.turnsOf(slow).some((t) => t.status === "done"), "the slow reply at the desk", 90);
      await sleep(10_000);
      assert.equal(pushesSince(from, (m) => m.data.chatId === slow && m.data.kind === "reply").length, 0, "the slow reply pushed while at the desk");
      // The fake Grok runs one turn at a time, so the approval and the question wait in one turn.
      const started = Date.now();
      const asked = await approval("apps-push-desk");
      const turn = rows("approvals").find((a) => a._id === asked.id)?.turnId as string;
      const question = await call<string>("questions:request", { token: runnerToken, turnId: turn, nativeId: `q-desk-${Date.now()}`, questions: [{ id: "q1", header: "Desk", question: "Ship it while you are at your desk?", options: [{ label: "Yes", description: "Ship" }, { label: "No", description: "Wait" }] }] });
      // Two minutes on, the approval escalates to the phone though the owner is still at the desk.
      const approvalAt = await waitPush(from, (m) => m.data.approvalId === asked.id, "the approval after its two minutes", 200);
      const waited = Math.round((approvalAt.at - started) / 1000);
      assert.ok(waited >= 110, `the approval pushed after ${waited}s at the desk`);
      assert.equal(pushesSince(from, (m) => m.data.questionId === question).length, 0, "the question pushed while at the desk");
      clearInterval(desk);
      // Left the desk: the question that still waits goes to the phone.
      const left = Date.now();
      const questionAt = await waitPush(from, (m) => m.data.questionId === question, "the question once the desk is left", 260);
      await call("approvals:decide", { key: KEY, id: asked.id, approved: false }).catch(() => {});
      assert.equal(pushesSince(from, (m) => m.data.chatId === slow && m.data.kind === "reply").length, 0, "the slow reply pushed later");
      return { approvalAfterSeconds: waited, questionAfterLeavingSeconds: Math.round((questionAt.at - left) / 1000) };
    } finally {
      clearInterval(desk);
    }
  });

  await step("noUncaughtPageErrors", async () => {
    assert.deepEqual(p.pageErrors, []);
  });
} catch (error) {
  check("ranToTheEnd", false, String(error instanceof Error ? error.stack : error));
  if (phone) notes.failedAt = await phone.diagnose().catch(() => null);
} finally {
  notes.pushes = pushed.map((m) => ({ kind: m.data.kind, title: m.title, body: m.body, category: m.categoryId, collapse: m.collapseId.replace(/-.*/, "-…") }));
  notes.telegram = telegramSent.map((m) => `${m.method}: ${m.text.split("\n")[0].slice(0, 80)}`);
  await (phone as Phone | null)?.close();
  for (const server of [proxy, expo, telegram]) { server.closeAllConnections(); server.close(); }
  rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const passed = await app.finish({ platform: process.platform, expo: "stand-in on loopback" });
  process.exit(passed ? 0 : 1);
}
