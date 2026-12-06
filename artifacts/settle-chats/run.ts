// Settling chats end to end (convex/settle.ts): a throwaway production Perry with the real runner driving the fake
// Grok agent (../engine-acp), the dashboard in headless Chrome, and the phone's Expo web export (../mobile-chats/phone.ts)
// against it. See README.md.
import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "settle-chats"));
mkdirSync(OUT, { recursive: true });
process.env.PERRY_E2E_BROWSER ??= process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome";
const WEB = resolve(webExport(REPO, join(OUT, "web")));
const { perry, FAKE_AGENT, sleep } = await import(join(REPO, "artifacts", "engine-acp", "harness.ts"));
const DAY = 24 * 60 * 60 * 1000;
/** ⌘⇧ on a Mac, Ctrl+Shift elsewhere, as DevTools input modifiers. */
const SHORTCUT = (process.platform === "darwin" ? 4 : 2) | 8;

// --- The runner's world: only the fake Grok, a home of its own ------------------------------------------
const world = mkdtempSync(join(tmpdir(), "settle-chats-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const runnerEnv = () => ({
  PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
});

const app = await perry({ name: "settle-chats", outDir: OUT, engine: "grok", runnerEnv, env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" } });
const { BASE, KEY, check, until, notes, rows, fakeLog } = app;
const call = app.call as <T = unknown>(path: string, args: Record<string, unknown>) => Promise<T>;
const sql = app.sql as <T>(statement: string, params?: Array<string | number>) => T[];
const procs: ChildProcess[] = [];
let phone: Phone | undefined;
let dash: Awaited<ReturnType<typeof app.openBrowser>> | undefined;
let proxy: ReturnType<typeof createServer> | undefined;

/** A refusal's words, or "" when the call went through. */
const refusal = (work: Promise<unknown>) => work.then(() => "", (error: Error) => error.message);
const chat = (id: string) => rows("conversations").find((row: any) => row._id === id) as Record<string, any> | undefined;
const settled = (id: string) => { const row = chat(id); return Boolean(row && row.settledAt !== undefined && row.settledAt >= row.lastMessageAt); };
const titled = async (title: string, projectId?: string) => {
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id, title });
  if (projectId) await call("projects:moveChat", { key: KEY, id, projectId });
  return id;
};
const sel = (s: string) => JSON.stringify(s);

