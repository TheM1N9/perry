/**
 * Setting Perry up on this computer from the desktop app, for someone who has
 * none of what Perry is made with: the "Set up Perry on this computer" button
 * on the app's first screen (screen.html). A checklist, each step done by the
 * app itself, as T3 Code's first run does it (its Codex install and sign-in,
 * apps/web/src/components/settings): what is missing is got, with progress,
 * and a step that fails says so in plain words, with Try again.
 *
 *   tools    Node.js, Bun and pnpm, pinned and checksummed, into <home>/runtime (runtime.js)
 *   perry    Perry's source, at the commit this app was built from, into <home>/app
 *   install  his packages (pnpm install), with Perry's tools first on PATH
 *   start    `perry setup --from-app`: his settings, the dashboard built, Perry
 *            started in the background and at every login, the `perry` launcher
 *            the app finds him by (server.js, checkoutOf)
 *
 * The engine Perry thinks with is chosen and installed afterwards, on the
 * dashboard's first page (Settings → Engines has the same Install and Sign in).
 *
 * The one thing it can't do itself is what needs an administrator: on Linux,
 * a package built while installing needs a C++ compiler. The step then waits,
 * showing the command to copy and an "I've done it" button that tries again.
 * Nothing is ever run with sudo or as administrator.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, ensureSource, ensureTool, manifest, runProgram, SetupError, toolPath, TOOLS, withTools } from "./runtime.js";

/** pnpm install and the dashboard's build each get this long. */
const LONG_MS = 45 * 60_000;
/** How often the checklist is sent to the screen while a download runs. */
const SAY_EVERY_MS = 250;

const STEPS = [
  { id: "tools", label: "Get the tools Perry runs on" },
  { id: "perry", label: "Download Perry" },
  { id: "install", label: "Install Perry's parts" },
  { id: "start", label: "Build and start Perry" },
];

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
/** The last line that says something: pnpm's progress bar ("+++++") and colour codes are left out. */
const lastLine = (output) => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n|\r/).map((line) => line.trim()).filter((line) => /\p{L}/u.test(line)).at(-1) ?? "";

/** The command that installs a C++ compiler on this Linux, from /etc/os-release, or null when it can't tell. */
export function buildToolsCommand(osRelease) {
  const field = (name) => new RegExp(`^${name}=["']?([^"'\\n]*)`, "m").exec(osRelease)?.[1]?.toLowerCase() ?? "";
  const family = `${field("ID")} ${field("ID_LIKE")}`;
  if (/debian|ubuntu/.test(family)) return "sudo apt install -y build-essential python3";
  if (/fedora|rhel|centos/.test(family)) return "sudo dnf install -y gcc-c++ make python3";
  if (/arch/.test(family)) return "sudo pacman -S --needed base-devel python";
  if (/suse/.test(family)) return "sudo zypper install -y gcc-c++ make python3";
  return null;
}

/** pnpm's failure, when it was building a package without a compiler (node-pty on Linux). */
const needsCompiler = (output) => /gyp ERR!|not found: make|make: not found|g\+\+: (command )?not found|c\+\+: (command )?not found|No (C\+\+ )?compiler|Could not find any Python/i.test(output);

/**
 * `home` is Perry's folder; `commit` the source this app was built from. `onChange(state)` hears the checklist each
 * time it changes. `dispose()` stops whatever runs.
 */
