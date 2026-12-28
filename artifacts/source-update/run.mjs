// Fast checkout upgrade replay. See README.md for the failure inventory and the live service check.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

if (process.platform === "win32") throw Error("This replay uses POSIX service and desktop stand-ins.");
const out = resolve(process.argv[2] ?? "node_modules/.cache/source-update");
const root = mkdtempSync(join(process.env.PERRY_E2E_DIR ?? tmpdir(), "perry-source-update-"));
const home = join(root, "home"), bin = join(home, "node", "bin");
const remote = join(root, "local remote"), repo = join(root, "owner checkout");
const trace = join(home, "trace"), stopped = join(home, "service", "stopped");
const electron = join(repo, "pet", "node_modules", "electron");
const checks = [];
const env = {
  HOME: root, PERRY_HOME: home, PERRY_PORT: "7469", SHELL: "/usr/bin/false", PATH: bin + ":" + process.env.PATH,
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0",
  BUN_CONFIG_NO_INSTALL: "1", NEXT_TELEMETRY_DISABLED: "1",
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Source replay", "-c", "user.email=test@example.invalid", ...args],
  { cwd, env, encoding: "utf8", timeout: 20000 }).trim();
const file = (path, data, mode = 0o600) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data, { mode });
};
const shim = (name, body) => file(join(bin, name), "#!/bin/sh\n" + body + "\n", 0o700);
const events = () => readFileSync(trace, "utf8").trim().split("\n").filter(Boolean);

async function replay(name, expected, { args = ["update"], fail = "", message, script, exit = fail ? 1 : 0 } = {}) {
  file(trace, "");
  const run = spawnSync("bun", script ? ["-e", script] : ["scripts/perry.ts", ...args], {
    cwd: repo, env: { ...env, FAIL: fail }, encoding: "utf8", timeout: 30000,
  });
  // The pet receives its command in a detached process.
  if (expected.some(event => event.startsWith("--"))) {
    for (let i = 0; run.status === 0 && i < 100 && events().length < expected.length; i++) await delay(20);
  }
  const log = run.stdout + run.stderr;
  const actual = events();
  checks.push({ name, exit: run.status, events: actual });
  assert.ifError(run.error);
  assert.equal(run.status, exit, name + "\n" + log);
  if (message) assert.match(log, message, name + "\n" + log);
  assert.deepEqual(actual, expected, name);
  assert.equal(readFileSync(stopped, "utf8"), "1\nquit\n");
  assert.equal(readFileSync(join(repo, ".env.local"), "utf8"), "DASHBOARD_KEY=fixture\n");
  assert.equal(git(repo, "rev-parse", "HEAD"), git(remote, "rev-parse", "HEAD"));
  console.log("ok", name);
}

