#!/usr/bin/env bun
/**
 * `perry` — Perry's one command.
 *
 *   perry setup     set Perry up, or check it, and leave it running: your bot
 *                   and the engine you choose to think with (--engine names
 *                   it where there is no one to ask), the dashboard built,
 *                   Perry running in the background from login on, and the
 *                   dashboard opened, already unlocked
 *   perry start     start Perry in the background (installing the service if need be)
 *   perry stop      stop it
 *   perry status    whether it is running, and where the dashboard is
 *   perry logs      follow service logs (--no-follow shows recent lines once)
 *   perry open      start Perry if needed and open the unlocked dashboard
 *   perry remote    an https address for your phone, over Tailscale (scripts/remote.ts)
 *   perry update    pull the latest Perry, install, rebuild, restart
 *   perry doctor    check this machine and Perry's server
 *   perry pair      a new pairing code for Telegram
 *   perry pet       Perry on your desktop, with your to-dos (scripts/pet.ts)
 *   perry desktop   Perry's desktop app: the dashboard window and tray (pet/desktop)
 *   perry run       run Perry in this terminal instead of the background
 *   perry uninstall stop Perry starting at login, keeping its files or removing them from this computer
 *
 * The runner (the engines on this machine) and the dashboard (a production build of
 * the Next.js app, on PERRY_PORT, 7377 unless set) run together under `perry
 * run`, which restarts either if it dies, and does the updates the dashboard
 * asks for (selfUpdate). The service installed at login runs
 * exactly that. The `perry` on PATH is a small launcher in ~/.perry/bin that
 * runs this file from its checkout, whatever folder you are in.
 *
 * Prebuilt (the release archive, or the desktop app: scripts/build-artifact.mjs), this file is bundled as
 * scripts/perry.mjs for Node, the dashboard is Next's standalone server.js, already built, and the settings a
 * checkout keeps in .env.local are in ~/.perry/settings.env. Updating comes from releases, not git.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import type { Readable } from "node:stream";
import { z } from "zod";
import { releaseFeed, standing, type UpdateRequest, type UpdateResult } from "../convex/lib/checkout";
import { compileCacheDir, trimCompileCache } from "../pet/compile-cache.js";
import { downloadRelease, releaseInUse, releaseProgram, releasesDir, releaseVersion, useRelease } from "../pet/desktop/release.js";
import { listensOnNetwork, networkAccessHint, reachableAddresses } from "../convex/lib/devices";
import { HOME, isPrebuilt, noteStopped, PATHS, perryFile, readRunnerConfig, runtimeBins, steady, writeRunnerConfig } from "../runner/home";
import { bold, DASHBOARD_ENV, DASHBOARD_NODE_FLAGS, dim, done, green, isEntry, red, run, spinner, tail, yellow } from "./lib";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Perry from the prebuilt artifact rather than a checkout: nothing to install or build, and no git. */
export const PREBUILT = isPrebuilt(REPO);
// Set before anything reads the settings, and inherited by all Perry starts: the service, the runner, the dashboard.
if (PREBUILT) process.env.PERRY_ENV_FILE ||= join(HOME, "settings.env");
// A release's own Node and npm (scripts/pack-cli.ts) first on PATH, by the link to the release in use, for all Perry
// starts: an engine installed with npm, and one that is a Node script (#!/usr/bin/env node), on a computer with no
// Node of its own. The service on Windows keeps no PATH of its own, so this is where it gets it too.
const RELEASE_BIN = PREBUILT && !process.versions.bun && !process.versions.electron && existsSync(join(dirname(process.execPath), process.platform === "win32" ? "npm.cmd" : "npm"))
  ? steady(dirname(process.execPath)) : null;
if (RELEASE_BIN) {
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const own = RELEASE_BIN;
  const rest = (process.env[key] ?? "").split(delimiter).filter((dir) => dir && dir !== own && dir !== dirname(process.execPath));
  process.env[key] = [own, ...rest].join(delimiter);
}
/**
 * Where the dashboard listens: PERRY_PORT, the environment's, else his settings', else 7377. Prebuilt, his settings
 * are read here: Bun loads a checkout's .env.local into the environment, and Node, prebuilt, loads nothing.
 */
export const PORT = Number(process.env.PERRY_PORT ?? (PREBUILT ? settingsPort(process.env.PERRY_ENV_FILE!) : undefined) ?? 7377);
function settingsPort(file: string): string | undefined {
  try { return /^\s*PERRY_PORT\s*=\s*(\d+)\s*$/m.exec(readFileSync(file, "utf8"))?.[1]; } catch { return undefined; }
}
const BIN_DIR = join(HOME, "bin");
const NEXT_CLI = join(REPO, "node_modules", "next", "dist", "bin", "next");
const BUILD_ID = join(REPO, ".next", "BUILD_ID");

const say = (text = "") => console.log(text);

/**
 * Packages the runner and the dashboard can't start without. A checkout whose node_modules went (a disk cleanup) had both
 * dying at once, retried forever, while status said "running" (#556). A prebuilt carries its own.
 */
const NEEDED_PACKAGES = ["next", "convex"];
const missingPackages = () => PREBUILT ? [] : NEEDED_PACKAGES.filter((name) => !existsSync(join(REPO, "node_modules", name, "package.json")));
const PACKAGES_MISSING = "Perry's packages are missing; run perry update";

/** Installs the packages once when they're gone. False, having said what to do, when they're still missing after. */
function ensurePackages(): boolean {
  const missing = missingPackages();
  if (!missing.length) return true;
  say(`Perry's packages are missing (${missing.join(", ")}); installing them…`);
  const installed = exec(tool("pnpm", ["install", "--frozen-lockfile"]), { quiet: true });
  if (installed.code === 0 && !missingPackages().length) {
    say("Packages installed.");
    return true;
  }
  say(red(`Could not install Perry's packages${installed.code === 0 ? "" : `: ${tail(installed.output, 3)}`}`));
  say(`Run ${bold("perry update")}, then ${bold("perry start")}.`);
  return false;
}

/** Forward only recognized, sanitized diagnostics from a background dashboard. */
export function forwardApiErrors(input: Readable, write: (line: string) => void): () => void {
  const buffer = Buffer.alloc(256);
  let length = 0;
  let dropping = false;
  let closed = false;
  const line = () => {
    if (!dropping) {
      const text = buffer.toString("utf8", 0, length).replace(/\r$/, "");
      if (/^\[perry\] [A-Za-z0-9_:./-]{1,120} failed \((?:Error|TypeError|RangeError|SyntaxError|AbortError|TimeoutError|InternalError)\)\.$/.test(text)
        || /^\[perry\] Dashboard draining \(SIG(?:INT|TERM)\)\.$/.test(text)) write(text);
    }
    buffer.fill(0);
    length = 0;
    dropping = false;
  };
  const data = (chunk: Buffer) => {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (!dropping && length + end - start <= buffer.length) {
        chunk.copy(buffer, length, start, end);
        length += end - start;
      } else {
        dropping = true;
        buffer.fill(0);
        length = 0;
      }
      start = end + 1;
      if (newline >= 0) line();
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    input.off("data", data);
    input.off("end", end);
    input.off("close", close);
    input.off("error", close);
    buffer.fill(0);
    length = 0;
  };
  const end = () => { line(); close(); };
  input.on("data", data);
  input.once("end", end);
  input.once("close", close);
  input.once("error", close);
  return close;
}

// --- Small helpers ---------------------------------------------------------

/** Run a command in the checkout; streamed to this terminal unless quiet. */
export function exec(argv: string[], { quiet = false, env }: { quiet?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd: REPO,
    env: env ?? process.env,
    encoding: "utf8",
    stdio: quiet ? "pipe" : "inherit",
    windowsHide: true,
  });
  return { code: result.status ?? (result.error ? 127 : 1), output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() || String(result.error?.message ?? "") };
}

/** A tool installed as a .cmd on Windows (pnpm, git from some installers) only starts through cmd.exe. */
export function tool(name: string, args: string[]) {
  return process.platform === "win32"
    ? [process.env.COMSPEC || "cmd.exe", "/d", "/s", "/c", [name, ...args].join(" ")]
    : [name, ...args];
}

/** A command in the checkout, in the background, so a spinner can turn meanwhile. */
const runIn = ([command, ...args]: string[]) => run(command, args, { cwd: REPO });

/** One of Perry's scripts, run by what runs this one: Bun in a checkout, Node prebuilt. */
const perryScript = (name: string, args: string[] = []) => [process.execPath, perryFile("scripts", name, REPO), ...args];

/** Perry's settings: .env.local in a checkout, settings.env in his home prebuilt (runner/home.ts envFile). */
export const settingsFile = () => process.env.PERRY_ENV_FILE || join(REPO, ".env.local");

/**
 * An environment with Perry's settings in it, the environment's own values first, for a script of his to start in.
 * Bun loads a checkout's .env.local into each script it runs; Node, prebuilt, loads nothing, so they are handed over.
 */
export const withSettings = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => PREBUILT ? { ...readEnvFile(), ...env } : env;

export function readEnvFile(): Record<string, string> {
  const file = settingsFile();
  const values: Record<string, string> = {};
  if (!existsSync(file)) return values;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0 && !line.trimStart().startsWith("#")) values[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return values;
}

/**
 * Where the dashboard listens. By default on this computer alone (127.0.0.1),
 * where Perry's own runner and pet reach it. PERRY_HOST (in .env.local, or the
 * environment) widens it: 0.0.0.0 lets a phone, and another computer's runner,
 * desktop pet or synced Perry, reach it over the local network or Tailscale,
 * each with its own key. `perry setup` asks once which it should be.
 */
export const HOST = hostNow();
/** Where the dashboard should listen now: Settings → Devices can change .env.local while `perry run` runs. */
function hostNow(): string { return process.env.PERRY_HOST?.trim() || readEnvFile().PERRY_HOST?.trim() || "127.0.0.1"; }
const onNetwork = () => listensOnNetwork(HOST);

const dashboardUrl = (host = "localhost") => `http://${host}:${PORT}`;

/**
 * The dashboard on this machine's other addresses, for opening it from a phone
 * or another computer: its Tailscale one (100.64.0.0/10) marked as such, and
 * its LAN addresses. None while it listens on this computer alone.
 */
function networkUrls(): string[] {
  if (!onNetwork()) return [];
  return reachableAddresses().map(({ address, tailscale }) => `${dashboardUrl(address)}${tailscale ? dim(" (Tailscale)") : ""}`);
}

