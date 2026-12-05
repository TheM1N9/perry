/**
 * A release of Perry updated to newer ones (README.md): by `perry update`, from the dashboard, and by a desktop app
 * carrying a newer one, on Linux.
 *
 *   node artifacts/release-update/run.mjs <release-dir> <output-dir>
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { carriedNewer, currentDir, releaseInUse, releasesDir, releaseVersion } from "../../pet/desktop/release.js";
import { setupFlow } from "../../pet/desktop/setup.js";
import { compareVersions, isVersion } from "../../pet/desktop/version.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const [releaseArg, outArg] = process.argv.slice(2);
if (!releaseArg || !outArg) throw new Error("Use: run.mjs <release-dir> <output-dir>");
if (process.platform !== "linux") throw new Error("Linux only: systemd's user manager is stood in for by ../onboarding/shims.py");
const release = resolve(releaseArg);
const out = resolve(outArg);
const version = releaseVersion(release);
if (!version || !isVersion(version)) throw new Error(`${release} is not a Perry release with a version that can be compared`);

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  return Boolean(ok);
};
const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** A port nothing listens on. */
const freePort = () => new Promise((done, fail) => {
  const server = createServer();
  server.once("error", fail);
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); });
});

/** The version after `v`: one more pre-release word, or the next patch for a stable one. */
function after(v) {
  if (v.includes("-")) return `${v}.1`;
  const [major, minor, patch] = v.split(".").map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "perry-release-update-")));
const home = join(root, ".perry");
const shims = join(root, "shims");
const stage = join(root, "stage");
const served = join(root, "served");
const port = await freePort();
const feedPort = await freePort();
const key = randomBytes(24).toString("hex");
// Never the owner's Perry: not his home, not his port.
if (home === join(homedir(), ".perry") || port === 7377 || feedPort === 7377) throw new Error("refusing to run against the owner's Perry");
const releases = `http://127.0.0.1:${feedPort}/r`;
const env = {
  ...process.env,
  HOME: root, PERRY_HOME: home, PERRY_PORT: String(port),
  XDG_RUNTIME_DIR: join(root, "run"), XDG_CONFIG_HOME: join(root, ".config"),
  PATH: `${shims}${delimiter}${process.env.PATH}`,
  NO_COLOR: "1", PERRY_TELEMETRY_DISABLED: "1",
};
// Never systemd's: a service manager's own variable would send a hand-over to systemd-run.
for (const name of ["ELECTRON_RUN_AS_NODE", "PERRY_HOST", "PERRY_ENV_FILE", "INVOCATION_ID", "JOURNAL_STREAM", "PERRY_RELEASES", "PERRY_CHANNEL"]) delete env[name];
const systemctl = (...args) => spawnSync(join(shims, "systemctl"), ["--user", ...args], { env, encoding: "utf8" });
const unit = join(root, ".config", "systemd", "user", "perry-runner.service");
/**
 * The perry command, as a terminal runs it. Never spawnSync: the release feed is served from this process, which must
 * go on answering while the command runs.
 */
const perry = (...args) => new Promise((done) => {
  const child = spawn(join(home, "bin", "perry"), args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 10 * 60_000);
  child.on("close", (status) => { clearTimeout(timer); done({ status, stdout, stderr }); });
  child.on("error", (error) => { clearTimeout(timer); done({ status: null, stdout, stderr: String(error) }); });
});
let feed = null;
let flow = null;
let serviceLog = "";
let updateLog = "";

/** The release for `v`, as a folder named perry: hard links to `release`, with only its version changed. */
function staged(v) {
  const dir = join(stage, v, "perry");
  if (existsSync(dir)) return dir;
  mkdirSync(dirname(dir), { recursive: true });
  const copied = spawnSync("cp", ["-al", release, dir], { encoding: "utf8" });
  if (copied.status !== 0) throw new Error(`cp -al failed: ${copied.stderr}`);
  const file = join(dir, "perry-artifact.json");
  const artifact = JSON.parse(readFileSync(file, "utf8"));
  // A new file, not the linked one: the release it came from keeps its own.
  unlinkSync(file);
  writeFileSync(file, `${JSON.stringify({ ...artifact, version: v }, null, 2)}\n`);
  return dir;
}

