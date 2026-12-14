/**
 * `Perry.app --perry-copy-browser-data <manifest.json>`: copy the owner's browser files out for Perry's service.
 *
 * On a Mac, Full Disk Access is granted to Perry.app, but the service runs under launchd as bun, so macOS
 * refuses it Chrome's and Brave's data folders. The service asks LaunchServices to start Perry.app with this
 * flag (server/browser-import-copy.ts). installer/entry.js handles it before main.js loads: no lock, window or tray.
 *
 * The manifest only names files. Sources must sit inside a known browser data folder with no links on the way;
 * the destination must be a fresh, empty, private folder under Perry's home. Each item gets its own result, and
 * the manifest is deleted as soon as it is read. Nothing is copied until this computer's Perry confirms it wrote
 * that manifest (its one-time nonce and digest), so another program can't borrow this app's Full Disk Access.
 */

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConnection } from "./desktop/server.js";

const MAX_ITEMS = 512;
const MAX_FILES = 20_000;
const MAX_BYTES = 4 * 1024 ** 3;

/** The browsers' own data folders. Fixture folders only from a development Electron, never the installed app. */
export function browserRoots(packaged, env = process.env) {
  if (!packaged && (env.PERRY_IMPORT_CHROME_ROOT !== undefined || env.PERRY_IMPORT_BRAVE_ROOT !== undefined)) {
    return [env.PERRY_IMPORT_CHROME_ROOT, env.PERRY_IMPORT_BRAVE_ROOT].filter(Boolean);
  }
  const support = join(homedir(), "Library", "Application Support");
  return [join("Google", "Chrome"), join("Arc", "User Data"), "Microsoft Edge", join("BraveSoftware", "Brave-Browser"), "Chromium"].map((folder) => join(support, folder));
}

const owned = (info) => info.uid === process.getuid?.();
const within = (parent, child) => { const rel = relative(parent, child); return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel); };

/** No link anywhere from the browser folder down to the file, and the folder is where it says it is. */
function checkSource(source, roots) {
  if (typeof source !== "string" || !isAbsolute(source) || resolve(source) !== source) throw Object.assign(new Error("source"), { code: "EINVAL" });
  const root = roots.find((value) => within(value, source));
  if (!root) throw Object.assign(new Error("source"), { code: "EOUTSIDE" });
  if (realpathSync(root) !== root) throw Object.assign(new Error("source"), { code: "ELINK" });
  for (let current = source; ; current = dirname(current)) {
    if (lstatSync(current).isSymbolicLink()) throw Object.assign(new Error("source"), { code: "ELINK" });
    if (current === root) break;
  }
}

function checkTarget(target, destination) {
  if (typeof target !== "string" || !target || isAbsolute(target) || target.split("/").some((part) => !/^[\w .-]+$/.test(part) || part === "." || part === "..")) {
    throw Object.assign(new Error("target"), { code: "EINVAL" });
  }
  const path = join(destination, ...target.split("/"));
  if (!within(destination, path)) throw Object.assign(new Error("target"), { code: "EINVAL" });
  return path;
}

function copyFile(source, target, budget) {
  // The service may have given up (timeout) and deleted the destination: never create it again.
  if (!lstatSync(budget.destination, { throwIfNoEntry: false })?.isDirectory()) throw Object.assign(new Error("destination"), { code: "EGONE" });
  // O_NOFOLLOW: a link swapped in after the check is refused rather than followed.
  const input = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(input);
    if (!info.isFile()) throw Object.assign(new Error("source"), { code: "ENOTFILE" });
    if ((budget.bytes += info.size) > MAX_BYTES || ++budget.files > MAX_FILES) throw Object.assign(new Error("size"), { code: "E2BIG" });
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const output = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      for (let read; (read = readSync(input, buffer, 0, buffer.length, null)) > 0;) {
        for (let written = 0; written < read;) written += writeSync(output, buffer, written, read - written);
      }
    } finally { closeSync(output); }
    return { size: info.size, mtimeMs: info.mtimeMs };
  } finally { closeSync(input); }
}

/** A whole folder (an extension), refusing any link inside it. */
function copyFolder(source, target, budget, depth = 0) {
  if (depth > 32) throw Object.assign(new Error("depth"), { code: "E2BIG" });
  const info = lstatSync(source);
  if (info.isSymbolicLink()) throw Object.assign(new Error("source"), { code: "ELINK" });
  if (!info.isDirectory()) throw Object.assign(new Error("source"), { code: "ENOTDIR" });
  if (!lstatSync(budget.destination, { throwIfNoEntry: false })?.isDirectory()) throw Object.assign(new Error("destination"), { code: "EGONE" });
  mkdirSync(target, { recursive: true, mode: 0o700 });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw Object.assign(new Error("source"), { code: "ELINK" });
    if (entry.isDirectory()) copyFolder(join(source, entry.name), join(target, entry.name), budget, depth + 1);
    else if (entry.isFile()) copyFile(join(source, entry.name), join(target, entry.name), budget);
  }
  return { size: 0, mtimeMs: info.mtimeMs };
}

