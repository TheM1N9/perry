import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { CLI_PACKAGES, CLI_SOURCES, versionIn, type EngineKind } from "../convex/lib/engines";
import type { EngineStatus } from "./engine";
import { killTree } from "./engines/process";
import { engineBins, engineDir, engineOwnBin, PATHS, perryFile } from "./home";

/**
 * How current each engine's CLI is on this computer: the newest release, and
 * the command that updates it here. The minimum Perry works with is in
 * convex/lib/engines.ts, which says what an engine's version means.
 *
 * The newest release is looked up where each CLI publishes it: npm's
 * registry, whose releases Codex's Homebrew cask, Claude Code's native
 * installer and Grok's own installer follow too, or the ACP registry for the
 * CLIs Perry downloads from it (fx, installed by its own script, has none). It is looked up at most
 * every six hours, in the background, and kept in engine-versions.json in
 * Perry's home: an engine's status reads what was found last and never waits
 * for it, so a reply is never slowed by it, and offline nothing changes but
 * that it is not refreshed.
 *
 * PERRY_NPM_REGISTRY names another registry (tests serve their own).
 */

const CHECK_MS = 6 * 60 * 60_000;
/** After a look-up that failed (offline, say), the next is tried this much later. */
const RETRY_MS = 30 * 60_000;

/** What the last look-up found, and when it was, found or not. */
type Looked = { latest?: string; at: number; found: boolean };
let known: Partial<Record<EngineKind, Looked>> | null = null;
const looking = new Map<EngineKind, Promise<string | undefined>>();

function load(): Partial<Record<EngineKind, Looked>> {
  if (!known) {
    try { known = JSON.parse(readFileSync(PATHS.engineVersions, "utf8")) as Partial<Record<EngineKind, Looked>>; }
    catch { known = {}; }
  }
  return known;
}

const stale = (looked?: Looked) => !looked || Date.now() - looked.at > (looked.found ? CHECK_MS : RETRY_MS);

/** The ACP registry's index (cdn.agentclientprotocol.com), where the CLIs Perry downloads are listed. PERRY_ACP_REGISTRY names another (tests serve their own). */
export const acpRegistryUrl = () => process.env.PERRY_ACP_REGISTRY || "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/** The newest release where the CLI is published: its npm package, or its entry in the ACP registry. */
async function newest(kind: EngineKind, timeoutMs: number): Promise<string | undefined> {
  const source = CLI_SOURCES[kind];
  if (source?.type === "npm") {
    const registry = (process.env.PERRY_NPM_REGISTRY || "https://registry.npmjs.org").replace(/\/+$/, "");
    const response = await fetch(`${registry}/${source.package}/latest`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`${source.package}: ${response.status}`);
    return versionIn(String((await response.json() as { version?: unknown }).version ?? ""));
  }
  if (source?.type === "registry") {
    const agents = await (registryIndex ??= registryAgents(timeoutMs).finally(() => { registryIndex = undefined; }));
    return versionIn(agents.find((agent) => agent.id === source.id)?.version);
  }
  return undefined;
}

/** The registry's index, fetched once for every engine looked up together. */
let registryIndex: Promise<Array<{ id?: string; version?: string }>> | undefined;
async function registryAgents(timeoutMs: number): Promise<Array<{ id?: string; version?: string }>> {
  const response = await fetch(acpRegistryUrl(), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`ACP registry: ${response.status}`);
  return (await response.json() as { agents?: Array<{ id?: string; version?: string }> }).agents ?? [];
}

/** Look the newest release up now. One that cannot be reached leaves what was known. */
function lookUp(kind: EngineKind, timeoutMs = 15_000): Promise<string | undefined> {
  const source = CLI_SOURCES[kind];
  if (!source || source.type === "script") return Promise.resolve(undefined);
  let pending = looking.get(kind);
  if (pending) return pending;
  pending = newest(kind, timeoutMs)
    .then((latest) => latest, () => undefined)
    .then((latest) => {
      const all = load();
      all[kind] = { latest: latest ?? all[kind]?.latest, at: Date.now(), found: Boolean(latest) };
      try {
        mkdirSync(dirname(PATHS.engineVersions), { recursive: true });
        writeFileSync(PATHS.engineVersions, JSON.stringify(all, null, 2));
      } catch { /* only a cache: checked again next time */ }
      return all[kind]!.latest;
    })
    .finally(() => looking.delete(kind));
  looking.set(kind, pending);
  return pending;
}

/** The newest release known, at once. One not looked up for a while is looked up in the background, for the next time. */
export function latestVersion(kind: EngineKind): string | undefined {
  const looked = load()[kind];
  if (stale(looked)) void lookUp(kind);
  return looked?.latest;
}

