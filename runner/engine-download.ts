#!/usr/bin/env bun
/**
 * Install an engine's CLI from the ACP registry (cdn.agentclientprotocol.com)
 * into Perry's own folder for it, ~/.perry/engines/<engine>, with no admin
 * rights: the build the registry lists for this computer is downloaded,
 * checked against its SHA-256 where the registry gives one, unpacked into
 * dist/, and its command put in bin/ (which the runner puts on PATH, home.ts
 * engineBins). A download, unpack or install that fails leaves the CLI that was there.
 *
 *   bun runner/engine-download.ts <engine> <registry id>
 *
 * The runner runs it from Settings → Engines' Install and Update
 * (versions.ts installPlan, through runUpdate). PERRY_ACP_REGISTRY names
 * another registry (tests serve their own).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { engineDir, engineOwnBin } from "./home";
import { acpRegistryUrl } from "./versions";

type Build = { archive: string; cmd: string; sha256?: string };
type Agent = { id: string; version?: string; distribution?: { binary?: Record<string, Build> } };

const [kind, id] = process.argv.slice(2);
if (!kind || !id || !/^[a-z0-9-]+$/.test(kind)) { console.error("Usage: engine-download.ts <engine> <registry id>"); process.exit(2); }
/** Stop here, saying why: what was downloaded or unpacked goes (finally, below). */
const fail = (text: string): never => { throw new Error(text); };

/** This computer as the registry names platforms. */
const target = `${process.platform === "win32" ? "windows" : process.platform}-${arch() === "arm64" ? "aarch64" : "x86_64"}`;
const MB = (bytes: number) => Math.round(bytes / 1048576);
const sweep = (dir: string) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 2 }); } catch { /* still in use: swept next time */ } };
/** bsdtar, which reads zips too: Windows' own (a GNU tar from Git earlier on PATH does not), and macOS's. */
const TAR = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

const root = engineDir(kind);
const download = join(root, "download");
const partial = join(root, "dist.partial");
const dist = join(root, "dist");