/** Only Extensions/<id>/<version>/manifest.json, enough to count extensions without copying them. */
function copyManifests(source, target, budget) {
  const info = lstatSync(source);
  if (info.isSymbolicLink()) throw Object.assign(new Error("source"), { code: "ELINK" });
  for (const id of readdirSync(source, { withFileTypes: true })) {
    if (!id.isDirectory() || !/^[a-p]{32}$/.test(id.name)) continue;
    for (const version of readdirSync(join(source, id.name), { withFileTypes: true })) {
      if (!version.isDirectory() || !/^[\d._]+$/.test(version.name)) continue;
      const file = join(source, id.name, version.name, "manifest.json");
      try { copyFile(file, join(target, id.name, version.name, "manifest.json"), budget); } catch (error) { if (error.code !== "ENOENT" && error.code !== "ELOOP") throw error; }
    }
  }
  return { size: 0, mtimeMs: info.mtimeMs };
}

/** A private folder Perry's service made for this copy: empty, 0700, the owner's, directly under ~/.perry/browser. */
function checkDestination(destination, base) {
  if (typeof destination !== "string" || !isAbsolute(destination)) throw new Error("destination");
  const info = lstatSync(destination);
  if (!info.isDirectory() || info.isSymbolicLink() || !owned(info) || (info.mode & 0o777) !== 0o700) throw new Error("destination");
  if (realpathSync(destination) !== destination || dirname(destination) !== base || readdirSync(destination).length) throw new Error("destination");
}

/**
 * Ask this computer's own Perry whether it wrote this manifest. The installed app takes Perry's address and key
 * only from Perry's settings, never from its environment, which whoever starts it chooses.
 */
async function confirmed(text, nonce, home, packaged) {
  const env = packaged ? {} : process.env;
  const connection = resolveConnection({ repo: join(dirname(fileURLToPath(import.meta.url)), ".."), home, env });
  if (connection.mode !== "local" || typeof nonce !== "string") return false;
  const base = new URL(connection.base);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) return false;
  try {
    const response = await fetch(new URL("/api/browser/copy-check", base), {
      method: "POST", headers: { "content-type": "application/json", "x-perry-key": connection.key },
      body: JSON.stringify({ nonce, digest: createHash("sha256").update(text).digest("hex") }), signal: AbortSignal.timeout(10_000),
    });
    return response.ok && (await response.json())?.ok === true;
  } catch { return false; }
}

/** Returns once the result is written; the caller exits. Never throws. */
export async function copyBrowserData(manifestPath, packaged) {
  // The installed app ignores PERRY_HOME from whoever started it: Perry's home is ~/.perry.
  const home = (!packaged && process.env.PERRY_HOME) || join(homedir(), ".perry");
  let result;
  let resultPath = null;
  try {
    const base = realpathSync(join(home, "browser"));
    const file = typeof manifestPath === "string" && isAbsolute(manifestPath) ? manifestPath : "";
    const folder = dirname(file);
    const folderInfo = lstatSync(folder), fileInfo = lstatSync(file);
    if (realpathSync(folder) !== folder || dirname(folder) !== base || !folderInfo.isDirectory() || !owned(folderInfo) || (folderInfo.mode & 0o777) !== 0o700
      || !fileInfo.isFile() || !owned(fileInfo)) throw new Error("manifest");
    resultPath = join(folder, "result.json");
    let text;
    try { text = readFileSync(file, "utf8"); } finally { rmSync(file, { force: true }); }
    const manifest = JSON.parse(text);
    if (manifest?.version !== 1 || !Array.isArray(manifest.items) || manifest.items.length > MAX_ITEMS) throw new Error("manifest");
    checkDestination(manifest.destination, base);
    if (!await confirmed(text, manifest.nonce, home, packaged)) { result = { version: 1, error: "unconfirmed" }; throw new Error("unconfirmed"); }
    const roots = browserRoots(packaged).map((root) => resolve(root));
    const budget = { files: 0, bytes: 0, destination: manifest.destination };
    const items = manifest.items.map((item) => {
      try {
        const target = checkTarget(item?.target, manifest.destination);
        checkSource(item?.source, roots);
        if (item.kind === "dir") return { ok: true, ...copyFolder(item.source, target, budget) };
        if (item.kind === "manifests") return { ok: true, ...copyManifests(item.source, target, budget) };
        if (item.kind === "file") return { ok: true, ...copyFile(item.source, target, budget) };
        throw Object.assign(new Error("kind"), { code: "EINVAL" });
      } catch (error) {
        // ELOOP is what O_NOFOLLOW says for a link.
        const code = error?.code === "ELOOP" ? "ELINK" : typeof error?.code === "string" ? error.code : "EFAIL";
        return { ok: false, code };
      }
    });
    result = { version: 1, items };
  } catch {
    result ??= { version: 1, error: "invalid" };
  }
  if (!resultPath) return;
  try {
    writeFileSync(resultPath + ".tmp", JSON.stringify(result), { mode: 0o600, flag: "wx" });
    renameSync(resultPath + ".tmp", resultPath);
  } catch { /* the service sees no result and says so */ }
}

