/**
 * The phone app and the desktop app together against one throwaway Perry: the apps plan's "hour 7.5" flow, minus
 * the physical devices. See README.md for what runs, what stands in for what, and each check.
 *   bun artifacts/apps-integration/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as forward, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { hostname, networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { desktopApps, openRoom, type DesktopApp, type Room } from "../desktop-app/room";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "apps-integration"));
mkdirSync(OUT, { recursive: true });
const ENV_FILE = join(REPO, ".env.local");
const DESKTOP = process.platform === "linux" && process.env.PERRY_E2E_NO_DESKTOP !== "1";
if (DESKTOP && existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without (or set PERRY_E2E_NO_DESKTOP=1).");

/** This computer's own addresses beyond loopback, as Perry lists them for pairing (convex/lib/devices.ts). */
const own = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4").map((a) => a!.address);
if (!own.length) throw new Error("No network address besides loopback: the QR code would list none (E3).");

// Exported first: the room below moves HOME, which pnpm needs.
const WEB = resolve(webExport(REPO, join(OUT, "web")));
const room: Room | null = DESKTOP ? await openRoom() : null;

// --- Stand-ins: Expo's push service, and the voice worker ---------------------------------------------------------

type Pushed = { to: string; title: string; body: string; data: Record<string, string>; categoryId?: string; collapseId: string };
const pushed: Pushed[] = [];
let tickets = 0;
const expo = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString() || "null");
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url?.endsWith("/send")) {
      pushed.push(...body as Pushed[]);
      res.end(JSON.stringify({ data: (body as Pushed[]).map(() => ({ status: "ok", id: `ticket-${++tickets}` })) }));
    } else res.end(JSON.stringify({ data: {} }));
  });
});
await new Promise<void>((done) => expo.listen(0, "127.0.0.1", done));
const EXPO = `http://127.0.0.1:${(expo.address() as { port: number }).port}`;

// --- The runner's world: only the fake Grok agent, no real engine, a home of its own -----------------------------

