import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// The desktop helper (Mac.swift) without Electron, so the call detector (notice-calls.js) can find it too.
const run = promisify(execFile);
const folder = dirname(fileURLToPath(import.meta.url)).replace(/app\.asar([/\\])/, "app.asar.unpacked$1");

// Release builds contain the signed executable. Source installs build a private copy once per source change.
export async function macHelper(home, signal) {
  const binary = join(folder, "perry-computer");
  if (await access(binary).then(() => true, () => false)) return binary;
  const source = join(folder, "Mac.swift");
  const digest = createHash("sha256").update(await readFile(source)).digest("hex");
  const cache = join(home, "computer");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const path = join(cache, digest);
  if (await access(path).then(() => true, () => false)) return path;
  const temp = path + "." + randomUUID();
  try {
    await run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", source, "-o", temp], { signal, timeout: 20000 });
    await rename(temp, path);
  } catch (error) {
    signal.throwIfAborted();
    if (error.killed) throw new Error("Building the desktop helper took too long. Try again.");
    if (error.code === "ENOENT" || /unable to find utility|install requested|developer path/i.test(error.stderr ?? "")) {
      throw new Error("Building the desktop helper needs Xcode Command Line Tools. Install them or use the Perry desktop app.");
    }
    throw new Error("Could not build the desktop helper. Check disk space and the installed Swift tools.");
  } finally { await rm(temp, { force: true }); }
  return path;
}

