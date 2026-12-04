/**
 * "Update Perry" leaves every Perry process on the new code, `perry run` too. A throwaway Perry, from a throwaway
 * git remote, run by the real supervisor, is updated through the dashboard's own update flow. See README.md.
 *   bun artifacts/supervisor-self-update/run.ts <outDir>
 */
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { openChat } from "../browser";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { supervisorCode } from "../../lib/supervisor-code";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "supervisor-self-update"));
mkdirSync(OUT, { recursive: true });
const git = (cwd: string, ...args: string[]) => {
  const ran = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
};
/** What is being checked: this checkout's commit. The supervisor from before it: where it leaves main. */
const NEW = git(REPO, "rev-parse", "HEAD");
const OLD = process.env.PERRY_E2E_OLD ?? git(REPO, "merge-base", "HEAD", "origin/main");
if (git(REPO, "status", "--porcelain", "--untracked-files=no")) throw new Error("Commit first: the check updates to this checkout's HEAD.");
if (OLD === NEW) throw new Error("HEAD is origin/main: nothing older to update from.");
/** The desktop app's part, on a display of its own (Linux, Xvfb, pet/node_modules). Elsewhere the check plays its part. */
const DESKTOP = process.platform === "linux" && process.env.PERRY_E2E_DESKTOP !== "0" && existsSync(join(REPO, "pet", "node_modules", "electron"));
/**
 * The owner's data folder, taken before HOME moves into the room: pnpm's store is in it, so installs here, and
 * the supervisor's own during the update, link from it, built packages included, as they would at home.
 */
const DATA = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
// The owner's disk, as the store is: pnpm links from it, built packages included, and three dashboard builds stay off
// a RAM-backed /tmp. Not under a node_modules folder, where TypeScript (and so `next build`) skips JavaScript files.
const worldDir = process.env.PERRY_E2E_WORLD ?? join(homedir(), ".cache");
const room = DESKTOP ? await (await import("../desktop-app/room")).openRoom() : null;
const lan = Object.values(networkInterfaces()).flat().find((a) => a && !a.internal && a.family === "IPv4")?.address;
if (!lan) throw new Error("No network address besides loopback, so there is nothing to let other devices in on.");

// --- A remote, a checkout of it on the commit before this one, and Perry's world --------------------------------------

