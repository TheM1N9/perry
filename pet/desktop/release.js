/**
 * The Perry the desktop app carries: Perry prebuilt (scripts/build-artifact.ts), the dashboard, its server and the
 * runner, which pet/installer/build.mjs puts in the app's resources as `perry`. Setting Perry up on this computer
 * (setup.js) copies it to where the perry command's releases go (install.sh, install.ps1), so the app and the command
 * share one Perry of one version, in Perry's own folder:
 *
 *   <home>/runtime/versions/<version>/   a release, complete or not there at all
 *   <home>/runtime/current               a link to the release in use (a junction on Windows)
 *
 * The release in use and the one before it are kept; older ones go. Nothing is built.
 *
 * A release can also come from Perry's channel (version.js), as install.sh and install.ps1 get one: this computer's
 * perry command archive, checked against the release's SHA256SUMS, unpacked and moved in whole (downloadRelease).
 * `perry update` and the dashboard get newer ones that way (scripts/perry.ts), and an app that carries no Perry gets
 * its first one (setup.js).
 *
 * A release runs on the Node it carries (the perry command's release, which every app carries too: its npm installs
 * engines, and an engine that is a Node script runs on it, on a computer with no Node; and Linux's AppImage starts
 * Electron with Chromium's --no-sandbox, which Electron run as Node refuses), else on this app's Electron run as Node.
 */