/** The channel's files for release `v`, as desktop.yml publishes them; `corrupt` serves an archive its checksum doesn't match. */
function publish(v, { corrupt = false } = {}) {
  rmSync(served, { recursive: true, force: true });
  mkdirSync(served, { recursive: true });
  const archive = join(served, "perry-linux-x64.tar.gz");
  const packed = spawnSync("tar", ["-czf", archive, "-C", dirname(staged(v)), "perry"], { encoding: "utf8" });
  if (packed.status !== 0) throw new Error(`tar failed: ${packed.stderr}`);
  const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
  writeFileSync(join(served, "SHA256SUMS"), `${corrupt ? "0".repeat(64) : sum}  perry-linux-x64.tar.gz\n`);
  writeFileSync(join(served, "release.json"), `${JSON.stringify({ version: v, commit: "test", channel: "nightly" })}\n`);
}

/** The settings, key by key. */
const settings = () => Object.fromEntries(read(join(home, "settings.env")).split("\n").filter((line) => /^[A-Z_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
/** The program `perry run` runs on, links resolved: a release's own Node, in its own folder. */
function supervisorProgram() {
  const pid = Number(read(join(home, "perry.pid")).trim().split(/\s+/)[0]);
  try { return pid ? realpathSync(`/proc/${pid}/exe`) : ""; } catch { return ""; }
}
async function health() {
  return fetch(`http://127.0.0.1:${port}/api/backend/http/health`, { signal: AbortSignal.timeout(5000) }).then((response) => response.json(), () => null);
}
/** A backend function, as the perry command calls it, with the dashboard key. */
async function admin(path, args = {}) {
  return fetch(`http://127.0.0.1:${port}/api/backend/admin`, {
    method: "POST", headers: { "content-type": "application/json", "x-perry-key": key },
    body: JSON.stringify({ path, args }), signal: AbortSignal.timeout(120_000),
  }).then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }), (error) => ({ status: 0, body: String(error) }));
}

/** That Perry runs on release `v`, his settings and data as they were: after each update. */
async function onRelease(v, before, label) {
  const target = join(releasesDir(home), v);
  check(`${label}: current is Perry ${v}`, (await releaseInUse(home)) === target, await releaseInUse(home));
  check(`${label}: perry run runs on Perry ${v}'s Node`, supervisorProgram().startsWith(`${target}/`), supervisorProgram());
  const up = await health();
  check(`${label}: Perry answers on his port`, up?.service === "perry", JSON.stringify(up));
  const ran = await admin("installation:status");
  check(`${label}: the dashboard key still works`, ran.status === 200 && !ran.body?.error, `${ran.status} ${JSON.stringify(ran.body).slice(0, 200)}`);
  const now = settings();
  check(`${label}: settings kept`, Object.entries(before).every(([name, value]) => now[name] === value), Object.keys(before).filter((name) => now[name] !== before[name]).join(", ") || "all kept");
  const written = read(unit);
  check(`${label}: the service runs runtime/current`, written.includes(currentDir(home)) && !written.includes(releasesDir(home)), written.split("\n").find((line) => line.startsWith("ExecStart=")) ?? "");
  check(`${label}: the owner's file is untouched`, read(join(home, "files", "keep.txt")) === "the owner's\n");
  const runner = JSON.parse(read(join(home, "runner.json")) || "{}");
  check(`${label}: the runner works in the release in use, by its link`, runner.dir === currentDir(home), runner.dir);
}

const listed = () => readdirSync(releasesDir(home)).sort();
const leftovers = () => readdirSync(join(home, "runtime")).filter((name) => name.startsWith(".update-"));

