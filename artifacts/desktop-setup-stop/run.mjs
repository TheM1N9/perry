/**
 * The desktop setup's `perry` step over a Perry that didn't stop (README.md): a failed stop, a live supervisor and an
 * address that never answers must stop setup; once they are gone, setup goes on.
 *
 *   node artifacts/desktop-setup-stop/run.mjs <release-dir> <output-dir>
 */

import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { releaseInUse, releasesDir, releaseVersion, useRelease } from "../../pet/desktop/release.js";
import { setupFlow } from "../../pet/desktop/setup.js";

const [releaseArg, outArg] = process.argv.slice(2);
if (!releaseArg || !outArg) throw new Error("Use: run.mjs <release-dir> <output-dir>");
const release = resolve(releaseArg);
const out = resolve(outArg);
const version = releaseVersion(release);
if (!version) throw new Error(`${release} is not a Perry release`);

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const root = mkdtempSync(join(tmpdir(), "perry-setup-stop-"));
const home = join(root, "perry");
let supervisor = null;
const sockets = new Set();
const server = createServer((socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
try {
  // The release before: its perry command fails at everything, stop included.
  const old = join(releasesDir(home), "0.0.0-old");
  mkdirSync(join(old, "scripts"), { recursive: true });
  writeFileSync(join(old, "perry-artifact.json"), JSON.stringify({ version: "0.0.0-old" }));
  writeFileSync(join(old, "scripts", "perry.mjs"), "process.exit(1);\n");
  await useRelease({ home, target: old, previous: null });

  // A service manager that knows no Perry, ahead of this computer's own.
  const shims = join(root, "bin");
  mkdirSync(shims);
  for (const name of ["systemctl", "launchctl"]) {
    writeFileSync(join(shims, name), "#!/bin/sh\nexit 1\n");
    chmodSync(join(shims, name), 0o755);
  }

  // His address: takes connections, answers nothing.
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;

  // His supervisor: a process whose command names perry, in perry.pid as `perry run` writes it.
  supervisor = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)", "perry-supervisor-stand-in"], { stdio: "ignore", windowsHide: true });
  await new Promise((done, fail) => { supervisor.once("spawn", done); supervisor.once("error", fail); });
  writeFileSync(join(home, "perry.pid"), String(supervisor.pid));

  const env = { ...process.env, HOME: root, USERPROFILE: root, PERRY_HOME: home, PERRY_PORT: String(port), PATH: `${shims}${delimiter}${process.env.PATH}` };
  delete env.ELECTRON_RUN_AS_NODE;
  let flow = null;
  let last = null;
  flow = setupFlow({
    fetch, home, commit: "test", bundled: release, execPath: process.execPath, env,
    onChange: (state) => {
      last = state;
      // Only the perry step is under test: `perry setup` after it would start a Perry.
      if (state.steps.find((step) => step.id === "perry")?.state === "done") flow?.cancel();
    },
    onError: (message, cause) => console.error(message, cause),
  });

  // 1. Stop fails, supervisor alive, address silent.
  let started = Date.now();
  const first = await flow.run();
  const failed = flow.state();
  check("setup stops at the perry step", !first && failed.steps.find((step) => step.id === "perry")?.state === "failed", `${Math.round((Date.now() - started) / 1000)}s`);
  check("it says the Perry before didn't stop", /didn't stop/.test(failed.error?.message ?? ""), failed.error?.message ?? "no error");
  check("it says why: the supervisor still runs", /supervisor is still running/.test(failed.error?.details ?? ""), (failed.error?.details ?? "").split("\n")[0]);
  check("current stays on the release before", (await releaseInUse(home)) === old, await releaseInUse(home));

  // 2. Supervisor gone (its perry.pid left, stale), address closed: Try again goes on.
  supervisor.kill();
  await new Promise((done) => supervisor.exitCode !== null || supervisor.signalCode !== null ? done() : supervisor.once("exit", done));
  supervisor = null;
  for (const socket of sockets) socket.destroy();
  await new Promise((done) => server.close(done));
  started = Date.now();
  await flow.run();
  const perry = (last ?? flow.state()).steps.find((step) => step.id === "perry");
  check("try again finishes the perry step", perry?.state === "done", `${perry?.state} ${perry?.detail ?? ""}, ${Math.round((Date.now() - started) / 1000)}s`);
  check("current is the carried release", (await releaseInUse(home)) === join(releasesDir(home), version), await releaseInUse(home));
  check("the settings step never started", flow.state().steps.find((step) => step.id === "settings")?.state === "todo");
  flow.dispose();
} finally {
  supervisor?.kill();
  for (const socket of sockets) socket.destroy();
  server.close();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  catch (error) { console.warn(`left ${root}: ${error instanceof Error ? error.message : error}`); }
}

mkdirSync(out, { recursive: true });
const ok = checks.length > 0 && checks.every((item) => item.ok);
writeFileSync(join(out, "result.json"), `${JSON.stringify({ ok, version, platform: process.platform, arch: process.arch, checks }, null, 2)}\n`);
console.log(ok ? "desktop setup stop: passed" : "desktop setup stop: FAILED");
process.exit(ok ? 0 : 1);