import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync } from "node:fs";
import { cp, mkdir, readdir, readlink, rename, rm, symlink, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { archiveName, compareVersions } from "./version.js";

/** What a version may be called: it names a folder. */
const VERSION = /^[A-Za-z0-9._+-]+$/;

export const releasesDir = (home) => join(home, "runtime", "versions");
export const currentDir = (home) => join(home, "runtime", "current");

/** The Perry this packaged app carries, or null (run from a checkout, or an app built without one). */
export function bundledPerry({ packaged, resourcesPath = process.resourcesPath }) {
  const dir = packaged && resourcesPath ? join(resourcesPath, "perry") : null;
  return dir && completeRelease(dir) ? dir : null;
}

/** A release's manifest, or null when it names no version Perry can use. */
function manifest(dir) {
  try {
    const info = JSON.parse(readFileSync(join(dir, "perry-artifact.json"), "utf8"));
    return typeof info?.version === "string" && VERSION.test(info.version) ? info : null;
  } catch {
    // Missing or unreadable: not a release.
    return null;
  }
}

export const releaseVersion = (dir) => manifest(dir)?.version ?? null;
const nodeFile = (dir, platform) => platform === "win32" ? join(dir, "node", "node.exe") : join(dir, "node", "bin", "node");

// A command alone can still look like a checkout (no server.js) or fail half-way through setup.
const START_FILES = ["scripts/perry.mjs", "scripts/setup.mjs", "server.js", ".next/BUILD_ID", "runner/index.mjs"];
export function completeRelease(dir) {
  const info = manifest(dir);
  if (!info) return false;
  try {
    // An interrupted copy can leave an empty file, and a restored Mac or Linux home can lose execute bits.
    const present = (path) => {
      const file = statSync(path);
      return file.isFile() && file.size > 0;
    };
    if (!START_FILES.every((file) => present(join(dir, file)))) return false;
    if (!info.node) return true; // Older releases run on Electron.
    const node = nodeFile(dir, process.platform);
    if (process.platform !== "win32") accessSync(node, constants.X_OK);
    return present(node);
  } catch {
    return false;
  }
}

/**
 * What runs a release's perry command: { program, env }, env being what it needs besides (Electron run as Node).
 * `execPath` is this app's own program: the AppImage file rather than its mount, which goes when the app quits.
 */
export function releaseProgram(dir, { platform = process.platform, execPath = process.execPath } = {}) {
  const node = nodeFile(dir, platform);
  if (existsSync(node)) return { program: node, env: {} };
  return { program: execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/** Where `current` links: Windows hands a junction's target over as \\?\C:\… */
const linked = (home, target) => resolve(dirname(currentDir(home)), target.replace(/^\\\\\?\\/, ""));

/** The release `current` links to now, or null. */
export async function releaseInUse(home) {
  try {
    return linked(home, await readlink(currentDir(home)));
  } catch {
    // No link: no release in use.
    return null;
  }
}

/**
 * Whether the Perry this app carries is newer than the release in use: the app updated itself, and setup.js moves
 * Perry onto the one it now carries. Never with no release in use (nothing set up yet), nor over a newer one (the perry
 * command's `perry update` may have gone further), nor between versions that can't be compared.
 */
export function carriedNewer(home, bundle) {
  if (!bundle) return false;
  let inUse;
  try { inUse = linked(home, readlinkSync(currentDir(home))); } catch { return false; }
  return completeRelease(inUse) && compareVersions(releaseVersion(bundle), releaseVersion(inUse)) === 1;
}

/**
 * The carried Perry copied into <home>/runtime/versions/<version>, unless that release is there already (the perry
 * command's, or an earlier setup's). Through <version>.partial, so a folder named for a version is always whole.
 * Resolves { version, target, previous, fresh }, `previous` being the release in use before, if another; null if
 * `signal` ended it first.
 */
export async function copyRelease({ bundle, home, signal }) {
  const version = releaseVersion(bundle);
  if (!version) throw new Error(`${bundle} names no version`);
  const target = join(releasesDir(home), version);
  const inUse = await releaseInUse(home);
  const previous = inUse && inUse !== target ? inUse : null;
  if (completeRelease(target)) return { version, target, previous, fresh: false };
  await mkdir(releasesDir(home), { recursive: true });
  const partial = `${target}.partial`;
  await rm(partial, { recursive: true, force: true });
  await cp(bundle, partial, { recursive: true, verbatimSymlinks: true });
  if (signal?.aborted || !completeRelease(partial)) {
    await rm(partial, { recursive: true, force: true });
    if (signal?.aborted) return null;
    throw new Error(`Perry ${version} is missing startup files after unpacking.`);
  }
  await rm(target, { recursive: true, force: true });
  await rename(partial, target);
  return { version, target, previous, fresh: true };
}

/**
 * Restore an incomplete release or a lost current link without running setup again. Only search other versions
 * when the link is gone. After a rollback the newest folder can be the release that failed to start.
 * Return what the owner needs to install if the only repair would take their data back to an older Perry.
 */
export async function restoreRelease({ home, bundle, signal }) {
  const current = currentDir(home);
  if (!bundle || completeRelease(current)) return;
  // The link can survive a missing manifest. With no link, any finished release folder might have been in use.
  const inUse = await releaseInUse(home);
  let installed = inUse && (releaseVersion(inUse) ?? basename(inUse));
  let best = bundle;
  let version = releaseVersion(best);
  const versions = releasesDir(home);
  if (!inUse && existsSync(versions)) {
    for (const entry of await readdir(versions, { withFileTypes: true })) {
      const { name } = entry;
      if (!entry.isDirectory() || name.endsWith(".partial") || compareVersions(name, version) !== 1) continue;
      if (!installed || compareVersions(name, installed) === 1) installed = name;
      const dir = join(versions, name);
      if (releaseVersion(dir) === name && completeRelease(dir)) {
        best = dir;
        version = name;
      }
    }
  }
  if (compareVersions(installed, version) === 1) {
    return `Perry ${installed} is missing startup files. Install Perry ${installed} or later, then try again.`;
  }
  const copied = await copyRelease({ home, bundle: best, signal });
  if (!copied || signal?.aborted || completeRelease(current)) return;
  await useRelease({ home, target: copied.target, previous: null });
}

/**
 * `current` pointed at `target`, and the releases other than it and `previous` removed. The release in use chosen
 * again (a setup run again) or no previous release known leaves the other releases in place.
 */
export async function useRelease({ home, target, previous, platform = process.platform }) {
  const current = currentDir(home);
  if (await releaseInUse(home) === target) return;
  if (platform === "win32") {
    // A junction needs no administrator; it is replaced, never renamed over.
    await unlink(current).catch((error) => { if (error?.code !== "ENOENT") throw error; });
    await symlink(target, current, "junction");
  } else {
    // Renamed over the old link, so `current` always names a release.
    const next = `${current}.next`;
    await rm(next, { force: true });
    await symlink(target, next);
    await rename(next, current);
  }
  if (!previous) return;
  for (const name of await readdir(releasesDir(home))) {
    const dir = join(releasesDir(home), name);
    if (dir !== target && dir !== previous) await rm(dir, { recursive: true, force: true }).catch(() => { /* in use (Windows): next time */ });
  }
}

// --- A release from Perry's channel -------------------------------------------------------

/** A whole archive is given this long: a slow connection, but not one that hangs for ever. */
const DOWNLOAD_MS = 20 * 60_000;
/** A download folder left this long ago was cut off (Perry or the app stopped mid-way): no download takes a day. */
const STALE_MS = 24 * 60 * 60_000;

async function get(url, timeoutMs, signal) {
  const limit = signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs);
  let response;
  // A connection the server closed while it sat idle fails the request sent on it before any answer: tried once more,
  // on a new one. A request that was answered, or stopped, is not.
  for (let attempt = 1; !response; attempt++) {
    try {
      response = await fetch(url, { signal: limit });
    } catch (error) {
      if (limit.aborted || attempt >= 2) throw new Error(`${url}: ${error?.cause?.message ?? error?.message ?? error}`, { cause: error });
    }
  }
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`);
  return response;
}

/**
 * What the newest release on the channel at `base` says of itself (release.json): { version, commit, channel }.
 *
 * @param {string} base
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ version: string, commit?: string, channel?: string }>}
 */
export async function newestRelease(base, { signal } = {}) {
  const info = await (await get(`${base}/release.json`, 30_000, signal)).json();
  if (typeof info?.version !== "string" || !VERSION.test(info.version)) throw new Error(`${base}/release.json names no version`);
  return info;
}

/** `url` saved as `file`, `onBytes(received, total)` told as it comes; resolves its SHA-256. */
async function save(url, file, { signal, onBytes }) {
  const response = await get(url, DOWNLOAD_MS, signal);
  const total = Number(response.headers.get("content-length")) || 0;
  const hash = createHash("sha256");
  let received = 0;
  const tap = new Transform({
    transform(chunk, _encoding, next) {
      hash.update(chunk);
      received += chunk.length;
      onBytes?.(received, total);
      next(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), tap, createWriteStream(file), { signal });
  return hash.digest("hex");
}

/** `program args`, without holding up this process (Perry, or the app, goes on meanwhile): its exit code and errors. */
function run(program, args) {
  return new Promise((done) => {
    const child = spawn(program, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let output = "";
    child.stderr.on("data", (chunk) => { output = (output + chunk).slice(-2000); });
    child.on("error", (error) => done({ code: null, output: error.message }));
    child.on("close", (code) => done({ code, output }));
  });
}

/** Windows' own tar (bsdtar), which unpacks a zip; anywhere else, the system's. */
const tarProgram = (platform) => platform === "win32" ? join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/**
 * This computer's processor, as releases are named: arm64 for a program run under Rosetta on an Apple Silicon Mac
 * (an Intel build of the app, or of Node), whose process.arch says x64. Releases carry their own Node, so the arm64
 * one runs natively whatever started it. A real Intel Mac stays x64, which no release is built for.
 */
export function nativeArch(platform = process.platform, arch = process.arch) {
  if (platform !== "darwin" || arch !== "x64") return arch;
  try {
    return execFileSync("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim() === "1" ? "arm64" : arch;
  } catch {
    // No sysctl answer: taken as an Intel Mac.
    return arch;
  }
}

/**
 * Release `version` from `base` (its channel's download address) in <home>/runtime/versions/<version>, unless it is
 * there already; resolves that folder. Throws, saying why, when it can't be got whole: the folder is then left as it
 * was, and nothing else is touched. `note(line)` hears each step, `onBytes(received, total)` the download.
 *
 * @param {{ home: string, base: string, version: string, note?: (line: string) => void, onBytes?: (received: number, total: number) => void, signal?: AbortSignal, platform?: NodeJS.Platform, arch?: string }} options
 * @returns {Promise<string>}
 */
export async function downloadRelease({ home, base, version, note = () => {}, onBytes, signal, platform = process.platform, arch = nativeArch(platform) }) {
  const name = archiveName(platform, arch);
  if (!name && platform === "darwin" && arch === "x64") throw new Error("Perry needs a Mac with Apple Silicon (M1 or later), so there are no new releases for this Intel Mac.");
  if (!name) throw new Error(`There is no Perry release for ${platform}-${arch}.`);
  const versions = releasesDir(home);
  const target = join(versions, version);
  if (completeRelease(target) && releaseVersion(target) === version) {
    note(`Perry ${version} is in Perry's folder already`);
    return target;
  }
  // Beside the releases rather than among them, so a release's folder is only ever a whole one, and on the same disk,
  // so it moves in by renaming.
  const runtime = dirname(versions);
  mkdirSync(runtime, { recursive: true });
  for (const entry of readdirSync(runtime)) {
    const old = join(runtime, entry);
    try { if (entry.startsWith(".update-") && Date.now() - statSync(old).mtimeMs > STALE_MS) rmSync(old, { recursive: true, force: true }); } catch { /* gone, or held: next time */ }
  }
  const work = join(runtime, `.update-${randomBytes(6).toString("hex")}`);
  mkdirSync(work, { recursive: true });
  try {
    const sums = await (await get(`${base}/SHA256SUMS`, 60_000, signal)).text();
    const want = sums.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).find(([, file]) => file === name || file === `*${name}`)?.[0]?.toLowerCase();
    if (!want) throw new Error(`The release's checksums don't list ${name}.`);
    note(`downloading ${name}`);
    const archive = join(work, name);
    if (await save(`${base}/${name}`, archive, { signal, onBytes }) !== want) throw new Error(`${name} didn't match its checksum. Try again; if it happens again, tell us.`);
    note(`unpacking ${name}`);
    const unpacked = join(work, "x");
    mkdirSync(unpacked);
    const unpack = await run(tarProgram(platform), [platform === "win32" ? "-xf" : "-xzf", archive, "-C", unpacked]);
    if (unpack.code !== 0) throw new Error(`Couldn't unpack ${name}: ${(unpack.output || `exit ${unpack.code}`).trim().slice(-300)}`);
    const dir = join(unpacked, "perry");
    const named = releaseVersion(dir);
    if (!completeRelease(dir)) throw new Error(`${name} is not a release of Perry.`);
    // The channel moved on between the look and the download: what was asked for is gone, and the newer one is for the next look.
    if (named !== version) throw new Error(`The newest release changed while it downloaded (Perry ${named}, not ${version}). Try again.`);
    mkdirSync(versions, { recursive: true });
    rmSync(`${target}.partial`, { recursive: true, force: true });
    renameSync(dir, `${target}.partial`);
    rmSync(target, { recursive: true, force: true });
    renameSync(`${target}.partial`, target);
    note(`Perry ${version} is in Perry's folder`);
    return target;
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
