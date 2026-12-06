// The phone app's chat edge cases (the apps plan's E23–E39 and E49–E54) that ../mobile-chats does not already
// drive: its Expo web export in headless Chrome against a throwaway production Perry, the real runner driving the
// fake Grok agent, and a proxy that can cut, stall or hold what goes through it. See README.md.
import type { ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const SERVER = resolve(process.env.PERRY_E2E_SERVER ?? REPO);
const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "apps-chats"));
mkdirSync(OUT, { recursive: true });
const WEB = resolve(webExport(REPO, join(OUT, "web")));
const fixtures = mkdtempSync(join(tmpdir(), "apps-chats-files-"));
writeFileSync(join(fixtures, "photo.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAZElEQVR4nO3PUQkAIBTAwBfFqEYzmiH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY8dgEi+oDxY5fNlAAAAABJRU5ErkJggg==", "base64"));
writeFileSync(join(fixtures, "notes.txt"), "Shopping list: milk, eggs.\n");
writeFileSync(join(fixtures, "voice-note.webm"), Buffer.alloc(2048, 1));
const many = Array.from({ length: 11 }, (_, i) => { const path = join(fixtures, `page-${i + 1}.txt`); writeFileSync(path, `page ${i + 1}\n`); return path; });
const huge = join(fixtures, "huge.bin");
writeFileSync(huge, Buffer.alloc(51 * 1024 * 1024, 1));
const { perry, FAKE_AGENT, sleep } = await import(join(SERVER, "artifacts", "engine-acp", "harness.ts"));

