import { execFile } from "node:child_process";
import { createHash, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { backup, DatabaseSync, type SQLInputValue } from "node:sqlite";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync, cpSync, readdirSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { hostname } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import * as browser from "../convex/lib/browser";
import { HOME } from "../runner/home";
import { browserKeychain, clearImportKeys, importKeys, macKeys, type ImportKeys } from "./browser-import-native";
import { cookieFile, countRows, importCapabilities, profilesIn, sourceProfiles, type SourceProfile } from "./browser-import-sources";
import { copyThroughApp, fixtureCopy, type CopyItem, type CopyResult } from "./browser-import-copy";
import type { BrowserIdentity, NativeImportChoices } from "../lib/browser-protocol";
import { chromiumBookmarks, exportedBookmarks, replaceHistory, writeBookmarks } from "./browser-import-pages";
import type { BrowserExport } from "../lib/browser-export";

const exec = promisify(execFile);
function noLinks(path: string) {
  for (let current = resolve(path); current; current = dirname(current) === current ? "" : dirname(current)) {
    if (lstatSync(current).isSymbolicLink()) throw new Error("The import source contains a filesystem link.");
  }
}
const db = (file: string) => { noLinks(file); const value = new DatabaseSync(file, { readOnly: true }); value.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;"); return value; };
export async function nativeProfiles() {
  try { return await listProfiles(); }
  catch { throw new Error("Perry couldn't read your browsers' profile list. Quit the browser and reopen this."); }
}
/** Browsers macOS refused to the service are read through Perry.app, which has the owner's Full Disk Access. */
async function discover(): Promise<{ found: SourceProfile[]; blocked: string[]; reason: string | null }> {
  const { found, denied } = sourceProfiles(fixtureCopy());
  if (!denied.length) return { found, blocked: [], reason: null };
  if (process.platform !== "darwin") return { found, blocked: denied.map(browser => browser.name), reason: null };
  let copy: Awaited<ReturnType<typeof copyThroughApp>>;
  try { copy = await copyThroughApp(denied.map((browser, index) => ({ source: join(browser.root, "Local State"), target: `${index}/Local State`, kind: "file" }))); }
  catch (error) { return { found, blocked: denied.map(browser => browser.name), reason: copyReason(error) }; }
  try {
    const blocked: string[] = [];
    denied.forEach((browser, index) => {
      const result = copy.results[index];
      if (result.ok) found.push(...profilesIn(browser, readFileSync(join(copy.dir, String(index), "Local State"), "utf8"), true));
      else if (result.code !== "ENOENT") blocked.push(browser.name);
    });
    return { found, blocked, reason: blocked.length ? "Perry.app couldn't read these browsers' folders." : null };
  } finally { copy.done(); }
}
/** Only Perry's own copy-out messages reach the dialog, never a raw error with paths in it. */
const copyReason = (error: unknown) => error instanceof Error && /^(Install or open Perry\.app|Full Disk Access for Perry\.app|Perry\.app )/.test(error.message) ? error.message : "Perry.app couldn't copy your browser data. Retry.";
const databases = [cookieFile, "Login Data", "Login Data For Account", "History"];
/**
 * Copy a profile's files out through Perry.app and return a stand-in profile that points at the copy. SQLite's
 * side files come along, and are folded into the copy, so it is what the browser last committed.
 */
async function copiedProfiles(profiles: SourceProfile[], files: (profile: SourceProfile) => Array<{ file: string; kind: CopyItem["kind"] }>) {
  const items: CopyItem[] = [], owners: Array<{ profile: number; file: string }> = [];
  profiles.forEach((profile, index) => {
    for (const { file, kind } of files(profile)) {
      for (const suffix of databases.includes(file) ? ["", "-journal", "-wal"] : [""]) {
        items.push({ source: join(profile.path, file + suffix), target: `${index}/${file}${suffix}`, kind });
        owners.push({ profile: index, file: file + suffix });
      }
    }
  });
  const copy = await copyThroughApp(items);
  const failed = profiles.map(() => new Set<string>());
  copy.results.forEach((result: CopyResult, index) => {
    if (result.ok || result.code === "ENOENT") return;
    failed[owners[index].profile].add(owners[index].file);
  });
  try {
    const views = profiles.map((profile, index) => {
      const path = join(copy.dir, String(index));
      for (const file of databases) {
        const target = join(path, file);
        if (!existsSync(target) || !existsSync(target + "-wal") && !existsSync(target + "-journal")) continue;
        // Our own copy: opening it read-write replays or rolls back its journal.
        const fold = new DatabaseSync(target);
        try { fold.exec("PRAGMA trusted_schema=OFF;"); fold.prepare("SELECT count(*) FROM sqlite_schema").get(); fold.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;"); }
        finally { fold.close(); }
      }
      return { ...profile, root: copy.dir, path };
    });
    return { views, failed, done: copy.done };
  } catch (error) { copy.done(); throw error; }
}
async function listProfiles() {
  const logins = (profile: SourceProfile) => ["Login Data", "Login Data For Account"].map(file => countRows(join(profile.path, file), "SELECT count(*) AS n FROM logins WHERE length(password_value)>0 AND blacklisted_by_user=0"));
  const add = (values: Array<number | null>) => values.some(value => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);
  const discovered = await discover(), { found, blocked } = discovered;
  let reason = discovered.reason;
  const counted = (profile: SourceProfile, failed = new Set<string>()) => {
    const unless = (files: string[], count: () => number | null) => files.some(file => failed.has(file)) ? null : count();
    return {
      id: profile.id, browser: profile.browser.name, label: profile.label, account: profile.account,
      cookies: unless([cookieFile], () => countRows(join(profile.path, cookieFile), "SELECT count(*) AS n FROM cookies")), sites: unless([cookieFile], () => countRows(join(profile.path, cookieFile), "SELECT count(DISTINCT host_key) AS n FROM cookies")),
      passwords: unless(["Login Data", "Login Data For Account"], () => add(logins(profile))), history: unless(["History"], () => countRows(join(profile.path, "History"), "SELECT count(*) AS n FROM urls")),
      bookmarks: unless(["Bookmarks", "EncryptedBookmarks2"], () => {
        const file = join(profile.path, "Bookmarks");
        try {
          if (!lstatSync(file, { throwIfNoEntry: false })) {
            return existsSync(join(profile.path, "EncryptedBookmarks2")) ? null : 0;
          }
          return readBookmarks(profile).count;
        } catch { return null; }
      }),
      extensions: unless(["Extensions"], () => { try { return extensions(profile.path).length; } catch { return null; } }),
    };
  };
  const direct = found.filter(profile => !profile.copied), viaApp = found.filter(profile => profile.copied);
  const list = direct.map(profile => counted(profile));
  if (viaApp.length) {
    let copy: Awaited<ReturnType<typeof copiedProfiles>> | undefined;
    try { copy = await copiedProfiles(viaApp, () => [...[...databases, "Bookmarks", "EncryptedBookmarks2"].map(file => ({ file, kind: "file" as const })), { file: "Extensions", kind: "manifests" }]); }
    catch (error) {
      // The profiles stay listed; their counts are unknown and the dialog says why.
      reason = copyReason(error);
      list.push(...viaApp.map(profile => ({ id: profile.id, browser: profile.browser.name, label: profile.label, account: profile.account, cookies: null, sites: null, passwords: null, history: null, bookmarks: null, extensions: null })));
    }
    if (copy) try { list.push(...copy.views.map((view, index) => counted(view, copy.failed[index]))); } finally { copy.done(); }
  }
  return { ...importCapabilities(), blocked, blockedReason: reason, profiles: list };
}
function readBookmarks(source: SourceProfile) {
  const file = join(source.path, "Bookmarks");
  noLinks(file);
  return chromiumBookmarks(file);
}
function extensions(profile: string) {
  const folder = join(profile, "Extensions"); if (!existsSync(folder)) return [];
  noLinks(folder);
  return readdirSync(folder).filter(id => /^[a-p]{32}$/.test(id)).flatMap(id => {
    const versions = readdirSync(join(folder, id)).filter(version => /^[\d._]+$/.test(version)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const version = versions[0]; if (!version) return [];
    const path = join(folder, id, version); noLinks(path);
    const manifest = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8"));
    // Chrome for Testing supports unpacked MV3 extensions with a stable public-key identity.
    if (manifest.manifest_version !== 3 || typeof manifest.key !== "string") return [];
    const preservedId = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32).replace(/[0-9a-f]/g, char => String.fromCharCode(97 + parseInt(char, 16)));
    return preservedId === id ? [{ id, version, path }] : [];
  });
}
function fingerprint(profile: { root: string; path: string }) {
  return [join(profile.root, "Local State"), ...[cookieFile, "Login Data", "Login Data For Account", "History", "Bookmarks"].map(file => join(/*turbopackIgnore: true*/ profile.path, file))].map(file => { if (!existsSync(/*turbopackIgnore: true*/ file)) return "missing"; noLinks(file); const info = statSync(/*turbopackIgnore: true*/ file); return `${info.size}:${info.mtimeMs}`; }).join("|");
}
async function sourceClosed(source: SourceProfile) {
  const closed = `Quit ${source.browser.name} completely before importing.`;
  // Chromium's SingletonLock can be a dangling symlink. existsSync follows it.
  const lock = join(source.root, "SingletonLock");
  // A folder macOS refuses to the service: the running-app check below still applies.
  let locked = false;
  try { locked = process.platform !== "win32" && Boolean(lstatSync(lock, { throwIfNoEntry: false })); }
  catch (cause) { if (!source.copied) throw cause; }
  if (locked) {
    // Ignore a stale local lock only if its process is gone. Never remove the lock.
    const target = readlinkSync(lock).match(/^(.+)-(\d+)$/);
    if (target?.[1] !== hostname()) throw new Error(closed + " If it already closed, reopen it and quit normally.");
    const { stdout } = await exec("ps", ["-axo", "pid="]);
    if (stdout.split(/\s+/).includes(target[2])) throw new Error(closed);
  }
  if (source.browser.fixture || process.platform === "linux") return;
  if (process.platform === "darwin") {
    // The app's main process, never its helpers and never Perry's own browser (which may be the same app with a profile under Perry's home).
    const own = join(HOME, "browser"), main = `.app/Contents/MacOS/${source.browser.process ?? source.browser.name}`;
    const { stdout } = await exec("ps", ["-axo", "command="], { maxBuffer: 64 * 1024 * 1024 });
    if (stdout.split("\n").some(line => line.includes(main) && !line.includes("Helper") && !line.includes(own))) throw new Error(closed);
    return;
  }
  const ownRoot = join(HOME, "browser").toLowerCase().replaceAll("'", "''");
  const script = `$p = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { !$_.CommandLine -or !$_.CommandLine.ToLowerInvariant().Contains('${ownRoot}') }); if ($p.Count) { exit 1 }`;
  try { await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 15_000 }); }
  catch { throw new Error(closed); }
}
function decrypt(bytes: Uint8Array, keys: ImportKeys) {
  const value = Buffer.from(bytes), version = value.subarray(0, 3).toString();
  if (keys.mac) {
    // macOS: AES-128-CBC with a fixed IV, key derived from the browser's Keychain password.
    if (!/^v1[01]$/.test(version) || value.length < 19 || (value.length - 3) % 16) throw new Error("The import contains an unsupported encrypted record.");
    const cipher = createDecipheriv("aes-128-cbc", keys.legacy!, Buffer.alloc(16, 32));
    try { return Buffer.concat([cipher.update(value.subarray(3)), cipher.final()]); }
    catch { throw new Error("The import couldn't verify a protected record. No data was imported."); }
  }
  const key = version === "v20" ? keys.bound : version === "v10" || version === "v11" ? keys.legacy : undefined;
  if (!key || value.length < 31) throw new Error("The import contains an unsupported encrypted record.");
  const cipher = createDecipheriv("aes-256-gcm", key, value.subarray(3, 15)); cipher.setAuthTag(value.subarray(-16));
  try { return Buffer.concat([cipher.update(value.subarray(15, -16)), cipher.final()]); }
  catch { throw new Error("The import couldn't verify a protected record. No data was imported."); }
}
function encrypt(value: Buffer, keys: ImportKeys) {
  const key = keys.target;
  if (keys.mac) { const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 32)); return Buffer.concat([Buffer.from("v10"), cipher.update(value), cipher.final()]); }
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([Buffer.from("v10"), iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
}
function needsBound(profile: string, choices: NativeImportChoices) {
  for (const [file, table, column] of [...(choices.cookies ? [[cookieFile, "cookies", "encrypted_value"]] : []), ...(choices.passwords ? [["Login Data", "logins", "password_value"], ["Login Data For Account", "logins", "password_value"]] : [])]) {
    const path = join(profile, file); if (!existsSync(path)) continue;
    const source = db(path); try { if (source.prepare(`SELECT 1 FROM ${table} WHERE substr(${column},1,3)=X'763230' LIMIT 1`).get()) return true; } finally { source.close(); }
  }
  return false;
}
async function snapshot(source: string, destination: string) {
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const input = db(source); try { await backup(input, destination); } finally { input.close(); }
}
function checkStage(stage: string, profile: string) {
  const rel = relative(dirname(profile), stage);
  if (!rel.startsWith("native-import-") || rel.includes("..") || rel.includes("\\") || rel.includes("/")) throw new Error("The import staging path is invalid.");
}
const recoveryFile = "perry-native-import.json";
const activeImports = new Set<string>();
// Chromium may prefer these over Bookmarks. Retire the old copies in the same
// journal and let the owned browser regenerate them from the new tree.
const bookmarkCompanions = ["Default/EncryptedBookmarks", "Default/EncryptedBookmarks2", "Default/Bookmarks.bak", "Default/BookmarkMergedSurfaceOrdering"] as const;
const recoverySchema = z.object({ stage: z.string().regex(/^native-import-[A-Za-z0-9]+$/), changes: z.array(z.object({ file: z.enum([...bookmarkCompanions, "Default/Bookmarks", "Default/Login Data", "Default/History", "Default/PerryExtensions", "Default/Network/Cookies", "perry-extensions.json", "perry-imports.json", "perry-passwords.json"]), hadOld: z.boolean() })) });
type Recovery = z.infer<typeof recoverySchema>;
function saveRecovery(profile: string, journal: Recovery) {
  const file = join(profile, recoveryFile);
  writeFileSync(file + ".tmp", JSON.stringify(journal), { mode: 0o600 }); renameSync(file + ".tmp", file);
}
/** Called before launching an owned profile after a host interruption. The browser must be closed. */
export function recoverNativeImport(profile: string) {
  if (activeImports.has(profile)) return;
  const file = join(profile, recoveryFile); if (!existsSync(file)) return;
  noLinks(file);
  const journal = recoverySchema.parse(JSON.parse(readFileSync(file, "utf8"))), stage = join(dirname(profile), journal.stage); checkStage(stage, profile); noLinks(stage);
  for (const item of [...journal.changes].reverse()) {
    const destination = join(profile, item.file), old = join(stage, "old", item.file), next = join(stage, "new", item.file);
    if (existsSync(old) || !item.hadOld && (item.file === "Default/Network/Cookies" || !existsSync(next))) {
      for (const suffix of ["-journal", "-wal", "-shm"]) rmSync(destination + suffix, { force: true });
      if (existsSync(destination)) rmSync(destination, { recursive: true, force: true });
      if (existsSync(old)) renameSync(old, destination);
    }
  }
  rmSync(file, { force: true }); rmSync(file + ".tmp", { force: true });
  checkStage(stage, profile); rmSync(stage, { recursive: true, force: true });
}
async function stopOwnBrowser(scope: string) {
  const state = browser.browserControl(scope), child = state.current?.child;
  if (state.current) await browser.withBrowserView(scope, async () => { await browser.hostCommand("Browser.close").catch(() => {}); });
  const until = Date.now() + 5000;
  while (child && child.exitCode === null && Date.now() < until) await new Promise(done => setTimeout(done, 50));
  if (child && child.exitCode === null) throw new Error("The browser did not close cleanly. Retry the import.");
  await browser.withBrowserView(scope, async () => browser.closeBrowser());
}

/** Replace only explicitly selected categories. Re-encrypt into the destination's native key, never copy the source key. */
export async function nativeImport(scope: string, identity: BrowserIdentity, profileId: string, choices: NativeImportChoices) {
  return replaceImport(scope, identity, { profileId, choices });
}

export async function importBrowserFile(scope: string, identity: BrowserIdentity, data: BrowserExport) {
  return replaceImport(scope, identity, { data });
}

async function replaceImport(scope: string, identity: BrowserIdentity, input: { profileId: string; choices: NativeImportChoices } | { data: BrowserExport }) {
  browser.checkIdentity(identity, scope);
  const state = browser.browserControl(scope);
  if (state.source !== "perry" || state.controller !== "owner") throw new Error("Open Perry's own browser before importing.");
  if (state.ownerBusy || state.busy) throw new Error("Another browser action is still running. Wait for it to finish.");
  const choices = "choices" in input ? input.choices : { cookies: false, passwords: false, extensions: false, history: false, bookmarks: false };
  let source: SourceProfile | undefined;
  if ("profileId" in input) {
    const copies = importCapabilities().copies;
    if ((Object.keys(choices) as Array<keyof NativeImportChoices>).some(key => choices[key] && !copies[key])) throw new Error("Perry can't copy one of the chosen items on this computer. Choose again.");
    source = (await discover()).found.find(profile => profile.id === input.profileId);
    if (!source) throw new Error("That profile is unavailable. Choose it again.");
    await sourceClosed(source);
  }
  browser.checkIdentity(identity, scope);
  if (state.controller !== "owner" || state.ownerBusy || state.busy) throw new Error("Another browser action is still running. Wait for it to finish.");
  const profile = browser.profileDirectory(scope), stage = mkdtempSync(join(dirname(profile), "native-import-")); checkStage(stage, profile);
  const staged = join(stage, "new"), saved = join(stage, "old");
  mkdirSync(staged); mkdirSync(saved);
  const imported = { bookmarks: 0, cookies: 0, passwords: 0, history: 0, extensions: 0 };
  const replacements: string[] = [];
  const journal: Recovery = { stage: relative(dirname(profile), stage), changes: [] };
  let keys: ImportKeys | undefined;
  let copy: Awaited<ReturnType<typeof copiedProfiles>> | undefined;
  // What the import reads: the profile itself, or Perry.app's copy of it, taken once while the browser was closed.
  // For a copy, the closing check before and after the import is what guards it; the copy itself can't change.
  let reader = source;
  activeImports.add(profile);
  try {
    state.ownerBusy = true; state.private = true; state.epoch++; state.controller = "owner"; browser.saveBrowserControl(scope);
    if (source?.copied) {
      const picked = [...(choices.cookies ? [cookieFile] : []), ...(choices.passwords ? ["Login Data", "Login Data For Account"] : []), ...(choices.history ? ["History"] : []), ...(choices.bookmarks ? ["Bookmarks"] : [])];
      copy = await copiedProfiles([source], () => [...picked.map(file => ({ file, kind: "file" as const })), ...(choices.extensions ? [{ file: "Extensions", kind: "dir" as const }] : [])]);
      if (copy.failed[0].size) throw new Error("Perry.app couldn't copy part of this profile. It may contain a filesystem link. No data was imported.");
      reader = copy.views[0];
    }
    const before = reader && fingerprint(reader);
    await stopOwnBrowser(scope);
    if (source && (choices.cookies || choices.passwords)) {
      // Saved passwords must open in Perry's browser, so they are sealed with its own Keychain key.
      if (process.platform === "darwin") keys = await macKeys(source.browser.keychain!, choices.passwords ? browserKeychain(await (await import("./browser-runtime")).browserExecutable()) : undefined);
      else {
        const local = z.object({ os_crypt: z.object({ encrypted_key: z.string() }) }).parse(JSON.parse(readFileSync(join(profile, "Local State"), "utf8")));
        keys = await importKeys(source.root, local.os_crypt.encrypted_key, needsBound(source.path, choices));
      }
    }
    const domains = new Set<string>();
    if (reader && choices.cookies && existsSync(join(reader.path, cookieFile))) {
      const file = join("Default", cookieFile), target = join(staged, file); await snapshot(join(reader.path, cookieFile), target);
      const targetDb = new DatabaseSync(target); targetDb.exec("PRAGMA trusted_schema=OFF;");
      try {
        const version = Number(targetDb.prepare("SELECT value FROM meta WHERE key='version'").get()?.value);
        if (!Number.isInteger(version) || version < 24) throw new Error("The import cookie schema isn't supported.");
        const rows = targetDb.prepare("SELECT rowid AS id,host_key,encrypted_value,value FROM cookies").all();
        const update = targetDb.prepare("UPDATE cookies SET encrypted_value=?,value='' WHERE rowid=?");
        targetDb.exec("BEGIN");
        for (const row of rows) {
          const host = String(row.host_key), hash = createHash("sha256").update(host).digest();
          const plain = row.encrypted_value instanceof Uint8Array && row.encrypted_value.length ? decrypt(row.encrypted_value, keys!) : Buffer.concat([hash, Buffer.from(String(row.value))]);
          try { if (plain.length < 32 || !timingSafeEqual(hash, plain.subarray(0, 32))) throw new Error("The import cookie domain couldn't be verified."); update.run(encrypt(plain, keys!), row.id); domains.add(host.replace(/^\./, "")); imported.cookies++; }
          finally { plain.fill(0); }
        }
        targetDb.exec("COMMIT");
      } finally { targetDb.close(); }
      // Keep the destination database native to its running network service.
      // The staged encrypted snapshot is a transfer source, not a replacement DB.
      if (existsSync(join(profile, file))) await snapshot(join(profile, file), join(saved, file));
    }
    if (source && reader && choices.passwords) {
      const file = join("Default", "Login Data"), target = join(staged, file);
      await snapshot(join(profile, file), target);
      const output = new DatabaseSync(target); output.exec("PRAGMA trusted_schema=OFF;");
      try {
        const columns = output.prepare("PRAGMA table_info(logins)").all().map(row => String(row.name)).filter(name => name !== "id");
        if (columns.some(name => !/^\w+$/.test(name))) throw new Error();
        output.exec("BEGIN; DELETE FROM logins;");
        for (const name of ["Login Data", "Login Data For Account"]) {
          const path = join(/*turbopackIgnore: true*/ reader.path, name); if (!existsSync(/*turbopackIgnore: true*/ path)) continue;
          const input = db(path);
          try {
            const sourceColumns = new Set(input.prepare("PRAGMA table_info(logins)").all().map(row => String(row.name)));
            const shared = columns.filter(name => sourceColumns.has(name));
            if (!shared.includes("password_value") || !shared.includes("signon_realm")) throw new Error("The import password schema isn't supported.");
            const insert = output.prepare(`INSERT OR REPLACE INTO logins (${shared.map(name => `"${name}"`).join(",")}) VALUES (${shared.map(() => "?").join(",")})`);
            const select = input.prepare("SELECT * FROM logins"); select.setReadBigInts(true);
            for (const row of select.all()) {
              const encrypted = row.password_value;
              if (!(encrypted instanceof Uint8Array) || !encrypted.length || Number(row.blacklisted_by_user) === 1) continue;
              const plain = decrypt(encrypted, keys!);
              try { row.password_value = encrypt(plain, keys!); insert.run(...shared.map(name => row[name] as SQLInputValue)); imported.passwords++; const url = new URL(String(row.origin_url)); if (["http:", "https:"].includes(url.protocol)) domains.add(url.hostname); }
              finally { plain.fill(0); }
            }
          } finally { input.close(); }
        }
        output.exec("COMMIT");
      } finally { output.close(); }
      replacements.push(file);
      // Redaction finds the key again from this (browser-import-native.ts). Never the key itself.
      const keychain = process.platform === "darwin" ? browserKeychain(await (await import("./browser-runtime")).browserExecutable()) : undefined;
      writeFileSync(join(staged, "perry-passwords.json"), JSON.stringify({ imported: true, ...(keychain ? { keychain } : {}) }), { mode: 0o600 });
      replacements.push("perry-passwords.json");
    }
    if ("data" in input && input.data.kind === "history") {
      const file = join("Default", "History"), target = join(staged, file);
      await snapshot(join(profile, file), target);
      imported.history = replaceHistory(target, input.data);
      replacements.push(file);
    }
    const bookmarks = reader && choices.bookmarks ? readBookmarks(reader)
      : "data" in input && input.data.kind === "bookmarks" ? exportedBookmarks(input.data) : null;
    if (bookmarks) {
      const file = join("Default", "Bookmarks");
      mkdirSync(join(staged, "Default"), { recursive: true });
      imported.bookmarks = writeBookmarks(join(staged, file), bookmarks);
      replacements.push(file, ...bookmarkCompanions);
    }
    if (reader && choices.history && existsSync(join(reader.path, "History"))) {
      const file = join("Default", "History"), target = join(staged, file); await snapshot(join(reader.path, "History"), target);
      const history = new DatabaseSync(target); try { for (const name of ["downloads_url_chains", "downloads"]) if (history.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)) history.exec(`DELETE FROM ${name}`); imported.history = Number(history.prepare("SELECT count(*) AS n FROM urls").get()?.n ?? 0); } finally { history.close(); }
      replacements.push(file);
    }
    if (reader && choices.extensions) {
      const paths: string[] = [];
      for (const extension of extensions(reader.path)) {
        const file = join("Default", "PerryExtensions", extension.id, extension.version);
        cpSync(extension.path, join(staged, file), { recursive: true, filter: path => { noLinks(path); return true; } });
        paths.push(file.replaceAll("\\", "/")); imported.extensions++;
      }
      writeFileSync(join(staged, "perry-extensions.json"), JSON.stringify(paths), { mode: 0o600 });
      replacements.push(join("Default", "PerryExtensions"), "perry-extensions.json");
      mkdirSync(join(staged, "Default", "PerryExtensions"), { recursive: true });
    }
    if (source && (choices.cookies || choices.passwords)) {
      // Only domain metadata reaches the approval gate; credential values and usernames never do.
      let previous: Record<string, unknown> = {};
      try { previous = JSON.parse(readFileSync(join(profile, "perry-imports.json"), "utf8")); } catch { /* first import: nothing before */ }
      const manifest = { ...previous, ...Object.fromEntries([...domains].map(domain => [domain, { importedAt: Date.now(), source: `${source.browser.name} · ${source.label}`, inspected: false }])) };
      writeFileSync(join(staged, "perry-imports.json"), JSON.stringify(manifest), { mode: 0o600 }); replacements.push("perry-imports.json");
    }
    if (source && reader) {
      await sourceClosed(source);
      if (fingerprint(reader) !== before) throw new Error(`The source profile changed. Quit ${source.browser.name} and retry.`);
    }
    for (const file of replacements) {
      const destination = join(profile, file), old = join(saved, file), next = join(staged, file);
      mkdirSync(dirname(destination), { recursive: true }); mkdirSync(dirname(old), { recursive: true });
      journal.changes.push({ file: file.replaceAll("\\", "/") as Recovery["changes"][number]["file"], hadOld: existsSync(destination) }); saveRecovery(profile, journal);
      if (existsSync(destination)) renameSync(destination, old);
      if (!bookmarkCompanions.some(path => path === file)) renameSync(next, destination);
    }
    await browser.withBrowserView(scope, async () => {
      await browser.hostTargets();
      if (choices.cookies && existsSync(join(staged, "Default", cookieFile))) {
        // Let Chromium populate its running cookie store and write its native encryption format.
        // Offline ciphertext conversion alone does not refresh the network service's cookie cache.
        const input = db(join(staged, "Default", cookieFile));
        const select = input.prepare("SELECT * FROM cookies"); select.setReadBigInts(true);
        const cookies = select.all().map(row => {
          const plain = decrypt(row.encrypted_value as Uint8Array, { mac: keys!.mac, target: keys!.target, legacy: keys!.target });
          try {
            const expiry = Number(row.expires_utc) / 1e6 - 11644473600;
            return { name: String(row.name), value: plain.subarray(32).toString("utf8"), domain: String(row.host_key), path: String(row.path), secure: !!Number(row.is_secure), httpOnly: !!Number(row.is_httponly), ...(Number(row.has_expires) ? { expires: expiry } : {}), ...(Number(row.samesite) >= 0 ? { sameSite: ["None", "Lax", "Strict"][Number(row.samesite)] } : {}), priority: ["Low", "Medium", "High"][Number(row.priority)], ...(row.top_frame_site_key ? { partitionKey: { topLevelSite: String(row.top_frame_site_key), hasCrossSiteAncestor: !!Number(row.has_cross_site_ancestor) } } : {}) };
          } finally { plain.fill(0); }
        }).filter(cookie => cookie.expires === undefined || cookie.expires > Date.now() / 1000);
        input.close();
        journal.changes.push({ file: "Default/Network/Cookies", hadOld: existsSync(join(saved, "Default", cookieFile)) }); saveRecovery(profile, journal);
        await browser.hostCommand("Network.clearBrowserCookies");
        await browser.hostCommand("Network.setCookies", { cookies });
        const verified = z.object({ cookies: z.array(z.object({ name: z.string(), domain: z.string(), path: z.string(), value: z.string() })) }).parse(await browser.hostCommand("Storage.getCookies"));
        if (cookies.some(cookie => !verified.cookies.some(value => value.name === cookie.name && value.domain === cookie.domain && value.path === cookie.path && value.value === cookie.value))) throw new Error("The import couldn't verify the destination cookies.");
        imported.cookies = cookies.length;
      }
    });
    state.error = null;
    rmSync(join(profile, recoveryFile), { force: true });
    return imported;
  } catch (error) {
    try { await stopOwnBrowser(scope); activeImports.delete(profile); recoverNativeImport(profile); }
    catch { state.error = "Import rollback needs recovery. Reopen the browser before resuming."; throw new Error(state.error); }
    state.error = null;
    throw error;
  } finally {
    activeImports.delete(profile);
    copy?.done();
    if (keys) clearImportKeys(keys);
    if (!existsSync(join(profile, recoveryFile))) { checkStage(stage, profile); rmSync(stage, { recursive: true, force: true }); }
    state.ownerBusy = false; state.controller = "owner"; state.private = true; browser.saveBrowserControl(scope);
  }
}
