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
 *   settings `perry setup --from-app`, which goes on to the next three: his settings
 *   build    the dashboard built
 *   service  Perry started in the background and at every login, with the `perry`
 *            launcher the app finds him by (server.js, checkoutOf)
 *   ready    the dashboard and his runner answering
 *
 * Each of the last four is its own line, named by the `[perry-step] <phase>` lines
 * `perry setup --from-app` prints as it goes, so a failure says which part failed.
 *
 * An installed app carries Perry prebuilt (release.js), and its setup is shorter: nothing to download or build.
 *
 *   perry    the Perry it carries, copied into <home>/runtime/versions/<version> (or found there already), and
 *            <home>/runtime/current pointed at it, the Perry running before stopped
 *   settings, service, ready   as above, run by that release on its own Node or on this app's Electron run as Node
 *
 * The same steps move a Perry this app's setup left before it carried him (his source in <home>/app, on Bun, his
 * settings in its .env.local) onto the release it carries: the app starts them itself when that Perry is the one in
 * use (oldSetupInUse). He is stopped like an earlier release, his settings become settings.env, `perry setup` writes
 * his service and launcher again for the release, and once it answers, <home>/app and the tools in <home>/runtime
 * go. His data (perry.sqlite and the rest of <home>) never moves.
 *
 * And they move Perry onto a newer release than the one in use, once this app has updated itself (updater.js) and
 * carries one (release.js, carriedNewer): the release before stopped, current pointed at the new one, and `perry setup`
 * writing his service for it, his settings as they are. Never onto an older one.
 *
 * The engine Perry thinks with is chosen and installed afterwards, on the
 * dashboard's first page (Settings → Engines has the same Install and Sign in).
 *
 * The one thing it can't do itself is what needs an administrator: on Linux,
 * a package built while installing needs a C++ compiler. The step then waits,
 * showing the command to copy and an "I've done it" button that tries again.
 * Nothing is ever run with sudo or as administrator.
 */

import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, copyFile, readFile, rename, rm } from "node:fs/promises";
import { release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { carriedNewer, copyRelease, currentDir, releaseProgram, useRelease } from "./release.js";
import { appDir, ensureSource, ensureTool, manifest, MIN_DARWIN, runProgram, SetupError, toolDir, toolPath, TOOLS, withTools } from "./runtime.js";
import { launcherCheckout } from "./server.js";

/** pnpm install and the dashboard's build each get this long. */
const LONG_MS = 45 * 60_000;
/** How long a Perry that was asked to stop may keep running; one gone by then is still confirmed (QUIET_LOOKS). */
const STOP_WAIT_MS = 30_000;
/** How many looks in a row his address must not answer before he counts as stopped: a busy server may miss one. */
const QUIET_LOOKS = 3;
/** How often the checklist is sent to the screen while a download runs. */
const SAY_EVERY_MS = 250;

const STEPS = [
  { id: "tools", label: "Get the tools Perry runs on" },
  { id: "perry", label: "Download Perry" },
  { id: "install", label: "Install Perry's parts" },
  { id: "settings", label: "Save Perry's settings" },
  { id: "build", label: "Build the dashboard" },
  { id: "service", label: "Start Perry at login" },
  { id: "ready", label: "Wait for Perry to answer" },
];

/** Setting up the Perry an installed app carries: nothing to download, install or build. */
const BUNDLED_STEPS = [
  { id: "perry", label: "Unpack Perry" },
  { id: "settings", label: "Save Perry's settings" },
  { id: "service", label: "Start Perry at login" },
  { id: "ready", label: "Wait for Perry to answer" },
];

/** The parts of `perry setup --from-app`, in the order it does them, and what to say when one fails. */
const PHASES = ["settings", "build", "service", "ready"];
/** Prebuilt, its build is nothing, and is shown as part of saving the settings. */
const BUNDLED_PHASES = ["settings", "service", "ready"];
const PHASE_FAILED = {
  settings: "Perry's settings couldn't be saved. Check there is free space on this computer, then try again.",
  build: "The dashboard didn't build. Building takes about 3 GB of memory: quit other apps, then try again.",
  service: "Perry couldn't be set to start at login. Try again; if it fails again, restart this computer first.",
  ready: "Perry started but didn't answer in time. Try again; a first start on a slow computer can take longer.",
};
/** After `finish`, Perry is running and setup is tidying up (the `perry` launcher, Telegram pairing). */
const FINISH_FAILED = "Perry is running, but the last part of setting him up didn't finish. Try again.";
/** A Perry downloaded by an earlier version of this app prints no phase lines: its failure can't be pinned on one. */
const UNMARKED_FAILED = "Perry didn't start.";
const PHASE_LINE = /^\[perry-step\] (\w+)$/gm;

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
/** The last line that says something: pnpm's progress bar ("+++++") and colour codes are left out. */
const lastLine = (output) => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n|\r/).map((line) => line.trim()).filter((line) => /\p{L}/u.test(line) && !line.startsWith("[perry-step]")).at(-1) ?? "";