/** Where the dashboard is: on this machine, then its other addresses on one line, for a phone or another computer. */
function sayWhere(label: string) {
  say(`  ${label}  ${dashboardUrl()}`);
  sayAlso(" ".repeat(label.replace(/\x1b\[[0-9;]*m/g, "").length + 2));
}

/** Its other addresses, or, on this computer alone, how to let a phone in. */
function sayAlso(indent: string) {
  const others = networkUrls();
  if (others.length) say(`  ${indent}${dim("also")} ${others.join(dim(", "))}`);
  else if (!onNetwork()) say(`  ${indent}${dim(`this computer only. ${networkAccessHint()}`)}`);
}

/** One line whenever the dashboard is open to the network: anyone on it can reach the page and try the key. */
function warnOnNetwork() {
  if (onNetwork()) say(yellow(`  The dashboard listens on your network (PERRY_HOST=${HOST}): anyone on it can reach the page and try the key. PERRY_HOST=127.0.0.1 keeps it to this computer.`));
}

export async function dashboardUp(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/api/backend/http/health`, { signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!response.ok) return false;
    const health = await response.json() as { ok?: boolean; service?: string } | null;
    return health?.ok === true && health.service === "perry";
  } catch {
    return false;
  }
}

/** Pick up a quick launch promptly, then fall back to the normal polling interval. */
function startupDelay(started: number, interval: number) {
  const elapsed = Date.now() - started;
  return elapsed < 1500 ? 100 : elapsed < 5000 ? 400 : interval;
}

export async function waitFor(check: () => Promise<boolean>, seconds: number, starting = false): Promise<boolean> {
  const started = Date.now();
  const deadline = started + seconds * 1000;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, starting ? startupDelay(started, 1000) : 1000));
  }
  return false;
}

const runnerHealth = z.object({ value: z.array(z.object({ token: z.string(), revoked: z.boolean(), lastSeenAt: z.number().optional() })) });

/** A responding backend and a recent check-in from this home's live runner, rather than just an HTTP page. */
export async function runnerReady(): Promise<boolean> {
  const config = readRunnerConfig();
  if (!config.token || !runnerHeldBy(config.token)) return false;
  try {
    // A check-in from before a quick restart belongs to the previous runner.
    const lockedAt = Math.floor(statSync(runnerLock(config.token)).mtimeMs);
    const response = await fetch(`http://127.0.0.1:${PORT}/api/backend/admin`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-perry-key": readEnvFile().DASHBOARD_KEY ?? "" },
      body: JSON.stringify({ path: "runner:listRunners", args: {} }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return false;
    const body = runnerHealth.safeParse(await response.json());
    return body.success && body.data.value.some((runner) => runner.token === config.token && !runner.revoked &&
      (runner.lastSeenAt ?? 0) >= lockedAt && (runner.lastSeenAt ?? 0) > Date.now() - 90_000);
  } catch { return false; }
}

/**
 * Whether the process a Perry PID file names (perry.pid, the supervisor's lock; service/runner.pid, the Windows task's
 * runner) is still there and still Perry's: its command names perry, and on Windows it was born when the file says. A
 * file left by a crash may name a process that took its number since. What can't be told counts as there.
 */
function perryProcessAlive(file: string): boolean {
  let record: string;
  try { record = readFileSync(file, "utf8"); } catch { return false; }
  return recordAlive(record);
}

/** The same, of what such a file said. */
function recordAlive(said: string): boolean {
  const [record, reason] = said.split("\n", 2);
  const parts = /^(\d+)(?: (\d+))?$/.exec(record.trim());
  const pid = Number(parts?.[1]);
  if (!parts || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
  // A Quit marker survives logout. Another Perry process can inherit that PID,
  // and even the pet uses --quit. Only "perry stop --quit" can stop a new start.
  const matches = (command: string) => {
    if (!/perry/i.test(command)) return false;
    if (reason !== "quit") return true;
    const args = command.split(/["\s]+/);
    return args.includes("stop") && args.includes("--quit");
  };
  if (process.platform !== "win32") {
    const shown = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    // ps finds no such process with 1; one that can't run at all can't tell.
    if (shown.status === 0) return matches(shown.stdout);
    return shown.error !== undefined || shown.status !== 1;
  }
  // Not filtered by program: the release before this one runs on its own Node.
  const script = `$ProgressPreference = 'SilentlyContinue'; $p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; if ($p) { [string]$p.CreationDate.ToUniversalTime().Ticks; [string]$p.CommandLine } else { 'gone' }`;
  const found = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", windowsHide: true });
  const [born = "", command = ""] = (found.stdout ?? "").trim().split(/\r?\n/);
  if (born === "gone") return false;
  if (!/^\d+$/.test(born)) return true;
  if (parts[2]) {
    const delta = BigInt(born) - BigInt(parts[2]);
    return delta > -10n && delta < 10n;
  }
  return matches(command);
}

/**
 * How the owner ended Perry, if they did and he wasn't started since: `perry stop`, after which he still starts at the
 * next login, or the desktop app's Quit, after which only opening the app (or `perry start`) starts him.
 */
function stoppedBy(): "stop" | "quit" | null {
  try { return readFileSync(PATHS.stopped, "utf8").split("\n")[1] === "quit" ? "quit" : "stop"; } catch { return null; }
}

/**
 * An update that stops Perry and starts him again: the desktop app leaves him to it. One that began before this one and
 * still runs (the dashboard's, under a terminal's) is named again when this one ends, rather than hidden.
 */
async function whileUpdating<T>(work: () => Promise<T>): Promise<T> {
  let before: string | null = null;
  try { before = readFileSync(PATHS.updating, "utf8"); } catch { /* none runs */ }
  const clear = () => {
    try {
      if (readFileSync(PATHS.updating, "utf8") !== String(process.pid)) return;
      if (before && before !== String(process.pid) && recordAlive(before)) writeFileSync(PATHS.updating, before);
      else rmSync(PATHS.updating);
    } catch { /* already gone */ }
  };
  mkdirSync(dirname(PATHS.updating), { recursive: true, mode: 0o700 });
  writeFileSync(PATHS.updating, String(process.pid));
  // A step that fails exits from where it is.
  process.once("exit", clear);
  try { return await work(); } finally {
    process.off("exit", clear);
    clear();
  }
}

/** What the `perry run` running now says of itself, or null: none runs, or the file is an earlier one's. */
function saidStatus() {
  try {
    const status = z.object({ pid: z.number(), at: z.number().default(0), state: z.string(), detail: z.string().optional(), since: z.number().optional(), failures: z.number().default(0) }).parse(JSON.parse(readFileSync(PATHS.status, "utf8")));
    return status.pid === parseInt(readFileSync(join(HOME, "perry.pid"), "utf8"), 10) ? status : null;
  } catch {
    // Neither file, or a half-written one: nothing is said.
    return null;
  }
}

/** Since when it says it has failed, or null. */
function failedSince(): number | null {
  const status = saidStatus();
  return status?.state === "failed" ? status.since ?? Date.now() : null;
}

/** Whether this home's `perry run` is alive, by its lock (and on Windows, the service's PID file). */
const supervisorAlive = () => perryProcessAlive(join(HOME, "perry.pid")) || (process.platform === "win32" && perryProcessAlive(join(HOME, "service", "runner.pid")));

/**
 * `perry running`: whether Perry runs in this home, as one JSON line, for the desktop app: its setup starts a new release
 * only once the one before has stopped (pet/desktop/setup.js), and it brings back a Perry nobody else does (keeper.js).
 * `supervisor` is whether a `perry run` holds this home's lock, or the Windows task's runner is there, and `failed` that
 * it says it failed; `service`, whether the service manager (launchd, systemd, the task) runs Perry, will start him again
 * by itself, or is still stopping him; `stopped`, how the owner ended him, or null; `updating`, that an update has him stopped.
 */
async function running() {
  const supervisor = supervisorAlive();
  const { serviceState } = await import("./service");
  const state = serviceState();
  console.log(JSON.stringify({
    supervisor, service: state.held, detail: state.detail,
    failed: supervisor && saidStatus()?.state === "failed", stopped: stoppedBy(), updating: perryProcessAlive(PATHS.updating),
  }));
}

const runnerLock = (token: string) => join(HOME, `runner-${createHash("sha256").update(token).digest("hex").slice(0, 12)}.lock`);

/** The runner already running with this token, if another process holds its lock. */
function runnerHeldBy(token: string): number | null {
  try {
    const pid = Number(readFileSync(runnerLock(token), "utf8"));
    process.kill(pid, 0);
    return pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

// --- The dashboard build ---------------------------------------------------

/** Show Next.js progress during setup and keep the build output available for background updates. */
async function build({ log, showProgress = false }: { log?: string[]; showProgress?: boolean } = {}): Promise<boolean> {
  // Built in CI before it was released.
  if (PREBUILT) return true;
  const building = showProgress ? null : await spinner("Building the dashboard, a minute or so…");
  if (showProgress) say(dim("  Building the production dashboard…"));
  const built = await run(nodePath(), [NEXT_CLI, "build"], { cwd: REPO, quiet: !showProgress });
  if (built.code !== 0) {
    const message = red("The dashboard build failed.");
    if (building) building.fail(message);
    else say(message);
    if (built.output) say(dim(tail(built.output)));
    log?.push(tail(built.output));
    return false;
  }
  if (building) building.succeed("dashboard built");
  else await done("dashboard built");
  return true;
}

/** Which Perry this is: the release prebuilt (perry-artifact.json), else the commit checked out. */
export function version(): string | null {
  if (PREBUILT) {
    try { return z.object({ version: z.string() }).parse(JSON.parse(readFileSync(join(REPO, "perry-artifact.json"), "utf8"))).version; } catch { return null; }
  }
  const head = exec(tool("git", ["rev-parse", "--short", "HEAD"]), { quiet: true });
  return head.code === 0 ? head.output : null;
}

/**
 * Node runs the dashboard; Next.js is not built for Bun's runtime. Prebuilt, this script already runs on it. In a
 * checkout, the first on PATH that can (22.16 or newer but no 23, for full-text search in its SQLite), as a system's
 * own is often older than the one the owner installed; null when there is none.
 */
function findNode(): string | null {
  if (PREBUILT) return process.execPath;
  const name = process.platform === "win32" ? "node.exe" : "node";
  const files = new Set((process.env.PATH ?? "").split(delimiter).filter(isAbsolute).map((dir) => join(dir, name)));
  return [...files].find((file) => {
    if (!existsSync(file)) return false;
    const [, major, minor] = /^v(\d+)\.(\d+)\./m.exec(exec([file, "--version"], { quiet: true }).output) ?? [];
    return Number(major) > 23 || (Number(major) === 22 && Number(minor) >= 16);
  }) ?? null;
}
export const nodePath = (): string => findNode() ?? "node";

/** Whether there is a Node to run the dashboard, said when there is not: the desktop app shows this line (server.js, runPerry). */
function hasNode(): boolean {
  if (findNode()) return true;
  say(red("Perry needs Node.js 22.16 or newer (not 23), and can't find it on this computer. Install it from nodejs.org, then try again."));
  return false;
}

// --- perry run: the runner and the dashboard, kept running ------------------

/** `env` as a function: worked out again at each start, from the settings as they are then. */
type Managed = { name: string; argv: string[]; env: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv); proc?: ChildProcess; ending?: Promise<void>; failures: number; startedAt: number; retry?: ReturnType<typeof setTimeout> };

/** End a process and everything it started; on Windows a plain kill leaves the children. */
export function killTree(pid: number) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else try { process.kill(pid, "SIGTERM"); } catch { /* already exited */ }
}

async function runForeground(background = false) {
  if (!readEnvFile().DASHBOARD_KEY) {
    say(`\n${red("Perry is not set up yet.")} Run ${bold("perry setup")} first.\n`);
    process.exit(1);
  }
  const pidFile = process.env.PERRY_SERVICE_PID_FILE;
  if (background && pidFile) {
    // Wait for the native launcher to assign this process to its job before creating any descendants.
    const deadline = Date.now() + 10_000;
    while (true) {
      try { if (readFileSync(pidFile, "utf8").startsWith(`${process.pid} `)) break; } catch { /* not written yet: wait */ }
      if (Date.now() >= deadline) throw new Error("The Windows launcher did not establish process ownership within 10 seconds");
      await new Promise((done) => setTimeout(done, 25));
    }
  }
  // Quit from his app, he stays off: not at the next login, nor when the service manager starts again what Quit had to
  // force. `perry start` and opening the app clear this first; `perry run` in a terminal is the owner's own word.
  const leaveOff = () => {
    if (stoppedBy() !== "quit" || process.stdin.isTTY || process.stdout.isTTY) return;
    say("Perry was quit, and stays off until he is opened again.");
    process.exit(0);
  };
  leaveOff();
  // One supervisor per home, including foreground/debug launches. Never stop another instance implicitly.
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const lock = join(HOME, "perry.pid");
  const windows = process.platform === "win32" ? await import("./service") : null;
  const record = windows ? windows.supervisorIdentity(process.pid, windows.serviceContext(), false) : String(process.pid);
  if (!record) throw new Error("Could not establish Windows supervisor process identity");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lock, record, { flag: "wx" });
      process.on("exit", () => { try { if (readFileSync(lock, "utf8") === record) rmSync(lock); } catch { /* already removed, or another supervisor's now */ } });
      break;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      let alive = windows ? windows.servicePid(windows.serviceContext(), lock, true) !== null : false;
      if (!windows) {
        const pid = Number(readFileSync(lock, "utf8"));
        try { if (Number.isSafeInteger(pid) && pid > 0) { process.kill(pid, 0); alive = true; } } catch { /* no such process: the lock is stale */ }
      }
      if (alive || attempt === 1) {
        say("Perry is already running. Use perry stop before perry run for foreground debugging.");
        process.exit(1);
      }
      rmSync(lock, { force: true });
    }
  }
  // Quit while this one started.
  leaveOff();
  rmSync(PATHS.stopped, { force: true });
  // The last one was killed or crashed: what it started is ended first, or the dashboard's port stays taken.
  const config = readRunnerConfig();
  const ended = await endLeftBehind(config.token);
  if (ended) say(`Ended ${ended} process${ended === 1 ? "" : "es"} the last perry run left running.`);
  if (config.token && runnerHeldBy(config.token)) {
    say("This runner is already running. Stop it before perry run for foreground debugging.");
    process.exit(1);
  }
  // The Windows service stops this process by the PID it notes here; the runner must not note its own.
  const childEnv = { ...process.env };
  delete childEnv.PERRY_SERVICE_PID_FILE;
  // Node 22.1 and later keeps what it compiles of the runner here, so a restart parses none of it again (Bun and older
  // Nodes ignore it). The dashboard turns its own on (instrumentation.ts); only the runner's start is given it, and the
  // runner takes it from its environment before it starts anything, so the engines it runs do not cache into it too.
  // Emptied when it grows past a size (pet/compile-cache.js).
  const compileCache = compileCacheDir(HOME);
  trimCompileCache(compileCache);
  // The native Windows launcher records both PID and process creation time before this script starts.
  if (pidFile && !background) {
    mkdirSync(dirname(pidFile), { recursive: true });
    writeFileSync(pidFile, String(process.pid));
  }
  if (!ensurePackages()) {
    // In a terminal, the owner has read why: done. As the service, it stays up, failed, with nothing to start: exiting
    // would have the service manager start this again, and again (perry status reads it; perry update and perry start
    // bring him back).
    if (process.stdout.isTTY) process.exit(1);
    mkdirSync(dirname(PATHS.status), { recursive: true, mode: 0o700 });
    writeFileSync(PATHS.status, JSON.stringify({ pid: process.pid, at: Date.now(), since: Date.now(), state: "failed", detail: PACKAGES_MISSING, failures: 0, children: [] }));
    process.stdout.write(`${new Date().toISOString()} [perry] failed: ${PACKAGES_MISSING}\n`);
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
    setInterval(() => {}, 2 ** 31 - 1);
    return;
  }
  if (!existsSync(BUILD_ID) && !(await build())) process.exit(1);
  // A runner.json from before Perry's port moved (3000) names this computer at the old one: the runner
  // would start there, fail, and wait on the server to put it right (server/index.ts pairThisMachine).
  const runnerConfig = readRunnerConfig();
  const here = `http://127.0.0.1:${PORT}`;
  if (runnerConfig.url && runnerConfig.url !== here && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(runnerConfig.url)) {
    writeRunnerConfig({ ...runnerConfig, url: here });
  }

  const stamp = () => new Date().toISOString();
  const node = nodePath();
  const nodeVersion = exec([node, "--version"], { quiet: true });
  process.stdout.write(`${stamp()} [perry] version ${version() ?? "unknown"}; ${process.versions.bun ? `Bun ${process.versions.bun}` : "prebuilt"}; Node ${nodeVersion.code === 0 ? nodeVersion.output : "unavailable"}\n`);
  // PERRY_BUN: the dashboard can start `perry pet` itself (Settings → Desktop pet), and what runs this script runs it.
  // PERRY_SUPERVISOR: this process, which does the updates the dashboard asks for (convex/updates.ts).
  // Node's flags and the environment under the owner's own: DASHBOARD_NODE_FLAGS and DASHBOARD_ENV (scripts/lib.ts).
  // PERRY_HOST_SOURCE: whether Settings may change where it listens (.env.local), or the environment decides.
  // Prebuilt, the standalone server.js listens on PORT and HOSTNAME, and loads no .env file: the settings are
  // handed to it, read afresh at each start, with the environment's own values first as Next would have them.
  const dashboardArgv = (host: string) => PREBUILT ? [node, ...DASHBOARD_NODE_FLAGS, join(REPO, "server.js")]
    : [node, ...DASHBOARD_NODE_FLAGS, NEXT_CLI, "start", "-p", String(PORT), "-H", host];
  const dashboardEnv = (host: string): NodeJS.ProcessEnv => ({
    ...DASHBOARD_ENV,
    ...(PREBUILT ? readEnvFile() : {}),
    ...childEnv, ...(PREBUILT ? { PORT: String(PORT), HOSTNAME: host } : {}), NODE_ENV: "production", PERRY_HOST: host, PERRY_HOST_SOURCE: process.env.PERRY_HOST?.trim() ? "environment" : "file", PERRY_PORT: String(PORT), PERRY_BUN: process.execPath, PERRY_SUPERVISOR: String(process.pid),
  });
  // Read again at each start: a dashboard started after a crash or an update gets a key rotated meanwhile.
  let dashboardHost = HOST;
  const dashboard: Managed = { name: "dashboard", argv: dashboardArgv(HOST), env: () => dashboardEnv(dashboardHost), failures: 0, startedAt: 0 };
  // A request left from before this start is already done: this start reads .env.local afresh.
  rmSync(PATHS.restartRequest, { force: true });
  const children: Managed[] = [
    { name: "runner", argv: [process.execPath, perryFile("runner", "index", REPO)], env: () => ({ ...withSettings(childEnv), NODE_COMPILE_CACHE: compileCache }), failures: 0, startedAt: 0 },
    dashboard,
  ];
  let stopping = false;
  // Stopped for an update: not started again until it is done.
  let paused = false;
  let updating = false;
  /** The dashboard alone stopped, to start again on a new address (Settings → Devices). */
  let restarting = false;
  /** When that restart began, until the new dashboard is ready: Perry is starting meanwhile, not failed. */
  let movedAt = 0;
  /** A planned dashboard restart is given this long to come back before it counts as failed. */
  const MOVE_GRACE_MS = 120_000;
  const MOVING = "Starting the dashboard again on its new address";
  let dashboardWasUp = false;
  let missedDashboardChecks = 0;
  mkdirSync(dirname(PATHS.status), { recursive: true, mode: 0o700 });
  let lastState = "";
  /** When the state last said began. */
  let since = Date.now();
  /**
   * `failures`: how often in a row the dashboard died soon after it started (the runner dies without it, so its own say
   * nothing). `children`: the two, should they outlive this (Quit, start).
   */
  const writeStatus = (state: string, detail: string) => writeFileSync(PATHS.status, JSON.stringify({
    pid: process.pid, at: Date.now(), since, state, detail, failures: dashboard.failures,
    children: children.flatMap(({ proc, startedAt }) => proc?.pid ? [{ pid: proc.pid, at: startedAt }] : []),
  }));
  const report = (state: "starting" | "ready" | "failed" | "stopped", detail: string) => {
    if (!lastState.startsWith(`${state}:`)) since = Date.now();
    writeStatus(state, detail);
    if (`${state}: ${detail}` !== lastState) process.stdout.write(`${stamp()} [perry] ${state}: ${detail}\n`);
    lastState = `${state}: ${detail}`;
  };
  report("starting", "Waiting for the dashboard and local runner");

  let healthTimer: ReturnType<typeof setTimeout>;
  let checking = false;
  const launch = (child: Managed) => {
    child.ending = undefined;
    child.startedAt = Date.now();
    if (child === dashboard) {
      dashboardWasUp = false;
      missedDashboardChecks = 0;
      if (!checking) {
        clearTimeout(healthTimer);
        healthTimer = setTimeout(checkHealth, 100);
      }
    }
    const proc = spawn(child.argv[0], child.argv.slice(1), { cwd: REPO, env: typeof child.env === "function" ? child.env() : child.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    child.proc = proc;
    const [, state, detail] = /^(\w+): (.*)$/s.exec(lastState) ?? [];
    writeStatus(state, detail);
    const prefix = (chunk: Buffer) => chunk.toString("utf8").split(/\r?\n/).filter((line) => line.trim()).map((line) => `${stamp()} [${child.name}] ${line}\n`).join("");
    // Runner output includes private chat titles, command arguments and approvals. Detailed output is explicit: perry run.
    const stopDiagnostics = background && child.name === "dashboard" && proc.stderr
      ? forwardApiErrors(proc.stderr, (line) => process.stdout.write(`${stamp()} [dashboard] ${line}\n`))
      : () => {};
    let warned = false;
    proc.stdout?.on("data", (chunk: Buffer) => { if (!background) process.stdout.write(prefix(chunk)); });
    proc.stderr?.on("data", (chunk: Buffer) => {
      if (!background) process.stdout.write(prefix(chunk));
      else if (!warned) {
        warned = true;
        process.stdout.write(`${stamp()} [${child.name}] wrote to stderr; use perry stop then perry run for details\n`);
      }
    });
    proc.on("error", (error) => process.stdout.write(`${stamp()} [${child.name}] could not start: ${error.message}\n`));
    proc.once("close", (code, signal) => {
      stopDiagnostics();
      // Only the dashboard is stopped on purpose for a restart: a runner that dies meanwhile is started again as ever.
      if (stopping || paused || (restarting && child === dashboard) || child.proc !== proc) return;
      // One that ran a while and then died starts again at once; one that keeps dying backs off, to 5 minutes.
      child.failures = Date.now() - child.startedAt > 60_000 ? 0 : child.failures + 1;
      const reason = code ?? signal ?? "unknown status";
      report("failed", `${child.name} exited (${reason})`);
      const wait = Math.min(300, 2 ** child.failures) * 1000;
      process.stdout.write(`${stamp()} [perry] ${child.name} exited (${reason}); starting it again in ${wait / 1000}s\n`);
      child.retry = setTimeout(() => { if (!stopping && !paused) launch(child); }, wait);
    });
  };

  const endChild = (child: Managed) => child.ending ??= new Promise<void>((resolveEnded) => {
    const proc = child.proc;
    if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) return resolveEnded();
    const timer = setTimeout(() => {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      process.stdout.write(`${stamp()} [perry] ${child.name} did not exit after 15s; forcing it to stop\n`);
      proc.kill("SIGKILL");
    }, 15_000);
    proc.once("exit", () => { clearTimeout(timer); resolveEnded(); });
    killTree(proc.pid);
  });
  const endChildren = () => Promise.all(children.map((child) => {
    clearTimeout(child.retry);
    return endChild(child);
  }));

  /** Both stopped, and gone: an update replaces files they have open. */
  const pause = () => {
    paused = true;
    return endChildren();
  };
  const resume = () => {
    if (stopping) return;
    paused = false;
    for (const child of children) child.failures = 0;
    launch(dashboard);
  };
  // An update the dashboard asked for, looked for every couple of seconds.
  const updateTimer = setInterval(() => {
    if (updating || restarting || stopping || !existsSync(PATHS.updateRequest)) return;
    updating = true;
    const note = (line: string) => process.stdout.write(`${stamp()} [perry] ${line}\n`);
    void whileUpdating(() => selfUpdate({ pause, resume, note }))
      .catch((error) => note(`the update stopped: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        updating = false;
        if (paused && !stopping) resume();
      });
  }, 2_000);

  // The dashboard asking to be started again where .env.local now says to listen; the runner keeps going.
  const restartTimer = setInterval(() => {
    if (restarting || updating || paused || stopping || !existsSync(PATHS.restartRequest)) return;
    restarting = true;
    movedAt = Date.now();
    report("starting", MOVING);
    rmSync(PATHS.restartRequest, { force: true });
    const host = hostNow();
    process.stdout.write(`${stamp()} [perry] starting the dashboard again, listening on ${host}\n`);
    clearTimeout(dashboard.retry);
    void endChild(dashboard).then(() => {
      restarting = false;
      dashboard.argv = dashboardArgv(host);
      dashboardHost = host;
      dashboard.failures = 0;
      if (!stopping && !paused) launch(dashboard);
    });
  }, 2_000);

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(updateTimer);
    clearInterval(restartTimer);
    clearTimeout(healthTimer);
    report("stopped", "Perry was stopped");
    process.stdout.write(`${stamp()} [perry] stopping\n`);
    await endChildren();
    if (pidFile) rmSync(pidFile, { force: true });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  process.stdout.write(`${stamp()} [perry] starting the runner and the dashboard on ${dashboardUrl()}\n`);
  const startedAt = Date.now();
  const checkHealth = async () => {
    if (stopping) return;
    checking = true;
    try {
      if (paused) return report("starting", "Updating Perry");
      if (restarting) return report("starting", MOVING);
      const proc = dashboard.proc;
      const up = !dashboard.ending && proc?.exitCode === null && proc.signalCode === null && await dashboardUp();
      if (stopping || paused || dashboard.proc !== proc) return;
      // It answered, then ended before this went on: its answer is not the next one's, which has its own time to start.
      if (up && (proc.exitCode !== null || proc.signalCode !== null)) return;
      if (up) {
        // First launch, or a runner that died while the dashboard was down and is waiting to retry.
        for (const child of dashboardWasUp ? [] : children.filter((one) => one !== dashboard)) {
          if (child.proc?.pid && child.proc.exitCode === null && child.proc.signalCode === null) continue;
          clearTimeout(child.retry);
          child.failures = 0;
          launch(child);
        }
        dashboardWasUp = true;
        missedDashboardChecks = 0;
        if (Date.now() - dashboard.startedAt > 60_000) dashboard.failures = 0;
      } else if (!dashboard.ending && proc?.pid && proc.exitCode === null && proc.signalCode === null
        && (dashboardWasUp || Date.now() - dashboard.startedAt >= 90_000) && ++missedDashboardChecks >= 3) {
        report("failed", "Dashboard failed 3 health checks; restarting it");
        void endChild(dashboard);
        return;
      }
      const ready = up && children.every((child) => child.proc?.exitCode === null && child.proc?.signalCode === null) && await runnerReady();
      if (stopping || paused || dashboard.proc !== proc) return;
      if (ready) {
        movedAt = 0;
        report("ready", "Dashboard and local runner connected");
      } else if (movedAt && Date.now() - movedAt < MOVE_GRACE_MS) report("starting", MOVING);
      // Started again after it died: it gets the time a first start does before it counts as failed.
      else if (!dashboardWasUp && proc?.pid && proc.exitCode === null && proc.signalCode === null && Date.now() - dashboard.startedAt < 90_000) report("starting", "Waiting for the dashboard and local runner");
      else if (lastState.startsWith("ready:") || lastState.startsWith("failed:") || Date.now() - startedAt > 90_000) report("failed", "Dashboard or local runner is unavailable; open logs for diagnostics");
      else report("starting", "Waiting for the dashboard and local runner");
    } finally {
      // Only poll quickly during launch. Keep one timer and the usual cadence once healthy.
      checking = false;
      if (!stopping) {
        const starting = !paused && !restarting && (!dashboardWasUp || lastState.startsWith("starting:"));
        healthTimer = setTimeout(checkHealth, starting ? startupDelay(dashboard.startedAt, 3000) : 3000);
      }
    }
  };
  // The server pairs the runner during boot. Launch the runner on the first successful health
  // check so it sees the new token and its first recovery write has a server to reach.
  launch(dashboard);
}

// --- Updates Perry does on himself ---------------------------------------------

/** A request this old, found as `perry run` starts, is from long ago: no surprise update now. */
const REQUEST_TTL_MS = 10 * 60_000;

/**
 * An update the dashboard asked for (update-request.json, written by
 * convex/updates.ts), done here rather than by the dashboard's server, which
 * it stops. It is `perry update`, in steps: first, while Perry still runs,
 * whether there is anything to do; then the runner and the dashboard stopped,
 * the checkout moved forward to what was checked, packages installed, the
 * dashboard built, and both started again; then the desktop pet. How it went
 * is left in update-result.json before the dashboard starts, for it to show.
 *
 * If installing or building fails, the checkout goes back to the commit it was
 * on (git reset --keep, which never touches changes of the owner's), with that
 * commit's packages and the build it was running, set aside before the new one
 * was made (built again only if that is gone): Perry comes back as he was, and
 * the dashboard says what failed.
 *
 * This process's own code stays what it was until it next starts (the next
 * login, or perry stop and perry start); the runner and the dashboard are new.
 */
async function selfUpdate({ pause, resume, note }: { pause: () => Promise<unknown>; resume: () => void; note: (line: string) => void }) {
  let request: UpdateRequest | null = null;
  try { request = JSON.parse(readFileSync(PATHS.updateRequest, "utf8")); } catch { /* no request, or an unreadable one: nothing was asked */ }
  // Taken now, so whatever happens it is not done twice.
  rmSync(PATHS.updateRequest, { force: true });
  if (!request?.id) return note("left an update request that could not be read");
  const asked = request;
  const log: string[] = [];
  const say = (line: string) => { note(line); log.push(line); };
  const record = (outcome: Omit<UpdateResult, "id" | "by" | "at" | "log">) => {
    const result: UpdateResult = { id: asked.id, by: asked.by, at: Date.now(), ...outcome, log: tail(log.join("\n").replace(/\x1b\[[0-9;]*m/g, ""), 40) };
    writeFileSync(PATHS.updateResult, `${JSON.stringify(result, null, 2)}\n`);
  };
  if (Date.now() - asked.at > REQUEST_TTL_MS) return record({ ok: false, error: "The update was asked for too long ago, so Perry left it. Ask again." });

  say(asked.by === "nightly" ? "updating Perry, as planned for the night" : "updating Perry, as asked from the dashboard");
  // Nothing stops for an update that cannot happen.
  const before = await standing(REPO, { fetch: !asked.target, env: withSettings() });
  if (before.problem) {
    say(before.problem);
    return record({ ok: false, from: before.head, error: before.problem });
  }
  if (asked.target && before.latest?.sha !== asked.target && before.head !== asked.target) {
    return record({ ok: false, from: before.head, error: "The available update changed. Download the update again before installing." });
  }
  if (!before.behind || !before.head || !before.latest) {
    say("already the latest");
    return record({ ok: true, from: before.head, to: before.head });
  }
  if (PREBUILT) return releaseSelfUpdate({ asked, from: before.head, version: before.latest.sha, say, record });
  const from = before.head;
  const target = before.latest;
  say(`${before.behind} new ${before.behind === 1 ? "change" : "changes"}, the newest "${target.title}"; stopping the runner and the dashboard`);

  /** A step, its output kept for the record: null when it went well, else what failed. */
  const step = async (what: string, argv: string[]): Promise<string | null> => {
    say(what);
    const ran = await runIn(argv);
    if (ran.code === 0) return null;
    log.push(tail(ran.output));
    return `${what[0].toUpperCase()}${what.slice(1)} failed`;
  };
  const install = () => step("installing packages", tool("pnpm", ["install", "--frozen-lockfile"]));
  const rebuild = async () => (await build({ log })) ? null : "The dashboard didn't build";
  // The build Perry runs now is set aside, not copied (a rename costs no disk), with its compiler
  // cache left for the new build; a failed build is undone by putting it back rather than building again.
  const running = join(REPO, ".next");
  const kept = join(REPO, "node_modules", ".cache", "perry-previous-build");
  const setAside = () => {
    try {
      rmSync(kept, { recursive: true, force: true });
      if (!existsSync(join(running, "BUILD_ID"))) return false;
      mkdirSync(dirname(kept), { recursive: true });
      renameSync(running, kept);
    } catch {
      // Left where it is, the build is made over it, and going back builds again.
      return false;
    }
    try {
      if (existsSync(join(kept, "cache"))) {
        mkdirSync(running, { recursive: true });
        renameSync(join(kept, "cache"), join(running, "cache"));
      }
    } catch { /* the cache stays aside; the build only takes longer */ }
    return true;
  };
  const putBack = () => {
    try {
      rmSync(running, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
      renameSync(kept, running);
      say("put the build Perry was running back");
      return true;
    } catch (error) {
      say(`could not put the old build back: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };

  let outcome: Omit<UpdateResult, "id" | "by" | "at" | "log"> = { ok: false, from, to: target.sha, title: target.title };
  await pause();
  let asideNow = false;
  try {
    // To the commit that was checked, and only forward; it was fetched, so this needs no network.
    const moved = await step("moving to the latest", tool("git", ["merge", "--ff-only", target.sha]));
    const failed = moved ?? (await install()) ?? ((asideNow = setAside()), await rebuild());
    if (moved) {
      outcome.error = `${moved}. Nothing was changed.`;
    } else if (failed) {
      say(failed);
      // The old code, its packages, and its build: the one set aside, or one made again if that is gone.
      const back = (await step(`going back to ${from.slice(0, 7)}`, tool("git", ["reset", "--keep", from]))) ?? (await install())
        ?? ((asideNow && putBack()) || existsSync(BUILD_ID) ? null : await rebuild());
      outcome.error = back ? `${failed}, and going back failed too (${back}). Choose Update Perry in the Perry app's menu to try again.` : `${failed}. Perry went back to the version he was on.`;
    } else {
      rmSync(kept, { recursive: true, force: true });
      outcome = { ...outcome, ok: true };
      say(`updated to ${target.sha.slice(0, 7)}; perry run itself keeps its old code until Perry next starts`);
    }
  } catch (error) {
    outcome.error = `The update stopped: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    // Before the dashboard starts, so the first thing it reads is how this went.
    record(outcome);
    resume();
  }
  if (!outcome.ok) return;
  // The desktop pet, when there is one, is its own install, and shows the page just rebuilt.
  await waitFor(dashboardUp, 120, true);
  await refreshUpdatedPet(from, note);
}

// --- The launcher on PATH ----------------------------------------------------

/**
 * A Node the installer put in ~/.perry/node (the owner's was missing or too old), and the tools the desktop app's setup
 * kept in ~/.perry/runtime before it carried Perry (Node, Bun, pnpm: pet/desktop/runtime.js), those that are there.
 */
const ownBins = () => [join(HOME, "node", "bin"), ...runtimeBins()].filter((dir) => existsSync(dir));

/** Put `perry` on PATH: a launcher in ~/.perry/bin that runs this checkout's CLI from anywhere. */
/** `quiet`: for the desktop app's setup, whose owner never opens a terminal. */
function link({ quiet = false } = {}): boolean {
  mkdirSync(BIN_DIR, { recursive: true });
  // By the link to the release in use, for a release run on the desktop app's Electron.
  const script = steady(perryFile("scripts", "perry", REPO));
  // Bun is told the checkout to run in; Node, prebuilt, needs nothing more, and Electron's own Node is asked for.
  const runs = PREBUILT ? `"${process.execPath}"` : `"${process.execPath}" --cwd "${REPO}"`;
  const asNode = process.versions.electron ? { sh: "ELECTRON_RUN_AS_NODE=1; export ELECTRON_RUN_AS_NODE\n", cmd: "set ELECTRON_RUN_AS_NODE=1\r\n" } : { sh: "", cmd: "" };
  // These come first for Perry alone: whatever this runs (the service, its runner, an engine's install) inherits it.
  const own = ownBins();
  // A release of the perry command (install.sh, install.ps1) has a launcher of its own, beside its own Node: this one
  // hands over to it, by the link to the release in use, so a newer release installed later is the one that runs.
  // Its launcher is bin/perry, or bin/perry.cmd on Windows.
  const releaseBin = steady(join(REPO, "bin"));
  const release = existsSync(join(REPO, "bin", "perry")) ? releaseBin : null;
  const releaseCmd = existsSync(join(REPO, "bin", "perry.cmd")) ? releaseBin : null;
  const sh = `#!/bin/sh\n# Perry's command. Written by \`perry setup\`; runs ${release ? dirname(release) : REPO}.\n` + (release ? `exec "${join(release, "perry")}" "$@"\n`
    : (own.length ? `PATH="${own.join(":")}:$PATH"; export PATH\n` : "") + asNode.sh + `exec ${runs} "${script}" "$@"\n`);
  writeFileSync(join(BIN_DIR, "perry"), sh, { mode: 0o755 });
  if (process.platform === "win32") {
    const path = own.length ? `set "PATH=${own.join(";")};%PATH%"\r\n` : "";
    const cmd = `@echo off\r\nsetlocal\r\nrem Perry's command. Written by perry setup; runs ${releaseCmd ? dirname(releaseCmd) : REPO}.\r\n` +
      // The release named from this launcher's folder when it is in Perry's home: cmd reads a .cmd file in the console's
      // code page, so a name with letters outside ASCII written into it would not reach the release.
      (releaseCmd ? `call "${isAbsolute(relative(BIN_DIR, releaseCmd)) ? releaseCmd : `%~dp0${relative(BIN_DIR, releaseCmd)}`}\\perry.cmd" %*\r\n` : `${path}${asNode.cmd}${runs} "${script}" %*\r\n`);
    writeFileSync(join(BIN_DIR, "perry.cmd"), cmd);
  }
  if (process.env.PERRY_NO_PATH === "1") return true;
  const onPath = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").some((dir) => resolve(dir) === resolve(BIN_DIR));
  if (onPath) return true;

  if (process.platform === "win32") {
    // The user's own PATH in the registry, read and written raw, so %VARIABLES% in it stay unexpanded and
    // its type is kept ([Environment]::SetEnvironmentVariable would expand them and write a plain string).
    // Setting and clearing a throwaway variable through .NET then tells Windows, so new terminals see it.
    const ps = [
      `$dir = '${BIN_DIR.replace(/'/g, "''")}'`,
      `$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)`,
      `$path = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)`,
      `$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }`,
      `if (-not (($path -split ';') -contains $dir)) { $key.SetValue('Path', $(if ($path) { $path.TrimEnd(';') + ';' + $dir } else { $dir }), $kind) }`,
      `$key.Close()`,
      `[Environment]::SetEnvironmentVariable('PERRY_PATH_CHANGED', '1', 'User'); [Environment]::SetEnvironmentVariable('PERRY_PATH_CHANGED', $null, 'User')`,
    ].join("; ");
    const set = exec(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], { quiet: true });
    if (set.code !== 0) {
      say(yellow(`  Could not add ${BIN_DIR} to your PATH: ${set.output}`));
      return false;
    }
  } else {
    const line = `export PATH="${BIN_DIR}:$PATH"  # added by Perry`;
    const shell = process.env.SHELL ?? "";
    const files = [shell.endsWith("zsh") ? ".zshrc" : shell.endsWith("bash") ? ".bashrc" : ".profile", ".profile"];
    for (const name of new Set(files)) {
      const file = join(homedir(), name);
      const current = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (!current.includes(BIN_DIR)) appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`);
    }
  }
  if (!quiet) say(dim(`  Open a new terminal to use the ${bold("perry")} command anywhere.`));
  return true;
}

function unlink() {
  rmSync(join(BIN_DIR, "perry"), { force: true });
  rmSync(join(BIN_DIR, "perry.cmd"), { force: true });
}

/** Take out what put Perry on PATH: the installer's and link()'s lines in shell files, or the entry in the user's PATH on Windows. */
function unlinkPath() {
  if (process.platform === "win32") {
    // Read and written raw, as link() does, so the rest of PATH is kept exactly as it was.
    const ps = [
      `$dir = '${BIN_DIR.replace(/'/g, "''")}'`,
      `$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)`,
      `$path = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)`,
      `$kept = @($path -split ';' | Where-Object { $_ -and $_ -ne $dir })`,
      `if ($kept.Count -ne @($path -split ';' | Where-Object { $_ }).Count) { $key.SetValue('Path', ($kept -join ';'), $key.GetValueKind('Path')) }`,
      `$key.Close()`,
      `[Environment]::SetEnvironmentVariable('PERRY_PATH_CHANGED', '1', 'User'); [Environment]::SetEnvironmentVariable('PERRY_PATH_CHANGED', $null, 'User')`,
    ].join("; ");
    const cleared = exec(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], { quiet: true });
    if (cleared.code !== 0) say(yellow(`  Could not take ${BIN_DIR} off your PATH: ${cleared.output}`));
    return;
  }
  for (const name of [".zshrc", ".bashrc", ".profile"]) {
    const file = join(homedir(), name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const kept = text.split("\n").filter((line) => !line.includes("# added by Perry"));
    if (kept.length === text.split("\n").length) continue;
    writeFileSync(file, kept.join("\n"));
    say(dim(`  remove Perry's PATH line from ~/${name}`));
  }
}

/** Changes or commits in the checkout that exist nowhere else, described; null when there are none. */
function localWork(): string | null {
  if (!existsSync(join(REPO, ".git"))) return null;
  const changed = exec(tool("git", ["status", "--porcelain"]), { quiet: true });
  if (changed.code === 0 && changed.output) return "changes that are not committed";
  // No upstream (a branch never pushed) counts as unpushed too.
  const ahead = exec(tool("git", ["rev-list", "--count", "@{upstream}..HEAD"]), { quiet: true });
  if (ahead.code !== 0 || Number(ahead.output) > 0) return "commits that are not pushed";
  return null;
}

/** Delete a folder, saying so; on Windows a file still open elsewhere can keep it, which is reported rather than fatal. */
function removeFolder(dir: string, what: string): boolean {
  if (!existsSync(dir)) return true;
  say(dim(`  remove ${dir}  (${what})`));
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
    return true;
  } catch (error) {
    say(yellow(`  Could not remove all of ${dir}: ${(error as Error).message}. Delete it yourself once nothing is using it.`));
    return false;
  }
}

/**
 * `perry uninstall`. The owner picks: keep Perry's files, so `perry start`
 * (from the checkout) brings it back as it was, or remove them from this
 * computer too, which deletes everything Perry knows: its database is in
 * ~/.perry. Neither touches the tools Perry uses (Node, pnpm, Bun, Codex), nor
 * a Convex deployment an install from before the local backend still has.
 */
async function uninstall(args: string[]): Promise<boolean> {
  const home = HOME.replace(homedir(), "~");
  const repo = REPO.replace(homedir(), "~");
  // Read before anything is deleted: an install never moved off Convex still has its data there.
  const convex = readEnvFile().CONVEX_DEPLOYMENT?.replace(/\s+#.*$/, "");
  let choice = args.includes("--keep-files") ? "1" : args.includes("--remove-files") ? "2" : "";

  say(`\n${bold("Uninstall Perry")}`);
  say(`\n  ${bold("1")}  Stop Perry, and keep everything`);
  say(dim(`     It stops starting at login and the perry command goes. Perry itself (${repo}) and all`));
  say(dim(`     it knows (${home}) stay, so it can be started again as it was.`));
  say(`\n  ${bold("2")}  Remove Perry from this computer, and everything it knows`);
  say(dim(`     The same, and deletes ${repo} (with .env.local, which holds your dashboard key) and`));
  say(dim(`     ${home}, which is ${yellow("all of Perry's data")}: your chats, memory, USER.md, tasks and jobs,`));
  say(dim(`     files Perry made, files you attached in chat, its skills, logs and workspace, and any`));
  say(dim(`     Node or npm packages installed just for Perry. There is no other copy; to keep one,`));
  say(dim(`     back up ${home} first.`));
  say(dim(`\n  Either way Node, pnpm, Bun and Codex stay installed.`));
  if (convex) say(dim(`  This install still has data on Convex (${convex}); neither choice touches it.`));

  if (!choice) {
    if (!process.stdin.isTTY) {
      say(red(`\n  Choose one: perry uninstall --keep-files, or perry uninstall --remove-files.\n`));
      return false;
    }
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      while (choice !== "1" && choice !== "2") {
        choice = (await rl.question(`\n  Choose 1 or 2 (Ctrl+C to cancel): `)).trim();
      }
      if (choice === "2") {
        const sure = (await rl.question(`  This deletes ${repo} and ${home}, with all your chats and memory, for good. Type ${bold("remove")} to go ahead: `)).trim().toLowerCase();
        if (sure !== "remove") {
          say(`\n  Nothing was changed.\n`);
          return false;
        }
      }
    } finally {
      rl.close();
    }
  }

  const { uninstall: removeService, serviceState } = await import("./service");
  // An open app would bring him back, and his service with him.
  const unnote = noteStopped("stop");
  removeService();
  // Not stopped after all: a stop noted beside a Perry still running would keep the next update from starting him.
  if (serviceState().running) unnote();
  const pet = await import("./pet");
  if (pet.installed()) await pet.off();
  pet.removeLauncher();
  (await import("../pet/desktop/login.js")).setOpenAtLogin(false);
  // The computer no longer needs waking for Perry.
  const wakeLeft = await (await import("../server/wake")).setWakeTimer(null);
  if (wakeLeft) say(yellow(`  ${wakeLeft}`));
  unlink();
  if (choice === "1") {
    say(dim(`  Removed the perry command from ${BIN_DIR}. Perry itself is kept at ${REPO}, and its data in ${HOME}.`));
    const asNode = process.versions.electron ? (process.platform === "win32" ? "set ELECTRON_RUN_AS_NODE=1 && " : "ELECTRON_RUN_AS_NODE=1 ") : "";
    say(dim(`  To start it again: ${PREBUILT ? `${asNode}"${process.execPath}" "${perryFile("scripts", "perry", REPO)}"` : `bun --cwd "${REPO}" scripts/perry.ts`} start\n`));
    return true;
  }

  // A checkout with work in it (someone developing Perry) is never deleted: only what git already has elsewhere goes.
  const unsaved = localWork();
  if (unsaved) say(yellow(`  Keeping ${REPO}: it has ${unsaved}. Delete it yourself if you do not need it.`));
  // Prebuilt, Perry's files are the release in his home, removed with it, or the desktop app's, which the owner deletes.
  const ownFolder = !PREBUILT || REPO.startsWith(`${HOME}${sep}`);
  // Nothing may be working inside what is about to go (Windows will not delete a folder that is a process's cwd).
  process.chdir(homedir());
  unlinkPath();
  const removed = [unsaved || !ownFolder ? true : removeFolder(REPO, "Perry itself"), removeFolder(HOME, "its data on this computer")].every(Boolean);
  say(!removed ? `\n  ${yellow("Perry is mostly removed; see above for what is left.")}`
    : unsaved ? `\n  ${green("Perry is removed from this computer,")} except its checkout at ${REPO}, kept for your work in it.`
      : `\n  ${green("Perry is removed from this computer.")}`);
  if (convex) say(dim(`  Its Convex deployment (${convex}) is still there. Delete it at dashboard.convex.dev if you want it gone.`));
  say(dim(`  Open a new terminal so it no longer has Perry on its PATH.\n`));
  return removed;
}

// --- Opening the dashboard ----------------------------------------------------

/** Open the dashboard with its key in the fragment, which is never sent to a server: the page gives it to Perry once, for an HttpOnly session cookie, and removes it. */
async function open(): Promise<boolean> {
  const key = readEnvFile().DASHBOARD_KEY;
  if (!key) {
    say(`\n${red(`No dashboard key in ${settingsFile()}.`)} Run ${bold("perry setup")} first.\n`);
    return false;
  }
  if (!(await dashboardUp()) && !(await start())) return false;
  const { openUrl } = await import("./lib");
  if (!(await openUrl(`${dashboardUrl()}/#key=${encodeURIComponent(key)}`))) {
    say(`  Open the dashboard and use this key: ${key}`);
    sayWhere("       ");
  } else {
    await done("dashboard opened");
  }
  warnOnNetwork();
  return true;
}

// --- The commands ---------------------------------------------------------------

async function status() {
  const { serviceState, servicePlan, serviceContext } = await import("./service");
  const ctx = serviceContext();
  const state = serviceState(ctx);
  // A crashed Perry can leave a dashboard on the port holding the database open,
  // which keeps the next start from migrating it. Clear such a stale holder first,
  // but only one of Perry's own (killPort), and only while the service is stopped:
  // a Perry still starting up is left to perry run.
  if (state.installed && !state.running && !(await runnerReady())) killPort(PORT);
  const up = await dashboardUp();
  say(`\n${bold("Perry")}  ${dim(REPO)}`);
  // "running" is only the supervisor: one whose children keep dying, or that couldn't start them, says it has failed.
  const said = state.running ? saidStatus() : null;
  const service = !state.running ? (state.installed ? yellow("stopped") : dim("not installed"))
    : said?.state === "failed" ? red(`failed: ${said.detail ?? "see perry logs"}`) : green("running");
  say(`  service    ${service}${state.installed ? dim(`  ${state.detail}`) : ""}`);
  const missing = missingPackages();
  if (missing.length) say(`  packages   ${red(`missing (${missing.join(", ")})`)}; run ${bold("perry update")}`);
  if (up) {
    sayWhere(`dashboard`);
    warnOnNetwork();
  } else say(`  dashboard  ${yellow(`not answering on ${dashboardUrl()}`)}`);
  const away = await (await import("./remote")).remoteLine();
  if (away) say(`  remote     ${away}`);
  const config = readRunnerConfig();
  say(`  computer   ${config.token ? `${config.name ?? hostname()}${dim(`, working in ${config.dir ?? "?"}`)}` : yellow("not connected")}`);
  say(dim(`  logs       ${servicePlan(ctx).logs ? "perry logs" : ctx.logFile}\n`));
}

/** The PIDs listening on a port, listeners only: `lsof -ti tcp:PORT` also names the clients connected to it. */
function listeningPids(port: number): number[] {
  try {
    if (process.platform === "win32") {
      const result = spawnSync("netstat", ["-ano"], { encoding: "utf8", windowsHide: true });
      const pids = new Set<number>();
      // TCP    127.0.0.1:7377    0.0.0.0:0    LISTENING    4123
      for (const line of (result.stdout ?? "").split("\n")) {
        const found = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i);
        if (found && Number(found[1]) === port) pids.add(Number(found[2]));
      }
      return [...pids];
    }
    const result = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
    return [...new Set((result.stdout ?? "").split(/\s+/).filter(Boolean).map(Number))].filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  } catch {
    return [];
  }
}

