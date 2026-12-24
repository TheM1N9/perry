import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { EngineKind } from "../convex/lib/engines";

/** What the install scripts share. Bun loads .env.local into process.env on its own. */

export const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
export const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
export const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
export const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
export const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;

/** Node's flags for the dashboard's server, as `perry run` starts it; `perry smoke --memory` starts it the same way. */
export const DASHBOARD_NODE_FLAGS = [
  // Next's router headers and browser cookies share Node's request-header budget.
  "--max-http-header-size=65536",
];

/**
 * The dashboard server's own environment, under whatever the owner's environment sets. MALLOC_ARENA_MAX: glibc gives
 * each thread that allocates (V8's GC helpers, libuv's pool) a heap of its own, up to eight per core, and each keeps
 * what it once held; two are enough for one process serving one person. About 20 MB less at idle and at its peak on
 * Linux (artifacts/slim-dashboard, issue #401); other systems ignore it.
 */
export const DASHBOARD_ENV: Record<string, string> = { MALLOC_ARENA_MAX: "2" };

export type Ran = { code: number | null; output: string };

export type Spinner = { succeed(text: string): void; fail(text: string): void; stop(): void };

/**
 * An ora spinner for a step that makes you wait, settled as ✔ or ✖. Loaded
 * when needed: a checkout pulled by hand has not installed ora yet, and
 * `perry update`, which installs it, must still run there.
 */
export async function spinner(text: string): Promise<Spinner> {
  const ora = await loadOra();
  if (ora) {
    // A prefix rather than ora's indent, which the line a step ends on does not keep.
    const spin = ora({ text: dim(text), prefixText: " " });
    // Without a terminal, as in the service's log, there is nothing to animate: only how the step ended is written.
    return spin.isEnabled ? spin.start() : { succeed: (line) => spin.succeed(line), fail: (line) => spin.fail(line), stop: () => {} };
  }
  console.log(dim(`  ${text}`));
  return { succeed: (line) => console.log(`  ${line}`), fail: (line) => console.log(`  ${line}`), stop: () => {} };
}

let oraModule: Promise<typeof import("ora").default | null> | undefined;
const loadOra = () => (oraModule ??= import("ora").then((module) => module.default, () => null));

/** A step that went well, as one line: the line a spinner ends on. */
export async function done(text: string): Promise<void> {
  const ora = await loadOra();
  if (ora) ora({ prefixText: " " }).succeed(text);
  else console.log(`  ${text}`);
}

/** The last lines of a command's output, which is where it says what went wrong. */
export const tail = (output: string, lines = 15) => output.trim().split(/\r?\n/).filter((line) => line.trim()).slice(-lines).join("\n");

/** Run a command. Quiet collects its output; otherwise it streams to this terminal. */
export function run(command: string, args: string[], { quiet = true, env, cwd }: { quiet?: boolean; env?: NodeJS.ProcessEnv; cwd?: string } = {}): Promise<Ran> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
      shell: false,
      env: env ?? process.env,
      cwd,
      windowsHide: true,
    });
    let output = "";
    child.stdout?.on("data", (d) => (output += d));
    child.stderr?.on("data", (d) => (output += d));
    // A command that is not installed fails to start at all.
    child.on("error", (error) => resolvePromise({ code: null, output: error.message }));
    child.on("close", (code) => resolvePromise({ code, output }));
  });
}

/** Open a link in the default browser. False when there is none to open it in. */
export function openUrl(url: string): Promise<boolean> {
  if (process.env.PERRY_NO_BROWSER === "1") return Promise.resolve(false);
  const opener = process.platform === "win32"
    ? ["powershell", ["-NoProfile", "-NonInteractive", "-Command", `Start-Process '${url.replace(/'/g, "''")}'`]] as const
    : [process.platform === "darwin" ? "open" : "xdg-open", [url]] as const;
  return run(opener[0], [...opener[1]]).then((ran) => ran.code === 0);
}

/**
 * A CLI on PATH, such as an engine's. On Windows an npm install is a .cmd,
 * which only a shell can start, so it goes through cmd.exe there, as the
 * runner does; the arguments are this repo's own, never user text.
 */
export function runOnPath(command: string, args: string[], options?: { quiet?: boolean; env?: NodeJS.ProcessEnv }): Promise<Ran> {
  return process.platform === "win32"
    ? run(process.env.COMSPEC || "cmd.exe", ["/d", "/s", "/c", [command, ...args].join(" ")], options)
    : run(command, args, options);
}

/** The Codex CLI on PATH. */
export const runCodex = (args: string[], options?: { quiet?: boolean }): Promise<Ran> => runOnPath("codex", args, options);

/** How to install what Perry needs on this OS, from each tool's own install docs. */
export const INSTALL_HINTS = {
  bun: process.platform === "win32"
    ? `powershell -c "irm bun.sh/install.ps1 | iex"`
    : "curl -fsSL https://bun.sh/install | bash",
};

/**
 * The command that installs an engine's CLI here, as its maker documents it,
 * for `perry setup` to offer and run: npm's package for Codex and Grok Build,
 * Claude Code's own installer. Antigravity has none: Perry downloads Google's
 * server itself when it is turned on in Settings → Engines.
 */
export const INSTALL_COMMANDS: Partial<Record<EngineKind, string>> = {
  codex: "npm install -g @openai/codex",
  claude: process.platform === "win32"
    ? `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"`
    : "curl -fsSL https://claude.ai/install.sh | bash",
  grok: "npm install -g @xai-official/grok",
  opencode: process.platform === "darwin"
    ? "brew install opencode"
    : "npm install -g opencode-ai",
};

/**
 * Run a command line as a shell would, for an install command above: through
 * cmd.exe on Windows, sh elsewhere. Only this repo's own command lines.
 */
export function runShell(line: string, options?: { quiet?: boolean }): Promise<Ran> {
  return process.platform === "win32"
    ? run(process.env.COMSPEC || "cmd.exe", ["/d", "/s", "/c", line], options)
    : run("/bin/sh", ["-c", line], options);
}

/**
 * Call Perry's running server as this machine's CLI does, with the dashboard
 * key: null when it is not running, or does not answer in time.
 */
export async function callPerry<T>(path: string, args: object = {}): Promise<{ value: T } | null> {
  const key = process.env.DASHBOARD_KEY;
  if (!key) return null;
  const port = Number(process.env.PERRY_PORT ?? 7377);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/backend/admin`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-perry-key": key },
      body: JSON.stringify({ path, args }),
      signal: AbortSignal.timeout(5_000),
    });
    const body = await response.json() as { value?: T; error?: string };
    return response.ok && !body.error ? { value: body.value as T } : null;
  } catch {
    return null;
  }
}

/**
 * Whether the module at `url`, scripts/<name>.ts, is the script that was run rather than one imported. Prebuilt, a
 * script is bundled with what it imports, and every module's import.meta.url is the bundle's: the name tells them apart.
 * Run by a link (a release by ~/.perry/runtime/current), the module's own path has the links resolved and argv[1] not.
 */
export function isEntry(url: string, name: string): boolean {
  const file = fileURLToPath(url);
  if (basename(file).replace(/\.(ts|mjs)$/, "") !== name || !process.argv[1]) return false;
  const run = resolve(process.argv[1]);
  if (run === file) return true;
  try { return realpathSync(run) === realpathSync(file); } catch { return false; }
}
