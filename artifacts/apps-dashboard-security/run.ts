/**
 * The phone's Dashboard tab and the apps' security against one throwaway Perry: the apps plan's E55–E58 and
 * E70–E78. See README.md for what runs and each check.
 *   bun artifacts/apps-dashboard-security/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, request as forward, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { perry, REPO, sleep } from "../engine-acp/harness";
import { openPhone, serveExport, webExport, type Phone } from "../mobile-chats/phone";
import { pageScript } from "../../mobile/src/dashboard/page";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "apps-dashboard-security"));
mkdirSync(OUT, { recursive: true });
// Exported first, unless PERRY_E2E_WEB names an export already made (E76 and E78 run in the app itself).
const WEB = resolve(webExport(REPO, join(OUT, "web")));

const app = await perry({
  name: "dashsec", outDir: OUT, engine: "grok", host: "127.0.0.1",
  // No runner: nothing here needs a reply, and the pages load without one.
  runnerEnv: () => ({}),
  env: {
    // Listed as reachable, so the pairing QR names addresses (E74) and the desktop pet's pairing is open (E58).
    PERRY_HOST: "0.0.0.0",
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    // Never Expo's real push service.
    PERRY_EXPO_PUSH_URL: "http://127.0.0.1:9",
  },
});
const { BASE, KEY, check, until, notes, rows } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
const REFUSAL = /^Not available on this device/;

/** A call as the phone or the dashboard makes it, through /api/backend/call: its status and answer. */
async function asClient(path: string, args: Record<string, unknown>, headers: Record<string, string> = {}) {
  const response = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ path, args }) });
  return { status: response.status, body: await response.json().catch(() => null) as { value?: unknown; error?: string } | null };
}
/** A paired device's own key (E78: a `dev_` key, never the owner's), and its row id. */
async function pair(kind: "phone" | "desktop", name: string): Promise<{ key: string; id: string }> {
  const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind });
  const { status, body } = await asClient("devices:redeem", { code, name, kind, platform: kind === "phone" ? "ios" : "linux", appVersion: "e2e", installId: `${name}-install` });
  const value = body?.value as { key?: string; device?: string } | undefined;
  assert.equal(status, 200, JSON.stringify(body));
  if (!value?.key?.startsWith("dev_") || value.key === KEY || !value.device) throw new Error(`not a device key: ${JSON.stringify(body)}`);
  return { key: value.key, id: value.device };
}
/** A dashboard session for a device's key, as the web view's page makes one: the cookie it sets. */
async function deviceSession(key: string): Promise<string> {
  const response = await fetch(`${BASE}/api/session`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ key }) });
  assert.equal(response.status, 200, await response.text());
  const cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("perry_session="));
  assert.ok(cookie && decodeURIComponent(cookie.split("=")[1]).startsWith("d1."), "not a device session");
  return cookie;
}
/** Whether the change stream lets this in: its status, the stream let go at once. */
async function events(headers: Record<string, string>) {
  const controller = new AbortController();
  const response = await fetch(`${BASE}/api/backend/events`, { headers, signal: controller.signal });
  controller.abort();
  return response.status;
}
/** The names server/devices.ts refuses a phone or desktop app, read from its source. */
function deviceDenied(): string[] {
  const source = readFileSync(join(REPO, "server", "devices.ts"), "utf8");
  const block = source.slice(source.indexOf("const DEVICE_DENIED"), source.indexOf("]);", source.indexOf("const DEVICE_DENIED")));
  return [...block.matchAll(/"([a-zA-Z]+:[a-zA-Z]+)"/g)].map((m) => m[1]);
}
/** Every public function (query, mutation, action) in convex/, as "module:name". */
function publicFunctions(): Set<string> {
  const found = new Set<string>();
  for (const module of readFileSync(join(REPO, "server", "modules.ts"), "utf8").matchAll(/"\.\.\/convex\/([\w]+)(?:\.ts)?"/g)) {
    let source = "";
    try { source = readFileSync(join(REPO, "convex", `${module[1]}.ts`), "utf8"); } catch { continue; }
    for (const fn of source.matchAll(/^export const (\w+) *= *(query|mutation|action)\(/gm)) found.add(`${module[1]}:${fn[1]}`);
  }
  return found;
}

let phone: Phone | null = null;
const visited: Record<string, { refusals: number; problems: string[] }> = {};
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); return true; }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    if (phone) { notes[`${name}:page`] = await phone.diagnose().catch(() => null); await phone.shot(`failed-${name}`).catch(() => {}); }
    return false;
  }
};