/** For `perry doctor` and `perry setup`, which can wait a moment: looked up now when it is stale, for at most `waitMs`. */
export async function latestVersionNow(kind: EngineKind, waitMs = 5_000): Promise<string | undefined> {
  const looked = load()[kind];
  return stale(looked) ? await lookUp(kind, waitMs) : looked?.latest;
}

// --- The command that updates it -----------------------------------------------

/** Where a command is, as a shell on this computer would find it on PATH. */
export function onPath(command: string): string | undefined {
  if (isAbsolute(command)) return existsSync(command) ? command : undefined;
  const windows = process.platform === "win32";
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const name of windows ? [".exe", ".cmd", ".bat"].map((ext) => command + ext) : [command]) {
      const file = join(dir, name);
      try { if (statSync(file).isFile()) return file; } catch { /* not there: try the next */ }
    }
  }
  return undefined;
}

type Installer = "npm" | "pnpm" | "bun" | "brew" | "winget" | "own" | "perry";

/**
 * How a CLI was installed, from where it is: a package manager's global
 * folder (npm, pnpm, Bun), Homebrew or WinGet, or else its own installer.
 * npm's own folders come first, since Homebrew's Node keeps them under
 * Homebrew's prefix.
 */
function installedBy(file: string, pkg: string): Installer {
  let real = file;
  try { real = realpathSync(file); } catch { /* a broken link: use the path as is */ }
  // One Perry installed himself, from Settings (installPlan), updated the same way.
  if (`${resolve(file)}${sep}`.startsWith(`${resolve(PATHS.engines)}${sep}`) || `${resolve(real)}${sep}`.startsWith(`${resolve(PATHS.engines)}${sep}`)) return "perry";
  const path = real.replace(/\\/g, "/").toLowerCase();
  if (path.includes("/.bun/")) return "bun";
  if (path.includes("/pnpm/")) return "pnpm";
  // A Homebrew formula keeps its own node_modules in its keg: brew's to update, never npm's.
  if (/\/(caskroom|cellar)\//.test(path)) return "brew";
  if (path.includes("/node_modules/")) return "npm";
  // npm's shims on Windows sit beside the node_modules they run.
  if (pkg && existsSync(join(dirname(file), "node_modules", ...pkg.split("/")))) return "npm";
  if (/\/(caskroom|cellar|homebrew|linuxbrew)\//.test(path)) return "brew";
  if (path.includes("/winget/")) return "winget";
  return "own";
}

/** Each CLI's own way to update, and its Homebrew and WinGet packages, from each one's install docs. */
const OWN: Partial<Record<EngineKind, Partial<Record<Installer, string>>>> = {
  codex: {
    brew: "brew upgrade --cask codex",
    own: process.platform === "win32" ? `powershell -c "irm https://chatgpt.com/codex/install.ps1 | iex"` : "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  },
  claude: { brew: "brew upgrade --cask claude-code", winget: "winget upgrade Anthropic.ClaudeCode", own: "claude update" },
  grok: { own: "grok update" },
  opencode: { brew: "brew upgrade opencode", own: "opencode upgrade" },
  cursor: { own: "cursor-agent update" },
  fx: { own: "fx upgrade" },
  devin: { own: "devin update" },
  // Kiro and Muse Code update themselves in the background; Copilot and Pi also have their own command.
  copilot: { own: "copilot update" },
  pi: { own: "pi update self" },
};

/** One path or URL inside double quotes. POSIX shells still expand $, backticks and backslashes there. */
function quoted(value: string): string {
  return '"' + (process.platform === "win32" ? value : value.replace(/["\\$`]/g, "\\$&")) + '"';
}

/**
 * The npm that installs engines for Perry: the one beside the Node.js an earlier desktop app's setup kept for him
 * (pet/desktop/runtime.js), or the one beside the Node a release runs on (the perry command's, and the desktop app's),
 * else whichever is on PATH.
 */
function perryNpm(): { command: string; folder?: string } {
  const windows = process.platform === "win32";
  for (const folder of [join(PATHS.runtime, "node", windows ? "" : "bin"), ...(process.versions.bun || process.versions.electron ? [] : [dirname(process.execPath)])]) {
    const own = join(folder, windows ? "npm.cmd" : "npm");
    if (existsSync(own)) return { command: quoted(own), folder };
  }
  return { command: "npm" };
}

/** The runtime that runs Perry's own scripts, such as the download below: the runner's own (Bun, or Node prebuilt). */
const runtime = () => quoted(process.execPath);
const DOWNLOAD = perryFile("runner", "engine-download");

/**
 * Installing an engine into Perry's own folder for it, from its source (convex/lib/engines.ts, CLI_SOURCES): npm
 * with --prefix, the ACP registry's build for this computer, or its maker's installer told where to put it. No
 * global folder, so nothing needs admin rights.
 */
const perryInstall = (kind: EngineKind): string | undefined => {
  const source = CLI_SOURCES[kind];
  if (source?.type === "npm") {
    // PERRY_NPM_REGISTRY: another registry, as for the newest releases above (tests serve their own).
    const registry = process.env.PERRY_NPM_REGISTRY ? ` --registry ${quoted(process.env.PERRY_NPM_REGISTRY)}` : "";
    const packages = [source.package, ...source.with ?? []].map((pkg) => `${pkg}@latest`).join(" ");
    return `${perryNpm().command} install --prefix ${quoted(engineDir(kind))} --no-audit --no-fund --loglevel=error${registry} ${packages}`;
  }
  if (source?.type === "registry") return `${runtime()} ${quoted(DOWNLOAD)} ${kind} ${source.id}`;
  if (source?.type === "script") {
    // PERRY_SCRIPT_<KIND>: another installer (tests serve their own), fetched the same way.
    const url = process.env[`PERRY_SCRIPT_${kind.toUpperCase()}`] || source.url;
    return `curl -fsSL ${quoted(url)} | ${source.dirVariable}=${quoted(engineOwnBin(kind))} bash`;
  }
  return undefined;
};

/**
 * The prefix of npm's global install a package's CLI is in, for npm to put the new one in the same place:
 * <prefix>/lib/node_modules/<pkg> on macOS and Linux, <prefix>\node_modules\<pkg> beside its shim on Windows.
 * Without it, `npm install -g` writes to that npm's own prefix instead, which `perry setup` left for
 * ~/.perry/npm when it needed sudo (scripts/setup.ts, installLine): the update then fails with EACCES, or
 * installs a second copy while the one in use stays old. Anything else (a project's own install, another
 * layout) is undefined, and updated as before.
 */
function npmPrefix(file: string, real: string, pkg: string): { prefix: string; writes: string[] } | undefined {
  const at = `${sep}node_modules${sep}${pkg.split("/").join(sep)}`;
  if (process.platform === "win32") {
    const prefix = dirname(file);
    return existsSync(join(prefix, "node_modules", ...pkg.split("/"))) && (real === file || real.startsWith(`${prefix}${at}${sep}`))
      ? { prefix, writes: [prefix, join(prefix, "node_modules")] } : undefined;
  }
  const index = real.indexOf(`${at}${sep}`);
  const lib = index > 0 ? real.slice(0, index) : "";
  if (!lib.endsWith(`${sep}lib`) || lib.includes(`${sep}node_modules${sep}`)) return undefined;
  const prefix = dirname(lib);
  return { prefix, writes: [join(prefix, "bin"), join(lib, "node_modules")] };
}

/** npm where a shell here would find it, kept while PATH is the same: engines' statuses ask for it often. */
let npmFound: { path: string; npm: string } | undefined;
function npmOnPath(): string | undefined {
  const path = process.env.PATH ?? "";
  if (npmFound?.path === path) return npmFound.npm;
  // Only a found one is kept: Node installed later, into a folder already on PATH, is found then.
  const npm = onPath("npm");
  npmFound = npm ? { path, npm } : undefined;
  return npm;
}

/** The npm that updates a CLI: the one beside it, else the one on PATH, else the one Perry runs on; and where it is. */
function npmFor(folder: string | undefined): { command: string; file?: string } {
  const beside = folder && join(folder, process.platform === "win32" ? "npm.cmd" : "npm");
  const file = (beside && existsSync(beside) ? beside : undefined) ?? npmOnPath();
  return file ? { command: "npm", file } : { command: perryNpm().command };
}

/** The command that updates a CLI installed this way, from where it is (`file`). */
function commandFor(kind: EngineKind, pkg: string | undefined, by: Installer, file?: string, real = file): string | undefined {
  if (by === "perry") return perryInstall(kind);
  if (!pkg) return OWN[kind]?.[by] ?? OWN[kind]?.own;
  if (by === "npm") {
    const target = file && real ? npmPrefix(file, real, pkg) : undefined;
    const npm = npmFor(file && dirname(file)).command;
    return target ? `${npm} install -g --prefix ${quoted(target.prefix)} --no-audit --no-fund ${pkg}@latest` : `${npm} install -g ${pkg}@latest`;
  }
  if (by === "pnpm") return `pnpm add -g ${pkg}@latest`;
  if (by === "bun") return `bun add -g ${pkg}@latest`;
  const fixed = OWN[kind]?.[by];
  if (fixed) return fixed;
  // A Homebrew formula without a fixed command uses its Cellar name. Reject flags and shell syntax.
  const formula = by === "brew" && real ? /[\\/]Cellar[\\/]([^\\/]+)[\\/]/i.exec(real)?.[1] : undefined;
  if (formula) return /^[a-zA-Z0-9][a-zA-Z0-9+_.@-]*$/.test(formula) ? `brew upgrade ${formula}` : undefined;
  return OWN[kind]?.own ?? `npm install -g ${pkg}@latest`;
}

/** The command that updates an engine's CLI on this computer, for the way it was installed here. */
export function updateCommand(kind: EngineKind, command: string = kind): string | undefined {
  if (!CLI_SOURCES[kind]) return undefined;
  const pkg = CLI_PACKAGES[kind];
  const file = onPath(command);
  return commandFor(kind, pkg, file ? installedBy(file, pkg ?? "") : "own", file, file && realOf(file));
}

const realOf = (file: string) => { try { return realpathSync(file); } catch { return file; /* a broken link: the path as is */ } };

// --- Running it -------------------------------------------------------------------

/**
 * How the runner updates an engine's CLI here, from Settings
 * (convex/engineUpdates.ts): the command for the way it was installed, run
 * with the CLI's folder first on PATH, so `claude update` updates the Claude
 * Code Perry found, and npm is the one beside the CLI it installed.
 *
 * `locked` are the folders the update writes to that this user cannot: it
 * would need admin rights (sudo), which Perry never takes, so it is not run,
 * and the owner is shown `elevated` to run themselves. Homebrew never needs
 * them (it refuses to run as root); a CLI not found leaves nothing to look at,
 * and its own installer writes to the owner's home.
 */
export type UpdatePlan = {
  /** As the owner would type it, and Settings shows it. */
  command: string;
  /** What runs: the same, with what keeps an installer from stopping to ask (WinGet's agreements). */
  run: string;
  /** The CLI's folder, first on the update's PATH. */
  folder?: string;
  locked: string[];
  /** The command with the rights it needs: sudo before it, or as is, for a terminal run as administrator on Windows. */
  elevated: string;
};

export function updatePlan(kind: EngineKind, command: string = kind): UpdatePlan | undefined {
  if (!CLI_SOURCES[kind]) return undefined;
  const pkg = CLI_PACKAGES[kind];
  const file = onPath(command);
  const by = file ? installedBy(file, pkg ?? "") : "own";
  // One Perry installed is put back the way it came, by Perry.
  if (by === "perry") return installPlan(kind);
  const real = file && realOf(file);
  const shown = commandFor(kind, pkg, by, file, real);
  if (!shown) return undefined;
  // The global node_modules a package manager's CLI is in: the first in its path.
  const modules = real && /^(.*?[\\/]node_modules)[\\/]/.exec(real)?.[1];
  const target = by === "npm" && file && real && pkg ? npmPrefix(file, real, pkg) : undefined;
  const folders = !file || !real || by === "brew" ? []
    : by === "winget" ? [dirname(real)]
    : by === "own" ? [dirname(real), dirname(file)]
    : [dirname(file), modules || join(dirname(file), "node_modules"), ...target?.writes ?? []];
  // sudo keeps a PATH of its own, which may have neither this npm nor its node.
  const npm = by === "npm" ? npmFor(file && dirname(file)).file : undefined;
  // npm is a `#!/usr/bin/env node` script: its folder, where its node is, goes on sudo's PATH with it.
  const elevated = process.platform === "win32" ? shown
    : `sudo ${npm && shown.startsWith("npm ") ? `env ${quoted(`PATH=${dirname(npm)}:/usr/bin:/bin`)} npm${shown.slice(3)}` : shown}`;
  return {
    command: shown,
    run: by === "winget" ? `${shown} --exact --silent --accept-source-agreements --accept-package-agreements --disable-interactivity` : shown,
    ...(file ? { folder: dirname(file) } : {}),
    locked: [...new Set(folders)].filter((folder) => !writable(folder)),
    elevated,
  };
}

/**
 * Installing an engine's CLI from Settings, when it isn't on this computer at all (convex/engineUpdates.ts,
 * install): its npm package, into a folder of Perry's own for it (~/.perry/engines/<kind>), with the npm beside
 * Perry's own Node.js when the desktop app set him up. Nothing global and nothing that needs admin rights, as
 * T3 Code keeps the Codex it manages in its own folder. Its programs' folder goes on the runner's PATH (home.ts,
 * engineBins), after the owner's own, so a CLI they install themselves still wins. An ACP registry build is
 * downloaded into the same folder (engine-download.ts), and fx's own installer is told to install there.
 * Undefined for an engine Perry can't install, or not on this computer.
 */
export function installPlan(kind: EngineKind): UpdatePlan | undefined {
  const source = CLI_SOURCES[kind];
  if (!source) return undefined;
  if ("platforms" in source && source.platforms && !source.platforms.includes(process.platform)) return undefined;
  mkdirSync(engineDir(kind), { recursive: true });
  const command = perryInstall(kind);
  if (!command) return undefined;
  // npm's folder first, or the installer's target, so an installer sees it on PATH and leaves the owner's shell files alone.
  const folder = source.type === "npm" ? perryNpm().folder : source.type === "script" ? engineOwnBin(kind) : undefined;
  if (source.type === "script") mkdirSync(engineOwnBin(kind), { recursive: true });
  return { command, run: command, ...(folder ? { folder } : {}), locked: [], elevated: command };
}

/** The engines Perry installed, found from now on: their folders go on this process's PATH, after what is there. */
export function addEngineBins(): void {
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const path = process.env[key] ?? "";
  const have = new Set(path.split(delimiter));
  const more = engineBins().filter((dir) => !have.has(dir));
  if (more.length) process.env[key] = [path, ...more].filter(Boolean).join(delimiter);
}

/**
 * Whether this user can write in a folder, found by writing there, since
 * permission bits and Windows' ACLs say different things. One that is not
 * there is left to the installer.
 */
function writable(folder: string): boolean {
  const probe = join(folder, `.perry-write-check-${process.pid}-${Date.now()}`);
  try {
    writeFileSync(probe, "", { flag: "wx" });
    unlinkSync(probe);
    return true;
  } catch (error) {
    return !["EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

/** An engine's status with the newest release known and the command that updates it here, for a CLI that is here. */
export function withVersions(status: EngineStatus): EngineStatus {
  if (!status.version || !CLI_SOURCES[status.kind]) return status;
  const latest = latestVersion(status.kind);
  const update = status.update ?? updateCommand(status.kind);
  return { ...status, ...(latest ? { latest } : {}), ...(update ? { update } : {}) };
}

/** What an update printed, as a terminal would show it: no colours, and a line redrawn in place (a progress bar) only as it was last drawn. */
export function printed(raw: string): string {
  return raw
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .split("\n")
    .map((line) => line.replace(/\r+$/, "").split("\r").at(-1) ?? "")
    .join("\n");
}

/**
 * Run an update plan's command in this computer's shell, from the owner's
 * home, with the CLI's folder first on PATH and nothing on its input, so
 * an installer that would stop to ask fails instead of waiting. `onOutput`
 * hears what it has printed so far, as it prints. Past `timeoutMs` it is
 * ended, with everything it started.
 */
export function runUpdate(plan: UpdatePlan, timeoutMs: number, onOutput: (output: string) => void): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((done) => {
    const windows = process.platform === "win32";
    const pathKey = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(plan.folder ? { [pathKey]: `${plan.folder}${delimiter}${process.env[pathKey] ?? ""}` } : {}),
      NO_COLOR: "1",
      // cmd.exe looks in the folder it starts in before PATH: only PATH's are run.
      NoDefaultCurrentDirectoryInExePath: "1",
      npm_config_update_notifier: "false",
      npm_config_fund: "false",
    };
    let raw = "";
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawn(windows ? process.env.COMSPEC || "cmd.exe" : "/bin/sh", windows ? ["/d", "/s", "/c", `"${plan.run}"`] : ["-c", plan.run], {
        cwd: homedir(), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: windows, detached: !windows,
      });
    } catch (error) {
      done({ code: null, output: error instanceof Error ? error.message : String(error), timedOut });
      return;
    }
    const hear = (chunk: Buffer) => {
      // Only the end is kept: it says how it went.
      raw = (raw + chunk).slice(-64_000);
      onOutput(printed(raw));
    };
    child.stdout?.on("data", hear);
    child.stderr?.on("data", hear);
    const timer = setTimeout(() => { timedOut = true; killTree(child, "SIGKILL"); }, timeoutMs);
    let ended = false;
    const end = (code: number | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      done({ code, output: printed(raw).trim(), timedOut });
    };
    child.on("error", (error) => { raw += `\n${error.message}`; end(null); });
    child.on("close", end);
  });
}
