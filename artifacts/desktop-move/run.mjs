/**
 * The desktop app moving what its old setup left onto the Perry it carries (README.md), on Linux.
 *
 *   node artifacts/desktop-move/run.mjs <release-dir> <output-dir>
 */

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { currentDir, releaseInUse, releasesDir, releaseVersion } from "../../pet/desktop/release.js";
import { oldSetupInUse, setupFlow } from "../../pet/desktop/setup.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const [releaseArg, outArg] = process.argv.slice(2);
if (!releaseArg || !outArg) throw new Error("Use: run.mjs <release-dir> <output-dir>");
if (process.platform !== "linux") throw new Error("Linux only: systemd's user manager is stood in for by ../onboarding/shims.py");
const release = resolve(releaseArg);
const out = resolve(outArg);
const version = releaseVersion(release);
if (!version) throw new Error(`${release} is not a Perry release`);

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };

/** A port nothing listens on. */
const freePort = () => new Promise((done, fail) => {
  const server = createServer();
  server.once("error", fail);
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); });
});

const root = realpathSync(mkdtempSync(join(tmpdir(), "perry-move-")));
const home = join(root, ".perry");
const app = join(home, "app");
const shims = join(root, "shims");
const port = await freePort();
const key = randomBytes(24).toString("hex");
const env = {
  ...process.env,
  // No PERRY_PORT or PERRY_HOST, as the app has none: Perry's port and address are his settings'.
  HOME: root, PERRY_HOME: home,
  XDG_RUNTIME_DIR: join(root, "run"), XDG_CONFIG_HOME: join(root, ".config"),
  PATH: `${shims}${delimiter}${process.env.PATH}`,
  NO_COLOR: "1", PERRY_TELEMETRY_DISABLED: "1",
};
for (const name of ["ELECTRON_RUN_AS_NODE", "PERRY_PORT", "PERRY_HOST", "PERRY_ENV_FILE"]) delete env[name];
const systemctl = (...args) => spawnSync(join(shims, "systemctl"), ["--user", ...args], { env, encoding: "utf8" });
const unit = join(root, ".config", "systemd", "user", "perry-runner.service");
let flow = null;
let serviceLog = "";