/** Whether a listening process is Perry's: it works in this checkout. A port some other program holds is left alone. */
function isPerryProcess(pid: number): boolean {
  try {
    if (process.platform === "win32") {
      const result = spawnSync("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: "utf8", windowsHide: true });
      return (result.stdout ?? "").toLowerCase().includes(REPO.toLowerCase());
    }
    const result = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
    const cwd = (result.stdout ?? "").split("\n").find((line) => line.startsWith("n/"))?.slice(1);
    if (!cwd) return false;
    return cwd === REPO || cwd.startsWith(`${REPO}${sep}`);
  } catch {
    return false;
  }
}

/** End whatever of Perry's is still holding a port — its dashboard, its runner — never another program's process. */
function killPort(port: number) {
  for (const pid of listeningPids(port)) {
    if (pid === process.pid || !isPerryProcess(pid)) continue;
    try {
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(pid, "SIGKILL");
    } catch { /* already exited */ }
  }
}

/**
 * `[perry-step] <phase>` on a line of its own, for the desktop app's setup (pet/desktop/setup.js) to show which part
 * of `perry setup --from-app` is running, and which one failed: settings, build, service, ready, then finish once Perry
 * is up and only tidying remains. Nothing otherwise.
 */
function step(phase: "settings" | "build" | "service" | "ready" | "finish") {
  if (process.argv.includes("--from-app")) say(`[perry-step] ${phase}`);
}

/** A dashboard that misses a check or two, or is started again by `perry run`, is back within this. */
const STUCK_MS = 15_000;
/** And gets at least this, when it was the runner that failed until now. */
const STUCK_LEAST_MS = 6_000;

/**
 * Whether the `perry run` running now has failed, and its dashboard doesn't answer, for long enough that it won't come
 * right by itself soon: it waits up to five minutes between tries. One still starting doesn't count, unless it died
 * just before.
 */
async function stuck(): Promise<boolean> {
  const since = failedSince();
  if (since === null || await dashboardUp()) return false;
  const well = async () => (failedSince() === null && !saidStatus()?.failures) || await dashboardUp();
  return !(await waitFor(well, Math.max(STUCK_LEAST_MS, since + STUCK_MS - Date.now()) / 1000));
}

/** Whether another program has Perry's port, so that he couldn't listen on it. */
const portTaken = () => new Promise<boolean>((resolveTaken) => {
  const probe = createServer();
  probe.once("error", (error: NodeJS.ErrnoException) => resolveTaken(error.code === "EADDRINUSE"));
  probe.listen(PORT, HOST, () => probe.close(() => resolveTaken(false)));
});

/** `unlessStopped`: an update's start, which leaves one the owner stopped or quit meanwhile so. */
async function start({ pet = true, unlessStopped = false } = {}): Promise<boolean> {
  const began = Date.now();
  const { install, serviceState, serviceContext, servicePlan, runSteps, serviceCurrent } = await import("./service");
  if (!readEnvFile().DASHBOARD_KEY) {
    say(`\n${red("Perry is not set up yet.")} Run ${bold("perry setup")} first.\n`);
    return false;
  }
  if (!unlessStopped) {
    if (stoppedBy() === "quit") {
      // An immediate reopen usually sees Quit's last moments. Give it a chance to exit before asking
      // PowerShell whether its PID was reused. A Quit still running can stop the replacement service.
      const finished = async () => process.platform === "win32" && Date.now() - began < 2000
        ? !lockedBy(PATHS.stopped).some(present) : !perryProcessAlive(PATHS.stopped);
      if (!(await waitFor(finished, 30, true))) {
        // The desktop retries a slow Quit. "Perry needs" is reserved for missing prerequisites.
        say(red("Perry is still quitting. Wait a moment, then try again."));
        return false;
      }
    }
    rmSync(PATHS.stopped, { force: true });
  } else if (stoppedBy()) return false;
  // Before anything waits on a dashboard that can't start without them.
  if (!ensurePackages()) return false;
  const ctx = serviceContext();
  const state = serviceState(ctx);
  const failed = state.running && await stuck();
  if ((!state.running || failed) && !hasNode()) return false;
  if (!existsSync(BUILD_ID) && !(await build())) return false;
  step("service");
  // Gone before he is started again: launchctl bootout doesn't wait for him, and bootstrap fails while he is there.
  if (failed) await stop({ quiet: true, pet: false });
  if (failed || (!state.held && !supervisorAlive() && !(await dashboardUp()))) {
    // A dashboard a crash left behind is ended; anything else there is the owner's to quit (runPerry, as hasNode).
    const left = found(children());
    for (const { pid } of left) try { process.kill(pid, "SIGKILL"); } catch { /* it ended just now */ }
    if (left.length) await waitFor(async () => !(await portTaken()), 5);
    if (await portTaken()) {
      say(red(`Perry needs port ${PORT}, and another program on this computer is using it. Quit that program, then try again.`));
      return false;
    }
  }
  // Replace the old PowerShell launcher when an existing Windows install is next started/updated.
  const legacy = ctx.platform === "win32" && !existsSync(join(HOME, "service", "runner.exe"));
  // A stopped service another Perry wrote (an earlier desktop setup's checkout on Bun) is written again for this one,
  // rather than started; a running one is left running, unless it has failed: that one is written and started afresh,
  // with the PATH this command has now, as starting it would do nothing.
  if (!state.installed || !state.running || legacy || failed) {
    if (ctx.platform === "win32" || !state.installed || failed || !serviceCurrent(ctx)) {
      if (!install()) return false;
    } else {
      // launchd can keep a clean Quit throttled for 30 seconds. A plist can also survive an unloaded job,
      // which kickstart can't find. Reload the existing plist only when no launch or restart is pending.
      const plan = servicePlan(ctx);
      const reload = ctx.platform === "darwin" && !state.held;
      if (!runSteps(reload ? plan.install : plan.start, false)) return false;
    }
  }
  step("ready");
  const waiting = await spinner("Starting Perry…");
  // One that dies each time it starts won't be ready in the rest of the time either.
  const dying = async () => {
    const status = saidStatus();
    // What one before this start left isn't about this one.
    return status !== null && status.at >= began && status.failures >= 4 && !(await dashboardUp());
  };
  // Nor one who was stopped meanwhile.
  const stopped = () => stoppedBy() !== null;
  let up = false;
  await waitFor(async () => stopped() || (up = await runnerReady()) || await dying(), 90, true);
  up &&= !stopped();
  if (!up && stopped()) {
    waiting.fail(yellow("Perry was stopped while he was starting."));
    return false;
  }
  if (!up) {
    waiting.fail(yellow(`Perry didn't start. Troubleshooting → Show logs, in the Perry app's menu, says why.`));
    return false;
  }
  waiting.succeed(`running at ${dashboardUrl()}${state.installed ? "" : dim(", and from every login on")}`);
  // The desktop pet starts with Perry (and stops with him), unless `perry pet off` sent him away.
  if (pet) await (await import("./pet")).resume();
  sayAlso("  ");
  return true;
}

/**
 * `pet: false` leaves the desktop pet as it is: `perry update` restarts Perry under him and reloads his page. `failed` is
 * called when the service manager refused, and Perry still runs.
 */
async function stop({ quiet = false, pet = true, failed = () => {} } = {}) {
  const { serviceContext, servicePlan, serviceState, runSteps, endServiceProcess } = await import("./service");
  const ctx = serviceContext();
  const ok = runSteps(servicePlan(ctx).stop, false);
  if (ctx.platform === "win32") endServiceProcess();
  if (!ok && serviceState(ctx).running) failed();
  // launchctl kill returns before Perry is gone, and a start right after (the app's Restart) would find him running.
  if (ctx.platform === "darwin") await waitFor(async () => !serviceState(ctx).running, 20);
  killPort(PORT);
  if (pet) await (await import("./pet")).quit();
  if (!quiet) await done("stopped");
}

/** How long Quit waits for Perry to stop by himself before what is left of him is ended. */
const QUIT_MS = 10_000;

type Started = { pid: number; parent: number; group: number; born: number };
/** A process Perry's own files name, and when they came to: it was born by then, or has its number from one that was. */
type Recorded = { pid: number; at: number };

/** Every process here but this one, with who started it and when. Null if the snapshot failed. */
function processes(): Started[] | null {
  if (process.platform === "win32") {
    // A full Win32_Process query can take longer than Quit itself. Only these three fields establish
    // ownership. If Windows can't give us a snapshot, leave the task and verified supervisor to stop it.
    const script = `$ProgressPreference = 'SilentlyContinue'; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | Where-Object CreationDate | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())" }`;
    const listed = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", windowsHide: true, timeout: 8000 });
    if (listed.status !== 0 || !listed.stdout?.trim()) return null;
    return (listed.stdout ?? "").split(/\r?\n/).flatMap((line) => {
      const [pid, parent, born] = line.split(" ").map(Number);
      return !pid || !born || pid === process.pid ? [] : [{ pid, parent, group: 0, born }];
    });
  }
  const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024 });
  if (listed.status !== 0 || !listed.stdout?.trim()) return null;
  return (listed.stdout ?? "").split("\n").flatMap((line) => {
    const [, pid, parent, group, stat, born] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line) ?? [];
    // One that ended and waits to be noticed (Z) is gone.
    return !pid || stat.startsWith("Z") || Number(pid) === process.pid ? [] : [{ pid: Number(pid), parent: Number(parent), group: Number(group), born: Date.parse(born) }];
  });
}

