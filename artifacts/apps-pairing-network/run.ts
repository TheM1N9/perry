/**
 * Pairing, keys and the network, on the phone app and the desktop app: the apps plan's edge cases E1–E22 against a
 * throwaway Perry, with proxies standing in for every address and network trouble. See README.md.
 *   bun artifacts/apps-pairing-network/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as forward, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { desktopApps, freePort, openRoom, type DesktopApp, type Room } from "../desktop-app/room";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "apps-pairing-network"));
mkdirSync(OUT, { recursive: true });
const ENV_FILE = join(REPO, ".env.local");
const DESKTOP = process.platform === "linux" && process.env.PERRY_E2E_NO_DESKTOP !== "1";
if (DESKTOP && existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without (or set PERRY_E2E_NO_DESKTOP=1).");

/** Tailscale's 100.64.0.0/10. */
const tailnetIp = (address: string) => { const [a, b] = address.split(".").map(Number); return a === 100 && b! >= 64 && b! < 128; };
/** This computer's address on its local network: the phone's "LAN" address, plain http, not Tailscale. */
const own = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4").map((a) => a!.address);
const LAN = own.find((address) => !tailnetIp(address));
if (!LAN) throw new Error("No local network address besides loopback and Tailscale: nothing to stand in for the phone's Wi-Fi.");
/** A Tailscale address no machine has: nothing answers there (E5). */
const DEAD_TAILNET = "http://100.101.102.103:7377";
/** ts.net names: one Chrome is told does not exist (Tailscale off on the phone), one it finds at a proxy here (E20). */
const OFF_TSNET = "perry-e2e-off.example.ts.net";
const TLS_TSNET = "perry-e2e.example.ts.net";

// Exported first: the room below moves HOME, which pnpm needs.
const WEB = resolve(webExport(REPO, join(OUT, "web")));
const room: Room | null = DESKTOP ? await openRoom() : null;

// --- The runner's world: only the fake Grok agent, no real engine, a home of its own -----------------------------

const world = mkdtempSync(join(tmpdir(), "pairing-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

// A certificate for the ts.net name, as `tailscale serve` would have one (Chrome is told to accept it).
const tls = join(world, "tls");
mkdirSync(tls);
const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(tls, "key.pem"), "-out", join(tls, "cert.pem"), "-days", "1", "-subj", `/CN=${TLS_TSNET}`, "-addext", `subjectAltName=DNS:${TLS_TSNET}`], { stdio: "ignore" });
if (made.status !== 0) throw new Error("openssl could not make a certificate");

const app = await perry({
  name: "pairing", outDir: OUT, engine: "grok",
  // Loopback only, and not listed as reachable: the QR code has no address (E3). The proxies below stand in for every address.
  host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_HOST: "",
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
    PERRY_EXPO_PUSH_URL: "http://127.0.0.1:9",
  },
});
const { BASE, KEY, check, until, notes, rows } = app;
const PORT = Number(new URL(BASE).port);
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

// --- Addresses: each a proxy on this computer's LAN address, in front of Perry or standing in for trouble ----------

type Mode = "ok" | "down" | "asleep" | "restarting" | "impostor" | "busy" | "captive" | "signin";
type Seen = { at: number; method: string; path: string; status?: number; ms?: number; served?: string; ua: string; keyed: boolean };
type Proxy = { name: string; url: string; mode: Mode; normal: Mode; seen: Seen[]; streams: Set<ServerResponse>; versionDelays: number[]; retryAfter: number; cut: string | null };
const proxies: Proxy[] = [];
const servers: Server[] = [];
const localPeers = new Set(["127.0.0.1", "::1", ...own]);
/** Every phone and desktop key handed out, to look for in the logs and in what a wrong Perry was sent. */
const deviceKeys = new Set<string>();
const keyedBody = (text: string) => text.includes(KEY) || /dev_[\w-]{20,}/.test(text);

