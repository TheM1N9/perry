/**
 * The tools Perry's server runs on, kept in Perry's own folder so a computer
 * needs none of them installed: Node.js (the dashboard), Bun (Perry's own
 * scripts and the runner) and pnpm (Perry's packages), and Perry himself. The
 * desktop app's setup (setup.js) gets them, as T3 Code's desktop app manages
 * its Codex (apps/server/src/provider/CodexInstallation.ts): one pinned
 * release per system, its checksum written here, checked as it downloads,
 * unpacked into a folder of its own beside the one in use, tried, and only
 * then swapped in. A failed or cancelled download leaves what was there.
 *
 *   <home>/runtime/node/   Node.js, from nodejs.org (SHA-256 from its SHASUMS256.txt)
 *   <home>/runtime/bun/    Bun, its npm package for this system (SHA-512 from the npm registry)
 *   <home>/runtime/pnpm/   pnpm, its npm package for this system (SHA-512 from the npm registry)
 *   <home>/app/            Perry's source at the commit this app was built from
 *
 * Each tool's folder holds .install-complete.json once it is whole; one
 * without it is unpacked again. PERRY_SETUP_MANIFEST names a JSON file with
 * other addresses and checksums in the same shape (a mirror, or the
 * end-to-end check's stand-ins, artifacts/onboarding): nothing is fetched
 * without a checksum to hold it to, except Perry's source, which GitHub
 * names by commit.
 *
 * Nothing here needs admin rights or writes outside <home>.
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const NODE = "22.23.5";
const BUN = "1.4.5";
const PNPM = "10.33.0";
/** The oldest macOS the pinned tools run on, as its Darwin release: 22 is macOS 13, the minimum Bun's binaries are built for. */
export const MIN_DARWIN = 22;
const nodeDist = (name) => `https://nodejs.org/dist/v${NODE}/node-v${NODE}-${name}`;
const npmPackage = (scope, name, version) => `https://registry.npmjs.org/${scope}/${name}/-/${name}-${version}.tgz`;

/** Where Perry's source comes from when the app names no commit (run from a pet-only checkout). */
export const SOURCE_REPO = "TheM1N9/perry";
const RECORD = ".install-complete.json";
/** A download bigger than this is not what was asked for. */
const MAX_BYTES = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

/**
 * One release of each tool per system ("<platform>-<arch>"), with the checksum it must match. `bin` is the folder
 * that goes on PATH and `exe` the program in it, relative to the tool's folder, once its archive is unpacked one
 * level down (--strip-components=1).
 */
