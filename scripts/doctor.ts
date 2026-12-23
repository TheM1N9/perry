#!/usr/bin/env bun
/**
 * `pnpm run doctor` — check every moving part and say which one is broken.
 *
 * Reports only. It changes nothing, so it is safe to run when you are not sure
 * what state an install is in.
 *
 * `pnpm run doctor -- --machine` checks only this machine (Bun, the engines'
 * CLIs, the runner and its service), for a second machine with no .env.local.
 * Every engine is optional, and checked where it is installed; none at all
 * fails, as Perry would have nothing to think with here. An engine's CLI
 * older than Perry works with fails, and one behind its newest release warns,
 * with the command that updates it. With the server running, it also says
 * which engine the owner chose as the default, and warns when none is.
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { ENGINE_LABELS, updateOf, versionIn, type EngineKind } from "../convex/lib/engines";
import { antigravityDirs } from "../runner/engines/antigravity";
import { commandOf } from "../runner/engines/process";
import { sandboxMode } from "../runner/codex";
import { envFile, HOME, readRunnerConfig } from "../runner/home";
import { addEngineBins, latestVersionNow, updateCommand } from "../runner/versions";
import { megabytes, processTree, type ProcessMemory } from "../lib/process-memory";
import { dim, green, INSTALL_COMMANDS, red, run, runCodex, runOnPath, yellow } from "./lib";
import { nodePath } from "./perry";
import { serviceState } from "./service";

const ENV_FILE = envFile();

let failures = 0;

function ok(label: string, detail = "") {
  console.log(`${green("ok")}    ${label}${detail ? dim(`  ${detail}`) : ""}`);
}
function bad(label: string, detail = "") {
  failures += 1;
  console.log(`${red("fail")}  ${label}${detail ? `  ${detail}` : ""}`);
}
function warn(label: string, detail = "") {
  console.log(`${yellow("warn")}  ${label}${detail ? dim(`  ${detail}`) : ""}`);
}
function note(label: string, detail = "") {
  console.log(`${dim("info")}  ${label}${detail ? dim(`  ${detail}`) : ""}`);
}

const lastLine = (text: string) => text.trim().split(/\r?\n/).at(-1) ?? "";

/** The engines installed on this machine, as checkMachine found them. */
const installedHere = new Set<EngineKind>();