function proxy(name: string, options: { app?: boolean; cors?: boolean; tls?: boolean; mode?: Mode } = {}) {
  const p: Proxy = { name, url: "", mode: options.mode ?? "ok", normal: options.mode ?? "ok", seen: [], streams: new Set(), versionDelays: [], retryAfter: 6, cut: null };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    // Only this computer: these addresses are on the network for the length of the run.
    if (!localPeers.has((req.socket.remoteAddress ?? "").replace(/^::ffff:/, ""))) { res.destroy(); return; }
    const url = new URL(req.url ?? "/", "http://x");
    if (options.app && !url.pathname.startsWith("/api/")) { serveExport(WEB, url.pathname, res); return; }
    const cors: Record<string, string> = options.cors && req.headers.origin ? {
      "access-control-allow-origin": req.headers.origin, "access-control-allow-headers": String(req.headers["access-control-request-headers"] ?? "content-type, authorization"),
      "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-private-network": "true", "access-control-expose-headers": "retry-after",
    } : {};
    if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      let path = url.pathname;
      if (path === "/api/backend/call") try { path = String(JSON.parse(raw.toString()).path); } catch { /* not JSON: kept under its address */ }
      const row: Seen = { at: Date.now(), method: req.method ?? "", path, ua: String(req.headers["user-agent"] ?? ""), keyed: Boolean(req.headers.authorization) || keyedBody(raw.toString()) };
      p.seen.push(row);
      const answer = (status: number, body: string, headers: Record<string, string> = {}) => { row.status = status; res.writeHead(status, { ...cors, ...headers }); res.end(body); };
      if (p.mode === "down") { res.destroy(); return; }
      // Takes the question and never answers, as a computer that went to sleep.
      if (p.mode === "asleep") return;
      if (p.mode === "captive") { row.status = 302; res.writeHead(302, { ...cors, location: "http://login.example/portal" }); res.end(); return; }
      if (p.mode === "signin") return answer(200, "<html><body>Sign in to the Wi-Fi</body></html>", { "content-type": "text/html" });
      if (p.mode === "restarting") return answer(502, "Bad Gateway");
      if (p.mode === "impostor") {
        if (path === "/api/version") return answer(200, JSON.stringify({ apiVersion: 1, perryVersion: "0.0.0", commit: "", serverId: `impostor-${name}`, name: "someone else", now: Date.now() }), { "content-type": "application/json" });
        return answer(502, "not this Perry");
      }
      if (p.mode === "busy" && path === "/api/backend/events") return answer(429, "busy", { "retry-after": String(p.retryAfter) });
      const cut = p.cut !== null && path === p.cut;
      if (cut) p.cut = null;
      const delay = path === "/api/version" ? p.versionDelays.shift() ?? 0 : 0;
      setTimeout(() => {
        if (res.destroyed) return;
        const headers = { ...req.headers, "accept-encoding": "identity" };
        // Seen from Perry, a call from another origin through here is its own: the proxy is what the phone reached.
        if (options.cors) { delete headers.origin; delete headers["sec-fetch-site"]; }
        const onward = forward({ host: "127.0.0.1", port: PORT, path: req.url, method: req.method, headers }, (reply) => {
          row.status = reply.statusCode;
          row.ms = Date.now() - row.at;
          if (path === "/api/version") { let body = ""; reply.on("data", (chunk: Buffer) => { body += chunk; }); reply.on("end", () => { row.served = body.match(/"serverId":"?([^",]*)/)?.[1]; }); }
          if (cut) {
            // Perry answered; the connection drops after the headers, before any of the body (E16).
            reply.resume();
            const kept = { ...reply.headers, ...cors };
            delete kept["content-length"];
            res.writeHead(reply.statusCode ?? 200, kept);
            res.flushHeaders();
            setTimeout(() => res.destroy(), 50);
            return;
          }
          res.writeHead(reply.statusCode ?? 502, { ...reply.headers, ...cors });
          if (url.pathname === "/api/backend/events") p.streams.add(res);
          reply.pipe(res);
        });
        onward.on("error", () => { try { res.writeHead(502, cors); res.end(); } catch { res.destroy(); } });
        res.on("close", () => { p.streams.delete(res); if (!cut) onward.destroy(); });
        onward.end(raw.length ? raw : undefined);
      }, delay);
    });
  };
  const server = options.tls ? createTlsServer({ key: readFileSync(join(tls, "key.pem")), cert: readFileSync(join(tls, "cert.pem")) }, handler) : createServer(handler);
  servers.push(server);
  proxies.push(p);
  return { p, listen: () => new Promise<Proxy>((done, fail) => {
    server.once("error", fail);
    server.listen(0, LAN, () => {
      const port = (server.address() as { port: number }).port;
      p.url = options.tls ? `https://${TLS_TSNET}:${port}` : `http://${LAN}:${port}`;
      done(p);
    });
  }) };
}
/** Everything open through these addresses is cut, as a network change does. */
const dropStreams = (...list: Proxy[]) => { for (const p of list) for (const stream of p.streams) stream.destroy(); };

const phoneApp = await proxy("phone", { app: true }).listen();
const alt = await proxy("alt", { cors: true }).listen();
const other = await proxy("other", { cors: true, mode: "impostor" }).listen();
const captive = await proxy("captive", { cors: true, mode: "captive" }).listen();
const tsnet = await proxy("tsnet", { cors: true, tls: true }).listen();
/** A port on the LAN address that nothing listens on. */
const deadLan = `http://${LAN}:${await freePort()}`;