try {
  mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true });
  mkdirSync(shims);
  for (const name of ["systemctl", "journalctl"]) symlinkSync(join(HERE, "..", "onboarding", "shims.py"), join(shims, name));

  // What the old setup left: his source and settings, its tools, its launcher, its service running.
  mkdirSync(join(app, "scripts"), { recursive: true });
  writeFileSync(join(app, "scripts", "perry.ts"), "// Perry's source, as the old desktop setup downloaded it.\n");
  const oldSettings = `# Perry's settings\nDASHBOARD_KEY=${key}\nPERRY_HOST=127.0.0.1\nPERRY_PORT=${port}\n`;
  writeFileSync(join(app, ".env.local"), oldSettings, { mode: 0o600 });
  for (const tool of ["node", "bun", "pnpm"]) {
    mkdirSync(join(home, "runtime", tool, "bin"), { recursive: true });
    writeFileSync(join(home, "runtime", tool, ".install-complete.json"), "{}\n");
  }
  const bun = join(home, "runtime", "bun", "bin", "bun");
  copyFileSync(join(HERE, "old-bun.sh"), bun);
  chmodSync(bun, 0o755);
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin", "perry"), ["#!/bin/sh", `exec "${bun}" --cwd "${app}" "${join(app, "scripts", "perry.ts")}" "$@"`, ""].join("\n"), { mode: 0o755 });
  mkdirSync(dirname(unit), { recursive: true });
  writeFileSync(unit, ["[Service]", `WorkingDirectory=${app}`, `ExecStart="${bun}" "${join(app, "scripts", "perry.ts")}" "run"`, ""].join("\n"));
  mkdirSync(join(home, "files"));
  writeFileSync(join(home, "files", "keep.txt"), "the owner's\n");
  systemctl("start", "perry-runner.service");
  check("the old setup's Perry runs as a service", /ActiveState=active/.test(systemctl("show", "perry-runner.service").stdout));
  check("a move is due", oldSetupInUse(home));

  // The app's setup, as it starts itself on the first look.
  let last = null;
  flow = setupFlow({ fetch, home, commit: "test", bundled: release, execPath: process.execPath, env, onChange: (state) => { last = state; }, onError: (message, cause) => console.error(message, cause) });
  const started = Date.now();
  const ok = await flow.run();
  const state = flow.state();
  check("the move finishes", ok && state.done, `${Math.round((Date.now() - started) / 1000)}s${state.error ? `: ${state.error.message}\n${state.error.details ?? ""}` : ""}`);
  check("it says it is moving Perry", state.moving === true);
  check("the old Perry was asked to stop", /(^|\s)stop --keep-pet(\s|$)/m.test(read(join(home, "old-perry.log"))), read(join(home, "old-perry.log")).trim().split("\n").join(" | "));
  const settings = Object.fromEntries(read(join(home, "settings.env")).split("\n").filter((line) => /^[A-Z_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  check("his settings are the release's", settings.DASHBOARD_KEY === key && settings.PERRY_PORT === String(port) && settings.PERRY_HOST === "127.0.0.1", Object.keys(settings).join(", "));
  const launcher = read(join(home, "bin", "perry"));
  check("the launcher runs the release", !launcher.includes(app) && !launcher.includes(bun) && launcher.length > 0, launcher.split("\n").find((line) => line.startsWith("exec")) ?? launcher.slice(0, 200));
  const written = read(unit);
  check("the service runs the release", written.includes(join(home, "runtime", "current")) && !written.includes(app) && !written.includes(bun), written.split("\n").find((line) => line.startsWith("ExecStart=")) ?? "");
  const health = await fetch(`http://127.0.0.1:${port}/api/backend/http/health`, { signal: AbortSignal.timeout(5000) }).then((response) => response.json(), () => null);
  check("Perry answers on the old port", health?.service === "perry", JSON.stringify(health));
  const asked = await fetch(`http://127.0.0.1:${port}/api/backend/admin`, {
    method: "POST", headers: { "content-type": "application/json", "x-perry-key": key },
    body: JSON.stringify({ path: "installation:status", args: {} }), signal: AbortSignal.timeout(30_000),
  }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }), (error) => ({ status: 0, body: String(error) }));
  check("Perry takes the old dashboard key", asked.status === 200 && !asked.body?.error, `${asked.status} ${JSON.stringify(asked.body).slice(0, 200)}`);
  check("the old source is gone", !existsSync(app));
  check("the old tools are gone", ["node", "bun", "pnpm"].every((tool) => !existsSync(join(home, "runtime", tool))));
  check("the release is the one in use", (await releaseInUse(home)) === join(releasesDir(home), version) && existsSync(join(currentDir(home), "scripts", "perry.mjs")));
  check("the owner's file is untouched", read(join(home, "files", "keep.txt")) === "the owner's\n");
  check("no move is due any more", !oldSetupInUse(home));
  void last;
} finally {
  flow?.dispose();
  // The service's own output, for a check that failed.
  serviceLog = read(join(env.XDG_RUNTIME_DIR, "fake-systemd", "perry-runner.service.log")).split("\n").slice(-80).join("\n");
  systemctl("stop", "perry-runner.service");
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  catch (error) { console.warn(`left ${root}: ${error instanceof Error ? error.message : error}`); }
}

mkdirSync(out, { recursive: true });
const passed = checks.length > 0 && checks.every((item) => item.ok);
writeFileSync(join(out, "result.json"), `${JSON.stringify({ ok: passed, version, platform: process.platform, arch: process.arch, checks, serviceLog }, null, 2)}\n`);
if (!passed) console.log(`The service's log:\n${serviceLog}`);
console.log(passed ? "desktop move: passed" : "desktop move: FAILED");
process.exit(passed ? 0 : 1);