/** This machine: what the runner and its engines need here, on any OS. */
async function checkMachine() {
  note("machine", `${platform()} ${release()}`);
  ok("bun", process.versions.bun ?? process.version);
  // Perry's server runs on Node, and keeps its data with Node's built-in SQLite, which has full-text search from 22.16
  // on, but in no 23.
  const node = await run(nodePath(), ["-p", "process.versions.node"]);
  const [major = 0, minor = 0] = node.output.trim().split(".").map(Number);
  if (node.code !== 0) bad("node", `not found on PATH. Perry's server needs Node.js 22.16 or newer (not 23)`);
  else if (major > 23 || (major === 22 && minor >= 16)) ok("node", node.output.trim());
  else bad("node", `${node.output.trim()} can't run Perry's server, which needs 22.16 or newer (not 23), for its built-in SQLite`);

  // Each engine's newest release, looked up at once while the rest is checked; offline, what was found last.
  const latest = { codex: latestVersionNow("codex"), claude: latestVersionNow("claude"), grok: latestVersionNow("grok") };
  /**
   * An engine's CLI against the versions Perry knows: one older than Perry
   * works with fails, one behind the newest release warns, each with the
   * command that updates it on this computer.
   */
  const checkVersion = async (kind: keyof typeof latest, label: string, printed: string) => {
    const version = versionIn(printed);
    const update = version ? updateOf({ kind, version, latest: await latest[kind], update: updateCommand(kind) }) : undefined;
    if (update?.need === "required") bad(label, `${version} is too old for Perry, which needs ${update.minimum} or newer. Update it: ${update.command}`);
    else if (update?.need === "available") warn(label, `${version}; ${update.latest} is out. Update it: ${update.command}`);
    else ok(label, version ?? printed);
  };

  // Every engine is optional, and checked only where it is installed; Perry needs one of them.
  addEngineBins();
  const codex = await runCodex(["--version"]);
  if (codex.code !== 0 || !versionIn(codex.output)) {
    note("codex", `not installed (optional). To use it: ${INSTALL_COMMANDS.codex}`);
  } else {
    installedHere.add("codex");
    await checkVersion("codex", "codex", lastLine(codex.output));
    const login = await runCodex(["login", "status"]);
    if (login.code === 0) ok("codex sign-in", lastLine(login.output));
    else warn("codex sign-in", "not signed in. Connect the runner, then sign in on the dashboard's Settings → Engines");

    // Windows's sandbox is set up by Codex itself on first use; elsewhere a real sandboxed write shows it works.
    if (process.platform !== "win32") {
      const probe = mkdtempSync(join(tmpdir(), "perry-doctor-"));
      const sandboxed = await runCodex(["sandbox", "-P", ":workspace", "-C", probe, "--", "/bin/sh", "-c", "echo ok > probe.txt"]);
      const how = process.platform === "darwin" ? "Seatbelt" : "bubblewrap";
      if (sandboxed.code === 0 && existsSync(join(probe, "probe.txt"))) ok("codex sandbox", `workspace-write works (${how})`);
      // Codex 0.106, for one, has no -P; it is also too old for Perry, which is said above.
      else if (/unexpected argument/.test(sandboxed.output)) warn("codex sandbox", `this Codex is too old to check. Update it: ${INSTALL_COMMANDS.codex}`);
      else warn("codex sandbox", `a sandboxed command failed: ${lastLine(sandboxed.output)}. See INSTALL.md, "Codex's sandbox"`);
      rmSync(probe, { recursive: true, force: true });
    }
  }
  for (const [kind, label] of [["claude", "claude code"], ["grok", "grok build"]] as const) {
    const ran = await runOnPath(kind, ["--version"]);
    if (ran.code === 0 && versionIn(ran.output)) {
      installedHere.add(kind);
      await checkVersion(kind, label, lastLine(ran.output));
    } else note(label, `not installed (optional). To use it: ${INSTALL_COMMANDS[kind]}`);
  }
  // Antigravity is Google's server, downloaded into Perry's folder when it is turned on in Settings.
  const antigravity = existsSync(antigravityDirs.server) && readdirSync(antigravityDirs.server).length > 0;
  if (antigravity) { installedHere.add("antigravity"); ok("antigravity", "turned on (experimental)"); }
  else note("antigravity", "not turned on (optional, experimental; Settings → Engines)");
  // OpenCode: its own CLI, driven over ACP, wherever PERRY_OPENCODE_COMMAND points (runner/engines/opencode.ts).
  const opencodeCli = commandOf("PERRY_OPENCODE_COMMAND", "opencode");
  const opencode = await runOnPath(opencodeCli.command, [...opencodeCli.args, "--version"]);
  if (opencode.code === 0 && opencode.output.trim()) { installedHere.add("opencode"); ok("opencode", opencode.output.trim().split("\n")[0]); }
  else note("opencode", `not installed (optional). To use it: ${INSTALL_COMMANDS.opencode}`);
  if (!installedHere.size) bad("engines", "none installed here, so Perry has nothing to think with. Run Perry's installer again to choose one and install it");

  try {
    const mode = sandboxMode();
    if (mode !== "workspace-write") warn("PERRY_CODEX_SANDBOX", `Codex runs ${mode}`);
  } catch (error) {
    bad("PERRY_CODEX_SANDBOX", (error as Error).message);
  }

  const runner = readRunnerConfig();
  if (runner.url && runner.token) ok("runner", `${runner.name ?? "this machine"}, working in ${runner.dir ?? "the folder it starts in"}`);
  else warn("runner", "not connected yet; it connects when Perry next starts (Troubleshooting → Restart Perry, in the Perry app's menu)");

  const service = serviceState();
  if (service.running) ok("background service", service.detail);
  else if (service.installed) warn("background service", `${service.detail}. Opening the Perry app starts it`);
  else note("background service", "not installed (optional): opening the Perry app installs it");
}

