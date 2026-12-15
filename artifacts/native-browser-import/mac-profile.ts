/** macOS: Perry.app copy-out through LaunchServices, and saved passwords imported into Perry's own browser. Failure cases in README.md. */
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const zip = process.env.PERRY_E2E_ELECTRON_ZIP;
assert(zip && existsSync(zip), "Set PERRY_E2E_ELECTRON_ZIP to the Electron 44.9.1 macOS zip");
const engine = process.env.PERRY_BROWSER_PATH;
assert(engine && basename(engine) === "Google Chrome for Testing" && existsSync(engine), "Set PERRY_BROWSER_PATH to Google Chrome for Testing");
const dir = resolve("artifacts/native-browser-import"), root = realpathSync(mkdtempSync(join(tmpdir(), "perry-macprofile-")));
const chrome = join(root, "Chrome"), home = join(root, "home"), wrapper = join(root, "engine"), key = randomUUID();
// Throwaway keys only. Chromium's --use-mock-keychain derives its key from this fixed password.
const sourceKeychain = randomUUID(), password = `fake-password-${randomUUID()}`, secret = `fake-cookie-${randomUUID()}`;
const keychainFile = join(root, "keychain.json");
writeFileSync(keychainFile, JSON.stringify({ "Chrome Safe Storage": sourceKeychain, "Chromium Safe Storage": "mock_password" }));
writeFileSync(wrapper, '#!/bin/sh\nexec "$FIXTURE_ENGINE" --use-mock-keychain --disable-background-networking "$@"\n', { mode: 0o700 });
mkdirSync(home, { mode: 0o700 });
Object.assign(process.env, {
  FIXTURE_ENGINE: engine, PERRY_BROWSER_PATH: wrapper, PERRY_BROWSER_HEADED: "0",
  PERRY_HOME: home, PERRY_DB: join(home, "test.sqlite"), PERRY_PORT: "17945", DASHBOARD_KEY: key,
  PERRY_IMPORT_CHROME_ROOT: chrome, PERRY_IMPORT_KEYCHAIN_FIXTURE: keychainFile, PERRY_IMPORT_FORCE_COPY: "1",
});
delete process.env.PERRY_IMPORT_BRAVE_ROOT;
delete process.env.PERRY_DESKTOP_APP;

const checks: string[] = [];
function check(name: string, ok: unknown) { assert.ok(ok, name); checks.push(name); console.log("PASS", name); }
const wait = async (work: () => unknown, limit = 15_000) => { const until = Date.now() + limit; while (!await Promise.resolve().then(work).catch(() => false)) { if (Date.now() > until) throw Error("Fixture wait timed out"); await new Promise(done => setTimeout(done, 50)); } };
const macKey = (value: string) => pbkdf2Sync(value, "saltysalt", 1003, 16, "sha1");
const seal = (value: Buffer, with_: Buffer) => { const cipher = createCipheriv("aes-128-cbc", with_, Buffer.alloc(16, 32)); return Buffer.concat([Buffer.from("v10"), cipher.update(value), cipher.final()]); };
const open = (value: Uint8Array, with_: Buffer) => { const cipher = createDecipheriv("aes-128-cbc", with_, Buffer.alloc(16, 32)); return Buffer.concat([cipher.update(Buffer.from(value).subarray(3)), cipher.final()]); };

const site = createServer((req, res) => {
  if (req.url === "/account") res.end(`<title>Fixture account</title><h1>${req.headers.cookie?.includes(secret) ? "SIGNED IN" : "SIGNED OUT"}</h1>`);
  else res.end('<title>Fixture login</title><form action="/account" method="POST"><input name="username" id="username" autocomplete="username"><input name="password" id="password" type="password" autocomplete="current-password"><button>Sign in</button></form>');
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));
const url = `http://localhost:${(site.address() as { port: number }).port}`;