/** Whether this macOS (its Darwin `release`, as os.release() says) is too old for Perry's tools. */
export const macOSTooOld = (kernelRelease) => Number.parseInt(kernelRelease, 10) < MIN_DARWIN;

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
 * A Mac app moved by macOS to a hidden copy (one downloaded and not yet moved), or run from its disk image, which is
 * read-only (an app on another drive, under /Volumes too, is not): gone later.
 */
export function temporaryMacApp(execPath) {
  if (execPath.includes("/AppTranslocation/")) return true;
  if (!execPath.startsWith("/Volumes/")) return false;
  // Perry.app/Contents/MacOS/Perry: the folder holding the app.
  try { accessSync(dirname(dirname(dirname(dirname(execPath)))), constants.W_OK); return false; } catch { return true; }
}

/**
 * `home` is Perry's folder; `commit` the source this app was built from. `bundled` is the Perry an installed app
 * carries (release.js), and `execPath` the app's own program. `onChange(state)` hears the checklist each time it
 * changes. `dispose()` stops whatever runs.
 */
/**
 * Perry as this app's setup left him before the app carried him: his source in <home>/app, run on Bun from
 * <home>/runtime (runtime.js). Never a checkout of anyone's own (one with .git).
 */
export const oldSetup = (home) => existsSync(join(appDir(home), "scripts", "perry.ts")) && !existsSync(join(appDir(home), ".git"));

/**
 * Whether this computer's Perry is the one that setup left, still in use (the `perry` launcher runs it): an app that
 * carries Perry moves him onto the release it carries, his data, settings and engines kept (setupFlow, `moving`).
 */
export function oldSetupInUse(home, platform = process.platform) {
  const named = launcherCheckout(home, platform);
  if (!oldSetup(home) || named === null) return false;
  // A home reached through a link (macOS's /var, a moved folder) names the same folder by another path.
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  return real(named) === real(appDir(home));
}

/**
 * Whether this app, updated, carries a newer Perry than the release in use (release.js, carriedNewer), and that
 * release is what the `perry` launcher runs: never a home whose Perry is someone's own checkout.
 */
export const releaseMoveDue = (home, bundled, platform = process.platform) => Boolean(bundled) && launcherCheckout(home, platform) === null && carriedNewer(home, bundled);

/**
 * What this app's setup left before, gone once a release runs in its place: his source and packages (<home>/app) and
 * the tools it ran on (<home>/runtime/node, bun, pnpm), never the releases beside them, nor any of it while that
 * Perry is the one in use. A folder still in use (Windows) stays, and goes when this is next called: after a setup,
 * and as an installed app opens (index.js).
 */
export async function removeOldSetup(home, platform = process.platform) {
  if (oldSetupInUse(home, platform)) return;
  const dirs = [...(oldSetup(home) ? [appDir(home)] : []), ...TOOLS.map((tool) => toolDir(home, tool))].filter((dir) => existsSync(dir));
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => { /* in use: next time */ })));
}