/** The runner and the dashboard, as the last `perry run` here recorded them. */
function children(): Recorded[] {
  try {
    return z.object({ children: z.array(z.object({ pid: z.number(), at: z.number() })) }).parse(JSON.parse(readFileSync(PATHS.status, "utf8"))).children;
  } catch {
    // No file, a half-written one, or an earlier release's.
    return [];
  }
}

/** The process a lock names. */
function lockedBy(file: string): Recorded[] {
  try { return [{ pid: parseInt(readFileSync(file, "utf8"), 10), at: statSync(file).mtimeMs }]; } catch { return []; }
}

/** The OS can tell us a PID is gone immediately. A live PID still needs its birth checked before any signal. */
function present({ pid }: { pid: number }) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

const snapshotFor = (recorded: { pid: number }[]) => recorded.some(present) ? processes() : [];

/** Those of `recorded` that are still there (ps gives whole seconds). */
const found = (recorded: Recorded[], now = snapshotFor(recorded)) => (now ?? []).filter(({ pid, born }) => recorded.some((one) => one.pid === pid && born <= one.at + 2000));

/**
 * Those of `his` that are still there, and what they have started since, kept in `his`. A number that is another's by
 * now is dropped (ps gives whole seconds), and a program left running in one's process group is his too.
 */
function grown(his: Map<number, Started>, now = snapshotFor([...his.values()])): number[] | null {
  // A failed query proves neither that they ended nor that their PIDs are still safe to signal.
  if (!now) return null;
  const at = new Map(now.map((found) => [found.pid, found]));
  for (const [pid, known] of his) if (Math.abs((at.get(pid)?.born ?? 0) - known.born) > 2000) his.delete(pid);
  // Windows goes on naming a parent that ended, whose number may be one of his by now: then it is the younger.
  const started = ({ parent, born }: Started) => born >= (his.get(parent)?.born ?? Infinity) - 2000;
  for (let grew = true; grew;) {
    grew = false;
    for (const one of now) if (!his.has(one.pid) && (started(one) || his.has(one.group))) { his.set(one.pid, one); grew = true; }
  }
  return [...his.keys()];
}