try {
  console.log("Looking up the newest release in the ACP registry…");
  const response = await fetch(acpRegistryUrl(), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) fail(`The ACP registry answered ${response.status}.`);
  const agent = ((await response.json()) as { agents?: Agent[] }).agents?.find((item) => item.id === id);
  if (!agent) fail(`The ACP registry no longer lists ${id}.`);
  const build = agent!.distribution?.binary?.[target];
  if (!build) fail(`${id} has no build for this computer (${target}).`);
  const { archive, cmd, sha256 } = build!;
  if (!archive.startsWith("https://") && !process.env.PERRY_ACP_REGISTRY) fail(`${id}'s download is not over HTTPS, so it was not taken.`);

  sweep(download);
  mkdirSync(download, { recursive: true });
  const file = join(download, "archive");
  console.log(`Downloading ${id} ${agent!.version ?? ""}…`.replace(" …", "…"));
  const got = await fetch(archive, { headers: { "accept-encoding": "identity" }, signal: AbortSignal.timeout(20 * 60_000) });
  if (!got.ok || !got.body) fail(`The download failed (${got.status}).`);
  // fetch follows redirects, and one may leave HTTPS.
  if (!got.url.startsWith("https://") && !process.env.PERRY_ACP_REGISTRY) fail(`${id}'s download was redirected off HTTPS, so it was not taken.`);
  const hash = createHash("sha256");
  const out = createWriteStream(file);
  // A write that fails (a full disk) ends the download through the catch below.
  let broken: Error | undefined;
  out.on("error", (error) => { broken = error; out.emit("drain"); });
  let bytes = 0, shown = 0;
  for await (const chunk of got.body as unknown as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
    bytes += chunk.length;
    if (!out.write(chunk) && !broken) await new Promise<void>((done) => out.once("drain", () => done()));
    if (broken) fail(`Could not save the download: ${broken.message}`);
    if (bytes - shown > 10 * 1048576) { shown = bytes; console.log(`Downloaded ${MB(bytes)} MB…`); }
  }
  await new Promise<void>((done, failed) => out.end((error?: Error | null) => error ? failed(error) : done()));
  const digest = hash.digest("hex");
  if (sha256 && digest !== sha256.toLowerCase()) fail(`The download does not match the checksum the ACP registry lists for ${id} (SHA-256 ${digest.slice(0, 12)}…), so it was deleted and not run.`);

  console.log("Unpacking…");
  sweep(partial);
  mkdirSync(partial, { recursive: true });
  const path = new URL(archive).pathname.toLowerCase();
  const command = cmd.replace(/\\/g, "/").replace(/^\.\//, "");
  const program = resolve(partial, ...command.split("/"));
  if (!program.startsWith(resolve(partial) + sep)) fail(`${id}'s command is outside its download.`);
  if (/\.(tar\.gz|tgz|tar\.xz|tar\.bz2|tbz2|tar)$/.test(path)) {
    const ran = spawnSync(TAR, ["-xf", file, "-C", partial], { stdio: "pipe", windowsHide: true });
    if (ran.status !== 0) fail(`Could not unpack ${id}: ${String(ran.stderr ?? ran.error ?? "").trim().slice(0, 300)}`);
  } else if (path.endsWith(".zip")) {
    // GNU tar reads no zips; the registry's Linux builds Perry takes are all tarballs today.
    const ran = process.platform === "linux"
      ? spawnSync("unzip", ["-q", "-o", file, "-d", partial], { stdio: "pipe", windowsHide: true })
      : spawnSync(TAR, ["-xf", file, "-C", partial], { stdio: "pipe", windowsHide: true });
    if ((ran.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" && process.platform === "linux") fail(`${id} comes as a zip, which needs the unzip command: install unzip, then try again.`);
    if (ran.status !== 0) fail(`Could not unpack ${id}: ${String(ran.stderr ?? ran.error ?? "").trim().slice(0, 300)}`);
  } else {
    // The program itself (Muse Code's builds).
    mkdirSync(dirname(program), { recursive: true });
    copyFileSync(file, program);
  }
  if (!existsSync(program)) fail(`${id}'s download has no ${cmd}.`);
  if (process.platform !== "win32") chmodSync(program, 0o755);

  // Into place: the old build goes only once the new one, its command and install.json are all written.
  sweep(`${dist}.old`);
  if (existsSync(dist)) renameSync(dist, `${dist}.old`);
  /** Written whole or not at all, so a failure leaves the file that was there. */
  const put = (file: string, text: string, mode?: number) => {
    const temp = `${file}.partial`;
    try {
      writeFileSync(temp, text, mode === undefined ? undefined : { mode });
      if (mode !== undefined) chmodSync(temp, mode);
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  };
  try {
    renameSync(partial, dist);
    // Its command in bin/, by its own name, running the build in dist/.
    const bin = engineOwnBin(kind);
    mkdirSync(bin, { recursive: true });
    const name = basename(command).replace(/\.(exe|cmd|bat)$/i, "");
    const installed = join(dist, ...command.split("/"));
    if (process.platform === "win32") put(join(bin, `${name}.cmd`), `@echo off\r\n"${installed}" %*\r\n`);
    else put(join(bin, name), `#!/bin/sh\nexec '${installed.replace(/'/g, `'\\''`)}' "$@"\n`, 0o755);
    put(join(root, "install.json"), JSON.stringify({ id, version: agent!.version, target, archive, sha256: digest, at: new Date().toISOString() }, null, 2));
  } catch (error) {
    if (existsSync(`${dist}.old`)) {
      try {
        rmSync(dist, { recursive: true, force: true, maxRetries: 2 });
        renameSync(`${dist}.old`, dist);
      } catch { /* the error below says what failed */ }
    }
    throw error;
  }
  sweep(`${dist}.old`);
  console.log(`Installed ${id} ${agent!.version ?? ""}`.trim());
} catch (error) {
  // Node's fetch sets the network code on the cause, Bun's on the error itself.
  const code = error instanceof Error ? (error.cause as NodeJS.ErrnoException | undefined)?.code ?? (error as NodeJS.ErrnoException).code : undefined;
  const message = error instanceof Error ? error.message : String(error);
  console.error(code && !message.includes(code) ? `${message} (${code})` : message);
  process.exitCode = 1;
} finally {
  sweep(download);
  sweep(partial);
}
