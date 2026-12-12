/**
 * Break it: the phone app, the desktop app and Perry together, used the way people use them and abused the way
 * people abuse them, against one throwaway Perry with faults injected between them. See README.md for how to run
 * it and scenarios.md for the catalogue each check comes from (the ids match).
 *   bun artifacts/break-it/run.ts <outDir>            BREAK_ONLY=B07,B08 runs a few
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as forward, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ChildProcess } from "node:child_process";
import { desktopApps, openRoom, type DesktopApp, type Room } from "../desktop-app/room";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "break-it"));
mkdirSync(OUT, { recursive: true });
const ONLY = process.env.BREAK_ONLY ? new Set(process.env.BREAK_ONLY.split(",").map((id) => id.trim())) : null;
const ENV_FILE = join(REPO, ".env.local");
const DESKTOP = process.platform === "linux" && process.env.PERRY_E2E_NO_DESKTOP !== "1";
if (DESKTOP && existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without (or set PERRY_E2E_NO_DESKTOP=1).");

const own = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4").map((a) => a!.address);
if (!own.length) throw new Error("No network address besides loopback: the QR code would list none.");

const WEB = resolve(webExport(REPO, join(OUT, "web")));
const room: Room | null = DESKTOP ? await openRoom() : null;

// --- Expo's push service, recording what Perry sends ----------------------------------------------------------------
type Pushed = { to: string; title: string; body: string; data: Record<string, string>; categoryId?: string };
const pushed: Pushed[] = [];
const expo = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString() || "null");
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url?.endsWith("/send")) { pushed.push(...body as Pushed[]); res.end(JSON.stringify({ data: (body as Pushed[]).map((_, i) => ({ status: "ok", id: `t-${pushed.length}-${i}` })) })); }
    else res.end(JSON.stringify({ data: {} }));
  });
});
await new Promise<void>((done) => expo.listen(0, "127.0.0.1", done));

// --- The runner's world: the fake Grok agent only ------------------------------------------------------------------
const world = mkdtempSync(join(tmpdir(), "break-it-world-"));
const [bin, acp, home, fixtures] = ["bin", "acp", "home", "files"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, fixtures, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAZElEQVR4nO3PUQkAIBTAwBfFqEYzmiH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY8dgEi+oDxY5fNlAAAAABJRU5ErkJggg==", "base64");
writeFileSync(join(fixtures, "photo.png"), PNG);
// Not a picture at all: random bytes with a picture's name.
writeFileSync(join(fixtures, "renamed.png"), Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 2654435761) >>> 24)));

const app = await perry({
  name: "breakit", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_HOST: "0.0.0.0", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
    PERRY_EXPO_PUSH_URL: `http://127.0.0.1:${(expo.address() as { port: number }).port}`,
  },
});
const { BASE, KEY, until, notes, rows } = app;
const PORT = Number(new URL(BASE).port);
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

// --- The fault proxy: the phone's network and the paired desktop's -----------------------------------------------
type Via = "phone" | "dashboard";
type Fault =
  | { action: "delay"; ms: number }
  /** Perry answers; the connection closes after the headers. */
  | { action: "cut" }
  /** Perry gets the request and answers; the answer never comes back (a write whose outcome is unknown). */
  | { action: "lost" }
  /** Answered by something that is not Perry: a captive portal's page, or broken JSON. */
  | { action: "html" } | { action: "badjson" }
  | { action: "status"; status: number; body?: string; headers?: Record<string, string> }
  /** Never answered. */
  | { action: "hang" };
type Rule = { match: string | RegExp; fault: Fault; times?: number; via?: Via; hits: number };
const rules: Rule[] = [];
const fault = (match: string | RegExp, f: Fault, options: { times?: number; via?: Via } = {}) => {
  const rule: Rule = { match, fault: f, hits: 0, ...options };
  rules.push(rule);
  return () => { const at = rules.indexOf(rule); if (at >= 0) rules.splice(at, 1); };
};
/** The phone's own network gone: every request to Perry fails at once, the open stream with it. */
let offline = false;
type Sent = { via: Via; path: string; status?: number; body: string; at: number };
const sent: Sent[] = [];
const streams = new Set<{ res: ServerResponse; via: Via; upstream?: ReturnType<typeof forward> }>();
const hanging = new Set<ServerResponse>();
const localPeers = new Set(["127.0.0.1", "::1", ...own]);
const cutStreams = (via?: Via) => { for (const s of [...streams]) if (!via || s.via === via) { s.upstream?.destroy(); s.res.destroy(); streams.delete(s); } };
const goOffline = (value: boolean) => { offline = value; if (value) { cutStreams("phone"); for (const res of hanging) res.destroy(); hanging.clear(); } };

