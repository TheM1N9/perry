/** Headless macOS fixture. Failure cases and repeat instructions in README.md. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { once } from "node:events";

const electronArchive = process.env.PERRY_E2E_ELECTRON_ZIP;
assert(electronArchive && existsSync(electronArchive), "Set PERRY_E2E_ELECTRON_ZIP to the Electron 44.9.1 macOS zip");
const engine = process.env.PERRY_BROWSER_PATH;
assert(engine && basename(engine) === "Google Chrome for Testing" && existsSync(engine), "Set PERRY_BROWSER_PATH to Google Chrome for Testing");
const { chromium } = await import(pathToFileURL(process.env.PERRY_E2E_PLAYWRIGHT ?? join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs")).href);
const dir = resolve("artifacts/native-browser-import"), root = realpathSync(mkdtempSync(join(tmpdir(), "perry-pages-")));
const chrome = join(root, "Chrome"), brave = join(root, "Brave"), home = join(root, "home");
const wrapper = join(root, "engine"), key = randomUUID();
writeFileSync(wrapper, '#!/bin/sh\nexec "$FIXTURE_ENGINE" --use-mock-keychain --disable-background-networking "$@"\n', { mode: 0o700 });
Object.assign(process.env, {
  FIXTURE_ENGINE: engine, PERRY_BROWSER_PATH: wrapper, PERRY_BROWSER_HEADED: "0",
  PERRY_HOME: home, PERRY_DB: join(home, "test.sqlite"), PERRY_PORT: "17943", DASHBOARD_KEY: key,
  PERRY_IMPORT_CHROME_ROOT: chrome, PERRY_IMPORT_BRAVE_ROOT: brave,
});
const checks: string[] = [];
function check(name: string, ok: unknown) {
  assert.ok(ok, name);
  checks.push(name);
  console.log("PASS", name);
}
const { backend } = await import("../../server/index");
const { POST: control } = await import("../../server/browser-routes/control");
const { POST: file } = await import("../../server/browser-routes/import-file");
const web = await import("../../convex/lib/browser");
const runtime = backend();
const chat = await runtime.runMutation("dashboard:createChat", { key }) as string;
const origin = "http://127.0.0.1:17943";
async function route(request: any, peer = "127.0.0.1", token: string = key) {
  const upload = request.action === "importFile";
  const body = JSON.stringify(upload ? request : { conversationId: chat, request });
  return (upload ? file : control)(new Request(origin + "/api/browser" + (upload ? "/import-file" : ""), {
    method: "POST", headers: { origin, "x-perry-key": token, "x-perry-chat": chat, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }, body,
  }), peer);
}
let state: any, counts: any;
async function call(request: any) {
  const response = await route(request);
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  if (data.state?.identity) { state = data.state; counts = data.imported; }
  return data;
}
async function close() {
  const child = web.browserControl(chat).current?.child;
  if (!child) return;
  await web.withBrowserView(chat, async () => {
    await web.hostCommand("Browser.close").catch(() => {});
    if (child.exitCode === null && !child.signalCode) await once(child, "exit", { signal: AbortSignal.timeout(8000) });
  });
  await web.withBrowserView(chat, async () => web.closeBrowser());
}
let ui: any, passed = false;
try {
  for (const folder of [chrome, brave]) {
    mkdirSync(join(folder, "Default"), { recursive: true });
    writeFileSync(join(folder, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: basename(folder) } } } }));
    writeFileSync(join(folder, "Default", "Bookmarks"), JSON.stringify({ version: 1, roots: { bookmark_bar: { type: "folder", children: [
      { name: "Folder", type: "folder", children: [{ type: "url", url: "https://example.invalid/", name: basename(folder) }] },
      { type: "url", url: "javascript:void(0)", name: "Not a web link" },
    ] } } }));
  }
  const chromeState = join(chrome, "Local State"), braveFile = join(brave, "Default", "Bookmarks");
  const original = readFileSync(braveFile);
  chmodSync(chromeState, 0);
  const partial = await call({ action: "nativeProfiles" });
  check("permission denial leaves Brave available", partial.blocked[0] === "Google Chrome" && partial.profiles.length === 1 && partial.profiles[0].bookmarks === 1);
  const bundle = join(root, "dialog.js");
  execFileSync("pnpm", ["exec", "bun", "build", join(dir, "dialog-fixture.tsx"), "--target=browser", "--format=iife", "--outfile", bundle]);
  ui = await chromium.launch({ executablePath: engine, headless: true, args: ["--use-mock-keychain", "--disable-background-networking"] });
  const page = await ui.newPage();
  page.setDefaultTimeout(12000);
  await page.route("**/*", (request: any) => request.abort());
  await page.exposeFunction("ownerRequest", call);
  await page.addStyleTag({ content: '[role=dialog]{position:relative;z-index:50}[role=switch]{display:inline-block;width:40px;height:24px}' });
  await page.addScriptTag({ path: bundle });
  const open = () => page.evaluate(() => window.openImport());
  const dialog = page.getByRole("dialog");
  await open();
  await dialog.getByText(/Perry couldn’t read/).waitFor();
  check("service denial explains app access and fallback", (await dialog.innerText()).includes("Perry.app") && await dialog.getByRole("button", { name: "Use an exported file" }).isVisible());
  const choices = { bookmarks: true, cookies: false, passwords: false, history: false, extensions: false };
  state = await call({ action: "start", nativeWindow: false });
  const native = { action: "nativeImport", identity: state.identity, choices, confirmed: true, profileId: partial.profiles[0].id };
  symlinkSync("fixture-123", join(brave, "SingletonLock"));
  check("locked profile refused", (await (await route(native)).json()).error.startsWith("Quit Brave"));
  rmSync(join(brave, "SingletonLock"));
  symlinkSync(`${hostname()}-2147483647`, join(brave, "SingletonLock"));
  await dialog.getByRole("switch", { name: "Bookmarks" }).click();
  await dialog.getByRole("button", { name: "Import 1 item" }).click();
  await dialog.waitFor({ state: "hidden" });
  check("stale local lock allows selected native bookmarks only", counts.bookmarks === 1 && !counts.history && state.private && state.state === "paused");
  check("source unchanged", original.equals(readFileSync(braveFile)));
  const owned = web.profileDirectory(chat), bookmarks = join(owned, "Default", "Bookmarks");
  check("nested Brave folder preserved", JSON.parse(readFileSync(bookmarks, "utf8")).roots.bookmark_bar.children[0].children[0].name === "Brave");
  chmodSync(chromeState, 0o600);
  const listing = await call({ action: "nativeProfiles" });
  check("fixture discovery confined to Chrome and Brave", listing.profiles.length === 2 && listing.profiles[0].bookmarks === 1);
  const testFile = { action: "importFile", identity: state.identity, confirmed: true, data: { kind: "bookmarks", items: [{ url: "https://example.invalid", title: "Link", folders: [] }] } };
  check("wrong key and remote requests denied", (await route(testFile, undefined, "wrong")).status === 401 && !(await route(testFile, "192.0.2.1")).ok);
  check("consent and current identity required", !(await route({ ...testFile, confirmed: false })).ok && !(await route({ ...testFile, identity: native.identity })).ok);
  check("executable URL rejected", !(await route({ ...testFile, data: { kind: "bookmarks", items: [{ url: "javascript:void(0)", folders: [] }] } })).ok);
  chmodSync(chromeState, 0); chmodSync(join(brave, "Local State"), 0);
  // Run the desktop reader inside the same Electron version Perry packages.
  // There is no installed Perry, OS input, window, real Keychain or personal profile.
  const desktop = join(root, "desktop"), electron = join(root, "electron");
  mkdirSync(desktop);
  execFileSync("/usr/bin/ditto", ["-x", "-k", electronArchive, electron]);
  execFileSync(join(electron, "Electron.app", "Contents", "MacOS", "Electron"), [
    "--headless", "--use-mock-keychain", "--disable-background-networking", "--no-first-run",
    `--user-data-dir=${join(desktop, "electron-data")}`, join(dir, "desktop-fixture.mjs"),
  ], { env: { PATH: "/usr/bin:/bin", HOME: desktop, CFFIXED_USER_HOME: desktop, PERRY_HOME: desktop, PERRY_PAGES_FIXTURE: desktop, PERRY_PORT: "17944", TMPDIR: root }, timeout: 30000 });
  const selections = JSON.parse(readFileSync(join(desktop, "selections.json"), "utf8"));
  check("Electron desktop reader rejects outside files, links, open sources and pending writes", selections.electron === "44.9.1");
  let selection: unknown = null;
  await page.exposeFunction("chooseBrowserPages", () => selection);
  const choose = async (name: string, data: unknown, category: string) => {
    selection = data;
    await open();
    await dialog.getByRole("button", { name, exact: true }).click();
    await dialog.getByText(`From ${name} ·`, { exact: false }).waitFor();
    await dialog.getByRole("button", { name: "Import " + category }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  await choose("Google Chrome", selections.chromium, "bookmarks");
  check("desktop Chrome bookmarks with service access denied", counts.bookmarks === 1 && readFileSync(bookmarks, "utf8").includes("Chrome test"));
  await choose("Brave", selections.braveVisits, "history");
  check("desktop Brave history with service access denied", counts.history === 1);
  await choose("Safari", selections.apple, "bookmarks");
  check("Safari binary plist favorites", counts.bookmarks === 1 && JSON.parse(readFileSync(bookmarks, "utf8")).roots.bookmark_bar.children[0].name === "Pears & apples");
  await choose("Safari", selections.safariVisits, "history");
  check("Safari history database", counts.history === 1);
  const upload = async (name: string, text: string, label: string) => {
    await open();
    await dialog.locator('input[type=file]').setInputFiles({ name, mimeType: name.endsWith("html") ? "text/html" : "application/json", buffer: Buffer.from(text) });
    await dialog.getByRole("button", { name: label }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  await upload("Folders.html", '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3>Work</H3><DD>Described folder<DL><p><DT><A HREF="https://a.invalid/">A</A></DL><DT><H3>Work</H3><DL><p><DT><A HREF="https://b.invalid/">B</A></DL></DL>', "Import bookmarks");
  const other = JSON.parse(readFileSync(bookmarks, "utf8")).roots.other.children;
  check("described folder kept and same-named sibling folders stay apart", counts.bookmarks === 2 && other.length === 2 && other.every((item: any) => item.name === "Work" && item.children.length === 1) && other[0].children[0].url !== other[1].children[0].url);
  await upload("Bookmarks.html", '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Toolbar</H3><DL><p><DT><H3>Favorites</H3><DL><p><DT><A HREF="https://safari.invalid/">A &amp; B</A><DT><A HREF="file:///private">Ignore</A></DL></DL></DL>', "Import bookmarks");
  check("HTML import works with all profiles denied", counts.bookmarks === 1 && readFileSync(bookmarks, "utf8").includes("A & B"));
  const time = Date.now() * 1000 - 60_000_000;
  await upload("History.json", JSON.stringify({ history: [time, time - 1000].map(time_usec => ({ title: time_usec === time ? undefined : "Safari fixture", url: "https://history.invalid/", time_usec })) }), "Import history");
  check("Safari history counts distinct pages", counts.history === 1 && counts.bookmarks === 0);
  await close();
  const db = new DatabaseSync(join(owned, "Default", "History"), { readOnly: true });
  try {
    const visits = db.prepare("SELECT count(*) n, max(visit_time) t, urls.title FROM visits JOIN urls ON visits.url=urls.id WHERE urls.url='https://history.invalid/'");
    visits.setReadBigInts(true);
    const row = visits.get();
    check("visits and epoch survive Chromium restart", row?.n === 2n && row.title === "Safari fixture" && row.t === BigInt(time) + 11644473600000000n);
  } finally { db.close(); }
  const recovery = mkdtempSync(join(dirname(owned), "native-import-"));
  mkdirSync(join(recovery, "old", "Default"), { recursive: true });
  renameSync(bookmarks, join(recovery, "old", "Default", "Bookmarks"));
  writeFileSync(bookmarks, "interrupted");
  writeFileSync(join(owned, "perry-native-import.json"), JSON.stringify({ stage: basename(recovery), changes: [{ file: "Default/Bookmarks", hadOld: true }] }));
  await call({ action: "start", nativeWindow: false });
  const restored = JSON.parse(readFileSync(bookmarks, "utf8"));
  check("interrupted bookmark replacement restored on launch", !existsSync(recovery) && restored.roots.bookmark_bar.children[0].name === "Favorites");
  await web.withOwnerBrowser(chat, async () => {
    await web.hostCommand("Page.navigate", { url: "chrome://bookmarks/" });
    const until = Date.now() + 5000;
    let visible = false;
    while (!visible && Date.now() < until) {
      await new Promise(done => setTimeout(done, 80));
      const result = await web.hostCommand("Runtime.evaluate", {
        expression: 'chrome.bookmarks.getTree().then(tree => tree[0].children[0].children[0].children[0].url === "https://safari.invalid/")',
        awaitPromise: true, returnByValue: true,
      }).catch(() => null) as any;
      visible = result?.result?.value === true;
    }
    check("Chromium loads the replacement tree after recovery", visible);
  });
  passed = true;
} finally {
  const cleanup = await Promise.allSettled([ui?.close(), close()]);
  if (cleanup.some(result => result.status === "rejected")) {
    passed = false;
    console.error("Could not close both fixture browsers cleanly.");
  }
  runtime.stop(); runtime.sql.close();
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(dir, "results"), { recursive: true });
  writeFileSync(join(dir, "results", "pages.json"), JSON.stringify({ platform: process.platform, passed, checks }, null, 2));
}
// The backend's process-wide workers can outlive a stopped fixture runtime.
process.exit(passed ? 0 : 1);