export function setupFlow({ fetch, home, commit, env = process.env, platform = process.platform, onChange, onError }) {
  const steps = STEPS.map((step) => ({ ...step, state: "todo", detail: "" }));
  /** { message, details } for the step that failed, or null. */
  let error = null;
  /** What waits on the owner (Linux build tools): { text, command }, or null. */
  let blocked = null;
  let running = null;
  let done = false;
  let sayTimer = null;
  let disposed = false;

  const state = () => ({ steps: steps.map((step) => ({ ...step })), running: Boolean(running), done, error, blocked });
  const say = () => {
    clearTimeout(sayTimer);
    sayTimer = null;
    if (!disposed) onChange(state());
  };
  const sayLater = () => { sayTimer ??= setTimeout(say, SAY_EVERY_MS); };
  const step = (id) => steps.find((item) => item.id === id);
  const set = (id, patch, soon = false) => {
    Object.assign(step(id), patch);
    if (soon) sayLater();
    else say();
  };

  /** Perry's own command, run by his Bun from his folder, with his tools first on PATH. */
  const perry = (args, signal, onOutput) => {
    const bun = toolPath(home, "bun", platform);
    const childEnv = { ...withTools(home, env, platform), NO_COLOR: "1", CI: "1" };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    return runProgram(bun, ["--cwd", appDir(home), join(appDir(home), "scripts", "perry.ts"), ...args], { cwd: appDir(home), env: childEnv, signal, timeoutMs: LONG_MS, onOutput });
  };

  const work = {
    async tools(signal) {
      const pins = manifest({ env, commit });
      for (const tool of TOOLS) {
        const pin = pins[tool];
        set("tools", { detail: `${pin.label} ${pin.version}` });
        await ensureTool(fetch, home, tool, {
          pins, signal, platform,
          onProgress: ({ received, total, phase }) => set("tools", {
            detail: phase === "unpacking" ? `Unpacking ${pin.label}…` : phase === "checking" ? `Checking ${pin.label}…`
              : `Downloading ${pin.label}: ${mb(received)}${total ? ` of ${mb(total)}` : ""}`,
          }, true),
        });
      }
      set("tools", { detail: TOOLS.map((tool) => `${pins[tool].label} ${pins[tool].version}`).join(", ") });
    },
    async perry(signal) {
      const { source } = manifest({ env, commit });
      const result = await ensureSource(fetch, home, {
        source, signal, platform,
        onProgress: ({ received, phase }) => set("perry", { detail: phase === "unpacking" ? "Unpacking…" : `Downloading: ${mb(received)}` }, true),
      });
      set("perry", { detail: result.fresh ? "Saved in Perry's folder" : "Already in Perry's folder" });
    },
    async install(signal) {
      const pnpm = toolPath(home, "pnpm", platform);
      const childEnv = { ...withTools(home, env, platform), CI: "1", npm_config_update_notifier: "false" };
      delete childEnv.ELECTRON_RUN_AS_NODE;
      set("install", { detail: "Fetching packages, a few minutes the first time…" });
      const ran = await runProgram(pnpm, ["install", "--frozen-lockfile", "--reporter=append-only"], {
        cwd: appDir(home), env: childEnv, signal, timeoutMs: LONG_MS,
        onOutput: (output) => set("install", { detail: lastLine(output).slice(0, 160) }, true),
      });
      if (signal.aborted) return;
      if (ran.code === 0) return set("install", { detail: "Done" });
      if (platform === "linux" && needsCompiler(ran.output)) {
        let release = "";
        try { release = readFileSync("/etc/os-release", "utf8"); } catch { /* Not there: no command to suggest, the words alone. */ }
        const command = buildToolsCommand(release);
        throw Object.assign(new SetupError("This computer needs its build tools", { retry: true, details: ran.output.slice(-3000) }), {
          blocked: {
            text: "One of Perry's parts is built for this computer as it installs, which takes a C++ compiler. Adding one needs your password, so Perry can't do it for you."
              + (command ? " Copy this command, paste it into Terminal and enter your password, then choose “I've done it”." : " Install your system's C++ compiler (gcc-c++ or build-essential) with its software manager, then choose “I've done it”."),
            command,
          },
        });
      }
      throw new SetupError("Perry's parts didn't install. Check this computer's internet connection and free space, then try again.", { details: ran.output.slice(-3000) });
    },
    async start(signal) {
      set("start", { detail: "Building the dashboard, a few minutes…" });
      const ran = await perry(["setup", "--from-app"], signal, (output) => set("start", { detail: lastLine(output).slice(0, 160) }, true));
      if (signal.aborted) return;
      if (ran.code !== 0) {
        throw new SetupError(`Perry didn't start. ${lastLine(ran.output) || "Try again."}`, { details: ran.output.slice(-3000) });
      }
      set("start", { detail: "Perry is running" });
    },
  };

  /** From the first step not done, to the end, or to the one that fails. Resolves true once Perry is set up. */
  async function run() {
    if (running || done || disposed) return false;
    const abort = new AbortController();
    running = abort;
    error = null;
    blocked = null;
    say();
    try {
      for (const item of steps) {
        if (item.state === "done") continue;
        set(item.id, { state: "running", detail: "" });
        await work[item.id](abort.signal);
        if (abort.signal.aborted) {
          set(item.id, { state: "todo", detail: "Stopped" });
          return false;
        }
        set(item.id, { state: "done" });
      }
      done = true;
      return true;
    } catch (cause) {
      const current = steps.find((item) => item.state === "running");
      if (abort.signal.aborted) {
        if (current) set(current.id, { state: "todo", detail: "Stopped" });
        return false;
      }
      if (!(cause instanceof SetupError)) onError?.("Perry's setup stopped", cause);
      blocked = cause?.blocked ?? null;
      error = {
        message: cause instanceof SetupError ? cause.message : "Something went wrong setting Perry up. Try again.",
        details: cause instanceof SetupError ? cause.details ?? null : String(cause?.message ?? cause),
        retry: cause instanceof SetupError ? cause.retry : true,
      };
      // Its progress line ("Downloading Bun: 49 MB of 49 MB") would read as still going: the words below say what happened.
      if (current) set(current.id, { state: blocked ? "blocked" : "failed", detail: "" });
      return false;
    } finally {
      if (running === abort) running = null;
      say();
    }
  }

  // A step is skipped only once it has finished in this run; what an earlier one left whole (a tool, the source,
  // packages up to date) each step finds done quickly.
  return {
    state,
    run,
    cancel: () => running?.abort(),
    dispose() {
      disposed = true;
      running?.abort();
      clearTimeout(sayTimer);
      sayTimer = null;
    },
  };
}