const handler = (via: Via) => (req: IncomingMessage, res: ServerResponse) => {
  if (!localPeers.has((req.socket.remoteAddress ?? "").replace(/^::ffff:/, ""))) { res.destroy(); return; }
  const url = new URL(req.url ?? "/", "http://x");
  if (via === "phone" && !url.pathname.startsWith("/api/")) { serveExport(WEB, url.pathname, res); return; }
  if (via === "phone" && offline) { req.socket.destroy(); return; }
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks);
    let path = url.pathname;
    if (url.pathname === "/api/backend/call") try { path = String(JSON.parse(raw.toString()).path); } catch { /* not JSON: kept under its address */ }
    const row: Sent = { via, path, body: raw.length > 4000 ? `${raw.subarray(0, 4000)}…` : raw.toString(), at: Date.now() };
    sent.push(row);
    const rule = rules.find((r) => (!r.via || r.via === via) && (typeof r.match === "string" ? r.match === path : r.match.test(path)));
    const f = rule?.fault;
    if (rule) { rule.hits++; if (rule.times !== undefined && rule.hits >= rule.times) rules.splice(rules.indexOf(rule), 1); }
    if (f?.action === "hang") { hanging.add(res); res.on("close", () => hanging.delete(res)); return; }
    if (f?.action === "html") { res.writeHead(200, { "content-type": "text/html" }); res.end("<html><body><h1>Sign in to TrainWiFi</h1></body></html>"); row.status = 200; return; }
    if (f?.action === "badjson") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"value": [{"id": "x", "tit'); row.status = 200; return; }
    if (f?.action === "status") { res.writeHead(f.status, { "content-type": "application/json", ...(f.headers ?? {}) }); res.end(f.body ?? JSON.stringify({ error: `Injected ${f.status}` })); row.status = f.status; return; }
    if (f?.action === "delay") await sleep(f.ms);
    if (via === "phone" && offline) { res.destroy(); return; }
    const onward = forward({ host: "127.0.0.1", port: PORT, path: req.url, method: req.method, headers: { ...req.headers, "accept-encoding": "identity" } }, (answer) => {
      row.status = answer.statusCode;
      if (f?.action === "cut" || f?.action === "lost") {
        if (f.action === "lost") { answer.resume(); answer.on("end", () => res.destroy()); return; }
        answer.resume();
        const headers = { ...answer.headers };
        delete headers["content-length"];
        res.writeHead(answer.statusCode ?? 200, headers);
        res.flushHeaders();
        setTimeout(() => res.destroy(), 50);
        return;
      }
      if (res.destroyed) { answer.resume(); return; }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      if (url.pathname.startsWith("/api/backend/events")) { const s = { res, via, upstream: onward }; streams.add(s); res.on("close", () => streams.delete(s)); }
      answer.pipe(res);
    });
    onward.on("error", () => { try { res.writeHead(502); res.end(); } catch { res.destroy(); } });
    // A request already on its way still reaches Perry when the phone goes away (as over a real network).
    res.on("close", () => { if (url.pathname.startsWith("/api/backend/events")) onward.destroy(); });
    onward.end(raw.length ? raw : undefined);
  });
};
const listeners: Server[] = [];
const listen = (via: Via, host: string, port: number) => new Promise<Server>((done, fail) => {
  const server = createServer(handler(via));
  server.once("error", fail);
  server.listen(port, host, () => { listeners.push(server); done(server); });
});

// --- Results ----------------------------------------------------------------------------------------------------
type Result = { id: string; title: string; status: "pass" | "fail" | "known" | "skipped"; ms: number; note?: unknown; bug?: string };
const results: Result[] = [];
let phone: Phone | null = null;
let desktop: DesktopApp | null = null;
let desktops: ReturnType<typeof desktopApps> | null = null;
let server: ChildProcess | null = null;
const laptop = mkdtempSync(join(tmpdir(), "break-it-laptop-"));
/**
 * One scenario. `known` names the bug in scenarios.md that it shows and that is handed to another area: it fails as
 * expected without failing the run, and passes (and says so) once that bug is fixed.
 */
async function scenario(id: string, title: string, run: () => Promise<unknown>, options: { known?: string; needs?: "desktop" } = {}) {
  if (ONLY && !ONLY.has(id)) return;
  if (options.needs === "desktop" && !room) { results.push({ id, title, status: "skipped", ms: 0, note: "no desktop room (not Linux, or PERRY_E2E_NO_DESKTOP=1)" }); return; }
  const started = Date.now();
  rules.splice(0);
  goOffline(false);
  const errorsBefore = phone?.pageErrors.length ?? 0;
  try {
    const note = await run();
    const errors = phone?.pageErrors.slice(errorsBefore) ?? [];
    assert.deepEqual(errors, [], "uncaught errors in the phone app");
    results.push({ id, title, status: "pass", ms: Date.now() - started, note, ...(options.known ? { bug: `${options.known} looks fixed` } : {}) });
    console.log(`pass  ${id} ${title}${options.known ? ` (${options.known} no longer shows)` : ""}`);
  } catch (error) {
    const note: Record<string, unknown> = { error: String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 2000) };
    if (phone) { note.page = await phone.diagnose().catch(() => null); await phone.shot(`failed-${id}`).catch(() => {}); }
    results.push({ id, title, status: options.known ? "known" : "fail", ms: Date.now() - started, note, ...(options.known ? { bug: options.known } : {}) });
    console.log(`${options.known ? "known" : "FAIL "} ${id} ${title}${options.known ? ` (${options.known})` : ""}\n      ${String(error instanceof Error ? error.message : error).split("\n")[0]}`);
  } finally {
    rules.splice(0);
    goOffline(false);
  }
}

