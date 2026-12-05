/**
 * A newer release of Perry prebuilt, got from his channel (pet/desktop/version.js) into Perry's folder as install.sh
 * and install.ps1 put one there: this computer's perry command archive, checked against the release's SHA256SUMS,
 * unpacked, and moved in whole as <home>/runtime/versions/<version>. Nothing running changes: `perry update`
 * (scripts/perry.ts) then stops Perry, points runtime/current at it and starts him on it.
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { releasesDir, releaseVersion } from "../pet/desktop/release.js";
import { archiveName } from "../pet/desktop/version.js";

/** A whole archive is given this long: a slow connection, but not one that hangs for ever. */
const DOWNLOAD_MS = 20 * 60_000;

async function get(url: string, timeoutMs: number): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`);
  return response;
}

/** `url` saved as `file`; resolves its SHA-256. */
async function save(url: string, file: string): Promise<string> {
  const response = await get(url, DOWNLOAD_MS);
  const hash = createHash("sha256");
  const tap = new Transform({ transform(chunk, _encoding, next) { hash.update(chunk); next(null, chunk); } });
  await pipeline(Readable.fromWeb(response.body as ReadableStream<Uint8Array>), tap, createWriteStream(file));
  return hash.digest("hex");
}

/** A download folder left this long ago was cut off (Perry stopped mid-way): no download takes a day. */
const STALE_MS = 24 * 60 * 60_000;

/** `program args`, without holding up this process (`perry run` keeps Perry going meanwhile): its exit code and errors. */
function run(program: string, args: string[]): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(program, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let output = "";
    child.stderr.on("data", (chunk) => { output = (output + chunk).slice(-2000); });
    child.on("error", (error) => done({ code: null, output: error.message }));
    child.on("close", (code) => done({ code, output }));
  });
}

/** Windows' own tar (bsdtar), which unpacks a zip; anywhere else, the system's. */
const tarProgram = () => process.platform === "win32" ? join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/**
 * Release `version` from `base` (the channel's download address) in <home>/runtime/versions/<version>, unless it is
 * there already; resolves that folder. Throws, saying why, when it can't be got whole: the folder is then left as it
 * was, and nothing else is touched.
 */
export async function downloadRelease({ home, base, version, note = () => {} }: { home: string; base: string; version: string; note?: (line: string) => void }): Promise<string> {
  const name = archiveName();
  if (!name) throw new Error(`There is no Perry release for ${process.platform}-${process.arch}.`);
  const versions = releasesDir(home);
  const target = join(versions, version);
  if (existsSync(join(target, "scripts", "perry.mjs")) && releaseVersion(target) === version) {
    note(`Perry ${version} is in Perry's folder already`);
    return target;
  }
  // Beside the releases rather than among them, so a release's folder is only ever a whole one, and on the same disk,
  // so it moves in by renaming.
  const runtime = join(home, "runtime");
  mkdirSync(runtime, { recursive: true });
  for (const name of readdirSync(runtime)) {
    const old = join(runtime, name);
    try { if (name.startsWith(".update-") && Date.now() - statSync(old).mtimeMs > STALE_MS) rmSync(old, { recursive: true, force: true }); } catch { /* gone, or held: next time */ }
  }
  const work = join(runtime, `.update-${randomBytes(6).toString("hex")}`);
  mkdirSync(work, { recursive: true });
  try {
    const sums = await (await get(`${base}/SHA256SUMS`, 60_000)).text();
    const want = sums.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).find(([, file]) => file === name || file === `*${name}`)?.[0]?.toLowerCase();
    if (!want) throw new Error(`The release's checksums don't list ${name}.`);
    note(`downloading ${name}`);
    const archive = join(work, name);
    if (await save(`${base}/${name}`, archive) !== want) throw new Error(`${name} didn't match its checksum. Try again; if it happens again, tell us.`);
    note(`unpacking ${name}`);
    const unpacked = join(work, "x");
    mkdirSync(unpacked);
    const unpack = await run(tarProgram(), [process.platform === "win32" ? "-xf" : "-xzf", archive, "-C", unpacked]);
    if (unpack.code !== 0) throw new Error(`Couldn't unpack ${name}: ${(unpack.output || `exit ${unpack.code}`).trim().slice(-300)}`);
    const dir = join(unpacked, "perry");
    const named = releaseVersion(dir);
    if (!existsSync(join(dir, "scripts", "perry.mjs")) || !named) throw new Error(`${name} is not a release of Perry.`);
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
