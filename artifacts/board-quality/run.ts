/**
 * The Board's quality against one throwaway Perry, seeded with the shapes of a long-used one (synthetic text only):
 * one chat with many turns, 90 finished items, run-together text written through the real tool path, approvals that
 * expired twice, results waiting for review, failures with and without a reason, Perry's own upkeep, 80 failed
 * deliveries and goals that never moved. See README.md for each check.
 *   bun artifacts/board-quality/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as forward, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";
import { gluedWords } from "../../convex/lib/plain";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "board-quality"));
mkdirSync(OUT, { recursive: true });
const WEB = resolve(webExport(REPO, join(OUT, "web")));
const own = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4").map((a) => a!.address);
if (!own.length) throw new Error("No network address besides loopback for the phone's origin.");

// The fake Grok agent: it calls Perry's tools with the arguments a message names (TOOL <name> <json>).
const world = mkdtempSync(join(tmpdir(), "board-quality-"));
const home = join(world, "home"), bin = join(world, "bin"), acp = join(world, "acp");
for (const dir of [home, bin, acp]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "board", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_HOST: "0.0.0.0", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "",
    GOOGLE_API_KEY: "", GROQ_API_KEY: "", PERRY_EXPO_PUSH_URL: "http://127.0.0.1:9",
  },
});
const { BASE, KEY, check, until, notes, rows, sql } = app;
const PORT = Number(new URL(BASE).port);
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
// A Perry that fails to start is still stopped, and its temp home removed.
try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("dashboard:skipOnboarding", { key: KEY });
} catch (error) {
  await app.finish().catch(() => false); // the startup error below is the one worth seeing
  rmSync(world, { recursive: true, force: true });
  throw error;
}

// The phone's origin: this computer's network address at Perry's port, serving the app's web export and passing /api on.
const ORIGIN = `http://${own[0]}:${PORT}`;
const proxy: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/api/")) { serveExport(WEB, url.pathname, res); return; }
  const onward = forward({ host: "127.0.0.1", port: PORT, path: req.url, method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => { res.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(res); });
  onward.on("error", () => { try { res.writeHead(502); res.end(); } catch { res.destroy(); } });
  res.on("close", () => onward.destroy());
  req.pipe(onward);
});
await new Promise<void>((done, fail) => { proxy.once("error", fail); proxy.listen(PORT, own[0], () => done()); })
  .catch(async (error) => { await app.finish().catch(() => false); rmSync(world, { recursive: true, force: true }); throw error; });
let phone: Phone | null = null;
async function step(name: string, run: () => Promise<unknown>) {
  try { check(name, true, await run()); } catch (error) {
    check(name, false, { error: String((error as Error).stack ?? error).slice(0, 1500) });
    if (phone) { notes[`${name}:page`] = await phone.diagnose().catch(() => null); await phone.shot(`failed-${name}`).catch(() => {}); }
  }
}

// --- Seeding: documents as Perry keeps them (server/db.ts: _ids, doc_<table>) --------------------------------------
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const newId = () => Array.from({ length: 26 }, () => ALPHABET[Math.floor(Math.random() * 32)]).join("");
const statements: Array<[string, Array<string | number>]> = [];
function put(table: string, doc: Record<string, unknown>, id = newId()): string {
  const fields = Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined));
  statements.push(["INSERT INTO _ids (id, tbl) VALUES (?, ?)", [id, table]]);
  statements.push([`INSERT INTO "doc_${table}" (_id, _creationTime, doc) VALUES (?, ?, ?)`, [id, Number(doc.createdAt ?? doc.startedAt ?? Date.now()) + Math.random(), JSON.stringify(fields)]]);
  return id;
}
function flush() {
  // One process for every insert: hundreds of rows in a transaction.
  const script = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("PRAGMA busy_timeout = 5000"); db.exec("BEGIN");
for (const [s, p] of JSON.parse(require("node:fs").readFileSync(0, "utf8"))) db.prepare(s).run(...p); db.exec("COMMIT");`;
  const ran = spawnSync("node", ["-e", script, join(app.home, "perry.sqlite")], { input: JSON.stringify(statements.splice(0)), encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`seed: ${ran.stderr}`);
}

const HOUR = 3_600_000, DAY = 24 * HOUR, now = Date.now();
const chat = (title: string, at: number, taskId?: string) => put("conversations", { externalId: `web:${newId()}`, threadId: `thread-${newId()}`, channel: "web", title, lastMessageAt: at, createdAt: at, taskId });
const run = (conversationId: string, prompt: string, at: number, status: "ok" | "error" = "ok") =>
  put("runs", { conversationId, prompt, status, startedAt: at, finishedAt: at + 40_000, summary: status === "ok" ? `Done: ${prompt.slice(0, 40)}` : undefined });
// Every task has its brief (`prompt` is required by the schema); a fixture that names none gets one from its title.
const task = (doc: Record<string, unknown>, id = newId()) => put("tasks", { plan: [], prompt: `${String(doc.title)}.`, createdAt: now - DAY, updatedAt: now - DAY, ...doc }, id);
/** A task that runs in a chat of its own, as Perry starts one. */
const ownChat = (title: string, at: number) => { const id = newId(); return { id, chat: chat(title, at, id) }; };