// A throwaway app bundle: Electron with the packaged entry and the real handler. main.js only records that it ran.
const apps = join(root, "apps"), marker = join(root, "main-loaded");
mkdirSync(apps);
execFileSync("/usr/bin/ditto", ["-x", "-k", zip, apps]);
const app = join(apps, "Perry Fixture.app");
renameSync(join(apps, "Electron.app"), app);
const bundle = join(app, "Contents", "Resources", "app");
mkdirSync(bundle);
writeFileSync(join(bundle, "package.json"), JSON.stringify({ name: "perry-fixture", type: "module", main: "packaged.js" }));
copyFileSync("pet/installer/entry.js", join(bundle, "packaged.js"));
for (const file of ["browser-copy.js", "compile-cache.js"]) copyFileSync(join("pet", file), join(bundle, file));
mkdirSync(join(bundle, "desktop"));
for (const file of ["server.js", "release.js", "version.js"]) copyFileSync(join("pet", "desktop", file), join(bundle, "desktop", file));
writeFileSync(join(bundle, "main.js"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "loaded");\nprocess.exit(3);\n`);
execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "ignore" });
// The same, as an installed app would be (not named Electron): it must ignore fixture folders from its environment.
const packaged = join(apps, "Perry Packaged.app");
execFileSync("/usr/bin/ditto", [app, packaged]);
renameSync(join(packaged, "Contents", "MacOS", "Electron"), join(packaged, "Contents", "MacOS", "Perry"));
execFileSync("/usr/bin/plutil", ["-replace", "CFBundleExecutable", "-string", "Perry", join(packaged, "Contents", "Info.plist")]);
execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", packaged], { stdio: "ignore" });

// The service's confirm route, on loopback, as Perry.app reaches it. Requests the service registered are confirmed once.
const { POST: copyCheck } = await import("../../server/browser-routes/copy-check");
let forgedHop: string | undefined;
const api = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
  // As Next's server does for every request (base-server.js): the socket's address, or a test's forged hop.
  headers.set("x-forwarded-for", forgedHop ?? req.socket.remoteAddress ?? "");
  const reply = await copyCheck(new Request(`http://127.0.0.1${req.url}`, { method: "POST", headers, body: Buffer.concat(chunks) }), req.socket.remoteAddress);
  res.statusCode = reply.status; res.end(await reply.text());
});
await new Promise<void>(done => api.listen(0, "127.0.0.1", done));
const apiPort = (api.address() as { port: number }).port;
process.env.PERRY_URL = `http://127.0.0.1:${apiPort}`;
const registry = (globalThis as { __perryCopyRequests?: Map<string, string> }).__perryCopyRequests!;
const run = promisify(execFile);

/** Drive the handler exactly as the service does: LaunchServices, a manifest, a confirmation, a result. */
async function request(bundlePath: string, items: unknown[], options: { prepare?: (destination: string) => void; register?: boolean; nonce?: string; base?: string; env?: string[] } = {}) {
  const base = options.base ?? join(home, "browser");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const destination = mkdtempSync(join(base, "import-copy-")), folder = mkdtempSync(join(base, "import-request-"));
  chmodSync(destination, 0o700); chmodSync(folder, 0o700);
  options.prepare?.(destination);
  const manifest = join(folder, "manifest.json"), nonce = options.nonce ?? randomBytes(32).toString("hex");
  const text = JSON.stringify({ version: 1, nonce, destination, items });
  writeFileSync(manifest, text, { mode: 0o600 });
  if (options.register !== false) registry.set(nonce, createHash("sha256").update(text).digest("hex"));
  await run("/usr/bin/open", ["-n", "-g", "-W", "--env", `PERRY_HOME=${home}`, "--env", `PERRY_IMPORT_CHROME_ROOT=${chrome}`, "--env", `PERRY_URL=${process.env.PERRY_URL}`, "--env", `DASHBOARD_KEY=${key}`, ...(options.env ?? []), "-a", bundlePath, "--args", "--perry-copy-browser-data", manifest], { timeout: 60_000 });
  registry.delete(nonce);
  const result = existsSync(join(folder, "result.json")) ? JSON.parse(readFileSync(join(folder, "result.json"), "utf8")) : null;
  const manifestGone = !existsSync(manifest);
  rmSync(folder, { recursive: true, force: true });
  return { result, destination, manifestGone, nonce, done: () => rmSync(destination, { recursive: true, force: true }) };
}

