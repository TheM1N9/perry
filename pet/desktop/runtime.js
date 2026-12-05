/**
 * What the desktop app runs Perry's commands with, and what its setup left before the app carried Perry, for moving
 * him off it (setup.js, oldSetup). That setup downloaded Node.js, Bun and pnpm into Perry's folder and his source
 * beside them; a setup now gets a release instead (release.js), which carries its own Node and npm, and the engines
 * an owner installs from Settings run on them, so nothing downloads a Node of its own any more.
 *
 *   <home>/runtime/node/   Node.js, as that setup left it
 *   <home>/runtime/bun/    Bun, which ran Perry's scripts and the runner
 *   <home>/runtime/pnpm/   pnpm, which installed his packages
 *   <home>/app/            Perry's source, built there
 *
 * Each tool's folder held .install-complete.json once it was whole.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const RECORD = ".install-complete.json";

/** Where each of that setup's tools kept its program: `bin` the folder on PATH, `exe` the program in it. */
const LAYOUT = {
  node: { bin: { posix: "bin", win32: "" }, exe: { posix: "node", win32: "node.exe" } },
  bun: { bin: { posix: "bin", win32: "bin" }, exe: { posix: "bun", win32: "bun.exe" } },
  pnpm: { bin: { posix: "", win32: "" }, exe: { posix: "pnpm", win32: "pnpm.exe" } },
};

export const TOOLS = /** @type {const} */ (["node", "bun", "pnpm"]);
const side = (platform) => platform === "win32" ? "win32" : "posix";

/** Where each tool lived under Perry's home. */
export const runtimeDir = (home) => join(home, "runtime");
export const toolDir = (home, tool) => join(runtimeDir(home), tool);
/** Perry's own files, when the desktop app's old setup downloaded him. */
export const appDir = (home) => join(home, "app");

/** The folders to put first on PATH for those tools, those that are whole. */
function binDirs(home, platform = process.platform) {
  return TOOLS.filter((tool) => existsSync(join(toolDir(home, tool), RECORD))).map((tool) => join(toolDir(home, tool), LAYOUT[tool].bin[side(platform)]));
}

/** The program of a tool that setup left, else null. */
export function toolPath(home, tool, platform = process.platform) {
  const dir = toolDir(home, tool);
  return existsSync(join(dir, RECORD)) ? join(dir, LAYOUT[tool].bin[side(platform)], LAYOUT[tool].exe[side(platform)]) : null;
}

/** PATH with those tools first, as that Perry's commands were run from the app. */
export function withTools(home, env = process.env, platform = process.platform) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const dirs = binDirs(home, platform);
  return { ...env, [key]: [...dirs, env[key] ?? ""].filter(Boolean).join(platform === "win32" ? ";" : ":") };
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

/** Thrown with words the owner can act on; `retry` says whether trying again may help. */
export class SetupError extends Error {
  constructor(message, { retry = true, details } = {}) {
    super(message);
    this.retry = retry;
    this.details = details;
  }
}