export const PINS = {
  node: {
    label: "Node.js",
    version: NODE,
    bin: { posix: "bin", win32: "" },
    exe: { posix: "node", win32: "node.exe" },
    files: {
      "darwin-arm64": { url: nodeDist("darwin-arm64.tar.gz"), sha256: "e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d" },
      "darwin-x64": { url: nodeDist("darwin-x64.tar.gz"), sha256: "c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422" },
      "linux-arm64": { url: nodeDist("linux-arm64.tar.gz"), sha256: "8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3" },
      "linux-x64": { url: nodeDist("linux-x64.tar.gz"), sha256: "c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1" },
      "win32-arm64": { url: nodeDist("win-arm64.zip"), sha256: "c1856817f611738c77534efbff8a5a17990593eab24046bc8d2c23a77a160d13" },
      "win32-x64": { url: nodeDist("win-x64.zip"), sha256: "4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3" },
    },
  },
  bun: {
    label: "Bun",
    version: BUN,
    bin: { posix: "bin", win32: "bin" },
    exe: { posix: "bun", win32: "bun.exe" },
    files: {
      "darwin-arm64": { url: npmPackage("@oven", "bun-darwin-aarch64", BUN), sha512: "4MIFXHmctH2EhAxLXm2/qxNtv17dFtLJylvaOCsrgq6KSqHTs6eW5YSrJjRbJxYUJaR901fsN8JfZOa+CsWpWQ==" },
      "darwin-x64": { url: npmPackage("@oven", "bun-darwin-x64", BUN), sha512: "qkLPMGHZM9NI6CeHTWwVezzmlo6cC4Ta7yUAjYIWXS366qQcOlcp75t2uZyiuVRBMPS0h9qE0tCcvCHGaFqjJg==" },
      "linux-arm64": { url: npmPackage("@oven", "bun-linux-aarch64", BUN), sha512: "4BXmsSKnjOrlGWqZV4x/oWa7AVoR+B6lCXddMzOAXBIm3t50eslg9wb66gmtW1AamEQ1l1CDvmmruysEhqOWMg==" },
      "linux-x64": { url: npmPackage("@oven", "bun-linux-x64", BUN), sha512: "IWX9BELoGHAUtMonkeSaNaZwXzRk+oDw6Mk+HBFXd3KHYIBNBsIGRupMZPcgNoDbJpLu6gAJjIoIVPZtt1aJ1g==" },
      "win32-arm64": { url: npmPackage("@oven", "bun-windows-aarch64", BUN), sha512: "MiPFZnBNDnBXgr1oONc5pizC4fOLjnIOfNkYdFEnWzLmoFTg86naZIG3SvS7d/GglpQSAnCKMAzSjI/TAckiRw==" },
      "win32-x64": { url: npmPackage("@oven", "bun-windows-x64", BUN), sha512: "FNvply651vcE/GHgNWz6mZvhmkwBuu8Hw54oNzA+CQog+HW+542rXQmZqNHRkFxazD9L3xi+iTtvO3engAgJfw==" },
    },
  },
  pnpm: {
    label: "pnpm",
    version: PNPM,
    bin: { posix: "", win32: "" },
    exe: { posix: "pnpm", win32: "pnpm.exe" },
    files: {
      "darwin-arm64": { url: npmPackage("@pnpm", "macos-arm64", PNPM), sha512: "3w9Pqpw0swnAbnEdAKumMuKj+TPaGratnqC49bC41vjR1pNs0UMwVdOxiIROUMQy5OHKPx0IH/wOOP0hkhJd+g==" },
      "darwin-x64": { url: npmPackage("@pnpm", "macos-x64", PNPM), sha512: "SBeiLjU/9ORMIXAMsD6+Ltaaesniwh49FeFcG6kA64Zxr30U9SyzeZDnNOyWCGFjHeCmGfzCnSpNEN4VNo827g==" },
      "linux-arm64": { url: npmPackage("@pnpm", "linux-arm64", PNPM), sha512: "oYb5NxEyImqaTkLVX/7jL59m9Vfmd07iLWzr4Pg2LIk4XEtAllNcnksNHcp5Uf+lFk/BggtpOdvC84TG3VnbFw==" },
      "linux-x64": { url: npmPackage("@pnpm", "linux-x64", PNPM), sha512: "JYD2GXDF2roKpvTg5s032lYcUcT9lMedYlzxoqitWTjKlkMhl2gXRYpiDHdi2mWC5nFOJYlgYbUuy6jh3rXhng==" },
      "win32-arm64": { url: npmPackage("@pnpm", "win-arm64", PNPM), sha512: "8X3NQqmfNVZ+dCu+EfD7ZkAgDgIKKdAgBBKcvhvMoMJq/nWHOfqDLxewE9TQ7qzVLuUKG/9b/xBVRVjdtDOm0w==" },
      "win32-x64": { url: npmPackage("@pnpm", "win-x64", PNPM), sha512: "wiPVvxmTuB6FFn+rZ4FfSk1WTn+cxiQ7MTJEEz1k9VZLN/yZujGrv/WLYH2JcwzVTgObfmQuBKeNgEUavEL0Qg==" },
    },
  },
};

export const TOOLS = /** @type {const} */ (["node", "bun", "pnpm"]);

/**
 * The pins, with what PERRY_SETUP_MANIFEST says instead where it says it. `source` is where Perry's own files come
 * from: GitHub's archive of `commit` (this app's, else main), or the manifest's `source.url` with its checksum.
 */
export function manifest({ env = process.env, commit } = {}) {
  let extra = {};
  if (env.PERRY_SETUP_MANIFEST) extra = JSON.parse(readFileSync(env.PERRY_SETUP_MANIFEST, "utf8"));
  const tools = Object.fromEntries(TOOLS.map((tool) => [tool, { ...PINS[tool], ...(extra[tool] ?? {}), files: { ...PINS[tool].files, ...(extra[tool]?.files ?? {}) } }]));
  const ref = commit || "main";
  const source = extra.source ?? { ref, url: `https://codeload.github.com/${SOURCE_REPO}/tar.gz/${ref}` };
  return { ...tools, source };
}

export const systemKey = (platform = process.platform, arch = process.arch) => `${platform}-${arch}`;
const side = (platform) => platform === "win32" ? "win32" : "posix";

/** Where each tool lives under Perry's home. */
export const runtimeDir = (home) => join(home, "runtime");
export const toolDir = (home, tool) => join(runtimeDir(home), tool);
/** Perry's own files, when the desktop app set him up. */
export const appDir = (home) => join(home, "app");

/** The folders to put first on PATH for Perry's tools, those that are whole. */
export function binDirs(home, platform = process.platform) {
  return TOOLS.filter((tool) => existsSync(join(toolDir(home, tool), RECORD))).map((tool) => join(toolDir(home, tool), PINS[tool].bin[side(platform)]));
}