try {
  mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true });
  mkdirSync(shims);
  for (const name of ["systemctl", "journalctl"]) symlinkSync(join(HERE, "..", "onboarding", "shims.py"), join(shims, name));
  feed = createHttpServer((request, response) => {
    const name = /^\/r\/(?:download\/nightly|latest\/download)\/([\w.-]+)$/.exec(new URL(request.url, "http://x").pathname)?.[1];
    const file = name ? join(served, name) : null;
    if (!file || !existsSync(file)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-length": statSync(file).size });
    createReadStream(file).pipe(response);
  });
  await new Promise((done) => feed.listen(feedPort, "127.0.0.1", done));

  const versions = { old: "0.0.1-nightly.1", now: version, next: after(version), carried: after(after(version)) };
  if (compareVersions(versions.old, versions.now) !== -1) throw new Error(`${version} is too old to test updating to`);

  // An owner's Perry, set up by an app that carries none (one run from a checkout): it downloads the channel's newest,
  // the older release, his port and the test's release feed in his settings.
  mkdirSync(join(home, "files"), { recursive: true });
  writeFileSync(join(home, "files", "keep.txt"), "the owner's\n");
  writeFileSync(join(home, "settings.env"), `# Perry's settings\nDASHBOARD_KEY=${key}\nPERRY_HOST=127.0.0.1\nPERRY_PORT=${port}\nPERRY_RELEASES=${releases}\n`, { mode: 0o600 });
  flow = setupFlow({ fetch, home, bundled: null, execPath: process.execPath, env: { ...env, PERRY_RELEASES: releases }, onChange: () => {}, onError: (message, cause) => console.error(message, cause) });
  // 0. A download that doesn't match its checksum stops the app's setup, with words and Try again, and leaves nothing.
  publish(versions.old, { corrupt: true });
  const stopped = await flow.run();
  const said = flow.state();
  check("the app's setup refuses a download that doesn't match", !stopped && said.steps[0].state === "failed" && /didn't check out/.test(said.error?.message ?? "") && /checksum/.test(said.error?.details ?? "") && said.error?.retry !== false,
    `${said.error?.message ?? "no error"} | ${said.error?.details ?? ""}`);
  check("the app's setup left nothing behind", !existsSync(releasesDir(home)) || listed().length === 0, existsSync(releasesDir(home)) ? listed().join(", ") : "");
  check("nor anything half-downloaded", leftovers().length === 0 && !existsSync(currentDir(home)), leftovers().join(", "));
  publish(versions.old);
  const setUp = await flow.run();
  check(`set up on Perry ${versions.old}, downloaded`, setUp && flow.state().steps[0].label === "Download Perry", flow.state().error ? `${flow.state().error.message}\n${flow.state().error.details ?? ""}` : flow.state().steps[0].detail);
  flow.dispose();
  flow = null;
  if (!setUp) throw new Error("setup failed");
  const kept = settings();
  check("his settings hold the port and the release feed", kept.PERRY_PORT === String(port) && kept.PERRY_RELEASES === releases && kept.DASHBOARD_KEY === key, Object.keys(kept).join(", "));
  // The first systemctl on the service's PATH is the stand-in, so nothing Perry runs from it reaches the real one.
  const unitPath = /^Environment="?PATH=([^"\n]*)/m.exec(read(unit))?.[1] ?? "";
  const first = unitPath.split(":").find((dir) => existsSync(join(dir, "systemctl")));
  if (!check("the service finds the stand-in systemctl first", first === shims, `${first}: ${unitPath.slice(0, 200)}`)) throw new Error("the service would reach the real systemctl");
  await onRelease(versions.old, kept, "set up");

  // 1. A download that doesn't match its checksum changes nothing.
  publish(versions.now, { corrupt: true });
  const refused = await perry("update");
  check("perry update refuses a download that doesn't match", refused.status !== 0 && /checksum/i.test(refused.stdout + refused.stderr), (refused.stdout + refused.stderr).trim().split("\n").slice(-3).join(" | "));
  check("nothing changed: still the release in use", (await releaseInUse(home)) === join(releasesDir(home), versions.old) && listed().join(",") === versions.old, listed().join(", "));
  check("nothing left half-downloaded", leftovers().length === 0, leftovers().join(", "));
  check("Perry still answers", (await health())?.service === "perry");

  // 2. perry update, in a terminal.
  publish(versions.now);
  const started = Date.now();
  const updated = await perry("update");
  check(`perry update to Perry ${versions.now}`, updated.status === 0, `${Math.round((Date.now() - started) / 1000)}s: ${(updated.stdout + updated.stderr).trim().split("\n").slice(-4).join(" | ")}`);
  await onRelease(versions.now, kept, "perry update");
  check("the release before is kept", listed().join(",") === [versions.old, versions.now].sort().join(","), listed().join(", "));

  // 3. An older release is never gone back to.
  publish(versions.old);
  const latest = await perry("update");
  check("perry update keeps a newer release than the one published", latest.status === 0 && (await releaseInUse(home)) === join(releasesDir(home), versions.now), (latest.stdout + latest.stderr).trim().split("\n").slice(-2).join(" | "));

  // 4. From the dashboard: found, downloaded, installed, and how it went said.
  publish(versions.next);
  // A look already under way (the dashboard's own, as it started) is joined rather than repeated: looked at again until
  // this one is seen.
  let found = null;
  for (let tries = 0; tries < 10; tries++) {
    await admin("updates:check", { key });
    found = await admin("updates:status", { key });
    if (found.body?.value?.latest?.sha === versions.next) break;
    await wait(2000);
  }
  check(`the dashboard finds Perry ${versions.next}`, found.body?.value?.behind === 1 && found.body?.value?.latest?.sha === versions.next && found.body?.value?.supervised === true, JSON.stringify(found.body).slice(0, 300));
  const downloaded = await admin("updates:download", { key });
  check("the dashboard downloads it", downloaded.body?.value?.ready === true, JSON.stringify(downloaded.body).slice(0, 300));
  const asked = await admin("updates:update", { key, expectedSha: versions.next });
  check("the dashboard installs it", asked.status === 200 && !asked.body?.error, JSON.stringify(asked.body).slice(0, 300));
  const until = Date.now() + 5 * 60_000;
  let status = null;
  while (Date.now() < until) {
    await wait(3000);
    status = (await admin("updates:status", { key })).body?.value ?? null;
    if (status?.last && status.state === "idle" && (await releaseInUse(home)) === join(releasesDir(home), versions.next)) break;
  }
  check("the dashboard says it went", status?.last?.ok === true && status.last.to === versions.next, JSON.stringify(status?.last ?? status).slice(0, 400));
  await onRelease(versions.next, kept, "dashboard update");
  check("the release before is kept, the older one gone", listed().join(",") === [versions.now, versions.next].sort().join(","), listed().join(", "));

  // 5. The desktop app, updated, carrying a newer Perry: never onto an older one, onto the newer one.
  check("an app carrying an older Perry moves nothing", !carriedNewer(home, staged(versions.now)));
  check("an app carrying a newer Perry moves him", carriedNewer(home, staged(versions.carried)));
  flow = setupFlow({ fetch, home, bundled: staged(versions.carried), execPath: process.execPath, env, onChange: () => {}, onError: (message, cause) => console.error(message, cause) });
  const moved = await flow.run();
  check(`the app moves Perry onto ${versions.carried}`, moved && flow.state().moving === true, flow.state().error ? `${flow.state().error.message}\n${flow.state().error.details ?? ""}` : `moving: ${flow.state().moving}`);
  await onRelease(versions.carried, kept, "app update");
  check("no move is due any more", !carriedNewer(home, staged(versions.carried)));
} catch (error) {
  check("the run finishes", false, error instanceof Error ? error.stack : error);
} finally {
  flow?.dispose();
  serviceLog = read(join(env.XDG_RUNTIME_DIR, "fake-systemd", "perry-runner.service.log")).split("\n").slice(-120).join("\n");
  updateLog = read(join(home, "update.log")).split("\n").slice(-80).join("\n");
  systemctl("stop", "perry-runner.service");
  feed?.close();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  catch (error) { console.warn(`left ${root}: ${error instanceof Error ? error.message : error}`); }
}

mkdirSync(out, { recursive: true });
const passed = checks.length > 0 && checks.every((item) => item.ok);
writeFileSync(join(out, "result.json"), `${JSON.stringify({ ok: passed, version, release: basename(release), platform: process.platform, arch: process.arch, checks, serviceLog, updateLog }, null, 2)}\n`);
if (!passed) console.log(`The service's log:\n${serviceLog}\n\nupdate.log:\n${updateLog}`);
console.log(passed ? "release update: passed" : "release update: FAILED");
process.exit(passed ? 0 : 1);
