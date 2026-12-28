/**
 * Perry under the real launchd, systemd or Task Scheduler of a GitHub runner: started, updated overnight, killed, stopped
 * and quit (README.md has the steps, and what each is there to catch).
 *
 *   bun artifacts/real-service/run.ts <outDir>       only in GitHub Actions: it installs Perry's one real service
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// As scripts/service.ts has them. Not imported: nothing of Perry's is loaded before the guard below has passed.
const LABEL = "com.perry.runner";
const UNIT = "perry-runner.service";
const TASK = "Perry runner";
const MAC = process.platform === "darwin";
const WINDOWS = process.platform === "win32";
const DOMAIN = `gui/${process.getuid?.()}`;
const SERVICE_FILE = MAC ? join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`) : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", UNIT);

/** A command that has a minute, and what it said. */
function ask(argv: string[], cwd?: string) {
  const ran = spawnSync(argv[0], argv.slice(1), { cwd, encoding: "utf8", timeout: 60_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { ok: ran.status === 0, out: `${ran.stdout ?? ""}${ran.stderr ?? ""}${ran.error ? String(ran.error) : ""}`.trim() };
}
const powershell = (script: string) => ask(["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = 'SilentlyContinue'; ${script}`, "utf16le").toString("base64")]);

// --- Only on a machine that is thrown away --------------------------------------

const refuse = (why: string): never => { console.error(`Refused: ${why}`); process.exit(2); };
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" || !process.env.RUNNER_TEMP) refuse("this installs Perry's real service, so it runs only on GitHub's own runners.");
if (!WINDOWS && existsSync(SERVICE_FILE)) refuse(`Perry's service is already on this computer: ${SERVICE_FILE}`);
if (MAC && ask(["launchctl", "print", `${DOMAIN}/${LABEL}`]).ok) refuse(`launchd already has ${LABEL}.`);
if (!MAC && !WINDOWS && /^LoadState=loaded$/m.test(ask(["systemctl", "--user", "show", UNIT, "-p", "LoadState"]).out)) refuse(`systemd already has ${UNIT}.`);
if (WINDOWS && ask(["schtasks", "/Query", "/TN", TASK]).ok) refuse(`Task Scheduler already has "${TASK}".`);
if (existsSync(join(homedir(), ".perry"))) refuse("there is a ~/.perry on this computer.");

const OUT = resolve(process.argv[2] ?? refuse("give the folder the result goes to."));
const SOURCE = process.cwd();
const SCRATCH = join(process.env.RUNNER_TEMP!, "perry-real-service");
if (existsSync(SCRATCH)) refuse(`${SCRATCH} is there from an earlier run.`);
const REMOTE = join(SCRATCH, "remote.git");
const CHECKOUT = join(SCRATCH, "perry");
const HOME = join(SCRATCH, "home");
const PORT = 7461;
const KEY = randomBytes(24).toString("hex");
mkdirSync(OUT, { recursive: true });
mkdirSync(HOME, { recursive: true, mode: 0o700 });
const ENV: NodeJS.ProcessEnv = { ...process.env, PERRY_HOME: HOME, PERRY_PORT: String(PORT), PERRY_NO_PATH: "1", NEXT_TELEMETRY_DISABLED: "1" };

// --- Steps, waits and commands ----------------------------------------------------

const steps: { name: string; ok: boolean; seconds: number; detail?: string }[] = [];
const began = Date.now();
const result: Record<string, unknown> = { platform: process.platform, commit: ask(["git", "rev-parse", "HEAD"], SOURCE).out, steps };
async function step(name: string, run: () => Promise<string | void>) {
  const at = Date.now();
  const seconds = () => Math.round((Date.now() - at) / 100) / 10;
  try {
    const detail = await run() ?? undefined;
    steps.push({ name, ok: true, seconds: seconds(), detail });
    console.log(`✓ ${name} (${seconds()}s)${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    steps.push({ name, ok: false, seconds: seconds(), detail });
    console.log(`✗ ${name} (${seconds()}s): ${detail}`);
    // Each goes on from where the last left Perry.
    throw error;
  }
}
function must(truth: unknown, what: string): asserts truth { if (!truth) throw new Error(what); }
const sleep = (ms: number) => new Promise((next) => setTimeout(next, ms));
async function until<T>(what: string, seconds: number, test: () => Promise<T | false | null | undefined> | T | false | null | undefined): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const value = await test();
      if (value) return value;
      last = "";
    } catch (error) { last = error instanceof Error ? error.message : String(error); }
    await sleep(500);
  }
  throw new Error(`not within ${seconds}s: ${what}${last ? ` (${last})` : ""}`);
}

let commands = 0;
/** A command of the owner's, its output in a file of its own; ended if it takes longer than it may. */
function command(argv: string[], seconds: number, cwd = CHECKOUT) {
  const file = join(OUT, `${String(++commands).padStart(2, "0")}-${argv.slice(-2).join("-").replace(/[^\w.-]+/g, "_").slice(-40)}.log`);
  const log = openSync(file, "w");
  // pnpm is a .cmd on Windows, which only a shell runs. Its arguments are the ones written here.
  const child = spawn(argv[0], argv.slice(1), { cwd, env: ENV, stdio: ["ignore", log, log], windowsHide: true, shell: WINDOWS && argv[0] === "pnpm" });
  closeSync(log);
  const at = Date.now();
  const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
  const ended = new Promise<{ code: number | null; seconds: number; out: string }>((done) => {
    const end = (code: number | null) => {
      clearTimeout(timer);
      done({ code, seconds: Math.round((Date.now() - at) / 100) / 10, out: readFileSync(file, "utf8").trim() });
    };
    child.once("error", () => end(null));
    child.once("exit", (code) => end(code));
  });
  return { child, ended };
}
async function ran(argv: string[], seconds: number, cwd?: string) {
  const done = await command(argv, seconds, cwd).ended;
  must(done.code === 0, `${argv.join(" ")} ended with ${done.code} after ${done.seconds}s: ${done.out.slice(-1500)}`);
  return done;
}
const perry = (...args: string[]) => [process.execPath, join("scripts", "perry.ts"), ...args];
const git = (cwd: string, ...args: string[]) => {
  const done = ask(["git", ...args], cwd);
  must(done.ok, `git ${args.join(" ")}: ${done.out}`);
  return done.out;
};

// --- What is there: processes, the service manager, Perry ----------------------------

type Process = { pid: number; parent: number; born: number; ticks?: string; command: string };
/** Every process here; throws when they can't be listed, as none must not read as all gone. */
function processes(): Process[] {
  if (WINDOWS) {
    const listed = powershell(`Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()) $($_.CreationDate.ToUniversalTime().Ticks) $($_.CommandLine)" }`);
    must(listed.ok, `the processes couldn't be listed: ${listed.out.slice(0, 500)}`);
    return listed.out.split(/\r?\n/).flatMap((line) => {
      const [, pid, parent, born, ticks, text] = /^(\d+) (\d+) (\d+) (\d+) (.*)$/.exec(line) ?? [];
      return pid ? [{ pid: Number(pid), parent: Number(parent), born: Number(born), ticks, command: text }] : [];
    });
  }
  const listed = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,stat=,lstart=,command="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024 });
  must(listed.status === 0, `ps: ${listed.stderr}`);
  return listed.stdout.split("\n").flatMap((line) => {
    // lstart: Mon Dec  7 04:00:12 2026
    const [, pid, parent, stat, born, text] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line) ?? [];
    return !pid || stat.startsWith("Z") ? [] : [{ pid: Number(pid), parent: Number(parent), born: Date.parse(born), command: text }];
  });
}
const named = (file: string) => { try { return parseInt(readFileSync(file, "utf8"), 10) || 0; } catch { return 0; } };
const supervisorLock = join(HOME, "perry.pid");
const supervisorPid = () => named(supervisorLock);
/** Ending the Windows task can leave its lock behind. A new process can have the same PID within seconds.
 * Compare the full lock, including the same WMI creation ticks that perry run wrote, before claiming that process. */
function liveSupervisor(now?: Process[]) {
  let lock: string;
  try { lock = readFileSync(supervisorLock, "utf8").trim(); } catch { return; }
  return (now ?? processes()).find(({ pid, ticks }) => (WINDOWS ? `${pid} ${ticks}` : String(pid)) === lock);
}
const status = () => { try { return JSON.parse(readFileSync(join(HOME, "service", "status.json"), "utf8")) as { pid: number; state: string; detail: string; children?: { pid: number }[] }; } catch { return null; } };
/** Everything that is Perry's now: what his own files name, and all it started. */
function his(): Process[] {
  const now = processes();
  const pids = new Set([liveSupervisor(now)?.pid ?? 0, ...(status()?.children ?? []).map((child) => child.pid), ...readdirSync(HOME).filter((name) => /^runner-\w+\.lock$/.test(name)).map((name) => named(join(HOME, name)))]);
  // A file that isn't there names 0, the parent of the system's first process: everything here would be his.
  pids.delete(0);
  for (let grew = true; grew;) {
    grew = false;
    for (const one of now) if (!pids.has(one.pid) && pids.has(one.parent)) { pids.add(one.pid); grew = true; }
  }
  return now.filter(({ pid }) => pids.has(pid));
}
const still = (before: Process[]) => { const now = processes(); return before.filter((one) => now.some(({ pid, born }) => pid === one.pid && Math.abs(born - one.born) <= 2000)); };
const naming = () => processes().filter(({ command }) => command.includes(CHECKOUT));
const list = (some: Process[]) => some.map(({ pid, command }) => `${pid} ${command.slice(0, 120)}`).join("; ");

/** `running`: or about to, or still stopping. */
type Service = { running: boolean; pid: number; /** Which run of `perry run` this is, and how the last one ended. */ run: string; exit: string; said: string };
function service(): Service {
  if (MAC) {
    const said = ask(["launchctl", "print", `${DOMAIN}/${LABEL}`]).out;
    const field = (name: string) => new RegExp(`^\\s*${name} = (.+?)\\s*$`, "m").exec(said)?.[1] ?? "";
    return { running: !["", "not running"].includes(field("state")), pid: Number(field("pid")), run: field("runs"), exit: field("last exit code"), said };
  }
  if (WINDOWS) {
    const pid = named(join(HOME, "service", "runner.pid"));
    const said = powershell(`Get-ScheduledTaskInfo -TaskName '${TASK}' | Format-List LastRunTime,LastTaskResult; (Get-ScheduledTask -TaskName '${TASK}').State`).out;
    return { running: pid > 0 && processes().some((one) => one.pid === pid && one.command.includes("perry.ts")), pid, run: String(logged("stays off until he is opened again")), exit: "0", said };
  }
  const said = ask(["systemctl", "--user", "show", UNIT, "-p", "LoadState,ActiveState,SubState,MainPID,NRestarts,ExecMainStartTimestampMonotonic,ExecMainStatus,ExecMainCode,Result"]).out;
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(said)?.[1] ?? "";
  return { running: !["", "inactive", "failed"].includes(field("ActiveState")), pid: Number(field("MainPID")), run: field("ExecMainStartTimestampMonotonic"), exit: field("ExecMainStatus"), said };
}
const logged = (text: string) => { try { return readFileSync(join(HOME, "logs", "runner.log"), "utf8").split(text).length - 1; } catch { return 0; } };

const url = (path: string) => `http://127.0.0.1:${PORT}${path}`;
async function call<T>(path: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(url("/api/backend/admin"), {
    method: "POST", headers: { "content-type": "application/json", "x-perry-key": KEY },
    body: JSON.stringify({ path, args }), signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json() as { value: T; error?: string };
  must(response.ok && !body.error, `${path}: ${body.error ?? response.status}`);
  return body.value;
}
const answers = async () => { try { return (await fetch(url("/api/backend/http/health"), { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };

/** Up as the service's own: the dashboard, a runner that checked in since `since`, and `perry run`, which the manager names. */
async function ready(since: number, seconds = 120): Promise<number> {
  return until("Perry ready, run by the service manager", seconds, async () => {
    must(await answers(), "the dashboard doesn't answer");
    const runners = await call<{ revoked: boolean; lastSeenAt?: number }[]>("runner:listRunners");
    must(runners.some((runner) => !runner.revoked && (runner.lastSeenAt ?? 0) >= since), "the runner hasn't checked in");
    const pid = liveSupervisor()?.pid;
    must(pid, "no live supervisor matches perry.pid");
    const said = status();
    must(said?.pid === pid && said.state === "ready", `perry run says ${said?.state}: ${said?.detail}`);
    const managed = service();
    must(managed.running && managed.pid === pid, `the service manager runs ${managed.pid || "nothing"}, and perry.pid names ${pid}`);
    return pid;
  });
}
/** Off, and left alone for `seconds`: no `perry run` holds his home, no dashboard answers, and at the end nothing of his is there. */
async function staysOff(seconds: number) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    const supervisor = liveSupervisor();
    must(!supervisor, `perry run is back, as ${supervisor?.pid}`);
    must(!(await answers()), "his dashboard answers again");
  }
  const managed = service();
  must(!managed.running, `the service manager runs him: ${managed.said}`);
  const left = naming();
  must(!left.length, `still there: ${list(left)}`);
}
async function gone(before: Process[], seconds = 3) {
  must(before.length >= 3, `only ${before.length} processes were his before: ${list(before)}`);
  await until(`gone: ${before.length} processes`, seconds, () => {
    const left = [...still(before), ...naming()];
    must(!left.length, `still there: ${list(left)}`);
    return true;
  });
}
/** The manager starting Perry by itself, as it does at a login. */
function login() {
  const told = MAC ? [["launchctl", "bootout", `${DOMAIN}/${LABEL}`], ["launchctl", "bootstrap", DOMAIN, SERVICE_FILE]]
    : WINDOWS ? [["schtasks", "/Run", "/TN", TASK]] : [["systemctl", "--user", "start", UNIT]];
  for (const argv of told) must(ask(argv).ok, `${argv.join(" ")} failed`);
}
const head = () => git(CHECKOUT, "rev-parse", "HEAD");
const buildId = () => readFileSync(join(CHECKOUT, ".next", "BUILD_ID"), "utf8").trim();
type Update = { id: string; by: string; ok: boolean; from?: string; to?: string; error?: string; log?: string };
const updated = () => { try { return JSON.parse(readFileSync(join(HOME, "update-result.json"), "utf8")) as Update; } catch { return null; } };
/** A timezone whose clock says four in the morning now. */
function nightZone() {
  const ahead = (28 - new Date().getUTCHours()) % 24;
  const offset = ahead > 14 ? ahead - 24 : ahead;
  // These are named the other way round: Etc/GMT-3 is three hours ahead.
  return offset ? `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}` : "Etc/GMT";
}

// --- The run --------------------------------------------------------------------

/** A, B and C (README.md): commits of their own, so nothing of this repository's history is needed. */
function commits() {
  const identity = ["-c", "user.name=Real service", "-c", "user.email=real-service@example.invalid"];
  const commit = (tree: string, message: string, parent?: string) => git(SOURCE, ...identity, "commit-tree", tree, "-m", message, ...(parent ? ["-p", parent] : []));
  const a = commit(git(SOURCE, "rev-parse", WINDOWS ? "HEAD^{tree}" : "HEAD^1^{tree}"), "A: the one before");
  const b = commit(git(SOURCE, "rev-parse", "HEAD^{tree}"), "B: this one", a);
  git(SCRATCH, "init", "--quiet", "--bare", "--initial-branch=main", REMOTE);
  git(SOURCE, "push", "--quiet", REMOTE, `${a}:refs/heads/main`);
  git(SCRATCH, "clone", "--quiet", "--branch", "main", REMOTE, CHECKOUT);
  return { a, b };
}
/** On the remote: B with a page that can't be compiled. */
function breakIt(): string {
  const work = join(SCRATCH, "broken");
  git(SCRATCH, "clone", "--quiet", "--branch", "main", REMOTE, work);
  mkdirSync(join(work, "app", "broken"), { recursive: true });
  writeFileSync(join(work, "app", "broken", "page.tsx"), "export default function Broken( { return <p>;\n");
  git(work, "add", "app/broken/page.tsx");
  git(work, "-c", "user.name=Real service", "-c", "user.email=real-service@example.invalid", "commit", "--quiet", "-m", "C: doesn't build");
  git(work, "push", "--quiet", "origin", "main");
  return git(work, "rev-parse", "HEAD");
}

async function start() {
  const at = Date.now();
  const started = await ran(perry("start"), 180);
  return `perry run is ${await ready(at)}, after ${started.seconds}s`;
}

async function quitAndReopen(name: string) {
  await step(name, async () => {
    const before = his();
    const quit = await ran(perry("stop", "--quit"), 60);
    await gone(before);
    return `${before.length} processes gone in ${quit.seconds}s`;
  });
  await step("a login after a Quit leaves him off", async () => {
    const before = service();
    login();
    const after = await until("the service manager to have run perry run again", 60, () => {
      const now = service();
      // Loaded again at a login, launchd counts its runs from the start.
      return !now.running && (MAC ? Number(now.run) >= 1 : now.run !== before.run) && now;
    });
    must(/^0\b/.test(after.exit), `perry run ended with ${after.exit}: ${after.said}`);
    await staysOff(35);
  });
  await step("perry start after another Perry process reused the Quit PID", async () => {
    const file = join(HOME, "service", "stopped");
    const note = readFileSync(file, "utf8");
    must(/^\d+\nquit\n/.test(note), "missing Quit marker");
    // The pet also uses --quit. It isn't the command stopping the service.
    // Allow the full start (180 s) and readiness check (120 s), plus cleanup.
    const helper = command([process.execPath, "-e", "setTimeout(() => {}, 360_000)", "--", "perry-helper", "--quit"], 370);
    try {
      must(helper.child.pid, "the other Perry process didn't start");
      writeFileSync(file, note.replace(/^\d+/, String(helper.child.pid)));
      const detail = await start();
      must(helper.child.exitCode === null && helper.child.signalCode === null, "start ended the other Perry process");
      must(!existsSync(file), "start left the old Quit marker behind");
      return detail;
    } finally {
      helper.child.kill();
      await helper.ended;
    }
  });
}

async function run() {
  await step("there is a real service manager", async () => {
    const said = MAC ? ask(["launchctl", "print", DOMAIN]) : WINDOWS ? powershell("\"interactive: $([Environment]::UserInteractive), session $((Get-Process -Id $PID).SessionId)\"") : ask(["systemctl", "--user", "show", "-p", "Version,SystemState"]);
    writeFileSync(join(OUT, "manager-before.txt"), said.out);
    // Windows has nothing to ask but whether the task runs, which the first start shows.
    must(WINDOWS || said.ok, `${MAC ? `launchd has no ${DOMAIN}` : "systemd has no user manager"} here: ${said.out.slice(0, 1000)}`);
    return said.out.split(/\r?\n/).slice(0, 2).join(" ").trim();
  });
  let a = "", b = "";
  await step("a checkout, installed and built", async () => {
    ({ a, b } = commits());
    writeFileSync(join(CHECKOUT, ".env.local"), `DASHBOARD_KEY=${KEY}\nPERRY_HOST=127.0.0.1\n`, { mode: 0o600 });
    const installed = await ran(["pnpm", "install", "--frozen-lockfile"], 240);
    const built = await ran(["pnpm", "build"], 420);
    // One commit behind, from before he first starts.
    if (!WINDOWS) git(SOURCE, "push", "--quiet", REMOTE, `${b}:refs/heads/main`);
    return `installed in ${installed.seconds}s, built in ${built.seconds}s`;
  });
  await step("perry start installs the service, and Perry is ready", start);

  if (WINDOWS) {
    await quitAndReopen("Quit ends everything");
    await step("perry stop", async () => { const before = his(); await ran(perry("stop"), 60); await gone(before, 15); });
    await step("Quit ends what a perry run that died left behind", async () => {
      // In no task, so nothing ends the two with it.
      const at = Date.now();
      const running = command(perry("run"), 180);
      await until("perry run ready", 120, async () => await answers() && status()?.state === "ready" && status()?.pid === running.child.pid && (await call<{ lastSeenAt?: number }[]>("runner:listRunners")).some((runner) => (runner.lastSeenAt ?? 0) >= at));
      const before = his();
      process.kill(running.child.pid!, "SIGKILL");
      await running.ended;
      const left = still(before);
      const quit = await ran(perry("stop", "--quit"), 60);
      await gone(before);
      return `${left.length} of ${before.length} processes were left, and gone in ${quit.seconds}s`;
    });
    return;
  }

  let night: Update | null = null;
  await step("the night: he updates himself, and is up on the new commit", async () => {
    must(head() === a, `he starts at ${head()}, not A`);
    const supervisor = supervisorPid();
    const build = buildId();
    const before = his();
    const at = Date.now();
    night = await until("a nightly update done", 480, async () => {
      const done = updated();
      // Set again in case the hour turns before he looks; he is down for most of this wait.
      if (!done) await call("jobs:setTimezone", { key: KEY, timezone: nightZone() }).catch(() => null);
      return done;
    });
    must(night.ok && night.by === "nightly" && night.from === a && night.to === b, `the update says ${JSON.stringify(night)}`);
    const took = Math.round((Date.now() - at) / 1000);
    const since = Date.now();
    must(await ready(since) === supervisor, "perry run was started again by the service manager");
    must(head() === b, `the checkout is at ${head()}, not B`);
    must(buildId() !== build, "the build is still A's");
    const old = still(before.filter(({ pid }) => pid !== supervisor));
    must(!old.length, `still A's: ${list(old)}`);
    return `A to B in ${took}s, ready ${Math.round((Date.now() - since) / 1000)}s later`;
  });
  await step("a commit that doesn't build: he goes back", async () => {
    const supervisor = supervisorPid();
    const build = buildId();
    const c = breakIt();
    const at = Date.now();
    await until("the update taken", 120, async () => {
      if (updated()?.id !== night?.id) return true;
      await call("updates:check", { key: KEY });
      await call("updates:update", { key: KEY });
      const view = await call<{ state: string; last?: { id: string } }>("updates:status", { key: KEY });
      // Until he has read how the night went, "updating" is still the night's.
      return view.last?.id === night?.id && ["waiting", "updating"].includes(view.state);
    });
    const done = await until("that update done", 480, () => { const now = updated(); return now?.id !== night?.id && now; });
    must(!done.ok && done.from === b && done.to === c && done.error?.includes("didn't build") && done.error.includes("went back"), `the update says ${JSON.stringify(done)}`);
    const took = Math.round((Date.now() - at) / 1000);
    must(await ready(Date.now()) === supervisor, "perry run was started again by the service manager");
    must(head() === b, `the checkout is at ${head()}, not B`);
    must(buildId() === build, "the build isn't the one he ran");
    return `back on B after ${took}s: ${done.error}`;
  });
  await quitAndReopen("Quit ends everything, the perry run from before the update too");
  await step("perry run killed: the service manager brings him back", async () => {
    const before = his();
    const supervisor = supervisorPid();
    const at = Date.now();
    process.kill(supervisor, "SIGKILL");
    const pid = await ready(at + 1);
    must(pid !== supervisor, "it is the same perry run");
    const left = still(before);
    must(!left.length, `left by the one killed: ${list(left)}`);
    return `back and ready after ${Math.round((Date.now() - at) / 1000)}s`;
  });
  await step("perry stop, then perry start", async () => {
    const before = his();
    const supervisor = supervisorPid();
    const stopped = await ran(perry("stop"), 60);
    const managed = service();
    must(!managed.running, `the service manager still runs him: ${managed.said}`);
    const at = Date.now();
    const started = await ran(perry("start"), 180);
    must(await ready(at) !== supervisor, "it is the same perry run");
    const left = still(before);
    must(!left.length, `left by the one stopped: ${list(left)}`);
    return `stopped in ${stopped.seconds}s, started in ${started.seconds}s`;
  });
  await step("perry start before a Quit has finished", async () => {
    const before = his();
    const supervisor = supervisorPid();
    // A Quit can be over in half a second, before this sees it begin. What perry run started is paused first, so the
    // Quit has to wait for it (QUIT_MS) and then force it. Under launchd perry start is then sure to come while it is
    // still going. systemd sends SIGCONT with its SIGTERM, so on Linux the Quit can still be over first: this is then a
    // start right after a Quit, checked the same way.
    for (const { pid } of before) if (pid !== supervisor) process.kill(pid, "SIGSTOP");
    const quit = command(perry("stop", "--quit"), 60);
    await until("the Quit begun", 20, () => { try { return readFileSync(join(HOME, "service", "stopped"), "utf8").split("\n")[1] === "quit"; } catch { return false; } });
    const during = quit.child.exitCode === null;
    must(during || !MAC, "the Quit had ended by then");
    const at = Date.now();
    const [ended, started] = await Promise.all([quit.ended, ran(perry("start"), 180)]);
    must(ended.code === 0, `the Quit ended with ${ended.code}: ${ended.out}`);
    const pid = await ready(at);
    must(pid !== supervisor, "it is the same perry run");
    const left = still(before);
    must(!left.length, `left by the one quit: ${list(left)}`);
    await sleep(15_000);
    must(await ready(at, 5) === pid, "another perry run took over");
    return `quit in ${ended.seconds}s, started ${during ? "during it" : "after it (systemd ended him at once)"} in ${started.seconds}s, and still up`;
  });
  await step("a perry run that hangs: Quit forces it, and he stays off", async () => {
    const before = his();
    process.kill(supervisorPid(), "SIGSTOP");
    const quit = await ran(perry("stop", "--quit"), 60);
    await gone(before);
    await staysOff(65);
    return `${before.length} processes gone in ${quit.seconds}s`;
  });
}

/** What CI keeps, to understand a failure by. */
function keep() {
  const save = (name: string, text: () => string) => { try { writeFileSync(join(OUT, name), text()); } catch (error) { console.log(`not kept: ${name} (${error instanceof Error ? error.message : error})`); } };
  for (const name of ["service/status.json", "service/stopped", "service/runner.xml", "perry.pid", "update-result.json", "logs/runner.log"]) if (existsSync(join(HOME, name))) save(name.replace("/", "-"), () => readFileSync(join(HOME, name), "utf8"));
  save("manager.txt", () => service().said);
  save("processes.txt", () => processes().map(({ pid, parent, born, command }) => `${pid} ${parent} ${new Date(born).toISOString()} ${command}`).join("\n"));
  if (WINDOWS) return;
  if (existsSync(SERVICE_FILE)) save("service-file.txt", () => readFileSync(SERVICE_FILE, "utf8"));
  if (!MAC) save("journal.txt", () => ask(["journalctl", "--user", "-u", UNIT, "--no-pager", "-o", "short-iso"]).out);
}

let failed = false;
try {
  await run();
} catch (error) {
  failed = true;
  // A step says its own; this is for what is outside them.
  if (steps.at(-1)?.ok !== false) result.error = error instanceof Error ? error.stack : String(error);
} finally {
  keep();
  if (existsSync(CHECKOUT)) {
    // The service goes, and the result is written, also when the processes can't be listed.
    const listed = <T>(list: () => T[]) => { try { return list(); } catch (error) { failed = true; result.error ??= String(error); return []; } };
    const left = listed(his);
    const removed = await command([process.execPath, join("scripts", "service.ts"), "uninstall"], 60).ended;
    for (const { pid } of listed(() => still(left))) try { process.kill(pid, "SIGKILL"); } catch { /* it ended just now */ }
    if (removed.code !== 0) { failed = true; result.error ??= `the service wasn't removed: ${removed.out}`; }
  }
  result.ok = !failed;
  result.seconds = Math.round((Date.now() - began) / 1000);
  writeFileSync(join(OUT, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
}
console.log(`\n${failed ? "FAILED" : "Passed"} in ${result.seconds}s${result.error ? `: ${result.error}` : ""}`);
process.exit(failed ? 1 : 0);