const seeded: Record<string, unknown> = {};
await step("seedTheBoard", async () => {
  await until(async () => sql<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'doc_tasks'`)[0]?.n === 1, "Perry's tables", 60);
  // One chat, 22 turns: the board lists it once.
  const busy = chat("Plan the launch video", now - 3 * HOUR);
  for (let i = 0; i < 22; i++) run(busy, `Turn ${i + 1}: adjust the launch video pacing`, now - (22 - i) * 10 * 60_000);
  // A chat the owner settled two hours ago: it leaves the board.
  const settledAt = now - 2 * HOUR;
  seeded.settled = put("conversations", { externalId: `web:${newId()}`, threadId: `thread-${newId()}`, channel: "web", title: "Book the venue", lastMessageAt: settledAt - 60_000, createdAt: settledAt - DAY, settledAt, settledBy: { by: "owner" } });
  run(seeded.settled as string, "Book the venue for the launch", settledAt - 120_000);
  // 55 finished chats over the last 12 days (two turns each), and one whose turn failed without a reason.
  for (let i = 0; i < 55; i++) {
    const at = now - (i % 12) * DAY - (i + 1) * 60_000;
    const id = chat(`Finished chat ${i + 1}`, at);
    run(id, `First question for chat ${i + 1}`, at - 600_000);
    run(id, `Follow-up for chat ${i + 1}`, at);
  }
  const broken = chat("Look up the venue hours", now - 5 * HOUR);
  run(broken, "When does the venue open on Saturday?", now - 5 * HOUR, "error");
  // 30 finished tasks (the board keeps the latest 30 that are over).
  for (let i = 0; i < 30; i++) task({ title: `Finished task ${i + 1}`, prompt: `Do finished task ${i + 1}.`, status: "done", result: `Finished task ${i + 1} is done.`, createdAt: now - (i % 11) * DAY - DAY / 2, updatedAt: now - (i % 11) * DAY - i * 60_000 });
  // Questions written as status reports: ids, paths, JSON and tool names, four days old.
  const reel = chat("Publish the demo reel", now - 4 * DAY);
  seeded.question = task({
    title: "Publish the demo reel", origin: reel, status: "blocked", decision: { version: "q1version", dueAt: now - 4 * DAY, attempts: 0 },
    question: "Rendered k57abcdefghij1234567890xyzq to /tmp/reel/v6-final.mp4 with {\"fps\":30,\"codec\":\"h264\"} via GOOGLEDRIVE_UPLOAD_FILE. Should I publish the 70-second cut to both channels? Captions were checked against the script.",
    prompt: "Publish the demo reel once it is checked.", createdAt: now - 5 * DAY, updatedAt: now - 4 * DAY,
  });
  task({
    title: "Pick the thumbnail", origin: reel, status: "blocked", decision: { version: "q2version", dueAt: now - DAY, attempts: 0 },
    question: "Three thumbnails are in /tmp/thumbs (a.png, b.png, c.png). Which one should lead, the close-up, the wide shot or the title card?",
    prompt: "Pick a thumbnail for the reel.", createdAt: now - 2 * DAY, updatedAt: now - 2 * DAY,
  });
  // A title in agent shorthand, started from the owner's own words in a chat.
  const builders = chat("Video builders", now - 2 * DAY);
  const asked = run(builders, "Tell the three video builders to match the reference quality", now - 2 * DAY);
  seeded.jargon = task({ title: "Mac: pass reference-quality steer to d5, d6, d7 builders", origin: builders, originRunId: asked, status: "done", result: "Told all three.", createdAt: now - 2 * DAY + 1000, updatedAt: now - 2 * DAY + 5000 });
  // Results waiting for review, and work that is really held up.
  for (let i = 0; i < 3; i++) {
    const at = now - (i + 1) * DAY;
    const mine = ownChat(`Draft the newsletter ${i + 1}`, at);
    const done = run(mine.chat, `Draft newsletter ${i + 1}`, at);
    task({ title: `Draft newsletter ${i + 1}`, conversationId: mine.chat, status: "blocked", result: `Newsletter ${i + 1} draft is saved.`, completion: { version: `review${i}`, turnId: newId(), runId: done, createdAt: at }, createdAt: at - HOUR, updatedAt: at }, mine.id);
  }
  task({ title: "Wait for the printer quote", status: "queued", waiting: { until: now + DAY, why: "The engine's plan resets tomorrow." }, prompt: "Ask for the printer quote." });
  // Failures, with a reason and without.
  const archive = ownChat("Compress the archive", now - 6 * HOUR);
  task({ title: "Compress the archive", conversationId: archive.chat, status: "failed", error: "Error: disk is full (needed 4 GB, 1 GB free)\n    at compress (zip.js:10:5)", turns: 2, createdAt: now - 7 * HOUR, updatedAt: now - 6 * HOUR }, archive.id);
  for (const hours of [8, 7]) {
    const receipts = ownChat("Sort the receipts", now - hours * HOUR);
    task({ title: "Sort the receipts", conversationId: receipts.chat, status: "failed", turns: 1, createdAt: now - (hours + 1) * HOUR, updatedAt: now - hours * HOUR }, receipts.id);
  }
  // Perry's own upkeep: its schedules, and an idea of its own with no goal behind it.
  for (const [name, builtin, error] of [["Heartbeat", "heartbeat", "The engine refused the request."], ["Daily summary", "daily-summary", "Timed out after 10 minutes."], ["Memory consolidation", "consolidate", undefined], ["Brain review", "brain-review", undefined]] as const) {
    put("jobs", { name, builtin, prompt: `${name}.`, enabled: true, schedule: "0 8 * * *", nextRunAt: now + 12 * HOUR, createdAt: now - 20 * DAY, lastRunAt: now - 3 * HOUR, ...(error ? { lastError: error } : { lastResult: "All fine." }) });
  }
  task({ title: "Audit heartbeat follow-through reliability", status: "failed", error: "No sources were readable.", initiative: { key: "heartbeat-follow-through", reason: "Check Perry's own follow-through.", sources: ["heartbeat"], startedBy: newId(), attempts: [now - DAY], nextCheckAt: now + DAY }, createdAt: now - DAY, updatedAt: now - DAY + HOUR });
  // The owner's own schedule that failed, and five that ran fine.
  put("jobs", { name: "Weekly invoice check", prompt: "Check invoices.", enabled: true, schedule: "0 9 * * 1", nextRunAt: now + 2 * DAY, createdAt: now - 30 * DAY, lastRunAt: now - 2 * HOUR, lastError: "The mailbox password was changed." });
  for (let i = 0; i < 5; i++) put("jobs", { name: `Morning digest ${i + 1}`, prompt: "Digest.", enabled: true, schedule: "0 7 * * *", nextRunAt: now + 10 * HOUR, createdAt: now - 20 * DAY, lastRunAt: now - (i + 1) * DAY, lastResult: "Sent." });
  // 80 uncertain runs of the server's scheduler, and four notifications that failed the same way today.
  for (let i = 0; i < 80; i++) put("scheduledFailures", { scheduleId: `schedule-${i}`, functionName: "jobs:run", state: "uncertain", createdAt: now - i * 15 * 60_000 });
  for (let i = 0; i < 4; i++) {
    const id = newId();
    put("sent", { from: "other", text: `Reminder ${i + 1}`, channel: "whatsapp", createdAt: now - (i + 1) * 60_000, deliveryState: "failed", deliveryError: "The messaging account is no longer paired.", batchId: id }, id);
  }
  // Goals that never moved.
  for (const title of ["Make the studio profitable", "Ship the 2027 course"]) {
    put("goals", { title, status: "active", milestones: Array.from({ length: 8 }, (_, i) => ({ title: `${title}: milestone ${i + 1}`, done: false })), createdAt: now - 14 * DAY, updatedAt: now - 13 * DAY });
  }
  // Two approvals for the same request that both expired in the owner's chat.
  const docs = chat("Update the pricing doc", now - 3 * DAY);
  seeded.docsChat = docs;
  const runner = put("runners", { name: "e2e-stand-in", token: newId(), autoApprove: false, revoked: true, createdAt: now });
  seeded.expired = [0, 1].map((i) => put("approvals", {
    runnerId: runner, kind: "tool", title: "Run GOOGLESUPER_UPDATE_EXISTING_DOCUMENT", detail: JSON.stringify({ accountId: "ca_e2e123", arguments: { document_id: "1abcDEFghiJKLmno", edit_docs: [{ text: "New price" }] } }),
    status: "expired", conversationId: docs, createdAt: now - (3 - i) * DAY,
  }));
  flush();
  for (const id of seeded.expired as string[]) await call("taskDecisions:expiredApproval", { id });
  const rechecks = rows("tasks").filter((row) => row.origin === docs && row.expiredApprovalId);
  assert.equal(rechecks.length, 1, `an expired approval asked again made ${rechecks.length} items`);
  assert.match(String(rechecks[0].question), /^Perry wanted to update a Google Doc, but the approval expired: ask again\?/);
  return { rechecks: rechecks.length, question: String(rechecks[0].question).split("\n")[0] };
});

// --- Run-together text through the real tool path ----------------------------------------------------------------
const GLUED = "FinishedDemo42.5sreel uploaded31clips tothe@example.test inbox k57abcdefghij1234567890xyzq/version m9x8c7v6b5n4m3l2k1j0h9g8f7,processingdone,in_review. NOTliveonYouTubeorVimeo. Owner mustsignin viaBrowserpanel(Pause&takeover,thenResume) andthenconfirm thepublishing step forthe channel.";
const SPACED = "Should I publish the demo reel to the channel now?\n\nI uploaded 31 clips to the shared inbox and processing is done. It is not live yet: sign in through the Browser panel (Pause and take over, then Resume) to confirm the publishing step.";
await step("gluedTextIsRefusedAtTheToolAndNeverStored", async () => {
  const chatId = await call<string>("dashboard:createChat", { key: KEY });
  const id = task({ title: "Publish the demo reel to the channel", origin: chatId, status: "running", prompt: "Publish the demo reel.", createdAt: now, updatedAt: now });
  flush();
  const send = async (text: string) => { await app.exchange(chatId, text, 180); };
  await send(`TOOL finish_task ${JSON.stringify({ taskId: id, outcome: "blocked", summary: GLUED })}`);
  await send(`TOOL start_task ${JSON.stringify({ title: "Publish reel", prompt: GLUED })}`);
  const log = app.fakeLog(acp).filter((line) => line.tool === "finish_task" || line.tool === "start_task");
  const refused = log.filter((line) => /Not saved: .* run together/.test(String(line.answer)));
  assert.equal(refused.length, 2, `the tools took run-together text: ${JSON.stringify(log.map((line) => String(line.answer).slice(0, 160)))}`);
  const stored = rows("tasks").find((row) => row._id === id)!;
  assert.equal(stored.status, "running", "the glued question was stored");
  assert.ok(!rows("tasks").some((row) => row.prompt === GLUED), "the glued prompt became a task");
  await send(`TOOL finish_task ${JSON.stringify({ taskId: id, outcome: "blocked", summary: SPACED })}`);
  await until(() => rows("tasks").find((row) => row._id === id)?.question === SPACED, "the rewritten question saved", 30);
  seeded.toolQuestion = id;
  // Nothing Perry keeps for the owner reads as words run together.
  const glued = rows("tasks").flatMap((row) => [row.title, row.prompt, row.question, row.result].filter((text): text is string => typeof text === "string" && gluedWords(text).length > 0));
  assert.deepEqual(glued, [], "stored text with words run together");
  return { refused: refused.map((line) => String(line.answer).slice(0, 200)), storedQuestion: SPACED.split("\n")[0] };
});

// --- The board's data ------------------------------------------------------------------------------------------------
type Thread = { id: string; kind: string; title: string; status: string; label: string; chatId?: string; system?: true; fix?: { reason: string; action: string }; need?: { question: string }; progress?: { idleDays?: number; next?: string }; agentTitle?: string };
type View = { threads: Thread[]; waiting: Array<{ id: string; need: { question: string }; count?: number; thread?: string }> };
let board: View = { threads: [], waiting: [] };
await step("boardDataHasOneItemPerChat", async () => {
  board = await call<View>("board:get", { key: KEY });
  const chats = board.threads.filter((thread) => thread.kind === "chat");
  const ids = chats.map((thread) => thread.chatId);
  assert.equal(new Set(ids).size, ids.length, "a chat listed more than once");
  assert.equal(chats.filter((thread) => thread.title === "Plan the launch video").length, 1);
  assert.ok(!ids.includes(seeded.settled as never), "a settled chat is still on the board");
  const jargon = board.threads.find((thread) => thread.id === `task:${seeded.jargon}`)!;
  assert.equal(jargon.title, "Tell the three video builders to match the reference quality");
  return { chats: chats.length, threads: board.threads.length, done: board.threads.filter((thread) => thread.status === "done" && !thread.system).length };
});

// --- The dashboard, in Chrome ----------------------------------------------------------------------------------------
const SLUG = /\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/, ID = /\b(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{16,}\b/, JSONISH = /[{}]|"\w+":/, PATH = /(?:^|\s)(?:~|\.{0,2})\/\w+\//;
const leaks = (text: string) => [SLUG, ID, JSONISH, PATH].filter((pattern) => pattern.test(text)).map(String);
try {
  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until, secure: ORIGIN });
  const p = phone;
  const desktop = () => p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const narrow = () => p.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const theme = (value: "light" | "dark") => p.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  const nav = (path: string) => p.send("Page.navigate", { url: `${BASE}${path}` });
  const card = (status: string) => `[data-kanban-column="${status}"] [data-card]`;
  const cards = (status: string) => p.js(`[...document.querySelectorAll(${p.sel(card(status))})].map(c => ({ id: c.dataset.card, text: c.innerText, line: c.querySelector("[data-line]")?.innerText ?? "", question: c.querySelector("[data-need-question]")?.innerText ?? "", actions: c.querySelectorAll("[data-quick-actions] button, [data-quick-actions] a").length }))`) as Promise<Array<{ id: string; text: string; line: string; question: string; actions: number }>>;

  await desktop();
  await p.send("Page.navigate", { url: `${BASE}/` });
  await until(async () => (await p.js(`fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: ${JSON.stringify(KEY)} }) }).then(r => r.ok)`)) === true, "a dashboard session", 30);
  await step("theBoardOpens", async () => {
    await p.send("Page.navigate", { url: `${BASE}/board` });
    await until(async () => await p.visible("[data-kanban]") && await p.js(`!document.querySelector('[data-kanban] [role="status"]')`) === true, "the Board", 90);
    await sleep(1500);
  });

  await step("doneIsFoldedAway", async () => {
    assert.equal(await p.count(card("done")), 0, "finished cards showing before Done is opened");
    const count = Number(await p.js(`document.querySelector('[data-kanban-column="done"] [data-done-count]')?.innerText`));
    assert.ok(count >= 60, `Done holds ${count}`);
    await p.tap('[data-done-toggle]');
    await until(async () => (await p.count(card("done"))) > 0, "Done opened", 10);
    const recent = await p.count(card("done"));
    for (let page = 0; page < 5 && await p.visible('[aria-label="Show more Done"]'); page++) { await p.tap('[aria-label="Show more Done"]'); await sleep(200); }
    assert.ok(await p.visible('[data-kanban-column="done"] [data-show-older]'), "no Show older after the last few days' cards");
    await p.tap('[aria-label="Done options"]');
    await until(() => p.visible("[data-done-fold]"), "Done's menu", 10);
    await p.tap("[data-done-fold]");
    await until(async () => (await p.count(card("done"))) === 0, "Done folded again", 10);
    return { done: count, recentShownWhenOpened: recent };
  });

  await step("needsYouIsAQuestionWithButtons", async () => {
    const waiting = await cards("waiting");
    assert.ok(waiting.length >= 4, `only ${waiting.length} items need the owner`);
    const bad = waiting.filter((item) => !item.question || item.actions < 1 || leaks(item.text).length || (item.question.match(/[.?!](\s|$)/g) ?? []).length > 1);
    assert.deepEqual(bad, [], "a Needs you card that is not one plain question with buttons");
    const publish = waiting.find((item) => item.id === `task:${seeded.question}`)!;
    assert.equal(publish.question, "Should I publish the 70-second cut to both channels?");
    const ages = await p.js(`[...document.querySelectorAll("[data-card]")].map((card) => ({ id: card.dataset.card, title: card.querySelector('[data-age="long"]')?.title }))`) as Array<{ id: string; title?: string }>;
    assert.equal(ages.find((item) => item.id === publish.id)?.title, "Waiting 4 days");
    const again = waiting.filter((item) => /update a Google Doc/.test(item.question));
    assert.equal(again.length, 1, "the expired approval shows more than once");
    return { cards: waiting.map((item) => ({ question: item.question, actions: item.actions })) };
  });

  await step("resultsReadyHaveTheirOwnColumn", async () => {
    const review = await cards("review");
    assert.equal(review.filter((item) => /Draft newsletter/.test(item.text)).length, 3);
    assert.ok(review.every((item) => /Accept/.test(item.text) && /Ask for changes/.test(item.text)), "no Accept / Ask for changes");
    const held = await cards("blocked");
    assert.ok(!held.some((item) => /Draft newsletter/.test(item.text)), "a result ready sits in Held up");
    return { review: review.length, heldUp: held.map((item) => item.line) };
  });

  await step("everyFailureSaysWhyAndWhatNext", async () => {
    const failed = await cards("failed");
    assert.ok(failed.length >= 3, `${failed.length} failures`);
    const bad = failed.filter((item) => !item.line.trim() || item.actions < 1);
    assert.deepEqual(bad, [], "a failure with no reason or no next step");
    assert.ok(failed.some((item) => /disk is full/i.test(item.line) && !/at compress/.test(item.text)));
    assert.equal(failed.filter((item) => /Sort the receipts/.test(item.text)).length, 2);
    return { failed: failed.map((item) => item.line) };
  });

  await step("perrysUpkeepIsOffTheBoard", async () => {
    const text = await p.js(`document.querySelector("[data-kanban]").innerText`) as string;
    for (const name of ["Heartbeat", "Daily summary", "Memory consolidation", "Brain review", "Audit heartbeat follow-through reliability", "Scheduled work"]) assert.ok(!text.includes(name), `${name} is on the board`);
    const health = Number(await p.js(`document.querySelector("[data-health]")?.dataset.health`));
    assert.equal(health, 4, `the upkeep line counts ${health}`);
    return { healthLine: await p.js(`document.querySelector("[data-health]").innerText`) };
  });

  await step("goalsShowProgressAndANudge", async () => {
    const goals = (await cards("working")).filter((item) => /Make the studio profitable|Ship the 2027 course/.test(item.text));
    assert.equal(goals.length, 2);
    assert.ok(goals.every((item) => /0 of 8/.test(item.text) && /Next: /.test(item.text) && /Archive/.test(item.text)), "a goal without progress, its next step or Archive");
    await nav(`/board?thread=${encodeURIComponent(goals[0].id)}`);
    await until(async () => /No progress in 1[23] days/.test(await p.js(`document.querySelector("[data-pane]")?.innerText ?? ""`) as string), "the opened goal's nudge", 20);
    await nav("/board");
    await until(async () => await p.visible("[data-kanban]") && await p.visible('nav[aria-label="Board views"] a span'), "back on the Board, with its Updates badge", 30);
    return { goals: goals.map((item) => item.text.split("\n").slice(0, 4).join(" · ")) };
  });

  await step("updatesBadgeCountsOnlyWhatNeedsTheOwner", async () => {
    // Expected from the seed: the four failed notifications (one line), the receipts task failing twice (one line),
    // the archive task, and the owner's failed schedule. Perry's upkeep and its scheduler are not counted.
    const badge = Number(await p.js(`[...document.querySelectorAll('nav[aria-label="Board views"] a')].find(a => a.innerText.startsWith("Updates"))?.querySelector("span")?.innerText ?? "0"`));
    assert.equal(badge, 4, `the Updates badge says ${badge}`);
    await nav("/board?tab=updates");
    await until(async () => (await p.count("[data-update-row]")) > 0, "Updates", 30);
    const updates = await p.js(`[...document.querySelectorAll("[data-update-row]")].map(r => ({ text: r.innerText, count: Number(r.dataset.count) }))`) as Array<{ text: string; count: number }>;
    assert.ok(!updates.some((row) => /Scheduled work/.test(row.text)), "the scheduler's runs are in Updates");
    assert.ok(updates.some((row) => row.count === 4 && /notification failed/.test(row.text)), "the failed notifications are not one line");
    assert.ok(updates.length <= 6, `${updates.length} update lines`);
    await p.shot("updates-desktop-light");
    return { badge, lines: updates.map((row) => row.text.split("\n")[0]) };
  });

  await step("screenshotsLightDarkDesktopPhone", async () => {
    for (const mode of ["light", "dark"] as const) {
      await theme(mode);
      await desktop();
      await nav("/board");
      await until(() => p.visible("[data-kanban]"), "the Board", 30);
      await sleep(1200);
      await p.shot(`board-desktop-${mode}`);
      await narrow();
      await sleep(800);
      const overflow = await p.js(`document.documentElement.scrollWidth - window.innerWidth`) as number;
      assert.ok(overflow <= 1, `the phone-width board scrolls sideways by ${overflow}px`);
      await p.shot(`board-phone-${mode}`);
      await nav(`/board?thread=${encodeURIComponent(`task:${seeded.question}`)}`);
      await until(() => p.visible("[data-pane] [data-need-question]"), "the question's pane", 30);
      await sleep(600);
      await p.shot(`question-pane-phone-${mode}`);
    }
    await theme("light");
    return { shots: ["board-desktop-light", "board-desktop-dark", "board-phone-light", "board-phone-dark", "question-pane-phone-light", "question-pane-phone-dark", "updates-desktop-light"] };
  });

  // --- The phone app's Board, on the same Perry: its Needs you lane, and a question's sheet ---------------------------
  await step("phoneBoardAsksPlainQuestions", async () => {
    await p.send("Emulation.clearDeviceMetricsOverride");
    await narrow();
    await p.send("Page.navigate", { url: ORIGIN });
    await until(() => p.visible('input[aria-label="Pairing code"]'), "the phone's pair screen", 60);
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    await p.type('input[aria-label="Pairing code"]', code);
    await p.type(`input[aria-label="Perry's address"]`, ORIGIN);
    await p.tapText("Pair");
    await until(() => p.visible('[aria-label="New chat"]'), "the phone's chat list", 60);
    await p.send("Page.navigate", { url: `${ORIGIN}/board` });
    const needs = async () => await p.js(`document.querySelector('[data-testid="lane-needs"]')?.innerText ?? ""`) as string;
    await until(async () => /Should I publish the 70-second cut to both channels\?/.test(await needs()), "the phone Board's Needs you", 60);
    await sleep(1000);
    const text = await needs();
    assert.deepEqual(leaks(text), [], "ids, paths, JSON or tool names in the phone Board's Needs you");
    assert.equal((text.match(/update a Google Doc/g) ?? []).length, 1, "the expired approval twice on the phone");
    assert.match(text, /Waiting 4 days/);
    // Each question opens in its sheet, with the answers the desktop gives it. Only a visible row: in a browser the tabs
    // stay mounted, and a page loaded at /board holds a hidden Board behind the shown one.
    const answers = async (row: "publish" | "again") => {
      // Waited for: right after a sheet closes the Board is not shown again yet.
      const mark = () => p.js(row === "publish"
        ? `(() => { document.querySelectorAll('[data-e2e="ask"]').forEach((x) => x.removeAttribute("data-e2e")); const e = [...document.querySelectorAll('[data-testid="board-task-question"]')].find((e) => e.innerText.includes("70-second cut") && e.getBoundingClientRect().height > 0); e?.setAttribute("data-e2e", "ask"); return Boolean(e); })()`
        : `(() => { document.querySelectorAll('[data-e2e="ask"]').forEach((x) => x.removeAttribute("data-e2e")); const e = [...document.querySelectorAll('[data-testid="board-task-question"]')].find((e) => e.innerText.includes("update a Google Doc") && e.getBoundingClientRect().height > 0); e?.setAttribute("data-e2e", "ask"); return Boolean(e); })()`) as Promise<boolean>;
      await until(mark, `the row for the ${row} question`, 20);
      await p.tap('[data-e2e="ask"]');
      await until(() => p.visible('[data-testid="ask-question"]'), "the question's sheet", 30);
      const options = await p.js(`[...document.querySelectorAll('[data-testid="ask-question"] [role="radio"], [data-testid="ask-question"] [role="button"]')].map((e) => e.innerText.trim())`) as string[];
      await p.js(`history.back(), true`);
      await until(async () => (await p.js(`location.pathname`) as string).startsWith("/board"), "back on the Board", 20);
      return options;
    };
    assert.ok((await answers("publish")).some((label) => label.startsWith("Yes")), "no Yes on a yes-or-no question");
    assert.ok((await answers("again")).some((label) => label.startsWith("Ask again")), "no Ask again on the expired approval");
    await p.shot("phone-board-light");
    await theme("dark");
    await sleep(800);
    await p.shot("phone-board-dark");
    await theme("light");
    return { origin: "LAN proxy" };
  });
} catch (error) {
  // Whatever stopped the browser part is a failed check, not a crash: the servers below are still stopped.
  check("browserRan", false, { error: String((error as Error).stack ?? error).slice(0, 1500) });
} finally {
  await phone?.close();
  proxy.close();
}

writeFileSync(join(OUT, "board.json"), `${JSON.stringify({ threads: board.threads.map(({ id, kind, title, status, label, system, fix, need, progress, agentTitle }) => ({ id, kind, title, status, label, system, fix, need, progress, agentTitle })), waiting: board.waiting }, null, 2)}\n`);
const passed = await app.finish();
rmSync(world, { recursive: true, force: true });
process.exit(passed ? 0 : 1);
