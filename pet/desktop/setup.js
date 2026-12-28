/**
 * Setting Perry up on this computer from the desktop app, for someone who has
 * none of what Perry is made with: the "Set up Perry on this computer" button
 * on the app's first screen (screen.html). A checklist, each step done by the
 * app itself, as T3 Code's first run does it (its Codex install and sign-in,
 * apps/web/src/components/settings): what is missing is got, with progress,
 * and a step that fails says so in plain words, with Try again.
 *
 *   perry    Perry: the one an installed app carries (release.js), copied into <home>/runtime/versions/<version>
 *            (or found there already); else his channel's newest release (version.js, PERRY_CHANNEL, nightly by
 *            default), downloaded and checked against its SHA256SUMS. <home>/runtime/current is pointed at it, the
 *            Perry running before stopped first.
 *   settings `perry setup --from-app`, run by that release on its own Node, which goes on to the next two: his settings
 *   service  Perry started in the background and at every login, using the release's own runtime
 *   ready    the dashboard and his runner answering
 *
 * Each of the last three is its own line, named by the `[perry-step] <phase>` lines `perry setup --from-app` prints
 * as it goes, so a failure says which part failed. Nothing is built here: a release carries its dashboard built, and
 * its own Node and npm, which the engines install with.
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
 * Nothing is ever run with sudo or as administrator.
 */

import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, copyFile, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { carriedNewer, completeRelease, copyRelease, currentDir, downloadRelease, nativeArch, newestRelease, releaseProgram, useRelease } from "./release.js";
import { appDir, runProgram, SetupError, toolDir, toolPath, TOOLS, withTools } from "./runtime.js";
import { lacks, launcherCheckout } from "./server.js";
import { archiveName, channelBase, channelFor } from "./version.js";

/** `perry setup --from-app` gets this long. */
const LONG_MS = 45 * 60_000;
/** How long a Perry that was asked to stop may keep running; one gone by then is still confirmed (QUIET_LOOKS). */
const STOP_WAIT_MS = 30_000;
/** How many looks in a row his address must not answer before he counts as stopped: a busy server may miss one. */
const QUIET_LOOKS = 3;
/** How often the checklist is sent to the screen while a download runs. */
const SAY_EVERY_MS = 250;

/** The Perry an installed app carries, unpacked; or, run from a checkout, his channel's newest, downloaded. */
const STEPS = (bundled) => [
  { id: "perry", label: bundled ? "Unpack Perry" : "Download Perry" },
  { id: "settings", label: "Save Perry's settings" },
  { id: "service", label: "Get Perry ready" },
  { id: "ready", label: "Open your dashboard" },
];

/**
 * The parts of `perry setup --from-app`, in the order it does them, and what to say when one fails. A release's build
 * is nothing, and is shown as part of saving the settings.
 */
const PHASES = ["settings", "service", "ready"];
const PHASE_FAILED = {
  settings: "Perry's settings couldn't be saved. Check there is free space on this computer, then try again.",
  service: "Perry couldn't start. Try again; if it fails again, restart this computer first.",
  ready: "Perry started but didn't answer in time. Try again; a first start on a slow computer can take longer.",
};
/** After `finish`, Perry is running and setup is tidying up (the `perry` launcher, Telegram pairing). */
const FINISH_FAILED = "Perry is ready, but the last part of setting him up didn't finish. Try again.";
/** A Perry downloaded by an earlier version of this app prints no phase lines: its failure can't be pinned on one. */
const UNMARKED_FAILED = "Perry didn't start.";
const PHASE_LINE = /^\[perry-step\] (\w+)$/gm;

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
/** The last line that says something: pnpm's progress bar ("+++++") and colour codes are left out. */
const lastLine = (output) => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n|\r/).map((line) => line.trim()).filter((line) => /\p{L}/u.test(line) && !line.startsWith("[perry-step]")).at(-1) ?? "";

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
 * `home` is Perry's folder. `bundled` is the Perry an installed app carries (release.js), null for an app run from a
 * checkout, which downloads his channel's newest instead; `execPath` the app's own program. `onChange(state)` hears the checklist each time it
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

