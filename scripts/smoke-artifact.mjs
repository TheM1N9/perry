#!/usr/bin/env node
/**
 * `node scripts/smoke-artifact.mjs <artifact> [--node <program>] [--engine <kind>] [--out <result.json>]`: Perry prebuilt
 * (scripts/build-artifact.ts) started as its owner's computer would start it, in a throwaway home, and checked end to
 * end: the perry command, `perry run` with its dashboard and runner, a page and its scripts, and a terminal.
 *
 * Only Node's own modules, so it runs on the artifact's Node. `--node` is what runs Perry: the Node running this by
 * default, the Node a release carries, or the desktop app's Electron, run as Node. Neither Bun, pnpm, Node nor npm is on
 * its PATH, as none is on a fresh computer. `--engine` installs that engine's CLI from Settings (an npm one, such as
 * pi, takes the npm and Node the release carries), and waits for the runner to find it, which it does by running it. The dashboard listens on PERRY_PORT, 7399 unless set, never Perry's own 7377, and the result, step by step,
 * goes to --out as JSON.
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const ARTIFACT = resolve(args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? "");
const NODE = option("--node") ? resolve(option("--node")) : process.execPath;
const OUT = option("--out") ? resolve(option("--out")) : null;
const ENGINE = option("--engine");
const PORT = Number(process.env.PERRY_PORT ?? 7399);
if (PORT === 7377) throw new Error("The smoke test never uses 7377, the port of the owner's own Perry");
if (!existsSync(join(ARTIFACT, "server.js"))) throw new Error(`${ARTIFACT} is not Perry prebuilt: it has no server.js`);

const scratch = mkdtempSync(join(tmpdir(), "perry-smoke-"));
const home = join(scratch, "home");
const perryHome = join(home, ".perry");
mkdirSync(perryHome, { recursive: true });
const key = randomBytes(24).toString("hex");
writeFileSync(join(perryHome, "settings.env"), `DASHBOARD_KEY=${key}\nPERRY_HOST=127.0.0.1\n`);

const windows = process.platform === "win32";
/** PATH without the folders holding Bun, pnpm, Node or npm: the owner of a fresh computer has none of them. */
const path = (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter((dir) => dir && !["bun", "pnpm", "node", "npm"].some((tool) => [tool, `${tool}.exe`, `${tool}.cmd`].some((name) => existsSync(join(dir, name)))));
const env = {
  ...process.env,
  PATH: path.join(delimiter),
  HOME: home,
  USERPROFILE: home,
  PERRY_HOME: perryHome,
  PERRY_PORT: String(PORT),
  PERRY_NO_PATH: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  ...(NODE !== process.execPath || process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
};
delete env.PERRY_ENV_FILE;
// Windows names it Path, and a child given both would pick one of them: only the filtered PATH is kept.
for (const name of Object.keys(env)) if (name.toUpperCase() === "PATH" && name !== "PATH") delete env[name];
env.PATH = path.join(delimiter);

const steps = [];
let failed = false;
async function check(name, run) {
  const started = Date.now();
  try {
    const detail = await run();
    steps.push({ name, ok: true, ms: Date.now() - started, detail });
    console.log(`✓ ${name}${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    failed = true;
    steps.push({ name, ok: false, ms: Date.now() - started, detail: error instanceof Error ? error.message : String(error) });
    console.log(`✗ ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, seconds, test, { whilePerryRuns = true } = {}) {
  const deadline = Date.now() + seconds * 1000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const value = await test();
      if (value) return value;
    } catch (error) { last = error instanceof Error ? error.message : String(error); }
    if (whilePerryRuns && perry?.exitCode !== null && perry?.exitCode !== undefined) throw new Error(`perry run exited (${perry.exitCode}) before ${what}`);
    await sleep(1000);
  }
  throw new Error(`no ${what} within ${seconds}s${last ? ` (${last})` : ""}`);
}
const perryArgv = (...rest) => [join(ARTIFACT, "scripts", "perry.mjs"), ...rest];
const url = (path) => `http://127.0.0.1:${PORT}${path}`;

let perry = null;
let log = "";
const artifact = JSON.parse(readFileSync(join(ARTIFACT, "perry-artifact.json"), "utf8"));
console.log(`Perry ${artifact.version} (${artifact.platform}-${artifact.arch}) on ${NODE}, port ${PORT}, home ${home}\n`);

await check("perry help", () => {
  const ran = spawnSync(NODE, perryArgv("help"), { cwd: scratch, env, encoding: "utf8", timeout: 60_000, windowsHide: true });
  if (ran.status !== 0 || !ran.stdout.includes("setup")) throw new Error(`exit ${ran.status}: ${(ran.stderr || ran.stdout || String(ran.error)).slice(-800)}`);
});

await check("perry run starts", () => {
  // From a folder of the owner's, not Perry's: the command finds its own.
  perry = spawn(NODE, perryArgv("run"), { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const keep = (chunk) => { log = (log + chunk.toString("utf8")).slice(-200_000); };
  perry.on("error", (error) => keep(`could not start: ${error.message}\n`));
  perry.stdout.on("data", keep);
  perry.stderr.on("data", keep);
  return `pid ${perry.pid}`;
});

await check("dashboard answers", () => until("healthy dashboard", 240, async () => {
  const response = await fetch(url("/api/backend/http/health"), { signal: AbortSignal.timeout(3000) });
  const body = await response.json();
  return body?.ok === true && body.service === "perry" ? "health ok" : false;
}));

let runnerId = null;
await check("runner connects", () => until("connected runner", 180, async () => {
  const response = await fetch(url("/api/backend/admin"), {
    method: "POST",
    headers: { "content-type": "application/json", "x-perry-key": key },
    body: JSON.stringify({ path: "runner:listRunners", args: {} }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`admin ${response.status}`);
  const { value } = await response.json();
  const live = value.find((runner) => !runner.revoked && (runner.lastSeenAt ?? 0) > Date.now() - 90_000);
  runnerId = live?._id ?? null;
  return live ? `runner ${live.name ?? live.token.slice(0, 6)}` : false;
}));

const admin = async (path, args) => {
  const response = await fetch(url("/api/backend/admin"), {
    method: "POST",
    headers: { "content-type": "application/json", "x-perry-key": key },
    body: JSON.stringify({ path, args }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.error) throw new Error(`${path}: ${body?.error ?? response.status}`);
  return body.value;
};
const engineOf = async (kind) => (await admin("runner:listRunners", {})).find((runner) => runner._id === runnerId)?.engines?.find((engine) => engine.kind === kind);

// As the owner installs one from Settings → Engines, on a computer with no Node: the runner installs it into Perry's
// folder with the release's own npm, and finds it installed only once it has run it (`<cli> --version`).
if (ENGINE) await check(`${ENGINE} installs from Settings, with no Node on PATH`, async () => {
  if (!runnerId) throw new Error("no runner to install it on");
  // Asked again until the runner has said which engines it has.
  await until(`${ENGINE}'s install asked for`, 60, async () => { await admin("engineUpdates:install", { key, runnerId, engine: ENGINE }); return true; });
  let last;
  try {
    await until(`${ENGINE} installed`, 480, async () => Boolean((last = await engineOf(ENGINE))?.installed));
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : error}: ${JSON.stringify({ engine: last ? { message: last.message, error: last.error } : null, runner: log.split("\n").filter((line) => line.includes("[runner]")).slice(-15) }).slice(0, 3000)}`);
  }
  return `${ENGINE} ${last.version ?? ""}`.trim();
});

await check("a page and its scripts load", async () => {
  const page = await fetch(url("/"), { redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (page.status >= 500) throw new Error(`/ answered ${page.status}`);
  const html = await page.text();
  const script = html.match(/\/_next\/static\/[^"'\s]+\.js/)?.[0];
  if (!script) throw new Error(`no /_next/static script in the page (${page.status})`);
  const asset = await fetch(url(script), { signal: AbortSignal.timeout(10_000) });
  if (!asset.ok) throw new Error(`${script} answered ${asset.status}`);
  return `${page.status}, ${script.split("/").pop()} ${asset.status}`;
});

// As Perry's terminal is used: an interactive shell, sized, then a command typed into it. A command that exits at once
// (cmd /c) can lose its output under Windows' ConPTY. The marker is split in what is typed (^ in cmd, quotes in sh), so
// only the command's output, never the shell echoing the typing, has it whole.
// The iPhone app's update he carries, when he does (a nightly's): the bytes that were signed, and the files they name.
if (existsSync(join(ARTIFACT, "phone-app"))) await check("the phone app's update is served", async () => {
  const [build] = readdirSync(join(ARTIFACT, "phone-app", "ios"));
  const signed = (name) => readFileSync(join(ARTIFACT, "phone-app", "ios", build, name));
  const answer = await fetch(url("/api/phone-app/manifest"), { headers: { "expo-platform": "ios", "expo-runtime-version": build }, signal: AbortSignal.timeout(10_000) });
  const body = Buffer.from(await answer.arrayBuffer());
  if (answer.status !== 200 || !body.equals(signed("manifest.json")) || answer.headers.get("expo-signature") !== String(signed("signature"))) throw new Error(`not the one carried (${answer.status})`);
  const { launchAsset, assets } = JSON.parse(body);
  for (const { hash, url: file } of [launchAsset, ...assets]) {
    const bytes = await fetch(new URL(file, url("/api/phone-app/manifest")), { signal: AbortSignal.timeout(30_000) }).then((response) => response.arrayBuffer());
    if (createHash("sha256").update(Buffer.from(bytes)).digest("base64url") !== hash) throw new Error(`${file} is not what was signed`);
  }
  return `${1 + assets.length} files, for build ${build.slice(0, 8)}`;
});

await check("a terminal opens", () => new Promise((done, fail) => {
  const host = spawn(NODE, [join(ARTIFACT, "runner", "pty-host.cjs")], { cwd: scratch, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const marker = "perry-pty-ok";
  const send = (value) => host.stdin.write(`${JSON.stringify(value)}\n`);
  let output = "";
  let errors = "";
  let finished = false;
  const finish = (error, detail) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    clearInterval(typing);
    if (host.exitCode === null && host.stdin.writable) { send({ kind: "close" }); host.stdin.end(); }
    if (error) fail(error);
    else done(detail);
  };
  const timer = setTimeout(() => { finish(new Error(`no ${marker} in 45s: ${JSON.stringify((errors || output).slice(-600))}`)); host.kill(); }, 45_000);
  // Typed again every few seconds until it answers: a shell may not read what comes before its first prompt.
  const command = windows ? "echo perry-pty^-ok\r" : "echo perry-pty'-'ok\r";
  let typing;
  host.on("error", (error) => finish(error));
  // A helper that has gone closes its input: a write then fails here rather than ending the smoke test.
  host.stdin.on("error", () => {});
  host.stderr.on("data", (chunk) => { errors += chunk; });
  let partial = "";
  host.stdout.on("data", (chunk) => {
    // One JSON event a line, which a chunk may end partway through.
    const lines = (partial + chunk.toString("utf8")).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.kind === "ready" && !typing) {
        send({ kind: "resize", cols: 100, rows: 30 });
        send({ kind: "write", text: command });
        typing = setInterval(() => send({ kind: "write", text: command }), 3000);
      } else if (event.kind === "data") {
        output += event.data;
        // Escape sequences (ConPTY draws with them) out of the way before looking.
        if (output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g, "").includes(marker)) finish(null, "typed a command into a shell in node-pty");
      } else if (event.kind === "error") finish(new Error(`pty-host: ${event.message}`));
    }
  });
  host.once("exit", (code) => finish(new Error(`pty-host exited ${code}: ${JSON.stringify((errors || output).slice(-600))}`)));
  const shell = windows ? { file: process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe", args: [] } : { file: "/bin/sh", args: [] };
  send({ kind: "open", ...shell, options: { name: "xterm-256color", cols: 80, rows: 24, cwd: scratch, env } });
}));

await check("perry run stops", async () => {
  if (!perry?.pid || perry.exitCode !== null) throw new Error("not running");
  const exited = new Promise((done) => perry.once("exit", done));
  if (windows) spawnSync("taskkill", ["/PID", String(perry.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else perry.kill("SIGTERM");
  await Promise.race([exited, sleep(30_000)]);
  if (perry.exitCode === null && perry.signalCode === null) throw new Error("still running after 30s");
  await until("free port", 30, async () => {
    try { await fetch(url("/api/backend/http/health"), { signal: AbortSignal.timeout(1000) }); return false; } catch { return true; }
  }, { whilePerryRuns: false });
});

if (perry && perry.exitCode === null) {
  if (windows) spawnSync("taskkill", ["/PID", String(perry.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else perry.kill("SIGKILL");
}
const result = { ok: !failed, version: artifact.version, platform: `${artifact.platform}-${artifact.arch}`, node: NODE, steps, ...(failed ? { log: log.slice(-20_000) } : {}) };
if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
}
if (failed) console.log(`\n--- perry run's output ---\n${log.slice(-20_000)}`);
// The throwaway home goes; on Windows a process may still hold a file for a moment.
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left in the temp folder */ }
console.log(failed ? "\nThe artifact smoke test failed." : "\nThe artifact smoke test passed.");
process.exit(failed ? 1 : 0);