/** The program of a tool Perry has, else null. */
export function toolPath(home, tool, platform = process.platform) {
  const dir = toolDir(home, tool);
  return existsSync(join(dir, RECORD)) ? join(dir, PINS[tool].bin[side(platform)], PINS[tool].exe[side(platform)]) : null;
}

/** PATH with Perry's tools first, as his commands are run from the app. */
export function withTools(home, env = process.env, platform = process.platform) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const dirs = binDirs(home, platform);
  return { ...env, [key]: [...dirs, env[key] ?? ""].filter(Boolean).join(platform === "win32" ? ";" : ":") };
}

/** Whether a tool's folder holds the version that is wanted. */
export function installed(home, tool, version) {
  try {
    return JSON.parse(readFileSync(join(toolDir(home, tool), RECORD), "utf8")).version === version;
  } catch {
    // Not there, or half written: unpacked again.
    return false;
  }
}

/** A program run to its end, with what it printed. */
export function runProgram(command, args, { cwd, env, signal, timeoutMs = 60_000, onOutput } = {}) {
  return new Promise((resolve) => {
    let output = "";
    let child;
    // Ended already: an abort that came before would never reach the program.
    if (signal?.aborted) return resolve({ code: null, output: "" });
    try {
      child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    } catch (error) {
      resolve({ code: null, output: error instanceof Error ? error.message : String(error) });
      return;
    }
    const keep = (chunk) => {
      output = `${output}${chunk}`.slice(-64_000);
      onOutput?.(output);
    };
    const stop = () => {
      try {
        if (process.platform === "win32") spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        else process.kill(-child.pid, "SIGTERM");
      } catch {
        // Gone already.
        child.kill();
      }
    };
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.once("error", (error) => { keep(error.message); });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve({ code, output });
    });
  });
}

/** Windows' own tar (bsdtar, which also opens .zip), not one a Git install put first on PATH. */
const tarProgram = (platform = process.platform) => platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/** Thrown with words the owner can act on; `retry` says whether trying again may help. */
export class SetupError extends Error {
  constructor(message, { retry = true, details } = {}) {
    super(message);
    this.retry = retry;
    this.details = details;
  }
}

/**
 * `url` saved to `file`, held to its checksum as it arrives. `onBytes(received, total)` as it goes. A checksum that
 * does not match, a download too big or cut short, all throw, and the file is removed.
 */
export async function download(fetch, url, file, { sha256, sha512, signal, onBytes, what }) {
  const hash = createHash(sha512 ? "sha512" : "sha256");
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), ...(signal ? [signal] : [])]), redirect: "follow" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SetupError(`Couldn't download ${what}. Check this computer's internet connection, then try again.`, { details: String(error?.cause?.message ?? error?.message ?? error) });
  }
  if (!response.ok || !response.body) throw new SetupError(`Couldn't download ${what} (the server answered ${response.status}). Try again in a little while.`);
  const total = Number(response.headers.get("content-length")) || 0;
  let received = 0;
  const counted = Readable.fromWeb(response.body).on("data", (chunk) => {
    received += chunk.length;
    hash.update(chunk);
    if (received > MAX_BYTES) counted.destroy(new SetupError(`The ${what} download was far bigger than it should be, so it was stopped. Nothing was installed.`));
    onBytes?.(received, total);
  });
  try {
    await pipeline(counted, createWriteStream(file));
  } catch (error) {
    rmSync(file, { force: true });
    if (signal?.aborted || error instanceof SetupError) throw error;
    throw new SetupError(`The ${what} download was interrupted. Check this computer's internet connection, then try again.`, { details: String(error?.message ?? error) });
  }
  const got = hash.digest(sha512 ? "base64" : "hex");
  const want = sha512 ?? sha256;
  if (want && got !== want.replace(/^sha512-/, "")) {
    rmSync(file, { force: true });
    throw new SetupError(`The ${what} download didn't match its checksum, so nothing was installed. Try again; if it happens again, your network may be changing downloads.`, { details: `expected ${want}, got ${got}` });
  }
}

/** An archive's entries, refused when one would land outside the folder it is unpacked in. */
async function checkEntries(archive, { signal, platform }) {
  const listed = await runProgram(tarProgram(platform), ["-tf", archive], { signal, timeoutMs: 120_000 });
  if (listed.code !== 0) throw new SetupError("The download couldn't be opened. Try again.", { details: listed.output.slice(-2000) });
  const bad = listed.output.split(/\r?\n/).filter(Boolean).find((name) => /^([/\\]|[A-Za-z]:)/.test(name) || name.split(/[/\\]/).includes(".."));
  if (bad) throw new SetupError("The download holds files that would land outside Perry's folder, so it was not unpacked.", { retry: false, details: bad });
}