async function main() {
  console.log("");

  await checkMachine();
  if (process.argv.includes("--machine")) return finish();

  const env = process.env;

  // Local env
  if (!existsSync(ENV_FILE)) {
    bad(".env.local", "missing: Perry isn't set up on this computer. Run Perry's installer");
  } else {
    ok(".env.local");
  }

  if (env.DASHBOARD_KEY) ok("dashboard key");
  else bad("dashboard key", "DASHBOARD_KEY not set in .env.local. Run Perry's installer again");

  // Perry's server: the dashboard and the backend, one process.
  const port = Number(env.PERRY_PORT ?? 7377);
  const health = await fetch(`http://127.0.0.1:${port}/api/backend/http/health`).then((r) => (r.ok ? r.json() : null), () => null);
  if (health?.ok) ok("perry server", `http://127.0.0.1:${port}`);
  else bad("perry server", "not answering. Choose Troubleshooting → Restart Perry in the Perry app's menu");

  // The desktop pet: what the server knows of it, and what a first talk would need.
  if (health?.ok && env.DASHBOARD_KEY) {
    const call = (path: string) => fetch(`http://127.0.0.1:${port}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, args: { key: env.DASHBOARD_KEY } }) })
      .then((response) => (response.ok ? response.json() : null), () => null) as Promise<{ value?: any } | null>;
    const pet = (await call("pet:status"))?.value;
    const shortcuts = (await call("dashboard:getShortcuts"))?.value;
    if (pet?.running) ok("desktop pet", `on ${pet.host}`);
    else note("desktop pet", "not running (optional): perry pet");
    const talk = shortcuts?.pet?.keys?.talk;
    if (pet?.running && talk?.error) warn("talk hotkey", `${shortcuts.shortcuts.talk} is taken by another app. Pick other keys in Settings → Perry`);
    else if (pet?.running && talk?.hold === "access") warn("talk hotkey", "only tapping works; holding needs Accessibility for Electron in System Settings → Privacy & Security");
    else if (pet?.running && talk?.hold) warn("talk hotkey", "only tapping works; his window can't hear keys come up on this computer");
    else if (pet?.running && talk?.hotkey) ok("talk hotkey", talk.hotkey);
    const model = join(process.env.PERRY_MODELS_DIR ?? join(HOME, "models"), ...(process.env.PERRY_VOICE_MODEL ?? "onnx-community/whisper-small").split("/"));
    if (pet?.running) (existsSync(model) ? ok("voice model", "downloaded") : warn("voice model", "not downloaded yet; he fetches it (about 80 MB) when he starts"));
    if (pet?.running) note("microphone", pet.heardVoice ? "has worked" : "not tried yet: talk to him once to check it");
  }

  const database = join(HOME, "perry.sqlite");
  if (existsSync(database)) ok("data", `${database} (${Math.round(statSync(database).size / 1024)} KB)`);
  else warn("data", `no database yet in ${HOME}; the server makes it when it starts`);
  if (env.CONVEX_DEPLOYMENT) warn("convex", "this install still names a Convex deployment; see \"Coming from a Convex install\" in INSTALL.md");

  // Telegram, which Perry polls: a webhook left from before stops that until the server removes it.
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    ok("telegram", "not set up; Perry is used from the dashboard (a bot token saved in Settings → Telegram is not checked here)");
  } else {
    const me = await fetch(`https://api.telegram.org/bot${token}/getMe`).then((r) => r.json(), () => null);
    if (me?.ok) ok("telegram bot", `@${me.result.username}`);
    else bad("telegram bot", me?.description ?? "no response");
    const info = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`).then((r) => r.json(), () => null);
    if (info?.ok && info.result.url) warn("telegram", "a webhook is still set; Perry removes it when its server starts");
    else if (info?.ok) ok("telegram", info.result.pending_update_count ? `polling; ${info.result.pending_update_count} messages waiting` : "polling");
  }

  // Ownership, from the running server.
  if (health?.ok && env.DASHBOARD_KEY) {
    const status = await fetch(`http://127.0.0.1:${port}/api/backend/admin`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-perry-key": env.DASHBOARD_KEY },
      body: JSON.stringify({ path: "installation:status", args: {} }),
    }).then((r) => r.json(), () => null) as { value?: { claimed: boolean; pairingCode?: string; defaultEngine?: EngineKind } } | null;
    if (!status?.value) warn("ownership", "could not read");
    else if (status.value.claimed) ok("ownership", "claimed");
    else if (!token) ok("ownership", "the dashboard key; there is no bot to claim");
    else warn("ownership", status.value.pairingCode ? `unclaimed. Send ${status.value.pairingCode} to your bot.` : "unclaimed. Run: perry pair");

    // The engine Perry thinks with unless a chat picks another: the owner's choice, never assumed.
    const chosen = status?.value?.defaultEngine;
    if (!status?.value) warn("default engine", "could not read");
    else if (!chosen) warn("default engine", "none chosen yet, so Perry asks before answering. Choose one in Settings → Engines");
    else if (!installedHere.has(chosen)) warn("default engine", `${ENGINE_LABELS[chosen]}, which is not installed on this computer. Run Perry's installer again to install it, or choose another in Settings → Engines`);
    else ok("default engine", ENGINE_LABELS[chosen]);
  }

  if (health?.ok && env.DASHBOARD_KEY) await checkMemory(port, env.DASHBOARD_KEY);

  finish();
}