export function setupFlow({ fetch, home, bundled = null, execPath = process.execPath, env = process.env, platform = process.platform, arch = nativeArch(platform), onChange, onError }) {
  /** Moving Perry from what this app's setup left before it carried him (oldSetupInUse). */
  const fromOld = Boolean(bundled) && oldSetupInUse(home, platform);
  /** Moving Perry rather than setting him up: from the old setup, or onto the newer release this app now carries. */
  const moving = fromOld || releaseMoveDue(home, bundled, platform);
  const steps = STEPS(bundled).map((step) => ({ ...step, state: "todo", detail: "" }));
  const phases = PHASES;
  const phaseIndex = (name) => name === "finish" ? phases.length : phases.indexOf(name === "build" ? "settings" : name);
  /** { message, details } for the step that failed, or null. */
  let error = null;
  /** What waits on the owner: { text, command }, or null (the screen can show one; no step asks for it today). */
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

  /** Perry's own command: the release in use's. */
  const perry = (args, signal, onOutput) => {
    const { program, args: first, cwd, env: childEnv } = releaseCommand(currentDir(home));
    return runProgram(program, [...first, ...args], { cwd, env: childEnv, signal, timeoutMs: LONG_MS, onOutput });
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

  /**
   * His channel's newest release, downloaded into <home>/runtime/versions (or found there already): its folder, or
   * null when stopped.
   */
  async function download(signal) {
    if (!archiveName(platform, arch) && platform === "darwin" && arch === "x64") {
      throw new SetupError("Perry needs a Mac with Apple Silicon (M1 or later), so he can't be set up on this Intel Mac. Pair with a Perry on another computer instead.", { retry: false });
    }
    if (!archiveName(platform, arch)) {
      throw new SetupError(`Perry isn't built for this computer (${platform} ${arch}) yet, so he can't be set up here. Pair with a Perry on another computer instead.`, { retry: false });
    }
    const base = channelBase(channelFor(null, env.PERRY_CHANNEL), env.PERRY_RELEASES);
    set("perry", { detail: "Looking for the newest Perry…" });
    try {
      const { version } = await newestRelease(base, { signal });
      return await downloadRelease({
        home, base, version, signal, platform, arch,
        onBytes: (received, total) => set("perry", { detail: `Downloading Perry ${version}: ${mb(received)}${total ? ` of ${mb(total)}` : ""}` }, true),
        note: (line) => { if (line.startsWith("unpacking")) set("perry", { detail: `Unpacking Perry ${version}…` }); },
      });
    } catch (cause) {
      if (signal.aborted) return null;
      const details = String(cause?.message ?? cause);
      // What arrived isn't what was published: the connection is fine, and nothing of it was kept.
      if (/checksum|not a release|changed while/i.test(details)) throw new SetupError("Perry's download didn't check out, so nothing was installed. Try again.", { details });
      throw new SetupError("Perry didn't download. Check this computer's internet connection, then try again.", { details });
    }
  }

  const work = {
    /**
     * The Perry the app carries, put where the perry command's releases go; or, run from a checkout, his channel's
     * newest, downloaded there. Then made the one in use.
     */
    async perry(signal) {
      // Perry starts at every login from where this app is: a disk image is ejected, and a hidden copy goes.
      if (bundled && platform === "darwin" && temporaryMacApp(execPath)) {
        throw new SetupError("Move Perry to your Applications folder first: drag it there in Finder, open it from Applications, then set up again.", { retry: false, details: execPath });
      }
      const bundle = bundled ?? await download(signal);
      if (!bundle || signal.aborted) return;
      if (bundled) set("perry", { detail: "Unpacking…" });
      // A downloaded release is in Perry's folder already, and found there.
      const copied = await copyRelease({ bundle, home, signal });
      if (!copied || signal.aborted) return;
      if (copied.needs) throw new SetupError(copied.needs);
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
      set("perry", { detail: copied.fresh || !bundled ? `Perry ${copied.version}` : `Perry ${copied.version}, already in Perry's folder` });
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
        throw new SetupError(at < phases.length ? lacks(ran.output) ?? PHASE_FAILED[phases[at]] : FINISH_FAILED, { details });
      }
      finished = true;
      for (const phase of phases.slice(1)) set(phase, { state: "done", detail: "" });
      set("ready", { detail: "" });
      // The release runs, with its service and launcher: what ran before it isn't needed.
      await removeOldSetup(home);
    },
    // Done by `settings`, which runs them; reached only when it has.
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
    // A retry can outlive the release the unpack step pointed at, especially the current junction on Windows.
    if (step("perry").state === "done" && !completeRelease(currentDir(home))) {
      finished = false;
      Object.assign(step("perry"), { state: "todo", detail: "" });
    }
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
      // Its progress line ("Downloading Perry 1.0.0: 90 MB of 90 MB") would read as still going: the words below say what happened.
      if (current) set(current.id, { state: blocked ? "blocked" : "failed", detail: "" });
      return false;
    } finally {
      if (running === abort) running = null;
      say();
    }
  }

  // A step is skipped only once it has finished in this run; what an earlier one left whole (a release in Perry's
  // folder) each step finds done quickly.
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