/** Wait for the tree to end, then force only processes verified again in that round. */
async function finishStopping(his: Map<number, Started>): Promise<boolean> {
  const until = Date.now() + QUIT_MS;
  while (his.size && Date.now() < until) {
    if (grown(his)?.length === 0) return true;
    await new Promise((next) => setTimeout(next, 200));
  }
  for (let round = 0; round < 5 && his.size; round++) {
    const left = grown(his);
    if (!left) return false;
    if (!left.length) return true;
    for (const pid of left) try { process.kill(pid, "SIGKILL"); } catch { /* it ended just now */ }
    await new Promise((next) => setTimeout(next, 200));
  }
  return grown(his)?.length === 0;
}

/**
 * What a `perry run` that ended without stopping them (killed, crashed) left running: the runner and the dashboard its
 * status names, and what they started. The dashboard would keep its port and the runner its lock, so the next one
 * could not start. Ended by PID and birth, never by name, and only by the `perry run` that holds the lock now.
 */
async function endLeftBehind(token?: string): Promise<number> {
  const recorded = children();
  const file = token && runnerLock(token);
  const [lock] = file ? lockedBy(file) : [];
  const now = snapshotFor(lock ? [...recorded, lock] : recorded);
  // A killed runner can leave its lock behind. Windows can give that PID to a different process before we
  // reopen. Only a process born after the lock (or this new supervisor itself) proves the number was reused.
  if (file && lock && (lock.pid === process.pid || now?.some(({ pid, born }) => pid === lock.pid && born > lock.at + 2000))) {
    const [current] = lockedBy(file);
    if (current?.pid === lock.pid && current.at === lock.at) rmSync(file, { force: true });
  }
  // Cleanup is best effort. The runner lock and dashboard port still guard a start if Windows can't tell.
  if (!now) {
    say(yellow("Could not check which processes the previous Perry left running. Leaving them alone."));
    return 0;
  }
  const his = new Map(found(recorded, now).map((one) => [one.pid, one]));
  grown(his, now);
  const count = his.size;
  if (!count) return 0;
  for (const pid of grown(his) ?? []) killTree(pid);
  if (!(await finishStopping(his))) {
    say(yellow("Could not confirm the previous Perry stopped."));
    return 0;
  }
  return count;
}