let passed = false;
try {
  mkdirSync(bin, { recursive: true });
  for (const manager of ["systemctl", "launchctl"]) shim(manager, 'case "$*" in *"show "*|print*) exit 1;; esac\necho unexpected-service-change >> "$PERRY_HOME/trace"\nexit 1');
  // Keep the Git pull and CLI real. Stand in for the slow package installs,
  // Next build and GUI, recording exactly how often each one ran.
  shim("pnpm", 'case "$*" in\n  "install --dir pet --frozen-lockfile") step=pet;;\n  "install --frozen-lockfile") step=packages;;\n  *) exit 2;;\nesac\necho "$step" >> "$PERRY_HOME/trace"\ntest "$FAIL" != "$step"');
  shim("fixture-pet", 'shift\necho "$*" >> "$PERRY_HOME/trace"');
  file(join(bin, "not-executable"), "#!/bin/sh\nexit 1\n");
  if (process.platform === "darwin") {
    // The disposable home cannot create an Applications entry. Keep the
    // hand-off to macOS local too, including a failed open command.
    file(join(root, "Applications"), "");
    file(join(bin, "Fixture.app/Contents/MacOS/Electron"), "");
    shim("open", 'echo open >> "$PERRY_HOME/trace"\nexit 1');
  }
  file(stopped, "1\nquit\n");
  git(root, "init", "-q", "-b", "main", remote);
  // Only tracked source files. No settings, credentials or local modules.
  for (const path of git(process.cwd(), "ls-files", "-z", "scripts", "pet", "runner", "convex/lib", "package.json").split("\0").filter(Boolean)) {
    if (!/\.(?:js|mjs|ts|json)$/.test(path)) continue;
    mkdirSync(dirname(join(remote, path)), { recursive: true });
    copyFileSync(path, join(remote, path));
  }
  git(remote, "add", ".");
  git(remote, "commit", "-qm", "initial checkout");
  git(root, "clone", "-q", remote, repo);
  file(join(repo, ".env.local"), "DASHBOARD_KEY=fixture\n");
  for (const name of ["ora", "zod"]) {
    mkdirSync(join(repo, "node_modules"), { recursive: true });
    symlinkSync(resolve("node_modules", name), join(repo, "node_modules", name), "dir");
  }
  file(join(repo, "node_modules/next/dist/bin/next"), `
    process.getBuiltinModule("fs").appendFileSync(process.env.PERRY_HOME + "/trace", process.argv[2] + "\\n");
    if (process.env.FAIL === "build") process.exit(1);
  `);
  file(join(electron, "index.js"), `
    const { FAIL, PERRY_HOME } = process.env;
    const name = FAIL === "launch" ? "not-executable" : FAIL === "open" ? "Fixture.app/Contents/MacOS/Electron" : "fixture-pet";
    module.exports = FAIL === "electron" ? "" : PERRY_HOME + "/node/bin/" + name;
  `);
  // The installed CLI still calls refresh in process on the first upgrade.
  // Cache release.js before pulling a server that needs a new export from it.
  appendFileSync(join(remote, "pet/desktop/release.js"), "\nexport const newServerApi = true;\n");
  appendFileSync(join(remote, "pet/desktop/server.js"), '\nimport { newServerApi } from "./release.js";\nif (!newServerApi) throw Error("stale server module");\n');
  git(remote, "commit", "-qam", "new desktop server API");
  await replay("the previous updater can refresh on the first upgrade", ["pet", "--quit --restart"], {
    script: [
      'import "./pet/desktop/release.js";',
      'import { execFileSync } from "node:child_process";',
      'const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();',
      'const from = git("rev-parse", "HEAD");',
      'git("pull", "--ff-only");',
      'const pet = await import("./scripts/pet.ts");',
      'await pet.refresh({ restart: pet.changedSince(from) });',
    ].join("\n"),
  });
  // Only the new revision exports this name. Importing the new pet from the
  // old CLI's module graph fails even though the new files are all on disk.
  appendFileSync(join(remote, "pet/desktop/release.js"), "\nexport const newDesktopApi = true;\n");
  appendFileSync(join(remote, "scripts/pet.ts"), '\nimport { newDesktopApi } from "../pet/desktop/release.js";\nif (!newDesktopApi) throw Error("stale desktop module");\n');
  git(remote, "commit", "-qam", "new desktop API");
  const built = ["packages", "build"];
  await replay("upgraded pet restarts once", [...built, "pet", "--quit --restart"]);
  await replay("unchanged pet only reloads", [...built, "pet", "--reload"]);
  git(repo, "remote", "set-url", "origin", join(root, "missing"));
  await replay("a failed pull stops before install", [], { fail: "pull", message: /git pull failed/i });
  git(repo, "remote", "set-url", "origin", remote);
  await replay("a failed root install stops before the build", ["packages"], { fail: "packages", message: /pnpm install failed/i });
  await replay("a failed build never refreshes", built, { fail: "build", message: /dashboard build failed/i });
  for (const fail of ["pet", "electron", "launch"]) {
    await replay("desktop failure after a successful build: " + fail, [...built, "pet"], { fail, message: /perry pet refresh/i });
  }
  // The app uses the exit status to bring Perry back, and the final line as
  // the notification. A pet warning must not strand the updated dashboard.
  const app = `
    import { runPerry } from "./pet/desktop/server.js";
    const result = await runPerry({ repo: process.cwd(), home: process.env.PERRY_HOME, args: ["update", "--from-app"], lines: 12 });
    console.log(result.output.split("\\n").at(-1));
    process.exitCode = result.ok ? 0 : 1;
  `;
  await replay("the app distinguishes a pet warning from a failed update", [...built, "pet"], {
    script: app, fail: "pet", exit: 0, message: /^Perry updated, but the desktop pet could not refresh\.\s*$/,
  });
  await replay("the app still reports a failed build", built, { script: app, fail: "build", message: /dashboard build failed/i });
  if (process.platform === "darwin") {
    await replay("a failed macOS hand-off is reported", ["pet", "open"], { args: ["pet", "refresh"], fail: "open", message: /macOS could not open/ });
  }
  await replay("retry only the pet", ["pet", "--quit --restart"], { args: ["pet", "refresh"] });
  await replay("reject a revision that could be a Git flag", [], { args: ["pet", "refresh", "--help"], fail: "usage", message: /perry pet refresh/i });
  rmSync(electron, { recursive: true });
  appendFileSync(join(repo, "scripts/pet.ts"), '\nthrow Error("an uninstalled pet should never load");\n');
  await replay("no pet stays uninstalled", built);
  assert.ok(!existsSync(electron));
  passed = true;
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "result.json"), JSON.stringify({ passed, checks, cleaned: !existsSync(root) }, null, 2) + "\n");
}