let runtime: any, chat = "", state: any, counts: any, passed = false, seed: ReturnType<typeof spawn> | undefined;
const web = await import("../../convex/lib/browser");
try {
  // 1. A source profile with Chromium's own schemas, then sealed with a throwaway "Chrome Safe Storage" key.
  seed = spawn(engine, [`--user-data-dir=${chrome}`, "--use-mock-keychain", "--remote-debugging-port=0", "--headless=new", "--no-first-run", "--disable-background-networking", "about:blank"], { stdio: "ignore" });
  await wait(() => existsSync(join(chrome, "DevToolsActivePort")));
  const port = Number(readFileSync(join(chrome, "DevToolsActivePort"), "utf8").split("\n")[0]);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(targets.find((target: any) => target.type === "page").webSocketDebuggerUrl);
  await new Promise(done => ws.addEventListener("open", done, { once: true }));
  let next = 0;
  const rpc = (method: string, params: object = {}) => new Promise<any>((done, fail) => {
    const id = ++next, timer = setTimeout(() => fail(Error("Fixture CDP timeout")), 10_000);
    const listen = (event: MessageEvent) => { const message = JSON.parse(String(event.data)); if (message.id === id) { clearTimeout(timer); ws.removeEventListener("message", listen); message.error ? fail(Error(message.error.message)) : done(message.result); } };
    ws.addEventListener("message", listen); ws.send(JSON.stringify({ id, method, params }));
  });
  await rpc("Network.setCookie", { url, name: "session", value: secret, httpOnly: true, expires: Date.now() / 1000 + 86400 });
  await rpc("Page.navigate", { url: `${url}/login` });
  await new Promise(done => setTimeout(done, 500));
  await rpc("Browser.close").catch(() => {});
  if (seed.exitCode === null) await once(seed, "exit");
  const local = JSON.parse(readFileSync(join(chrome, "Local State"), "utf8"));
  local.profile ??= {}; local.profile.info_cache = { Default: { name: "Disposable test profile" } };
  writeFileSync(join(chrome, "Local State"), JSON.stringify(local));
  // Headless keeps cookies in Default/Cookies; a desktop Chrome profile has them in Default/Network.
  if (!existsSync(join(chrome, "Default", "Network", "Cookies"))) {
    mkdirSync(join(chrome, "Default", "Network"), { recursive: true });
    renameSync(join(chrome, "Default", "Cookies"), join(chrome, "Default", "Network", "Cookies"));
    rmSync(join(chrome, "Default", "Cookies-journal"), { force: true });
  }
  const mock = macKey("mock_password"), source = macKey(sourceKeychain);
  const cookies = new DatabaseSync(join(chrome, "Default", "Network", "Cookies"));
  const row = cookies.prepare("SELECT rowid AS id, encrypted_value FROM cookies WHERE name='session'").get() as { id: number; encrypted_value: Uint8Array };
  const plainCookie = open(row.encrypted_value, mock);
  check("mock Keychain seals cookies with Chromium's fixed mock password", plainCookie.subarray(32).toString() === secret);
  cookies.prepare("UPDATE cookies SET encrypted_value=? WHERE rowid=?").run(seal(plainCookie, source), row.id);
  cookies.close();
  const logins = new DatabaseSync(join(chrome, "Default", "Login Data"));
  logins.prepare("INSERT INTO logins (origin_url,action_url,username_element,username_value,password_element,password_value,submit_element,signon_realm,date_created,blacklisted_by_user,scheme,password_type,times_used,display_name,icon_url,federation_url,skip_zero_click,generation_upload_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(`${url}/login`, `${url}/account`, "username", "fixture-user", "password", seal(Buffer.from(password), source), "", `${url}/`, 13_300_000_000_000_000, 0, 0, 0, 1, "", "", "", 0, 0);
  logins.close();
  const sourceLogins = readFileSync(join(chrome, "Default", "Login Data"));

  // 2. The handler, driven directly through LaunchServices.
  writeFileSync(join(root, "outside.txt"), "outside");
  mkdirSync(join(root, "outside-folder")); writeFileSync(join(root, "outside-folder", "x"), "x");
  symlinkSync(join(root, "outside.txt"), join(chrome, "Default", "linked-file"));
  symlinkSync(join(root, "outside-folder"), join(chrome, "linked-folder"));
  mkdirSync(join(chrome, "Default", "Extensions-fixture"));
  writeFileSync(join(chrome, "Default", "Extensions-fixture", "a.js"), "a");
  symlinkSync(join(root, "outside.txt"), join(chrome, "Default", "Extensions-fixture", "b.js"));
  const direct = await request(app, [
    { source: join(chrome, "Local State"), target: "0/Local State", kind: "file" },
    { source: join(root, "outside.txt"), target: "1", kind: "file" },
    { source: join(chrome, "Default", "linked-file"), target: "2", kind: "file" },
    { source: join(chrome, "linked-folder", "x"), target: "3", kind: "file" },
    { source: `${chrome}/Default/../Local State`, target: "4", kind: "file" },
    { source: join(chrome, "Local State"), target: "../escape", kind: "file" },
    { source: join(chrome, "Default", "Extensions-fixture"), target: "6", kind: "dir" },
    { source: join(chrome, "Default", "missing"), target: "7", kind: "file" },
  ]);
  const codes = direct.result?.items?.map((item: any) => item.ok ? "ok" : item.code);
  check("handler copies a browser file, one result per item, and deletes the manifest", codes?.[0] === "ok" && readFileSync(join(direct.destination, "0", "Local State"), "utf8").includes("Disposable test profile") && direct.manifestGone);
  check("outside-root path refused", codes[1] === "EOUTSIDE" && !existsSync(join(direct.destination, "1")));
  check("symlinked file refused", codes[2] === "ELINK" && !existsSync(join(direct.destination, "2")));
  check("symlinked folder on the way refused", codes[3] === "ELINK");
  check("unnormalized source and escaping target refused", codes[4] === "EINVAL" && codes[5] === "EINVAL" && !existsSync(join(home, "browser", "escape")));
  check("link inside a copied folder refused", codes[6] === "ELINK");
  check("missing file is ENOENT, not a denial", codes[7] === "ENOENT");
  check("main.js never ran: no lock, window or tray", !existsSync(marker));
  direct.done();
  const open0755 = await request(app, [{ source: join(chrome, "Local State"), target: "0", kind: "file" }], { prepare: destination => chmodSync(destination, 0o755) });
  const nonEmpty = await request(app, [{ source: join(chrome, "Local State"), target: "0", kind: "file" }], { prepare: destination => writeFileSync(join(destination, "planted"), "") });
  check("destination must be private and empty", open0755.result?.error === "invalid" && nonEmpty.result?.error === "invalid" && !existsSync(join(open0755.destination, "0")));
  open0755.done(); nonEmpty.done();
  const unconfirmed = await request(app, [{ source: join(chrome, "Local State"), target: "0", kind: "file" }], { register: false });
  check("a manifest Perry didn't write copies nothing", unconfirmed.result?.error === "unconfirmed" && !existsSync(join(unconfirmed.destination, "0")) && unconfirmed.manifestGone);
  unconfirmed.done();
  const replayed = await request(app, [{ source: join(chrome, "Local State"), target: "0", kind: "file" }], { register: false, nonce: direct.nonce });
  check("a confirmed nonce can't be replayed", replayed.result?.error === "unconfirmed" && !existsSync(join(replayed.destination, "0")));
  replayed.done();
  forgedHop = "203.0.113.7";
  const remoteHop = await request(app, [{ source: join(chrome, "Local State"), target: "0", kind: "file" }]);
  forgedHop = undefined;
  check("a request forwarded from another computer copies nothing", remoteHop.result?.error === "unconfirmed" && !existsSync(join(remoteHop.destination, "0")));
  remoteHop.done();
  // The installed app under a throwaway HOME: Perry's home, address and key come from there, never from its environment.
  const appHome = join(root, "apphome"), appPerry = join(appHome, ".perry"), appChrome = join(appHome, "Library", "Application Support", "Google", "Chrome");
  mkdirSync(join(appPerry, "browser"), { recursive: true, mode: 0o700 });
  writeFileSync(join(appPerry, "settings.env"), `PERRY_PORT=${apiPort}\nDASHBOARD_KEY=${key}\n`);
  mkdirSync(appChrome, { recursive: true });
  copyFileSync(join(chrome, "Local State"), join(appChrome, "Local State"));
  const installed = await request(packaged, [
    { source: join(appChrome, "Local State"), target: "0", kind: "file" },
    { source: join(chrome, "Local State"), target: "1", kind: "file" },
  ], { base: join(appPerry, "browser"), env: ["--env", `HOME=${appHome}`] });
  check("installed app copies from its real browser folders and ignores fixture folders and PERRY_HOME from its environment", installed.result?.items?.[0]?.ok === true && installed.result.items[1].code === "EOUTSIDE" && !existsSync(marker));
  installed.done();

  // 3. The service: discovery, counts and import all go through the app.
  const { backend } = await import("../../server/index");
  const { POST: control } = await import("../../server/browser-routes/control");
  runtime = backend();
  chat = await runtime.runMutation("dashboard:createChat", { key }) as string;
  const origin = "http://127.0.0.1:17945";
  const call = async (body: any) => {
    const text = JSON.stringify({ conversationId: chat, request: body });
    const response = await control(new Request(origin + "/api/browser", { method: "POST", headers: { origin, "x-perry-key": key, "x-perry-chat": chat, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text }), "127.0.0.1");
    const data = await response.json();
    if (!response.ok) throw Error(data.error);
    if (data.state?.identity) { state = data.state; counts = data.imported; }
    return data;
  };
  const missing = await call({ action: "nativeProfiles" });
  check("no Perry.app: install and Full Disk Access for Perry.app, never bun", missing.blocked[0] === "Google Chrome" && missing.blockedReason.includes("Install or open Perry.app") && !/\b(bun|node)\b/i.test(missing.blockedReason));
  process.env.PERRY_DESKTOP_APP = app;
  const listed = await call({ action: "nativeProfiles" });
  const profile = listed.profiles[0];
  check("profiles and counts come from Perry.app's copy", listed.blocked.length === 0 && profile?.label === "Disposable test profile" && profile.passwords === 1 && profile.cookies === 1 && profile.history >= 1 && listed.copies.passwords === true);
  chmodSync(join(chrome, "Local State"), 0);
  const deniedApp = await call({ action: "nativeProfiles" });
  chmodSync(join(chrome, "Local State"), 0o600);
  check("Perry.app denied: says Full Disk Access for Perry.app is off", deniedApp.blocked[0] === "Google Chrome" && deniedApp.blockedReason.startsWith("Full Disk Access for Perry.app is off"));
  state = await call({ action: "start", nativeWindow: false });
  await call({ action: "nativeImport", identity: state.identity, profileId: profile.id, choices: { bookmarks: false, cookies: true, passwords: true, history: true, extensions: false }, confirmed: true });
  check("passwords, cookies and history imported through the copy", counts.passwords === 1 && counts.cookies === 1 && counts.history >= 1);
  check("source profile unchanged", readFileSync(join(chrome, "Default", "Login Data")).equals(sourceLogins));
  check("no copies, manifests or results left behind", !readdirSync(join(home, "browser")).some(name => /^import-(copy|request)-/.test(name)) && !existsSync(marker));
  const owned = web.profileDirectory(chat);
  const target = new DatabaseSync(join(owned, "Default", "Login Data"), { readOnly: true });
  const stored = Buffer.from(target.prepare("SELECT password_value FROM logins WHERE username_value='fixture-user'").get()!.password_value as Uint8Array);
  target.close();
  check("stored encrypted with Perry's browser's key, not the source's", !stored.includes(Buffer.from(password)) && open(stored, mock).toString() === password);

  // 4. Perry's actual browser reads it: its password manager lists it (it drops rows it can't decrypt) and fills it.
  await call({ action: "start", nativeWindow: false });
  const listedByBrowser = await web.withOwnerBrowser(chat, async () => {
    await web.hostCommand("Page.navigate", { url: "chrome://password-manager/passwords" });
    await new Promise(done => setTimeout(done, 800));
    return await web.hostCommand("Runtime.evaluate", { expression: "new Promise(resolve => chrome.passwordsPrivate.getSavedPasswordList(entries => resolve(entries.map(entry => entry.username))))", awaitPromise: true, returnByValue: true });
  }) as any;
  check("Perry's browser lists the imported login", JSON.stringify(listedByBrowser.result.value) === JSON.stringify(["fixture-user"]));
  await web.withOwnerBrowser(chat, async () => {
    await web.hostCommand("Page.navigate", { url: `${url}/login` });
    await new Promise(done => setTimeout(done, 800));
    await web.hostCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: 30, y: 20, button: "left", clickCount: 1 });
    await web.hostCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: 30, y: 20, button: "left", clickCount: 1 });
  });
  let filled = false;
  await wait(async () => {
    const value = await web.withOwnerBrowser(chat, () => web.hostCommand("Runtime.evaluate", { expression: "[document.querySelector('#username').value, document.querySelector('#password').value]", returnByValue: true })) as any;
    return filled = value.result?.value?.[0] === "fixture-user" && value.result?.value?.[1] === password;
  }, 8000).catch(() => {});
  check("Perry's browser autofills the imported password", filled);
  await web.withOwnerBrowser(chat, async () => {
    const body = await web.hostCommand("Runtime.evaluate", { expression: "document.body" }) as any;
    await web.hostCommand("Runtime.callFunctionOn", { objectId: body.result.objectId, functionDeclaration: "function (text) { this.textContent = text; }", arguments: [{ value: password }] });
  });
  const redacted = await web.withOwnerBrowser(chat, () => web.snapshot());
  check("imported password is redacted from the agent's page text on macOS", !redacted.text.includes(password) && redacted.text.includes("[browser credential]"));
  await web.withOwnerBrowser(chat, () => web.hostCommand("Page.navigate", { url: `${url}/account` }));
  await new Promise(done => setTimeout(done, 500));
  const account = await web.withOwnerBrowser(chat, () => web.hostCommand("Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true })) as any;
  check("imported session cookie signs in", String(account.result.value).includes("SIGNED IN"));
  passed = true;
} finally {
  try {
    const child = chat ? web.browserControl(chat).current?.child : undefined;
    if (child) {
      await web.withBrowserView(chat, async () => {
        await web.hostCommand("Browser.close").catch(() => {});
        if (child.exitCode === null && !child.signalCode) await once(child, "exit", { signal: AbortSignal.timeout(8000) });
      });
      await web.withBrowserView(chat, async () => web.closeBrowser());
    }
  } catch (error) { passed = false; console.error("Could not close the fixture browser cleanly.", error); }
  if (seed && seed.exitCode === null) seed.kill();
  site.close(); api.close();
  if (runtime) { runtime.stop(); runtime.sql.close(); }
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(dir, "results"), { recursive: true });
  writeFileSync(join(dir, "results", "mac-profile.json"), JSON.stringify({ platform: process.platform, passed, ownerDataRead: false, checks }, null, 2));
}
process.exit(passed ? 0 : 1);