async function unpack(archive, into, { signal, platform }) {
  await checkEntries(archive, { signal, platform });
  mkdirSync(into, { recursive: true });
  const unpacked = await runProgram(tarProgram(platform), ["-xf", archive, "-C", into, "--strip-components=1"], { signal, timeoutMs: 10 * 60_000 });
  if (unpacked.code !== 0) throw new SetupError("The download couldn't be unpacked. Check there is free space on this computer, then try again.", { details: unpacked.output.slice(-2000) });
}

/** `next` put where `target` is, the old one moved aside first and removed after; on Windows a file in use is waited for a moment. */
async function swapIn(next, target) {
  const old = `${target}.old-${randomBytes(4).toString("hex")}`;
  const rename = async (from, to) => {
    for (let tries = 10; ; tries--) {
      try { return renameSync(from, to); } catch (error) {
        if (tries <= 1 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  };
  if (existsSync(target)) await rename(target, old);
  try {
    await rename(next, target);
  } catch (error) {
    if (existsSync(old)) await rename(old, target);
    throw error;
  }
  rmSync(old, { recursive: true, force: true });
}

/**
 * One of Perry's tools (TOOLS) in his home, at the pinned version for this system: nothing to do when it is there,
 * else downloaded, checked, unpacked beside the one in use, run once to see it works, and swapped in. `onProgress`
 * hears { received, total } as it downloads, then { phase: "unpacking" | "checking" }.
 */
export async function ensureTool(fetch, home, tool, { pins, signal, onProgress, platform = process.platform, arch = process.arch } = {}) {
  const pin = pins[tool];
  if (installed(home, tool, pin.version)) return { version: pin.version, fresh: false };
  const file = pin.files[systemKey(platform, arch)];
  if (!file) throw new SetupError(`${pin.label} has no build for this computer (${platform}, ${arch}), so Perry can't run on it yet.`, { retry: false });
  const root = runtimeDir(home);
  mkdirSync(root, { recursive: true });
  const staging = join(root, `.install-${tool}-${randomBytes(4).toString("hex")}`);
  mkdirSync(staging, { recursive: true });
  try {
    const archive = join(staging, "download");
    await download(fetch, file.url, archive, { sha256: file.sha256, sha512: file.sha512, signal, what: pin.label, onBytes: (received, total) => onProgress?.({ received, total }) });
    onProgress?.({ phase: "unpacking" });
    const unpacked = join(staging, "tool");
    await unpack(archive, unpacked, { signal, platform });
    rmSync(archive, { force: true });
    onProgress?.({ phase: "checking" });
    const program = join(unpacked, pin.bin[side(platform)], pin.exe[side(platform)]);
    const ran = await runProgram(program, ["--version"], { signal, timeoutMs: 60_000 });
    if (ran.code !== 0 || !ran.output.includes(pin.version)) {
      throw new SetupError(`The ${pin.label} that was downloaded doesn't run on this computer.`, { retry: false, details: ran.output.slice(-2000) });
    }
    writeFileSync(join(unpacked, RECORD), `${JSON.stringify({ version: pin.version, url: file.url, checksum: file.sha512 ?? file.sha256 })}\n`);
    await swapIn(unpacked, toolDir(home, tool));
    return { version: pin.version, fresh: true };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Whether Perry's own files are in `dir`. */
export const isCheckout = (dir) => existsSync(join(dir, "scripts", "perry.ts")) && existsSync(join(dir, "package.json"));

/**
 * Perry's source in <home>/app: left as it is when it is there (his settings live in it), else downloaded from
 * `source` and unpacked. `onProgress` as for ensureTool.
 */
export async function ensureSource(fetch, home, { source, signal, onProgress, platform = process.platform }) {
  const target = appDir(home);
  if (isCheckout(target)) return { fresh: false };
  const root = runtimeDir(home);
  mkdirSync(root, { recursive: true });
  const staging = join(root, `.install-perry-${randomBytes(4).toString("hex")}`);
  mkdirSync(staging, { recursive: true });
  try {
    const archive = join(staging, "download.tar.gz");
    await download(fetch, source.url, archive, { sha256: source.sha256, signal, what: "Perry", onBytes: (received, total) => onProgress?.({ received, total }) });
    onProgress?.({ phase: "unpacking" });
    const unpacked = join(staging, "perry");
    await unpack(archive, unpacked, { signal, platform });
    if (!isCheckout(unpacked)) throw new SetupError("What was downloaded isn't Perry. Try again in a little while.", { retry: false });
    writeFileSync(join(unpacked, ".perry-source.json"), `${JSON.stringify({ ref: source.ref ?? null, url: source.url })}\n`);
    await swapIn(unpacked, target);
    return { fresh: true };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
