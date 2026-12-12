// The phone app's New chat and Chats end to end: its Expo web export in headless Chrome, against a throwaway production Perry (its own PERRY_HOME, a free port), the real runner driving the
// fake Grok agent, and a stand-in voice worker. See README.md.
import type { ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openPhone, serveExport, webExport, type Phone } from "./phone";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
/** The Perry checkout whose production build is run (`pnpm build` there first). */
const SERVER = resolve(process.env.PERRY_E2E_SERVER ?? REPO);
const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "mobile-chats"));
mkdirSync(OUT, { recursive: true });
/** The app as a web page: PERRY_E2E_WEB, or exported from this checkout's mobile/ now. */
const WEB = resolve(webExport(REPO, join(OUT, "web")));
// A photo and a text file to attach.
const fixtures = mkdtempSync(join(tmpdir(), "m2-files-"));
writeFileSync(join(fixtures, "photo.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAZElEQVR4nO3PUQkAIBTAwBfFqEYzmiH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY8dgEi+oDxY5fNlAAAAABJRU5ErkJggg==", "base64"));
writeFileSync(join(fixtures, "notes.txt"), "Shopping list: milk, eggs.\n");
// A voice note recorded elsewhere: the voice worker is a stand-in, so any bytes do.
writeFileSync(join(fixtures, "voice-note.webm"), Buffer.alloc(2048, 1));
const { perry, FAKE_AGENT, sleep } = await import(join(SERVER, "artifacts", "engine-acp", "harness.ts"));

// --- The runner's world: only the fake Grok, no real Codex or Claude, a home of its own ---------------
const world = mkdtempSync(join(tmpdir(), "m2-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const runnerEnv = () => ({
  PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
});