/**
 * The desktop app's Quit (`perry stop --quit`): Perry off with everything he started, and not back until he is opened
 * again (stoppedBy). He is asked to stop, as `perry stop` does, and what is left of him after QUIT_MS is ended: only
 * the processes his own files name (perry.pid, status.json, the runner's lock) and those they started, by PID and birth,
 * never by name.
 * The app has gone by then, so nothing here waits for it, or is waited for.
 */
async function quit(): Promise<boolean> {
  noteStopped("quit");
  const { serviceContext, servicePlan, endServiceProcess, servicePid } = await import("./service");
  const ctx = serviceContext();
  const lock = join(HOME, "perry.pid");
  const token = readRunnerConfig().token;
  const owner = lockedBy(lock);
  const recorded = [...owner, ...children(), ...(token ? lockedBy(runnerLock(token)) : [])];
  const stop = servicePlan(ctx).stop;
  // Task Scheduler owns the Windows launcher. Ending it closes the job that holds its entire tree.
  // Give that a moment before starting PowerShell, which can take longer than the next launch.
  if (ctx.platform === "win32") {
    for (const { argv } of stop) {
      const ended = spawnSync(argv[0], argv.slice(1), { stdio: "ignore", windowsHide: true, timeout: 5000 });
      if (ended.status === 0) await waitFor(async () => !recorded.some(present), 1, true);
    }
  }
  // A terminal, an older Windows launcher, or another service manager can leave descendants behind.
  const before = snapshotFor(recorded);
  if (ctx.platform === "win32") {
    endServiceProcess();
    // One run in a terminal.
    const pid = servicePid(ctx, lock, true);
    if (pid) killTree(pid);
  } else {
    // systemctl stop returns only once he is gone, which may be never: not waited for.
    for (const { argv } of stop) spawn(argv[0], argv.slice(1), { stdio: "ignore", windowsHide: true }).on("error", () => { /* no service manager: he is asked below */ }).unref();
  }
  // Retry a failed listing after asking the service to stop. Either way, give a foreground supervisor
  // the same chance to shut down its children before forcing any survivors to exit.
  const now = before ?? snapshotFor(recorded);
  const roots = found(recorded, now);
  const his = new Map(roots.map((root) => [root.pid, root]));
  grown(his, now);
  if (ctx.platform !== "win32") {
    const supervisor = found(owner, now);
    for (const { pid } of supervisor.length ? supervisor : roots) killTree(pid);
  }
  const stopped = now !== null && await finishStopping(his);
  // Nothing is due that this computer should wake for (a task on Windows, set from WSL too).
  const { setWakeTimer, WAKE_TASK } = await import("../server/wake");
  if (ctx.platform === "win32") {
    // Best effort, including when there was no timer. Starting PowerShell here holds up an immediate reopen.
    spawnSync("schtasks", ["/Delete", "/TN", WAKE_TASK, "/F"], { stdio: "ignore", windowsHide: true, timeout: 5000 });
  } else await setWakeTimer(null);
  return stopped;
}