// --- The runner's world: only the fake Grok, a home of its own ------------------------------------------
const world = mkdtempSync(join(tmpdir(), "apps-chats-world-"));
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
  name: "apps-chats", outDir: OUT, engine: "grok", runnerEnv,
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(SERVER, "artifacts", "choose-engine", "embedding.mjs")).href}`,
    PERRY_WHATSAPP_VOICE_WORKER: join(HERE, "failing-voice-worker.mjs"),
    PERRY_VOICE_MODEL: "fake",
  },
});
const { BASE, KEY, check, until, notes, rows, sql } = app;
const call = app.call as <T = unknown>(path: string, args: Record<string, unknown>) => Promise<T>;
const procs: ChildProcess[] = [];
let phone: Phone | undefined;
let diagnose: () => Promise<void> = async () => {};
let proxy: ReturnType<typeof createServer> | undefined;
const held: ServerResponse[] = [];

try {
  procs.push(app.start("server"));
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  procs.push(app.start("runner"));
  await until(async () => (await app.computers()).some((c: any) => c.online && c.engines.some((e: any) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);

  // --- Seed: every kind of chat the list labels, one Perry hides, and the states the list shows ----------
  const titled = async (title: string) => { const id = await call<string>("dashboard:createChat", { key: KEY }); await call("dashboard:renameChat", { key: KEY, id, title }); return id; };
  await call("contacts:learn", { items: [
    { channel: "whatsapp", externalId: "447700900001", kind: "person", name: "Sam Guest" },
    { channel: "whatsapp", externalId: "120363000000@g.us", kind: "group", name: "Book club" },
  ] });
  const contact = (externalId: string) => rows("contacts").find((row: any) => row.externalId === externalId)!._id;
  const guestChat = await call<string>("conversations:create", { channel: "whatsapp", externalId: "447700900001", threadId: "apps-chats-guest", title: "Sam Guest", contactId: contact("447700900001") });
  await call<string>("conversations:create", { channel: "whatsapp", externalId: "120363000000@g.us", threadId: "apps-chats-group", title: "Book club", contactId: contact("120363000000@g.us") });
  await call("notes:createLive", { key: KEY });
  const project = await call<string>("projects:create", { key: KEY, name: "Garden" });
  const projectChat = await titled("Garden plan");
  await call("projects:moveChat", { key: KEY, id: projectChat, projectId: project });
  const job = await call<string>("jobs:saveFromDashboard", { key: KEY, name: "Morning brief", prompt: "Write a short morning brief for me.", schedule: "0 9 * * *" });
  const jobChat = await titled("Morning brief");
  // The chat a job's results collect in, as its first run would make it.
  sql(`UPDATE "doc_conversations" SET doc = json_set(doc, '$.jobId', ?) WHERE _id = ?`, [job, jobChat]);
  const failedChat = await titled("Broken one");
  await call("dashboard:sendChat", { key: KEY, id: failedChat, text: "REJECT this one" });
  await until(async () => { const chat = await app.getChat(failedChat); return !chat.isRunning && Boolean(chat.lastError); }, "the failed turn", 60);
  // A reply that lands after the owner last looked, as one that finishes while the app is closed (E25).
  const doneChat = await titled("Done one");
  await app.exchange(doneChat, "hello there");
  await call("dashboard:markChatSeen", { key: KEY, id: doneChat });
  await sleep(50);
  await app.exchange(doneChat, "and again");
  const workingChat = await titled("Slow one");

  // --- The app and Perry on one origin, with a proxy that can cut, stall or hold ------------------------
  const knobs = { version: null as number | null, cutUploadsUntil: 0, stallUploads: false, holdNextSend: 0 };
  const uploads: Array<{ ticket: string; at: number }> = [];
  const uploadUrls: number[] = [];
  const sendLog: string[] = [];
  proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/version" && knobs.version !== null) {
      // Perry's own answer, as a Perry of another API version would give it (C5).
      const apiVersion = knobs.version;
      void fetch(`${BASE}/api/version`).then((answer) => answer.json()).then((version) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...version, apiVersion }));
      }, () => { res.writeHead(502); res.end(); });
      return;
    }
    if (!url.pathname.startsWith("/api/")) return serveExport(WEB, url.pathname, res);
    if (url.pathname === "/api/backend/storage/upload") {
      uploads.push({ ticket: url.searchParams.get("ticket") ?? "", at: Date.now() });
      // The connection drops partway through the file (E35).
      if (Date.now() < knobs.cutUploadsUntil) { req.once("data", () => req.socket.destroy()); return; }
      // Never answered: the app is closed while it waits (E50).
      if (knobs.stallUploads) { req.resume(); held.push(res); return; }
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      let hold = false;
      if (url.pathname === "/api/backend/call") {
        try {
          const parsed = JSON.parse(body.toString());
          if (parsed.path === "dashboard:generateUploadUrl") uploadUrls.push(Date.now());
          if (parsed.path === "dashboard:sendChat") { sendLog.push(parsed.args.text); if (knobs.holdNextSend > 0) { knobs.holdNextSend--; hold = true; } }
        } catch { /* Not JSON: passed on as it is. */ }
      }
      const upstream = httpRequest(`${BASE}${req.url}`, { method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => {
        // Perry has the message; its answer never reaches the phone, and the app is closed meanwhile (E50).
        if (hold) { answer.resume(); held.push(res); return; }
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on("error", () => { try { res.writeHead(502); res.end(); } catch { /* Already answered or gone. */ } });
      res.on("close", () => { if (!hold) upstream.destroy(); });
      upstream.end(body);
    });
  });
  await new Promise<void>((resolve) => proxy!.listen(0, "127.0.0.1", resolve));
  const ORIGIN = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until });
  const { send, js, shot, visible, tap, type, tapText, text, count, go, pickFile, pageErrors, sel, listeners } = phone;
  diagnose = async () => { notes.failedAt = await phone!.diagnose(); await shot("failure").catch(() => {}); };
  const pickFiles = (paths: string[]) => new Promise<void>((resolve) => {
    const listener = async (message: any) => {
      if (message.method !== "Page.fileChooserOpened") return;
      listeners.splice(listeners.indexOf(listener), 1);
      await send("DOM.setFileInputFiles", { files: paths, backendNodeId: message.params.backendNodeId });
      resolve();
    };
    listeners.push(listener);
  });
  const rowLabel = (title: string) => js(`[...document.querySelectorAll('[data-testid="chat-row"]')].map(e => e.getAttribute("aria-label")).find(l => l.startsWith(${sel(title + ",")})) ?? null`) as Promise<string | null>;
  const rowState = (title: string) => js(`(() => { const row = [...document.querySelectorAll('[data-testid="chat-row"]')].find(e => e.getAttribute("aria-label").startsWith(${sel(title + ",")})); const s = row?.querySelector('[data-testid^="chat-state-"]'); return s ? { kind: s.getAttribute("data-testid").slice(11), text: s.innerText.trim() } : null; })()`) as Promise<{ kind: string; text: string } | null>;
  const toList = async () => { await go("/"); await until(async () => (await count('[data-testid="chat-row"]')) > 0, "the chat list", 60); };
  // The composer is drawn at once, and works once the chat has loaded.
  const openChat = async (id: string) => {
    await go(`/chat/${id}`);
    await until(async () => (await visible('textarea[aria-label="Message"]')) && !(await text()).includes("Loading the conversation")
      && await js(`!document.querySelector('textarea[aria-label="Message"]').readOnly`), "the chat's composer", 60);
  };
  const userMessages = async (chat: string) => (await app.messagesOf(chat)).filter((m: any) => m.role === "user");

  // --- Paired as a phone through its own pair screen -------------------------------------------------------
  await send("Page.navigate", { url: ORIGIN });
  await until(() => visible('input[aria-label="Pairing code"]'), "the pair screen", 60);
  const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
  await type('input[aria-label="Pairing code"]', code);
  await type(`input[aria-label="Perry's address"]`, ORIGIN);
  await tapText("Pair");
  await until(async () => (await count('[data-testid="chat-row"]')) > 0, "the chat list", 60);

  // --- The list: labels, Riff hidden, states in words (E25, E31–E33) ---------------------------------------
  await until(async () => Boolean(await rowLabel("Done one")), "the seeded chats", 30);
  const guestLabel = await rowLabel("Sam Guest");
  const groupLabel = await rowLabel("Book club");
  check("guestAndGroupChatsLabelledReadOnly", Boolean(guestLabel?.includes("Guest · read only") && groupLabel?.includes("Group · read only")), { guestLabel, groupLabel });
  const projectLabel = await rowLabel("Garden plan");
  const jobLabel = await rowLabel("Morning brief");
  const riffShown = (await text()).includes("Riff document");
  check("projectLabelledJobAndRiffHidden", Boolean(projectLabel?.includes("Project") && !jobLabel && !riffShown), { projectLabel, jobLabel, riffShown });
  const failed = await rowState("Broken one");
  const done = await rowState("Done one");
  const doneBold = await js(`(() => { const row = [...document.querySelectorAll('[data-testid="chat-row"]')].find(e => e.getAttribute("aria-label").startsWith("Done one,")); const title = [...row.querySelectorAll("div")].find(e => e.innerText.trim() === "Done one" && !e.children.length); return title ? Number(getComputedStyle(title).fontWeight) >= 600 || /SemiBold/.test(getComputedStyle(title).fontFamily) : false; })()`);
  const readRow = await rowState("Garden plan");
  const unseenRows = await js(`[...document.querySelectorAll('[data-testid="chat-row"]')].filter(e => /, New reply,|, Failed,/.test(e.getAttribute("aria-label")) ).length`) as number;
  const badge = await js(`[...document.querySelectorAll('[role="tab"]')].find(e => e.innerText.startsWith("Chats"))?.innerText.replace("Chats", "").trim() ?? ""`) as string;
  const dots = await js(`[...document.querySelectorAll('[data-testid="chat-row"] div')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.width <= 10 && r.height <= 10 && !e.innerText && getComputedStyle(e).borderRadius !== "0px" && getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)"; }).length`);
  check("statesInWordsNotDots", failed?.kind === "failed" && failed.text.includes("Failed") && done?.kind === "done" && done.text.includes("New reply") && doneBold === true && readRow === null && dots === 0,
    { failed, done, doneBold, readRow, dots, doneAria: await rowLabel("Done one") });
  // Done one's reply came after the owner looked; so did Broken one's failed reply. Both count.
  check("unseenReplyBadgesTheChatsTab", badge === "2" && unseenRows === 2, { badge, unseenRows });
  await shot("1-list-labels");

  // A reply under way: the list says Working with a spinner, and the open chat redraws at most ten times a second (E24).
  await call("dashboard:sendChat", { key: KEY, id: workingChat, text: "SLOW please count" });
  await until(async () => (await rowState("Slow one"))?.kind === "working", "Working in the list", 40);
  const working = await rowState("Slow one");
  const spinner = await js(`(() => { const row = [...document.querySelectorAll('[data-testid="chat-row"]')].find(e => e.getAttribute("aria-label").startsWith("Slow one,")); return Boolean(row.querySelector('[role="progressbar"]')); })()`);
  check("workingShowsSpinnerAndWord", working?.text.startsWith("Working") === true && spinner === true, { working, spinner, aria: await rowLabel("Slow one") });
  await shot("2-working");
  await go(`/chat/${workingChat}`);
  await until(() => visible('[data-testid="live-text"]'), "streamed words", 40);
  const redraws = await js(`new Promise((resolve) => { let n = 0; const target = document.querySelector('[data-testid="live-reply"]'); const seen = new MutationObserver(() => { n++; }); seen.observe(target, { subtree: true, childList: true, characterData: true }); const start = document.querySelector('[data-testid="live-text"]').innerText.length; setTimeout(() => { seen.disconnect(); resolve({ n, grew: document.querySelector('[data-testid="live-text"]')?.innerText.length - start }); }, 3000); })`) as { n: number; grew: number };
  check("liveReplyRedrawsAtMostTenTimesASecond", redraws.grew > 0 && redraws.n <= 33, redraws);
  await call("dashboard:stopChat", { key: KEY, id: workingChat });
  await until(async () => !(await app.getChat(workingChat)).isRunning, "the slow reply to stop", 30);

  // --- Guest chats are read only; a deep link opens a chat, and an approval link opens the Board (E31, E32, E52) ---
  await go(`/chat/${guestChat}`);
  await until(async () => (await text()).includes("Perry's chat with Sam Guest"), "the guest chat", 40);
  check("guestChatReadOnly", (await count('textarea[aria-label="Message"]')) === 0 && (await text()).includes("Read only"));
  await shot("3-guest-read-only");
  await go(`/chat/${projectChat}`);
  const linked = await until(async () => (await visible('textarea[aria-label="Message"]')) && (await text()).includes("Garden plan"), "the deep-linked chat", 40).then(() => true, () => false);
  await go("/approval/not-a-real-one");
  const approvalLink = await until(async () => (await js(`location.pathname`) as string).startsWith("/board"), "the Board from the approval link", 40).then(() => true, () => false);
  check("deepLinksOpenTheItem", linked && approvalLink, { linked, approvalLink, at: await js(`location.href`) });

  // --- Limits, said before anything is uploaded (E34) --------------------------------------------------------
  await openChat(projectChat);
  const noSendWhenEmpty = await js(`document.querySelector('[aria-label="Send"]')?.getAttribute("aria-disabled") === "true" || document.querySelector('[aria-label="Send"]')?.disabled === true`);
  const urlsBefore = uploadUrls.length;
  await tap('[aria-label="Add photos or files"]');
  let chosen = pickFiles(many);
  await tapText("File");
  await chosen;
  await until(async () => (await text()).includes("up to 10 files"), "the 10-file limit", 20);
  const tooMany = (await text()).match(/A message can have up to 10 files[^.]*\./)?.[0];
  const chips = await count('[aria-label^="Remove page-"]');
  await openChat(projectChat);
  await tap('[aria-label="Add photos or files"]');
  chosen = pickFiles([huge]);
  await tapText("File");
  await chosen;
  await until(async () => (await text()).includes("50 MB limit"), "the 50 MB limit", 30);
  const tooBig = (await text()).match(/huge\.bin is over the 50 MB limit\./)?.[0];
  check("limitsSaidBeforeUpload", noSendWhenEmpty && chips === 10 && Boolean(tooMany?.includes("1 was left out")) && Boolean(tooBig) && uploadUrls.length === urlsBefore, { noSendWhenEmpty, chips, tooMany, tooBig, uploadsAsked: uploadUrls.length - urlsBefore });
  await shot("4-limits");

  // --- An upload cut off partway is sent again to the same address (E35, E36) ---------------------------------
  await openChat(projectChat);
  const [uploadsBefore, urlsBeforeCut] = [uploads.length, uploadUrls.length];
  await tap('[aria-label="Add photos or files"]');
  chosen = pickFile(join(fixtures, "notes.txt"));
  await tapText("File");
  await chosen;
  await until(async () => (await text()).includes("notes.txt"), "the file in the composer", 20);
  await type('textarea[aria-label="Message"]', "after a cut");
  // Long enough that a browser's own retry of a reset socket, at once, is cut too: the app's comes a second later.
  knobs.cutUploadsUntil = Infinity;
  await tap('[aria-label="Send"]');
  await until(() => uploads.length > uploadsBefore, "the first upload", 20);
  knobs.cutUploadsUntil = uploads[uploadsBefore]!.at + 400;
  await until(async () => (await userMessages(projectChat)).some((m: any) => m.text === "after a cut"), "the message after the cut upload", 40);
  const posts = uploads.slice(uploadsBefore);
  const attached = rows("chatAttachments").filter((a: any) => a.conversationId === projectChat && a.fileName === "notes.txt");
  const gap = posts.length > 1 ? posts.at(-1)!.at - posts[0]!.at : 0;
  check("cutUploadRetriedOnTheSameAddress", posts.every((post) => post.ticket === posts[0]!.ticket) && gap >= 800 && uploadUrls.length - urlsBeforeCut === 1 && attached.length === 1 && Boolean(attached[0].storageId),
    { posts: posts.length, tickets: new Set(posts.map((post) => post.ticket)).size, gapMs: gap, urlsAsked: uploadUrls.length - urlsBeforeCut, attached: attached.length });
  await until(async () => !(await app.getChat(projectChat)).isRunning, "its reply", 60);

  // --- The app closed mid-upload: not sent on the next launch, with Retry; the file is gone, so it says so (E50) ---
  knobs.stallUploads = true;
  await tap('[aria-label="Add photos or files"]');
  chosen = pickFile(join(fixtures, "photo.png"));
  await tapText("Photos");
  await chosen;
  await until(async () => (await text()).includes("photo.png") || (await count("img")) > 0, "the photo in the composer", 20);
  await type('textarea[aria-label="Message"]', "killed mid upload");
  await tap('[aria-label="Send"]');
  await until(async () => /Uploading/.test(await text()), "the upload under way", 20);
  await shot("5-uploading");
  await toList();
  knobs.stallUploads = false;
  for (const res of held.splice(0)) res.destroy();
  await until(async () => (await rowState("Garden plan"))?.text === "Not sent", "Not sent in the list", 30);
  check("killedUploadNotSentInTheList", true, await rowLabel("Garden plan"));
  await shot("6-not-sent-list");
  await openChat(projectChat);
  await until(async () => (await text()).includes("The app closed before this was sent."), "the unsent message in its chat", 20);
  const retryShown = await js(`[...document.querySelectorAll('[role="button"]')].some(e => e.innerText.trim() === "Retry")`);
  const sentBeforeRetry = (await userMessages(projectChat)).some((m: any) => m.text === "killed mid upload");
  await shot("7-not-sent-chat");
  await tapText("Retry");
  // A file the browser kept (a data: address) goes on Retry; one it let go with the page (blob:) says it is gone.
  await until(async () => (await text()).includes("no longer on the phone") || (await userMessages(projectChat)).some((m: any) => m.text === "killed mid upload"), "Retry to settle", 30);
  const gone = (await text()).includes("no longer on the phone");
  const landed = (await userMessages(projectChat)).filter((m: any) => m.text === "killed mid upload").length;
  check("killedUploadFailedWithRetry", retryShown === true && !sentBeforeRetry && (gone ? landed === 0 : landed === 1), { gone, landed });
  await shot("7-after-retry");
  if (gone) {
    await tapText("Remove");
    await until(async () => !(await text()).includes("killed mid upload"), "the unsent message removed", 10);
  } else await until(async () => !(await app.getChat(projectChat)).isRunning, "its reply", 60);

  // --- Closed while the answer to a send was on its way: Perry has it, so it shows once and not as unsent (E30, E50) --
  knobs.holdNextSend = 1;
  const sendsBefore = sendLog.length;
  await type('textarea[aria-label="Message"]', "answer held");
  await tap('[aria-label="Send"]');
  await until(() => sendLog.length > sendsBefore, "the send to reach Perry", 20);
  await until(async () => (await userMessages(projectChat)).some((m: any) => m.text === "answer held"), "Perry to have it", 20);
  await toList();
  for (const res of held.splice(0)) res.destroy();
  await sleep(2000);
  const listAfter = await rowState("Garden plan");
  await openChat(projectChat);
  await until(async () => (await text()).includes("answer held"), "the held message in its chat", 20);
  await sleep(1500);
  const heldRows = await js(`[...document.querySelectorAll('[data-testid="message-user"], [data-testid="message-outgoing"]')].filter(e => e.innerText.includes("answer held")).length`);
  check("closedBeforeAnswerShownOnceNotUnsent", listAfter?.text !== "Not sent" && heldRows === 1 && !(await text()).includes("Not sent") && sendLog.slice(sendsBefore).filter((t) => t === "answer held").length === 1
    && (await userMessages(projectChat)).filter((m: any) => m.text === "answer held").length === 1, { listAfter, heldRows, sends: sendLog.slice(sendsBefore) });
  await until(async () => !(await app.getChat(projectChat)).isRunning, "its reply", 60);

  // --- A voice note whose transcription fails: Transcribing…, then the audio kept and Perry told (E39) -------
  await tap('[aria-label="Add photos or files"]');
  const picked = pickFile(join(fixtures, "voice-note.webm"));
  await tapText("File");
  await picked;
  await until(async () => (await text()).includes("voice-note.webm"), "the voice note in the composer", 20);
  await tap('[aria-label="Send"]');
  const transcribing = await until(async () => (await text()).includes("Transcribing…"), "Transcribing… shown", 30).then(() => true, () => false);
  await until(async () => (await userMessages(projectChat)).some((m: any) => m.text.includes("Voice transcription unavailable")), "Perry told it couldn't be transcribed", 60);
  const voice = rows("chatAttachments").filter((a: any) => a.conversationId === projectChat && /^voice-note\./.test(a.fileName));
  const told = (await userMessages(projectChat)).find((m: any) => m.text.includes("Voice transcription unavailable"));
  await until(async () => (await text()).includes("Voice note"), "the voice note kept on screen", 20);
  check("failedTranscriptionKeepsAudioAndTellsPerry", transcribing && voice.length === 1 && Boolean(voice[0].storageId) && /playable original is attached/.test(told?.text ?? "") && (told as any)?.attachments?.length === 1,
    { transcribing, voice: voice.map((a: any) => [a.fileName, a.contentType]), told: told?.text.slice(0, 160) });
  await shot("8-voice-failed");
  await until(async () => !(await app.getChat(projectChat)).isRunning, "the voice note's reply", 90);

  // --- Light and dark, and 44-point targets (E51) ----------------------------------------------------------
  const backgrounds = () => js(`[...new Set([...document.querySelectorAll("div")].filter(e => e.getBoundingClientRect().height > 400).map(e => getComputedStyle(e).backgroundColor))]`) as Promise<string[]>;
  await until(() => visible('[aria-label="Send"]'), "the page to hear the reply ended", 20);
  const targets = await js(`["[aria-label='Add photos or files']", "[aria-label='Send']", "[aria-label^='Chat settings:']", "textarea[aria-label='Message']"].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)); })`) as number[];
  const light = await backgrounds();
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await sleep(800);
  const dark = await backgrounds();
  await shot("9-dark-chat");
  await toList();
  const rowHeights = await js(`[...document.querySelectorAll('[data-testid="chat-row"]')].map(e => Math.round(e.getBoundingClientRect().height))`) as number[];
  await shot("10-dark-list");
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  check("lightAndDarkWith44PointTargets", light.includes("rgb(255, 255, 255)") && dark.includes("rgb(12, 12, 14)") && targets.every((t) => t >= 44) && rowHeights.every((h) => h >= 44),
    { light, dark, targets, smallestRow: Math.min(...rowHeights) });

  // --- Versions that don't match say which side to update (E54) -------------------------------------------
  knobs.version = 99;
  await go("/");
  const newer = await until(async () => (await text()).includes("Update the app"), "Update the app", 40).then(() => true, () => false);
  await shot("11-update-the-app");
  knobs.version = 0;
  await go("/");
  const older = await until(async () => (await text()).includes("Update Perry on your computer"), "Update Perry", 40).then(() => true, () => false);
  knobs.version = null;
  check("versionMismatchSaysWhichToUpdate", newer && older, { newer, older });

  // --- A cold start without Perry: the last list, read only (E49) -----------------------------------------
  const closing = new Promise<void>((resolve) => proxy!.close(() => resolve()));
  proxy.closeAllConnections?.();
  await closing;
  const offline = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith("/api/")) { res.writeHead(502); return res.end(); }
    serveExport(WEB, url.pathname, res);
  });
  await new Promise<void>((resolve) => offline.listen(Number(new URL(ORIGIN).port), "127.0.0.1", resolve));
  proxy = offline;
  await go("/");
  await until(async () => (await text()).includes("as last seen"), "the offline list", 60);
  const offlineRows = await count('[data-testid="chat-row"]');
  const tappable = await js(`[...document.querySelectorAll('[data-testid="chat-row"]')].every(e => e.getAttribute("aria-disabled") === "true")`);
  check("offlineColdStartListReadOnly", offlineRows >= 5 && tappable === true, { offlineRows, allDisabled: tappable });
  await shot("12-offline");

  notes.pageErrors = pageErrors.slice(0, 20);
  check("noUncaughtPageErrors", pageErrors.length === 0, pageErrors.slice(0, 5));
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error));
  await diagnose().catch(() => {});
} finally {
  for (const res of held.splice(0)) res.destroy();
  await phone?.close();
  proxy?.closeAllConnections?.();
  proxy?.close();
  for (const dir of [world, fixtures]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const passed = await app.finish();
  process.exit(passed ? 0 : 1);
}
