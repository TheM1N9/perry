// Failure inventory and manually observed baseline: README.md. No runner or model.
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { perry, REPO } from "../engine-acp/harness";

const serve = process.argv.includes("--serve");
const output = resolve(process.argv.slice(2).find(arg => !arg.startsWith("--")) ?? "node_modules/.cache/page-recovery");
const app = await perry({ name: "page-recovery", outDir: output, engine: "codex", runnerEnv: home => ({ CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") }),
  env: { PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(resolve("artifacts/connector-details/preload.mjs")).href}` } });
const { BASE, KEY, check, notes } = app;
const title = "Recovery fixture note", content = "Confirmed data survives recovery.";
let connected: any, page: any, browser: Awaited<ReturnType<typeof app.openBrowser>> | undefined;
let fault: { path: string; status: number; error: string; remaining?: number; retryAfter?: string; version?: string } | undefined;
let beforeFaultResponse: (() => Promise<void>) | undefined;
const requests: Array<{ path: string; fault?: number }> = [];
const writes: Array<{ path: string; tables: string[] }> = [];
const retries: Array<{ name: string; before: number; after: number; elapsedMs: number; status: number }> = [];
const count = (path: string) => requests.filter(request => request.path === path).length;
const boundary = () => page.getByRole("heading", { name: "This page couldn't load", exact: true });
const noteLink = () => page.getByRole("link", { name: title, exact: true });
// The boundary's own buttons. The sidebar's update control is also a button named "Try again" while the update check
// has failed (components/dashboard/updates.tsx), and that comes and goes on its own, so a page-wide query matches it.
const retry = () => page.locator("main[role=alert]").getByRole("button", { name: "Try again", exact: true });
const reload = () => page.locator("main[role=alert]").getByRole("button", { name: "Reload", exact: true });
const library = () => page.getByRole("link", { name: "Library: files", exact: true });
// Each page load opens the change stream and refreshes live queries (client/backend.ts, connect). Answer an injected
// failure once that load's stream is open so its refresh doesn't land after the retry. Arm before navigation: a
// request event for the stream can arrive after the route handler has run, and the handler would then wait on the
// previous load's finished stream, answer at once, and let the retry finish before the refresh (a third request,
// on the runners whose stream opens slowly: Windows).
let streamOpened: Promise<unknown> = Promise.resolve();
const visit = async (url: string) => {
  streamOpened = page.waitForResponse((reply: any) => reply.url().endsWith("/api/backend/events"), { timeout: 5_000 }).catch(() => null);
  await page.goto(url);
};
// A bare /brain also warms notes:list before the page mounts. On a slow load the stream can invalidate that
// speculative read and replace it. Request the list explicitly so the fault hits the visible page's subscription.
const brainUrl = `${BASE}/brain?view=list`;
const gotoBrain = () => visit(brainUrl);
const recover = async (path: string, name: string) => {
  fault = undefined;
  const before = count(path), started = Date.now();
  const response = page.waitForResponse((reply: any) => reply.url().endsWith("/api/backend/call") && reply.request().postDataJSON()?.path === path, { timeout: 2_000 });
  await retry().click();
  const reply = await response, elapsedMs = Date.now() - started, after = count(path);
  retries.push({ name, before, after, elapsedMs, status: reply.status() });
  assert.equal(reply.status(), 200);
  assert.equal(after - before, 1, "retry must issue exactly one fresh query");
  assert.ok(elapsedMs < 2_000, `retry waited ${elapsedMs}ms`);
  await noteLink().waitFor(); await boundary().waitFor({ state: "hidden" });
  check(name, true);
};

let completed = false;
app.start("server");
try {
  await app.until(() => fetch(`${BASE}/api/backend/http/health`).then(r => r.ok), "production server");
  await app.call("dashboard:skipOnboarding", { key: KEY });
  const noteId = await app.call("notes:create", { key: KEY, title, content });
  const chatId = await app.call<string>("dashboard:createChat", { key: KEY });
  const deletedChat = await app.call<string>("dashboard:createChat", { key: KEY });
  await app.call("contacts:learn", { items: [{ channel: "whatsapp", externalId: "fixture-contact", kind: "person", name: "Recovery fixture contact" }] });
  const [guest] = await app.call<Array<{ id: string }>>("contacts:search", { query: "Recovery fixture contact" });
  const guestThread = await app.call<string>("agentStore:createThread", { userId: "fixture-contact" });
  const guestChat = await app.call<string>("conversations:create", { channel: "whatsapp", externalId: "fixture-contact", threadId: guestThread, contactId: guest.id });
  notes.build = readFileSync(join(REPO, ".next/BUILD_ID"), "utf8").trim();
  if (serve) {
    writeFileSync(join(output, "fixture.json"), JSON.stringify({ base: BASE, key: KEY }));
    console.log(`READY ${BASE}/brain#key=${KEY}; press Enter to stop (fixture setup only; recovery not assessed)`);
    await new Promise<void>(done => {
      const finish = () => { clearTimeout(timer); process.stdin.off("data", finish); process.stdin.pause(); done(); };
      const timer = setTimeout(finish, 15 * 60_000);
      process.stdin.once("data", finish);
    });
  } else {
    const { chromium } = await import(pathToFileURL(process.env.PERRY_E2E_PLAYWRIGHT ?? join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs")).href);
    browser = await app.openBrowser();
    connected = await chromium.connectOverCDP(`http://127.0.0.1:${browser.port}`);
    page = connected.contexts()[0].pages().find((item: any) => item.url().startsWith(BASE));
    assert.ok(page);
    // A recovered read waits out the injected failure, which is held up to 5 s for the change stream (above), then the
    // client's retry: on a slow Windows runner the hold alone used up a 5 s budget.
    const RECOVERY_MS = 20_000;
    const pendingResponses = new Set<Promise<void>>();
    const responseReadFailures: Array<{ path: string; error: string }> = [];
    await page.route("**/api/backend/call", async (route: any) => {
      const path = route.request().postDataJSON().path, injected = fault && fault.path === path && (fault.remaining === undefined || fault.remaining > 0) ? fault : undefined;
      requests.push({ path, ...(injected ? { fault: injected.status } : {}) });
      if (injected?.remaining !== undefined) injected.remaining--;
      if (injected) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([streamOpened, new Promise(done => { timer = setTimeout(done, 5_000); })]);
        clearTimeout(timer);
        await beforeFaultResponse?.();
        const headers = {
          ...(injected.retryAfter ? { "retry-after": injected.retryAfter } : {}),
          ...(injected.version ? { "x-perry-dashboard-version": injected.version } : {}),
        };
        return route.fulfill({ status: injected.status, contentType: "application/json", headers, body: JSON.stringify({ error: injected.error }) });
      }
      const pending = (async () => {
        const response = await route.fetch({ timeout: 5_000, maxRetries: 0, maxRedirects: 0 });
        try {
          const body = await response.json();
          if (body.writes?.length) writes.push({ path, tables: body.writes });
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      })().catch(async error => {
        responseReadFailures.push({ path, error: String(error) });
        await route.abort();
      });
      pendingResponses.add(pending);
      void pending.finally(() => pendingResponses.delete(pending));
      return pending;
    });
    try {
      for (const status of [500, 502, 503, 504]) {
        const before = count("notes:list");
        fault = { path: "notes:list", status, error: "Synthetic temporary server failure", remaining: 1 };
        await gotoBrain(); await noteLink().waitFor({ timeout: RECOVERY_MS });
        assert.equal(await boundary().count(), 0);
        assert.equal(count("notes:list") - before, 2);
        check(`transientRead${status}RecoversWithoutBoundary`, true);
      }
      const beforeShell = count("dashboard:listChats");
      fault = { path: "dashboard:listChats", status: 500, error: "Synthetic temporary shared-shell failure", remaining: 1 };
      const shellRecovered = page.waitForResponse((reply: any) => reply.url().endsWith("/api/backend/call") && reply.request().postDataJSON()?.path === "dashboard:listChats" && reply.status() === 200, { timeout: RECOVERY_MS });
      await gotoBrain(); await shellRecovered; await noteLink().waitFor();
      assert.equal(await boundary().count(), 0);
      assert.equal(count("dashboard:listChats") - beforeShell, 2);
      check("transientSharedReadKeepsDashboardUsable", true);

      const beforeChat = requests.length, beforeSeen = count("dashboard:markChatSeen");
      fault = { path: "dashboard:getChatMessages", status: 500, error: "Synthetic temporary chat-history failure", remaining: 1 };
      const chatRecovered = page.waitForResponse((reply: any) => reply.url().endsWith("/api/backend/call") && reply.request().postDataJSON()?.path === "dashboard:getChatMessages" && reply.status() === 200, { timeout: RECOVERY_MS });
      await visit(`${BASE}/chat/${chatId}`); await chatRecovered; await page.locator("#composer").waitFor();
      assert.equal(await boundary().count(), 0);
      // Opening a chat marks it seen, and that write changes `conversations`, so the page asks every query that reads it
      // again (the mutation's own refresh and the change stream's event, each batched 250 ms). That is a correct
      // refresh, not a second retry, and on a slow runner it lands after the retry has finished, so a raw request count
      // depends on timing. What recovery guarantees: the failure was served once, the read was asked again, and it
      // was asked no more often than the retry plus two refreshes for each of the page's own writes (they share a batch
      // only when they arrive within 250 ms of each other).
      const chatReads = requests.slice(beforeChat).filter(request => request.path === "dashboard:getChatMessages");
      const ownWrites = count("dashboard:markChatSeen") - beforeSeen;
      assert.equal(chatReads.filter(request => request.fault).length, 1, "the injected failure is served exactly once");
      assert.ok(chatReads.length >= 2, "the failed read is asked again");
      assert.ok(chatReads.length <= 2 + 2 * ownWrites, `chat history asked ${chatReads.length} times for ${ownWrites} own write(s)`);
      check("transientChatHistoryReadRestoresComposerWithoutBoundary", true);

      fault = undefined;
      await visit(`${BASE}/chat/${deletedChat}`);
      await page.locator("#composer").waitFor();
      await app.call("dashboard:deleteChat", { key: KEY, id: deletedChat });
      const missing = (title: string) => page.getByText(title, { exact: true });
      await missing("This chat isn't here").waitFor();
      assert.equal(await page.locator("#composer").count(), 0);
      assert.equal(await boundary().count(), 0);
      await page.reload();
      await missing("This chat isn't here").waitFor();
      assert.equal(await boundary().count(), 0);
      const absent = await fetch(`${BASE}/api/backend/call`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "dashboard:getChat", args: { key: KEY, id: deletedChat } }),
      });
      assert.equal(absent.status, 200);
      const absentChat = await absent.json();
      assert.equal(absentChat.value, null);
      assert.ok(absentChat.reads.includes("conversations"), "a missing chat stays subscribed to later sync changes");
      check("deletedChatShowsEmptyStateLiveAndAfterReload", true);

      for (const [route, title] of [
        ["chat", "This chat isn't here"], ["projects", "This project isn't here"],
        ["brain", "This page isn't here"], ["library", "This file isn't here"],
      ]) {
        await visit(`${BASE}/${route}/%25`);
        await missing(title).waitFor();
        assert.equal(await boundary().count(), 0);
      }
      check("encodedPercentShowsTheEmptyStateOnEachDetailRoute", true);

      const beforeGuest = count("models:options") + count("interactive:list");
      await visit(`${BASE}/chat/${guestChat}`);
      await page.getByRole("note").filter({ hasText: "Read only" }).waitFor();
      assert.equal(count("models:options") + count("interactive:list"), beforeGuest);
      assert.equal(await boundary().count(), 0);
      check("contactChatSkipsOwnerFeatures", true);

      const beforeDetails = count("models:options");
      fault = { path: "models:options", status: 500, error: "Synthetic model list failure" };
      await visit(`${BASE}/chat/${chatId}`);
      await page.getByText("Some chat details are temporarily unavailable.", { exact: true }).waitFor();
      assert.equal(count("models:options") - beforeDetails, 3);
      assert.ok(await page.locator("#composer").isVisible());
      assert.equal(await boundary().count(), 0);
      check("failedChatDetailsLeaveTheComposerAndHistoryOpen", true);

      fault = { path: "notes:list", status: 404, error: "No public query named notes:list", version: "newer-dashboard-fixture" };
      await gotoBrain();
      await page.getByRole("heading", { name: "Reload Perry", exact: true }).waitFor();
      assert.equal(await retry().count(), 0);
      fault = undefined;
      await reload().click();
      await noteLink().waitFor();
      check("changedDashboardBuildOffersReloadAndRecovers", true);

      // Armed when /brain commits, not before the navigation: the page being left can still refresh notes:list, and the
      // timer patch below would then run in a document that the navigation is tearing down.
      let beforeLeave = 0;
      const arm = (frame: any) => {
        if (frame !== page.mainFrame() || frame.url() !== brainUrl) return;
        page.off("framenavigated", arm);
        beforeLeave = count("notes:list");
        fault = { path: "notes:list", status: 500, error: "Synthetic failure before navigation", retryAfter: "2.137" };
      };
      page.on("framenavigated", arm);
      beforeFaultResponse = () => page.evaluate(() => {
        const nativeTimeout = window.setTimeout, nativeClearTimeout = window.clearTimeout;
        const observation = { timer: undefined as number | undefined, cancelled: false };
        (window as any).__navigationRetry = observation;
        (window as any).__restoreNavigationTimer = () => { window.setTimeout = nativeTimeout; window.clearTimeout = nativeClearTimeout; };
        window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: any[]) => {
          const timer = nativeTimeout(handler, delay, ...args);
          if (delay === 2_137) observation.timer = timer;
          return timer;
        }) as typeof window.setTimeout;
        window.clearTimeout = ((timer?: number) => {
          nativeClearTimeout(timer);
          if (observation.timer !== undefined && timer === observation.timer) observation.cancelled = true;
        }) as typeof window.clearTimeout;
      });
      const failedBeforeLeave = page.waitForResponse((reply: any) => reply.url().endsWith("/api/backend/call") && reply.request().postDataJSON()?.path === "notes:list" && reply.status() === 500);
      try {
        await gotoBrain(); await (await failedBeforeLeave).finished();
        await page.waitForFunction(() => (window as any).__navigationRetry.timer !== undefined, undefined, { timeout: 5_000 });
        await library().click(); await page.getByRole("heading", { name: "Library", exact: true }).waitFor();
        await page.waitForFunction(() => (window as any).__navigationRetry.cancelled === true, undefined, { timeout: 2_000 });
        notes.navigationRetryCancelled = true;
        assert.equal(count("notes:list") - beforeLeave, 1);
      } finally {
        page.off("framenavigated", arm);
        beforeFaultResponse = undefined;
        await page.evaluate(() => {
          (window as any).__restoreNavigationTimer?.();
          delete (window as any).__restoreNavigationTimer;
          delete (window as any).__navigationRetry;
        });
      }
      check("navigationCancelsPendingReadBackoff", true);

      for (const name of ["immediatePageRetryFetchesOnce", "repeatedPageRetryFetchesOnce"]) {
        const beforeFailure = count("notes:list");
        fault = { path: "notes:list", status: 500, error: "Synthetic page query failure" };
        await gotoBrain(); await boundary().waitFor();
        assert.equal(count("notes:list") - beforeFailure, 3);
        check(`${name}StopsAfterThreeFailedReads`, true);
        assert.ok(await library().isVisible()); check(`${name}KeepsSidebar`, true);
        await recover("notes:list", name);
      }
      fault = { path: "notes:list", status: 500, error: "Synthetic page query failure" };
      await gotoBrain(); await boundary().waitFor();
      await page.evaluate(() => { (window as any).__recoveryDocument = "same-document"; });
      await library().click();
      await page.getByRole("heading", { name: "Library", exact: true }).waitFor();
      assert.equal(await page.evaluate(() => (window as any).__recoveryDocument), "same-document");
      await boundary().waitFor({ state: "hidden" });
      check("healthyClientNavigationClearsNativeBoundary", true);

      fault = { path: "notes:list", status: 404, error: "No public query named notes:list" };
      const beforeMissing = count("notes:list");
      await gotoBrain(); await boundary().waitFor();
      assert.equal(count("notes:list") - beforeMissing, 1);
      assert.ok(await page.getByText("Perry's server is running older code than this page. Choose Update Perry in the Perry app's menu on his computer, then reload.", { exact: true }).isVisible());
      check("unknownFunctionExplainsServerUpdate", true);
      await recover("notes:list", "updatedServerPageRetriesImmediately");

      fault = { path: "dashboard:listChats", status: 500, error: "Synthetic shared-shell query failure" };
      await gotoBrain(); await boundary().waitFor();
      assert.ok(await retry().isVisible());
      assert.ok(await reload().isVisible());
      assert.equal(await library().count(), 0);
      assert.ok(await page.getByText("Perry's server returned an error. Try again, or reload the dashboard.", { exact: true }).isVisible());
      check("sharedShellFailureHasPerryRecoveryControls", true);
      await recover("dashboard:listChats", "immediateShellRetryFetchesOnce");

      fault = { path: "dashboard:listChats", status: 401, error: "The dashboard key does not match DASHBOARD_KEY" };
      await gotoBrain(); await page.getByRole("heading", { name: "This browser was signed out", exact: true }).waitFor();
      assert.equal(await noteLink().count(), 0); assert.equal(await library().count(), 0);
      check("rejectedSharedKeyHidesPrivateContent", true);
      await page.getByRole("button", { name: "Unlock again", exact: true }).click();
      await page.getByRole("heading", { name: "Unlock Perry", exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("perry.dashboard.key")), null);
      await app.until(() => page.evaluate(() => fetch("/api/session").then(r => r.json()).then(b => b.unlocked === false)), "session ended");
      check("unlockAgainEndsSession", true);
      fault = undefined;
      await page.getByLabel("Dashboard key", { exact: true }).fill("wrong-fixture-key");
      const rejected = page.waitForResponse((reply: any) => reply.url().endsWith("/api/session") && reply.request().method() === "POST");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      assert.equal((await rejected).status(), 401);
      await page.getByText("That key doesn't match this Perry. Copy it again and try once more.", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("perry.dashboard.key")), null);
      assert.equal(await page.evaluate(() => fetch("/api/session").then(r => r.json()).then(b => b.unlocked)), false);
      assert.equal(await noteLink().count(), 0);
      check("wrongReplacementKeyIsRefusedWithoutUnlocking", true);
      const beforeUnlock = count("dashboard:getStatus");
      fault = { path: "dashboard:getStatus", status: 500, error: "Synthetic temporary unlock failure", remaining: 1 };
      await page.getByLabel("Dashboard key", { exact: true }).fill(KEY);
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await noteLink().waitFor();
      // The page and the sidebar each ask for their own: the note can be up before the status is asked for.
      await app.until(() => count("dashboard:getStatus") > beforeUnlock, "status read after unlocking", 15);
      // The key is handed to the server, never kept by the page (issue #404).
      assert.equal(await page.evaluate(() => localStorage.getItem("perry.dashboard.key")), null);
      assert.equal(await page.evaluate(() => fetch("/api/session").then(r => r.json()).then(b => b.unlocked)), true);
      check("correctReplacementKeyFetchesAndRestoresContent", true);
      assert.equal(fault.remaining, 0);
      // The key is checked by POST /api/session now, so the page opens before the failed status read is retried.
      await app.until(() => count("dashboard:getStatus") - beforeUnlock >= 2, "status read retried after its transient failure", 15);
      assert.equal(await boundary().count(), 0);
      check("unlockQueryRecoversFromTransientServerFailure", true);

      fault = { path: "notes:create", status: 500, error: "Synthetic failed owner write" };
      const beforeWrite = count("notes:create");
      await page.getByRole("button", { name: "New page", exact: true }).click();
      await page.getByText("Couldn't make it: Synthetic failed owner write", { exact: true }).waitFor();
      await page.waitForTimeout(1_500);
      assert.equal(count("notes:create") - beforeWrite, 1);
      check("failedOwnerMutationIsNeverAutomaticallyReplayed", true);
      fault = undefined;
      await Promise.all([...pendingResponses]);
      assert.deepEqual(responseReadFailures, [], "upstream response bodies must be inspected");
      notes.responseWrites = writes;
      // Besides the page's own writes, only the dashboard's presence beat writes: it records this hour in `rhythm` (once an hour).
      assert.ok(writes.every(write => write.path === "jobs:setTimezone" || write.path === "dashboard:markChatSeen" ||
        (write.path === "push:active" && write.tables.every(table => table === "rhythm"))), JSON.stringify(writes));
      const unexpectedWrites = requests.filter(request => /^(?:notes:(?!(?:list|get|create)$)|dashboard:(?:sendChat|createChat))/.test(request.path));
      assert.deepEqual(unexpectedWrites, []);
      const finalNotes = await app.call<Array<{ id: string; title: string; preview: string }>>("notes:list", { key: KEY });
      const fixtureNotes = finalNotes.filter(note => note.title === title);
      assert.equal(fixtureNotes.length, 1); assert.equal(fixtureNotes[0].id, noteId);
      assert.match(fixtureNotes[0].preview, /Confirmed data survives recovery/);
      check("recoveryDoesNotReplayOwnerWritesOrDuplicateNotes", true);
      check("noRunnerOrModelWork", app.rows("codexTurns").length === 0 && app.rows("runners").every(row => !row.lastSeenAt));
      notes.browserErrors = browser.errors;
      await app.shot("recovered-brain.png", "main");
    } finally {
      await Promise.all([...pendingResponses]);
      notes.responseReadFailures = responseReadFailures;
    }
    assert.deepEqual(responseReadFailures, [], "response inspection must finish without failures");
    completed = true;
  }
} catch (error) {
  notes.stoppedAt = String(error);
  try { notes.visibleFailure = await page?.locator("body").innerText(); await app.shot("failure.png", "main"); } catch {}
  check("automatedJourneyCompleted", false, String(error));
} finally {
  notes.requests = requests; notes.retries = retries;
  await connected?.close().catch(() => {});
  process.exitCode = await app.finish({ mode: serve ? "manual-fixture-only" : "automated-browser-acceptance", acceptance: serve ? "not-run" : completed ? "completed" : "incomplete" }) ? 0 : 1;
}