try {
  server = app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });
  const version = await (await fetch(`${BASE}/api/version`)).json() as { apiVersion: number; serverId: string; name: string; perryVersion: string };

  const start0 = await call<{ urls: Array<{ url: string }> }>("devices:pairStart", { key: KEY, kind: "phone" });
  for (const { url } of start0.urls) {
    const { hostname, port } = new URL(url);
    if (Number(port) === PORT && own.includes(hostname)) await listen("phone", hostname, PORT);
  }
  const ORIGIN = start0.urls.find(({ url }) => listeners.some((s) => `http://${(s.address() as { address: string }).address}:${PORT}` === url))?.url;
  assert.ok(ORIGIN, "none of the QR's addresses is this computer's");
  const dashServer = await listen("dashboard", "127.0.0.1", 0);
  const DASH = `http://127.0.0.1:${(dashServer.address() as { port: number }).port}`;

  phone = await openPhone({ origin: ORIGIN, outDir: OUT, until, secure: ORIGIN });
  const p = phone;
  const PUSH_TOKEN = "ExponentPushToken[break-it-phone]";
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__perryPhone = { permission: "granted", token: ${JSON.stringify(PUSH_TOKEN)}, presented: [] };` });
  const stored = async () => JSON.parse(await p.js(`localStorage.getItem("perry.server")`) as string ?? "null") as { key: string; deviceId: string } | null;
  const phones = () => rows("petDevices").filter((d) => d.kind === "phone");
  const text = () => p.text();
  const onScreen = (words: string | RegExp, seconds = 30) => until(async () => { const t = await text(); return typeof words === "string" ? t.includes(words) : words.test(t); }, `${words} on the phone`, seconds);
  const pairScreen = () => p.visible('input[aria-label="Pairing code"]');
  const chatList = () => p.visible('[aria-label="New chat"]');
  const goHome = async () => { await p.send("Page.navigate", { url: `${ORIGIN}/` }); await until(chatList, "the chat list", 60); };
  /** No connection banner of any kind (ui/index.tsx, ConnectionBanner), on a screen of the app. */
  const BANNER = /Connecting to Perry|Perry is restarting|This phone is offline|Can't reach|isn't answering|not as Perry|sign-in page|cannot be found|Update the app|Update Perry|Perry is busy|live updates cannot/;
  const online = () => until(async () => !BANNER.test(await text()) && await p.visible('[aria-label="New chat"], textarea[aria-label^="Message"]'), "the phone online", 90);
  const messagesOf = async (chat: string) => (await app.messagesOf(chat));
  const userCount = async (chat: string, words: string) => (await messagesOf(chat)).filter((m) => m.role === "user" && m.text.includes(words)).length;
  const idle = (chat: string, seconds = 120) => until(async () => !(await app.getChat(chat)).isRunning, "the chat idle", seconds);
  const openChat = async (chat: string) => {
    await p.send("Page.navigate", { url: `${ORIGIN}/chat/${chat}` });
    await until(() => p.visible('textarea[aria-label^="Message"]'), "the chat's composer", 60);
  };
  const pairPhone = async () => {
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    if (!await pairScreen()) await p.send("Page.navigate", { url: `${ORIGIN}/` });
    await until(pairScreen, "the pair screen", 60);
    await p.js(`(() => { const e = document.querySelector('input[aria-label="Pairing code"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(e, ""); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await p.type('input[aria-label="Pairing code"]', code);
    await p.js(`(() => { const e = document.querySelector('input[aria-label="Perry\\'s address"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(e, ""); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await p.type(`input[aria-label="Perry's address"]`, ORIGIN);
    return code;
  };
  /** Several presses of the element at once, as fast as a thumb bouncing: none waits for the app to draw in between. */
  const multiTap = async (selector: string, times: number) => {
    const { x, y } = await p.center(selector);
    await p.mouse("mouseMoved", x, y);
    await Promise.all(Array.from({ length: times }, () => [p.mouse("mousePressed", x, y), p.mouse("mouseReleased", x, y)]).flat());
  };
  const markText = async (label: string, role = "button") => {
    const found = await p.js(`(() => { document.querySelectorAll('[data-e2e="t"]').forEach(e => e.removeAttribute("data-e2e")); const e = [...document.querySelectorAll('[role="${role}"]')].find(e => e.innerText.trim() === ${JSON.stringify(label)} && e.getBoundingClientRect().height > 0); if (!e) return false; e.setAttribute("data-e2e", "t"); return true; })()`);
    if (!found) throw new Error(`no visible ${role} "${label}"`);
    return '[data-e2e="t"]';
  };
  const setDraft = async (selector: string, value: string) => {
    await p.tap(selector);
    await p.js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); return true; })()`);
    await p.send("Input.insertText", { text: value });
  };
  const sendFromPhone = async (words: string) => {
    await setDraft('textarea[aria-label^="Message"]', words);
    await p.tap('[aria-label^="Send"]');
  };
  const newChatFromPhone = async (words: string) => {
    await goHome();
    await p.tap('[aria-label="New chat"]');
    await until(() => p.visible('textarea[aria-label="Message"]'), "the composer", 20);
    await sendFromPhone(words);
    await until(async () => /^\/chat\/[\w-]+$/.test(await p.js(`location.pathname`) as string) && !(await p.js(`location.pathname`) as string).endsWith("/new"), "the new chat to open", 40);
    return (await p.js(`location.pathname`) as string).split("/").pop()!;
  };
  const askToRun = async (chat: string, command: string) => {
    await call("dashboard:sendChat", { key: KEY, id: chat, text: `RUN ${command}` });
    let found: { id: string } | undefined;
    await until(async () => Boolean(found = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((a) => a.chat?.id === chat)), "an approval", 60);
    return found!;
  };
  /** Another device of the owner's, paired by code through the API, as the desktop app or another phone does. */
  const pairDevice = async (kind: "phone" | "desktop", name: string) => {
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind });
    const response = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "devices:redeem", args: { code, name, kind, platform: "e2e", appVersion: "1", installId: `${name}-${Math.random().toString(16).slice(2)}` } }) });
    const { value } = await response.json() as { value: { key: string; device: string } };
    return value;
  };
  const asDevice = async <T = unknown>(deviceKey: string, path: string, args: Record<string, unknown>) => {
    const response = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, args: { key: deviceKey, ...args } }) });
    return { status: response.status, ...(await response.json() as { value?: T; error?: string }) };
  };
  const restartServer = async () => {
    server = app.start("server");
    await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server back", 180);
  };
  let chatId = "";

  // ===================================================================================================== Pairing
  await scenario("B01", "Pair tapped three times at once", async () => {
    await p.send("Page.navigate", { url: ORIGIN });
    await until(pairScreen, "the pair screen", 60);
    await pairPhone();
    await multiTap(await markText("Pair"), 3);
    await until(chatList, "the chat list", 60);
    await sleep(2000);
    assert.equal(phones().length, 1, "more than one phone row");
    assert.doesNotMatch(await text(), /didn't work|Can't connect/);
    const mine = await stored();
    assert.ok(mine?.key.startsWith("dev_"));
    return { devices: phones().length };
  });
  if (!(await stored())) { await pairPhone(); await p.tapText("Pair"); await until(chatList, "the chat list", 60); }

  await scenario("B02", "A wrong code, then an expired one, then the right one", async () => {
    // Unpaired by the owner's own hand: a code typed wrong is refused with how to get a new one.
    const before = await stored();
    await call("devices:remove", { key: KEY, id: before!.deviceId });
    await until(pairScreen, "the pair screen", 60);
    const real = await pairPhone();
    await p.js(`(() => { const e = document.querySelector('input[aria-label="Pairing code"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(e, ""); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await p.type('input[aria-label="Pairing code"]', real.split("").reverse().join(""));
    await p.tapText("Pair");
    await onScreen(/That code didn't work/, 30);
    const said = (await text()).match(/That code didn't work[^\n]*/)?.[0];
    assert.match(said ?? "", /Settings → Devices|new code/i);
    await p.js(`(() => { const e = document.querySelector('input[aria-label="Pairing code"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(e, ""); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await p.type('input[aria-label="Pairing code"]', real);
    await p.tapText("Pair");
    await until(chatList, "the chat list", 60);
    return { wrongCode: said };
  });

  // ===================================================================================================== Sending
  await scenario("B10", "Send tapped three times at once: one message, one chat", async () => {
    const before = (await call<Array<{ id: string; title: string }>>("dashboard:listChats", { key: KEY })).length;
    // The first message of a new chat, its Send pressed three times in one go.
    await goHome();
    await p.tap('[aria-label="New chat"]');
    await until(() => p.visible('textarea[aria-label="Message"]'), "the composer", 20);
    await setDraft('textarea[aria-label="Message"]', "triple tap check");
    await multiTap('[aria-label="Send"]', 3);
    await until(async () => /^\/chat\/[\w-]+$/.test(await p.js(`location.pathname`) as string) && !(await p.js(`location.pathname`) as string).endsWith("/new"), "the new chat to open", 40);
    chatId = (await p.js(`location.pathname`) as string).split("/").pop()!;
    await sleep(3000);
    assert.equal(await userCount(chatId, "triple tap check"), 1);
    await idle(chatId);
    // And again in the open chat, the button pressed three times in one go.
    await setDraft('textarea[aria-label^="Message"]', "pressed thrice");
    await multiTap('[aria-label^="Send"]', 3);
    await sleep(4000);
    assert.equal(await userCount(chatId, "pressed thrice"), 1, "a triple tap sent more than once");
    const after = (await call<Array<{ id: string }>>("dashboard:listChats", { key: KEY })).length;
    assert.equal(after, before + 1, "more than one chat made");
    await idle(chatId);
  });
  if (!chatId) chatId = await newChatFromPhone("a chat to break");

  await scenario("B11", "Emoji, right-to-left and zero-width text round-trip, title included", async () => {
    // An emoji straddling the 80th character, where the first message's text becomes the title.
    const words = `${"a".repeat(79)}👨‍👩‍👧‍👦 مرحبا بالعالم zero​width‍ é 𝟘 ‮evil‬ end`;
    const chat = await newChatFromPhone(words);
    await until(async () => (await messagesOf(chat)).some((m) => m.role === "user"), "the message", 30);
    const stored_ = (await messagesOf(chat)).find((m) => m.role === "user")!.text;
    assert.equal(stored_, words, "the text changed on the way");
    await onScreen("مرحبا بالعالم");
    const title = (await app.getChat(chat)).title;
    // No half of a surrogate pair left at the end.
    assert.ok(!/[\uD800-\uDBFF]$/.test(title) && !/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(title), `the title ends in half an emoji: ${JSON.stringify(title.slice(-3))}`);
    await idle(chat);
    return { title: title.slice(-12) };
  });

  await scenario("B12", "A huge paste (300 KB) goes through and shows", async () => {
    const words = `PASTE-START ${"0123456789 abcdefghij ".repeat(14_000)} PASTE-END`;
    await openChat(chatId);
    await idle(chatId);
    const started = Date.now();
    await setDraft('textarea[aria-label^="Message"]', words);
    const typedMs = Date.now() - started;
    await p.tap('[aria-label^="Send"]');
    await until(async () => (await messagesOf(chatId)).some((m) => m.role === "user" && m.text.startsWith("PASTE-START") && m.text.endsWith("PASTE-END")), "the paste at Perry", 60);
    await onScreen("PASTE-END", 30);
    const shownMs = Date.now() - started;
    await idle(chatId);
    return { bytes: words.length, typedMs, shownMs };
  });

  await scenario("B13", "A paste over the 2 MB request limit is refused with the limit named, and the words are kept", async () => {
    const words = `TOO-BIG ${"x".repeat(2_200_000)}`;
    await openChat(chatId);
    await p.js(`(() => { const e = document.querySelector('textarea[aria-label^="Message"]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(e, ${JSON.stringify(words)}); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await sleep(500);
    await p.tap('[aria-label^="Send"]');
    await onScreen(/too large|too long|limit/i, 30);
    const said = (await text()).match(/[^\n]*(too large|too long|limit)[^\n]*/i)?.[0];
    assert.equal(await userCount(chatId, "TOO-BIG"), 0);
    // Either still in the box, or in a "Not sent" row that can be retried; never gone.
    const kept = await p.js(`(document.querySelector('textarea[aria-label^="Message"]')?.value ?? "").startsWith("TOO-BIG") || document.body.innerText.includes("TOO-BIG")`);
    assert.ok(kept, "the words are gone");
    assert.match(said ?? "", /\d/, `the limit is not named: ${said}`);
    await p.js(`[...document.querySelectorAll('[role="button"]')].find(e => e.innerText.trim() === "Discard")?.click(), true`);
    return { said };
  }, { known: "BUG-03" });

  await scenario("B14", "A 10,000-line reply arrives and the phone shows the end of it", async () => {
    await openChat(chatId);
    const started = Date.now();
    await sendFromPhone("BIG 10000");
    await idle(chatId, 180);
    const doneMs = Date.now() - started;
    const reply = await app.lastReply(chatId);
    assert.ok(reply.includes("line 10000 of the long reply"), `the stored reply stops at ${reply.length} characters`);
    await onScreen("line 10000 of the long reply", 60);
    const heap = await p.js(`performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null`);
    return { chars: reply.length, doneMs, shownMs: Date.now() - started, heapMB: heap };
  });

  await scenario("B15", "Random bytes named photo.png: attached, sent, nothing breaks", async () => {
    await openChat(chatId);
    await p.tap('[aria-label="Add photos or files"]');
    const chosen = p.pickFile(join(fixtures, "renamed.png"));
    await p.tapText("Photos");
    await chosen;
    await onScreen("renamed.png", 20);
    await sendFromPhone("not really a picture");
    await until(async () => (await messagesOf(chatId)).some((m) => m.text === "not really a picture"), "the message", 60);
    const attached = rows("chatAttachments").filter((a) => a.conversationId === chatId && a.fileName === "renamed.png");
    assert.equal(attached.length, 1);
    await idle(chatId);
    assert.ok(!(await app.getChat(chatId)).lastError, `the turn failed: ${(await app.getChat(chatId)).lastError}`);
    return { stored: attached.map((a) => a.contentType) };
  });

  await scenario("B16", "The answer to a send is lost: checked, then sent exactly once", async () => {
    await openChat(chatId);
    await idle(chatId);
    fault("dashboard:sendChat", { action: "lost" }, { times: 1, via: "phone" });
    await sendFromPhone("lost answer once");
    await until(async () => (await userCount(chatId, "lost answer once")) >= 1, "the message at Perry", 60);
    await until(async () => !(await text()).includes("Checking…") && !(await text()).includes("Sending…"), "the send settled on the phone", 60);
    await sleep(2000);
    assert.equal(await userCount(chatId, "lost answer once"), 1);
    assert.doesNotMatch(await text(), /Not sent/);
    await idle(chatId);
  });

  await scenario("B17", "A flaky train: the connection drops every few seconds through a reply and a steer", async () => {
    await openChat(chatId);
    await idle(chatId);
    await sendFromPhone("SLOW on the train");
    await until(() => p.visible('[data-testid="live-text"]'), "the reply streaming", 40);
    let steered = false;
    for (let i = 0; i < 5; i++) {
      goOffline(true);
      await sleep(2000);
      goOffline(false);
      if (!steered) {
        // Typed in a gap, the composer enabled again or not yet.
        await until(async () => !(await p.js(`document.querySelector('textarea[aria-label^="Message"]')?.disabled ?? true`)), "the composer usable again", 30);
        await setDraft('textarea[aria-label^="Message"]', "steer from the train");
        await p.tap('[aria-label^="Send"]');
        steered = true;
      }
      await sleep(3500);
    }
    await idle(chatId, 120);
    await online();
    await until(async () => (await userCount(chatId, "steer from the train")) === 1, "the steer once at Perry", 60);
    await sleep(3000);
    assert.equal(await userCount(chatId, "steer from the train"), 1);
    const reply = (await messagesOf(chatId)).filter((m) => m.role === "assistant").map((m) => m.text).join("\n");
    assert.ok(reply.includes("step 30."), "the reply never finished");
    await onScreen("step 30.", 30);
    assert.doesNotMatch(await text(), /Not sent/);
  });

  await scenario("B18", "Offline: the draft survives, sending waits, and goes once when back", async () => {
    await openChat(chatId);
    await idle(chatId);
    await setDraft('textarea[aria-label^="Message"]', "draft kept offline");
    goOffline(true);
    await onScreen(/restarting|offline|Can't reach|Connecting/i, 60);
    const draft = await p.js(`document.querySelector('textarea[aria-label^="Message"]').value`);
    assert.equal(draft, "draft kept offline");
    goOffline(false);
    await online();
    assert.equal(await p.js(`document.querySelector('textarea[aria-label^="Message"]').value`), "draft kept offline");
    await p.tap('[aria-label^="Send"]');
    await until(async () => (await userCount(chatId, "draft kept offline")) === 1, "the draft sent", 30);
    await idle(chatId);
  });

  await scenario("B19", "The app killed mid-upload: on the next launch the message is shown as not sent", async () => {
    await openChat(chatId);
    await idle(chatId);
    fault(/^\/api\/backend\/storage\/upload/, { action: "hang" }, { via: "phone" });
    await p.tap('[aria-label="Add photos or files"]');
    const chosen = p.pickFile(join(fixtures, "photo.png"));
    await p.tapText("Photos");
    await chosen;
    await onScreen("photo.png", 20);
    await sendFromPhone("killed while uploading");
    await onScreen(/Uploading/, 20);
    await p.send("Page.reload");
    rules.splice(0);
    await until(() => p.visible('textarea[aria-label^="Message"]'), "the chat after the relaunch", 60);
    await sleep(4000);
    const shown = (await text()).includes("killed while uploading");
    assert.equal(await userCount(chatId, "killed while uploading"), 0);
    assert.ok(shown, "the message is gone without a trace (E50: shown as failed on next launch)");
  }, { known: "BUG-01" });

  await scenario("B20", "The app killed right after Send: the message still arrives, once", async () => {
    await openChat(chatId);
    await idle(chatId);
    fault("dashboard:sendChat", { action: "delay", ms: 3000 }, { via: "phone", times: 1 });
    await sendFromPhone("killed after send");
    await sleep(800);
    await p.send("Page.reload");
    await until(() => p.visible('textarea[aria-label^="Message"]'), "the chat after the relaunch", 60);
    await until(async () => (await userCount(chatId, "killed after send")) === 1, "the message at Perry", 30);
    await sleep(2000);
    assert.equal(await userCount(chatId, "killed after send"), 1);
    await idle(chatId);
  });

  // ============================================================================================ A server that misbehaves
  await scenario("B30", "Garbage instead of the chat list (a captive portal, broken JSON): no crash, the list comes", async () => {
    fault(/^dashboard:listChatsPage$/, { action: "html" }, { times: 2, via: "phone" });
    fault(/^dashboard:listChatsPage$/, { action: "badjson" }, { times: 2, via: "phone" });
    await goHome();
    await until(async () => (await p.count('[data-testid="chat-row"]')) > 0, "the chat list after the garbage", 60);
    assert.doesNotMatch(await text(), /Something went wrong|Unexpected token|JSON/);
  });

  await scenario("B31", "A sign-in page where Perry should be: the banner says so; it comes back by itself", async () => {
    await goHome();
    const undo = fault("/api/version", { action: "html" }, { via: "phone" });
    cutStreams("phone");
    await onScreen(/not as Perry|sign-in page/i, 90);
    await p.shot("B31-captive");
    undo();
    await until(async () => !/not as Perry|sign-in page/i.test(await text()), "the banner gone", 120);
    await online();
  });

  await scenario("B32", "Perry answering slowly (6 s a call): the chat opens and a send goes once", async () => {
    fault(/^(dashboard|approvals|questions|push|pause|todos)/, { action: "delay", ms: 6000 }, { via: "phone" });
    await openChat(chatId);
    await sendFromPhone("sent on a slow line");
    await until(async () => (await userCount(chatId, "sent on a slow line")) === 1, "the message at Perry", 60);
    await sleep(8000);
    assert.equal(await userCount(chatId, "sent on a slow line"), 1);
    rules.splice(0);
    await idle(chatId);
  });

  await scenario("B33", "Perry newer than the app, then older: says which to update, then recovers", async () => {
    await goHome();
    let undo = fault("/api/version", { action: "status", status: 200, body: JSON.stringify({ ...version, apiVersion: 99 }) }, { via: "phone" });
    cutStreams("phone");
    await onScreen("Update the app", 90);
    undo();
    undo = fault("/api/version", { action: "status", status: 404, body: "Not found" }, { via: "phone" });
    await p.tapText("Check again");
    await onScreen("Update Perry on your computer", 60);
    undo();
    await p.tapText("Check again");
    await online();
  });

  await scenario("B34", "Perry killed mid-reply and started again: the phone says restarting, then the chat settles", async () => {
    await openChat(chatId);
    await idle(chatId);
    await sendFromPhone("SLOW through a restart");
    await until(() => p.visible('[data-testid="live-text"]'), "the reply streaming", 40);
    server!.kill("SIGKILL");
    await onScreen(/restarting/i, 60);
    await p.shot("B34-restarting");
    await sleep(3000);
    await restartServer();
    await online();
    await idle(chatId, 180);
    const chat = await app.getChat(chatId);
    const replies = (await messagesOf(chatId)).filter((m) => m.role === "assistant");
    await until(async () => !(await p.visible('[data-testid="live-reply"]')), "no live reply left spinning", 30);
    return { lastError: chat.lastError ?? null, finished: replies.at(-1)?.text.includes("step 30.") ?? false };
  });

  await scenario("B35", "Disk full while uploading: a clear error, the message kept to retry", async () => {
    await openChat(chatId);
    await idle(chatId);
    // Where Perry keeps uploaded files (server/index.ts): unwritable, as a full disk is to it.
    const storage = join(app.home, "storage");
    assert.ok(existsSync(storage), "no storage folder");
    chmodSync(storage, 0o500);
    try {
      await p.tap('[aria-label="Add photos or files"]');
      const chosen = p.pickFile(join(fixtures, "photo.png"));
      await p.tapText("Photos");
      await chosen;
      await onScreen("photo.png", 20);
      await sendFromPhone("sent with a full disk");
      await onScreen(/Not sent/, 60);
      assert.equal(await userCount(chatId, "sent with a full disk"), 0);
      const said = (await text()).match(/[^\n]*upload[^\n]*/i)?.[0];
      chmodSync(storage, 0o700);
      await p.tapText("Retry");
      await until(async () => (await userCount(chatId, "sent with a full disk")) === 1, "the retry sent", 60);
      return { said };
    } finally {
      chmodSync(storage, 0o700);
      await idle(chatId).catch(() => {});
    }
  });

  await scenario("B36", "Every change stream taken (32): the phone says so, and comes back when one frees", async () => {
    await goHome();
    const held: AbortController[] = [];
    let refused = 0;
    for (let i = 0; i < 40 && !refused; i++) {
      const controller = new AbortController();
      const response = await fetch(`${BASE}/api/backend/events`, { headers: { authorization: `Bearer ${KEY}` }, signal: controller.signal }).catch(() => null);
      if (response?.status === 429) { refused++; await response.body?.cancel(); break; }
      held.push(controller);
    }
    try {
      cutStreams("phone");
      await onScreen(/busy|live updates/i, 60);
      const said = (await text()).match(/[^\n]*(busy|live updates)[^\n]*/i)?.[0];
      // Sending is a call, not a stream: it should not be locked out by stream places.
      const composerUsable = await (async () => { await p.go(`/chat/${chatId}`); await sleep(3000); return !(await p.js(`document.querySelector('textarea[aria-label^="Message"]')?.disabled ?? true`)); })();
      return { held: held.length, said, composerUsable };
    } finally {
      for (const controller of held) controller.abort();
      await online();
    }
  });

  // =============================================================================================== Approvals, racing
  let desktopKey = "";
  await scenario("B40", "Allow once tapped twice: approved, and not told it was already answered", async () => {
    const approval = await askToRun(chatId, "echo double-tap");
    await p.go("/board");
    await onScreen("echo double-tap", 40);
    const from = sent.length;
    await multiTap(await markText("Allow once"), 2);
    await until(async () => rows("approvals").find((a) => a._id === approval.id)?.status === "approved", "approved", 30);
    await sleep(1500);
    const shown = await text();
    const decides = sent.slice(from).filter((s) => s.path === "approvals:decide").length;
    assert.doesNotMatch(shown, /Already answered/, "the second tap reported the first as someone else's answer");
    assert.equal(decides, 1, `${decides} decide calls for one approval`);
    await idle(chatId);
  });

  await scenario("B41", "Two devices answer the same approval at the same moment: one wins, the other is told who", async () => {
    desktopKey ||= (await pairDevice("desktop", "Race laptop")).key;
    const approval = await askToRun(chatId, "echo race-two-devices");
    await p.go("/board");
    await onScreen("echo race-two-devices", 40);
    const button = await markText("Allow once");
    const [laptop_] = await Promise.all([asDevice<boolean>(desktopKey, "approvals:decide", { id: approval.id, approved: false }), p.tap(button)]);
    await until(async () => ["approved", "declined"].includes(rows("approvals").find((a) => a._id === approval.id)?.status), "decided", 30);
    await sleep(2000);
    const row = rows("approvals").find((a) => a._id === approval.id)!;
    const shown = await text();
    if (row.decidedBy === "desktop") {
      assert.equal(row.status, "declined");
      assert.equal(laptop_.value, true);
      assert.match(shown, /Already answered in the desktop app: declined/);
    } else {
      assert.equal(row.decidedBy, "phone");
      assert.equal(row.status, "approved");
      assert.equal(laptop_.value, false);
      assert.match(shown, /Approved\. It's going ahead\./);
    }
    await idle(chatId);
    return { winner: row.decidedBy, status: row.status };
  });

  await scenario("B42", "Three phones and a laptop: an approval pushes to each phone once; a late tap says who answered", async () => {
    const extra = [await pairDevice("phone", "Second phone"), await pairDevice("phone", "Third phone")];
    for (const [index, device] of extra.entries()) await asDevice(device.key, "push:register", { token: `ExponentPushToken[break-it-extra-${index}]`, platform: "ios" });
    const from = pushed.length;
    const approval = await askToRun(chatId, "echo many-phones");
    await until(() => pushed.slice(from).filter((m) => m.data.approvalId === approval.id).length >= 3, "a push to each phone", 60);
    await sleep(3000);
    const to = pushed.slice(from).filter((m) => m.data.approvalId === approval.id).map((m) => m.to).sort();
    assert.deepEqual(to, [PUSH_TOKEN, "ExponentPushToken[break-it-extra-0]", "ExponentPushToken[break-it-extra-1]"].sort());
    const won = await asDevice<boolean>(extra[0]!.key, "approvals:decide", { id: approval.id, approved: true });
    assert.equal(won.value, true);
    const push = pushed.slice(from).find((m) => m.data.approvalId === approval.id && m.to === PUSH_TOKEN)!;
    await p.js(`(() => { window.__perryPhone.presented = [{ id: "push-b42", data: ${JSON.stringify(push.data)} }]; window.__perryPhone.tap({ id: "push-b42", action: "approve", data: ${JSON.stringify(push.data)} }); return true; })()`);
    await onScreen("Already answered on your phone: approved.", 30);
    for (const device of extra) await call("devices:remove", { key: KEY, id: device.device });
    await idle(chatId);
    return { pushes: to.length };
  });

  // ================================================================================================ Losing the phone
  await scenario("B50", "Removed in the middle of a reply: back at pairing at once, the reply still finishes", async () => {
    await openChat(chatId);
    await idle(chatId);
    await sendFromPhone("SLOW while removed");
    await until(() => p.visible('[data-testid="live-text"]'), "the reply streaming", 40);
    const me = (await stored())!;
    const removedAt = Date.now();
    await call("devices:remove", { key: KEY, id: me.deviceId });
    await until(pairScreen, "the pair screen", 60);
    const seconds = (Date.now() - removedAt) / 1000;
    await onScreen("This phone was removed from Perry");
    assert.equal(await stored(), null);
    await idle(chatId, 120);
    assert.ok((await app.lastReply(chatId)).includes("step 30."));
    await pairPhone();
    await p.tapText("Pair");
    await until(chatList, "paired again", 60);
    return { backAtPairingAfterSeconds: seconds };
  });

  await scenario("B51", "Removed while its dashboard tab is open: the tab signs itself out", async () => {
    const me = (await stored())!;
    await p.send("Page.navigate", { url: `${DASH}/#key=${encodeURIComponent(me.key)}` });
    await until(async () => (await p.js(`location.hash`)) === "" && (await text()).length > 200, "the phone's dashboard tab", 60);
    await call("devices:remove", { key: KEY, id: me.deviceId });
    const removedAt = Date.now();
    await until(async () => /signed out|Unlock Perry|was removed/i.test(await text()), "the open tab signed out", 90);
    const seconds = (Date.now() - removedAt) / 1000;
    await p.shot("B51-tab-signed-out");
    await p.send("Page.navigate", { url: `${ORIGIN}/` });
    await until(async () => await pairScreen() || await chatList(), "the app", 60);
    if (!await pairScreen()) await until(pairScreen, "back at pairing", 60);
    await pairPhone();
    await p.tapText("Pair");
    await until(chatList, "paired again", 60);
    return { signedOutAfterSeconds: seconds };
  });

  // ======================================================================================== One chat on every screen
  await scenario("B60", "Stop pressed just as the reply finishes, again and again: never stuck, never an error", async () => {
    const outcomes: string[] = [];
    for (const words of ["nine", "ten.", "eight"]) {
      await call("dashboard:sendChat", { key: KEY, id: chatId, text: `stop race ${words}` });
      await until(async () => ((await app.getChat(chatId)).streaming ?? "").includes(words), "the reply near its end", 60).catch(() => {});
      await call("dashboard:stopChat", { key: KEY, id: chatId });
      await idle(chatId, 60);
      const chat = await app.getChat(chatId);
      outcomes.push(chat.lastError ? `error: ${chat.lastError}` : "ok");
    }
    await openChat(chatId);
    await sleep(2000);
    assert.ok(!(await p.visible('[data-testid="live-reply"]')), "a live reply is left on the phone");
    assert.deepEqual(outcomes.filter((o) => o !== "ok"), []);
    return { outcomes };
  });

  await scenario("B61", "The phone's clock a day and a half ahead, in a +14 h timezone: times and expiry still right", async () => {
    await p.send("Emulation.setTimezoneOverride", { timezoneId: "Pacific/Kiritimati" });
    const { identifier } = await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const shift = 36 * 3600e3; const Real = Date; class Shifted extends Real { constructor(...a) { super(...(a.length ? a : [Real.now() + shift])); } static now() { return Real.now() + shift; } } globalThis.Date = Shifted; })();` }) as { identifier: string };
    try {
      const approval = await askToRun(chatId, "echo clock-skew");
      await p.send("Page.navigate", { url: `${ORIGIN}/board` });
      await onScreen("echo clock-skew", 60);
      const shown = await text();
      assert.doesNotMatch(shown, /Invalid Date|NaN|expired/i);
      const due = shown.match(/declined at [^\n.]*/)?.[0];
      await p.tapText("Allow once");
      await until(async () => rows("approvals").find((a) => a._id === approval.id)?.status === "approved", "approved with a skewed clock", 30);
      await goHome();
      assert.doesNotMatch(await text(), /Invalid Date|NaN/);
      return { due };
    } finally {
      await p.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
      await p.send("Emulation.setTimezoneOverride", { timezoneId: "" }).catch(() => {});
      await idle(chatId);
    }
  });

  if (room) {
    desktops = desktopApps(room, app, OUT);
    await scenario("B62", "One chat on the phone, the desktop app and the owner's API at once; both steer at the same moment", async () => {
      desktop = await desktops!.launch([], { PERRY_HOME: laptop });
      const d = desktop;
      await until(() => d.page<boolean>(`(() => { for (const id of ["welcome-go", "pick-add", "start-go"]) document.getElementById(id)?.click(); return Boolean(document.getElementById("pairing")); })()`), "the desktop's pairing screen", 60);
      const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "desktop" });
      await d.page(`document.getElementById("address").value = ${JSON.stringify(DASH)}; document.getElementById("code").value = ${JSON.stringify(code)}; document.getElementById("pairing").requestSubmit(), true`);
      await until(() => d.signedIn(DASH), "the paired desktop signed in", 90);
      await d.page(`location.assign("/chat/${chatId}"), true`);
      await until(() => d.page<boolean>(`Boolean(document.querySelector('[contenteditable="true"][aria-label^="Message"]'))`).catch(() => false), "the chat in the desktop app", 60);
      await openChat(chatId);
      await idle(chatId);
      await sendFromPhone("SLOW on three screens");
      await until(async () => (await d.page<string>(`document.body.innerText`)).includes("step 3."), "the reply streaming on the desktop", 60);
      // Both steer at once.
      await setDraft('textarea[aria-label^="Message"]', "steer from the phone");
      await d.page(`(() => { const e = document.querySelector('[contenteditable="true"][aria-label^="Message"]'); e.focus(); document.execCommand("insertText", false, "steer from the desktop"); return true; })()`);
      await sleep(300);
      await Promise.all([
        p.tap('[aria-label^="Send"]'),
        d.page(`(() => { const b = [...document.querySelectorAll('button')].find((b) => /^Send/.test(b.getAttribute("aria-label") ?? "") && !b.disabled); b?.click(); return Boolean(b); })()`),
      ]);
      await idle(chatId, 120);
      await sleep(3000);
      assert.equal(await userCount(chatId, "steer from the phone"), 1);
      assert.equal(await userCount(chatId, "steer from the desktop"), 1);
      await until(async () => { const t = await d.page<string>(`document.body.innerText`); return t.includes("steer from the phone") && t.includes("steer from the desktop") && t.includes("step 30."); }, "everything on the desktop", 60);
      await onScreen("steer from the desktop", 30);
      await onScreen("step 30.", 30);
      await d.shot("B62-desktop.png");
      await p.shot("B62-phone");
    }, { needs: "desktop" });

    await scenario("B63", "Perry down while the desktop app is open, then back: it reconnects by itself", async () => {
      assert.ok(desktop, "no desktop app from B62");
      const d = desktop;
      await until(() => d.main<boolean>(`return d.status() === "connected";`), "connected", 30);
      server!.kill("SIGKILL");
      await until(() => d.main<boolean>(`return d.status() !== "connected";`), "the desktop noticing", 90);
      await restartServer();
      await until(() => d.main<boolean>(`return d.status() === "connected";`), "the desktop back", 90);
      await until(() => d.signedIn(DASH), "its window signed in", 60);
    }, { needs: "desktop" });

    await scenario("B64", "The desktop removed with its window open: back at pairing, saying why", async () => {
      assert.ok(desktop, "no desktop app from B62");
      const d = desktop;
      const session = await d.page<{ device?: { id: string } }>(`fetch("/api/session", { cache: "no-store" }).then((r) => r.json())`);
      await call("devices:remove", { key: KEY, id: session.device!.id });
      await until(async () => (await d.page<string>(`document.body.innerText`).catch(() => "")).includes("This computer was removed from Perry."), "the open window back at pairing", 90);
      await d.shot("B64-desktop-removed.png");
    }, { needs: "desktop" });
  }

  // =============================================================================================== A power user's Perry
  await scenario("B70", "1,000 chats: the list's first page is quick, later pages load, search finds an old one", async () => {
    const made: string[] = [];
    for (let i = 0; i < 1000; i += 10) {
      await Promise.all(Array.from({ length: 10 }, async (_, j) => {
        const id = await call<string>("dashboard:createChat", { key: KEY });
        await call("dashboard:renameChat", { key: KEY, id, title: `Bulk chat ${String(i + j).padStart(4, "0")}` });
        made.push(id);
      }));
      // Under the shared admission limit (3,000 calls a minute), as a script would have to be.
      await sleep(250);
    }
    const started = Date.now();
    await goHome();
    await until(async () => (await p.count('[data-testid="chat-row"]')) >= 20, "the first page", 30);
    const firstMs = Date.now() - started;
    for (let i = 0; i < 4; i++) {
      await p.js(`(() => { const rows = document.querySelectorAll('[data-testid="chat-row"]'); rows[rows.length - 1].scrollIntoView(); return true; })()`);
      await sleep(1500);
    }
    const rowsShown = await p.count('[data-testid="chat-row"]');
    // Search sits behind the header's round magnifier.
    await p.tap('[role="button"][aria-label="Search chats"]');
    await until(() => p.visible('input[aria-label="Search chats"]'), "the search field", 10);
    await setDraft('input[aria-label="Search chats"]', "Bulk chat 0007");
    await until(async () => (await text()).includes("Bulk chat 0007"), "the search result", 30);
    return { firstPageMs: firstMs, rowsAfterScrolling: rowsShown };
  });
} catch (error) {
  results.push({ id: "run", title: "ran to the end", status: "fail", ms: 0, note: String(error instanceof Error ? error.stack : error) });
  console.log(`FAIL  run: ${error instanceof Error ? error.message : error}`);
} finally {
  notes.results = results;
  notes.calls = sent.filter((s) => s.path !== "/api/backend/events").slice(-200).map((s) => `${s.via} ${s.status ?? "-"} ${s.path}`);
  await (desktop as DesktopApp | null)?.quit().catch(() => {});
  for (const child of desktops?.running ?? []) child.kill("SIGKILL");
  await (phone as Phone | null)?.close();
  cutStreams();
  for (const s of listeners) { s.closeAllConnections(); s.close(); }
  expo.close();
  for (const dir of [world, laptop]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  for (const r of results) app.check(r.id, r.status !== "fail");
  await app.finish({ platform: process.platform });
  if (room) { for (const child of room.helpers.reverse()) child.kill("SIGTERM"); await sleep(500); rmSync(room.room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
  const table = results.map((r) => `${r.status.padEnd(7)} ${r.id} ${r.title}${r.bug ? ` [${r.bug}]` : ""}`).join("\n");
  writeFileSync(join(OUT, "summary.txt"), `${table}\n`);
  console.log(`\n${table}`);
  process.exit(results.some((r) => r.status === "fail") ? 1 : 0);
}