try {
  procs.push(app.start("server"));
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  procs.push(app.start("runner"));
  await until(async () => (await app.computers()).some((c: any) => c.online && c.engines.some((e: any) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);

  // --- Seed: chats with a reply each, oldest first, one in a project ------------------------------------
  const project = await call<string>("projects:create", { key: KEY, name: "Garden" });
  const older = await titled("Packing list");
  await app.exchange(older, "hello packing");
  const trip = await titled("Trip plan");
  await app.exchange(trip, "hello trip");
  const gardenChat = await titled("Garden beds", project);
  await app.exchange(gardenChat, "hello garden");

  // --- 1. Settle and Undo, by the owner (API, idempotent) ------------------------------------------------
  const first = await call<{ settledAt: number; next: string | null }>("settle:settleChat", { key: KEY, id: trip });
  const again = await call<{ settledAt: number }>("settle:settleChat", { key: KEY, id: trip });
  const listedSettled = (await call<{ page: Array<{ id: string }> }>("dashboard:listChatsPage", { key: KEY, settled: true, numItems: 30, cursor: null })).page.map((c) => c.id);
  const listedOpen = (await call<{ page: Array<{ id: string }> }>("dashboard:listChatsPage", { key: KEY, settled: false, numItems: 30, cursor: null })).page.map((c) => c.id);
  check("settleIsIdempotentAndListsSplit", settled(trip) && again.settledAt === first.settledAt && listedSettled.includes(trip) && !listedOpen.includes(trip) && chat(trip)!.settledBy?.by === "owner",
    { settledBy: chat(trip)!.settledBy, listedSettled, listedOpen });
  await call("settle:unsettleChat", { key: KEY, id: trip, undo: true });
  await call("settle:unsettleChat", { key: KEY, id: trip, undo: true });
  check("undoBringsItBackLeavingNoTrace", !settled(trip) && chat(trip)!.settledBy === undefined && chat(trip)!.unsettledAt === undefined, { row: chat(trip) });

  // --- 2. Settle and advance: the next open chat down the same list, not the project's -------------------
  const advanced = await call<{ next: string | null }>("settle:settleChat", { key: KEY, id: trip, advance: true });
  check("settleAndAdvanceGoesToTheNextOpenChat", advanced.next === older, { next: advanced.next, older, gardenChat });

  // --- 3. A new message brings a settled chat back ---------------------------------------------------------
  await app.exchange(trip, "one more thing about the trip");
  const back = await app.getChat(trip) as Record<string, unknown>;
  check("newMessageUnsettles", !settled(trip) && back.settledAt === undefined, { settledAt: chat(trip)!.settledAt, lastMessageAt: chat(trip)!.lastMessageAt });

  // The dashboard, in headless Chrome, for the checks below that look at it.
  dash = await app.openBrowser();
  const page = dash!;
  const js = page.evaluate;
  const waitFor = (expression: string, what: string, seconds = 20) => until(async () => Boolean(await js(expression)), what, seconds);
  const click = (selector: string) => js(`(() => { const e = document.querySelector(${sel(selector)}); if (!e) throw new Error("not on the page: " + ${sel(selector)}); e.click(); return true; })()`);
  const clickText = (text: string, scope = "button") => js(`(() => { const e = [...document.querySelectorAll(${sel(scope)})].find(e => e.innerText.trim() === ${sel(text)}); if (!e) throw new Error("no " + ${sel(text)}); e.click(); return true; })()`);

  // --- 4. Refused while a reply runs, and while an approval waits -----------------------------------------
  const busy = await titled("Long reply");
  await call("dashboard:sendChat", { key: KEY, id: busy, text: "QUIET 8" });
  await until(() => app.turnsOf(busy).some((turn: any) => turn.status === "running"), "the quiet turn to start", 60);
  const whileRunning = await refusal(call("settle:settleChat", { key: KEY, id: busy }));
  check("refusedWhileReplying", /still replying/.test(whileRunning) && !settled(busy), whileRunning);
  const asking = await titled("Needs approval");
  await call("dashboard:sendChat", { key: KEY, id: asking, text: "RUN echo settle-chats-e2e" });
  let approvalId = "";
  await until(async () => Boolean(approvalId = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === asking)?.id ?? ""), "the approval", 60);
  const whileAsking = await refusal(call("settle:settleChat", { key: KEY, id: asking }));
  check("refusedWhileApprovalWaits", /approval/.test(whileAsking) && !settled(asking), whileAsking);
  // The chat's header says why it cannot settle.
  await page.send("Page.navigate", { url: `${BASE}/chat/${asking}` });
  await waitFor(`Boolean(document.querySelector("[data-settle-button]"))`, "the approval chat's header");
  check("dashboardSettleDisabledWhileApprovalWaits", await js(`document.querySelector("[data-settle-button]").disabled`) === true);
  // Answered, it no longer holds the runner's other turns back.
  await call("approvals:decide", { key: KEY, id: approvalId, approved: false });
  await until(async () => !(await app.getChat(asking)).isRunning, "the declined reply to end", 60);

  // --- 5. Agents: their own chat at the end of the reply; another chat only within reach --------------------
  const agentChat = await titled("Done by Perry");
  await app.exchange(agentChat, "TOOL settle_chat {}");
  await until(() => settled(agentChat), "the agent's own chat to settle", 30);
  check("agentSettlesItsOwnChatWhenReplyEnds", chat(agentChat)!.settledBy?.by === "agent" && chat(agentChat)!.settleAtTurnEnd === undefined, chat(agentChat)!.settledBy);
  const reacher = await titled("Tidy up");
  await app.exchange(reacher, `TOOL settle_chat {"chatId":"${gardenChat}"}`);
  const refusedAnswer = fakeLog(acp).filter((line: Record<string, any>) => line.tool === "settle_chat").at(-1)?.answer ?? "";
  check("agentRefusedForAChatOutOfReach", /refused/.test(refusedAnswer) && !settled(gardenChat), String(refusedAnswer).slice(0, 300));
  await app.exchange(reacher, `TOOL settle_chat {"chatId":"${older}"}`);
  check("agentSettlesAnotherChatInReach", settled(older) && chat(older)!.settledBy?.by === "agent" && chat(older)!.settledBy?.chatId === reacher, chat(older)!.settledBy);
  await app.exchange(reacher, `TOOL unsettle_chat {"chatId":"${older}"}`);
  check("agentUnsettles", !settled(older), chat(older)!.settledBy);

  // --- 6. The dashboard: header Settle, toast Undo, keyboard shortcut, Settled section, Settings ----------
  await page.send("Page.navigate", { url: `${BASE}/chat/${trip}` });
  await waitFor(`Boolean(document.querySelector("[data-settle-button]"))`, "the Settle button");
  await click("[data-settle-button]");
  await until(() => settled(trip), "the trip chat to settle from its header", 20);
  await waitFor(`location.pathname !== "/chat/${trip}"`, "the next chat to open");
  const after = await js(`location.pathname`);
  await waitFor(`[...document.querySelectorAll("[data-sonner-toast]")].some(t => t.innerText.includes("Settled"))`, "the Settled toast");
  await clickText("Undo");
  await until(() => !settled(trip), "Undo from the toast", 20);
  await waitFor(`location.pathname === "/chat/${trip}"`, "Undo to reopen the chat");
  check("dashboardSettleAdvancesAndUndoReturns", after === `/chat/${older}` && chat(trip)!.unsettledAt === undefined, { after });
  await waitFor(`Boolean(document.querySelector("[data-settle-button]")) && document.querySelector("[data-settle-button]").innerText.includes("Settle")`, "Settle again");
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "S", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: SHORTCUT });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "S", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: SHORTCUT });
  await until(() => settled(trip), "the keyboard shortcut to settle", 20).then(() => true, () => false);
  check("keyboardShortcutSettles", settled(trip));

  // Settings → Chats: turning deleting on, and a day more, saved at once.
  await page.send("Page.navigate", { url: `${BASE}/settings/chats` });
  await waitFor(`Boolean(document.querySelector('[data-retention="delete"] [role="switch"]'))`, "Settings → Chats");
  await click('[data-retention="delete"] [role="switch"]');
  await until(async () => (await call<{ deleteSettledDays: number | null }>("settle:getRetention", { key: KEY })).deleteSettledDays === 30, "deleting to turn on at 30 days", 20);
  await click('[data-retention="delete"] button[aria-label="One day more"]');
  await until(async () => (await call<{ deleteSettledDays: number | null }>("settle:getRetention", { key: KEY })).deleteSettledDays === 31, "31 days from the dashboard", 20).then(() => true, () => false);
  const fromDashboard = await call<{ autoSettleDays: number | null; deleteSettledDays: number | null }>("settle:getRetention", { key: KEY });
  check("retentionSavedFromDashboard", fromDashboard.deleteSettledDays === 31 && fromDashboard.autoSettleDays === 7 && await js(`Boolean(document.querySelector("[data-delete-notice]"))`) === true, fromDashboard);
  await js(`document.querySelector("[data-chat-retention]").scrollIntoView(); true`);
  await sleep(400);
  writeFileSync(join(OUT, "dashboard-settings-chats.png"), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));

  // The Settled section, opened, in light and in dark, with "Deletes in N days" on its rows.
  await page.send("Page.navigate", { url: `${BASE}/chat/${gardenChat}` });
  await waitFor(`Boolean(document.querySelector("[data-settled-section]"))`, "the Settled section");
  if (!await js(`Boolean(document.querySelector('[data-settled-section] a[href="/chat/${trip}"]'))`)) await click("[data-settled-section] button");
  await waitFor(`Boolean(document.querySelector('[data-settled-section] a[href="/chat/${trip}"]'))`, "the Settled section to open");
  const sectionText = await js(`document.querySelector("[data-settled-section]").innerText`) as string;
  check("dashboardSettledSectionListsWithDeletesIn", /Settled/.test(sectionText) && /\d+d/.test(sectionText) && sectionText.includes("Trip plan") && sectionText.includes("Done by Perry"), sectionText);
  for (const scheme of ["light", "dark"]) {
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(600);
    await js(`document.querySelector("[data-settled-section]").scrollIntoView(); true`);
    writeFileSync(join(OUT, `dashboard-settled-${scheme}.png`), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }
  await page.send("Emulation.setEmulatedMedia", { features: [] });
  // A settled chat's notice says when it goes, and Unsettle brings it back.
  await page.send("Page.navigate", { url: `${BASE}/chat/${trip}` });
  await waitFor(`Boolean(document.querySelector("[data-settled-notice]"))`, "the settled notice");
  const notice = await js(`document.querySelector("[data-settled-notice]").innerText`) as string;
  check("dashboardNoticeSaysDeletesIn", /Deletes in 31 days|Deletes in 30 days/.test(notice), notice);

  // --- 7. The phone: Settings → Chats, the Settled row and screen, swipe to settle with Undo --------------
  proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!url.pathname.startsWith("/api/")) return serveExport(WEB, url.pathname, res);
    const upstream = httpRequest(`${BASE}${req.url}`, { method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on("error", () => { try { res.writeHead(502); res.end(); } catch { /* already answered or gone */ } });
    req.pipe(upstream);
  });
  await new Promise<void>((done) => proxy!.listen(0, "127.0.0.1", done));
  const ORIGIN = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until });
  const p = phone;
  await p.send("Page.navigate", { url: ORIGIN });
  await until(() => p.visible('input[aria-label="Pairing code"]'), "the pair screen", 60);
  const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
  await p.type('input[aria-label="Pairing code"]', code);
  await p.type(`input[aria-label="Perry's address"]`, ORIGIN);
  await p.tapText("Pair");
  await until(async () => (await p.count('[data-testid="chat-row"]')) > 0, "the chat list", 60);
  await until(async () => await p.visible('[data-testid="settled-row"]'), "the Settled row", 30);
  const phoneOpenText = await p.text();
  check("phoneListLeavesSettledOut", !phoneOpenText.includes("Trip plan") && /Settled/.test(phoneOpenText), phoneOpenText.slice(0, 400));

  // Swipe "Packing list" left past the full-swipe mark (T3's: 58% of the row): it settles, and the notice's Undo
  // brings it back.
  const rowSelector = await p.js(`(() => { const row = [...document.querySelectorAll('[data-testid="swipe-row"]')].find(e => e.innerText.includes("Packing list")); row.setAttribute("data-e2e", "swipe"); return '[data-e2e="swipe"]'; })()`) as string;
  const box = await p.center(rowSelector);
  await p.mouse("mouseMoved", box.x + 150, box.y);
  await p.mouse("mousePressed", box.x + 150, box.y);
  for (let dx = 10; dx <= 300; dx += 15) { await p.mouse("mouseMoved", box.x + 150 - dx, box.y); await sleep(16); }
  await p.mouse("mouseReleased", box.x - 150, box.y);
  await until(() => settled(older), "the swipe to settle", 20).then(() => true, () => false);
  const swiped = settled(older) && chat(older)!.settledBy?.device !== undefined;
  // The swipe's own click must not open the chat, and the row leaves the list.
  const stayedOnList = !String(await p.js(`location.pathname`)).includes("/chat/");
  const leftList = await until(async () => !(await p.js(`[...document.querySelectorAll('[data-testid="chat-row"]')].some(e => e.innerText.includes("Packing list"))`)), "the swiped row to leave the list", 10).then(() => true, () => false);
  await until(() => p.visible('[data-testid="undo-bar"]'), "the Undo bar", 10).then(() => true, () => false);
  await p.shot("phone-undo-bar");
  await p.tapText("Undo").catch(() => {});
  await until(() => !settled(older), "Undo on the phone", 20).then(() => true, () => false);
  check("phoneSwipeSettlesAndUndoReturns", swiped && stayedOnList && leftList && !settled(older), { settledBy: chat(older)!.settledBy, stayedOnList, leftList, settledNow: settled(older) });

  // The Settled screen, in light and in dark.
  await p.tap('[data-testid="settled-row"]');
  await until(async () => (await p.count('[data-testid="settled-chat"]')) > 0, "the Settled screen", 30);
  const settledText = await p.text();
  check("phoneSettledScreenSaysDeletesIn", settledText.includes("Trip plan") && /Deletes in 3\d days/.test(settledText), settledText.slice(0, 400));
  for (const scheme of ["light", "dark"]) {
    await p.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(800);
    await p.shot(`phone-settled-${scheme}`);
  }
  await p.send("Emulation.setEmulatedMedia", { features: [] });

  // Settings → Chats on the phone: shows what the dashboard set, and a day fewer saves.
  await p.go("/settings/chats");
  await until(() => p.visible('[data-testid="chat-settings"]'), "the phone's Settings → Chats", 30);
  await until(async () => (await p.js(`document.querySelector('[data-testid="Delete settled chats-days"]')?.innerText`)) === "31", "the dashboard's 31 days on the phone", 20).then(() => true, () => false);
  const shownOnPhone = await p.js(`document.querySelector('[data-testid="Delete settled chats-days"]')?.innerText`);
  await p.js(`(() => { const box = document.querySelector('[data-testid="chat-settings"]'); const e = [...box.querySelectorAll('[aria-label="One day fewer"]')].pop(); e.setAttribute("data-e2e", "fewer"); e.scrollIntoView({ block: "center" }); return true; })()`);
  await p.tap('[data-e2e="fewer"]');
  await until(async () => (await call<{ deleteSettledDays: number | null }>("settle:getRetention", { key: KEY })).deleteSettledDays === 30, "30 days from the phone", 20).then(() => true, () => false);
  const fromPhone = await call<{ deleteSettledDays: number | null }>("settle:getRetention", { key: KEY });
  await page.send("Page.navigate", { url: `${BASE}/settings/chats` });
  await waitFor(`document.querySelector('[data-retention="delete"] input[inputmode="numeric"]')?.value === "30"`, "the phone's 30 days on the dashboard").then(() => true, () => false);
  const onDashboard = await js(`document.querySelector('[data-retention="delete"] input[inputmode="numeric"]')?.value`);
  check("retentionRoundTripsDashboardAndPhone", shownOnPhone === "31" && fromPhone.deleteSettledDays === 30 && onDashboard === "30", { shownOnPhone, fromPhone, onDashboard });
  await p.js(`document.querySelector('[data-testid="chat-settings"]').scrollIntoView(); true`);
  await p.shot("phone-settings-chats");

  // --- 8. Settling by itself, then deleting for good, on a clock weeks ahead ----------------------------
  // A chat with a file only it has; another chat pinned and settled; a Telegram chat; the open ones above.
  const filed = await titled("Old receipts");
  const uploadUrl = await call<string>("dashboard:generateUploadUrl", { key: KEY });
  const uploaded = await (await fetch(`${BASE}${uploadUrl}`, { method: "POST", headers: { "content-type": "text/plain" }, body: "receipt: 12.40\n".repeat(2000) })).json() as { storageId: string };
  const attachmentId = await call<string>("dashboard:attachStorage", { key: KEY, conversationId: filed, messageKey: "settlee2e1", storageId: uploaded.storageId, name: "receipts.txt", mime: "text/plain" });
  await call("dashboard:sendChat", { key: KEY, id: filed, text: "keep these receipts", attachmentIds: [attachmentId], messageKey: "settlee2e1" });
  await until(async () => !(await app.getChat(filed)).isRunning && (await app.messagesOf(filed)).some((m: any) => m.role === "assistant"), "the receipts reply", 120);
  const storedFile = join(app.home, "storage", uploaded.storageId);
  const fileBefore = existsSync(storedFile);
  const pinnedChat = await titled("Keep forever");
  await app.exchange(pinnedChat, "hello pinned");
  await call("dashboard:setChatPinned", { key: KEY, id: pinnedChat, pinned: true });
  await call("settle:settleChat", { key: KEY, id: pinnedChat });
  const kept = await titled("Keep open");
  await app.exchange(kept, "hello kept");
  await call("settle:setAutoSettle", { key: KEY, id: kept, enabled: false });
  await call("settle:setRetention", { key: KEY, deleteSettledDays: 9 });
  await until(async () => !(await app.getChat(busy)).isRunning, "the quiet reply to end", 60);
  // A chat with an approval waiting, unanswered through both sweeps: it neither settles nor goes.
  const waiting = await titled("Waits for you");
  await call("dashboard:sendChat", { key: KEY, id: waiting, text: "RUN echo settle-chats-e2e-waiting" });
  let waitingApproval = "";
  await until(async () => Boolean(waitingApproval = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === waiting)?.id ?? ""), "the second approval", 60);

  // Eight days on: every idle chat that may settle by itself does, the open and kept ones don't, and nothing is 9 days settled yet.
  const idle = await call<{ settled: number; deleted: number }>("settle:sweep", { now: Date.now() + 8 * DAY });
  const autoSettled = [gardenChat, filed, busy].every(settled) && chat(filed)!.settledBy?.by === "auto";
  check("autoSettleAfterIdleDays", autoSettled && !settled(waiting) && !settled(kept) && idle.deleted === 0,
    { idle, filed: chat(filed)!.settledBy, waiting: settled(waiting), kept: settled(kept) });

  // Twenty days on: every chat settled more than 9 days before goes, with everything it owned, those settled by hand today
  // and those that settled by themselves (all at the same moment) at day 8.
  const owned = (id: string) => {
    const hits: Record<string, number> = {};
    for (const { name } of sql<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'doc_%'`)) {
      const [{ n }] = sql<{ n: number }>(`SELECT count(*) AS n FROM "${name}" WHERE doc LIKE ?`, [`%${id}%`]);
      if (n) hits[name.slice(4)] = n;
    }
    return hits;
  };
  const ownedBefore = owned(filed);
  const threadId = chat(filed)!.threadId as string;
  const swept = await call<{ deleted: number; bytes: number }>("settle:sweep", { now: Date.now() + 20 * DAY });
  const ownedAfter = owned(filed);
  // Rows that only mention it and are meant to stay: what Perry was allowed to do, and what it saved to memory.
  const leftover = Object.keys(ownedAfter).filter((table) => !["approvals", "memories", "notes", "workerEvents", "screenLooks"].includes(table));
  const threadMessages = sql<{ n: number }>(`SELECT count(*) AS n FROM "doc_agentMessages" WHERE doc LIKE ?`, [`%${threadId}%`])[0].n;
  check("autoDeleteRemovesEverythingTheChatOwned", !chat(filed) && leftover.length === 0 && threadMessages === 0 && !rows("chatAttachments").some((a: any) => a._id === attachmentId),
    { swept, ownedBefore, ownedAfter, threadMessages });
  check("autoDeleteRemovesItsFile", fileBefore && !existsSync(storedFile), { fileBefore, fileAfter: existsSync(storedFile) });
  check("autoDeleteKeepsPinnedOpenAndUnsettled", Boolean(chat(pinnedChat)) && Boolean(chat(waiting)) && Boolean(chat(kept)) && !chat(trip) && !chat(agentChat),
    { pinned: Boolean(chat(pinnedChat)), waiting: Boolean(chat(waiting)), kept: Boolean(chat(kept)) });
  const logged = app.logs.server.split("\n").find((line: string) => /deleted \d+ settled chats?, freed [\d.]+ MB/.test(line)) ?? "";
  const retention = await call<{ lastCleanup: { chats: number; bytes: number } | null }>("settle:getRetention", { key: KEY });
  check("cleanupLoggedAndNoted", Boolean(logged) && retention.lastCleanup?.chats === swept.deleted && swept.deleted >= 4, { logged, lastCleanup: retention.lastCleanup });
  await page.send("Page.navigate", { url: `${BASE}/settings/chats` });
  await waitFor(`Boolean(document.querySelector("[data-last-cleanup]"))`, "the clean-up notice in Settings").then(() => true, () => false);
  const cleanupText = await js(`document.querySelector("[data-last-cleanup]")?.innerText ?? ""`);
  check("cleanupNoticeInSettings", /deleted \d+ settled chats and freed/.test(cleanupText), cleanupText);
  writeFileSync(join(OUT, "dashboard-settings-cleanup.png"), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));

  // An approval answered leaves nothing to settle around; deciding it keeps the run tidy.
  await call("approvals:decide", { key: KEY, id: waitingApproval, approved: false }).catch(() => {});
  notes.dashboardErrors = page.errors.slice(0, 10);
  notes.phoneErrors = p.pageErrors.slice(0, 10);
  check("noUncaughtPageErrors", page.errors.length === 0 && p.pageErrors.length === 0, { dashboard: page.errors.slice(0, 3), phone: p.pageErrors.slice(0, 3) });
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error));
  if (phone) { notes.phoneAt = await phone.diagnose().catch(() => null); await phone.shot("failure-phone").catch(() => {}); }
  if (dash) notes.dashboardAt = await dash.evaluate(`({ url: location.href, text: document.body.innerText.slice(0, 1500) })`).catch(() => null);
} finally {
  await phone?.close();
  proxy?.closeAllConnections?.();
  proxy?.close();
  rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const passed = await app.finish();
  process.exit(passed ? 0 : 1);
}