mkdirSync(worldDir, { recursive: true });
const world = mkdtempSync(join(worldDir, "perry-supervisor-update-"));
const [origin, checkout, author, bin, acp, home] = ["origin.git", "perry", "author", "bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
// However this ends, setup failing too, nothing of it is left.
process.on("exit", () => rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));
git(world, "init", "--quiet", "--bare", "--initial-branch=main", origin);
git(REPO, "push", "--quiet", origin, `${OLD}:refs/heads/main`);
git(world, "clone", "--quiet", "--branch", "main", origin, checkout);
git(checkout, "config", "user.email", "e2e@example.com");
git(checkout, "config", "user.name", "e2e");
const script = (file: string, body: string) => { writeFileSync(file, body); chmodSync(file, 0o755); };
script(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const PATH = `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`;
const runIn = (cwd: string, argv: string[], timeout = 900_000) => {
  // No NODE_ENV, as the login service has none (scripts/service.ts): with it pnpm installs another tree.
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_DATA_HOME: DATA };
  delete env.NODE_ENV;
  const ran = spawnSync(argv[0], argv.slice(1), { cwd, encoding: "utf8", timeout, maxBuffer: 256 * 1024 * 1024, env });
  if (ran.status !== 0) throw new Error(`${argv.join(" ")}: ${ran.stdout.slice(-3000)}${ran.stderr.slice(-3000)}`);
};
console.log(`checkout on ${OLD.slice(0, 7)}: installing and building`);
runIn(checkout, ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"]);
runIn(checkout, ["node", join(checkout, "node_modules", "next", "dist", "bin", "next"), "build"]);

const app = await perry({
  name: "selfupdate", outDir: OUT, engine: "grok",
  runnerEnv: () => ({ PATH, HOME: home, CODEX_HOME: join(home, ".codex"), FAKE_ACP_HOME: acp, PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok` }),
});
const { BASE, KEY, check, until, notes } = app;
const PORT = Number(new URL(BASE).port);
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
writeFileSync(join(checkout, ".env.local"), `DASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });

/** The `perry` command `perry setup` writes, which the desktop app runs: `start` and `stop` the real supervisor, as the service would. */
const supervisorEnv: Record<string, string> = {
  PATH, HOME: home, PERRY_HOME: app.home, PERRY_PORT: String(PORT), PERRY_ENGINE: "grok", PERRY_WAKE_DISABLED: "1",
  CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), FAKE_ACP_HOME: acp, PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`,
  PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", XDG_DATA_HOME: DATA,
};
const exports = Object.entries(supervisorEnv).map(([name, value]) => `${name}='${value.replace(/'/g, "'\\''")}'; export ${name}`).join("\n");
const supervisorLog = join(app.home, "supervisor.log");
const statusFile = join(app.home, "service", "status.json");
mkdirSync(join(app.home, "bin"), { recursive: true });
const launcher = join(app.home, "bin", "perry");
script(launcher, `#!/bin/sh
echo "$*" >> "${join(app.home, "asked")}"
${exports}
cd "${checkout}"
pid() { "${process.execPath}" -e 'try { const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (s.state !== "stopped") process.stdout.write(String(s.pid)); } catch {}' "${statusFile}"; }
case "$1" in
  start)
    p="$(pid)"; if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo "already running"; exit 0; fi
    nohup "${process.execPath}" scripts/perry.ts run >> "${supervisorLog}" 2>&1 < /dev/null &
    echo "starting Perry" ;;
  stop)
    p="$(pid)"; if [ -n "$p" ]; then kill -TERM "$p" 2>/dev/null; for i in $(seq 1 60); do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done; fi
    echo "stopped" ;;
  *) echo "not faked: $*" >&2; exit 1 ;;
esac
`);
const perryCommand = (what: "start" | "stop") => spawnSync(launcher, [what], { encoding: "utf8" });

type Status = { pid: number; at: number; state: string; detail: string; since?: number; code?: string };
const status = (): Status | null => { try { return JSON.parse(readFileSync(statusFile, "utf8")); } catch { return null; } };
const log = () => existsSync(supervisorLog) ? readFileSync(supervisorLog, "utf8") : "";
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const reaches = (host: string) => fetch(`http://${host}:${PORT}/api/backend/http/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
const runnerPid = () => {
  const lock = readdirSync(app.home).find((name) => /^runner-[0-9a-f]{12}\.lock$/.test(name));
  return lock ? Number(readFileSync(join(app.home, lock), "utf8")) : 0;
};
type UpdateView = { supervised: boolean; supervisorBehind?: boolean; behind: number; latest?: { sha: string }; state: string; downloaded?: { sha: string }; last?: { id: string; ok: boolean; to?: string; error?: string } };
type NetworkView = { network: boolean; host: string; wantsNetwork?: boolean; supervisorBehind?: boolean; restartAskedAt: number | null };
const updates = () => call<UpdateView>("updates:status", { key: KEY });
const network = () => call<NetworkView>("network:status", { key: KEY });
const ready = (what: string, test: (now: Status) => boolean = () => true, seconds = 240) =>
  until(async () => { const now = status(); return now?.state === "ready" && test(now) && await reaches("127.0.0.1"); }, what, seconds);
const result = () => { try { return JSON.parse(readFileSync(join(app.home, "update-result.json"), "utf8")) as { ok: boolean; to?: string; error?: string }; } catch { return null; } };

/** The dashboard's own update flow, as Settings → General → Updates does it: look, download, install. */
async function updateTo(sha: string) {
  await call("updates:check", { key: KEY });
  await until(async () => (await updates()).latest?.sha === sha, `the dashboard seeing ${sha.slice(0, 7)}`, 60);
  const fetched = await call("updates:download", { key: KEY });
  let view: UpdateView | null = null;
  await until(async () => (view = await updates()).downloaded?.sha === sha, "the update downloaded", 60)
    .catch((error) => { throw new Error(`${error.message}: download answered ${JSON.stringify(fetched)}; updates:status ${JSON.stringify(view)}; git status ${JSON.stringify(git(checkout, "status", "--porcelain"))}`); });
  return await call<{ waitingFor?: string }>("updates:update", { key: KEY, expectedSha: sha });
}
const updated = (sha: string) => until(() => { const done = result(); if (done && !done.ok) throw new Error(`the update failed: ${done.error}`); return done?.to === sha; }, `the update to ${sha.slice(0, 7)}`, 900);

const step = async (name: string, body: () => Promise<unknown>) => {
  try {
    const note = await body();
    check(name, true, note ?? undefined);
    return true;
  } catch (error) {
    check(name, false, String(error instanceof Error ? error.stack : error));
    return false;
  }
};

// Set inside the steps, read in `finally`: typed wide, so TypeScript doesn't narrow them to their first value.
let browser = null as Awaited<ReturnType<typeof openChat>> | null;
let desktop = null as Awaited<ReturnType<ReturnType<typeof import("../desktop-app/room").desktopApps>["launch"]>> | null;
const ENV_IN_REPO = join(REPO, ".env.local");
const MARK = "# written by artifacts/supervisor-self-update/run.ts, deleted when it ends";
let wroteRepoEnv = false;
try {
  // --- 1. A supervisor from before this change, updated to it --------------------------------------------------------
  const oldOk = await step("an old supervisor runs Perry", async () => {
    perryCommand("start");
    await ready("Perry on the old commit");
    const now = status()!;
    if (now.code) throw new Error("the old supervisor already says which code it runs");
    return { commit: OLD.slice(0, 7), pid: now.pid };
  });
  const oldPid = status()?.pid ?? 0;
  if (oldOk) await step("the dashboard updates Perry to this change", async () => {
    git(REPO, "push", "--quiet", origin, `${NEW}:refs/heads/main`);
    await updateTo(NEW);
    await updated(NEW);
    await ready("Perry back after the update");
    await until(async () => (await updates()).supervisorBehind !== undefined, "the new dashboard", 120);
  });

  await step("an old supervisor stays, and the dashboard says Restart Perry to finish updating", async () => {
    const now = status()!;
    if (now.pid !== oldPid || !alive(oldPid)) throw new Error(`the old supervisor was replaced (${oldPid} → ${now.pid}) by code it doesn't have`);
    if (now.code) throw new Error("the old supervisor says which code it runs");
    const view = await updates();
    if (view.supervisorBehind !== true) throw new Error(`updates:status supervisorBehind ${view.supervisorBehind}`);
    const net = await network();
    if (net.supervisorBehind !== true) throw new Error(`network:status supervisorBehind ${net.supervisorBehind}`);
    // Turning the switch writes .env.local and asks for a restart up front, rather than a request nobody picks up.
    const asked = await call<{ restarting: boolean; restartPerry?: boolean }>("network:setAccess", { key: KEY, on: true });
    if (asked.restarting || !asked.restartPerry) throw new Error(`setAccess answered ${JSON.stringify(asked)}`);
    if (existsSync(join(app.home, "restart-request.json"))) throw new Error("a restart request was left for a supervisor that can't do it");
    if (!/^PERRY_HOST=0\.0\.0\.0$/m.test(readFileSync(join(checkout, ".env.local"), "utf8"))) throw new Error(".env.local not written");
    const after = await network();
    if (after.network || after.wantsNetwork !== true) throw new Error(`network:status after: ${JSON.stringify(after)}`);
    // Back as it was, which needs no restart: it already listens on this computer alone.
    const back = await call<{ restarting: boolean; restartPerry?: boolean }>("network:setAccess", { key: KEY, on: false });
    if (back.restarting || back.restartPerry) throw new Error(`setAccess off answered ${JSON.stringify(back)}`);
    // PERRY_E2E_BROWSER=none: no Chrome (the owner's own Mac, say); the page's state is then the API's above.
    if (process.env.PERRY_E2E_BROWSER === "none") return { page: "not looked at (PERRY_E2E_BROWSER=none)" };
    browser = await openChat(BASE, KEY);
    const seen: Record<string, string> = {};
    for (const [path, selector] of [["/settings/devices", "[data-network-restart-to-finish] [data-restart-to-finish]"], ["/settings/general", "[data-restart-to-finish]"]]) {
      await browser.send("Page.navigate", { url: `${BASE}${path}` });
      await until(() => browser!.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`) as Promise<boolean>, `Restart Perry to finish updating on ${path}`, 60);
      seen[path] = await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).innerText`) as string;
      if (!seen[path].includes("Restart Perry to finish updating")) throw new Error(`${path}: ${seen[path]}`);
      await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center" }), true`);
      const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
      writeFileSync(join(OUT, `restart-to-finish${path.replace(/\//g, "-")}.png`), Buffer.from(image.data, "base64"));
    }
    browser.close();
    browser = null;
    return seen;
  });

  await step("Restart Perry, from the page, brings the supervisor up to date", async () => {
    const asked = readFileSync(join(app.home, "asked"), "utf8").split("\n").length;
    if (DESKTOP && room) {
      // The real desktop app, on Perry's computer: the page's button, and its menu's Restart Perry run by it.
      writeFileSync(ENV_IN_REPO, `${MARK}\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { flag: "wx", mode: 0o600 });
      wroteRepoEnv = true;
      const { desktopApps } = await import("../desktop-app/room");
      const one = desktop = await desktopApps(room, app, OUT).launch();
      await until(() => one.signedIn(), "the desktop app signed in", 90);
      await one.page(`location.href = "/settings/general", true`);
      await until(() => one.page<boolean>(`Boolean(document.querySelector("[data-restart-perry]"))`), "the Restart Perry button in the app", 60);
      await one.page(`document.querySelector("[data-restart-perry]").click(), true`);
      await until(() => status()?.pid !== oldPid && !alive(oldPid), "the desktop app restarting Perry", 120);
      await ready("Perry back after Restart Perry");
      await until(() => one.signedIn(), "the window signed in again", 120);
    } else {
      // No desktop app here: the check does what it does with the request (pet/desktop/index.js restartIfAsked).
      await call("updates:restartPerry", { key: KEY });
      const request = join(app.home, "restart-perry-request.json");
      if (!existsSync(request)) throw new Error("no restart-perry-request.json");
      rmSync(request);
      perryCommand("stop");
      perryCommand("start");
      await ready("Perry back after Restart Perry", (now) => now.pid !== oldPid);
    }
    const calls = readFileSync(join(app.home, "asked"), "utf8").trim().split("\n").slice(asked - 1);
    const now = status()!;
    if (now.code !== supervisorCode(checkout)) throw new Error(`the supervisor runs ${now.code}, the checkout has ${supervisorCode(checkout)}`);
    await until(async () => (await updates()).supervisorBehind === false, "the dashboard seeing an up-to-date supervisor", 60);
    return { by: DESKTOP ? "the desktop app" : "the check, standing in for the desktop app", calls, pid: `${oldPid} → ${now.pid}` };
  });

  // --- 2. An up-to-date supervisor, updated to a commit that changes it ----------------------------------------------
  let marked = "";
  await step("an update that changes perry run waits for the reply in flight, then replaces the supervisor", async () => {
    git(world, "clone", "--quiet", "--branch", "main", origin, author);
    git(author, "config", "user.email", "e2e@example.com");
    git(author, "config", "user.name", "e2e");
    const file = join(author, "scripts", "perry.ts");
    const text = readFileSync(file, "utf8");
    const changed = text.replace("[perry] version ", "[perry] supervisor-marker-B version ");
    if (changed === text) throw new Error("no version line to mark");
    writeFileSync(file, changed);
    git(author, "commit", "--quiet", "-am", "Mark perry run (supervisor-self-update e2e)");
    git(author, "push", "--quiet", "origin", "HEAD:main");
    marked = git(author, "rev-parse", "HEAD");
    const before = status()!;
    const runnerBefore = runnerPid();
    // A reply in flight: the update waits for it, so it is not cut off.
    const chat = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:sendChat", { key: KEY, id: chat, text: "QUIET 25" });
    await until(async () => (await app.getChat(chat)).isRunning, "the reply started", 60);
    const asked = await updateTo(marked);
    if (asked.waitingFor !== "a reply") throw new Error(`the update didn't wait for the reply: ${JSON.stringify(asked)}`);
    await until(async () => !(await app.getChat(chat)).isRunning, "the reply finished", 120);
    const reply = await app.lastReply(chat);
    if (!reply.includes("Done after 25 quiet seconds")) throw new Error(`the reply: ${reply}`);
    if (result()?.to === marked) throw new Error("the update ran while the reply was in flight");
    await updated(marked);
    await ready("Perry back on the marked commit", (now) => now.since !== before.since);
    const now = status()!;
    const lines = log().split("\n");
    if (!lines.some((line) => line.includes("supervisor-marker-B version"))) throw new Error("the supervisor's log has no line from the new code");
    if (!lines.some((line) => line.includes("perry run itself changed in this update; starting it again on the new version"))) throw new Error("no hand-over in the log");
    if (now.code !== supervisorCode(checkout)) throw new Error(`the supervisor runs ${now.code}, the checkout has ${supervisorCode(checkout)}`);
    if (now.code === before.code) throw new Error("the supervisor's code didn't change");
    if (process.platform !== "win32" && now.pid !== before.pid) throw new Error(`the PID changed (${before.pid} → ${now.pid}): the service manager would lose it`);
    const lock = readFileSync(join(app.home, "perry.pid"), "utf8");
    if (lock !== String(now.pid)) throw new Error(`perry.pid says ${lock}, the supervisor is ${now.pid}`);
    if ((await updates()).supervisorBehind !== false) throw new Error("the dashboard says the supervisor is behind");
    await until(async () => (await app.computers()).some((computer) => computer.online), "the runner back", 90);
    const runnerAfter = runnerPid();
    if (!runnerAfter || runnerAfter === runnerBefore) throw new Error(`the runner didn't start again on the new code (${runnerBefore} → ${runnerAfter})`);
    const turns = app.turnsOf(chat);
    if (turns.some((turn) => turn.errorCode === "restarted")) throw new Error("the reply was cut off by the restart");
    const again = await app.exchange(chat, "after the update");
    return { commit: marked.slice(0, 7), pid: `${before.pid} → ${now.pid}`, since: `${before.since} → ${now.since}`, code: `${before.code} → ${now.code}`, reply, replyAfter: again.reply.slice(0, 80), turns: turns.map((turn) => turn.status) };
  });

  // --- 3. Let other devices reach Perry, on an up-to-date install -----------------------------------------------------
  await step("Let other devices reach Perry moves the dashboard to 0.0.0.0 and back, the runner kept", async () => {
    const supervisor = status()!.pid;
    const runner = runnerPid();
    if (await reaches(lan)) throw new Error("reachable on the network before the switch");
    const on = await call<{ restarting: boolean }>("network:setAccess", { key: KEY, on: true });
    if (!on.restarting) throw new Error(`setAccess on: ${JSON.stringify(on)}`);
    await until(async () => (await network().catch(() => null))?.network === true && await reaches(lan), "Perry on the network", 120);
    const listening = spawnSync("ss", ["-ltnH", `sport = :${PORT}`], { encoding: "utf8" }).stdout.trim();
    const off = await call<{ restarting: boolean }>("network:setAccess", { key: KEY, on: false });
    if (!off.restarting) throw new Error(`setAccess off: ${JSON.stringify(off)}`);
    await until(async () => (await network().catch(() => null))?.network === false && !(await reaches(lan)) && await reaches("127.0.0.1"), "Perry on this computer alone", 120);
    const listeningAfter = spawnSync("ss", ["-ltnH", `sport = :${PORT}`], { encoding: "utf8" }).stdout.trim();
    if (status()!.pid !== supervisor) throw new Error("the supervisor was restarted for the switch");
    if (runnerPid() !== runner) throw new Error("the runner was restarted for the switch");
    return { on: listening || "(ss unavailable)", off: listeningAfter || "(ss unavailable)" };
  });

  await step("perry stop leaves no lock or PID behind", async () => {
    const pid = status()!.pid;
    perryCommand("stop");
    await until(() => !alive(pid), "the supervisor stopped", 60);
    if (existsSync(join(app.home, "perry.pid"))) throw new Error("perry.pid left behind");
    if (status()?.state !== "stopped") throw new Error(`status: ${JSON.stringify(status())}`);
  });
} finally {
  browser?.close();
  if (desktop) await desktop.quit().catch(() => desktop!.child.kill("SIGKILL"));
  perryCommand("stop");
  if (wroteRepoEnv && readFileSync(ENV_IN_REPO, "utf8").startsWith(MARK)) rmSync(ENV_IN_REPO);
  notes.supervisorLog = log().split("\n").filter((line) => /\[perry\]/.test(line)).slice(-80);
  notes.commits = { old: OLD.slice(0, 7), new: NEW.slice(0, 7) };
  notes.platform = `${process.platform} ${process.arch}`;
  notes.desktopApp = DESKTOP;
  try { cpSync(join(app.home, "update-result.json"), join(OUT, "update-result.json")); } catch { /* none written */ }
  const passed = await app.finish();
  rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  await sleep(100);
  process.exit(passed ? 0 : 1);
}