const app = await perry({
  name: "m2-chats", outDir: OUT, engine: "grok", runnerEnv,
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(SERVER, "artifacts", "choose-engine", "embedding.mjs")).href}`,
    PERRY_WHATSAPP_VOICE_WORKER: join(HERE, "fake-voice-worker.mjs"),
    PERRY_VOICE_MODEL: "fake",
  },
});
const { BASE, KEY, check, until, notes, rows } = app;
/** The harness is imported from another checkout at run time, so its call is typed here. */
const call = app.call as <T = unknown>(path: string, args: Record<string, unknown>) => Promise<T>;
const procs: ChildProcess[] = [];
let phone: Phone | undefined;
let diagnose: () => Promise<void> = async () => {};
const apiLog: string[] = [];
let proxy: ReturnType<typeof createServer> | undefined;
const SERVER_ID = "m2-e2e-server";

try {
  procs.push(app.start("server"));
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  procs.push(app.start("runner"));
  await until(async () => (await app.computers()).some((c: any) => c.online && c.engines.some((e: any) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);

  // --- Seed: 70 chats (one to find), and a long chat --------------------------------------------------
  for (let i = 1; i <= 70; i++) {
    const id = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:renameChat", { key: KEY, id, title: i === 17 ? "Zebra crossing plans" : `Seed chat ${String(i).padStart(2, "0")}` });
  }
  const longChat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: longChat, title: "Long chat" });
  // 36 exchanges, one at a time (the harness's exchange counts replies in the newest 50 only).
  for (let i = 1; i <= Number(process.env.LONG ?? 36); i++) {
    const before = (await app.messagesOf(longChat)).at(-1)?.createdAt ?? 0;
    await call("dashboard:sendChat", { key: KEY, id: longChat, text: `seed message ${i}` });
    await until(async () => { const last = (await app.messagesOf(longChat)).at(-1); return !(await app.getChat(longChat)).isRunning && last?.role === "assistant" && last.createdAt > before; }, `seed reply ${i}`, 60);
  }
  // A schedule's chat: it belongs on the Board, so the phone's Chats, its search and its badge leave it out.
  const job = await call<string>("jobs:saveFromDashboard", { key: KEY, name: "Evening digest", prompt: "Say hello in one line.", schedule: "0 21 * * *" });
  await call("jobs:runNow", { key: KEY, id: job });
  await until(() => rows("conversations").some((c: any) => c.jobId === job), "the schedule's chat", 60);
  const seeding = Promise.resolve();

  // --- The app and Perry on one origin, as a browser needs ---------------------------------------------
  let dropNextSend = 0;
  const sends: string[] = [];
  const listCalls: Array<{ cursor: string | null; numItems: number; search?: string; personal?: boolean; projectId?: string | null }> = [];
  /** The chat pages the phone reads: one live query whose size grows by a page as older messages are asked for. */
  const messageCalls: Array<{ id: string; paginationOpts: { numItems: number; cursor: string | null } }> = [];
  let offline = false;
  /** While set, Perry's chat list pages are held this long, so a cold start's kept list shows before the live one. */
  let holdListMs = 0;
  /** While set, a chat's own reads (the chat, its messages, its work) are held this long: what shows first is from memory. */
  let holdChatMs = 0;
  /** While set, a chat's messages come this long after the rest of it: that its reply has ended is known first. */
  let holdMessagesMs = 0;
  /** While set, the change stream is refused and those open are cut: changes go by unheard. */
  let streamCut = false;
  /** While set, Perry is one from before the phone could choose a model, access or a computer: it has no such calls. */
  let older = false;
  const NEWER = new Set(["models:options", "computers:options", "dashboard:getLastPicks", "dashboard:getDefaultAccess"]);
  const streams = new Set<ServerResponse>();
  const cutStream = (cut: boolean) => { streamCut = cut; if (cut) for (const each of streams) each.destroy(); };
  /** Chat list pages answered for requests made since listCountFrom (a page that unloads takes its held ones along). */
  let listAnswers = 0;
  let listCountFrom = Infinity;
  proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/version") {
      if (offline) { res.writeHead(502); return res.end(); }
      // Perry's own answer when it has one (C5); a stand-in on a server from before it.
      void fetch(`${BASE}/api/version`).then(async (answer) => {
        const body = answer.ok ? await answer.text() : JSON.stringify({ apiVersion: 1, perryVersion: "e2e", commit: "e2e", serverId: SERVER_ID, name: "E2E Perry" });
        notes.versionFromPerry = answer.ok;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(body);
      }, () => { res.writeHead(502); res.end(); });
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      if (offline) { res.writeHead(502); return res.end(); }
      if (url.pathname === "/api/backend/events") {
        if (streamCut) { res.writeHead(503); return res.end(); }
        streams.add(res);
        res.on("close", () => streams.delete(res));
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        let drop = false;
        let listPage = false;
        let chatRead = false;
        let messagesRead = false;
        const startedAt = Date.now();
        if (url.pathname === "/api/backend/call") {
          try { const parsed = JSON.parse(body.toString()); if (parsed.path === "dashboard:listChatsPage") { listCalls.push(parsed.args); listPage = true; }
          if (older && parsed.path === "dashboard:listChatsPage" && parsed.args.projectId !== undefined) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "Unexpected argument projectId." })); }
          if (older && NEWER.has(parsed.path)) { res.writeHead(404, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: `No such function: ${parsed.path}` })); }
          if (parsed.path === "dashboard:getChatMessages") { messageCalls.push(parsed.args); messagesRead = true; }
          if (["dashboard:getChatMessages", "dashboard:getChat", "dashboard:getChatRuns"].includes(parsed.path)) chatRead = true;
          if (parsed.path === "dashboard:sendChat") { sends.push(parsed.args.requestId); if (dropNextSend > 0) { dropNextSend--; drop = true; } } } catch {}
        }
        const upstream = httpRequest(`${BASE}${req.url}`, { method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => {
          // The send reaches Perry; its answer never comes back (WriteOutcomeUnknownError, E30).
          if ((answer.statusCode ?? 502) >= 400 || process.env.TRACE) apiLog.push(`${answer.statusCode} ${req.method} ${url.pathname} ${body.toString().slice(0, 160)}`);
          if (/"dashboard:(sendChat|sendReceipt)"/.test(body.toString())) {
            let answered = "";
            answer.on("data", (chunk: Buffer) => { answered += chunk; });
            answer.on("end", () => apiLog.push(`${drop ? "DROPPED " : ""}${body.toString().match(/"dashboard:\w+"/)?.[0]} ${body.toString().match(/"requestId":"[^"]+"/)?.[0]} -> ${answered.slice(0, 120)}`));
          }
          // Headers, then the connection cut mid-answer: a browser retries a POST whose socket closed before any byte, never this.
          if (drop) { answer.resume(); res.writeHead(200, { "content-type": "application/json", "content-length": "1000" }); res.write("{"); setTimeout(() => res.destroy(), 50); return; }
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          // Only a page Perry gave counts: a failed answer isn't Perry's list.
          const gave = (answer.statusCode ?? 502) >= 200 && (answer.statusCode ?? 502) < 300;
          if (listPage && gave) answer.on("end", () => { if (startedAt >= listCountFrom) listAnswers++; });
          answer.pipe(res);
        });
        upstream.on("error", () => { try { res.writeHead(502); res.end(); } catch {} });
        res.on("close", () => { if (!drop) upstream.destroy(); });
        if (listPage && holdListMs) setTimeout(() => upstream.end(body), holdListMs);
        else if (chatRead && holdChatMs) setTimeout(() => upstream.end(body), holdChatMs);
        else if (messagesRead && holdMessagesMs) setTimeout(() => upstream.end(body), holdMessagesMs);
        else upstream.end(body);
      });
      return;
    }
    serveExport(WEB, url.pathname, res);
  });
  await new Promise<void>((resolve) => proxy!.listen(0, "127.0.0.1", resolve));
  const ORIGIN = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

  // --- Chrome ----------------------------------------------------------------------------------------
  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until });
  const { send, js, shot, visible, tap, type, tapText, text, count, go, pickFile, pageErrors, sel } = phone;
  diagnose = async () => {
    notes.failedAt = await phone!.diagnose();
    await shot("failure").catch(() => {});
  };
  const userMessages = async (chat: string) => (await app.messagesOf(chat)).filter((m: any) => m.role === "user");
  // The message list's own scroller: the innermost scrollable element holding messages. It runs the right way up:
  // the oldest messages are at its top (scrollTop 0).
  const list = `[...document.querySelectorAll('div')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.querySelector('[data-testid^="message-"], [data-testid="live-reply"]')).pop()`;
  const clearComposer = () => js(`(() => { const e = document.querySelector('textarea[aria-label="Message"]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(e, ""); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);

  // --- Paired as a phone, through the pair screen: a code from Settings → Devices (devices:pairStart), typed with the address --
  await send("Page.navigate", { url: ORIGIN });
  await until(() => visible('input[aria-label="Pairing code"]'), "the pair screen", 60);
  const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
  await type('input[aria-label="Pairing code"]', code);
  await type(`input[aria-label="Perry's address"]`, ORIGIN);
  await tapText("Pair");
  await until(async () => (await count('[data-testid="chat-row"]')) > 0, "the chat list", 60);
  const phones = rows("petDevices").filter((device: any) => device.kind === "phone" && !device.revokedAt);
  const stored = JSON.parse(await js(`localStorage.getItem("perry.server")`) as string);
  check("pairedAsAPhoneWithItsOwnKey", phones.length === 1 && Boolean(stored.deviceId) && stored.key !== KEY, { phones: phones.length, deviceId: Boolean(stored.deviceId) });

  // --- Chat list: pages of 30, more on scrolling, search (C7) -----------------------------------------
  // Each row says its chat's title and state to a screen reader, never its test id (the simulator found "chat-row").
  const firstRowLabel = await js(`document.querySelector('[data-testid="chat-row"]')?.getAttribute("aria-label") ?? null`) as string | null;
  check("rowAccessibilityLabelIsTheChatsTitle", Boolean(firstRowLabel) && firstRowLabel !== "chat-row" && /^(Seed chat \d\d|Zebra crossing plans|Long chat), /.test(firstRowLabel ?? ""), { firstRowLabel });
  await shot("1-row-label");
  // Legend List draws only the rows near the screen and reuses their views, so pages are read at the proxy, and the
  // list is scrolled by its own scroller.
  check("listFirstPageIs30", listCalls[0]?.cursor === null && listCalls[0]?.numItems === 30, listCalls[0]);
  for (let i = 0; i < 8 && !(await text()).includes("Seed chat 01"); i++) {
    await js(`(() => { const e = [...document.querySelectorAll('div')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.querySelector('[data-testid="chat-row"]')).pop(); e.scrollTop = e.scrollHeight; return true; })()`);
    await sleep(1500);
  }
  const titles = await js(`[...document.querySelectorAll('[data-testid="chat-row"]')].map(e => e.getAttribute("aria-label").split(",")[0])`) as string[];
  const cursors = [...new Set(listCalls.filter((c) => c.cursor && !c.search).map((c) => c.cursor))];
  check("listPagesInOnScrollWithoutGapsOrRepeats", cursors.length >= 2 && titles.includes("Seed chat 01") && new Set(titles).size === titles.length, { cursors: cursors.length, rendered: titles.length, last: titles.at(-1) });
  check("scheduleChatsLeftOutOfChats", !titles.some((title) => title.includes("Evening digest")) && listCalls.length > 0 && listCalls.every((c) => c.personal === true), { titles: titles.filter((title) => title.includes("digest")), unasked: listCalls.filter((c) => c.personal !== true).length });
  // Search sits behind the header's round magnifier, as T3's does; its field shows once it is pressed.
  check("searchFieldHiddenUntilAsked", !(await visible('input[aria-label="Search chats"]')));
  await tap('[role="button"][aria-label="Search chats"]');
  await until(() => visible('input[aria-label="Search chats"]'), "the search field", 10);
  await type('input[aria-label="Search chats"]', "zebra");
  await until(async () => (await count('[data-testid="chat-row"]')) === 1, "search to narrow the list", 20);
  check("searchFindsByTitle", (await text()).includes("Zebra crossing plans"));
  // The field's words are replaced, not added to (typing appends).
  await js(`(() => { const e = document.querySelector('input[aria-label="Search chats"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(e, ""); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await type('input[aria-label="Search chats"]', "digest");
  await until(async () => listCalls.some((c) => c.search === "digest"), "the search for the schedule's chat", 20);
  await sleep(1500);
  check("searchLeavesOutScheduleChats", (await count('[data-testid="chat-row"]')) === 0 && !(await text()).includes("Evening digest"));
  // The magnifier, now Close search, clears the search and puts the field away.
  await tap('[role="button"][aria-label="Close search"]');
  await until(async () => (await count('[data-testid="chat-row"]')) >= 20, "the list back", 20);
  check("closeSearchPutsTheFieldAway", !(await visible('input[aria-label="Search chats"]')));
  await shot("1-list");

  // --- Chats open at once: the top ones are made ready in memory, and one opened stays ready -----------------------
  // Perry's answers to a chat's reads are held back for longer than the check waits, so what it sees comes from memory.
  /** A function run in the page with JSON arguments: values are never spliced into a script's text. */
  const inPage = async <T,>(fn: string, ...args: unknown[]) => {
    const { result: global } = await send("Runtime.evaluate", { expression: "globalThis" });
    const done = await send("Runtime.callFunctionOn", { objectId: global.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true });
    if (done.exceptionDetails) throw new Error(done.exceptionDetails.exception?.description ?? done.exceptionDetails.text);
    return done.result.value as T;
  };
  /** Taps the row, then reads each frame: when messages show, and whether a loading line showed before them. */
  const openTimed = async (title: string) => {
    await inPage(`function (title) {
      document.querySelectorAll('[data-e2e="row"]').forEach((e) => e.removeAttribute("data-e2e"));
      const row = [...document.querySelectorAll('[data-testid="chat-row"]')].find((e) => e.getAttribute("aria-label").startsWith(title + ","));
      row.setAttribute("data-e2e", "row");
      window.__opened = performance.now();
      return true;
    }`, title);
    const seen = inPage<{ ms: number; loading: boolean }>(`function () {
      return new Promise((done) => {
        let loading = false;
        const frame = () => {
          const t = performance.now() - window.__opened;
          // Any loading or opening state shown on the way, as words or as a spinner's label (a reply working, or the list behind loading more, is not one).
          if (/Loading the conversation/.test(document.body.innerText) || [...document.querySelectorAll('[role="progressbar"]')]
            .some((e) => /^(Loading|Opening)(?! (more|settled) chats)/.test(e.getAttribute("aria-label") ?? "") && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) loading = true;
          // Shown, not only there: the list keeps its rows at opacity 0 while it settles.
          if ([...document.querySelectorAll('[data-testid^="message-"]')].some((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) return done({ ms: Math.round(t), loading });
          if (t > 6000) return done({ ms: -1, loading });
          requestAnimationFrame(frame);
        };
        frame();
      });
    }`);
    await tap('[data-e2e="row"]');
    return seen;
  };
  await sleep(4000);
  holdChatMs = 8000;
  const prefetched = await openTimed("Long chat");
  check("prefetchedChatOpensWithItsMessages", prefetched.ms >= 0 && prefetched.ms < 1500 && !prefetched.loading, prefetched);
  await shot("1b-prefetched-chat");
  await js(`history.back(), true`);
  await until(() => visible('[aria-label="New chat"]'), "back at the list", 20);
  const again = await openTimed("Long chat");
  check("chatOpenedAgainPaintsAtOnce", again.ms >= 0 && again.ms < 1500 && !again.loading, again);
  holdChatMs = 0;
  await js(`history.back(), true`);
  await until(() => visible('[aria-label="New chat"]'), "back at the list", 20);

  // --- What memory holds goes when the vault hides a word: on the change, and when the change stream comes back after
  // missing it. Perry's answers are held back meanwhile, so what the chat shows is only what memory kept.
  const words = ["e2e-secret-word-41", "e2e-secret-word-52"];
  const vaultChat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: vaultChat, title: `Vault chat ${words[0]}` });
  for (const word of words) {
    const before = (await app.messagesOf(vaultChat)).at(-1)?.createdAt ?? 0;
    await call("dashboard:sendChat", { key: KEY, id: vaultChat, text: `my code is ${word}` });
    await until(async () => { const last = (await app.messagesOf(vaultChat)).at(-1); return !(await app.getChat(vaultChat)).isRunning && last?.role === "assistant" && last.createdAt > before; }, `the reply about ${word}`, 60);
  }
  const vaultRow = `[...document.querySelectorAll('[data-testid="chat-row"]')].find((e) => e.getAttribute("aria-label").startsWith("Vault chat"))`;
  /** The chat's own words as shown: its visible messages and its header, not the list behind it. */
  const chatWords = () => js(`[...document.querySelectorAll('[data-testid^="message-"], [role="heading"]')].filter((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map((e) => e.innerText).join(" ")`) as Promise<string>;
  const openVaultChat = async () => {
    await until(async () => Boolean(await js(`(() => { const row = ${vaultRow}; if (!row) return false; row.setAttribute("data-e2e", "vault-row"); return true; })()`)), "the vault chat's row", 30);
    await tap('[data-e2e="vault-row"]');
    await until(async () => (await js(`location.pathname`) as string) === `/chat/${vaultChat}`, "the vault chat", 20);
  };
  const toList = async () => { await js(`history.back(), true`); await until(() => visible('[aria-label="New chat"]'), "back at the list", 20); };
  // Opened once: held in memory from then on (warm.ts), with both words in it.
  await openVaultChat();
  await until(async () => (await chatWords()).includes(words[1]), "the vault chat's words", 20);
  const heldBefore = await chatWords();
  await toList();
  await sleep(1500);
  /** The words kept on the phone's disk, of every chat. */
  const keptCopies = () => js(`Object.keys(localStorage).filter((key) => key.startsWith("perry.private.")).map((key) => localStorage.getItem(key)).join(" ")`) as Promise<string>;
  const keptBefore = await keptCopies();

  holdChatMs = 8000;
  await call("vault:save", { label: "E2E one", value: words[0], by: "owner", conversationId: vaultChat });
  await sleep(1500);
  const keptAtVault = await keptCopies();
  await openVaultChat();
  await sleep(1200);
  const afterVault = await chatWords();
  holdChatMs = 0;
  const hiddenOnce = await until(async () => { const now = await chatWords(); return now.includes("[saved in Logins & secrets]") && now.includes(words[1]); }, "Perry's answer, the word hidden", 30).then(() => true, () => false);
  const vaultAnswered = await chatWords();
  const keptAgain = await until(async () => (await keptCopies()).includes(words[1]), "the copy made again", 20).then(() => keptCopies(), () => "");
  check("vaultChangeDeletesWhatThePhoneKept", keptBefore.includes(words[0]) && keptAtVault === "" && keptAgain.includes(words[1]) && !keptAgain.includes(words[0]),
    { keptBefore: keptBefore.includes(words[0]), keptAtVault: keptAtVault.length, keptAgain: [keptAgain.includes(words[0]), keptAgain.includes(words[1])] });
  check("vaultChangeEmptiesWhatMemoryHeld", heldBefore.includes(words[0]) && !afterVault.includes(words[0]) && hiddenOnce && !vaultAnswered.includes(words[0]),
    { heldBefore: heldBefore.includes(words[0]), afterVault: afterVault.includes(words[0]), hiddenOnce, answeredHasWord: vaultAnswered.includes(words[0]) });
  await toList();
  await sleep(1500);

  // The change stream cut: the vault hides the other word unheard; the stream back.
  cutStream(true);
  await until(() => streams.size === 0, "the change stream cut", 10);
  await call("vault:save", { label: "E2E two", value: words[1], by: "owner", conversationId: vaultChat });
  holdChatMs = 8000;
  cutStream(false);
  const streamBack = await until(() => streams.size > 0, "the change stream back", 60).then(() => true, () => false);
  await sleep(1500);
  const keptAtReconnect = await keptCopies();
  await openVaultChat();
  await sleep(1200);
  const afterReconnect = await chatWords();
  holdChatMs = 0;
  const hiddenTwice = await until(async () => { const now = await chatWords(); return now.split("[saved in Logins & secrets]").length - 1 >= 2 && !now.includes(words[1]); }, "Perry's answer, both words hidden", 30).then(() => true, () => false);
  check("streamBackAfterMissedChangeEmptiesWhatMemoryHeld", streamBack && !afterReconnect.includes(words[1]) && hiddenTwice,
    { streamBack, afterReconnect: afterReconnect.includes(words[1]), hiddenTwice });
  const keptHidden = await until(async () => (await keptCopies()).includes("[saved in Logins & secrets]"), "the copy made again, both words hidden", 20).then(() => keptCopies(), () => "");
  check("streamBackDeletesWhatThePhoneKept", keptAtReconnect === "" && keptHidden !== "" && !words.some((word) => keptHidden.includes(word)), { keptAtReconnect: keptAtReconnect.length, keptHidden: keptHidden.length });
  await shot("1c-vault-hidden");
  await toList();

  // --- New chat, a reply streams in live, steer it, stop it ---------------------------------------------
  await tap('[aria-label="New chat"]');
  await until(() => visible('textarea[aria-label="Message"]'), "the new chat's composer", 20);
  await type('textarea[aria-label="Message"]', "SLOW please count");
  await tap('[aria-label="Send"]');
  await until(async () => (await js(`location.pathname`) as string).startsWith("/chat/") && !(await js(`location.pathname`) as string).endsWith("/new"), "the new chat to open", 30);
  const chatId = (await js(`location.pathname`) as string).split("/").pop()!;
  await until(() => visible('[data-testid="live-text"]'), "streamed words", 40);
  const sample1 = await js(`document.querySelector('[data-testid="live-text"]').innerText`) as string;
  await sleep(1500);
  const sample2 = await js(`document.querySelector('[data-testid="live-text"]')?.innerText ?? ""`) as string;
  check("replyStreamsLive", sample2.length > sample1.length && sample2.startsWith(sample1.trim().slice(0, 6)), { sample1, sample2 });
  await shot("2-streaming");
  await type('textarea[aria-label="Message, to steer the reply"]', "steer: also say hello");
  await tap('[aria-label="Send, to steer the reply"]');
  await until(async () => (await userMessages(chatId)).some((m: any) => m.text.includes("steer: also say hello")), "the steer to reach Perry", 20);
  const steerShown = await until(async () => /Added to the reply|Queued for|Queued ·|Sent to/.test(await text()), "the steer's delivery", 20).then(() => true, () => false);
  // The words above can be the first message's "Sent to": the steer's own row may land a moment later.
  // It is a turn being prepared first, then a steer in its place: read in that order, it is in one of the two.
  const turnsNow = () => app.turnsOf(chatId).filter((t: any) => String(t.prompt).includes("steer: also say hello"));
  const steersNow = () => rows("codexSteers").filter((s: any) => s.conversationId === chatId);
  await until(() => turnsNow().length > 0 || steersNow().length > 0, "the steer joined or queued", 20).catch(() => {});
  const queuedTurns = turnsNow();
  const steers = steersNow();
  check("sendingWhileReplyingSteers", steerShown && (steers.length > 0 || queuedTurns.length > 0), { steers: steers.length, turns: queuedTurns.map((t: any) => t.status) });
  notes.steer = steers.length ? "joined the running reply (codexSteers)" : "queued behind the reply";
  await shot("3-steer");
  await tap('[aria-label="Stop the reply"]');
  await until(async () => !(await app.getChat(chatId)).isRunning, "the reply to stop", 30);
  await until(async () => (await text()).includes("Stopped"), "Stopped shown", 20);
  check("stopEndsTheReply", true);
  await until(async () => !(await visible('[data-testid="live-reply"]')), "the live reply to go", 20);
  // What was typed and not sent waits for coming back to the chat.
  await type('textarea[aria-label="Message"]', "a draft to keep");
  await js(`history.back(), true`);
  await until(() => visible('[aria-label="New chat"]'), "back at the list", 20);
  await js(`history.forward(), true`);
  await until(() => visible('textarea[aria-label="Message"]'), "the chat again", 20);
  const draft = await js(`document.querySelector('textarea[aria-label="Message"]').value`);
  check("draftKeptWhenComingBack", draft === "a draft to keep", { draft });
  await clearComposer();

  // --- A turn that fails says so in turnErrorCopy's words (E26) -----------------------------------------
  await type('textarea[aria-label="Message"]', "REJECT this one");
  await tap('[aria-label="Send"]');
  await until(() => visible('[data-testid="turn-error"]'), "the turn error", 60);
  check("turnErrorShownWithCopy", /The engine couldn't finish this reply|The engine|Perry restarted|reply/.test(await js(`document.querySelector('[data-testid="turn-error"]').innerText`)));
  await shot("4-error");

  // --- A photo and a file, uploaded through generateUploadUrl + attachStorage (C8) ---------------------
  await tap('[aria-label="Add photos or files"]');
  let chosen = pickFile(join(fixtures, "photo.png"));
  await tapText("Photos");
  await chosen;
  await until(() => visible('[aria-label="Remove photo.png"]'), "the photo in the composer", 20);
  await tap('[aria-label="Add photos or files"]');
  chosen = pickFile(join(fixtures, "notes.txt"));
  await tapText("File");
  await chosen;
  await until(async () => (await text()).includes("notes.txt"), "the file in the composer", 20);
  await type('textarea[aria-label="Message"]', "here are two files");
  await tap('[aria-label="Send"]');
  await until(async () => (await userMessages(chatId)).some((m: any) => m.text === "here are two files"), "the message with files", 40);
  const withFiles = (await app.messagesOf(chatId)).find((m: any) => m.text === "here are two files");
  const attachments = rows("chatAttachments").filter((a: any) => a.conversationId === chatId);
  check("photoAndFileAttachedFromStorage", attachments.length === 2 && attachments.every((a: any) => a.storageId && !a.localPath) && withFiles?.attachments?.length === 2,
    { attachments: attachments.map((a: any) => [a.fileName, a.contentType, a.size]) });
  await until(async () => !(await app.getChat(chatId)).isRunning, "its reply", 60);
  await shot("5-attachments");

  // --- A voice note recorded elsewhere, attached: "Transcribing…", then the transcript turn (C9). No mic in a chat ----
  check("noMicInAChat", (await count('[aria-label="Voice note"]')) === 0);
  await tap('[aria-label="Add photos or files"]');
  chosen = pickFile(join(fixtures, "voice-note.webm"));
  await tapText("File");
  await chosen;
  await until(async () => (await text()).includes("voice-note.webm"), "the voice note in the composer", 20);
  await tap('[aria-label="Send"]');
  await until(async () => (await text()).includes("Transcribing…"), "Transcribing… shown", 30);
  await shot("6-transcribing");
  check("voiceNoteShowsTranscribing", true);
  await until(async () => (await userMessages(chatId)).some((m: any) => m.text.includes("please water the plants")), "the transcript in the message", 60);
  const voice = rows("chatAttachments").filter((a: any) => a.conversationId === chatId && /^voice-note\./.test(a.fileName));
  await until(async () => (await text()).includes("please water the plants"), "the transcript on screen", 30);
  check("voiceNoteTranscribedThenTurn", voice.length === 1 && voice[0].fileName === "voice-note.webm", voice.map((a: any) => [a.fileName, a.contentType, a.size]));
  await until(async () => !(await app.getChat(chatId)).isRunning, "the voice note's reply", 90);
  await shot("7-voice-done");

  // --- A send whose answer is lost: "Checking…", then sent once (E29, E30) ----------------------------
  // The chat lists the message only after that: listed first, there would be nothing to ask about.
  holdMessagesMs = 2000;
  dropNextSend = 1;
  const sendsBefore = sends.length;
  await type('textarea[aria-label="Message"]', "lost answer once");
  await tap('[aria-label="Send"]');
  await tap('[aria-label="Send"]').catch(() => {});
  await until(async () => (await userMessages(chatId)).some((m: any) => m.text === "lost answer once"), "the message to land", 40);
  await sleep(4000);
  holdMessagesMs = 0;
  const landed = (await userMessages(chatId)).filter((m: any) => m.text === "lost answer once").length;
  const requestIds = new Set(sends.slice(sendsBefore));
  const receipts = apiLog.filter((line) => line.includes("sendReceipt") && [...requestIds].some((id) => line.includes(id)));
  check("lostAnswerSendsOnceByRequestId", landed === 1 && requestIds.size === 1 && sends.length - sendsBefore === 1 && receipts.length >= 1,
    { landed, sendCalls: sends.length - sendsBefore, requestIds: requestIds.size, receipts: receipts.length });
  // Rows of the user's own message (the fake agent's reply quotes the text, so the page text has it twice).
  check("noDuplicateOnScreen", (await js(`[...document.querySelectorAll('[data-testid="message-user"], [data-testid="message-outgoing"]')].filter(e => e.innerText.includes("lost answer once")).length`)) === 1);
  notes.lostAnswerTrace = apiLog.filter((line) => /sendChat|sendReceipt/.test(line)).slice(-6);
  await until(async () => !(await app.getChat(chatId)).isRunning, "its reply", 60);

  // --- A reply that ends stays where it is while its saved copy comes: never gone, never there twice -----
  holdMessagesMs = 700;
  await type('textarea[aria-label="Message"]', "say it once");
  await tap('[aria-label="Send"]');
  const handover = await inPage<{ least: number; most: number; saved: boolean }>(`function () {
    return new Promise((done) => {
      const start = performance.now();
      let least = Infinity, most = 0, savedAt = 0;
      const frame = () => {
        const now = performance.now();
        const shown = (id) => [...document.querySelectorAll('[data-testid="' + id + '"]')].filter((e) => e.innerText.includes("reply to: say it once") && e.checkVisibility({ opacityProperty: true, visibilityProperty: true })).length;
        const saved = shown("message-assistant");
        const all = saved + shown("live-text");
        if (all || most) { least = Math.min(least, all); most = Math.max(most, all); }
        if (saved && !savedAt) savedAt = now;
        if ((savedAt && now - savedAt > 1500) || now - start > 60000) return done({ least: most ? least : 0, most, saved: savedAt > 0 });
        requestAnimationFrame(frame);
      };
      frame();
    });
  }`);
  holdMessagesMs = 0;
  check("finishedReplyNeitherBlinksNorDoubles", handover.saved && handover.least === 1 && handover.most === 1, handover);

  // --- To the background mid-reply and back: refetched, streamed once, nothing doubled (E23) ----------
  await type('textarea[aria-label="Message"]', "SLOW again");
  await tap('[aria-label="Send"]');
  await until(() => visible('[data-testid="live-text"]'), "streaming", 40);
  const hide = (state: "hidden" | "visible") => js(`(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${sel(state)} }); Object.defineProperty(document, "hidden", { configurable: true, get: () => ${state === "hidden"} }); document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
  await hide("hidden");
  await sleep(5000);
  await hide("visible");
  await until(async () => !(await app.getChat(chatId)).isRunning, "the slow reply to finish", 60);
  await sleep(3000);
  const finalReply = await app.lastReply(chatId);
  const onScreen = await text();
  check("backgroundRecoveryNoDuplicates", finalReply.includes("step 30.") && onScreen.split("step 30.").length - 1 === 1 && onScreen.split("SLOW again").length - 1 === 1
    && (await userMessages(chatId)).filter((m: any) => m.text === "SLOW again").length === 1, { tail: finalReply.slice(-40) });
  await shot("8-after-background");

  // --- A long chat: 50 newest, older pages on scrolling up, jump to latest (E28) -----------------------
  // The list renders only the rows near the screen, so the pages are read at the proxy, as the chat list's are.
  await seeding;
  const pagesBefore = messageCalls.length;
  const longPages = () => messageCalls.slice(pagesBefore).filter((c) => c.id === longChat).map((c) => c.paginationOpts.numItems);
  await go(`/chat/${longChat}`);
  await until(async () => (await count('[data-testid^="message-"]')) > 0, "the long chat", 60);
  const first = longPages();
  const toOldest = () => js(`(() => { const e = ${list}; e.scrollTop = 0; return e.scrollTop; })()`);
  for (let i = 0; i < 10 && !(await text()).includes("The start of this chat"); i++) {
    await toOldest();
    await sleep(1500);
  }
  // The page that came in kept what was on screen in place (E28): scroll up to it, the very first message.
  for (let i = 0; i < 5 && !/seed message 1\b/.test(await text()); i++) {
    await toOldest();
    await sleep(800);
  }
  const pages = longPages();
  const total = (await app.messagesOf(longChat)).length;
  const start = await text();
  check("longChatPagesOlderMessages", first[0] === 50 && Math.max(...pages) > 50 && start.includes("The start of this chat") && /seed message 1\b/.test(start),
    { first: first[0], pages: [...new Set(pages)], total, atStart: start.includes("The start of this chat") });
  const jump = await until(() => visible('[aria-label^="Jump to latest"]'), "Jump to latest", 10).then(() => true, () => false);
  await shot("9-long-chat-older");
  if (jump) await tap('[aria-label^="Jump to latest"]');
  await sleep(1500);
  const atLatest = await js(`(() => { const e = ${list}; return e.scrollHeight - e.scrollTop - e.clientHeight < 50; })()`);
  check("jumpToLatestShownWhenScrolledUp", jump && atLatest, { jump, atLatest });
  await shot("9-long-chat");

  // --- A chat waiting on an approval says "Approval" first, with what Perry wants; the banner counts it ----------
  const accessBefore = rows("installation")[0]?.defaultAccess ?? "supervised";
  await call("installation:setDefaultAccess", { access: "supervised" });
  const approvalChat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: approvalChat, title: "Approval wanted" });
  await call("dashboard:sendChat", { key: KEY, id: approvalChat, text: "RUN echo mobile-chats-approval" });
  let approval: { id: string } | undefined;
  await until(async () => Boolean(approval = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === approvalChat)), "the approval", 60);
  await go("/");
  const approvalRow = `[...document.querySelectorAll('[data-testid="chat-row"]')].find(e => e.getAttribute("aria-label").startsWith("Approval wanted,"))`;
  // The row says what Perry wants once the list's read of the approvals has come, and the banner counts it then too.
  await until(async () => Boolean(await js(`(() => { const row = ${approvalRow}; return Boolean(row && row.querySelector('[data-testid="chat-state-approval"]') && row.getAttribute("aria-label").includes("Perry wants to run a command") && document.querySelector('[data-testid="needs-you-banner"]')); })()`)), "the approval in the list, with what Perry wants", 40).catch(() => undefined);
  const approvalSeen = await js(`(() => { const row = ${approvalRow}; return { aria: row.getAttribute("aria-label"), status: row.querySelector('[data-testid^="chat-state-"]').innerText.trim(), text: row.innerText }; })()`) as { aria: string; status: string; text: string };
  check("approvalChatShowsApprovalFirst", approvalSeen.aria.startsWith("Approval wanted, Approval, Perry wants to run a command") && approvalSeen.status === "Approval" && approvalSeen.text.includes("Perry wants to run a command"), approvalSeen);
  await shot("12-approval-first");
  const banner = await js(`(() => { const e = document.querySelector('[data-testid="needs-you-banner"]'); return e ? { aria: e.getAttribute("aria-label"), text: e.innerText } : null; })()`) as { aria: string; text: string } | null;
  await tap('[data-testid="needs-you-banner"]');
  // The banner opens the Board tab, whose Needs you lane holds what waits.
  const openedBoard = await until(async () => (await js(`location.pathname`) as string).startsWith("/board"), "the Board from the banner", 20).then(() => true, () => false);
  check("needsYouBannerCountsAndOpensTheBoard", banner?.aria === "Needs you, 1 thing is waiting" && /Needs you · 1 thing is waiting/.test(banner.text) && openedBoard, { banner, openedBoard });
  await shot("13-board-from-banner");
  // Back on the list through the Chats tab, as a thumb would: the list stayed open with its reads live, and the banner
  // goes when nothing waits any more. No reload, whose banner would be missing only because the reads hadn't come yet.
  const chatsTab = await js(`(() => { const e = [...document.querySelectorAll('[role="tab"], a')].find((e) => e.innerText.trim().split("\\n")[0] === "Chats" && e.getBoundingClientRect().height > 0); if (!e) return false; e.setAttribute("data-e2e", "chats-tab"); return true; })()`) as boolean;
  if (chatsTab) await tap('[data-e2e="chats-tab"]');
  else await js(`history.back(), true`);
  const bannerBack = await until(() => visible('[data-testid="needs-you-banner"]'), "the banner on the list again", 20).then(() => true, () => false);
  await call("approvals:decide", { key: KEY, id: approval!.id, approved: false });
  const bannerGone = await until(async () => (await count('[data-testid="chat-row"]')) >= 20 && !(await visible('[data-testid="needs-you-banner"]')), "the list without the banner", 40).then(() => true, () => false);
  check("needsYouBannerHiddenWhenNothingWaits", bannerBack && bannerGone, { bannerBack, bannerGone });
  await until(async () => !(await app.getChat(approvalChat)).isRunning, "the declined reply to end", 60);
  await call("installation:setDefaultAccess", { access: accessBefore });

  // --- Where the app opens, as on a phone: where it was for a quarter of an hour, then New chat ----------------------
  const box = 'textarea[aria-label="Message"]';
  const path = () => js(`location.pathname`) as Promise<string>;
  const boxText = () => js(`document.querySelector('textarea[aria-label="Message"]')?.value ?? null`) as Promise<string | null>;
  /** The app closed and opened again from its icon, last used `minutes` ago, by a notification when `tapped`. */
  const launch = async (minutes: number, tapped?: object) => {
    await js(`(() => { window.beforeLaunch = true; return true; })()`);
    // Before the app's own code, after the old page has written where it was.
    await inPage(`function (state) { localStorage.setItem("e2e.launch", state); return true; }`, JSON.stringify({ minutes, phone: { opens: true, ...(tapped ? { launched: { id: "e2e", action: "open", data: tapped } } : {}) } }));
    const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      const { minutes, phone } = JSON.parse(localStorage.getItem("e2e.launch"));
      window.__perryPhone = phone;
      const place = JSON.parse(localStorage.getItem("perry.place") ?? "null");
      if (place) localStorage.setItem("perry.place", JSON.stringify({ ...place, at: Date.now() - minutes * 60000 }));
    })()` });
    await go("/");
    await until(async () => !(await js(`Boolean(window.beforeLaunch)`)) && (await js(`document.readyState`)) === "complete", "the app opened again", 20);
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await sleep(2500);
  };
  await go(`/chat/${chatId}`);
  await until(() => visible(box), "the chat", 30);
  await launch(5);
  const within = await path();
  await launch(16);
  const after = await path();
  const tabsShown = await js(`[...document.querySelectorAll('[role="tab"]')].filter((e) => { const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.height > 0 && top && (e === top || e.contains(top)); }).length`) as number;
  check("opensWhereItWasThenOnNewChat", within === `/chat/${chatId}` && after === "/chat/new" && await visible('[data-testid="new-chat-question"]') && tabsShown === 0, { within, after, tabsShown });
  await shot("20-opens-on-new-chat");
  await js(`history.back(), true`);
  const backAtChats = await until(async () => (await path()) === "/" && (await count('[data-testid="chat-row"]')) > 0, "Chats from New chat", 20).then(() => true, () => false);
  check("backFromNewChatIsChats", backAtChats);
  // An answer half written stays open however long the app was away: it is nowhere else.
  const later = `(() => { const real = Date.now; Date.now = () => real() + 16 * 60000; return true; })()`;
  const askingChat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:sendChat", { key: KEY, id: askingChat, text: "QUIET 90 ask me" });
  const turn = () => app.turnsOf(askingChat).find((item: any) => item.status === "running");
  await until(() => Boolean(turn()), "the turn that asks", 40);
  const { token } = JSON.parse(readFileSync(join(app.home, "runner.json"), "utf8")) as { token: string };
  await call("questions:request", { token, turnId: turn()!._id, nativeId: "mobile-chats-question", questions: [{ id: "which", header: "Which", question: "Which one should go first?", options: [{ label: "This one", description: "" }] }] });
  await go(`/chat/${askingChat}`);
  const ownWords = '[aria-label="Your answer to Which"]';
  await until(() => visible(ownWords), "the question", 30);
  await type(ownWords, "the green one");
  // Opened by its address, the page isn't yet the phone's, which is what goes to New chat.
  await js(`(() => { window.__perryPhone = { ...window.__perryPhone, opens: true }; return true; })()`);
  await hide("hidden");
  await js(later);
  await hide("visible");
  await sleep(2000);
  const halfWritten = { path: await path(), words: await visible(ownWords) ? await inPage<string>(`function (selector) { return document.querySelector(selector).value; }`, ownWords) : null };
  check("halfWrittenAnswerStaysOpen", halfWritten.path === `/chat/${askingChat}` && halfWritten.words === "the green one", halfWritten);
  await call("dashboard:stopChat", { key: KEY, id: askingChat });
  await until(async () => !(await app.getChat(askingChat)).isRunning, "the asking reply to stop", 60);
  await launch(16, { kind: "reply", chatId });
  const fromNotification = await path();
  check("notificationOpensWhatItIsAbout", fromNotification === `/chat/${chatId}`, { fromNotification });
  // Left open in the background for longer than that: New chat when it is back, and once only.
  await hide("hidden");
  await js(later);
  await hide("visible");
  const backAfterLong = await until(async () => (await path()) === "/chat/new", "New chat after a long time away", 10).then(() => true, () => false);
  check("backAfterAQuarterHourIsNewChat", backAfterLong && await visible('[data-testid="new-chat-question"]'), { path: await path() });

  // --- New chat: what is typed survives a restart; a long message has the whole width, over the row of controls ----
  await launch(16);
  await type(box, "a draft from before");
  await sleep(700);
  await launch(1);
  const draftAfterRestart = await boxText();
  await launch(16);
  check("draftSurvivesARestart", draftAfterRestart === "a draft from before" && (await boxText()) === "a draft from before", { draftAfterRestart });
  await clearComposer();
  const composerBoxes = () => js(`(() => { const of = (s) => { const r = [...document.querySelectorAll(s)].filter((e) => e.getBoundingClientRect().height > 0).pop().getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) }; }; return { box: of('textarea[aria-label="Message"]'), add: of('[aria-label="Add photos or files"]'), send: of('[aria-label="Send"]') }; })()`) as Promise<Record<"box" | "add" | "send", { left: number; right: number; top: number; bottom: number }>>;
  await type(box, "short");
  await sleep(500);
  const short = await composerBoxes();
  await shot("21-one-line");
  await send("Input.insertText", { text: " and then a message that goes on for long enough to need a second line, and after it a third one too" });
  await sleep(600);
  const long = await composerBoxes();
  await shot("22-long-message");
  const boxFits = await js(`(() => { const e = document.querySelector('textarea[aria-label="Message"]'); return e.scrollHeight <= e.clientHeight + 1; })()`) as boolean;
  await clearComposer();
  await sleep(500);
  const emptied = await composerBoxes();
  check("longMessageGoesOverTheRowOfControls",
    short.box.left >= short.add.right && short.box.right <= short.send.left && long.box.bottom <= long.add.top + 2 && long.box.left < short.box.left && long.box.right > short.box.right && boxFits
      && long.add.left === short.add.left && long.send.bottom === short.send.bottom && emptied.box.top === short.box.top, { short, long, emptied, boxFits });

  // --- The logo opens one sheet: the model, thinking and access go with the first message ----------------------------
  const settingsButton = '[aria-label^="Chat settings:"]';
  const settingsLabel = () => js(`[...document.querySelectorAll('[aria-label^="Chat settings:"]')].filter((e) => e.getBoundingClientRect().height > 0).pop()?.getAttribute("aria-label") ?? null`) as Promise<string | null>;
  const openSettings = async () => { await tap(settingsButton); await until(() => visible('[data-testid="chat-settings"]'), "Chat settings", 10); await sleep(400); };
  const closeSettings = async () => { await tap('[data-testid="chat-settings"] [aria-label="Close"]'); await until(async () => !(await visible('[data-testid="chat-settings"]')), "Chat settings closed", 10); };
  await openSettings();
  const offeredModels = await js(`[...document.querySelectorAll('[data-testid="chat-settings"] [role="radio"]')].map((e) => [e.getAttribute("aria-label"), e.getAttribute("aria-checked")])`) as Array<[string, string]>;
  const realModels = (await call<{ models: Array<{ name: string; engine: string }> }>("models:options", { key: KEY })).models;
  await shot("23-chat-settings");
  const tapModel = async (name: string) => {
    await inPage(`function (name) { for (const e of document.querySelectorAll('[data-testid="chat-settings"] [role="radio"]')) e.toggleAttribute("data-e2e", e.getAttribute("aria-label") === name); return true; }`, name);
    await tap('[data-testid="chat-settings"] [data-e2e]');
  };
  const heavy = offeredModels.find(([name]) => /heavy/i.test(name))?.[0] ?? "";
  await tapModel(heavy);
  await tap('[data-testid="chat-settings"] [aria-label="Thinking: High"]');
  await tap('[data-testid="chat-settings"] [aria-label="Access: Full access"]');
  await sleep(300);
  await shot("24-chat-settings-chosen");
  await closeSettings();
  check("settingsOfferOnlyWhatPerryReports", offeredModels.map(([name]) => name).sort().join("|") === realModels.map((model) => model.name).sort().join("|") && realModels.every((model) => model.engine === "grok"), { offeredModels, realModels });
  const labelChosen = await settingsLabel();
  const warned = (await text()).includes("Full access");
  await shot("25-full-access");
  await type(box, "which settings is this with");
  await tap('[aria-label="Send"]');
  await until(async () => /^\/chat\/(?!new)/.test(await path()), "the new chat to open", 30);
  const settingsChat = (await path()).split("/").pop()!;
  await until(async () => (await userMessages(settingsChat)).length > 0, "its first message at Perry", 30);
  const made = rows("conversations").find((c: any) => c._id === settingsChat);
  check("firstMessageTakesTheSettingsAlong", /heavy/i.test(made?.model ?? "") && made?.engine === "grok" && made?.effort === "high" && made?.access === "full" && warned, { made: made && { model: made.model, engine: made.engine, effort: made.effort, access: made.access }, labelChosen });
  await until(async () => !(await app.getChat(settingsChat)).isRunning, "its reply", 60);
  await until(() => visible(box), "the composer after its reply", 20);
  // The same control in the chat changes that chat.
  await openSettings();
  await tap('[data-testid="chat-settings"] [aria-label="Thinking: Low"]');
  const changed = await until(() => rows("conversations").find((c: any) => c._id === settingsChat)?.effort === "low", "the chat's new setting", 10).then(() => true, () => false);
  await closeSettings();
  check("openChatsSettingsChangeThatChat", changed, { label: await settingsLabel() });
  // Full access was for that chat alone: not for the next one in the same sitting, nor after a launch.
  await js(`history.back(), true`);
  await until(async () => (await path()) === "/", "Chats again", 15);
  await tap('[aria-label="New chat"]');
  await until(async () => (await path()) === "/chat/new" && await visible(settingsButton), "the next New chat", 15);
  const nextIsFull = (await text()).includes("Full access");
  await launch(16);
  await openSettings();
  // The sheet says what the chosen access means.
  const accessNext = await js(`document.querySelector('[data-testid="chat-settings"]').innerText`) as string;
  await closeSettings();
  check("fullAccessIsNotCarriedOver", !nextIsFull && /asks you before anything beyond it/.test(accessNext) && !/never asks/.test(accessNext) && !(await text()).includes("Full access"), { accessNext });

  // --- A refused first message taken back: its chat keeps what it was picked with, for the next one, once -----------
  await openSettings();
  await tapModel(heavy);
  await tap('[data-testid="chat-settings"] [aria-label="Thinking: High"]');
  await tap('[data-testid="chat-settings"] [aria-label="Access: Full access"]');
  await closeSettings();
  await call("pause:set", { key: KEY, paused: true });
  await type(box, "refused while paused");
  await tap('[aria-label="Send"]');
  await until(async () => /^\/chat\/(?!new)/.test(await path()), "the chat of the refused message", 30);
  const refusedChat = (await path()).split("/").pop()!;
  await until(() => visible('[aria-label="Remove"]'), "Remove on the refused message", 30);
  await tap('[aria-label="Remove"]');
  await call("pause:set", { key: KEY, paused: false });
  await sleep(500);
  const stillWarned = (await text()).includes("Full access");
  await type(box, "the next one in that chat");
  await tap('[aria-label="Send"]');
  await until(async () => (await userMessages(refusedChat)).length > 0, "the next message at Perry", 30);
  const withPicks = rows("conversations").find((c: any) => c._id === refusedChat);
  await until(async () => !(await app.getChat(refusedChat)).isRunning, "its reply", 60);
  // Changed on the computer since: the message after it doesn't bring the picks back.
  await call("dashboard:setChatAccess", { key: KEY, id: refusedChat, access: "supervised" });
  await type(box, "and one after it");
  await tap('[aria-label="Send"]');
  await until(async () => (await userMessages(refusedChat)).length > 1, "the message after it at Perry", 30);
  const afterChange = rows("conversations").find((c: any) => c._id === refusedChat)?.access;
  await until(async () => !(await app.getChat(refusedChat)).isRunning, "its reply", 60);
  check("takenBackFirstMessageLeavesItsPicks", stillWarned && withPicks?.access === "full" && withPicks?.effort === "high" && /heavy/i.test(withPicks?.model ?? "") && (await userMessages(refusedChat)).length === 2 && afterChange === "supervised",
    { stillWarned, withPicks: withPicks && { model: withPicks.model, effort: withPicks.effort, access: withPicks.access }, afterChange });

  // --- Two computers: each one's own models, only of engines that can answer there ---------------------------------
  // The second is a row like the runner's own, with a Codex that works and a Claude Code too old for Perry.
  const { _id: firstId, ...desk } = rows("runners")[0] as Record<string, any>;
  const secondId = `e2esc${String(firstId).slice(5)}`;
  const status = (kind: string, version: string, name: string) => ({ kind, version, installed: true, signedIn: true, models: [{ id: name.toLowerCase().replaceAll(" ", "-"), name, efforts: ["low", "high"], defaultEffort: "high", isDefault: true }], updatedAt: Date.now() });
  const columns = app.sql(`SELECT * FROM "doc_runners" LIMIT 1`)[0] as Record<string, unknown>;
  const second = { ...columns, _id: secondId, doc: JSON.stringify({ ...desk, name: "Home PC", token: `e2e-${Date.now()}`, hostname: "home-pc", engines: [status("codex", "99.0.0", "GPT Test"), status("claude", "1.0.0", "Claude Test")], lastSeenAt: Date.now() + 10 * 60_000 }) };
  // Both names short enough for the buttons side by side: this computer's own could be any length.
  app.sql(`UPDATE "doc_runners" SET doc = json_set(doc, '$.name', ?) WHERE _id = ?`, ["Desk", firstId]);
  const addSecond = () => {
    app.sql(`INSERT INTO "doc_runners" (${Object.keys(second).map((name) => `"${name}"`).join(",")}) VALUES (${Object.keys(second).map(() => "?").join(",")})`, Object.values(second) as any[]);
    app.sql(`INSERT INTO "_ids" (id, tbl) VALUES (?, 'runners')`, [secondId]);
  };
  const removeSecond = () => {
    app.sql(`DELETE FROM "doc_runners" WHERE _id = ?`, [secondId]);
    app.sql(`DELETE FROM "_ids" WHERE id = ?`, [secondId]);
  };
  addSecond();
  const offeredNow = () => js(`[...document.querySelectorAll('[data-testid="chat-settings"] [role="radio"]')].map((e) => e.getAttribute("aria-label"))`) as Promise<string[]>;
  await launch(16);
  await openSettings();
  await until(() => visible('[data-testid="chat-settings"] [aria-label="Runs on: Home PC"]'), "the choice of computers", 20);
  await tap('[data-testid="chat-settings"] [aria-label="Runs on: Home PC"]');
  await until(async () => { const names = await offeredNow(); return names.includes("GPT Test") && !names.some((name) => /grok/i.test(name)); }, "Home PC's models", 20).catch(() => {});
  const homePcOffers = await offeredNow();
  await shot("25-two-computers");
  // The other computer has nothing to answer with for a moment: the one picked is still said, with the way back to any.
  const enginesOfFirst = (engines: unknown) => app.sql(`UPDATE "doc_runners" SET doc = json_set(doc, '$.engines', json(?)) WHERE _id = ?`, [JSON.stringify(engines), firstId]);
  enginesOfFirst([]);
  // Opened afresh, as nothing tells the app of a row changed here.
  await closeSettings();
  await launch(16);
  await openSettings();
  await sleep(1500);
  const stays = await visible('[data-testid="chat-settings"] [aria-label="Runs on: Any"]');
  enginesOfFirst(desk.engines);
  if (stays) await tap('[data-testid="chat-settings"] [aria-label="Runs on: Any"]');
  await closeSettings();
  removeSecond();
  check("computerOffersOnlyWhatAnswersThere", homePcOffers.join("|") === "GPT Test" && stays, { homePcOffers, stays });

  // --- Projects: made here, what a new chat starts in, whose chats show; a chat moved, renamed and settled ---------
  const pill = '[data-testid="project-filter"]';
  const top = (selector: string) => inPage(`function (selector) { const e = [...document.querySelectorAll(selector)].filter((e) => e.getBoundingClientRect().height > 0).pop(); return e ? (e.getAttribute("aria-label") ?? "") + "|" + e.innerText : null; }`, selector) as Promise<string | null>;
  const sheet = async (id: string, shown = true) => { await until(async () => (await visible(`[data-testid="${id}"]`)) === shown, `${id} ${shown ? "open" : "closed"}`, 15); await sleep(400); };
  const rowLabels = () => js(`[...document.querySelectorAll('[data-testid="chat-row"]')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.getAttribute("aria-label"))`) as Promise<string[]>;
  const toChats = async () => { await js(`history.back(), true`); await until(async () => (await path()) === "/", "Chats", 15); await sleep(500); };
  const conversation = (id: string) => rows("conversations").find((c: any) => c._id === id);
  const projectNamed = (name: string) => rows("projects").find((p: any) => p.name === name);
  const makeProject = async (name: string, instructions: string) => {
    await tap(pill);
    await sheet("pick-project");
    await tap('[data-testid="pick-project"] [aria-label="New project"]');
    await sheet("project");
    await type('[data-testid="project-name"]', name);
    if (instructions) await type('[data-testid="project-instructions"]', instructions);
    await shot(`25a-new-project-${name.split(" ")[0]!.toLowerCase()}`);
    await tap('[data-testid="project"] [aria-label="Create"]');
    await sheet("project", false);
  };
  const showProject = async (label: string) => { await tap(pill); await sheet("pick-project"); await tap(`[data-testid="pick-project"] [aria-label=${sel(label)}]`); await sheet("pick-project", false); };
  await toChats();
  await makeProject("Harbour walk guide", "");
  await makeProject("Kitchen refit", "Prices always include fitting.");
  const kitchen = projectNamed("Kitchen refit")?._id as string;
  const harbour = projectNamed("Harbour walk guide")?._id as string;
  check("projectMadeAndShown", projectNamed("Kitchen refit")?.instructions === "Prices always include fitting." && Boolean(harbour) && Boolean((await top(pill))?.includes("Kitchen refit")) && (await text()).includes("stay in Kitchen refit"), { pill: await top(pill) });
  await shot("25b-project-without-chats");

  await tap('[aria-label="New chat"]');
  await until(() => visible('[data-testid="question-project"]'), "the question in the project", 15);
  const asksInProject = (await top('[data-testid="new-chat-question"]'))?.replace(/\s+/g, " ") ?? "";
  await shot("25c-new-chat-in-a-project");
  await type(box, "compare the counter quotes");
  await tap('[aria-label="Send"]');
  await until(async () => /^\/chat\/(?!new)/.test(await path()), "the project's chat to open", 30);
  const projectChat = (await path()).split("/").pop()!;
  await until(async () => (await userMessages(projectChat)).length > 0 && !(await app.getChat(projectChat)).isRunning, "its reply", 60);
  await until(() => visible('[data-testid="chat-line"]'), "the line under its title", 15);
  check("newChatStartsInTheProject", /What should we work on in Kitchen refit ?\?/.test(asksInProject) && conversation(projectChat)?.projectId === kitchen && (await top('[data-testid="chat-line"]')) === "|Kitchen refit", { asksInProject, projectId: conversation(projectChat)?.projectId, line: await top('[data-testid="chat-line"]') });
  await shot("25d-chat-in-a-project");

  await toChats();
  await until(async () => (await rowLabels()).length === 1, "only the project's chat", 15).catch(() => undefined);
  const narrowed = await rowLabels();
  check("pillNarrowsChatsToTheProject", narrowed.length === 1 && listCalls.some((c) => c.projectId === kitchen && c.cursor === null), { narrowed });
  await showProject("All projects");
  await until(async () => (await rowLabels()).length > 5, "every chat again", 15);
  const inAll = (await rowLabels()).find((label) => label.includes("Kitchen refit"));
  // Opened again, so nothing of the project is held, and Perry's answer held back: what shows is from the whole list.
  await js(`(() => { window.beforeLaunch = true; return true; })()`);
  await go("/");
  await until(async () => !(await js(`Boolean(window.beforeLaunch)`)) && (await rowLabels()).length > 5 && Boolean((await top(pill))), "every chat after opening again", 30);
  await sleep(1500);
  holdListMs = 6000;
  await showProject("Kitchen refit");
  const atOnce = await rowLabels();
  await shot("25e-project-at-once");
  holdListMs = 0;
  check("projectsChatsShowAtOnce", atOnce.length === 1, { atOnce });
  await showProject("All projects");
  holdListMs = 6000;
  await js(`(() => { window.beforeLaunch = true; return true; })()`);
  await go("/");
  await until(async () => !(await js(`Boolean(window.beforeLaunch)`)) && (await count('[data-testid="chat-row"]')) > 0, "the kept list", 20);
  const keptLabel = (await rowLabels()).find((label) => label.includes("Kitchen refit"));
  holdListMs = 0;
  check("rowsSayTheirProject", Boolean(inAll) && Boolean(keptLabel), { inAll, keptLabel });
  await tap('[aria-label="New chat"]');
  await until(() => visible(box), "New chat from every chat", 15);
  check("projectIsNotCarriedOver", !(await visible('[data-testid="question-project"]')) && (await text()).includes("No project"));

  // The chat's own menu, as the browser draws it: Move, Rename and Settle.
  await go(`/chat/${projectChat}`);
  await until(() => visible('[aria-label="Move to project"]'), "the chat's options", 30);
  const moveTo = async (label: string) => { await tap('[aria-label="Move to project"]'); await sheet("pick-project"); await tap(`[data-testid="pick-project"] [aria-label=${sel(label)}]`); await sheet("pick-project", false); };
  await moveTo("Harbour walk guide");
  const movedSaid = (await top('[data-testid="moved"]')) ?? "";
  const movedThere = await until(() => conversation(projectChat)?.projectId === harbour, "the chat moved", 10).then(() => true, () => false);
  await shot("25f-moved");
  await tapText("Undo");
  const movedBack = await until(() => conversation(projectChat)?.projectId === kitchen, "the chat moved back", 10).then(() => true, () => false);
  await moveTo("Take out of project");
  const takenOut = await until(() => conversation(projectChat)?.projectId === undefined, "the chat taken out", 10).then(() => true, () => false);
  await tapText("Undo");
  await until(() => conversation(projectChat)?.projectId === kitchen, "the chat back in it", 10);
  // A project with a computer of its own: undone, the chat is back on the one it ran on.
  const ranOn = conversation(projectChat)?.codexRunnerId;
  addSecond();
  app.sql(`UPDATE "doc_projects" SET doc = json_set(doc, '$.runnerId', ?) WHERE _id = ?`, [secondId, harbour]);
  await moveTo("Harbour walk guide");
  const onItsOwn = await until(() => conversation(projectChat)?.codexRunnerId === secondId, "the chat on the project's computer", 10).then(() => true, () => false);
  await tapText("Undo");
  const onItsComputer = await until(() => conversation(projectChat)?.projectId === kitchen && conversation(projectChat)?.codexRunnerId === ranOn, "the chat back on its computer", 10).then(() => true, () => false);
  app.sql(`UPDATE "doc_projects" SET doc = json_remove(doc, '$.runnerId') WHERE _id = ?`, [harbour]);
  removeSecond();
  check("undoGivesTheChatItsComputerBack", Boolean(ranOn) && onItsOwn && onItsComputer, { ranOn: Boolean(ranOn), onItsOwn, onItsComputer });
  check("moveWithUndo", movedSaid.includes("Moved to Harbour walk guide") && movedThere && movedBack && takenOut, { movedSaid, movedThere, movedBack, takenOut });

  const nameBox = '[data-testid="chat-name"]';
  await tap('[aria-label="Rename"]');
  await sheet("rename-chat");
  await shot("25g-rename");
  await js(`(() => { const e = document.querySelector('[data-testid="chat-name"]'); e.focus(); e.select(); return true; })()`);
  await send("Input.insertText", { text: "Counter quotes" });
  await tap('[data-testid="rename-chat"] [aria-label="Save"]');
  await sheet("rename-chat", false);
  check("renameFromTheMenu", conversation(projectChat)?.title === "Counter quotes" && Boolean((await top('[data-testid="chat-title"]'))?.includes("Counter quotes")), { title: conversation(projectChat)?.title });
  await tap('[aria-label="Rename"]');
  await sheet("rename-chat");
  await js(`(() => { const e = document.querySelector('[data-testid="chat-name"]'); e.focus(); e.select(); return true; })()`);
  await send("Input.insertText", { text: "Typed here" });
  await call("dashboard:renameChat", { key: KEY, id: projectChat, title: "Renamed elsewhere" });
  await tap('[data-testid="rename-chat"] [aria-label="Save"]');
  const renameSaid = await until(async () => (await text()).includes("renamed to “Renamed elsewhere” meanwhile"), "what happened to the name", 10).then(() => true, () => false);
  check("renameSaysItChangedMeanwhile", renameSaid && conversation(projectChat)?.title === "Renamed elsewhere" && await visible(nameBox), { title: conversation(projectChat)?.title });
  // Said once: saving again means it.
  await tap('[data-testid="rename-chat"] [aria-label="Save"]');
  await sheet("rename-chat", false);
  check("savingTheNameAgainMeansIt", conversation(projectChat)?.title === "Typed here", { title: conversation(projectChat)?.title });
  await call("dashboard:renameChat", { key: KEY, id: projectChat, title: "Renamed elsewhere" });

  // Opened from Chats, so Settle goes back there.
  await go("/");
  await until(async () => (await rowLabels()).some((label) => label.startsWith("Renamed elsewhere")), "the chat in the list", 30);
  await tap('[data-testid="chat-row"][aria-label^="Renamed elsewhere"]');
  await until(() => visible('[data-testid="chat-menu"] [aria-label="Settle"]'), "its options", 30);
  await sleep(500);
  await tap('[data-testid="chat-menu"] [aria-label="Settle"]');
  const settledAtChats = await until(async () => (await path()) === "/" && Boolean((await top('[data-testid="undo-bar"]'))?.includes("Renamed elsewhere")), "Chats with Undo", 10).then(() => true, () => false);
  await until(() => Boolean(conversation(projectChat)?.settledAt), "the chat settled", 10).catch(() => undefined);
  const wasSettled = Boolean(conversation(projectChat)?.settledAt);
  await shot("25h-settled");
  await tapText("Undo");
  const unsettled = await until(() => !conversation(projectChat)?.settledAt, "the chat back", 10).then(() => true, () => false);
  check("settleFromTheMenuGoesBackWithUndo", settledAtChats && wasSettled && unsettled, { settledAtChats, wasSettled, unsettled });

  await showProject("Kitchen refit");
  await tap('[data-testid="project-instructions-pill"]');
  await sheet("project");
  const instructionsThere = await js(`document.querySelector('[data-testid="project-instructions"]').value`) as string;
  await shot("25i-project");
  await js(`(() => { const e = document.querySelector('[data-testid="project-instructions"]'); e.focus(); e.select(); return true; })()`);
  await send("Input.insertText", { text: "Keep the budget under 9,000." });
  await tap('[data-testid="project"] [aria-label="Close"]');
  const askedFirst = await until(async () => (await text()).includes("Discard your changes?"), "the question before they go", 10).then(() => true, () => false);
  await tapText("Cancel");
  await sleep(500);
  await tap('[data-testid="project"] [aria-label="Save"]');
  await sheet("project", false);
  check("instructionsSavedAndAskedAbout", instructionsThere === "Prices always include fitting." && askedFirst && projectNamed("Kitchen refit")?.instructions === "Keep the budget under 9,000.", { instructionsThere, askedFirst, now: projectNamed("Kitchen refit")?.instructions });

  // Its one chat settled: the project says so and leads to it, and a search in it says where it looked.
  await call("settle:settleChat", { key: KEY, id: projectChat });
  const saysSettled = await until(async () => (await text()).includes("All settled") && Boolean((await top('[data-testid="settled-row"]'))?.includes("Settled (1)")), "the project's settled chat", 15).then(() => true, () => false);
  await shot("25j-project-all-settled");
  await tap('[role="button"][aria-label="Search chats"]');
  await until(() => visible('input[aria-label="Search chats"]'), "the search field", 10);
  await type('input[aria-label="Search chats"]', "zebra");
  const saysWhere = await until(async () => (await text()).includes("No chat in Kitchen refit has “zebra”"), "where it looked", 15).then(() => true, () => false);
  await tap('[role="button"][aria-label="Close search"]');
  await until(() => visible('[data-testid="settled-row"]'), "Settled again", 15);
  await tap('[data-testid="settled-row"]');
  const onlyIts = await until(async () => await js(`[...document.querySelectorAll('[data-testid="settled-chat"]')].filter((e) => e.checkVisibility()).length`) === 1, "only the project's settled chat", 15).then(() => true, () => false);
  await shot("25k-project-settled");
  check("projectLeadsToItsSettledChats", saysSettled && saysWhere && onlyIts, { saysSettled, saysWhere, onlyIts });
  await call("settle:unsettleChat", { key: KEY, id: projectChat });
  await toChats();

  // A message written for the project without a connection, the project deleted elsewhere meanwhile.
  await tap('[aria-label="New chat"]');
  await until(() => visible('[data-testid="question-project"]'), "New chat in the project", 15);
  offline = true;
  cutStream(true);
  await until(() => visible('[data-testid="waiting-line"]'), "the line that says it waits", 60);
  await type(box, "written for a project that goes");
  await tap('[aria-label="Send"]');
  await sleep(500);
  await call("projects:remove", { key: KEY, id: kitchen });
  offline = false;
  cutStream(false);
  const wentAnyway = await until(() => rows("conversations").find((c: any) => c.title?.startsWith("written for a project")), "the message at Perry", 90).then(() => true, () => false);
  const strayChat = rows("conversations").find((c: any) => c.title?.startsWith("written for a project"));
  check("messageForADeletedProjectStillGoes", wentAnyway && strayChat?.projectId === undefined, { wentAnyway, projectId: strayChat?.projectId });

  // Deleted here: its chats stay, and Chats shows all of them again.
  await go("/");
  await until(() => visible(pill), "Chats", 30);
  await call("projects:moveChat", { key: KEY, id: projectChat, projectId: harbour });
  await showProject("Harbour walk guide");
  await tap('[data-testid="project-instructions-pill"]');
  await sheet("project");
  await tap('[data-testid="project"] [aria-label="Delete project"]');
  const deleteAsks = await until(async () => (await text()).includes("What Perry remembers for it is deleted"), "the question before deleting", 10).then(() => true, () => false);
  await shot("25j-delete-project");
  await tap('[data-testid="action-sheet"] [aria-label="Delete project"]');
  await sheet("project", false);
  const showsAll = await until(async () => Boolean((await top(pill))?.includes("All projects")) && (await rowLabels()).length > 5, "every chat after deleting", 15).then(() => true, () => false);
  check("deletedProjectKeepsItsChats", deleteAsks && showsAll && !projectNamed("Harbour walk guide") && Boolean(conversation(projectChat)) && conversation(projectChat)?.projectId === undefined, { deleteAsks, showsAll });
  await tap('[aria-label="New chat"]');
  await until(() => visible(box), "New chat", 15);

  // --- An older Perry: the control it can't serve is left out, and messages still go ----------------------------
  older = true;
  await js(`(() => { localStorage.removeItem("perry.chat-options"); return true; })()`);
  await launch(16);
  const withoutControl = !(await visible(settingsButton));
  await js(`history.back(), true`);
  await until(async () => (await path()) === "/" && (await count('[data-testid="chat-row"]')) > 0, "Chats on an older Perry", 30);
  await sleep(1000);
  const withoutPill = !(await visible(pill));
  await tap('[aria-label="New chat"]');
  await until(() => visible(box), "New chat on an older Perry", 15);
  await type(box, "hello from an older Perry");
  await shot("26-older-perry");
  await tap('[aria-label="Send"]');
  await until(async () => /^\/chat\/(?!new)/.test(await path()), "the new chat on an older Perry", 30);
  const olderChat = (await path()).split("/").pop()!;
  await until(async () => (await userMessages(olderChat)).length > 0, "its first message at the older Perry", 30);
  check("olderPerryHidesWhatItCantServe", withoutControl && withoutPill && !(await visible(settingsButton)) && (await userMessages(olderChat)).length === 1, { withoutControl, withoutPill });
  await until(async () => !(await app.getChat(olderChat)).isRunning, "its reply", 60);
  older = false;

  // --- Without a connection messages are written, wait through a restart, and go in order when it is back -------
  await go(`/chat/${olderChat}`);
  await until(() => visible(box), "the chat", 30);
  await until(async () => (await text()).includes("Fake grok reply to: hello from an older Perry"), "its messages", 30);
  offline = true;
  cutStream(true);
  const waitingLine = await until(() => visible('[data-testid="waiting-line"]'), "the line that says it waits", 60).then(() => true, () => false);
  for (const words of ["written offline one", "written offline two"]) { await type(box, words); await tap('[aria-label="Send"]'); await sleep(400); }
  const marked = (await text()).split("Waiting for a connection").length - 1;
  await shot("27-offline-waiting");
  await launch(1);
  const keptWaiting = await until(async () => (await text()).includes("written offline two"), "the waiting messages after a restart", 20).then(() => true, () => false);
  const landedWhileAway = (await userMessages(olderChat)).length;
  offline = false;
  cutStream(false);
  await until(async () => (await userMessages(olderChat)).length === 3, "both messages at Perry", 90).catch(() => undefined);
  // A second copy of the last one would land after it.
  await sleep(3000);
  // As the app and the dashboard order them: what is saved, then what still waits for its turn.
  const order = (await userMessages(olderChat)).sort((x: any, y: any) => Number(Boolean(x.pending)) - Number(Boolean(y.pending)) || x.createdAt - y.createdAt).map((m: any) => m.text);
  check("offlineMessagesWaitAndGoInOrder", waitingLine && marked >= 2 && keptWaiting && landedWhileAway === 1 && order.join("|") === "hello from an older Perry|written offline one|written offline two", { waitingLine, marked, keptWaiting, landedWhileAway, order });
  await until(async () => !(await app.getChat(olderChat)).isRunning, "their replies", 90);
  await shot("28-back-online");

  // --- Cold start with Perry: the kept list at once, a thin line while Perry's list comes ---------------------
  holdListMs = 4000;
  listAnswers = 0;
  listCountFrom = Date.now();
  // The old page shows rows until the new one replaces it: wait for the new one.
  await js(`(() => { window.beforeColdStart = true; return true; })()`);
  await go("/");
  await until(async () => !(await js(`Boolean(window.beforeColdStart)`)), "the reload", 20);
  const keptFirst = await until(async () => (await count('[data-testid="chat-row"]')) >= 20 && listAnswers === 0, "the kept list before Perry's", 4).then(() => true, () => false);
  const lineShown = await until(async () => (await visible('[data-testid="progress-line"]')) && listAnswers === 0, "the progress line", 3).then(() => true, () => false);
  const spinnerWithCache = await js(`[...document.querySelectorAll('[role="progressbar"]')].filter(e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getAttribute("data-testid") !== "progress-line").length`) as number;
  await shot("14-cold-start-kept-list");
  holdListMs = 0;
  await until(async () => listAnswers > 0 && !(await visible('[data-testid="progress-line"]')), "Perry's list in place of the kept one", 30);
  listCountFrom = Infinity;
  check("coldStartPaintsKeptListBeforeLiveOne", keptFirst && lineShown && spinnerWithCache === 0, { keptFirst, lineShown, spinnerWithCache });

  // --- The app opened again on a chat: its last words at once, before Perry has answered ---------------------------
  await go(`/chat/${longChat}`);
  await until(async () => (await keptCopies()).includes(`Fake grok reply to: seed message ${process.env.LONG ?? 36}`), "the chat kept", 30).catch(() => undefined);
  const askedBefore = messageCalls.length;
  holdChatMs = 9000;
  const launchedAt = Date.now();
  await launch(1);
  // From the app opened again to the chat's last words on screen, with Perry's answer still held back.
  const lastWords = `Fake grok reply to: seed message ${process.env.LONG ?? 36}`;
  await until(async () => (await chatWords()).includes(lastWords), "the kept words", 9).catch(() => undefined);
  const openToWordsMs = Date.now() - launchedAt;
  const atLaunch = await chatWords();
  await shot("28-relaunch-kept-words");
  holdChatMs = 0;
  const thenAll = await until(() => js(`[...document.querySelectorAll('[data-testid^="message-"]')].length > 0`) as Promise<boolean>, "Perry's messages", 20).then(() => true, () => false);
  await until(async () => messageCalls.length > askedBefore, "the chat asked again", 20);
  await sleep(9000);
  const afterAnswer = await chatWords();
  check("relaunchShowsTheChatsLastWordsAtOnce", atLaunch.includes(`Fake grok reply to: seed message ${process.env.LONG ?? 36}`) && thenAll && afterAnswer.includes(`Fake grok reply to: seed message ${process.env.LONG ?? 36}`), { atLaunch: atLaunch.slice(-200), thenAll, openToWordsMs });

  // --- Cold start without Perry: the last list, read only, and the header saying why (E49) --------------------------
  offline = true;
  await go("/");
  await until(async () => (await text()).includes("as last seen"), "the offline list", 60);
  // The list draws its first rows, then the rest in batches: waited for, not counted at the first paint.
  const keptRows = await until(async () => (await count('[data-testid="chat-row"]')) >= 20, "the kept rows", 10).then(() => true, () => false);
  // The header says why a moment later, so a quick reconnect doesn't flash it. A gateway that answers for Perry (502) is a restart.
  await until(async () => (await text()).includes("Perry is restarting…"), "the header to say so", 20).catch(() => {});
  const offlineList = await text();
  check("offlineColdStartShowsLastList", keptRows && offlineList.includes("Perry is restarting…"), { rows: await count('[data-testid="chat-row"]'), text: offlineList.slice(0, 300) });
  await shot("10-offline");
  // The kept list holds no message words: Perry's vault can redact a message after the phone kept it.
  const keptHasNoWords = await js(`(() => { const kept = JSON.parse(localStorage.getItem("perry.chats") ?? "null"); return Boolean(kept?.chats?.length) && kept.chats.every((chat) => !("preview" in chat)); })()`) as boolean;
  // A copy an older build kept with each chat's last message: shown without it, and saved again without it.
  await js(`(() => { const kept = JSON.parse(localStorage.getItem("perry.chats")); kept.chats[0].preview = "OLD-KEPT-WORDS"; localStorage.setItem("perry.chats", JSON.stringify(kept)); return true; })()`);
  await go("/");
  await until(async () => (await text()).includes("as last seen"), "the offline list again", 60);
  const oldWords = { shown: (await text()).includes("OLD-KEPT-WORDS"), kept: await js(`(localStorage.getItem("perry.chats") ?? "").includes("OLD-KEPT-WORDS")`) as boolean };
  check("keptListHoldsNoMessageWords", keptHasNoWords && !oldWords.shown && !oldWords.kept, { keptHasNoWords, ...oldWords });
  // Only the newest words of the last five chats opened are on the phone's disk, though more were read, made ready and
  // opened (warm.ts, kept-messages.ts): no files, no tool's output. The outbox is left out: it keeps what the owner wrote
  // until Perry has it (outbox.ts). So are the chats' titles (the kept list), one of which is that chat's first message.
  const onDisk = await js(`Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]))`) as Record<string, string>;
  const copies = Object.entries(onDisk).filter(([name]) => name.startsWith("perry.private.")).map(([name, value]) => ({ id: name.slice("perry.private.".length), ...JSON.parse(value) as { messages: Array<Record<string, unknown>> } }));
  const elsewhere = Object.entries(onDisk).filter(([name]) => name !== "perry.outbox" && !name.startsWith("perry.private.")).map(([, value]) => value).join(" ");
  const savedWords = ["seed message", "Fake grok reply", "SLOW again", "here are two files"].filter((words) => elsewhere.includes(words));
  const lastOpened = (JSON.parse(onDisk["perry.opened"] ?? "{}") as { ids?: string[] }).ids ?? [];
  const fields = [...new Set(copies.flatMap((copy) => copy.messages.flatMap((message) => Object.keys(message))))].sort();
  const most = { messages: Math.max(0, ...copies.map((copy) => copy.messages.length)), letters: Math.max(0, ...copies.map((copy) => copy.messages.reduce((sum, message) => sum + String(message.text).length, 0))) };
  check("keepsOnlyTheLastFiveChatsNewestWords", savedWords.length === 0 && copies.length > 0 && copies.length <= 5 && lastOpened.length === 5 && copies.every((copy) => lastOpened.includes(copy.id))
    && fields.every((field) => ["attachmentKey", "createdAt", "id", "role", "runId", "text"].includes(field)) && most.messages === 20 && most.letters <= 30_000, { savedWords, bytesPerChat: copies.map((copy) => JSON.stringify(copy).length), copies: copies.length, lastOpened: lastOpened.length, fields, most });

  // --- Cold start without Perry and nothing kept: a plain offline state, never an endless "Loading chats" -------
  await js(`(() => { localStorage.removeItem("perry.chats"); return true; })()`);
  await go("/");
  await until(async () => (await text()).includes("Your chats show here once Perry is back"), "the offline state without a kept list", 60);
  await sleep(3000);
  // Only what shows: screens the page keeps hidden (the other tabs) can hold spinners of their own.
  const offlineSpinners = await js(`[...document.querySelectorAll('[role="progressbar"]')].filter(e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true })).length`) as number;
  const offlineText = await text();
  check("offlineWithoutKeptListShowsNoSpinner", offlineSpinners === 0 && !offlineText.includes("Loading chats") && (await count('[data-testid="chat-row"]')) === 0, { offlineSpinners, text: offlineText.slice(0, 300) });
  await shot("11-offline-nothing-kept");
  offline = false;

  // --- Unpaired: no words are left on the phone ------------------------------------------------------------------
  await go(`/chat/${longChat}`);
  await until(async () => (await keptCopies()) !== "", "a chat kept", 60);
  await go("/settings");
  await until(() => visible('[data-testid="settings-unpair"]'), "Settings", 30);
  await tap('[data-testid="settings-unpair"]');
  await until(() => visible('[data-testid="action-sheet"]'), "Unpair asks first", 10);
  await tap('[data-testid="action-sheet"] [aria-label="Unpair"]');
  await until(() => visible('input[aria-label="Pairing code"]'), "the pair screen again", 30);
  await sleep(1500);
  const leftBehind = await js(`Object.keys(localStorage).filter((key) => key.startsWith("perry.private.") || key === "perry.opened")`) as string[];
  check("unpairingLeavesNoWords", leftBehind.length === 0, { leftBehind });

  notes.pageErrors = pageErrors.slice(0, 20);
  check("noUncaughtPageErrors", pageErrors.length === 0, pageErrors.slice(0, 5));
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error));
  await diagnose().catch(() => {});
  notes.apiErrors = apiLog.slice(-30);
} finally {
  // Its profile is deleted once Chrome has really gone.
  await phone?.close();
  proxy?.close();
  for (const dir of [world, fixtures]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const passed = await app.finish();
  process.exit(passed ? 0 : 1);
}