export function setupFlow({ fetch, home, commit, bundled = null, execPath = process.execPath, env = process.env, platform = process.platform, kernelRelease = release(), onChange, onError }) {
  /** Moving Perry from what this app's setup left before it carried him (oldSetupInUse). */
  const fromOld = Boolean(bundled) && oldSetupInUse(home, platform);
  /** Moving Perry rather than setting him up: from the old setup, or onto the newer release this app now carries. */
  const moving = fromOld || releaseMoveDue(home, bundled, platform);
  const steps = (bundled ? BUNDLED_STEPS : STEPS).map((step) => ({ ...step, state: "todo", detail: "" }));
  const phases = bundled ? BUNDLED_PHASES : PHASES;
  const phaseIndex = (name) => name === "finish" ? phases.length : phases.indexOf(bundled && name === "build" ? "settings" : name);
  /** { message, details } for the step that failed, or null. */
  let error = null;
  /** What waits on the owner (Linux build tools): { text, command }, or null. */
  let blocked = null;
  let running = null;
  let done = false;
  let sayTimer = null;
  let disposed = false;
  /** Whether `perry setup --from-app` has run to its end: until then, its four lines run again from the start. */
  let finished = false;

  const state = () => ({ steps: steps.map((step) => ({ ...step })), running: Boolean(running), done, error, blocked, moving });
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

  /** Perry's own command: the release in use's, or run by his Bun from his folder with his tools first on PATH. */
  const perry = (args, signal, onOutput) => {
    if (bundled) {
      const release = currentDir(home);
      const { program, env: programEnv } = releaseProgram(release, { platform, execPath });
      const childEnv = { ...env, NO_COLOR: "1", CI: "1" };
      delete childEnv.ELECTRON_RUN_AS_NODE;
      return runProgram(program, [join(release, "scripts", "perry.mjs"), ...args], { cwd: home, env: { ...childEnv, ...programEnv }, signal, timeoutMs: LONG_MS, onOutput });
    }
    const bun = toolPath(home, "bun", platform);
    const childEnv = { ...withTools(home, env, platform), NO_COLOR: "1", CI: "1" };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    return runProgram(bun, ["--cwd", appDir(home), join(appDir(home), "scripts", "perry.ts"), ...args], { cwd: appDir(home), env: childEnv, signal, timeoutMs: LONG_MS, onOutput });
  };

  /** This computer's Perry's address, from his settings (PERRY_PORT), as the service will use it. */
  const localBase = () => {
    let port = env.PERRY_PORT;
    // Moving, the Perry being stopped listens where his checkout's .env.local says, which becomes settings.env only
    // once he has stopped.
    const settings = [join(home, "settings.env"), join(appDir(home), ".env.local")];
    for (const file of fromOld ? settings.reverse() : settings) {
      // KEY=value, spaces around either let be, as Perry reads it.
      try { port ||= /^\s*PERRY_PORT\s*=\s*(\d+)\s*$/m.exec(readFileSync(file, "utf8"))?.[1]; } catch { /* not there */ }
    }
    return `http://127.0.0.1:${port || 7377}`;
  };
  /** What runs a release's perry command: { program, args, cwd, env }. */
  function releaseCommand(dir) {
    const { program, env: programEnv } = releaseProgram(dir, { platform, execPath });
    const childEnv = { ...env, NO_COLOR: "1", CI: "1" };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    return { program, args: [join(dir, "scripts", "perry.mjs")], cwd: home, env: { ...childEnv, ...programEnv } };
  }
  /** What ran the perry command of what this app's setup left before (oldSetup): its Bun, from its folder; or null. */
  function checkoutCommand() {
    const bun = toolPath(home, "bun", platform);
    if (!bun || !existsSync(bun)) return null;
    const childEnv = { ...withTools(home, env, platform), NO_COLOR: "1", CI: "1" };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    return { program: bun, args: ["--cwd", appDir(home), join(appDir(home), "scripts", "perry.ts")], cwd: appDir(home), env: childEnv };
  }
  /**
   * The settings of what this app's setup left before (its .env.local: the dashboard's key, port, Telegram, …), made
   * a release's (<home>/settings.env). Taken when none are there yet, or when that Perry was the one in use, which
   * makes his the settings in use; settings.env there before is kept beside, as settings.env.before-move.
   */
  async function adoptOldSettings() {
    const from = join(appDir(home), ".env.local");
    const to = join(home, "settings.env");
    if (!existsSync(from)) return;
    if (existsSync(to)) {
      if (!fromOld) return;
      const [mine, theirs] = await Promise.all([readFile(from, "utf8"), readFile(to, "utf8")]);
      if (mine === theirs) return;
      await rename(to, `${to}.before-move`);
    }
    await copyFile(from, to);
    // It holds the dashboard's key.
    if (platform !== "win32") await chmod(to, 0o600);
  }
  /** Whether this computer's Perry answers at his address now. */
  async function answers(signal) {
    try {
      const response = await fetch(`${localBase()}/api/backend/http/health`, { signal: AbortSignal.any([AbortSignal.timeout(3000), signal]), redirect: "error" });
      const body = await response.json().catch(() => null);
      return response.ok && body?.service === "perry";
    } catch {
      // Nothing answers, or not Perry.
      return false;
    }
  }
  /**
   * What `release`'s `perry running` says of this home: { supervisor, service, detail }. A release whose answer can't
   * be read counts as one saying Perry still runs.
   */
  async function told(release, signal) {
    const { program, env: programEnv } = releaseProgram(release, { platform, execPath });
    const childEnv = { ...env, NO_COLOR: "1", CI: "1" };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const ran = await runProgram(program, [join(release, "scripts", "perry.mjs"), "running"], { cwd: home, env: { ...childEnv, ...programEnv }, signal, timeoutMs: 20_000 });
    try {
      const said = JSON.parse(ran.output.trim().split("\n").at(-1));
      if (typeof said?.supervisor === "boolean" && typeof said?.service === "boolean") return said;
    } catch { /* not its answer */ }
    return { supervisor: true, service: true, detail: `perry running: ${ran.output.slice(-500) || `exit ${ran.code}`}` };
  }
  /**
   * Why the Perry asked to stop still counts as running after STOP_WAIT_MS, or null once he is gone: his supervisor
   * (its lock in his folder) and his service (the service manager's word) gone, as `release` tells them, and his
   * address not answering QUIET_LOOKS times in a row, looked at each second. A failed look at his address alone never
   * counts as stopped. The deadline ends a Perry still running; once nothing runs, the looks that confirm it go on
   * past it, at most QUIET_LOOKS of them, so one that stopped just before it isn't failed.
   */
  async function stillRunning(release, signal) {
    const until = Date.now() + STOP_WAIT_MS;
    let quiet = 0;
    while (!signal.aborted) {
      const [said, up] = await Promise.all([told(release, signal), answers(signal)]);
      quiet = up ? 0 : quiet + 1;
      if (!said.supervisor && !said.service && quiet >= QUIET_LOOKS) return null;
      // Past the deadline only while something still runs: one gone just then is looked at until it counts as stopped.
      if (Date.now() >= until && (said.supervisor || said.service || up)) {
        return [said.supervisor && "its supervisor is still running", said.service && `its service is still running (${said.detail})`, up && `it still answers at ${localBase()}`]
          .filter(Boolean).join("; ");
      }
      await new Promise((done) => setTimeout(done, 1000));
    }
    return null;
  }

  const work = {
    /** Installed, the Perry the app carries, put where the perry command's releases go. */
    async bundled(signal) {
      // Perry starts at every login from where this app is: a disk image is ejected, and a hidden copy goes.
      if (platform === "darwin" && temporaryMacApp(execPath)) {
        throw new SetupError("Move Perry to your Applications folder first: drag it there in Finder, open it from Applications, then set up again.", { retry: false, details: execPath });
      }
      set("perry", { detail: "Unpacking…" });
      const copied = await copyRelease({ bundle: bundled, home, signal });
      if (!copied || signal.aborted) return;
      // The Perry running before stops, so the one set up now is the one that starts: an earlier release, or what this
      // app's setup left before it carried Perry (his source in <home>/app, on Bun).
      const old = oldSetup(home);
      const before = copied.previous && existsSync(join(copied.previous, "scripts", "perry.mjs")) ? releaseCommand(copied.previous)
        : old ? checkoutCommand() : null;
      if (before || old) {
        set("perry", { detail: "Stopping the Perry running before…" });
        const stopped = before ? await runProgram(before.program, [...before.args, "stop", "--keep-pet"], { cwd: before.cwd, env: before.env, signal, timeoutMs: 60_000 }) : { output: "" };
        if (signal.aborted) return;
        // Whatever its stop said (it may not run at all), what counts is that Perry is gone: no supervisor, no service,
        // nothing answering at his address. The new release tells, its `perry running` being one the old may not have;
        // it never starts beside the old one.
        const why = await stillRunning(copied.target, signal);
        if (why) {
          throw new SetupError("The Perry already running on this computer didn't stop. Quit it, or restart this computer, then try again.", { details: `${why}\n\n${stopped.output.slice(-3000)}`.trim() });
        }
        if (signal.aborted) return;
      }
      if (old) await adoptOldSettings();
      await useRelease({ home, target: copied.target, previous: copied.previous, platform });
      set("perry", { detail: copied.fresh ? `Perry ${copied.version}` : `Perry ${copied.version}, already in Perry's folder` });
    },
    async tools(signal) {
      // Before anything is downloaded: Bun, which runs Perry's scripts, doesn't start on an older Mac. Electron 44 needs
      // macOS 13 as well, so the app doesn't open there today; this holds if Bun's minimum ever rises past Electron's.
      if (platform === "darwin" && macOSTooOld(kernelRelease)) {
        throw new SetupError("Perry needs macOS 13 (Ventura) or later, and this Mac runs an older one. If Apple offers this Mac a newer macOS, install it in System Settings → General → Software Update, then open Perry again.", { retry: false, details: `Darwin ${kernelRelease}` });
      }
      const pins = manifest({ env, commit });
      for (const tool of TOOLS) {
        const pin = pins[tool];
        set("tools", { detail: `Getting ${pin.label}…` });
        await ensureTool(fetch, home, tool, {
          pins, signal, platform,
          onProgress: ({ received, total, phase }) => set("tools", {
            detail: phase === "unpacking" ? `Unpacking ${pin.label}…` : phase === "checking" ? `Checking ${pin.label}…`
              : `Downloading ${pin.label}: ${mb(received)}${total ? ` of ${mb(total)}` : ""}`,
          }, true),
        });
      }
      set("tools", { detail: "" });
    },
    async perry(signal) {
      if (bundled) return work.bundled(signal);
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
    /** `perry setup --from-app`, which does settings, build, service and ready in turn, each shown as it starts. */
    async settings(signal) {
      let at = 0;
      let marked = false;
      const follow = (output) => {
        // Only forward: an early phase's line may have scrolled out of the output kept.
        const found = [...output.matchAll(PHASE_LINE)].map((match) => phaseIndex(match[1])).filter((index) => index >= 0);
        if (found.length) marked = true;
        const seen = Math.max(at, ...found);
        for (; at < seen; at++) set(phases[at], { state: "done", detail: "" });
        if (at < phases.length) set(phases[at], { state: "running", detail: lastLine(output).slice(0, 160) }, true);
      };
      const ran = await perry(["setup", "--from-app"], signal, follow);
      if (signal.aborted) {
        // The run loop marks this line stopped; the part that was running is stopped too, not left spinning.
        if (at > 0 && at < phases.length) set(phases[at], { state: "todo", detail: "Stopped" });
        return;
      }
      follow(ran.output);
      if (ran.code !== 0) {
        const details = ran.output.slice(-3000);
        if (!marked) throw new SetupError(`${UNMARKED_FAILED} ${lastLine(ran.output) || "Try again."}`, { details });
        throw new SetupError(at < phases.length ? PHASE_FAILED[phases[at]] : FINISH_FAILED, { details });
      }
      finished = true;
      for (const phase of phases.slice(1)) set(phase, { state: "done", detail: "" });
      set("ready", { detail: "Perry is running" });
      // The release runs, with its service and launcher: what ran before it isn't needed.
      if (bundled) await removeOldSetup(home);
    },
    // Done by `settings`, which runs them; reached only when it has.
    async build() {},
    async service() {},
    async ready() {},
  };

  /** From the first step not done, to the end, or to the one that fails. Resolves true once Perry is set up. */
  async function run() {
    if (running || done || disposed) return false;
    const abort = new AbortController();
    running = abort;
    error = null;
    blocked = null;
    // One command does the last four; after a failure in any of them, it runs again from its start.
    if (!finished) for (const id of phases) Object.assign(step(id), { state: "todo", detail: "" });
    say();
    try {
      for (const item of steps) {
        if (item.state === "done") continue;
        // Cancelled as the step before ended: the next one never starts.
        if (abort.signal.aborted) return false;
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
