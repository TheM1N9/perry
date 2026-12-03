// Issues #404 and #405, end to end. Failure inventory: README.md. Run `pnpm build` first.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { perry, REPO } from "../engine-acp/harness";

/**
 * A fresh production Perry on a spare port, a real Chrome and a real runner:
 * `perry open`'s link unlocks the dashboard and leaves the key nowhere a script
 * can read it; the page's CSP blocks an injected inline script while the
 * interactive-answer sandbox still runs; stored files need a session, the key,
 * a runner's token or an unexpired signature, and keep serving byte ranges;
 * sign-out and the unlock form work; Rotate key (only where this checkout has
 * no .env.local of its own, which it creates and removes) ends other sessions.
 */
const output = resolve(process.argv[2] ?? "node_modules/.cache/dashboard-session");
const app = await perry({ name: "dashboard-session", outDir: output, engine: "codex", runnerEnv: () => ({}),
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" } });
const { BASE, KEY, check, notes, call, until } = app;
// The signer reads the key from the environment, as the server does.
process.env.DASHBOARD_KEY = KEY;
const { signedStoragePath } = await import("../../server/storage-url");
const { sandboxDocument } = await import("../../lib/interactive-sandbox");

const envFile = join(REPO, ".env.local");
const rotate = !existsSync(envFile);
const runnerToken = `dashboard-session-runner-${Date.now()}`;
const runnerHome = mkdtempSync(join(tmpdir(), "perry-dashboard-session-runner-"));
let runner: ChildProcess | undefined;
let other: Server | undefined;
let browser: any;
let completed = false;
// 1x1 transparent PNG, for <img> loads.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

async function store(bytes: Buffer, type: string): Promise<string> {
  const upload = await call<string>("dashboard:generateUploadUrl", { key: KEY });
  const response = await fetch(BASE + upload, { method: "POST", headers: { "content-type": type }, body: new Uint8Array(bytes) });
  assert.equal(response.status, 200);
  return ((await response.json()) as { storageId: string }).storageId;
}

if (rotate) writeFileSync(envFile, `DASHBOARD_KEY=${KEY}\n`, { mode: 0o600, flag: "wx" });
app.start("server");
try {
  await until(() => fetch(`${BASE}/api/backend/http/health`).then(r => r.ok), "production server");
  await call("dashboard:skipOnboarding", { key: KEY });
  const audio = await store(Buffer.from("0123456789"), "audio/ogg");
  const image = await store(PNG, "image/png");
  const chat = await call<string>("dashboard:createChat", { key: KEY });
  const attachment = await call<string>("media:attachStored", { conversationId: chat, messageKey: "session-e2e", storageId: audio, fileName: "voice.ogg", contentType: "audio/ogg", size: 10 });
  const [forTurn] = await call<Array<{ url: string }>>("media:forTurn", { conversationId: chat, attachmentIds: [attachment] });

  // --- Stored files without a browser (#405) ---------------------------------------------
  const plain = (id: string) => `${BASE}/api/backend/storage/${id}`;
  const statusOf = async (url: string, headers: Record<string, string> = {}) => {
    const response = await fetch(url, { headers });
    await response.arrayBuffer();
    return { status: response.status, referrer: response.headers.get("referrer-policy") };
  };
  assert.match(audio, /^[0-9a-f]{32}$/);
  assert.match(forTurn.url, new RegExp(`^/api/backend/storage/${audio}\\?exp=\\d+&sig=[\\w-]{43}$`));
  const anonymous = await statusOf(plain(audio));
  const unknown = await statusOf(plain("0".repeat(32)));
  const signed = await statusOf(BASE + forTurn.url);
  const expired = await statusOf(BASE + signedStoragePath(audio, Date.now() - 2 * 60 * 60 * 1000));
  const signedRange = await fetch(BASE + forTurn.url, { headers: { range: "bytes=2-4" } });
  const rangeText = await signedRange.text();
  notes.storageWithoutBrowser = { anonymous, unknown, signed, expired, signedRange: { status: signedRange.status, contentRange: signedRange.headers.get("content-range"), body: rangeText } };
  assert.deepEqual([anonymous.status, unknown.status, signed.status, expired.status], [401, 401, 200, 401]);
  assert.ok([anonymous, unknown, signed, expired].every(item => item.referrer === "no-referrer"));
  assert.equal(signedRange.status, 206); assert.equal(rangeText, "234");
  check("storageIdAloneIs401AndSignedUrlWorksThenExpires", true);

  // --- The runner still connects, and reads stored files with its token --------------------
  await call("runner:createToken", { name: "session-e2e", token: runnerToken });
  runner = spawn(process.env.PERRY_BUN ?? "bun", [join(REPO, "runner", "index.ts"), "--url", BASE, "--token", runnerToken, "--dir", runnerHome, "--name", "session-e2e", "--policy", "ask"], {
    cwd: REPO, env: { ...process.env, PERRY_HOME: runnerHome, DASHBOARD_KEY: "", CODEX_HOME: join(runnerHome, "codex"), CLAUDE_CONFIG_DIR: join(runnerHome, "claude") }, stdio: "ignore", windowsHide: true,
  });
  await until(async () => (await app.computers()).some(computer => computer.name === "session-e2e" && computer.online), "the runner checking in", 90);
  const byRunner = await fetch(plain(audio), { headers: { authorization: `Bearer ${runnerToken}`, range: "bytes=0-1" } });
  assert.equal(byRunner.status, 206); assert.equal(await byRunner.text(), "01");
  check("runnerConnectsAndReadsStoredFilesWithItsToken", true);

  // --- The browser (#404) --------------------------------------------------------------------
  const { chromium } = await import(pathToFileURL(process.env.PERRY_E2E_PLAYWRIGHT ?? join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs")).href);
  const executablePath = process.env.PERRY_E2E_BROWSER;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: "chrome" }) });
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: Error) => pageErrors.push(String(error)));
  const session = () => page.evaluate(() => fetch("/api/session").then(r => r.json()).then((body: { unlocked: boolean }) => body.unlocked));

  const opened = await page.goto(`${BASE}/brain#key=${encodeURIComponent(KEY)}`);
  const csp = opened.headers()["content-security-policy"] ?? "";
  await until(() => session(), "the link's key exchanged for a session", 30);
  await page.locator("[data-sidebar=sidebar]").first().waitFor();
  await until(() => page.evaluate(() => window.location.hash === ""), "the key taken out of the address", 10);
  const exposure = await page.evaluate((key: string) => ({
    hash: window.location.hash,
    localStorage: Object.keys(localStorage).filter(name => localStorage.getItem(name)?.includes(key)),
    sessionStorage: Object.keys(sessionStorage).filter(name => sessionStorage.getItem(name)?.includes(key)),
    documentCookie: document.cookie,
    keyInDom: document.documentElement.outerHTML.includes(key),
    oldStorageKey: localStorage.getItem("perry.dashboard.key"),
  }), KEY);
  const cookies = await context.cookies(`${BASE}/api/`);
  const sessionCookie = cookies.find((cookie: { name: string }) => cookie.name === "perry_session");
  notes.exposure = { ...exposure, cookie: sessionCookie && { path: sessionCookie.path, httpOnly: sessionCookie.httpOnly, sameSite: sessionCookie.sameSite, secure: sessionCookie.secure, containsKey: sessionCookie.value.includes(KEY) } };
  assert.deepEqual({ ...exposure }, { hash: "", localStorage: [], sessionStorage: [], documentCookie: "", keyInDom: false, oldStorageKey: null });
  assert.ok(sessionCookie);
  assert.deepEqual([sessionCookie.path, sessionCookie.httpOnly, sessionCookie.sameSite, sessionCookie.secure, sessionCookie.value.includes(KEY)], ["/api", true, "Strict", false, false]);
  check("perryOpenLinkUnlocksInOneStepAndLeavesNoReadableKey", true);

  // The CSP: a nonce, strict-dynamic and no unsafe-inline for scripts; an injected inline handler doesn't run.
  notes.csp = csp;
  assert.match(csp, /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'(;|$)/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /frame-ancestors 'none'/);
  const injected = await page.evaluate(async () => {
    const violations: string[] = [];
    const listen = (event: SecurityPolicyViolationEvent) => violations.push(event.effectiveDirective);
    document.addEventListener("securitypolicyviolation", listen);
    const holder = document.createElement("div");
    holder.innerHTML = `<img src="data:," onerror="window.__perryInjected=1" alt="">`;
    document.body.append(holder);
    await new Promise(done => setTimeout(done, 500));
    holder.remove();
    document.removeEventListener("securitypolicyviolation", listen);
    return { ran: Boolean((window as { __perryInjected?: number }).__perryInjected), violations };
  });
  // Positive control: the same markup runs in a page without Perry's policy.
  const control = await context.newPage();
  await control.setContent(`<div id="holder"></div>`);
  const controlRan = await control.evaluate(async () => {
    document.getElementById("holder")!.innerHTML = `<img src="data:," onerror="window.__perryInjected=1" alt="">`;
    await new Promise(done => setTimeout(done, 500));
    return Boolean((window as { __perryInjected?: number }).__perryInjected);
  });
  await control.close();
  notes.injectedScript = { ...injected, controlRan };
  assert.equal(injected.ran, false); assert.ok(injected.violations.some((directive: string) => directive.startsWith("script-src")));
  assert.equal(controlRan, true);
  check("cspBlocksInjectedInlineScript", true);

  // The interactive-answer sandbox still runs under the page's policy; srcdoc with its own nonce (the old way) would not.
  const view = { kind: "sandbox" as const, html: "<p>static</p>", css: "", js: "function render(inputs){return '<b id=\"out\">'+inputs.x+'</b>'}" };
  const pageNonce = await page.evaluate(() => document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce ?? "");
  assert.ok(pageNonce);
  const identity = { id: "session-e2e", revision: 1, nonce: "e2eidentitynonce" };
  const renders = async (html: string, mode: "blob" | "srcdoc") => page.evaluate(async ({ html, mode, identity }: { html: string; mode: string; identity: { id: string; revision: number; nonce: string } }) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    let url = "";
    if (mode === "blob") frame.src = url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    else frame.srcdoc = html;
    const result = new Promise<boolean>(done => {
      const timer = setTimeout(() => { window.removeEventListener("message", listen); done(false); }, 4000);
      function listen(event: MessageEvent) {
        if (event.source !== frame.contentWindow || event.data?.nonce !== identity.nonce) return;
        if (event.data.type === "perry:mounted") frame.contentWindow!.postMessage({ ...identity, type: "perry:state", values: { x: 7 } }, "*");
        if (event.data.type === "perry:ready") { clearTimeout(timer); window.removeEventListener("message", listen); done(true); }
      }
      window.addEventListener("message", listen);
    });
    document.body.append(frame);
    const ready = await result;
    frame.remove();
    if (url) URL.revokeObjectURL(url);
    return ready;
  }, { html, mode, identity });
  const sandboxReady = await renders(sandboxDocument(view, identity, BASE, pageNonce), "blob");
  const oldWayReady = await renders(sandboxDocument(view, identity, BASE), "srcdoc");
  notes.sandbox = { sandboxReady, oldWayReady };
  assert.equal(sandboxReady, true); assert.equal(oldWayReady, false);
  check("interactiveSandboxRunsUnderPageCsp", true);

  // Calls, stored files and byte ranges through the session; refused from another port of the same host.
  const inPage = await page.evaluate(async ({ audio, image }: { audio: string; image: string }) => {
    const callStatus = (await fetch("/api/backend/call", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "dashboard:listChats", args: { key: "session" } }) })).status;
    const range = await fetch(`/api/backend/storage/${audio}`, { headers: { range: "bytes=2-4" } });
    const img = await new Promise<boolean>(done => { const el = new Image(); el.onload = () => done(true); el.onerror = () => done(false); el.src = `/api/backend/storage/${image}`; });
    return { callStatus, rangeStatus: range.status, rangeBody: await range.text(), imageLoads: img };
  }, { audio, image });
  other = createServer((_request, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end("<!doctype html><title>other port</title>"); });
  await new Promise<void>(done => other!.listen(0, "127.0.0.1", () => done()));
  const otherPage = await context.newPage();
  await otherPage.goto(`http://127.0.0.1:${(other.address() as { port: number }).port}/`);
  const fromOtherPort = await otherPage.evaluate(async ({ base, image }: { base: string; image: string }) => {
    const img = await new Promise<boolean>(done => { const el = new Image(); el.onload = () => done(true); el.onerror = () => done(false); el.src = `${base}/api/backend/storage/${image}`; });
    let callStatus: number | string;
    try { callStatus = (await fetch(`${base}/api/backend/call`, { method: "POST", credentials: "include", headers: { "content-type": "text/plain" }, body: JSON.stringify({ path: "dashboard:listChats", args: { key: "session" } }) })).status; }
    catch { callStatus = "unreadable (CORS)"; }
    return { imageLoads: img, callStatus };
  }, { base: BASE, image });
  await otherPage.close();
  notes.throughSession = { inPage, fromOtherPort };
  assert.deepEqual(inPage, { callStatus: 200, rangeStatus: 206, rangeBody: "234", imageLoads: true });
  assert.equal(fromOtherPort.imageLoads, false);
  check("sessionOpensCallsFilesAndRangesOnlyFromTheDashboardOrigin", true);

  // An older dashboard's key in localStorage is moved to a session and removed.
  const migrated = await browser.newContext();
  const legacy = await migrated.newPage();
  await legacy.goto(`${BASE}/api/backend/http/health`);
  await legacy.evaluate((key: string) => localStorage.setItem("perry.dashboard.key", key), KEY);
  await legacy.goto(`${BASE}/brain`);
  await legacy.locator("[data-sidebar=sidebar]").first().waitFor();
  const afterMigration = await legacy.evaluate(async () => ({ stored: localStorage.getItem("perry.dashboard.key"), unlocked: (await (await fetch("/api/session")).json()).unlocked }));
  notes.migration = afterMigration;
  assert.deepEqual(afterMigration, { stored: null, unlocked: true });
  check("storedKeyMigratesToSessionAndIsDeleted", true);

  // Sign out from Settings, then unlock with the form.
  await page.goto(`${BASE}/settings/security`);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("heading", { name: "Unlock Perry", exact: true }).waitFor();
  const afterSignOut = { unlocked: await session(), cookie: (await context.cookies(`${BASE}/api/`)).some((cookie: { name: string }) => cookie.name === "perry_session"),
    call: await page.evaluate(() => fetch("/api/backend/call", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "dashboard:listChats", args: { key: "session" } }) }).then(r => r.status)),
    // Loaded (and cached) while signed in; the browser's cache must not hand it back now.
    cachedFile: await page.evaluate((image: string) => fetch(`/api/backend/storage/${image}`).then(r => r.status), image) };
  await page.getByLabel("Dashboard key", { exact: true }).fill("not-the-key");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByText("That key doesn't match this Perry. Copy it again and try once more.", { exact: true }).waitFor();
  await page.getByLabel("Dashboard key", { exact: true }).fill(KEY);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.locator("[data-sidebar=sidebar]").first().waitFor();
  notes.signOut = { ...afterSignOut, unlockedAgain: await session() };
  assert.deepEqual(notes.signOut, { unlocked: false, cookie: false, call: 401, cachedFile: 401, unlockedAgain: true });
  check("signOutAndUnlockFormWork", true);

  // Rotate key: this browser stays in, the other is signed out, the new key in .env.local works and the old doesn't.
  if (rotate) {
    await page.goto(`${BASE}/settings/security`);
    await page.getByRole("button", { name: "Rotate key", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Rotate key", exact: true }).click();
    await page.getByText("New dashboard key saved. Other browsers are signed out.").waitFor();
    const newKey = /^DASHBOARD_KEY=(.+)$/m.exec(readFileSync(envFile, "utf8"))?.[1];
    assert.ok(newKey && newKey !== KEY && newKey.length >= 32);
    const admin = async (key: string) => (await fetch(`${BASE}/api/backend/admin`, { method: "POST", headers: { "content-type": "application/json", "x-perry-key": key }, body: JSON.stringify({ path: "dashboard:getStatus", args: { key } }) })).status;
    const rotated = {
      thisBrowser: await session(), otherBrowser: await legacy.evaluate(async () => (await (await fetch("/api/session")).json()).unlocked),
      oldKey: await admin(KEY), newKey: await admin(newKey!), oldSignedUrl: (await statusOf(BASE + forTurn.url)).status,
      runnerStillOnline: (await (await fetch(`${BASE}/api/backend/admin`, { method: "POST", headers: { "content-type": "application/json", "x-perry-key": newKey! }, body: JSON.stringify({ path: "engines:list", args: { key: newKey } }) })).json() as { value: Array<{ name: string; online: boolean }> }).value.some(computer => computer.name === "session-e2e" && computer.online),
    };
    notes.rotation = rotated;
    assert.deepEqual(rotated, { thisBrowser: true, otherBrowser: false, oldKey: 403, newKey: 200, oldSignedUrl: 401, runnerStillOnline: true });
    check("rotateKeyUpdatesEnvFileAndEndsOtherSessions", true);
  } else notes.rotation = "skipped: this checkout has its own .env.local, which this check never touches";
  await migrated.close();

  notes.pageErrors = pageErrors;
  assert.deepEqual(pageErrors, []);
  completed = true;
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error));
} finally {
  await browser?.close().catch(() => {});
  other?.close();
  if (runner?.pid && runner.exitCode === null) runner.kill("SIGTERM");
  if (rotate) rmSync(envFile, { force: true });
  notes.envFileRemoved = rotate ? !existsSync(envFile) : "not created";
  const passed = await app.finish({ completed });
  rmSync(runnerHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  process.exitCode = passed && completed ? 0 : 1;
}