/** Perry's backend as this machine's CLI calls it: the running server, with the dashboard key. */
async function backend() {
  const { BackendClient } = await import("../client/backend");
  return new BackendClient(`http://127.0.0.1:${PORT}`, { adminKey: readEnvFile().DASHBOARD_KEY });
}

/** With a bot nobody has claimed, a code to claim it with, from the running server. */
async function pairTelegram() {
  const env = readEnvFile();
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const client = await backend();
  const status = await client.call<{ claimed: boolean }>("installation:status").catch(() => null);
  if (!status || status.value.claimed) return;
  const bot = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`).then((r) => r.json(), () => null) as { result?: { username?: string } } | null;
  const code = await client.call<{ code: string }>("installation:startPairing").then((result) => result.value.code, () => null);
  if (!code) { say(yellow(`  Could not make a pairing code; ${bold("perry pair")} tries again.`)); return; }
  say(`\n  To make Perry yours, send ${bold(`@${bot?.result?.username ?? "your bot"}`)} this code on Telegram ${dim("(it expires in an hour)")}:`);
  say(`\n      ${bold(green(code))}\n`);
}

/** `args` go on to setup.ts: `--engine <kind>` names the default engine, `--lan` or `--no-lan` where the dashboard listens, without asking. */
async function setup(args: string[]) {
  // The desktop app setting Perry up (pet/desktop/setup.js): it is the pet, and it opens the dashboard itself.
  const fromApp = args.includes("--from-app");
  step("settings");
  const configured = exec(perryScript("setup", ["--from-perry", ...args]), { env: withSettings() });
  if (configured.code !== 0) process.exit(configured.code);

  step("build");
  if (!(await build({ showProgress: true }))) process.exit(1);
  // Desktop setup stops the previous release before switching. A retry may find this one already running
  // after a slow start. Let start() check it before stopping anything.
  if (process.platform === "win32" && !fromApp) (await import("./service")).endServiceProcess();
  if (!(await start({ pet: !fromApp }))) process.exit(1);
  step("finish");
  await pairTelegram();

  // An install that kept its data on Convex brings it over with an older Perry first (INSTALL.md).
  if (readEnvFile().CONVEX_DEPLOYMENT) say(yellow(`  This install still names a Convex deployment. To bring its data over, see "Coming from a Convex install" in INSTALL.md.`));

  // An engine not signed in was said by setup.ts, where it was checked.
  // The desktop runs a release directly. A locked bin folder or shell profile can't make a ready dashboard fail.
  try {
    link({ quiet: fromApp });
  } catch (error) {
    if (!fromApp || !PREBUILT) throw error;
    say(yellow(`  Could not install the optional perry command (${error instanceof Error ? error.message : error}).`));
  }
  if (fromApp) return;
  await open();
  say(dim(`  perry status | logs | stop | start | open | update | doctor\n`));
}

// --- Updating a release -------------------------------------------------------

type Outcome = Omit<UpdateResult, "id" | "by" | "at" | "log">;

/**
 * The release that the dashboard asked for, got while Perry keeps running (pet/desktop/release.js, downloadRelease), then handed to
 * a `perry update --finish` of its own, outside Perry's service: switching releases stops the service, and with it
 * everything it started, this process included. That finishes as `perry update` does (finishRelease) and leaves how
 * it went in update-result.json, which the new release's dashboard reads as it starts.
 */
async function releaseSelfUpdate({ asked, from, version: to, say, record }: { asked: UpdateRequest; from: string; version: string; say: (line: string) => void; record: (outcome: Outcome) => void }) {
  const title = `Perry ${to}`;
  say(`${title} is out; getting it while Perry keeps running`);
  try {
    await downloadRelease({ home: HOME, base: releaseFeed(REPO, withSettings()).base, version: to, note: say });
  } catch (error) {
    return record({ ok: false, from, to, title, error: `${error instanceof Error ? error.message : String(error)} Nothing was changed.` });
  }
  say(`switching to ${title}; Perry stops and starts again on it`);
  const handed = handOver(["update", "--finish", to, "--id", asked.id, "--by", asked.by]);
  if (handed) record({ ok: false, from, to, title, error: `Perry ${to} was downloaded, but switching to it couldn't start: ${handed}` });
}

/**
 * `perry <args>`, this release's, run outside Perry's service so that stopping the service doesn't stop it: in a unit
 * of its own under systemd (which stops a service's every process), detached elsewhere (launchd stops the service's
 * own process group; Task Scheduler leaves what a task started running). Its output goes to update.log in Perry's
 * folder. Resolves null once started, else why not.
 */