const world = mkdtempSync(join(tmpdir(), "apps-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const fixtures = join(world, "files");
mkdirSync(fixtures);
writeFileSync(join(fixtures, "photo.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAZElEQVR4nO3PUQkAIBTAwBfFqEYzmiH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY8dgEi+oDxY5fNlAAAAABJRU5ErkJggg==", "base64"));
writeFileSync(join(fixtures, "voice-note.webm"), Buffer.alloc(2048, 1));

const app = await perry({
  name: "apps", outDir: OUT, engine: "grok",
  // Perry on loopback; the phone reaches it at this computer's network address, where the proxy below listens.
  host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    // Listed as reachable from the network, so the pairing QR names this computer's addresses (C2, E3).
    PERRY_HOST: "0.0.0.0",
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
    PERRY_WHATSAPP_VOICE_WORKER: join(REPO, "artifacts", "mobile-chats", "fake-voice-worker.mjs"),
    PERRY_VOICE_MODEL: "fake",
    PERRY_EXPO_PUSH_URL: EXPO,
  },
});
const { BASE, KEY, check, until, notes, rows } = app;
const PORT = Number(new URL(BASE).port);
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

// --- One proxy: the app's web export and Perry on the phone's origin; the dashboard, as a paired computer loads it,
// on another. It records the calls, and can drop one answer right after its headers. ------------

type Sent = { via: "phone" | "dashboard"; path: string; status?: number; body: string; headers: IncomingMessage["headers"] };
const sent: Sent[] = [];
/** The next call to this function gets its headers (200), then the connection closes: no body. */
let cutAfterHeaders: string | null = null;
let rejectRename = false;
/** While set, the phone's read of the to-do list fails. */
let failTodos = false;
/** The Board item whose page the phone is given as it was before its task asked anything, and how long its reads wait. */
let olderThread = "";
let holdThreadMs = 0;
let olderGiven = 0;
const cuts: string[] = [];
const streams = new Set<ServerResponse>();
const localPeers = new Set(["127.0.0.1", "::1", ...own]);
const handler = (via: Sent["via"]) => (req: IncomingMessage, res: ServerResponse) => {
  // Only this computer: the phone's address is on the network for the length of the run.
  if (!localPeers.has((req.socket.remoteAddress ?? "").replace(/^::ffff:/, ""))) { res.destroy(); return; }
  const url = new URL(req.url ?? "/", "http://x");
  if (via === "phone" && !url.pathname.startsWith("/api/")) { serveExport(WEB, url.pathname, res); return; }
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    let path = url.pathname;
    if (url.pathname === "/api/backend/call") try { path = String(JSON.parse(raw.toString()).path); } catch { /* not JSON: kept under its address */ }
    const row: Sent = { via, path, body: raw.toString(), headers: req.headers };
    sent.push(row);
    if (via === "phone" && path === "todos:edit" && rejectRename) {
      rejectRename = false;
      row.status = 503;
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Could not save the rename" }));
      return;
    }
    if (via === "phone" && path === "todos:board" && failTodos) {
      row.status = 503;
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Could not read the to-dos" }));
      return;
    }
    const cut = cutAfterHeaders !== null && path === cutAfterHeaders;
    if (cut) { cutAfterHeaders = null; cuts.push(path); }
    const thread = via === "phone" && path === "board:thread" ? String((JSON.parse(raw.toString()) as { args?: { id?: string } }).args?.id) : "";
    const older = thread !== "" && thread === olderThread;
    const onward = forward({ host: "127.0.0.1", port: PORT, path: req.url, method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => {
      row.status = answer.statusCode;
      if (older) {
        const parts: Buffer[] = [];
        answer.on("data", (part: Buffer) => parts.push(part));
        answer.on("end", () => {
          const body = JSON.parse(Buffer.concat(parts).toString()) as { value?: { thread?: { status: string; question?: string } | null }; etag?: string };
          if (body.value?.thread) { body.value.thread.status = "working"; delete body.value.thread.question; }
          // Without its id, Perry sends the next answer whole.
          delete body.etag;
          res.writeHead(answer.statusCode ?? 502, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
          olderGiven++;
        });
        return;
      }
      if (cut) {
        // Perry answered; the connection drops after the headers, before any of the body.
        answer.resume();
        const headers = { ...answer.headers };
        delete headers["content-length"];
        res.writeHead(answer.statusCode ?? 200, headers);
        res.flushHeaders();
        setTimeout(() => res.destroy(), 50);
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      if (url.pathname.startsWith("/api/backend/events")) streams.add(res);
      answer.pipe(res);
    });
    onward.on("error", () => { try { res.writeHead(502); res.end(); } catch { res.destroy(); } });
    res.on("close", () => { streams.delete(res); if (!cut) onward.destroy(); });
    const go = () => { onward.end(raw.length ? raw : undefined); };
    if (thread && holdThreadMs) setTimeout(go, holdThreadMs); else go();
  });
};
const listeners: Server[] = [];
const listen = (via: Sent["via"], host: string, port: number) => new Promise<Server>((done, fail) => {
  const server = createServer(handler(via));
  server.once("error", fail);
  server.listen(port, host, () => { listeners.push(server); done(server); });
});

let phone: Phone | null = null;
let desktop: DesktopApp | null = null;
let desktops: ReturnType<typeof desktopApps> | null = null;
const laptop = mkdtempSync(join(tmpdir(), "apps-laptop-"));
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); return true; }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    if (phone) { notes[`${name}:page`] = await phone.diagnose().catch(() => null); await phone.shot(`failed-${name}`).catch(() => {}); }
    const window = desktop as DesktopApp | null;
    if (window) notes[`${name}:desktop`] = await window.page<string>(`document.body.innerText`).then((text) => text.slice(0, 800), () => null);
    return false;
  }
};

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  // Commands wait for the owner: approvals.
  await call("installation:setDefaultAccess", { access: "supervised" });
  // Set up already: the dashboard opens on a chat, not the welcome page.
  await call("dashboard:skipOnboarding", { key: KEY });
  const version = await (await fetch(`${BASE}/api/version`)).json() as { apiVersion: number; serverId: string; name: string };

  // The QR code's addresses (C2): this computer's, at Perry's port. The proxy takes that port on each of them.
  const start = await call<{ code: string; qr: string | null; urls: Array<{ url: string; via: string }> }>("devices:pairStart", { key: KEY, kind: "phone" });
  assert.ok(start.qr, "no QR: Perry thinks nothing can reach it");
  for (const { url } of start.urls) {
    const { hostname, port } = new URL(url);
    if (Number(port) === PORT && own.includes(hostname)) await listen("phone", hostname, PORT);
  }
  const ORIGIN = start.urls.find(({ url }) => listeners.some((server) => `http://${(server.address() as { address: string }).address}:${PORT}` === url))?.url;
  assert.ok(ORIGIN, `none of the QR's addresses is this computer's: ${start.urls.map((u) => u.url).join(", ")}`);
  const dashboardServer = await listen("dashboard", "127.0.0.1", 0);
  const DASH = `http://127.0.0.1:${(dashboardServer.address() as { port: number }).port}`;
  notes.qrAddresses = start.urls.map((u) => u.via);

  // --- The phone ---------------------------------------------------------------------------------------------------
  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until, secure: ORIGIN });
  const p = phone;
  const PUSH_TOKEN = "ExponentPushToken[apps-integration-e2e]";
  // A browser gets no push: the app's web stand-in (src/push/device.web.ts) gives this token and takes taps.
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__perryPhone = { permission: "granted", token: ${JSON.stringify(PUSH_TOKEN)}, presented: [] };` });
  const stored = async () => JSON.parse(await p.js(`localStorage.getItem("perry.server")`) as string ?? "null") as { key: string; deviceId: string; urls: string[]; serverId: string } | null;
  const phones = () => rows("petDevices").filter((d) => d.kind === "phone");
  /** A function run in the phone's page with JSON arguments: values are never spliced into a script's text. */
  const inPage = async <T,>(fn: string, ...args: unknown[]) => {
    const { result: global } = await p.send("Runtime.evaluate", { expression: "globalThis" });
    const done = await p.send("Runtime.callFunctionOn", { objectId: global.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true });
    if (done.exceptionDetails) throw new Error(done.exceptionDetails.exception?.description ?? done.exceptionDetails.text);
    return done.result.value as T;
  };
  /** A notification tapped, not one of its buttons: what the phone does when the owner opens it. */
  const openNotification = (id: string, data: Record<string, string>) =>
    inPage<boolean>(`function (id, data) { const phone = window.__perryPhone; if (typeof phone?.tap !== "function") return false; phone.tap({ id, action: "open", data }); return true; }`, id, data);
  const onScreen = (words: string, seconds = 30) => until(async () => (await p.text()).includes(words), `"${words}" on the phone`, seconds);
  /** Marks the tab whose first line is `label` (a badge adds a count under it); false when the tab bar has none. */
  const MARK_TAB = `function (label) {
    const e = [...document.querySelectorAll('[role="tab"], a, [role="button"]')].find((e) => e.innerText.trim().split("\\n")[0] === label && e.getBoundingClientRect().height > 0);
    if (!e) return false;
    e.setAttribute("data-e2e", "tab");
    return true;
  }`;
  /** A tab, as the owner taps it (its label is the first line: a badge adds a count under it); the address when the web tab bar has no such button. */
  const tab = async (label: string, path: string) => {
    // A chat and Settings open over the tabs: back to them first, as a thumb would.
    for (let i = 0; i < 3 && /^\/(chat\/|settings)/.test(await p.js(`location.pathname`) as string); i++) {
      await p.js(`history.back(), true`);
      await sleep(600);
    }
    if (await inPage<boolean>(MARK_TAB, label)) {
      await p.tap('[data-e2e="tab"]');
      await inPage<boolean>(`function () { document.querySelector('[data-e2e="tab"]')?.removeAttribute("data-e2e"); return true; }`);
    } else await p.go(path);
    await until(async () => (await p.js(`location.pathname`) as string).startsWith(path), `the ${label} tab`, 20);
  };
  /** Settings, from the gear in the Chats header, as a thumb opens it. */
  const openSettings = async () => {
    await tab("Chats", "/");
    await until(() => p.visible('[data-testid="open-settings"]'), "the Settings gear on Chats", 30);
    await p.tap('[data-testid="open-settings"]');
    await until(async () => (await p.js(`location.pathname`)) === "/settings" && await p.visible('[data-testid="settings"]'), "Settings", 20);
  };
  /** One of Settings' rows, and the page it opens. */
  const settingsPage = async (row: string, page: string, path: string) => {
    if ((await p.js(`location.pathname`)) !== "/settings") await openSettings();
    await p.tap(`[data-testid="${row}"]`);
    await until(async () => (await p.js(`location.pathname`)) === path && await p.visible(`[data-testid="${page}"]`), path, 20);
  };
  /** Back from one of Settings' pages, as the header's back button goes. */
  const backToSettings = async () => {
    await p.js(`history.back(), true`);
    await until(async () => (await p.js(`location.pathname`)) === "/settings", "back to Settings", 20);
  };
  /** The page's own words; a script of constant text, the values passed as arguments. */
  const textOf = (testId: string) => inPage<string>(`function (id) { const e = document.querySelector('[data-testid="' + CSS.escape(id) + '"]'); return e ? e.innerText : ""; }`, testId);
  /** Unpairing from Settings, confirmed in its action sheet. */
  const unpairFromSettings = async () => {
    await openSettings();
    await p.tap('[data-testid="settings-unpair"]');
    await until(() => p.visible('[data-testid="action-sheet"]'), "Unpair asks first", 10);
    await p.tap('[data-testid="action-sheet"] [aria-label="Unpair"]');
    await until(() => p.visible('input[aria-label="Pairing code"]'), "the pair screen again", 30);
  };
  let chatId = "";

  await step("pairByCode", async () => {
    await p.send("Page.navigate", { url: ORIGIN });
    await until(() => p.visible('input[aria-label="Pairing code"]'), "the pair screen", 60);
    await p.type('input[aria-label="Pairing code"]', start.code);
    await p.type(`input[aria-label="Perry's address"]`, ORIGIN);
    await p.tapText("Pair");
    await until(() => p.visible('[aria-label="New chat"]'), "the chat list", 60);
    const server = await stored();
    assert.ok(server && server.key !== KEY && server.key.startsWith("dev_"), "the phone holds the owner key or none");
    assert.equal(server.serverId, version.serverId);
    assert.equal(phones().length, 1);
    await until(() => rows("pushTokens").some((t) => t.token === PUSH_TOKEN && t.device === server.deviceId), "push:register on connecting", 30);
    await p.shot("1-paired-by-code");
    return { device: server.deviceId, kind: phones()[0].kind, platform: phones()[0].platform };
  });

  await step("pairByQrPayload", async () => {
    const first = (await stored())!;
    await unpairFromSettings();
    // Unpairing stops pushes to it.
    await until(() => !rows("pushTokens").some((t) => t.device === first.deviceId), "push:unregister on unpairing", 20);
    const qr = await call<{ qr: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    const link = new URL(qr.qr.replace(/^perry:/, "http:"));
    assert.equal(link.searchParams.get("s"), version.serverId);
    assert.ok(!qr.qr.includes(KEY), "the owner key in the QR (E74)");
    // What the scanner reads goes to the same handler as a pasted link: the code field takes perry:// links.
    await p.type('input[aria-label="Pairing code"]', qr.qr);
    await until(() => p.visible('[aria-label="New chat"]'), "the chat list", 60);
    const second = (await stored())!;
    assert.notEqual(second.key, first.key);
    assert.deepEqual(second.urls, link.searchParams.getAll("u"));
    // The same install again: its old row replaced, not a ghost beside it (E8).
    const listed = (await call<{ devices: Array<{ id: string; kind: string }> }>("devices:list", { key: KEY })).devices.filter((d) => d.kind === "phone");
    assert.deepEqual(listed.map((d) => d.id), [second.deviceId]);
    await until(() => rows("pushTokens").some((t) => t.token === PUSH_TOKEN && t.device === second.deviceId), "push registered again", 30);
    await p.shot("2-paired-by-qr");
    return { addresses: second.urls.length };
  });

  await step("sendAndWatchItStream", async () => {
    await p.tap('[aria-label="New chat"]');
    await until(() => p.visible('textarea[aria-label="Message"]'), "the composer", 20);
    await p.type('textarea[aria-label="Message"]', "SLOW please count");
    await p.tap('[aria-label="Send"]');
    await until(async () => /^\/chat\/[\w-]+$/.test(await p.js(`location.pathname`) as string) && !(await p.js(`location.pathname`) as string).endsWith("/new"), "the chat to open", 30);
    chatId = (await p.js(`location.pathname`) as string).split("/").pop()!;
    await until(() => p.visible('[data-testid="live-text"]'), "streamed words", 40);
    const first = await p.js(`document.querySelector('[data-testid="live-text"]').innerText`) as string;
    await sleep(1500);
    const later = await p.js(`document.querySelector('[data-testid="live-text"]')?.innerText ?? ""`) as string;
    assert.ok(later.length > first.length, `not streaming: ${first} → ${later}`);
    await p.shot("3-streaming");
    return { first: first.slice(0, 40), later: later.slice(0, 60) };
  });

  await step("steerWhileReplying", async () => {
    await p.type('textarea[aria-label="Message, to steer the reply"]', "steer: also say hello");
    await p.tap('[aria-label="Send, to steer the reply"]');
    await until(async () => (await app.messagesOf(chatId)).some((m) => m.text.includes("steer: also say hello")), "the steer at Perry", 20);
    await until(async () => /Added to the reply|Queued for|Queued ·|Sent to/.test(await p.text()), "the steer's delivery shown", 20);
    // The words above can be the first message's "Sent to": the steer's own row may land a moment later.
    const joined = () => rows("codexSteers").filter((s) => s.conversationId === chatId).length > 0;
    await until(async () => joined() || app.turnsOf(chatId).some((t) => String(t.prompt).includes("steer: also say hello")), "the steer joined or queued", 20);
    const steers = rows("codexSteers").filter((s) => s.conversationId === chatId).length;
    return { joinedTheRunningReply: steers > 0 };
  });

  await step("stopTheReply", async () => {
    await p.tap('[aria-label="Stop the reply"]');
    await until(async () => !(await app.getChat(chatId)).isRunning, "the reply to stop", 30);
    await onScreen("Stopped");
    await until(async () => !(await p.visible('[data-testid="live-reply"]')), "the live reply gone", 20);
  });

  await step("attachAPhoto", async () => {
    await p.tap('[aria-label="Add photos or files"]');
    const chosen = p.pickFile(join(fixtures, "photo.png"));
    await p.tapText("Photos");
    await chosen;
    // T3's attachment strip shows the photo itself; its Remove button names it.
    await until(() => p.visible('[aria-label="Remove photo.png"]'), "the photo in the composer", 20);
    await p.type('textarea[aria-label="Message"]', "here is a photo");
    await p.tap('[aria-label="Send"]');
    await until(async () => (await app.messagesOf(chatId)).some((m) => m.text === "here is a photo"), "the message", 40);
    const attached = rows("chatAttachments").filter((a) => a.conversationId === chatId);
    assert.equal(attached.length, 1);
    assert.ok(attached[0].storageId && !attached[0].localPath, "not through generateUploadUrl + attachStorage (C8)");
    assert.ok(sent.some((s) => s.path === "dashboard:attachStorage"));
    await until(async () => !(await app.getChat(chatId)).isRunning, "its reply", 60);
    return attached.map((a) => [a.fileName, a.contentType]);
  });

  await step("voiceNoteTranscribed", async () => {
    // Recorded elsewhere and attached: a chat has no mic of its own.
    assert.equal(await p.count('[aria-label="Voice note"]'), 0);
    await p.tap('[aria-label="Add photos or files"]');
    const chosen = p.pickFile(join(fixtures, "voice-note.webm"));
    await p.tapText("File");
    await chosen;
    await onScreen("voice-note.webm");
    await p.tap('[aria-label="Send"]');
    await onScreen("Transcribing…");
    await p.shot("4-transcribing");
    await until(async () => (await app.messagesOf(chatId)).some((m) => m.role === "user" && m.text.includes("please water the plants")), "the transcript in the message", 60);
    await onScreen("please water the plants");
    await until(async () => !(await app.getChat(chatId)).isRunning, "the transcript's turn", 90);
    const voice = rows("chatAttachments").filter((a) => a.conversationId === chatId && /^voice-note\./.test(a.fileName));
    assert.equal(voice.length, 1);
    const reply = await app.lastReply(chatId);
    assert.ok(reply.includes("please water the plants"), "the turn did not get the transcript");
    return { file: voice[0].fileName, type: voice[0].contentType };
  });

  await step("dashboardTabGoneAndNoWebView", async () => {
    // The tabs are Chats, Board, To-dos and Library: Settings opens from the gear, and the dashboard on the computer.
    await tab("Chats", "/");
    await until(() => p.visible('[data-testid="open-settings"]'), "the Chats tab", 30);
    const tabs = await inPage<string[]>(`function () { return [...document.querySelectorAll('[role="tab"]')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.innerText.replace(/\\d+/g, "").trim()); }`);
    assert.deepEqual(tabs, ["Chats", "Board", "To-dos", "Library"]);
    await p.shot("5-tabs-without-dashboard");
    // No web view in either bundle: the web export the phone runs here, and the iPhone's (Hermes bytecode keeps the
    // module's names as plain strings).
    const ios = join(OUT, "ios-export");
    rmSync(ios, { recursive: true, force: true });
    const exported = spawnSync("pnpm", ["--dir", join(REPO, "mobile"), "exec", "expo", "export", "--platform", "ios", "--output-dir", ios], { stdio: "inherit" });
    assert.equal(exported.status, 0, "expo export --platform ios failed");
    const found = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(js|hbc)$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => {
        const text = readFileSync(file).toString("latin1");
        // Expo's DOM components name the web view's bridge in an error message of their own; the module itself would
        // bring its native view, RNCWebView, and its own words.
        const named = text.split("react-native-webview").length - text.split("react-native-webview bridge").length;
        return text.includes("RNCWebView") || named > 0;
      });
    const inWeb = found(WEB);
    const inIos = found(ios);
    const bundles = readdirSync(ios, { recursive: true }).filter((name) => /\.(js|hbc)$/.test(String(name))).length;
    rmSync(ios, { recursive: true, force: true });
    assert.ok(bundles > 0, "no iPhone bundle exported");
    assert.deepEqual([inWeb, inIos], [[], []]);
    // A fresh load, as the old Dashboard step left the app: a chat link opened from a notification earlier stacks a
    // second set of tabs, whose hidden copies the steps below would find first.
    await p.send("Page.navigate", { url: `${ORIGIN}/` });
    await until(() => p.visible('[aria-label="New chat"]'), "back in the app", 60);
    return { tabs, iosBundles: bundles };
  });

  let approval: { id: string } | null = null;
  let push: Pushed | undefined;
  await step("approvalOnTheBoardAfterADroppedAnswer", async () => {
    await tab("Board", "/board");
    await until(async () => /Nothing needs you|Needs you|Working|Up next|Done today/.test(await p.text()), "the Board", 30);
    // The next read of the approvals is answered with headers and no body (the suspected M4 bug).
    cutAfterHeaders = "approvals:pending";
    await call("dashboard:sendChat", { key: KEY, id: chatId, text: "RUN echo apps-e2e-secret-cmd" });
    await until(async () => Boolean(approval = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chatId) ?? null), "the approval", 60);
    await until(async () => (await p.text()).includes("echo apps-e2e-secret-cmd") || /Something went wrong/.test(await p.text()), "the approval or an error on the Board", 40);
    const shown = await p.text();
    await p.shot("6-board-approval");
    assert.ok(cuts.includes("approvals:pending"), "the approvals' answer was not cut");
    assert.doesNotMatch(shown, /Something went wrong/, "a dropped answer put the Board into its error screen");
    assert.match(shown, /wants to run/);
    // In the Needs you lane, with its two buttons.
    assert.equal(await inPage<boolean>(`function () { const lane = document.querySelector('[data-testid="lane-needs"]'); return Boolean(lane && lane.querySelector('[data-testid="board-approval"] [aria-label="Allow once"]') && lane.querySelector('[data-testid="board-approval"] [aria-label="Decline"]')); }`), true, "the approval is not in the Needs you lane with Decline and Allow once");
  });

  await step("approvalPushReachesExpo", async () => {
    assert.ok(approval, "no approval");
    await until(() => Boolean(push = pushed.find((m) => m.data.approvalId === approval!.id)), "the approval's push at the stand-in Expo", 60);
    assert.equal(push!.to, PUSH_TOKEN);
    assert.equal(push!.categoryId, "perry_approval");
    assert.equal(push!.data.kind, "approval");
    // Never the command (E47).
    assert.ok(!JSON.stringify(push).includes("apps-e2e-secret-cmd"), "the command in the push");
    return { title: push!.title, body: push!.body, category: push!.categoryId };
  });

  await step("approveFromTheNotification", async () => {
    assert.ok(push && approval);
    const tapped = (action: string) => inPage<boolean>(`function (action, data) { const phone = window.__perryPhone; if (typeof phone?.tap !== "function") return false; phone.tap({ id: "push-1", action, data }); return true; }`, action, push!.data);
    await inPage<boolean>(`function (data) { window.__perryPhone.presented = [{ id: "push-1", data }]; return true; }`, push.data);
    assert.equal(await tapped("approve"), true, "the app does not listen for taps");
    await until(async () => rows("approvals").find((a) => a._id === approval!.id)?.status === "approved", "the approval approved", 30);
    await onScreen("Approved. It's going ahead.");
    await until(async () => (await app.lastReply(chatId)).includes("I ran `echo apps-e2e-secret-cmd`"), "the command's reply", 60);
    // Answered, so its notification is taken down (E46).
    await until(async () => (await p.js(`window.__perryPhone.presented.length`)) === 0, "the notification dismissed", 20);
    await p.shot("7-approved-from-notification");
    // The same button again: already answered (E45).
    assert.equal(await tapped("approve"), true);
    await onScreen("Already answered on your phone: approved.");
    const said = (await p.text()).match(/Already answered[^\n]*/)?.[0];
    await p.shot("8-already-answered");
    const decidedBy = rows("approvals").find((a) => a._id === approval!.id)?.decidedBy;
    assert.equal(decidedBy, "phone");
    // The dashboard's Recent requests (Settings → Access & approvals) says who answered it.
    const recent = await call<Array<{ id: string; decidedBy?: string }>>("approvals:recent", { key: KEY });
    assert.equal(recent.find((r) => r.id === approval!.id)?.decidedBy, "phone");
    return { second: said, decidedBy };
  });

  await step("approvalDockedInItsChat", async () => {
    // Another approval in the same chat: its notification, opened, goes to the chat, where it waits above the composer.
    const from = pushed.length;
    await call("dashboard:sendChat", { key: KEY, id: chatId, text: "RUN echo apps-e2e-docked" });
    let docked: { id: string } | undefined;
    await until(async () => Boolean(docked = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chatId)), "the approval to answer in its chat", 90);
    let note: Pushed | undefined;
    await until(() => Boolean(note = pushed.slice(from).find((m) => m.data.approvalId === docked!.id)), "its push", 60);
    assert.equal(note!.data.chatId, chatId);
    assert.equal(await openNotification("push-docked", note!.data), true, "the app does not listen for taps");
    await until(async () => (await p.js(`location.pathname`)) === `/chat/${chatId}`, "the approval's chat from its notification", 20);
    await until(() => p.visible('[data-testid="approval-dock"]'), "the approval docked in its chat", 30);
    const shown = await p.js(`(() => {
      const card = document.querySelector('[data-testid="approval-dock"]');
      const box = [...document.querySelectorAll('textarea[aria-label^="Message"]')].find((e) => e.getBoundingClientRect().height > 0);
      return { text: card.innerText, composer: Boolean(box), above: Boolean(box) && card.getBoundingClientRect().bottom <= box.getBoundingClientRect().top + 1 };
    })()`) as { text: string; composer: boolean; above: boolean };
    assert.match(shown.text, /wants to run a command/);
    assert.ok(shown.text.includes("echo apps-e2e-docked"), "not the command it will run");
    assert.match(shown.text, /Allow once/);
    assert.match(shown.text, /Decline/);
    // The composer stays under it, to steer the reply as on the dashboard.
    assert.ok(shown.composer, "no composer under the approval");
    assert.ok(shown.above, "not above the composer");
    await p.shot("7b-approval-docked");
    await p.tap('[data-testid="approval-dock"] [aria-label="Allow once"]');
    await until(() => rows("approvals").find((a) => a._id === docked!.id)?.status === "approved", "approved from the docked card", 30);
    const decidedBy = rows("approvals").find((a) => a._id === docked!.id)?.decidedBy;
    assert.equal(decidedBy, "phone");
    await until(async () => !(await p.visible('[data-testid="approval-dock"]')), "the card gone once answered", 20);
    await until(async () => (await app.lastReply(chatId)).includes("I ran `echo apps-e2e-docked`"), "the approved command's reply", 60);
    await until(async () => !(await app.getChat(chatId)).isRunning, "the reply finished", 60);
    await p.shot("7c-approval-answered-in-its-chat");
    return { decidedBy };
  });

  await step("questionDockedInItsChat", async () => {
    // The fake agent asks no questions of its own: the runner asks one in a running turn, as an engine's native
    // question is (questions:request, as artifacts/apps-push does).
    await call("dashboard:sendChat", { key: KEY, id: chatId, text: "QUIET 90" });
    let turn: { _id: string } | undefined;
    await until(() => Boolean(turn = app.turnsOf(chatId).find((t) => t.status === "running")), "the quiet turn running", 60);
    const from = pushed.length;
    const questionId = await call<string>("questions:request", { token: String(rows("runners")[0]?.token ?? ""), turnId: turn!._id, nativeId: `apps-dock-${Date.now()}`, questions: [
      { id: "q1", header: "Colour", question: "Which colour for the cover?", options: [{ label: "Teal", description: "Calm" }, { label: "Orange", description: "Bright" }] },
      { id: "q2", header: "Size", question: "How big should it be?", options: [] },
    ] });
    let note: Pushed | undefined;
    await until(() => Boolean(note = pushed.slice(from).find((m) => m.data.questionId === questionId)), "the question's push", 60);
    // Opened from elsewhere in the app, its notification goes to the chat, where the question takes the composer's place.
    await tab("Board", "/board");
    assert.equal(await openNotification("push-question", note!.data), true);
    await until(async () => (await p.js(`location.pathname`)) === `/chat/${chatId}`, "the question's chat from its notification", 20);
    await until(() => p.visible('[data-testid="question-dock"]'), "the question docked in its chat", 30);
    const shown = await p.js(`({ text: document.querySelector('[data-testid="question-dock"]').innerText,
      composer: [...document.querySelectorAll('textarea[aria-label^="Message"]')].some((e) => e.getBoundingClientRect().height > 0) })`) as { text: string; composer: boolean };
    assert.ok(shown.text.includes("Which colour for the cover?") && shown.text.includes("How big should it be?"), "not both questions");
    assert.equal(shown.composer, false, "the composer shown beside the question");
    // A choice for the first, words of its own for the second, sent together.
    await p.js(`(() => { const e = [...document.querySelectorAll('[data-testid="question-dock"] [role="radio"]')].find((e) => e.innerText.trim().startsWith("Teal")); e.setAttribute("data-e2e", "teal"); return true; })()`);
    await p.tap('[data-e2e="teal"]');
    await p.type('input[aria-label="Your answer to Size"]', "Large");
    await p.shot("7d-question-docked");
    await p.tap('[data-testid="question-dock"] [aria-label="Continue"]');
    await until(() => rows("userQuestions").find((q) => q._id === questionId)?.status === "answered", "the answers at Perry", 20);
    const answers = rows("userQuestions").find((q) => q._id === questionId)?.answers;
    assert.deepEqual(answers, { q1: ["Teal"], q2: ["Large"] });
    await until(async () => !(await p.visible('[data-testid="question-dock"]')), "the card gone once answered", 20);
    await until(() => p.visible('textarea[aria-label^="Message"]'), "the composer back", 20);
    await p.shot("7e-question-answered-in-its-chat");
    await call("dashboard:stopChat", { key: KEY, id: chatId }).catch(() => {});
    await until(async () => !(await app.getChat(chatId)).isRunning, "the quiet reply stopped", 30);
    return { answers };
  });

  // --- The Board: lanes, a task's question in its sheet, Stop, Pause, and an old Needs you link -----------------------
  /** Whether a lane of the Board (its testID's end) shows these words. */
  const inLane = (lane: string, words: string) => inPage<boolean>(`function (lane, words) { const e = document.querySelector('[data-testid="lane-' + lane + '"]'); return Boolean(e) && e.innerText.includes(words); }`, lane, words);
  /** The visible element under `scope` whose text has these words, marked to be tapped. */
  const mark = (scope: string, words: string) => inPage<boolean>(`function (scope, words) {
    const e = [...document.querySelectorAll(scope)].find((e) => e.innerText.includes(words) && e.getBoundingClientRect().height > 0);
    document.querySelectorAll('[data-e2e="row"]').forEach((other) => other.removeAttribute("data-e2e"));
    if (!e) return false; e.setAttribute("data-e2e", "row"); return true; }`, scope, words);
  const BOARD_TASK = "Tidy the shared folder";
  const BOARD_QUESTION = "Which folder should I start with?";
  const BOARD_SCHEDULE = "Evening digest";
  let boardTask = "";
  let boardJob = "";
  let chatTitle = "";
  await step("boardLanes", async () => {
    // A task stopped on a question first (a running reply would hold the engine it needs), then a running chat and a schedule.
    boardTask = await call<string>("tasks:queueFromDashboard", { key: KEY, title: BOARD_TASK, prompt: `Sort what is in the shared folder.\nFINISH blocked ${BOARD_QUESTION}` });
    await tab("Board", "/board");
    await until(() => inLane("needs", BOARD_QUESTION), "the task's question in Needs you", 120);
    await call("dashboard:sendChat", { key: KEY, id: chatId, text: "QUIET 90" });
    await until(async () => (await app.getChat(chatId)).isRunning, "the chat's reply running", 60);
    chatTitle = (await app.getChat(chatId)).title;
    assert.ok(chatTitle, "the chat has no title to find it by");
    boardJob = await call<string>("jobs:saveFromDashboard", { key: KEY, name: BOARD_SCHEDULE, prompt: "Write a short digest of what happened today.", schedule: "0 21 * * *" });
    await until(() => inLane("working", chatTitle), "the running chat in Working", 30);
    await until(() => inLane("next", BOARD_SCHEDULE), "the schedule in Up next", 30);
    assert.ok(await inLane("next", "Runs "), "the schedule without its time");
    // The running chat's timer counts on its own, between Perry's updates.
    const timer = () => inPage<string>(`function () { const e = [...document.querySelectorAll('[data-testid="lane-working"] [data-testid="board-work-working"]')].map((e) => e.innerText).find((t) => t.includes("Working for")); return e ?? ""; }`);
    const first = await timer();
    assert.match(first, /Working for \d/);
    await sleep(2500);
    const later = await timer();
    assert.notEqual(later, first, "the Working timer did not move");
    await p.shot("10-board-lanes");
    return { first: first.split("\n")[0], later: later.split("\n")[0] };
  });

  await step("boardStopsARunningItem", async () => {
    assert.ok(await mark('[data-testid="lane-working"] [data-testid="board-work-working"]', chatTitle), "the running chat is not in Working");
    await p.tap('[data-e2e="row"]');
    await until(async () => decodeURIComponent(await p.js(`location.pathname`) as string).startsWith("/work/chat:"), "the chat's work page", 20);
    await until(() => p.visible('[data-testid="work-standing"]'), "how long it has worked", 20);
    assert.match(await inPage<string>(`function () { return document.querySelector('[data-testid="work-standing"]').innerText; }`), /Working for/);
    await p.tapText("Stop");
    await until(() => p.visible('[data-testid="action-sheet"]'), "Stop asks first", 10);
    await sleep(400); // the sheet fades in
    await p.shot("13-board-stop-asks");
    await p.tap('[data-testid="action-sheet"] [aria-label="Stop"]');
    await until(async () => !(await app.getChat(chatId)).isRunning, "the reply stopped", 30);
    // Where it stands, said once, under the title.
    await until(async () => (await inPage<string>(`function () { return document.querySelector('[data-testid="work-standing"]')?.innerText ?? ""; }`)).startsWith("Stopped"), "Stopped under the title", 30);
    await p.shot("14-board-stopped");
    await p.js(`history.back(), true`);
    await until(async () => (await p.js(`location.pathname`) as string).startsWith("/board"), "back on the Board", 20);
    await until(async () => !(await inLane("working", chatTitle)), "the chat out of Working", 30);
  });

  await step("boardQuestionNotCalledAnsweredFromMemory", async () => {
    assert.ok(boardTask, "no blocked task");
    const SAID = `function () { return document.body.innerText.includes("has already been answered"); }`;
    try {
      olderThread = `task:${boardTask}`;
      await p.send("Page.navigate", { url: `${ORIGIN}/board` });
      await until(() => inLane("needs", BOARD_QUESTION), "the question in Needs you", 40);
      await until(() => olderGiven > 0, "the item's page asked ahead", 30);
      await sleep(2000); // the Board's other reads ahead
      olderThread = "";
      holdThreadMs = 3000;
      await p.tap('[data-testid="board-task-question"]');
      await until(async () => decodeURIComponent(await p.js(`location.pathname`) as string).startsWith("/ask/question:"), "the question's sheet", 20);
      let looks = 0;
      for (const end = Date.now() + 2000; Date.now() < end; looks++) {
        assert.equal(await inPage<boolean>(SAID), false, "a waiting question called answered");
        await sleep(50);
      }
      await until(() => p.visible('[data-testid="ask-question"]'), "the question in its sheet", 30);
      return { olderGiven, looks };
    } finally {
      olderThread = "";
      holdThreadMs = 0;
      await p.send("Page.navigate", { url: `${ORIGIN}/board` });
      await until(() => inLane("needs", BOARD_QUESTION), "back on the Board", 40);
    }
  });

  await step("boardAnswersATaskFromItsSheet", async () => {
    assert.ok(boardTask, "no blocked task");
    await p.tap('[data-testid="board-task-question"]');
    await until(async () => decodeURIComponent(await p.js(`location.pathname`) as string).startsWith("/ask/question:"), "the question's sheet", 20);
    await until(() => p.visible('[data-testid="ask-question"]'), "the question in its sheet", 30);
    assert.ok((await p.text()).includes(BOARD_QUESTION), "not the task's question");
    await p.type(`[data-testid="ask-question"] textarea`, "Start with Downloads");
    assert.equal(await inPage<string>(`function () { return document.querySelector('[data-testid="ask-question"] textarea')?.getAttribute("aria-label") ?? ""; }`), `Your answer to ${BOARD_TASK}`, "the answer box is not named for the task");
    await p.shot("11-board-task-question-sheet");
    await p.tap('[data-testid="ask-question"] [aria-label="Continue"]');
    await until(async () => (await p.js(`location.pathname`) as string).startsWith("/board"), "the sheet closed, back on the Board", 20);
    await until(async () => !(await inLane("needs", BOARD_QUESTION)), "the question gone from Needs you", 30);
    // Answered, it carries on: Working, and with the fake engine soon Done today.
    await until(async () => (await inLane("working", BOARD_TASK)) || (await inLane("done", BOARD_TASK)), "the task in Working or Done today", 60);
    const lane = await inLane("working", BOARD_TASK) ? "working" : "done";
    await p.shot("12-board-task-answered");
    return { lane };
  });

  /** Pause, then Resume, from the Board's header and its action sheet. */
  const pauseFromTheBoard = async (paused: () => Promise<boolean>) => {
    await until(async () => (await p.js(`document.querySelector('[data-testid="board-pause"]')?.getAttribute("aria-disabled")`)) !== "true", "the Board's Pause button", 20);
    await p.tap('[data-testid="board-pause"]');
    await until(() => p.visible('[data-testid="action-sheet"]'), "the pause sheet", 10);
    await p.tap('[data-testid="action-sheet"] [aria-label="Pause Perry"]');
    await until(paused, "Perry paused", 20);
    await until(() => p.visible('[data-testid="board-paused"]'), "Perry is paused on the Board", 20);
    await p.shot("15-board-paused");
    await until(async () => (await p.js(`document.querySelector('[data-testid="board-pause"]')?.innerText ?? ""`) as string).includes("Resume"), "the button says Resume", 20);
    await p.tap('[data-testid="board-pause"]');
    await until(() => p.visible('[data-testid="action-sheet"]'), "the resume sheet", 10);
    await p.tap('[data-testid="action-sheet"] [aria-label="Resume Perry"]');
    await until(async () => !(await paused()), "Perry resumed", 20);
    await until(async () => !(await p.visible('[data-testid="board-paused"]')), "the paused line gone", 20);
    await p.shot("16-board-resumed");
  };

  await step("boardPausesAndResumes", async () => {
    const paused = async () => Boolean((await call<{ paused?: boolean }>("pause:status", { key: KEY })).paused);
    try { await pauseFromTheBoard(paused); } finally {
      // Never left paused for the steps after it, whatever happened here.
      if (await paused()) await call("pause:set", { key: KEY, paused: false }).catch(() => {});
    }
  });
  await step("oldNeedsYouLinkLandsOnTheBoard", async () => {
    await call("dashboard:sendChat", { key: KEY, id: chatId, text: "RUN echo apps-e2e-board-link" });
    let waiting: { id: string } | undefined;
    await until(async () => Boolean(waiting = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chatId)), "the approval for the old link", 90);
    const link = new URL("/needs-you", ORIGIN);
    link.searchParams.set("approval", waiting!.id);
    await p.send("Page.navigate", { url: link.href });
    await until(async () => (await p.js(`location.pathname`) as string).startsWith("/board"), "the Board from the old link", 60);
    await until(() => inLane("opened", "echo apps-e2e-board-link"), "the link's approval at the Board's top", 30);
    await sleep(400); // the lanes slide down under it
    await p.shot("17-board-old-link");
    await p.tap('[data-testid="lane-opened"] [aria-label="Allow once"]');
    await until(() => rows("approvals").find((a) => a._id === waiting!.id)?.status === "approved", "approved from the Board", 30);
    await until(async () => !(await app.getChat(chatId)).isRunning, "its reply finished", 60);
    if (boardJob) await call("jobs:removeFromDashboard", { key: KEY, id: boardJob }).catch(() => {});
  });

  // --- The To-dos tab: quick add's reading, tick and Undo, Tomorrow, the edit sheet, Delete, and a reminder's link ---
  type TodoRow = { id: string; title: string; dueAt?: number; repeat?: string; doneAt?: number };
  type TodoList = { timezone: string; open: TodoRow[]; doneToday: TodoRow[] };
  const todoList = () => call<TodoList>("todos:board", { key: KEY });
  const todoNamed = async (title: string) => { const list = await todoList(); return [...list.open, ...list.doneToday].find((todo) => todo.title === title); };
  /** A moment on the owner's clock: the day ("2026-12-05"), hour and minute in Perry's timezone. */
  const onOwnersClock = (at: number, timezone: string) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((part) => [part.type, part.value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
  };
  const dayAfter = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  /** Whether a section of the To-dos tab (its testID's end) shows these words. */
  const inSection = (section: string, words: string) => inPage<boolean>(`function (section, words) { const e = document.querySelector('[data-testid="todos-' + section + '"]'); return Boolean(e) && e.innerText.includes(words); }`, section, words);
  /** The visible element under `scope` whose accessible name is exactly `label`, marked to be tapped. */
  const markLabel = (scope: string, label: string) => inPage<boolean>(`function (scope, label) {
    const e = [...document.querySelectorAll(scope)].find((e) => e.getAttribute("aria-label") === label && e.getBoundingClientRect().height > 0);
    document.querySelectorAll('[data-e2e="row"]').forEach((other) => other.removeAttribute("data-e2e"));
    if (!e) return false; e.setAttribute("data-e2e", "row"); return true; }`, scope, label);
  /** Whether the visible element under `scope` with this exact accessible name can be pressed (a to-do Perry has yet to confirm can't). */
  const pressable = (scope: string, label: string) => inPage<boolean>(`function (scope, label) {
    const e = [...document.querySelectorAll(scope)].find((e) => e.getAttribute("aria-label") === label && e.getBoundingClientRect().height > 0);
    return Boolean(e) && e.getAttribute("aria-disabled") !== "true"; }`, scope, label);
  /** Whether the row with these words has its open button pressable. */
  const rowOpens = (words: string) => inPage<boolean>(`function (words) {
    const e = [...document.querySelectorAll('[data-testid="todo-row"] [role="button"]')].find((e) => e.innerText.includes(words) && e.getBoundingClientRect().height > 0);
    return Boolean(e) && e.getAttribute("aria-disabled") !== "true"; }`, words);
  /** A thumb's swipe across the marked row: right (1) or left (-1), most of its width. */
  const swipeRow = async (direction: 1 | -1) => {
    const box = await inPage<{ x: number; y: number; width: number } | null>(`function () { const e = document.querySelector('[data-e2e="row"]'); if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2, width: r.width }; }`);
    assert.ok(box, "no row to swipe");
    const from = box.x + box.width * (direction > 0 ? 0.25 : 0.75);
    await p.mouse("mouseMoved", from, box.y);
    await p.mouse("mousePressed", from, box.y);
    for (let i = 1; i <= 16; i++) {
      await p.mouse("mouseMoved", from + direction * box.width * 0.7 * (i / 16), box.y);
      await sleep(16);
    }
    await p.mouse("mouseReleased", from + direction * box.width * 0.7, box.y);
  };
  const TODO_TYPED = "call Sam 2pm";
  const TODO_TITLE = "call Sam";
  const TODO_RENAMED = "Call Sam back";
  let todoId = "";
  let todoDue = 0;

  await step("todosTabQuickAddReadsTheTime", async () => {
    await tab("To-dos", "/todos");
    await until(() => p.visible('[data-testid="todo-add"]'), "Add a to-do", 30);
    // After a fresh load the field stays read-only until Perry's list arrives (the kept copy shows first).
    await until(() => inPage<boolean>(`function () { const e = document.querySelector('[data-testid="todo-add"]'); return Boolean(e) && !e.readOnly; }`), "the field taking text", 30);
    // The phone reads a typed time on its own clock; the owner's timezone is the computer's, which the dashboard sets
    // from the browser that opens it (components/dashboard/shell.tsx). Here they are the same computer's.
    await call("jobs:setTimezone", { key: KEY, timezone: await inPage<string>(`function () { return Intl.DateTimeFormat().resolvedOptions().timeZone; }`) });
    const { timezone } = await todoList();
    // "2pm" is always forward: today's while it is still to come on the owner's clock, else tomorrow's.
    const today = onOwnersClock(Date.now(), timezone);
    const tomorrow = today.hour >= 14;
    const clock = await inPage<string>(`function () {
      return new Date(2026, 0, 1, 14).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    }`);
    const reading = `${tomorrow ? "Tomorrow" : "Today"}, ${clock}`;
    await p.type('[data-testid="todo-add"]', TODO_TYPED);
    await until(async () => (await inPage<string>(`function () { return document.querySelector('[data-testid="todo-reading"]')?.innerText ?? ""; }`)) === reading, `the reading "${reading}"`, 10);
    await p.shot("18-todos-reading");
    const from = sent.length;
    await p.tap('[aria-label="Add to-do"]');
    await until(async () => Boolean(await todoNamed(TODO_TITLE)), "the to-do on Perry's list", 20);
    const added = (await todoNamed(TODO_TITLE))!;
    assert.ok(sent.slice(from).some((s) => s.path === "todos:add"), "todos:add not called");
    assert.ok(added.dueAt, "added without a time");
    const due = onOwnersClock(added.dueAt, timezone);
    assert.deepEqual(due, { day: tomorrow ? dayAfter(today.day) : today.day, hour: 14, minute: 0 }, `due ${JSON.stringify(due)} on the owner's clock (${timezone})`);
    todoId = added.id;
    todoDue = added.dueAt;
    await until(() => inSection(tomorrow ? "later" : "today", TODO_TITLE), "the to-do in its section", 20);
    assert.equal(await inPage<string>(`function () { return document.querySelector('[data-testid="todo-add"]').value; }`), "", "the field kept the words after adding");
    await p.shot("19-todos-added");
    return { reading, timezone, due };
  });

  await step("todosTickThenUndo", async () => {
    assert.ok(todoId, "no to-do added");
    await until(() => pressable('[role="checkbox"]', `Done: “${TODO_TITLE}”`), "its circle, once Perry has the to-do", 20);
    const from = sent.length;
    assert.ok(await markLabel('[role="checkbox"]', `Done: “${TODO_TITLE}”`), "no circle to tick");
    await p.tap('[data-e2e="row"]');
    await until(() => inSection("done", TODO_TITLE), "the to-do in Done today", 20);
    await until(async () => Boolean((await todoNamed(TODO_TITLE))?.doneAt), "done on Perry's list", 20);
    assert.ok(sent.slice(from).some((s) => s.path === "todos:setDone" && s.body.includes('"done":true')), "setDone not recorded");
    await until(() => p.visible('[data-testid="todo-undo"]'), "the Undo notice", 10);
    await p.shot("20-todos-ticked");
    await p.tapText("Undo");
    await until(async () => { const todo = await todoNamed(TODO_TITLE); return Boolean(todo && !todo.doneAt); }, "back on the list", 20);
    await until(async () => !(await inSection("done", TODO_TITLE)), "out of Done today", 20);
    await p.shot("21-todos-tick-undone");
  });

  await step("todosSwipeToTomorrowThenUndo", async () => {
    const { timezone } = await todoList();
    const today = onOwnersClock(Date.now(), timezone).day;
    const tomorrow = dayAfter(today);
    // Due tomorrow already (added after 2 pm), a swipe to tomorrow would change nothing: first it is today's, late.
    if (onOwnersClock(todoDue, timezone).day !== today) {
      // A day back, then by however far a clock change that night moved 2 pm, so it is today at 2 pm on the owner's clock.
      const dayBack = onOwnersClock(todoDue - 86_400_000, timezone);
      const todayAtTwo = todoDue - 86_400_000 - ((dayBack.hour - 14) * 60 + dayBack.minute) * 60_000;
      await call("todos:edit", { key: KEY, id: todoId, dueAt: todayAtTwo });
      todoDue = todayAtTwo;
      assert.deepEqual(onOwnersClock(todoDue, timezone), { day: today, hour: 14, minute: 0 }, "not moved to today at 2 pm");
      await until(() => inSection("today", TODO_TITLE), "the to-do in Today", 20);
    }
    const from = sent.length;
    const edits = () => sent.slice(from).filter((s) => s.path === "todos:edit").length;
    assert.ok(await mark('[data-testid="todo-row"]', TODO_TITLE), "the to-do's row");
    await swipeRow(1);
    await until(async () => edits() >= 1, "the swipe's todos:edit", 20);
    await until(async () => { const todo = await todoNamed(TODO_TITLE); return Boolean(todo?.dueAt) && onOwnersClock(todo!.dueAt!, timezone).day === tomorrow; }, "moved to tomorrow", 20);
    const moved = (await todoNamed(TODO_TITLE))!;
    assert.deepEqual(onOwnersClock(moved.dueAt!, timezone), { day: tomorrow, hour: 14, minute: 0 });
    await until(() => inSection("later", TODO_TITLE), "the to-do in Later", 20);
    await until(() => p.visible('[data-testid="todo-undo"]'), "the Undo notice", 10);
    await p.shot("22-todos-tomorrow");
    await p.tapText("Undo");
    await until(async () => edits() >= 2, "Undo's todos:edit", 20);
    await until(async () => (await todoNamed(TODO_TITLE))?.dueAt === todoDue, "its time put back", 20);
    await until(() => inSection("today", TODO_TITLE), "the to-do back in Today", 20);
    await p.shot("23-todos-tomorrow-undone");
  });

  await step("todosEditSheetRenamesAndRepeats", async () => {
    await until(() => rowOpens(TODO_TITLE), "its row, once Perry has it back", 20);
    assert.ok(await mark('[data-testid="todo-row"] [role="button"]', TODO_TITLE), "the to-do's row to open");
    await p.tap('[data-e2e="row"]');
    await until(async () => decodeURIComponent(await p.js(`location.pathname`) as string).startsWith("/todo/"), "the to-do's sheet", 20);
    await until(() => p.visible('[data-testid="todo-title"]'), "the title in the sheet", 20);
    await inPage<boolean>(`function () { const e = document.querySelector('[data-testid="todo-title"]'); e.focus(); e.select(); return true; }`);
    await p.send("Input.insertText", { text: TODO_RENAMED });
    rejectRename = true;
    try {
      await inPage(`function () { document.querySelector('[data-testid="todo-title"]').blur(); }`);
      await onScreen("Couldn't rename the to-do", 10);
      assert.equal(await inPage<string>(`function () { return document.querySelector('[data-testid="todo-title"]').value; }`), TODO_RENAMED);
      assert.ok(await todoNamed(TODO_TITLE), "the rejected rename changed Perry's title");
    } finally {
      rejectRename = false;
    }
    await p.tapText("Every day", "radio");
    await until(async () => /^\d+ \d+ \* \* \*$/.test((await todoNamed(TODO_TITLE) ?? await todoNamed(TODO_RENAMED))?.repeat ?? ""), "a daily repeat on Perry's list", 20);
    await p.shot("24-todos-sheet");
    await p.tap('[data-testid="todo-sheet"] [aria-label="Done"]');
    await until(async () => Boolean(await todoNamed(TODO_RENAMED)), "the new title on Perry's list", 20);
    const edited = (await todoNamed(TODO_RENAMED))!;
    assert.match(edited.repeat ?? "", /^0 14 \* \* \*$/, `repeat ${edited.repeat}`);
    await until(async () => (await p.js(`location.pathname`) as string).startsWith("/todos"), "back on the To-dos tab", 20);
    await onScreen(TODO_RENAMED);
    await p.shot("25-todos-edited");
    return { repeat: edited.repeat };
  });

  await step("todosDeleteConfirmedThenUndo", async () => {
    await until(() => rowOpens(TODO_RENAMED), "its row", 20);
    assert.ok(await mark('[data-testid="todo-row"] [role="button"]', TODO_RENAMED), "the to-do's row to open");
    await p.tap('[data-e2e="row"]');
    await until(() => p.visible('[data-testid="todo-sheet"] [aria-label="Delete"]'), "Delete in the sheet", 20);
    await p.tap('[data-testid="todo-sheet"] [aria-label="Delete"]');
    await until(() => p.visible('[data-testid="action-sheet"]'), "Delete asks first", 10);
    await p.shot("26-todos-delete-asks");
    await p.tap('[data-testid="action-sheet"] [aria-label="Delete"]');
    await until(async () => !(await todoNamed(TODO_RENAMED)), "deleted from Perry's list", 20);
    await until(async () => (await p.js(`location.pathname`) as string).startsWith("/todos"), "back on the To-dos tab", 20);
    await until(() => p.visible('[data-testid="todo-undo"]'), "the Undo notice", 10);
    await p.shot("27-todos-deleted");
    await p.tapText("Undo");
    await until(async () => Boolean(await todoNamed(TODO_RENAMED)), "restored on Perry's list", 20);
    const back = (await todoNamed(TODO_RENAMED))!;
    assert.equal(back.dueAt, todoDue, "restored at another time");
    assert.match(back.repeat ?? "", /^0 14 \* \* \*$/, "restored without its repeat");
    todoId = back.id;
    await onScreen(TODO_RENAMED);
    await p.shot("28-todos-restored");
  });

  await step("todoNotificationOpensTheTab", async () => {
    assert.ok(todoId, "no to-do to be reminded of");
    const earlier: string[] = [];
    try {
      for (let i = 0; i < 18; i++) {
        earlier.push(await call<string>("todos:add", { key: KEY, title: `Earlier to-do ${i + 1}`, dueAt: todoDue - 86_400_000 }));
      }
      const row = () => inPage<{ color: string; visible: boolean; below: boolean } | null>(`function (title) {
        const el = [...document.querySelectorAll('[data-testid="todo-row"]')].find((row) => row.innerText.includes(title));
        if (!el) return null;
        const { top, bottom } = el.getBoundingClientRect();
        return { color: getComputedStyle(el).backgroundColor, visible: top >= 0 && bottom <= innerHeight, below: top >= innerHeight };
      }`, TODO_RENAMED);
      await until(async () => (await row())?.below === true, "the target below the viewport", 20);
      const before = (await row())!.color;
      await tab("Chats", "/");
      await until(() => p.visible('[aria-label="New chat"]'), "the chat list", 20);
      assert.equal(await openNotification("push-todo", { kind: "todo", todoId }), true, "the app does not listen for taps");
      await until(async () => (await p.js(`location.pathname`) as string).startsWith("/todos"), "the To-dos tab from the notification", 30);
      await until(async () => { const target = await row(); return !!target?.visible && target.color !== before; }, "the target visible and lit", 10);
      const lit = (await row())!.color;
      await p.shot("29-todos-from-notification");
      await until(async () => (await row())?.color === before, "the highlight gone", 10);
      return { lit, after: before };
    } finally {
      await Promise.allSettled([...earlier, todoId].map((id) => call("todos:remove", { key: KEY, id })));
    }
  });

  // A relaunch paints the list kept on the phone first; the first delete then, by a full swipe, Undone at once.
  await step("todosUndoTheFirstDeleteAfterARelaunch", async () => {
    const title = "Buy milk";
    const id = await call("todos:add", { key: KEY, title }) as string;
    await tab("To-dos", "/todos");
    await onScreen(title);
    await tab("Chats", "/");
    await until(async () => (await p.js(`location.pathname`)) === "/", "away from To-dos", 10);
    await until(() => inPage<boolean>(`function (title) { return Object.keys(localStorage).some((k) => (localStorage.getItem(k) ?? "").includes(title)); }`, title), "the list kept on the phone", 20);
    await p.send("Page.navigate", { url: `${ORIGIN}/todos` });
    await until(() => inSection("later", title), "the kept list after the relaunch", 30);
    await until(() => rowOpens(title), "its row, once Perry's list is read", 30);
    assert.ok(await mark('[data-testid="todo-row"]', title), "the to-do's row");
    await swipeRow(-1);
    await until(async () => !(await todoNamed(title)), "deleted from Perry's list", 20);
    await until(() => p.visible('[data-testid="todo-undo"]'), "the Undo notice", 10);
    await p.tapText("Undo");
    await until(async () => Boolean(await todoNamed(title)), "restored on Perry's list", 20);
    await until(() => inSection("later", title), "back on the list", 20);
    await until(async () => !(await p.visible('[data-testid="todo-undo"]')), "the notice gone", 10);
    await p.shot("30-todos-undo-after-relaunch");
    await call("todos:remove", { key: KEY, id: (await todoNamed(title))?.id ?? id }).catch(() => {});
  });

  // Perry's list can't be read: the sheet says so, over the copy kept on the phone, read only, or alone without one.
  await step("todoSheetSaysItsReadFailed", async () => {
    const title = "Water the plants";
    const id = await call("todos:add", { key: KEY, title }) as string;
    const field = () => inPage<{ title: string; readOnly: boolean } | null>(`function () {
      const e = document.querySelector('[data-testid="todo-title"]');
      return e ? { title: e.value, readOnly: e.readOnly || e.disabled } : null;
    }`);
    const failed = () => inPage<boolean>(`function () {
      return [...document.querySelectorAll('[data-testid="todo-sheet"] [role="alert"]')].some((e) => e.innerText.includes("Perry can't show this to-do right now."));
    }`);
    const loading = () => inPage<number>(`function () { return document.querySelectorAll('[data-testid="todo-sheet"] [role="progressbar"]').length; }`);
    try {
      await tab("To-dos", "/todos");
      await onScreen(title);
      await until(() => inPage<boolean>(`function (title) { return Object.keys(localStorage).some((k) => (localStorage.getItem(k) ?? "").includes(title)); }`, title), "the list kept on the phone", 20);
      failTodos = true;
      await p.send("Page.navigate", { url: `${ORIGIN}/todo/${id}` });
      await until(async () => await failed() && (await field())?.title === title, "the message over the kept to-do", 40);
      assert.equal((await field())!.readOnly, true, "the kept to-do can be edited");
      assert.equal(await loading(), 0, "a spinner in the sheet");
      await p.shot("30b-todo-sheet-read-failed");
      failTodos = false;
      // A change on Perry's list asks it again.
      await call("todos:edit", { key: KEY, id, title: `${title} today` });
      await until(async () => { const now = await field(); return now?.title === `${title} today` && !now.readOnly && !(await failed()); }, "Perry's to-do, to edit", 40);
      failTodos = true;
      await inPage(`function () { localStorage.removeItem("perry.todos"); }`);
      await p.send("Page.navigate", { url: `${ORIGIN}/todo/${id}?again=1` });
      await until(async () => await failed() && (await field()) === null, "the message alone", 40);
      assert.equal(await loading(), 0, "a spinner in the sheet");
    } finally {
      failTodos = false;
      await call("todos:remove", { key: KEY, id }).catch(() => {});
      await p.send("Page.navigate", { url: `${ORIGIN}/todos` });
      await until(() => p.visible('[data-testid="todo-add"]'), "back on the To-dos tab", 30);
    }
  });

  // --- The Library tab: a file Perry made, its page, Share and Delete; a meeting's notes, Ask, and its notification ---
  type LibraryRow = { id: string; name: string; by: string; size: number; source: { label: string; href?: string } };
  const libraryList = async (by?: string) => (await call<{ items: LibraryRow[] }>("library:list", { key: KEY, ...(by ? { by } : {}) })).items;
  const MADE_FILE = "perry-chart.png";
  const MEETING_TITLE = "Phone sync";
  const MEETING_ACTION = "Send the release notes";
  let madeFile: LibraryRow | undefined;
  let meetingId = "";
  let meetingPush: Pushed | undefined;

  await step("libraryFileMadeByPerry", async () => {
    // Perry shows a file in its reply (share_file, as an engine does), which puts it in the Library as made by Perry.
    const path = join(fixtures, MADE_FILE);
    writeFileSync(path, readFileSync(join(fixtures, "photo.png")));
    await call("dashboard:sendChat", { key: KEY, id: chatId, text: `TOOL share_file ${JSON.stringify({ path })}` });
    await until(async () => Boolean(madeFile = (await libraryList("perry")).find((item) => item.name === MADE_FILE)), "the file in the Library as made by Perry", 90);
    await until(async () => !(await app.getChat(chatId)).isRunning, "the reply that shared it", 60);
    const chatTitle = (await app.getChat(chatId)).title;
    assert.equal(madeFile!.source.href, `/chat/${chatId}`, "not from its chat");
    await tab("Library", "/library");
    await until(() => p.visible('[data-testid="library-files"]'), "the Library's files", 30);
    await until(() => mark('[data-testid="library-file"]', MADE_FILE), "the file's tile under Files", 30);
    await p.shot("30-library-files");
    // Made by Perry keeps it, and leaves out the photo the owner sent.
    await p.tap('[aria-label="Made by Perry"]');
    await until(async () => !(await mark('[data-testid="library-file"]', "photo.png")), "the owner's photo filtered out", 10);
    assert.ok(await mark('[data-testid="library-file"]', MADE_FILE), "the file is not under Made by Perry");
    await p.shot("31-library-made-by-perry");
    await p.tap('[data-e2e="row"]');
    await until(async () => decodeURIComponent(await p.js(`location.pathname`) as string) === `/file/${madeFile!.id}`, "the file's page", 20);
    await until(async () => (await inPage<string>(`function () { return document.querySelector('[data-testid="library-file-source"]')?.innerText ?? ""; }`)).includes(chatTitle), "where it came from", 20);
    // The picture, fetched with the phone's key (a browser's Image can't send it).
    await until(() => inPage<boolean>(`function () { const e = document.querySelector('[data-testid="library-picture"] img'); return Boolean(e && e.complete && e.naturalWidth > 0 && e.src.startsWith("blob:")); }`), "the picture shown", 20);
    await p.shot("32-library-file-page");
    return { id: madeFile!.id, from: chatTitle };
  });

  await step("libraryFileSharedAndOpensItsChat", async () => {
    assert.ok(madeFile, "no file Perry made");
    const server = (await stored())!;
    // The web build downloads it, as a browser does: the link it clicks is recorded instead of followed.
    await inPage<boolean>(`function () { window.__shared = []; HTMLAnchorElement.prototype.click = function () { window.__shared.push({ href: this.href, download: this.download }); }; return true; }`);
    await p.tap('[aria-label="Share"]');
    await until(async () => (await inPage<number>(`function () { return window.__shared.length; }`)) === 1, "the file handed over", 20);
    const [shared] = await inPage<Array<{ href: string; download: string }>>(`function () { return window.__shared; }`);
    assert.equal(shared.download, MADE_FILE);
    assert.match(shared.href, /^blob:/);
    const bytes = await inPage<number>(`function (href) { return fetch(href).then((r) => r.blob()).then((b) => b.size); }`, shared.href);
    assert.equal(bytes, readFileSync(join(fixtures, MADE_FILE)).length, "not the whole file");
    // Fetched with the phone's key (by the picture, and kept for Share). The grid's thumbnail asks too, without it: a
    // browser's Image can't send headers.
    const asks = sent.filter((s) => s.path === `/api/media/library/${madeFile!.id}`);
    assert.ok(asks.length, "the file was not fetched from Perry");
    const asked = asks.find((s) => s.headers.authorization === `Bearer ${server.key}`);
    // Which key each carried, never the key itself.
    assert.ok(asked, `not with the phone's own key: ${asks.map((s) => s.headers.authorization === undefined ? "none" : s.headers.authorization === `Bearer ${server.key}` ? "the phone's" : "another").join(", ")}`);
    await p.shot("33-library-shared");
    // Where it came from opens that chat.
    await p.tap('[data-testid="library-file-source"]');
    await until(async () => (await p.js(`location.pathname`)) === `/chat/${chatId}`, "the chat it came from", 20);
    await p.js(`history.back(), true`);
    await until(async () => decodeURIComponent(await p.js(`location.pathname`) as string) === `/file/${madeFile!.id}`, "back on the file's page", 20);
    return { bytes, status: asked.status };
  });

  await step("libraryDeleteConfirmed", async () => {
    assert.ok(madeFile, "no file to delete");
    // The one on top: the screens under the page stay laid out beneath it, with Deletes of their own (a to-do row's
    // swipe action), so the file's is the Delete that is itself at its middle.
    const onTop = () => inPage<boolean>(`function () {
      document.querySelectorAll('[data-e2e="row"]').forEach((other) => other.removeAttribute("data-e2e"));
      const e = [...document.querySelectorAll('[role="button"][aria-label="Delete"]')].find((e) => {
        const r = e.getBoundingClientRect();
        if (!r.height || e.getAttribute("aria-disabled") === "true") return false;
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return Boolean(hit) && e.contains(hit);
      });
      if (!e) return false; e.setAttribute("data-e2e", "row"); return true; }`);
    // Back from the chat, the page may still be sliding in, and a tap mid-slide is lost: tap again until it asks.
    let asked = false;
    for (let tries = 0; tries < 3 && !asked; tries++) {
      await until(onTop, "Delete on the file's page", 20);
      await p.tap('[data-e2e="row"]');
      asked = await until(() => p.visible('[data-testid="action-sheet"]'), "Delete asks first", 4).then(() => true, () => false);
    }
    assert.ok(asked, "Delete didn't ask first");
    assert.ok((await inPage<string>(`function () { return document.querySelector('[data-testid="action-sheet"]').innerText; }`)).includes(`Delete ${MADE_FILE}?`), "not the file's name in the question");
    await p.shot("34-library-delete-asks");
    await p.tap('[data-testid="action-sheet"] [aria-label="Delete"]');
    await until(async () => !(await libraryList()).some((item) => item.id === madeFile!.id), "gone from library:list", 20);
    await until(async () => (await p.js(`location.pathname`) as string).startsWith("/library"), "back on the Library", 20);
    await until(async () => !(await mark('[data-testid="library-file"]', MADE_FILE)), "its tile gone", 20);
    await p.shot("35-library-deleted");
  });

  await step("libraryMeetingNotesAndAsk", async () => {
    // A call the desktop pet took notes of, written up as a runner would (as artifacts/apps-push does).
    const from = pushed.length;
    const started = await call<string | { id: string }>("meetings:start", { key: KEY, title: MEETING_TITLE });
    meetingId = typeof started === "string" ? started : started.id;
    await call("meetings:appendSegments", { key: KEY, id: meetingId, segments: [
      { seq: 0, source: "you", startMs: 0, endMs: 4000, text: "Can we ship the Library tab on Friday?" },
      { seq: 1, source: "them", startMs: 4000, endMs: 9000, text: "Yes, Friday works. Sam sends the release notes." },
    ] });
    await call("meetings:finish", { key: KEY, id: meetingId });
    const token = String(rows("runners")[0]?.token ?? "");
    const claim = await call<{ claim: string } | null>("meetings:claimNotes", { token, id: meetingId });
    assert.ok(claim, "the notes could not be claimed");
    await call("meetings:finishNotes", { token, id: meetingId, claim: claim.claim, title: MEETING_TITLE, markdown: "## Summary\n\nWe agreed to ship the Library tab on Friday.", actions: [{ text: MEETING_ACTION, owner: "Sam" }] });
    await until(() => Boolean(meetingPush = pushed.slice(from).find((m) => m.data.meetingId === meetingId)), "Meeting notes ready at the stand-in Expo", 30);
    assert.equal(meetingPush!.data.kind, "meeting");
    await tab("Library", "/library");
    await until(() => p.visible('[role="tab"][aria-label="Meetings"]'), "the Library's switch", 30);
    await p.tap('[role="tab"][aria-label="Meetings"]');
    await until(() => mark('[data-testid="library-meeting"]', MEETING_TITLE), "the meeting under Meetings", 30);
    await p.shot("36-library-meetings");
    await p.tap('[data-e2e="row"]');
    await until(async () => (await p.js(`location.pathname`)) === `/meeting/${meetingId}`, "the meeting's page", 20);
    await until(async () => (await inPage<string>(`function () { return document.querySelector('[data-testid="meeting-summary"]')?.innerText ?? ""; }`)).includes("ship the Library tab on Friday"), "its summary", 20);
    // Its notes and transcript kept on the phone, for the next look and for offline.
    await until(() => inPage<boolean>(`function (id) { const kept = localStorage.getItem("perry.library-meeting-pages") ?? ""; return kept.includes(id) && kept.includes("ship the Library tab") && kept.includes("Sam sends the release notes."); }`, meetingId), "the meeting's notes and transcript kept on the phone", 20);
    const actions = await inPage<string>(`function () { return document.querySelector('[data-testid="meeting-actions"]')?.innerText ?? ""; }`);
    assert.ok(actions.includes(MEETING_ACTION) && actions.includes("Sam"), `not its action item with who: ${actions}`);
    await p.tap(`[aria-label="Add to to-dos: ${MEETING_ACTION}"]`);
    await until(async () => Boolean(await todoNamed(MEETING_ACTION)), "the action item on the to-do list", 20);
    await until(() => p.visible(`[aria-label="Added to to-dos: ${MEETING_ACTION}"]`), "Added", 20);
    await p.shot("37-meeting-notes");
    // The transcript, on a page of its own.
    await p.tap('[data-testid="meeting-transcript"]');
    await until(async () => (await p.js(`location.pathname`)) === `/meeting/${meetingId}/transcript`, "the transcript's page", 20);
    await onScreen("Sam sends the release notes.");
    await p.shot("38-meeting-transcript");
    await p.js(`history.back(), true`);
    await until(async () => (await p.js(`location.pathname`)) === `/meeting/${meetingId}`, "back on the meeting", 20);
    // Ask about this meeting: a new chat that has Perry read it first, which opens with the answer.
    await until(() => p.visible('input[aria-label="Ask about this meeting"]'), "the Ask field", 20);
    await p.type('input[aria-label="Ask about this meeting"]', "What did we agree?");
    await p.tap('[aria-label="Ask"]');
    await until(async () => /^\/chat\/[\w-]+$/.test(await p.js(`location.pathname`) as string), "the chat with the question", 30);
    const asked = (await p.js(`location.pathname`) as string).split("/").pop()!;
    assert.notEqual(asked, chatId);
    const question = (await app.messagesOf(asked)).find((m) => m.role === "user")?.text ?? "";
    assert.ok(question.startsWith(`“${MEETING_TITLE}” (`) && question.includes("What did we agree?"), `not the meeting's question: ${question}`);
    // Its id last, for Perry to open it by (read_meeting_transcript), after what the owner reads.
    assert.ok(question.trimEnd().endsWith(`(Meeting id: ${meetingId})`), `not the meeting's id at the end: ${question}`);
    await until(async () => !(await app.getChat(asked)).isRunning && (await app.lastReply(asked)).length > 0, "Perry's answer", 90);
    const answer = await app.lastReply(asked);
    await onScreen(answer.slice(0, 20));
    await p.shot("39-meeting-asked");
    await call("todos:remove", { key: KEY, id: (await todoNamed(MEETING_ACTION))!.id }).catch(() => {});
    await call("dashboard:deleteChat", { key: KEY, id: asked }).catch(() => {});
    return { asked, answer: answer.slice(0, 60) };
  });

  await step("meetingNotificationOpensItsPage", async () => {
    assert.ok(meetingPush, "no Meeting notes ready push");
    await tab("Chats", "/");
    await until(() => p.visible('[aria-label="New chat"]'), "the chat list", 20);
    assert.equal(await openNotification("push-meeting", meetingPush!.data), true, "the app does not listen for taps");
    await until(async () => (await p.js(`location.pathname`)) === `/meeting/${meetingId}`, "the meeting's page from its notification", 30);
    await until(() => p.visible('[data-testid="meeting-summary"]'), "its notes", 20);
    await p.shot("40-meeting-from-notification");
    // Renamed in place from the header, then deleted, asked first.
    await p.tap('[data-testid="meeting-menu"] [aria-label="Rename"]');
    await inPage<boolean>(`function () { const e = document.querySelector('input[aria-label="Meeting title"]'); e.focus(); e.select(); return true; }`);
    await p.send("Input.insertText", { text: "Phone sync, renamed" });
    await inPage<boolean>(`function () { document.querySelector('input[aria-label="Meeting title"]').blur(); return true; }`);
    await until(async () => (await call<{ title: string } | null>("meetings:get", { key: KEY, id: meetingId }))?.title === "Phone sync, renamed", "the new title at Perry", 20);
    await p.tap('[data-testid="meeting-menu"] [aria-label="Delete"]');
    await until(() => p.visible('[data-testid="action-sheet"]'), "Delete asks first", 10);
    await p.shot("41-meeting-delete-asks");
    await p.tap('[data-testid="action-sheet"] [aria-label="Delete"]');
    await until(async () => (await call<unknown>("meetings:get", { key: KEY, id: meetingId })) === null, "the meeting deleted", 20);
    await until(async () => !(await p.js(`location.pathname`) as string).startsWith("/meeting/"), "off the deleted meeting's page", 20);
    return { route: `/meeting/${meetingId}` };
  });

  // --- Settings, from the gear on Chats, and what stays on the computer -------------------------------------------------
  // A step that failed midway above can leave Perry paused.
  if ((await call<{ paused?: boolean }>("pause:status", { key: KEY }).catch(() => ({ paused: false }))).paused) await call("pause:set", { key: KEY, paused: false });
  const DESKTOP_AREAS = ["Riff", "Brain", "Projects", "Apps & skills", "Engines", "Devices", "Desktop pet", "Telegram", "WhatsApp", "People",
    "Access & approvals", "Logins & secrets", "Dashboard key", "Internet", "Activity log", "Updates", "General", "Notifications"];

  await step("settingsAndOnYourComputer_gearOpensSettings", async () => {
    await openSettings();
    // The computer's name, as the phone shows it.
    const computer = hostname().replace(/\.local$/i, "");
    const rowsShown = [computer, "Connected", "Pause Perry", "Running", "Check for updates", "This phone", "Notifications", "Chats", "Connection", "On your computer", "About", "Unpair this phone"];
    await until(async () => { const text = await textOf("settings"); return rowsShown.every((words) => text.includes(words)); }, "Settings' rows and where each stands", 30)
      .catch(async (error: unknown) => { throw new Error(`${String(error)}: ${await textOf("settings")}`); });
    const said = await textOf("settings");
    assert.doesNotMatch(said, /Tap again|Dashboard tab/);
    await p.shot("9-settings");
    await settingsPage("settings-computer", "settings-computer-page", "/settings/computer");
    const page = await textOf("settings-computer-page");
    assert.ok(page.includes("These need a bigger screen or your computer's own permissions. Open Perry on your computer to use them."), "the intro line");
    const missing = DESKTOP_AREAS.filter((area) => !page.split("\n").some((line) => line.trim() === area));
    assert.deepEqual(missing, []);
    // Nothing on it opens: no buttons, no chevrons.
    assert.equal(await inPage<number>(`function () { return document.querySelectorAll('[data-testid="settings-computer-page"] [role="button"]').length; }`), 0);
    await p.shot("9a-on-your-computer");
    return { areas: await p.count('[data-testid="desktop-area"]') };
  });

  await step("settingsAndOnYourComputer_noPerryCommandOnAnyScreen", async () => {
    const COMMAND = /\bperry (remote|open|start|stop|pair|unpair|setup|install|uninstall|update|upgrade|login|logout|run|doctor|status|serve|key|devices|restart|logs|config|connect|reset)\b/;
    const seen: Record<string, string> = {};
    for (const [label, path] of [["Chats", "/"], ["Board", "/board"], ["To-dos", "/todos"], ["Library", "/library"]] as const) {
      await tab(label, path);
      await sleep(1500);
      seen[label] = await p.text();
    }
    await openSettings();
    seen.Settings = await p.text();
    for (const [row, page, path] of [["settings-notifications", "settings-notifications-page", "/settings/notifications"], ["settings-chats", "settings-chats-page", "/settings/chats"],
      ["settings-connection", "settings-connection-page", "/settings/connection"], ["settings-computer", "settings-computer-page", "/settings/computer"], ["settings-about", "settings-about-page", "/settings/about"]] as const) {
      await settingsPage(row, page, path);
      await sleep(800);
      seen[path] = await p.text();
      await backToSettings();
    }
    const commands = Object.entries(seen).flatMap(([where, text]) => (text.match(new RegExp(COMMAND, "g")) ?? []).map((hit) => `${where}: ${hit}`));
    assert.deepEqual(commands, []);
    await p.shot("9b-settings-after-every-page");
    return { screens: Object.keys(seen) };
  });

  await step("settingsAndOnYourComputer_pagesSave", async () => {
    // Notifications: a switch saved with push:setPrefs, read back from Perry.
    await settingsPage("settings-notifications", "settings-notifications-page", "/settings/notifications");
    await until(() => p.visible('[aria-label="Finished replies"]'), "the notification switches", 30);
    const device = (await stored())!.deviceId;
    const from = sent.length;
    await p.tap('[aria-label="Finished replies"]');
    await until(() => rows("petDevices").find((d) => d._id === device)?.notify?.replies === false, "replies off in Perry", 20);
    assert.ok(sent.slice(from).some((s) => s.path === "push:setPrefs" && s.body.includes('"replies":false')));
    await p.shot("9c-settings-notifications");
    await p.tap('[aria-label="Finished replies"]');
    await until(() => rows("petDevices").find((d) => d._id === device)?.notify?.replies !== false, "replies on again", 20);
    await backToSettings();
    // Chats: a day more on settling, read back from Perry.
    await settingsPage("settings-chats", "settings-chats-page", "/settings/chats");
    type Retention = { autoSettleDays: number | null; deleteSettledDays: number | null };
    const before = await call<Retention>("settle:getRetention", { key: KEY });
    if (before.autoSettleDays === null) {
      await p.tap('[aria-label="Settle idle chats"]');
      await until(async () => (await call<Retention>("settle:getRetention", { key: KEY })).autoSettleDays !== null, "settling on", 20);
    }
    const days = (await call<Retention>("settle:getRetention", { key: KEY })).autoSettleDays!;
    await until(async () => (await inPage<string>(`function () { return document.querySelector('[data-testid="Settle idle chats-days"]')?.innerText ?? ""; }`)) === String(days), "the days on the phone", 20);
    const step = days >= 30 ? "One day fewer" : "One day more";
    await inPage<boolean>(`function (label) { const box = document.querySelector('[data-testid="chat-settings"]'); const e = [...box.querySelectorAll('[aria-label="' + CSS.escape(label) + '"]')][0]; e.setAttribute("data-e2e", "stepper"); return true; }`, step);
    await p.tap('[data-e2e="stepper"]');
    const want = days >= 30 ? days - 1 : days + 1;
    await until(async () => (await call<Retention>("settle:getRetention", { key: KEY })).autoSettleDays === want, `${want} days at Perry`, 20);
    await p.shot("9d-settings-chats");
    await call("settle:setRetention", { key: KEY, autoSettleDays: before.autoSettleDays }).catch(() => {});
    await backToSettings();
    // Connection: the address in use, and how it is reached.
    await settingsPage("settings-connection", "settings-connection-page", "/settings/connection");
    const connection = await textOf("settings-connection-page");
    assert.ok(connection.includes(ORIGIN), `the address in use not shown: ${connection}`);
    assert.match(connection, /Connected over\n(Wi-Fi|Tailscale|Internet|This device)/);
    // The warning for a plain-http address on the local network; a Tailscale address is encrypted by Tailscale.
    const over = connection.match(/Connected over\n(\S+)/)?.[1];
    assert.equal(connection.includes("This address is not encrypted (http)"), over === "Wi-Fi" || over === "Internet", `the warning with ${over}`);
    await p.shot("9e-settings-connection");
    await backToSettings();
    return { days: [days, want] };
  });

  await step("settingsAndOnYourComputer_pauseRoundTrips", async () => {
    const paused = async () => Boolean((await call<{ paused?: boolean }>("pause:status", { key: KEY })).paused);
    await openSettings();
    await until(async () => (await p.js(`document.querySelector('[data-testid="settings-pause"]')?.getAttribute("aria-disabled")`)) !== "true", "Pause in Settings", 20);
    await p.tap('[data-testid="settings-pause"]');
    await until(() => p.visible('[data-testid="action-sheet"]'), "the pause sheet", 10);
    await p.tap('[data-testid="action-sheet"] [aria-label="Pause Perry"]');
    await until(paused, "Perry paused", 20);
    await until(async () => (await textOf("settings-pause")).includes("Paused"), "Settings saying Paused", 20);
    await p.shot("9f-settings-paused");
    await until(async () => (await p.js(`document.querySelector('[data-testid="settings-pause"]')?.getAttribute("aria-disabled")`)) !== "true", "Resume in Settings", 20);
    await p.tap('[data-testid="settings-pause"]');
    await until(() => p.visible('[data-testid="action-sheet"]'), "the resume sheet", 10);
    await p.tap('[data-testid="action-sheet"] [aria-label="Resume Perry"]');
    await until(async () => !(await paused()), "Perry resumed", 20);
    await until(async () => (await textOf("settings-pause")).includes("Running"), "Settings saying Running", 20);
  });

  await step("settingsAndOnYourComputer_pairLinkToTheSamePerry", async () => {
    const before = (await stored())!;
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    // perry://pair?… as the browser opens it: the same fields at /pair, given to the browser as an address, not a script.
    const link = new URL("/pair", ORIGIN);
    for (const [name, value] of [["v", "1"], ["c", code], ["u", ORIGIN], ["s", version.serverId], ["n", version.name]]) link.searchParams.append(name, value);
    await p.send("Page.navigate", { url: link.href });
    await until(async () => (await p.visible('[data-testid="action-sheet"]')) && (await textOf("action-sheet")).includes("Already paired with this Perry"), "Already paired with this Perry", 60);
    await p.shot("9g-already-paired");
    await p.tap('[data-testid="action-sheet"] [aria-label="OK"]');
    await until(async () => !(await p.visible('[data-testid="action-sheet"]')), "the sheet closed", 10);
    await until(() => p.visible('[aria-label="New chat"]'), "still in the app", 30);
    // A link without the server's id (every link Perry makes has one, a hand-made one may not): the same Perry by the
    // address this phone already uses, never "Pair with the new Perry?".
    const bare = new URL("/pair", ORIGIN);
    for (const [name, value] of [["v", "1"], ["c", code], ["u", ORIGIN]]) bare.searchParams.append(name, value);
    await p.send("Page.navigate", { url: bare.href });
    await until(async () => (await p.visible('[data-testid="action-sheet"]')) && (await textOf("action-sheet")).includes("Already paired with this Perry"), "Already paired, from a link without the server id", 60);
    assert.doesNotMatch(await textOf("action-sheet"), /new Perry/);
    await p.shot("9h-already-paired-no-id");
    await p.tap('[data-testid="action-sheet"] [aria-label="OK"]');
    await until(async () => !(await p.visible('[data-testid="action-sheet"]')), "the sheet closed again", 10);
    await until(() => p.visible('[aria-label="New chat"]'), "still in the app after the second link", 30);
    const after = (await stored())!;
    assert.deepEqual([after.key, after.deviceId], [before.key, before.deviceId]);
    const listed = (await call<{ devices: Array<{ id: string; kind: string }> }>("devices:list", { key: KEY })).devices.filter((d) => d.kind === "phone");
    assert.deepEqual(listed.map((d) => d.id), [before.deviceId]);
  });

  await step("settingsAndOnYourComputer_unpairForgetsTheKey", async () => {
    const before = (await stored())!;
    await until(() => rows("pushTokens").some((t) => t.device === before.deviceId), "this phone's push token before", 30);
    await unpairFromSettings();
    assert.equal(await stored(), null);
    // Perry keeps no push token for it: it gets nothing more.
    await until(() => !rows("pushTokens").some((t) => t.device === before.deviceId), "push:unregister on unpairing", 20);
    await p.send("Page.reload");
    await sleep(3000);
    await until(() => p.visible('input[aria-label="Pairing code"]'), "still the pair screen after a reload", 60);
    assert.equal(await stored(), null);
    await p.shot("9h-unpaired");
    // Paired again for what follows, by the QR's link typed into the code field.
    const qr = await call<{ qr: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    await p.type('input[aria-label="Pairing code"]', qr.qr);
    await until(() => p.visible('[aria-label="New chat"]'), "the chat list", 60);
    return { device: before.deviceId };
  });

  // --- The desktop app, against the same Perry ---------------------------------------------------------------------
  type Approval = { id: string; chat?: { id: string; title: string } };
  const askToRun = async (command: string) => {
    const chat = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:renameChat", { key: KEY, id: chat, title: `Run ${command.split(" ").pop()}` });
    await call("dashboard:sendChat", { key: KEY, id: chat, text: `RUN ${command}` });
    let found: Approval | undefined;
    await until(async () => Boolean(found = (await call<Approval[]>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chat)), "an approval", 60);
    return { chat, approval: found! };
  };
  const settle = async ({ chat, approval: row }: { chat: string; approval: Approval }) => {
    await call("approvals:decide", { key: KEY, id: row.id, approved: true });
    await until(async () => !(await app.getChat(chat)).isRunning, "the reply finished", 60);
  };
  let desktopDevice = "";
  if (room) {
    desktops = desktopApps(room, app, OUT);
    const { launch, notification } = desktops;
    const { shown, press } = room;
    await step("desktopLocalOwnerMode", async () => {
      writeFileSync(ENV_FILE, `# written by artifacts/apps-integration/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
      desktop = await launch();
      const one = desktop;
      await until(() => one.signedIn(), "the dashboard signed in with the owner key", 90);
      await until(async () => (await one.titles()).includes("Nothing needs you"), "the tray with nothing waiting", 30);
      await one.close();
      await until(async () => (await one.state()) === null, "the window closed", 10);
      const before = shown().length;
      const asked = await askToRun("echo desktop-local");
      await until(async () => (await one.titles()).includes("Needs you (1)"), "Needs you (1) in the tray", 30);
      const note = await notification(before, "Perry needs your approval");
      press(note);
      await until(async () => (await one.state())?.url === `${BASE}/chat/${asked.chat}` && one.signedIn(), "the approval's chat opened from the notification", 60);
      await one.shot("10-desktop-local.png");
      await settle(asked);
      await until(async () => (await one.titles()).includes("Nothing needs you"), "the count back to none", 30);
      return { notification: note.body, pushedToThePhoneToo: pushed.some((m) => m.data.approvalId === asked.approval.id) };
    });

    await step("desktopPairedAsADesktopDevice", async () => {
      await desktop?.quit().catch(() => {});
      desktop = null;
      rmSync(ENV_FILE, { force: true });
      desktop = await launch([], { PERRY_HOME: laptop });
      const one = desktop;
      const text = () => one.page<string>(`document.body.innerText`);
      await until(() => one.page<boolean>(`(() => { for (const id of ["welcome-go", "pick-add", "start-go"]) document.getElementById(id)?.click(); return Boolean(document.getElementById("pairing")); })()`), "the desktop's pairing screen", 60);
      const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "desktop" });
      await one.page(`document.getElementById("address").value = ${JSON.stringify(DASH)}; document.getElementById("code").value = ${JSON.stringify(code)}; document.getElementById("pairing").requestSubmit(), true`);
      await until(() => one.signedIn(DASH), "the dashboard on the paired desktop", 90);
      const session = await one.page<{ device?: { id: string; kind: string } }>(`fetch("/api/session", { cache: "no-store" }).then((r) => r.json())`);
      assert.equal(session.device?.kind, "desktop");
      desktopDevice = session.device!.id;
      const kinds = (await call<{ devices: Array<{ kind: string }> }>("devices:list", { key: KEY })).devices.map((d) => d.kind).sort();
      assert.deepEqual(kinds, ["desktop", "phone"]);
      await until(() => one.main<boolean>(`return d.status() === "connected";`), "live updates on the device key", 30);
      await one.close();
      await until(async () => (await one.state()) === null, "the window closed", 10);
      const before = shown().length;
      const asked = await askToRun("echo desktop-paired");
      await until(async () => (await one.titles()).includes("Needs you (1)"), "Needs you (1) in the paired tray", 30);
      const note = await notification(before, "Perry needs your approval");
      // Answered in the desktop app itself: its notification opens the chat, and the card's Allow once.
      press(note);
      await until(async () => (await one.state())?.url === `${DASH}/chat/${asked.chat}`, "the approval's chat opened on the paired desktop", 60);
      const approve = `(() => { const b = [...document.querySelectorAll(${JSON.stringify(`[id="approval-${asked.approval.id}"] button`)})].find((b) => b.innerText.trim() === "Allow once" && !b.disabled); if (!b) return false; b.click(); return true; })()`;
      await until(() => one.page<boolean>(approve).catch(() => false), "Allow once in the paired desktop's chat", 30);
      await until(() => rows("approvals").find((a) => a._id === asked.approval.id)?.status === "approved", "the approval approved from the desktop", 30);
      const decidedBy = rows("approvals").find((a) => a._id === asked.approval.id)?.decidedBy;
      assert.equal(decidedBy, "desktop");
      await until(async () => !(await app.getChat(asked.chat)).isRunning, "the reply finished", 60);
      await until(async () => (await one.titles()).includes("Nothing needs you"), "the paired count back to none", 30);
      // Settings → Access & approvals says who answered each: this one here, the earlier one on the phone.
      await one.page(`location.assign("/settings/access"), true`);
      await until(async () => { const t = await text().catch(() => ""); return t.includes("You, in the desktop app") && t.includes("You, on your phone"); }, "who answered, in Recent requests", 60);
      await one.shot("11a-desktop-recent-requests.png");
      return { devices: kinds, notification: note.body, decidedBy };
    });
  } else check("desktopSkipped", true, `not on Linux, or PERRY_E2E_NO_DESKTOP=1 (${process.platform})`);

  // --- Revoking ----------------------------------------------------------------------------------------------------
  await step("revokeThePhone", async () => {
    const server = (await stored())!;
    await call("devices:remove", { key: KEY, id: server.deviceId });
    await until(() => p.visible('input[aria-label="Pairing code"]'), "the phone back at pairing", 60);
    await onScreen("This phone was removed from Perry");
    assert.equal(await stored(), null);
    await p.shot("11-revoked");
    // Its key and its push tokens stop working at once (E6, E72).
    const events = await fetch(`${BASE}/api/backend/events`, { headers: { authorization: `Bearer ${server.key}` } });
    await events.body?.cancel();
    const asSession = await (await fetch(`${BASE}/api/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: server.key }) })).json().catch(() => null) as { unlocked?: boolean } | null;
    const callWithKey = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "pause:status", args: { key: server.key } }) });
    await callWithKey.body?.cancel();
    assert.equal(events.status, 401);
    assert.notEqual(asSession?.unlocked, true);
    assert.ok([401, 403].includes(callWithKey.status), `a call with the removed key answered ${callWithKey.status}`);
    assert.deepEqual(rows("pushTokens").filter((t) => t.device === server.deviceId), []);
    // The paired desktop is not touched by it.
    if (desktop) assert.equal(await desktop.main<boolean>(`return d.status() === "connected";`), true, "the desktop lost its connection too");
    return { events: events.status, call: callWithKey.status };
  });

  if (desktop && desktopDevice) {
    const one: DesktopApp = desktop;
    await step("revokeTheDesktop", async () => {
      await call("devices:remove", { key: KEY, id: desktopDevice });
      // Heard on its own, with the window closed: opened, it is back at pairing and says why.
      await until(() => one.main<boolean>(`return d.status() !== "connected";`), "the desktop to let go of Perry", 60);
      await one.click("Open Perry");
      await until(async () => (await one.page<string>(`document.body.innerText`)).includes("This computer was removed from Perry."), "the desktop back at pairing", 60);
      // The address it had stays filled in, as the phone's does.
      assert.equal(await one.page<string>(`document.getElementById("address").value`), DASH);
      await one.shot("12-desktop-removed.png");
    });
  }

  await step("noUncaughtPageErrors", async () => {
    assert.deepEqual(p.pageErrors, []);
  });
  await step("noKeyInLogs", async () => {
    assert.ok(![app.logs.server, app.logs.runner, desktops?.output() ?? ""].some((text) => text.includes(KEY)));
  });
} catch (error) {
  check("ranToTheEnd", false, String(error instanceof Error ? error.stack : error));
  if (phone) notes.failedAt = await phone.diagnose().catch(() => null);
} finally {
  notes.pushes = pushed.map((m) => ({ title: m.title, category: m.categoryId, kind: m.data.kind }));
  notes.cuts = cuts;
  notes.calls = sent.filter((s) => s.path !== "/api/backend/events").slice(-300).map((s) => `${s.via} ${s.status ?? "-"} ${s.path}`);
  await (desktop as DesktopApp | null)?.quit().catch(() => {});
  for (const child of desktops?.running ?? []) child.kill("SIGKILL");
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes("artifacts/apps-integration/run.ts")) rmSync(ENV_FILE);
  await (phone as Phone | null)?.close();
  for (const stream of streams) stream.destroy();
  for (const server of listeners) { server.closeAllConnections(); server.close(); }
  expo.close();
  for (const dir of [world, laptop]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  if (room) notes.notifications = room.notes.map((note) => ({ event: note.event, title: note.title }));
  const passed = await app.finish({ platform: process.platform });
  if (room) {
    for (const child of room.helpers.reverse()) child.kill("SIGTERM");
    await sleep(500);
    rmSync(room.room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  process.exit(passed ? 0 : 1);
}