// The app's origin: its web export, Perry behind it. `oldPerry` makes it answer as a Perry from before /api/version (E76).
let oldPerry = false;
let notFound = { status: 404, type: "text/html", body: "" };
const PORT = Number(new URL(BASE).port);
const proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/api/")) { serveExport(WEB, url.pathname, res); return; }
  if (oldPerry && url.pathname === "/api/version") { res.writeHead(notFound.status, { "content-type": notFound.type }); res.end(notFound.body); return; }
  const onward = forward({ host: "127.0.0.1", port: PORT, path: req.url, method: req.method, headers: req.headers }, (answer) => { res.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(res); });
  onward.on("error", () => { try { res.writeHead(502); res.end(); } catch { res.destroy(); } });
  res.on("close", () => onward.destroy());
  req.pipe(onward);
});
await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
const ORIGIN = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  await call("dashboard:skipOnboarding", { key: KEY });
  // What an older Perry answers for /api/version: Next's own not-found page, as for any address it has no route for.
  const missing = await fetch(`${BASE}/api/no-such-route-${Date.now()}`);
  notFound = { status: missing.status, type: missing.headers.get("content-type") ?? "text/html", body: await missing.text() };

  await step("deniedListIsCurrent", async () => {
    // A renamed function would leave its old name here and its new one open to every phone: each must still exist.
    const denied = deviceDenied();
    const all = publicFunctions();
    assert.ok(denied.length >= 30, `read only ${denied.length} names from DEVICE_DENIED`);
    const gone = denied.filter((name) => !all.has(name));
    assert.deepEqual(gone, [], `DEVICE_DENIED names functions that no longer exist: ${gone.join(", ")}`);
    return { denied: denied.length, publicFunctions: all.size };
  });

  await step("qrHoldsNoOwnerKey", async () => {
    const start = await call<{ code: string; qr: string | null; qrImage?: string | null; urls: Array<{ url: string }> }>("devices:pairStart", { key: KEY, kind: "phone" });
    assert.ok(start.qr, "no QR");
    assert.ok(!JSON.stringify(start).includes(KEY), "the owner key in what pairStart returns (E74)");
    const link = new URL(start.qr.replace(/^perry:/, "http:"));
    assert.deepEqual([...new Set(link.searchParams.keys())].sort(), ["c", "n", "s", "u", "v"]);
    assert.equal(link.searchParams.get("c"), start.code.replace(/[^A-Z0-9]/gi, ""));
    await call("devices:cancelPairing", { key: KEY });
    return { params: [...new Set(link.searchParams.keys())], addresses: link.searchParams.getAll("u").length };
  });

  await step("codeGuessingIsLimited", async () => {
    // Nine wrong tries say wrong, the tenth closes the code, and then the right one no longer works.
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    const wrong = code.replace(/[A-Z0-9]/, (c) => (c === "A" ? "B" : "A"));
    const reasons: string[] = [];
    for (let i = 0; i < 10; i++) reasons.push(String(((await asClient("devices:redeem", { code: wrong, name: "guess", kind: "phone" })).body?.value as { reason?: string })?.reason));
    assert.deepEqual(reasons, [...Array(9).fill("wrong"), "closed"]);
    const after = (await asClient("devices:redeem", { code, name: "guess", kind: "phone" })).body?.value as { reason?: string; key?: string };
    assert.ok(!after?.key, "the right code still worked after 10 wrong tries (E73)");
    assert.equal(after?.reason, "expired");
    assert.equal(rows("petDevices").filter((d) => d.name === "guess").length, 0);
    // And the admission limits: a flood of guesses from one place is turned away before any function runs.
    let refused = 0;
    let sentCount = 0;
    while (!refused && sentCount < 4000) {
      const batch = await Promise.all(Array.from({ length: 48 }, () => fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "devices:redeem", args: { code: "AAAAAAAA", name: "flood", kind: "phone" } }) })
        .then(async (r) => { await r.arrayBuffer(); return [r.status, r.headers.get("x-perry-admission")] as const; })));
      sentCount += batch.length;
      refused += batch.filter(([status, admission]) => status === 429 && admission).length;
    }
    assert.ok(refused > 0, `no 429 from the admission limits after ${sentCount} guesses`);
    // The minute's budget is spent: the rest of the run waits for the next minute.
    await until(async () => (await asClient("devices:list", { key: KEY })).status === 200, "the admission limit to reopen", 75);
    return { tenTries: reasons, floodTurnedAwayAfter: sentCount, refused };
  });

  const phoneDevice = await pair("phone", "E2E iPhone");
  const desktopDevice = await pair("desktop", "E2E laptop");
  const chat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: chat, title: "A chat to open from the phone" });
  const project = await call<string>("projects:create", { key: KEY, name: "Phone project" });

  await step("deviceNeverReachesOwnerOnlyPlaces", async () => {
    const cookie = await deviceSession(phoneDevice.key);
    const desktopCookie = await deviceSession(desktopDevice.key);
    const refusedCalls: string[] = [];
    for (const name of deviceDenied()) {
      for (const [who, headers, key] of [["phone key", {}, phoneDevice.key], ["desktop session", { cookie: desktopCookie, origin: BASE }, "session"]] as const) {
        const { status, body } = await asClient(name, { key }, headers);
        assert.equal(status, 403, `${who} ${name}: ${status} ${JSON.stringify(body)}`);
        assert.match(String(body?.error), REFUSAL, `${who} ${name}`);
      }
      refusedCalls.push(name);
    }
    // /admin takes only the owner's key itself.
    for (const headers of [{ "x-perry-key": phoneDevice.key }, { cookie, origin: BASE }, { authorization: `Bearer ${phoneDevice.key}` }] as Array<Record<string, string>>) {
      const admin = await fetch(`${BASE}/api/backend/admin`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ path: "devices:list", args: {} }) });
      assert.equal(admin.status, 403);
    }
    // Key rotation: a device's session is told it is not for this device; the key is untouched.
    const rotate = await fetch(`${BASE}/api/session/rotate`, { method: "POST", headers: { cookie, origin: BASE } });
    assert.equal(rotate.status, 403);
    assert.match(String(((await rotate.json()) as { error?: string }).error), REFUSAL);
    const keyed = await fetch(`${BASE}/api/session/rotate`, { method: "POST", headers: { authorization: `Bearer ${phoneDevice.key}`, origin: BASE } });
    assert.equal(keyed.status, 401);
    assert.equal((await asClient("dashboard:getStatus", { key: KEY })).status, 200, "the owner key stopped working");
    // The owner's browser, with its saved logins.
    const browser = await fetch(`${BASE}/api/browser`, { method: "POST", headers: { "content-type": "application/json", cookie, origin: BASE }, body: JSON.stringify({ conversationId: chat, request: { action: "status" } }) });
    assert.equal(browser.status, 403);
    assert.match(String(((await browser.json()) as { error?: string }).error), REFUSAL);
    // A device's session is never the owner's: it is its device, with its kind.
    const session = await (await fetch(`${BASE}/api/session`, { headers: { cookie } })).json() as { unlocked: boolean; device?: { id: string; kind: string } };
    assert.deepEqual([session.unlocked, session.device?.id, session.device?.kind], [true, phoneDevice.id, "phone"]);
    // A desktop pet's key opens no dashboard at all.
    return { refused: refusedCalls.length, admin: 403, rotate: 403, browser: 403 };
  });

  await step("eventStreamNeedsAuth", async () => {
    const cookie = await deviceSession(phoneDevice.key);
    const seen = {
      nobody: await events({}),
      wrongKey: await events({ authorization: "Bearer dev_not-a-key" }),
      phoneKey: await events({ authorization: `Bearer ${phoneDevice.key}` }),
      phoneSession: await events({ cookie }),
      owner: await events({ authorization: `Bearer ${KEY}` }),
    };
    assert.deepEqual(seen, { nobody: 401, wrongKey: 401, phoneKey: 200, phoneSession: 200, owner: 200 });
    return seen;
  });

  phone = await openPhone({ origin: BASE, outDir: OUT, until });
  const p = phone;
  // What the dashboard asks of Perry, and how each call is answered: a refusal no one is shown is a broken state too.
  const answered: Array<{ path: string; status: number; page: string }> = [];
  const asked = new Map<string, string>();
  let here = "";
  await p.send("Network.enable");
  p.listeners.push((message) => {
    if (message.method === "Network.requestWillBeSent" && message.params.request.url.endsWith("/api/backend/call")) {
      try { asked.set(message.params.requestId, String(JSON.parse(message.params.request.postData ?? "{}").path)); } catch { /* no body to read: kept unnamed */ }
    }
    if (message.method === "Network.responseReceived" && message.params.response.url.startsWith(BASE + "/api/")) {
      const path = asked.get(message.params.requestId) ?? new URL(message.params.response.url).pathname;
      asked.delete(message.params.requestId);
      if (message.params.response.status >= 400) answered.push({ path, status: message.params.response.status, page: here });
    }
  });
  const toasts = () => p.js(`[...document.querySelectorAll('[data-sonner-toast]')].map(t => t.innerText.trim()).filter(Boolean)`) as Promise<string[]>;
  const dismissToasts = () => p.js(`document.querySelectorAll('[data-sonner-toast]').forEach(t => t.remove()), true`);
  const signIn = async (key: string, path = "/") => {
    await p.send("Page.navigate", { url: "about:blank" });
    await p.send("Page.navigate", { url: `${BASE}${path}#key=${encodeURIComponent(key)}` });
    await until(async () => (await p.js(`location.hash`)) === "" && (await p.text()).length > 100, "the dashboard, signed in", 60);
  };

  await step("signedInByTheFragmentAsThePhone", async () => {
    await signIn(phoneDevice.key);
    const href = await p.js(`location.href`) as string;
    assert.ok(!href.includes(phoneDevice.key) && !href.includes("#"), "the key left in the address (E55)");
    const history = await p.send("Page.getNavigationHistory") as { entries: Array<{ url: string }> };
    assert.ok(history.entries.every((e) => !e.url.includes(phoneDevice.key)), "the key in the history");
    const session = await p.js(`fetch("/api/session", { cache: "no-store" }).then(r => r.json())`) as { unlocked: boolean; device?: { kind: string } };
    assert.deepEqual([session.unlocked, session.device?.kind], [true, "phone"]);
    // The session is an HttpOnly cookie: no script on the page holds a key.
    assert.equal(await p.js(`document.cookie.includes("perry_session")`), false);
    const storage = await p.js(`JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])`) as string;
    assert.ok(!storage.includes(phoneDevice.key) && !storage.includes(KEY), "a key in the page's storage");
    await p.shot("1-signed-in-as-the-phone");
    return { history: history.entries.length };
  });

  await step("downloadsGoToTheShareSheet", async () => {
    // The browser half of E57: the script the native web view puts into the dashboard (mobile/src/dashboard/page.ts)
    // reads a download with the phone's session and hands it to the app, which opens the share sheet with it.
    const content = `a file for the share sheet ${Date.now()}`;
    const ticket = await call<string>("dashboard:generateUploadUrl", { key: KEY });
    const uploaded = await fetch(new URL(ticket, BASE), { method: "POST", headers: { "content-type": "text/plain" }, body: content });
    const { storageId } = await uploaded.json() as { storageId: string };
    const before = await p.js(`location.href`);
    await p.js(`(() => { window.__posted = []; window.ReactNativeWebView = { postMessage: (m) => window.__posted.push(m) }; return true; })()`);
    await p.js(pageScript("share-token"));
    await p.js(`(() => { const a = document.createElement("a"); a.href = "/api/backend/storage/${storageId}"; a.download = "notes.txt"; a.textContent = "Download"; a.id = "e2e-download"; document.body.append(a); a.click(); return true; })()`);
    await until(async () => (await p.js(`window.__posted.length`)) > 0, "the file handed to the app", 15);
    const [message] = (await p.js(`window.__posted`) as string[]).map((m) => JSON.parse(m) as { type: string; token: string; name: string; data: string; reason?: string });
    assert.equal(message.type, "perry-file", message.reason);
    assert.equal(message.token, "share-token");
    assert.equal(message.name, "notes.txt");
    assert.equal(Buffer.from(message.data, "base64").toString(), content);
    // The page stayed where it was: a web view cannot download, so nothing navigated.
    assert.equal(await p.js(`location.href`), before);
    return { name: message.name, bytes: content.length };
  });

  // E58: every dashboard page a phone or desktop app can reach, at phone width, looked at for raw refusals.
  const BAD = /answered 40[13]|\b403\b|Wrong dashboard key|wrong or missing dashboard key|Unlock Perry|Unlock again|This browser was signed out|This page couldn.t load|Perry could not complete this request|A desktop pet on another computer|Couldn.t update Perry/i;
  const pages = ["/", "/chat", `/chat/${chat}`, "/board", "/todos", "/work", "/brain", "/library", "/meetings", `/projects/${project}`, "/live", "/apps/connectors", "/apps/skills", "/welcome",
    ...["general", "engines", "usage", "computers", "devices", "access", "notifications", "telegram", "whatsapp", "desktop-pet", "people", "activity", "internet", "logins", "security"].map((s) => `/settings/${s}`)];
  await step("everyPageWithoutRawRefusals", async () => {
    const problems: string[] = [];
    for (const path of pages) {
      here = path;
      await dismissToasts();
      await p.send("Page.navigate", { url: `${BASE}${path}` });
      await until(async () => (await p.js(`document.readyState`)) === "complete" && (await p.text()).length > 40, `${path} to load`, 40);
      await sleep(2500);
      const text = await p.text();
      const found: string[] = [];
      const bad = text.match(BAD);
      if (bad) found.push(`on the page: "${bad[0]}"`);
      for (const toast of await toasts()) if (!REFUSAL.test(toast)) found.push(`toast: ${toast.slice(0, 160)}`);
      if (await p.js(`Boolean(document.querySelector("#dashboard-key"))`)) found.push("the owner's unlock form");
      for (const refusal of answered.filter((a) => a.page === path && !(a.status === 403 && /:/.test(a.path)))) found.push(`${refusal.status} for ${refusal.path}`);
      visited[path] = { refusals: answered.filter((a) => a.page === path).length, problems: found };
      if (found.length) { problems.push(`${path}: ${found.join("; ")}`); await p.shot(`page-${path.replace(/\W+/g, "-")}`); }
    }
    // A backend function a device may not call, asked in the background for something the page can do without
    // (a count, an optional panel), is refused quietly by design: what is checked above is that nothing visible
    // breaks and no raw refusal shows. Each one is listed here so a new one is seen in the result.
    const silent = answered.filter((a) => a.status === 403);
    notes.refusedWhileBrowsing = silent;
    assert.deepEqual(problems, []);
    return { pages: pages.length, refusedCalls: silent.map((a) => `${a.page} ${a.path}`) };
  });

  await step("ownerOnlyControlsSayNotAvailable", async () => {
    const said: Record<string, string> = {};
    const press = async (path: string, label: string) => {
      here = path;
      await dismissToasts();
      await p.send("Page.navigate", { url: `${BASE}${path}` });
      await until(() => p.js(`[...document.querySelectorAll("button")].some(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled)`), `"${label}" in ${path}`, 30);
      await p.js(`[...document.querySelectorAll("button")].find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled).click(), true`);
      await until(async () => (await toasts()).some((t) => REFUSAL.test(t)), `"Not available on this device" after ${label}`, 15);
      said[label] = (await toasts()).find((t) => REFUSAL.test(t))!;
    };
    await press("/settings/devices", "Pair a phone or computer");
    await p.shot("2-pair-refused");
    await press("/settings/computers", "Show a code for another computer");
    await press("/settings/desktop-pet", "Add a computer");
    // What is the owner's alone says so up front, with no button that fails.
    here = "/settings/security";
    await p.send("Page.navigate", { url: `${BASE}/settings/security` });
    await until(() => p.js(`Boolean(document.querySelector("[data-device-refused]"))`), "the Dashboard key section's note", 30);
    assert.match(await p.text(), /Not available on this device/);
    assert.equal(await p.js(`[...document.querySelectorAll("button")].some(b => /Rotate key|Sign out/.test(b.innerText))`), false, "Rotate key or Sign out offered to a phone");
    await p.shot("3-dashboard-key-on-the-phone");
    here = "/settings/general";
    await p.send("Page.navigate", { url: `${BASE}/settings/general` });
    await until(() => p.js(`Boolean(document.querySelector("[data-device-refused]"))`), "the Updates section's note", 30);
    assert.equal(await p.js(`[...document.querySelectorAll("button")].some(b => b.getAttribute("aria-label") === "Check for updates")`), false);
    assert.equal(await p.js(`Boolean(document.querySelector("[data-update-control]"))`), false, "the sidebar's update control on a phone");
    return said;
  });

  await step("signOutNeverShowsTheOwnerForm", async () => {
    here = "/";
    await p.send("Page.navigate", { url: `${BASE}/` });
    await until(async () => (await p.text()).length > 100, "the dashboard", 30);
    // Sign out from ⌘K (Ctrl+K here), as from the sidebar's menu.
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
    await until(() => p.js(`Boolean(document.querySelector('[role="dialog"] input'))`), "the command palette", 10);
    await p.send("Input.insertText", { text: "Sign out" });
    await sleep(300);
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await until(async () => (await p.text()).includes("Signed out on this device"), "signed out on this device", 15);
    assert.equal(await p.js(`Boolean(document.querySelector("#dashboard-key"))`), false, "the owner's unlock form on a phone (E78)");
    await p.shot("4-signed-out-on-the-phone");
    const session = await p.js(`fetch("/api/session", { cache: "no-store" }).then(r => r.json())`) as { unlocked: boolean };
    assert.equal(session.unlocked, false);
    // Reloading the tab in the app signs in again, with the phone's own key.
    await signIn(phoneDevice.key);
    assert.equal((await p.js(`fetch("/api/session", { cache: "no-store" }).then(r => r.json())`) as { unlocked: boolean }).unlocked, true);
  });

  await step("desktopAppSessionIsADevice", async () => {
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await signIn(desktopDevice.key, "/settings/devices");
    const session = await p.js(`fetch("/api/session", { cache: "no-store" }).then(r => r.json())`) as { device?: { kind: string } };
    assert.equal(session.device?.kind, "desktop");
    await until(async () => (await p.text()).includes("E2E iPhone"), "the paired devices listed", 30);
    assert.equal(await p.js(`Boolean(document.querySelector("[data-update-control]"))`), false, "the update control in a desktop app's dashboard");
    assert.doesNotMatch(await p.text(), BAD);
    await p.shot("5-desktop-app-dashboard");
    await p.send("Emulation.clearDeviceMetricsOverride");
    await signIn(phoneDevice.key);
  });

  await step("removedPhoneStopsAtOnce", async () => {
    const cookie = await deviceSession(phoneDevice.key);
    // A push token, and an open event stream on the phone's key.
    await asClient("push:register", { key: phoneDevice.key, token: "ExponentPushToken[dashsec-e2e]", platform: "ios" }).then(({ status, body }) => assert.equal(status, 200, JSON.stringify(body)));
    assert.equal(rows("pushTokens").filter((t) => t.device === phoneDevice.id).length, 1);
    const controller = new AbortController();
    const stream = await fetch(`${BASE}/api/backend/events`, { headers: { authorization: `Bearer ${phoneDevice.key}` }, signal: controller.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    const ended = (async () => { for (;;) { const { done } = await reader.read(); if (done) return Date.now(); } })().catch(() => Date.now());
    const removedAt = Date.now();
    await call("devices:remove", { key: KEY, id: phoneDevice.id });
    // At once: its push tokens (E72), its key and its session (E77).
    assert.equal(rows("pushTokens").filter((t) => t.device === phoneDevice.id).length, 0, "push tokens left (E72)");
    const keyed = await asClient("dashboard:listChats", { key: phoneDevice.key });
    assert.equal(keyed.status, 401);
    assert.match(String(keyed.body?.error), /This device was removed/);
    const sessioned = await asClient("dashboard:listChats", { key: "session" }, { cookie, origin: BASE });
    assert.equal(sessioned.status, 401);
    assert.equal(await events({ authorization: `Bearer ${phoneDevice.key}` }), 401);
    assert.equal(await events({ cookie }), 401);
    const session = await (await fetch(`${BASE}/api/session`, { headers: { cookie } })).json() as { unlocked: boolean; removed?: boolean };
    assert.deepEqual([session.unlocked, session.removed], [false, true]);
    // A stream already open is closed at its next look (every 15 seconds).
    const closedAt = await Promise.race([ended, sleep(25_000).then(() => 0)]);
    controller.abort();
    assert.ok(closedAt > 0, "the open event stream was not closed");
    // The phone's dashboard: reloaded, or opened with its old key, it says it was removed, never offers the owner's form.
    await p.send("Page.navigate", { url: `${BASE}/` });
    await until(async () => (await p.text()).includes("This device was removed from Perry"), "the removed notice on reload", 30);
    assert.equal(await p.js(`Boolean(document.querySelector("#dashboard-key"))`), false);
    // A fresh load, as the web view makes one: from the same page, a change of fragment alone would not reload it.
    await p.send("Page.navigate", { url: "about:blank" });
    await p.send("Page.navigate", { url: `${BASE}/#key=${encodeURIComponent(phoneDevice.key)}` });
    await until(async () => (await p.js(`location.hash`)) === "" && (await p.text()).includes("This device was removed from Perry"), "the removed notice from the old key", 30);
    assert.equal(await p.js(`Boolean(document.querySelector("#dashboard-key"))`), false);
    await p.shot("6-removed-phone-dashboard");
    // The desktop app stays paired.
    assert.equal((await asClient("dashboard:listChats", { key: desktopDevice.key })).status, 200);
    return { streamClosedAfterMs: closedAt - removedAt };
  });

  await step("olderPerryAsksToUpdatePerry", async () => {
    await p.send("Network.disable");
    await p.send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "all" });
    oldPerry = true;
    await p.send("Page.navigate", { url: ORIGIN });
    await until(() => p.visible('input[aria-label="Pairing code"]'), "the pair screen", 60);
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    await p.type('input[aria-label="Pairing code"]', code);
    await p.type(`input[aria-label="Perry's address"]`, ORIGIN);
    await p.tapText("Pair");
    await until(async () => (await p.text()).includes("Update Perry"), `"Update Perry" for a Perry without /api/version`, 30);
    const said = await p.text();
    assert.match(said, /find Updates in its Settings/);
    assert.doesNotMatch(said, /perry update/);
    await p.shot("7-update-perry");
    // Updated: the same screen's Try again pairs.
    oldPerry = false;
    await p.tapText("Try again");
    await until(() => p.visible('[aria-label="New chat"]'), "the chat list once Perry answers /api/version", 60);
    return { said: said.match(/Update Perry[^\n]*\n[^\n]*/)?.[0] };
  });

  await step("noOwnerKeyOnThePhone", async () => {
    const server = JSON.parse(await p.js(`localStorage.getItem("perry.server")`) as string) as { key: string };
    assert.ok(server.key.startsWith("dev_") && server.key !== KEY);
    const everything = await p.js(`(async () => {
      const dbs = indexedDB.databases ? await indexedDB.databases() : [];
      return JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie, dbs.map(d => d.name)]);
    })()`) as string;
    assert.ok(!everything.includes(KEY), "the owner key in the phone's storage (E78)");
    const cookies = (await p.send("Storage.getCookies")).cookies as Array<{ value: string }>;
    assert.ok(cookies.every((c) => !decodeURIComponent(c.value).includes(KEY)));
    return { stored: Object.keys(server) };
  });
} catch (error) {
  check("ranToTheEnd", false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
} finally {
  await phone?.close();
  proxy.closeAllConnections();
  proxy.close();
  notes.pages = visited;
  const passed = await app.finish();
  process.exit(passed ? 0 : 1);
}