function handOver(args: string[]): string | null {
  const argv = [process.execPath, perryFile("scripts", "perry", REPO), ...args];
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of ["PERRY_SUPERVISOR", "INVOCATION_ID", "JOURNAL_STREAM", "PERRY_SERVICE_PID_FILE"]) delete env[name];
  if (process.platform === "linux" && process.env.INVOCATION_ID) {
    // systemd-run starts its unit with the manager's environment, not this one: what Perry reads is passed along.
    const passed = Object.keys(env).filter((name) => /^(PERRY_|XDG_|DBUS_)/.test(name) || ["HOME", "PATH", "USER", "LANG"].includes(name));
    const ran = spawnSync("systemd-run", ["--user", "--collect", "--quiet", `--unit=perry-update-${Date.now()}`, `--working-directory=${HOME}`,
      ...passed.map((name) => `--setenv=${name}=${env[name]}`), "--", ...argv], { encoding: "utf8", env });
    if (ran.status === 0) return null;
    process.stdout.write(`${new Date().toISOString()} [perry] systemd-run failed (${(ran.stderr || ran.error?.message || "").trim().slice(-200)}); starting it detached instead\n`);
  }
  try {
    const log = openSync(join(HOME, "update.log"), "a");
    // Windows: `perry stop` ends the supervisor with its whole process tree (taskkill /T), which follows parent PIDs.
    // A go-between that starts the switch and exits at once leaves it with no living parent in that tree.
    const [program, rest] = process.platform === "win32"
      ? [process.execPath, ["-e", HAND_OVER_WIN32]]
      : [argv[0], argv.slice(1)];
    const child = spawn(program, rest, { cwd: HOME, env: { ...env, PERRY_HAND_OVER: JSON.stringify(argv) }, detached: true, stdio: ["ignore", log, log], windowsHide: true });
    child.unref();
    closeSync(log);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The Windows go-between of handOver: starts PERRY_HAND_OVER's argv, detached, its output where this one's goes, and exits. */
const HAND_OVER_WIN32 = `const [program, ...args] = JSON.parse(process.env.PERRY_HAND_OVER); delete process.env.PERRY_HAND_OVER;
require("node:child_process").spawn(program, args, { detached: true, stdio: "inherit", windowsHide: true }).unref();`;

/** `perry start` of the release in `dir`, on its own Node: its code, not this one's, writes the service for it. */
function startRelease(dir: string): boolean {
  const { program, env } = releaseProgram(dir);
  const ran = spawnSync(program, [join(dir, "scripts", "perry.mjs"), "start", "--keep-pet", "--unless-stopped"], { cwd: dir, env: { ...process.env, ...env }, stdio: "inherit", windowsHide: true });
  return ran.status === 0;
}

/**
 * Perry on release `target`, whole in Perry's folder: Perry stopped if he runs, runtime/current pointed at it (the
 * release before kept, older ones gone), and Perry started again on it, which writes his service for it. A release
 * that doesn't start is left: current goes back to the one before, which starts again. `record` hears how it went.
 */
async function finishRelease({ target, record = () => {}, tell = say }: { target: string; record?: (outcome: Outcome) => void; tell?: (line: string) => void }): Promise<boolean> {
  const { serviceState } = await import("./service");
  const previous = await releaseInUse(HOME);
  const to = releaseVersion(target) ?? undefined;
  const from = (previous && releaseVersion(previous)) ?? undefined;
  const title = `Perry ${to}`;
  if (previous === target) {
    record({ ok: true, from, to, title });
    return true;
  }
  // Stopped or quit meanwhile, he is left so: the new release starts when he is next started.
  const ended = () => stoppedBy() !== null;
  const held = serviceState().held || supervisorAlive();
  if (held) {
    tell(`  stopping Perry ${from ?? ""}`.trimEnd());
    await stop({ quiet: true, pet: false });
    // A service manager may return before Perry is gone (launchctl kill), and a new Perry never starts beside him.
    if (!(await waitFor(async () => !serviceState().held && !supervisorAlive() && !(await dashboardUp()), 60))) {
      const error = "Perry didn't stop, so the update was left. Nothing was changed.";
      tell(red(`  ${error}`));
      record({ ok: false, from, to, title, error });
      if (previous && !ended()) startRelease(previous);
      return false;
    }
  }
  await useRelease({ home: HOME, target, previous, platform: process.platform });
  tell(`  ${green("✓")} ${title} is the release in use`);
  // Said once it is sure: the new dashboard, started meanwhile, reads it at its next look.
  if (!held || ended() || startRelease(target) || ended()) {
    record({ ok: true, from, to, title });
    return true;
  }
  if (!previous) {
    record({ ok: false, from, to, title, error: `${title} didn't start.` });
    return false;
  }
  tell(yellow(`  ${title} didn't start; going back to Perry ${from}`));
  await stop({ quiet: true, pet: false });
  await waitFor(async () => !serviceState().held && !supervisorAlive(), 60);
  await useRelease({ home: HOME, target: previous, previous: target, platform: process.platform });
  const back = ended() || startRelease(previous);
  record({ ok: false, from, to, title, error: back ? `${title} didn't start, so Perry went back to the version he was on.` : `${title} didn't start, and going back didn't start Perry either. Restart this computer, then try again.` });
  return false;
}

/** `perry update --finish <version> --id <id> --by owner|nightly`: the end of an update the dashboard asked for. */
async function finishAsked(args: string[]) {
  const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
  const to = value("--finish");
  const id = value("--id");
  const by = value("--by") === "nightly" ? "nightly" : "owner";
  if (!to || !/^[A-Za-z0-9._+-]+$/.test(to) || !id) {
    say(red("  perry update --finish needs a version and --id."));
    process.exit(1);
  }
  const log: string[] = [];
  const tell = (line: string) => { say(line); log.push(line); };
  const record = (outcome: Outcome) => {
    const result: UpdateResult = { id, by, at: Date.now(), ...outcome, log: tail(log.join("\n").replace(/\x1b\[[0-9;]*m/g, ""), 40) };
    writeFileSync(PATHS.updateResult, `${JSON.stringify(result, null, 2)}\n`);
  };
  const target = join(releasesDir(HOME), to);
  if (releaseVersion(target) !== to) {
    record({ ok: false, to, title: `Perry ${to}`, error: `Perry ${to} isn't whole in Perry's folder. Download the update again.` });
    process.exit(1);
  }
  tell(`${new Date().toISOString()} [perry] switching to Perry ${to}`);
  process.exit((await whileUpdating(() => finishRelease({ target, record, tell }))) ? 0 : 1);
}

/** `perry update` for a release: the newest on his channel, if newer, got, checked and switched to (finishRelease). */
async function updateRelease() {
  const found = await standing(REPO, { env: withSettings() });
  if (found.problem) {
    say(red(`  ${found.problem}`));
    process.exit(1);
  }
  if (!found.behind || !found.latest) {
    say(`  ${green("✓")} Perry ${found.head} is the latest ${releaseFeed(REPO, withSettings()).channel} release`);
    return;
  }
  const to = found.latest.sha;
  const getting = await spinner(`Getting Perry ${to}…`);
  let target: string;
  try {
    target = await downloadRelease({ home: HOME, base: releaseFeed(REPO, withSettings()).base, version: to });
  } catch (error) {
    getting.fail(red(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
  getting.succeed(`Perry ${to}, checked against its release's checksums`);
  if (!(await whileUpdating(() => finishRelease({ target })))) process.exit(1);
  if (!(await serviceStateNow()).held) say(dim(`  Perry wasn't running, and stays stopped until he is started.`));
  say("");
}

const serviceStateNow = async () => (await import("./service")).serviceState();

// The CLI and the supervisor still have the previous checkout's modules in
// memory. Start only the pet step from the new checkout, keeping the old HEAD
// so an unchanged pet can just reload. Never rerun the install or build.
async function refreshUpdatedPet(from: string | undefined, report: (line: string) => void) {
  // Match pet.installed() without importing the next revision into this one.
  if (!existsSync(join(REPO, "pet", "node_modules", "electron"))) return true;
  const result = await runIn(perryScript("perry", ["pet", "refresh", ...(from ? [from] : [])]));
  if (result.output.trim()) report(tail(result.output, 6));
  if (result.code === 0) return true;
  report("Perry updated, but the desktop pet could not refresh.");
  return false;
}

async function update(fromApp: boolean) {
  say(`\n${bold("Updating Perry")}`);
  if (PREBUILT) return updateRelease();
  // Before anything changes: without it the new dashboard can't be built.
  if (!hasNode()) process.exit(1);
  // Where it was, to tell afterwards whether the desktop pet's own files changed.
  let from: string | undefined;
  if (existsSync(join(REPO, ".git"))) {
    const head = exec(tool("git", ["rev-parse", "--verify", "HEAD"]), { quiet: true });
    if (head.code === 0) from = head.output.trim();
    const pulling = await spinner("Getting the latest Perry…");
    const pulled = await runIn(tool("git", ["pull", "--ff-only"]));
    if (pulled.code !== 0) {
      pulling.fail(red("git pull failed; commit or stash local changes, then try again."));
      say(dim(tail(pulled.output, 6)));
      process.exit(1);
    }
    pulling.succeed(/Already up to date/i.test(pulled.output) ? "already the latest" : "got the latest");
  }
  const installing = await spinner("Installing packages…");
  const installed = await runIn(tool("pnpm", ["install", "--frozen-lockfile"]));
  if (installed.code !== 0) {
    installing.fail(red("pnpm install failed:"));
    say(dim(tail(installed.output)));
    process.exit(1);
  }
  installing.succeed("packages installed");
  // The backend is part of the dashboard's server, so the new build is all there is to deploy;
  // its database moves forward on its own when the server starts.
  // The running dashboard serves from the build, so it stops while a new one is made.
  const { serviceState } = await import("./service");
  const wasRunning = serviceState().running;
  await whileUpdating(async () => {
    if (wasRunning) await stop({ quiet: true, pet: false });
    if (!(await build())) process.exit(1);
    if (wasRunning && stoppedBy() === null && !(await start({ pet: false }))) process.exit(1);
  });
  const refreshed = await refreshUpdatedPet(from, say);
  // The desktop uses the last line in its notification and a successful
  // dashboard update to bring Perry back, even when the pet needs attention.
  if (fromApp) return;
  if (!wasRunning) say(dim(`  Perry was not running; ${bold("perry start")} starts it.`));
  if (!refreshed) {
    say("Run perry pet refresh to retry without rebuilding the dashboard.");
    process.exit(1);
  }
  say("");
}

const HELP = `
  ${bold("perry")} setup | start | stop | status | logs [--no-follow] | open | remote [off] | update | doctor | pair | pet | desktop | notify | worker | run | uninstall

  ${bold("setup")}      set Perry up (or check it), start it in the background, open the dashboard;
             ${bold("--engine")} codex|claude|grok|antigravity picks the default engine without asking;
             ${bold("--lan")} lets your phone and other computers open the dashboard, ${bold("--no-lan")} keeps it to this one
  ${bold("start")}      start Perry in the background, from now on at every login
  ${bold("stop")}       stop it
  ${bold("status")}     whether it is running, and where
  ${bold("logs")}       follow service logs until Ctrl+C; --no-follow shows recent lines once
  ${bold("open")}       start Perry if needed and open the unlocked dashboard
  ${bold("remote")}     an https address for your phone and other computers, over Tailscale; ${bold("remote off")} takes it away
  ${bold("update")}     the latest Perry: a release gets the newest on its channel; a checkout pulls, installs, rebuilds; then restarts
  ${bold("notify")}     --name <worker> --result <file> [--ask <text>] [--chat <id>] [--event <id>] [--token <token>]
  ${bold("worker")}     run --name <worker> --result <file> [--chat <id>] [--ask <text>] -- <command…>; supervised, reports any exit
               register --name <worker> --result <file> [--chat <id>] [--ask <text>]; returns run and final-step notify commands
  ${bold("doctor")}     check this machine and Perry's server
  ${bold("pair")}       a new code to claim Perry on Telegram
  ${bold("pet")}        Perry on your desktop, with your to-dos; ${bold("pet off")} to stop him
  ${bold("desktop")}    Perry's desktop app: the dashboard in a window, a tray and notifications
  ${bold("run")}        run Perry in this terminal instead of the background
  ${bold("uninstall")}  stop Perry; keep its files, or remove them from this computer
`;

async function main() {
  const [command = "help", ...rest] = process.argv.slice(2);
  // What starts Perry, builds him or looks for his tools finds what the owner's terminal finds, opened from the app too.
  if (["setup", "start", "open", "update", "doctor"].includes(command)) {
    await (await import("./path")).useOwnersPath([...(RELEASE_BIN ? [RELEASE_BIN] : []), ...ownBins()]);
  }
  switch (command) {
    case "setup": return setup(rest);
    // --keep-pet: the desktop app stops and starts Perry from its menu, and is the pet's own process.
    case "start": return process.exit((await start({ pet: !rest.includes("--keep-pet"), unlessStopped: rest.includes("--unless-stopped") })) ? 0 : 1);
    // --quit: the app's own Quit (quit, above).
    case "stop":
      if (rest.includes("--quit")) return process.exit((await quit()) ? 0 : 1);
      return stop({ pet: !rest.includes("--keep-pet"), failed: noteStopped("stop") });
    case "status": return status();
    case "logs": return process.exit(exec(perryScript("service", ["logs", ...rest]), { env: withSettings() }).code);
    case "open": return process.exit((await open()) ? 0 : 1);
    case "remote": return process.exit((await (await import("./remote")).remote(rest)) ? 0 : 1);
    case "update": return rest[0] === "--finish" ? finishAsked(rest) : update(rest.includes("--from-app"));
    case "notify": return process.exit((await (await import("./notify")).notify(rest, readEnvFile())) ? 0 : 1);
    case "worker": {
      if (rest[0] === "run") return process.exit((await (await import("./worker")).run(rest.slice(1), readEnvFile())) ? 0 : 1);
      if (rest[0] !== "register") { say("Use perry worker run --name <worker> --result <file> [--chat <id>] -- <command…>"); process.exit(1); }
      return process.exit((await (await import("./notify")).notify(rest, readEnvFile())) ? 0 : 1);
    }
    // Its checks load the runner's modules, which need the packages: without them it says so, rather than crash.
    case "doctor": {
      const missing = missingPackages();
      if (missing.length) {
        say(`\n${red("✗")} packages   ${red(`missing (${missing.join(", ")})`)}; run ${bold("perry update")}, then ${bold("perry doctor")} again\n`);
        return process.exit(1);
      }
      return process.exit(exec(perryScript("doctor", rest), { env: withSettings() }).code);
    }
    case "pair": return process.exit(exec(perryScript("pair"), { env: withSettings() }).code);
    case "pet": return process.exit((await (await import("./pet")).pet(rest)) ? 0 : 1);
    case "desktop": return process.exit((await (await import("../pet/desktop/cli")).desktop(rest)) ? 0 : 1);
    case "run": return runForeground(rest.includes("--background"));
    case "link": return process.exit(link() ? 0 : 1);
    case "running": return running();
    case "uninstall": return process.exit((await uninstall(rest)) ? 0 : 1);
    case "help": case "--help": case "-h": return say(HELP);
    default:
      say(`\n  ${red(`Unknown command: ${command}`)}`);
      say(HELP);
      process.exit(1);
  }
}

if (isEntry(import.meta.url, "perry")) {
  // Where a checkout's launcher has Bun start (--cwd): Perry's own folder, whatever folder the command was typed in.
  if (PREBUILT) process.chdir(REPO);
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