let phone: Phone | null = null;
let desktop: DesktopApp | null = null;
let desktops: ReturnType<typeof desktopApps> | null = null;
const laptop = mkdtempSync(join(tmpdir(), "pairing-laptop-"));
const step = async (name: string, run: () => Promise<unknown>) => {
  // Each check starts with every address as it normally is, whatever the last one left.
  for (const x of proxies) { x.mode = x.normal; x.versionDelays.length = 0; x.cut = null; }
  try { check(name, true, await run()); return true; }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    if (phone) { notes[`${name}:page`] = await phone.diagnose().catch(() => null); await phone.shot(`failed-${name}`).catch(() => {}); }
    const window = desktop as DesktopApp | null;
    if (window) notes[`${name}:desktop`] = await window.page<string>(`document.body.innerText`).then((text) => text.slice(0, 800), () => null);
    return false;
  }
};
const setMode = (mode: Mode, ...list: Proxy[]) => { for (const p of list) p.mode = mode; };

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("dashboard:skipOnboarding", { key: KEY });
  const version = await (await fetch(`${BASE}/api/version`)).json() as { apiVersion: number; serverId: string; name: string; now?: number };
  notes.serverId = version.serverId;
  const link = (code: string, urls: string[], serverId = version.serverId) =>
    `perry://pair?${new URLSearchParams([["v", "1"], ["c", code], ...urls.map((u) => ["u", u]), ["s", serverId], ["n", version.name]]).toString()}`;
  const newCode = async () => (await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" })).code;
  const redeemDirect = (code: string) => fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "devices:redeem", args: { code, name: "guess", kind: "phone" } }) }).then((r) => r.json()) as Promise<{ value?: { error?: string; reason?: string; key?: string } }>;

  // --- The phone ---------------------------------------------------------------------------------------------------
  phone = await openPhone({
    origin: phoneApp.url, outDir: OUT, until, secure: phoneApp.url,
    args: [`--host-resolver-rules=MAP ${OFF_TSNET} ~NOTFOUND, MAP ${TLS_TSNET} ${LAN}`, "--ignore-certificate-errors"],
  });
  const p = phone;
  await p.send("Network.enable");
  // This phone's clock is two hours fast (E22): every Date the app makes is.
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const SHIFT = 2 * 3600 * 1000, Real = Date;
    class Shifted extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + SHIFT); } static now() { return Real.now() + SHIFT; } }
    globalThis.Date = Shifted;
    window.__perryPhone = { permission: "denied", presented: [] };
  })();` });
  type Stored = { key: string; deviceId: string; urls: string[]; serverId: string } | null;
  const stored = async () => JSON.parse(await p.js(`localStorage.getItem("perry.server")`) as string ?? "null") as Stored;
  const onScreen = (words: string, seconds = 30) => until(async () => (await p.text()).includes(words), `"${words}" on the phone`, seconds);
  const phones = () => rows("petDevices").filter((d) => d.kind === "phone");
  /** The phone's own requests (not the desktop's), at these addresses. */
  const fromPhone = (list: Proxy[] = proxies) => list.flatMap((x) => x.seen.filter((s) => s.ua.includes("HeadlessChrome")).map((s) => ({ ...s, proxy: x.name })));
  const phoneStreams = () => proxies.reduce((sum, x) => sum + [...x.streams].filter((s) => String(s.req.headers["user-agent"]).includes("HeadlessChrome")).length, 0);
  const pairScreen = () => until(() => p.visible('input[aria-label="Pairing code"]'), "the pair screen", 60);
  /** A link scanned (the scanner and a pasted link take the same way). */
  const scan = async (text: string) => { await p.js(`(() => { const e = document.querySelector('input[aria-label="Pairing code"]'); e.focus(); e.select?.(); return true; })()`); await p.type('input[aria-label="Pairing code"]', text); };
  const paired = () => until(() => p.visible('[aria-label="New chat"]'), "the chat list", 90);
  /** A function run in the phone's page with JSON arguments: values are never spliced into a script's text. */
  const inPage = async <T,>(fn: string, ...args: unknown[]) => {
    const { result: global } = await p.send("Runtime.evaluate", { expression: "globalThis" });
    const done = await p.send("Runtime.callFunctionOn", { objectId: global.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true });
    if (done.exceptionDetails) throw new Error(done.exceptionDetails.exception?.description ?? done.exceptionDetails.text);
    return done.result.value as T;
  };
  /** Marks the tab whose first line is `label` (a badge adds a count under it); false when the tab bar has none. */
  const MARK_TAB = `function (label) {
    const e = [...document.querySelectorAll('[role="tab"], a, [role="button"]')].find((e) => e.innerText.trim().split("\\n")[0] === label && e.getBoundingClientRect().height > 0);
    if (!e) return false;
    e.setAttribute("data-e2e", "tab");
    return true;
  }`;
  const tab = async (label: string, path: string) => {
    if (await inPage<boolean>(MARK_TAB, label)) {
      await p.tap('[data-e2e="tab"]');
      await inPage<boolean>(`function () { document.querySelector('[data-e2e="tab"]')?.removeAttribute("data-e2e"); return true; }`);
    } else await p.go(path);
    await until(async () => (await p.js(`location.pathname`) as string).startsWith(path), `the ${label} tab`, 20);
  };
  /** Settings → Connection, from the gear on Chats, where the address in use is shown. */
  const connectionPage = async () => {
    if (!(await p.visible('[data-testid="settings-connection-page"]'))) {
      // Settings opens over the tabs: back to them first.
      for (let i = 0; i < 3 && (await p.js(`location.pathname`) as string).startsWith("/settings"); i++) { await p.js(`history.back(), true`); await sleep(600); }
      await tab("Chats", "/");
      await until(() => p.visible('[data-testid="open-settings"]'), "the Settings gear on Chats", 30);
      await p.tap('[data-testid="open-settings"]');
      await until(() => p.visible('[data-testid="settings-connection"]'), "Settings", 20);
      await p.tap('[data-testid="settings-connection"]');
    }
    await until(() => p.visible('[data-testid="settings-connection-page"]'), "Settings → Connection", 20);
  };
  /** Wi-Fi off and on again: the app looks for Perry's addresses again (E4, E14). */
  const networkBlip = async () => {
    await p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await onScreen("This phone is offline", 20);
    await p.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  };
  /** The address Settings → Connection shows in use. */
  const address = async () => (await p.text()).match(/Address\n(\S+)/)?.[1];

  await step("loopbackOnlyShowsNoQr", async () => {
    // E3: Perry listens on loopback alone and Tailscale does not serve it: no address, so no QR code.
    const start = await call<{ qr: string | null; urls: unknown[] }>("devices:pairStart", { key: KEY, kind: "phone" });
    assert.equal(start.qr, null);
    assert.deepEqual(start.urls, []);
    // Settings → Devices says why and what to do.
    await p.send("Page.navigate", { url: `${BASE}/settings/devices#key=${encodeURIComponent(KEY)}` });
    await until(() => p.js(`[...document.querySelectorAll("button")].some(b => b.innerText.includes("Pair a phone or computer"))`), "Settings → Devices", 90);
    await p.js(`[...document.querySelectorAll("button")].find(b => b.innerText.includes("Pair a phone or computer")).click(), true`);
    await until(() => p.visible("[data-pairing-unreachable]"), "the explanation", 30);
    const said = await p.js(`document.querySelector("[data-pairing-unreachable]").innerText`) as string;
    assert.match(said, /Reach Perry from anywhere/);
    assert.match(said, /Let other devices reach Perry/);
    assert.equal(await p.count("[data-pairing-qr]"), 0);
    await p.shot("e3-no-address");
    return said.slice(0, 200);
  });

  let code = "";
  await step("tenWrongTriesCloseTheCode", async () => {
    // E2: the code in the panel; nine wrong tries from elsewhere, the tenth from the phone.
    code = (await p.js(`document.querySelector("[data-pairing-code]").innerText`) as string).trim().split("\n")[0]!;
    for (let i = 0; i < 9; i++) assert.equal((await redeemDirect("WRNGWRNG")).value?.reason, "wrong");
    await p.send("Page.navigate", { url: phoneApp.url });
    await pairScreen();
    await scan(link("ZZZZZZZZ", [phoneApp.url]));
    await onScreen("Too many wrong codes were tried, so that one is closed. Make a new one in Perry's Settings → Devices.");
    await p.shot("e2-phone-closed");
    // The right code no longer works either.
    await scan(link(code, [phoneApp.url]));
    await onScreen("That pairing code expired or was already used. Make a new one in Perry's Settings → Devices.");
    // The dashboard says so, with a new code a click away.
    await p.send("Page.navigate", { url: `${BASE}/settings/devices#key=${encodeURIComponent(KEY)}` });
    await until(() => p.js(`[...document.querySelectorAll("button")].some(b => b.innerText.includes("Pair a phone or computer"))`), "Settings → Devices", 60);
    await p.js(`[...document.querySelectorAll("button")].find(b => b.innerText.includes("Pair a phone or computer")).click(), true`);
    await until(() => p.visible("[data-pairing-code]"), "a code", 30);
    code = (await p.js(`document.querySelector("[data-pairing-code]").innerText`) as string).trim().split("\n")[0]!;
    for (let i = 0; i < 10; i++) await redeemDirect("WRNGWRNG");
    await until(async () => await p.js(`document.querySelector("[data-device-pairing]")?.getAttribute("data-device-pairing")`) === "closed", "the panel saying the code is closed", 30);
    assert.match(await p.text(), /Closed after 10 wrong tries/);
    await p.shot("e2-dashboard-closed");
    await p.js(`[...document.querySelectorAll("button")].find(b => b.innerText.trim() === "New code").click(), true`);
    await until(async () => await p.js(`document.querySelector("[data-device-pairing]")?.getAttribute("data-device-pairing")`) === "open", "a fresh code", 30);
    const fresh = (await p.js(`document.querySelector("[data-pairing-code]").innerText`) as string).trim().split("\n")[0]!;
    assert.notEqual(fresh, code);
    code = fresh;
    return { fresh: true };
  });

  await step("pairInOrderMatchingTheServerId", async () => {
    // E4, E10: a dead ts.net name (Tailscale off), another Perry, then this one. Only the matching id is paired with,
    // and the other Perry is sent nothing but the keyless /api/version.
    await p.send("Page.navigate", { url: phoneApp.url });
    await pairScreen();
    const urls = [`https://${OFF_TSNET}`, other.url, phoneApp.url, alt.url];
    await scan(link(code, urls));
    await paired();
    const server = (await stored())!;
    assert.ok(server.key.startsWith("dev_") && server.key !== KEY);
    deviceKeys.add(server.key);
    assert.equal(server.serverId, version.serverId);
    assert.deepEqual(server.urls, urls);
    const toOther = fromPhone([other]);
    assert.ok(toOther.length > 0 && toOther.every((s) => s.path === "/api/version" && !s.keyed), `sent to the other Perry: ${JSON.stringify(toOther.map((s) => s.path))}`);
    assert.equal(phones().length, 1);
    await p.shot("e4-paired");
    return { triedOther: toOther.length };
  });

  await step("usedCodeSaysSo", async () => {
    // E1: the code just used, again, from another install: expired or used, and how to get a new one.
    const again = await redeemDirect(code);
    assert.equal(again.value?.reason, "expired");
    assert.match(again.value?.error ?? "", /expired or was already used\. Make a new one in Perry's Settings → Devices\./);
    return again.value?.error;
  });

  await step("timesFromTheServerClock", async () => {
    // E22: the phone's clock is two hours fast. A to-do due in half an hour is not late; one half an hour ago is.
    assert.ok(Math.abs(await p.js(`Date.now()`) as number - Date.now() - 2 * 3600_000) < 60_000, "the phone's clock is not shifted");
    await call("todos:add", { key: KEY, title: "Due soon e2e", dueAt: Date.now() + 30 * 60_000 });
    await call("todos:add", { key: KEY, title: "Late e2e", dueAt: Date.now() - 30 * 60_000 });
    await tab("To-dos", "/todos");
    await onScreen("Due soon e2e");
    await onScreen("Late e2e");
    const colors = await p.js(`(() => {
      const rowOf = (title) => [...document.querySelectorAll('[data-testid="todo-row"]')].find((e) => e.innerText.includes(title));
      const due = (title) => { const texts = [...rowOf(title).querySelectorAll("div")].filter((e) => e.children.length === 0 && e.innerText && !e.innerText.includes(title)); return getComputedStyle(texts.at(-1)).color; };
      return { soon: due("Due soon e2e"), late: due("Late e2e") };
    })()`) as { soon: string; late: string };
    assert.notEqual(colors.soon, colors.late, `both look the same: ${JSON.stringify(colors)}`);
    await p.shot("e22-server-clock");
    return colors;
  });

  await step("lanAddressSaysItIsNotEncrypted", async () => {
    // E21: paired over plain http on the LAN, Settings → Connection says so.
    await connectionPage();
    await onScreen("This address is not encrypted (http)");
    await p.shot("e21-unencrypted");
  });

  await step("deniedFunctionSaysNotOnThisDevice", async () => {
    // E12: what a phone may not do answers in words, not a bare 403.
    const { key } = (await stored())!;
    const response = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "devices:pairStart", args: { key, kind: "phone" } }) });
    const body = await response.json() as { error?: string };
    assert.equal(response.status, 403);
    assert.match(body.error ?? "", /^Not available on this device/);
    return body.error;
  });

  await step("oneStreamClosedInTheBackground", async () => {
    // E18: one change stream for the whole app; none while it is in the background; one again on return.
    await until(() => phoneStreams() === 1, "the one stream", 30);
    let most = 0;
    for (let i = 0; i < 6; i++) { most = Math.max(most, phoneStreams()); await sleep(500); }
    assert.equal(most, 1);
    await p.js(`(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
    await until(() => phoneStreams() === 0, "no stream in the background", 20);
    await p.js(`(() => { delete document.visibilityState; delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
    await until(() => phoneStreams() === 1, "the stream back", 30);
    return { most };
  });

  let chatId = "";
  await step("restartingBannerAndBackoff", async () => {
    // E15, E14: Perry goes away behind its proxy. The banner says it is restarting, what was shown stays, and the app
    // looks again after 1, 2, 5 and 10 s, each give or take a fifth.
    chatId = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:renameChat", { key: KEY, id: chatId, title: "Restart e2e" });
    await tab("Chats", "/");
    await onScreen("Restart e2e");
    const from = Date.now();
    setMode("restarting", phoneApp, alt);
    dropStreams(phoneApp, alt);
    await onScreen("Perry is restarting", 20);
    assert.match(await p.text(), /Restart e2e/, "the chat list went away");
    await p.shot("e15-restarting");
    await until(() => fromPhone([phoneApp]).filter((s) => s.at > from && s.path === "/api/version").length >= 5, "five looks", 40);
    const looks = fromPhone([phoneApp]).filter((s) => s.at > from && s.path === "/api/version").map((s) => s.at);
    const gaps = looks.slice(1).map((at, i) => (at - looks[i]!) / 1000);
    const expected = [1, 2, 5, 10];
    for (const [i, gap] of gaps.slice(0, 4).entries()) assert.ok(gap >= expected[i]! * 0.75 && gap <= expected[i]! * 1.25 + 1.5, `look ${i + 1} after ${gap} s, not about ${expected[i]} s: ${gaps}`);
    // Jitter: the waits are not exact multiples of one another.
    const ratios = gaps.slice(0, 4).map((gap, i) => gap / expected[i]!);
    assert.ok(Math.max(...ratios) - Math.min(...ratios) > 0.01, `no jitter: ${ratios}`);
    // Back: the banner's Try again looks now rather than at the next wait.
    setMode("ok", phoneApp, alt);
    await p.tapText("Try again");
    await until(async () => !(await p.text()).includes("Perry is restarting"), "the banner gone", 40);
    return { gaps };
  });

  await step("asleepIsNotRestarting", async () => {
    // E15: the computer goes to sleep. Nothing refuses and nothing answers: the banner says Perry can't be reached as
    // soon as the first look has waited its 3 s, never that it is restarting, and what was shown stays.
    await tab("Chats", "/");
    await onScreen("Restart e2e");
    // Connected again after the last check, not only trying.
    await until(() => phoneStreams() === 1, "the stream back", 40);
    await sleep(1500);
    const from = Date.now();
    // The other Perry among its addresses sleeps too: while it answers, the app says that instead.
    setMode("asleep", phoneApp, alt, other);
    dropStreams(phoneApp, alt);
    const said: string[] = [];
    await until(async () => {
      const text = await p.text();
      if (text.includes("Perry is restarting")) said.push("restarting");
      return /No answer from|Can't reach/.test(text);
    }, "the can't-reach banner", 20);
    const seconds = (Date.now() - from) / 1000;
    assert.deepEqual(said, [], "a sleeping computer was called restarting");
    assert.ok(seconds < 12, `said only after ${seconds} s`);
    assert.match(await p.text(), /Restart e2e/, "the chat list went away");
    await p.shot("e15-asleep");
    setMode("ok", phoneApp, alt);
    setMode("impostor", other);
    await p.tapText("Try again");
    await until(async () => !/No answer from|Can't reach/.test(await p.text()), "the banner gone", 40);
    return { seconds };
  });

  await step("sendWaitsThenGoesOnce", async () => {
    // E15: Perry goes away just as a message is sent. It waits ("Checking…"), asking again until Perry is back, then
    // goes once.
    await p.go(`/chat/${chatId}`);
    await until(() => p.js(`(() => { const e = document.querySelector('textarea[aria-label="Message"]'); return Boolean(e && !e.disabled && !e.readOnly); })()`), "the composer", 60);
    // The composer opens before Perry is connected: sent then, the message would wait for a connection instead.
    await until(() => phoneStreams() === 1, "the stream back", 40);
    await sleep(1500);
    await p.type('textarea[aria-label="Message"]', "sent while restarting");
    setMode("restarting", phoneApp, alt);
    await p.tap('[aria-label="Send"]');
    await onScreen("Checking…", 20);
    await sleep(4000);
    assert.equal((await app.messagesOf(chatId)).filter((m) => m.text === "sent while restarting").length, 0);
    await p.shot("e15-waiting");
    setMode("ok", phoneApp, alt);
    await until(async () => (await app.messagesOf(chatId)).some((m) => m.text === "sent while restarting"), "the message at Perry", 60);
    await sleep(3000);
    assert.equal((await app.messagesOf(chatId)).filter((m) => m.text === "sent while restarting").length, 1);
    await until(async () => !(await app.getChat(chatId)).isRunning, "its reply", 90);
  });

  await step("lostAnswerCheckedBeforeSendingAgain", async () => {
    // E16: Perry takes the message but its answer never arrives: the app asks sendReceipt, unless the chat lists the
    // message first, and does not send it twice.
    const from = Date.now();
    phoneApp.cut = "dashboard:sendChat";
    await p.type('textarea[aria-label="Message"]', "answer lost on the way");
    await p.tap('[aria-label="Send"]');
    await until(async () => fromPhone([phoneApp, alt]).some((s) => s.at > from && s.path === "dashboard:sendReceipt")
      || (await p.text()).includes("Fake grok reply to: answer lost on the way"), "sendReceipt asked, or the message in the chat", 60);
    await sleep(3000);
    const after = fromPhone([phoneApp, alt]).filter((s) => s.at > from).map((s) => s.path);
    assert.equal(after.filter((path) => path === "dashboard:sendChat").length, 1, `sent again: ${after}`);
    assert.equal((await app.messagesOf(chatId)).filter((m) => m.text === "answer lost on the way").length, 1);
    await until(async () => !(await app.getChat(chatId)).isRunning, "its reply", 90);
    const page = await p.text();
    assert.equal(page.split("\n").filter((line) => line === "answer lost on the way").length, 1, "not shown once");
    assert.ok(!/Checking…|Not sent/.test(page), "still said to be on its way");
    return { order: after.filter((path) => /send/.test(path)) };
  });

  await step("retryAfterHonoured", async () => {
    // E17: the change stream turned away with 429 and Retry-After: 6 is not asked for again sooner.
    const from = Date.now();
    phoneApp.retryAfter = 6;
    setMode("busy", phoneApp);
    dropStreams(phoneApp);
    await until(() => fromPhone([phoneApp]).filter((s) => s.at > from && s.path === "/api/backend/events").length >= 2, "two asks for the stream", 40);
    const asks = fromPhone([phoneApp]).filter((s) => s.at > from && s.path === "/api/backend/events");
    const turnedAway = asks.findIndex((s) => s.status === 429);
    assert.ok(turnedAway >= 0 && asks[turnedAway + 1], "no ask after the 429");
    const waited = (asks[turnedAway + 1]!.at - asks[turnedAway]!.at) / 1000;
    assert.ok(waited >= 5.9, `asked again after ${waited} s`);
    setMode("ok", phoneApp);
    await until(() => phoneStreams() === 1, "the stream back", 40);
    return { waited };
  });

  await step("movesToAnotherAddress", async () => {
    // E4, E14: the LAN address stops answering (the phone left the Wi-Fi); after a network change the app finds Perry at
    // the next of its addresses and goes on there.
    await connectionPage();
    setMode("down", phoneApp);
    dropStreams(phoneApp);
    await networkBlip();
    await until(() => [...alt.streams].some((s) => String(s.req.headers["user-agent"]).includes("HeadlessChrome")), "the stream over the other address", 60);
    await until(async () => (await address()) === alt.url, "Settings showing the address in use", 30);
    setMode("ok", phoneApp);
    await p.shot("e4-moved");
    return { now: await address() };
  });

  await step("differentPerryAtTheAddress", async () => {
    // E10: another Perry answers at every address: the app says so, offers to pair again, and sends it nothing keyed.
    const from = Date.now();
    setMode("impostor", phoneApp, alt);
    dropStreams(phoneApp, alt);
    await networkBlip();
    await onScreen("A different Perry answers at", 60);
    await sleep(2000);
    const keyed = fromPhone([phoneApp, alt]).filter((s) => s.at > from && s.keyed);
    assert.deepEqual(keyed.map((s) => s.path), []);
    assert.match(await p.text(), /Pair again/);
    await p.shot("e10-other-perry");
    setMode("ok", phoneApp, alt);
    await p.tapText("Pair again");
    await pairScreen();
  });

  await step("firstHttpsProbeWaitsForTheCertificate", async () => {
    // E20: the first look at a ts.net address waits longer (a certificate being issued): 6 s, past the usual 3 s.
    // Once it has answered, the usual 3 s apply, and the next address is taken.
    tsnet.versionDelays.push(6000);
    const from = Date.now();
    await scan(link(await newCode(), [tsnet.url, phoneApp.url]));
    await paired();
    const server = (await stored())!;
    deviceKeys.add(server.key);
    assert.equal(phones().length, 1, "pairing again made a second row (E8)");
    await connectionPage();
    await until(async () => (await address()) === tsnet.url, "the ts.net address in use", 30);
    assert.ok(!fromPhone([phoneApp]).some((s) => s.at > from && s.path === "devices:redeem"), "paired over the LAN instead");
    tsnet.versionDelays.push(6000, 6000, 6000);
    dropStreams(tsnet);
    await networkBlip();
    await until(async () => (await address()) === phoneApp.url, "the LAN address taken after 3 s", 60);
    tsnet.versionDelays.length = 0;
    return { first: tsnet.url, then: phoneApp.url };
  });

  /** The key a removed phone had, to leave behind as a reinstall would (E9). */
  let removed: Stored = null;
  await step("removedPhoneWipesItsKey", async () => {
    // E6: removed in Settings → Devices: the next call is refused, the key is wiped, and the app says why.
    const server = (await stored())!;
    await call("devices:remove", { key: KEY, id: server.deviceId });
    await pairScreen();
    await onScreen("This phone was removed from Perry");
    assert.equal(await stored(), null);
    await p.shot("e6-removed");
    removed = server;
  });

  await step("reinstallValidatesTheStoredKey", async () => {
    // E9: a key left from before (iOS keeps Keychain items over a reinstall) is checked on the first launch, and
    // cleared when Perry no longer takes it.
    const old = removed!;
    await p.js(`localStorage.setItem("perry.server", ${JSON.stringify(JSON.stringify({ urls: [phoneApp.url], key: old.key, serverId: old.serverId, name: version.name, deviceId: old.deviceId }))}), true`);
    await p.send("Page.navigate", { url: phoneApp.url });
    await pairScreen();
    await onScreen("This phone was removed from Perry");
    assert.equal(await stored(), null);
  });

  await step("tailscaleOffSaysTurnItOn", async () => {
    // E5: only Tailscale addresses, none answering.
    await scan(link(await newCode(), [`https://${OFF_TSNET}`, DEAD_TAILNET]));
    await onScreen("Can't reach Perry over Tailscale. Turn on Tailscale on this phone.", 60);
    await p.shot("e5-tailscale-off");
    // Tailscale and the home network both failing: away from home, Tailscale is the way in.
    await scan(link(await newCode(), [`https://${OFF_TSNET}`, DEAD_TAILNET, deadLan]));
    await onScreen("Away from your home network? Turn on Tailscale on this phone.", 60);
  });

  await step("captivePortalInPlainWords", async () => {
    // E19: a Wi-Fi sign-in page in the way says so, rather than spinning.
    setMode("captive", captive);
    await scan(link(await newCode(), [captive.url]));
    await onScreen("sends", 30);
    assert.match(await p.text(), new RegExp(`This network sends ${LAN.replace(/\./g, "\\.")} to a sign-in page`));
    await p.shot("e19-captive");
    setMode("signin", captive);
    await scan(link(await newCode(), [captive.url]));
    await onScreen("answered, but not as Perry", 30);
  });

  await step("phoneNoUncaughtPageErrors", async () => {
    assert.deepEqual(p.pageErrors, []);
  });

  // --- The desktop app on another computer --------------------------------------------------------------------------
  if (room) {
    desktops = desktopApps(room, app, OUT);
    const fromDesktop = (list: Proxy[]) => list.flatMap((x) => x.seen.filter((s) => s.ua.includes("Electron")).map((s) => ({ ...s, proxy: x.name })));
    const desktopStream = (x: Proxy) => [...x.streams].some((s) => String(s.req.headers["user-agent"]).includes("Electron"));
    desktop = await desktops.launch([], { PERRY_HOME: laptop });
    const one = desktop;
    const text = () => one.page<string>(`document.body.innerText`);
    const submit = (addressText: string, codeText: string) => one.page(`document.getElementById("address").value = ${JSON.stringify(addressText)}; document.getElementById("code").value = ${JSON.stringify(codeText)}; document.getElementById("pairing").requestSubmit(), true`);
    const saved = () => JSON.parse(readFileSync(join(laptop, "desktop.json"), "utf8")) as { server?: string; servers?: string[]; key?: string; serverId?: string };

    await step("desktopCodeErrorsInWords", async () => {
      // E1, E2 on the desktop: Perry's own words for a wrong or used code.
      await until(() => one.page<boolean>(`(() => { for (const id of ["welcome-go", "pick-add", "start-go"]) document.getElementById(id)?.click(); return Boolean(document.getElementById("pairing")); })()`), "the desktop's pairing screen", 60);
      await submit(phoneApp.url, "WRNG-WRNG");
      await until(async () => (await text()).includes("That pairing code is wrong"), "the wrong code said", 30);
      const used = await newCode();
      assert.ok((await redeemDirect(used)).value?.key);
      await submit(phoneApp.url, used);
      await until(async () => (await text()).includes("expired or was already used"), "the used code said", 30);
    });

    await step("desktopPairsFromTheLinkInOrder", async () => {
      // E4, E10 on the desktop: the link Settings copies, pasted as the address. A dead address and another Perry
      // first; the code and the key go only to this one.
      const urls = [deadLan, other.url, phoneApp.url, alt.url];
      const from = Date.now();
      const fresh = await newCode();
      await submit(link(fresh, urls), fresh);
      await until(() => one.main<boolean>(`return d.status() === "connected";`), "the paired desktop connected", 90);
      const file = saved();
      assert.equal(file.server, phoneApp.url);
      assert.deepEqual(file.servers, urls);
      assert.equal(file.serverId, version.serverId);
      deviceKeys.add(file.key!);
      const toOther = fromDesktop([other]).filter((s) => s.at > from);
      assert.ok(toOther.length > 0 && toOther.every((s) => s.path === "/api/version" && !s.keyed), `sent to the other Perry: ${JSON.stringify(toOther.map((s) => s.path))}`);
      // E21: plain http on the LAN, said in the tray.
      await until(async () => (await one.titles()).includes("Not encrypted: local network (http)"), "the tray saying it is not encrypted", 20);
      return { server: file.server };
    });

    await step("desktopMovesToAnotherAddress", async () => {
      // E4: its address stops answering; it finds the same Perry at the next one and keeps that.
      setMode("down", phoneApp);
      dropStreams(phoneApp);
      await until(() => desktopStream(alt), "the desktop's stream over the other address", 90);
      assert.equal(saved().server, alt.url);
      await until(() => one.main<boolean>(`return d.status() === "connected";`), "connected again", 30);
      setMode("ok", phoneApp);
      return { now: saved().server };
    });

    await step("desktopHonoursRetryAfter", async () => {
      // E17 on the desktop.
      const from = Date.now();
      alt.retryAfter = 6;
      setMode("busy", alt);
      dropStreams(alt);
      await until(() => fromDesktop([alt]).filter((s) => s.at > from && s.path === "/api/backend/events").length >= 2, "two asks for the stream", 60);
      const asks = fromDesktop([alt]).filter((s) => s.at > from && s.path === "/api/backend/events");
      const turnedAway = asks.findIndex((s) => s.status === 429);
      assert.ok(turnedAway >= 0 && asks[turnedAway + 1], "no ask after the 429");
      const waited = (asks[turnedAway + 1]!.at - asks[turnedAway]!.at) / 1000;
      assert.ok(waited >= 5.9, `asked again after ${waited} s`);
      setMode("ok", alt);
      await until(() => desktopStream(alt), "the stream back", 60);
      return { waited };
    });

    await step("desktopSaysWhyItCantReach", async () => {
      // E5, E19 on the desktop: nothing answers; the screen says why, in words, not just "can't reach".
      // Every address it has stops answering; opened, the window looks again and says why.
      setMode("down", alt, phoneApp, other);
      dropStreams(alt, phoneApp);
      await one.close();
      await until(async () => (await one.state()) === null, "the window closed", 10);
      await one.click("Open Perry");
      await until(async () => (await text()).includes("Can't reach Perry"), "the can't-reach screen", 90);
      await until(async () => /Tailscale|Nothing answers|cannot be found/.test(await one.page<string>(`document.getElementById("error").innerText`)), "why, on the screen", 60);
      const why = await one.page<string>(`document.getElementById("error").innerText`);
      await one.shot("e5-desktop-why.png");
      setMode("ok", alt, phoneApp);
      setMode("impostor", other);
      return why;
    });
  } else check("desktopSkipped", true, `not on Linux, or PERRY_E2E_NO_DESKTOP=1 (${process.platform})`);

  await step("noKeyInLogs", async () => {
    // E11: neither the owner key nor any device key in Perry's logs, the desktop app's output, or the phone's console.
    const logs = [app.logs.server, app.logs.runner, desktops?.output() ?? "", p.consoleLog.join("\n")];
    for (const secret of [KEY, ...deviceKeys]) assert.ok(!logs.some((text) => text.includes(secret)), "a key in the logs");
    return { keysLookedFor: deviceKeys.size + 1 };
  });
} catch (error) {
  check("ranToTheEnd", false, String(error instanceof Error ? error.stack : error));
  if (phone) notes.failedAt = await phone.diagnose().catch(() => null);
} finally {
  notes.seen = proxies.map((x) => ({ proxy: x.name, requests: x.seen.slice(-80).map((s) => `${s.ua.includes("Electron") ? "desktop" : "phone"} ${s.status ?? "-"} ${s.path}${s.served ? ` ${s.served}` : ""}${s.ms !== undefined ? ` ${s.ms}ms` : ""}${s.keyed ? " (keyed)" : ""}`) }));
  await (desktop as DesktopApp | null)?.quit().catch(() => {});
  for (const child of desktops?.running ?? []) child.kill("SIGKILL");
  await (phone as Phone | null)?.close();
  for (const p of proxies) dropStreams(p);
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  for (const dir of [world, laptop]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const passed = await app.finish({ platform: process.platform });
  if (room) {
    for (const child of room.helpers.reverse()) child.kill("SIGTERM");
    await sleep(500);
    rmSync(room.room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  process.exit(passed ? 0 : 1);
}
