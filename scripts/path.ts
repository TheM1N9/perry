/**
 * The PATH of a `perry` command that no terminal started, above all the desktop app's Start, Restart and Update. An app
 * opened from the Finder, the Dock or a Linux launcher has little more than the system's folders on its PATH: no
 * Homebrew, no Node from a version manager, no engine in ~/.local/bin. The background service keeps the PATH of the
 * `perry start` that writes it (service.ts), so what is missing here would be missing from Perry.
 *
 * Put together from, in this order, each folder once:
 *
 *   1. Perry's own tools, which come first for Perry alone (perry.ts, ownBins)
 *   2. folders someone put on this command's PATH on purpose: none of the system's, nor any the service has already
 *   3. the PATH the service has now, unless it is as bare as the app's: one that works is added to, never reordered
 *   4. the owner's terminal's: their login shell is asked, as T3 Code's and VS Code's desktop apps do
 *   5. the folders tools are usually in, for a shell that doesn't answer
 *   6. the system's, as this command had them
 *
 * A command run in a terminal keeps the PATH it has. So does Windows, where a program gets the owner's whole PATH
 * however it is opened, and the service keeps none of its own.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { HOME } from "../runner/home";
import { writtenPath } from "./service";

/** How long the owner's shell gets to start: some load a version manager or two, and some never finish. */
const SHELL_MS = 10_000;
/** What is kept of what it prints: far more than any PATH, however much else its startup files say. */
const SHELL_KEPT = 256 * 1024;

/** The folders every program has on its PATH, whoever opens it. A PATH of only these says nothing about the owner's tools. */
const SYSTEM = new Set([
  "/usr/local/bin", "/usr/local/sbin", "/usr/bin", "/usr/sbin", "/bin", "/sbin",
  "/usr/local/games", "/usr/games", "/snap/bin", "/var/lib/snapd/snap/bin",
]);

/** Where tools are when only a shell's startup files say so: install.sh's find_existing, and nvm's Nodes, newest first. */
function usualBins(): string[] {
  const at = (...parts: string[]) => join(homedir(), ...parts);
  const nvm = at(".nvm", "versions", "node");
  let nodes: string[] = [];
  try { nodes = readdirSync(nvm).sort((a, b) => b.localeCompare(a, "en", { numeric: true })).map((version) => join(nvm, version, "bin")); } catch { /* no nvm */ }
  return [
    "/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", at(".local", "bin"), at(".bun", "bin"), at(".volta", "bin"), at(".asdf", "shims"),
    at(".local", "share", "mise", "shims"), at(".local", "share", "pnpm"), at("Library", "pnpm"),
    at(".local", "share", "fnm", "aliases", "default", "bin"), at("Library", "Application Support", "fnm", "aliases", "default", "bin"),
    ...nodes, at(".npm-global", "bin"), at(".opencode", "bin"), join(HOME, "npm", "bin"),
  ].filter((dir) => existsSync(dir));
}

/**
 * PATH as a new terminal of the owner's has it, or "" when their shell doesn't say within SHELL_MS. Startup files may
 * print anything, ask for a terminal, leave programs running or never end: PATH is read from between two marks, as soon
 * as both are there, and a shell out of time is ended with whatever it started. It has no terminal to wait on, being in
 * a session of its own.
 */
function shellPath(): Promise<string> {
  const shell = [process.env.SHELL, userInfo().shell, process.platform === "darwin" ? "/bin/zsh" : "/bin/bash"].find((file) => file && isAbsolute(file) && existsSync(file));
  if (!shell) return Promise.resolve("");
  return new Promise((resolve) => {
    const mark = randomUUID();
    // sh prints it, so that fish, whose own $PATH is a list, answers like the others.
    const child = spawn(shell, ["-ilc", `exec /bin/sh -c 'printf "%s" "${mark}\${PATH}${mark}"'`], {
      cwd: homedir(),
      // Oh My Zsh neither asks to update nor opens tmux.
      env: { ...process.env, TERM: process.env.TERM || "dumb", DISABLE_AUTO_UPDATE: "true", ZSH_TMUX_AUTOSTART: "false", ZSH_TMUX_AUTOSTARTED: "true" },
      stdio: ["ignore", "pipe", "ignore"],
      detached: true,
    });
    let output = "";
    // An interactive shell ignores SIGTERM.
    const end = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); } };
    // In a session of its own, it would outlive this command, ended meanwhile (the app quitting).
    const ended = (signal: NodeJS.Signals) => { end(); process.exit(signal === "SIGINT" ? 130 : 143); };
    const finish = (path: string) => {
      process.off("SIGTERM", ended).off("SIGINT", ended);
      clearTimeout(timer);
      child.stdout.off("data", read);
      // A program the startup files left running may hold it open.
      child.stdout.destroy();
      child.unref();
      resolve(path);
    };
    const timer = setTimeout(() => {
      end();
      finish("");
    }, SHELL_MS);
    process.on("SIGTERM", ended).on("SIGINT", ended);
    const read = (chunk: Buffer) => {
      output = `${output}${chunk}`.slice(-SHELL_KEPT);
      const [, path, rest] = output.split(mark);
      if (rest !== undefined) finish(path);
    };
    child.stdout.on("data", read);
    child.once("error", () => finish(""));
    child.once("close", () => finish(""));
  });
}

/** This process's PATH, and so that of all it starts and of the service it writes, made what the top of this file says. */
export async function useOwnersPath(own: string[]): Promise<void> {
  if (process.platform === "win32" || process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY) return;
  // An AppImage puts its mount on PATH, which goes when the app quits.
  const mount = process.env.APPDIR;
  // fnm gives each shell a link of its own to its Node, gone after a while: the folder it leads to stays.
  const lasting = (dir: string) => { try { return dir.includes("/fnm_multishells/") ? realpathSync(dir) : dir; } catch { return dir; } };
  const split = (path: string) => path.split(":").filter((dir) => isAbsolute(dir) && !(mount && `${dir}/`.startsWith(`${mount}/`))).map(lasting);
  const inherited = split(process.env.PATH ?? "");
  // Folders that aren't there stay where they are: the terminal may name them (macOS has a few), and one left out here
  // would come back further on, and the service be written again for it.
  const written = split(writtenPath());
  const service = written.some((dir) => !SYSTEM.has(dir) && !own.includes(dir) && existsSync(dir)) ? written : [];
  const given = inherited.filter((dir) => !SYSTEM.has(dir) && !service.includes(dir));
  process.env.PATH = [...new Set([...own, ...given, ...service, ...split(await shellPath()), ...usualBins(), ...inherited])].join(":");
}