/**
 * What each of Perry's processes holds (issue #401): resident, the anonymous
 * part of it (Linux; heaps, native buffers, a loaded sentence model), and for
 * the server, which is the dashboard and the backend, V8's own heap. Reports
 * only: there is no limit to fail.
 */
async function checkMemory(port: number, key: string) {
  const server = await fetch(`http://127.0.0.1:${port}/api/backend/admin`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-perry-key": key },
    body: JSON.stringify({ path: "installation:memory", args: {} }),
  }).then((r) => (r.ok ? r.json() : null), () => null) as { value?: { pid: number; rss: number; anon?: number; heapUsed: number; embedder?: boolean } } | null;
  const shown = (memory: Pick<ProcessMemory, "rss" | "anon">) => `${megabytes(memory.rss)} resident${memory.anon === undefined ? "" : `, ${megabytes(memory.anon)} anonymous`}`;
  const own = server?.value;
  if (own) note("memory: dashboard + backend", `${shown(own)}, heap ${megabytes(own.heapUsed)} used, sentence model ${own.embedder ? "running in its own process" : "not running"} (pid ${own.pid})`);
  else warn("memory: dashboard + backend", "could not read");
  // perry run, and what it started besides the server: the runner, and whatever the runner runs.
  let supervisor = 0;
  try { supervisor = (JSON.parse(readFileSync(join(HOME, "service", "status.json"), "utf8")) as { pid?: number }).pid ?? 0; } catch { /* no readable status file: perry run is not running, so there is no process tree to show */ }
  const listed = supervisor ? processTree(supervisor) : [];
  // A status file left by a perry run that has since stopped may name a PID another program has now.
  const tree = listed.some((row) => row.pid === supervisor && /perry\.ts/.test(row.command)) ? listed : [];
  for (const child of tree) {
    if (child.pid === own?.pid) continue;
    const name = child.pid === supervisor ? "perry run"
      : /runner[\\/]index\.ts/.test(child.command) ? "runner"
      : /embed-worker\.mjs/.test(child.command) ? "sentence model (ends when idle)"
      : child.command.split(/\s+/).slice(0, 2).join(" ").slice(0, 60);
    note(`memory: ${name}`, `${shown(child)} (pid ${child.pid})`);
  }
  if (tree.length) note("memory: all of Perry", megabytes(tree.reduce((sum, child) => sum + child.rss, 0)) + " resident");
}

function finish() {
  console.log("");
  if (failures === 0) {
    console.log(green("Perry looks healthy.\n"));
  } else {
    console.log(red(`${failures} problem${failures === 1 ? "" : "s"} above.\n`));
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
