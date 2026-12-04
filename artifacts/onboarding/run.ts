/**
 * First run on a computer that has nothing, end to end: see README.md.
 *   TMPDIR=<a folder on disk> bun artifacts/onboarding/run.ts <outDir>
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { FAKE_AGENT, REPO, redact, sleep } from "../engine-acp/harness";
import { desktopApps, freePort, openRoom, type DesktopApp } from "../desktop-app/room";

const outDir = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("usage: bun artifacts/onboarding/run.ts <outDir>");
if (process.platform !== "linux") throw new Error("This check is Linux only (see README.md).");
mkdirSync(outDir, { recursive: true });

const checks: Record<string, boolean> = {};
const notes: Record<string, unknown> = {};
const check = (name: string, ok: boolean, note?: unknown) => {
  checks[name] = ok;
  if (note !== undefined) notes[name] = note;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || note === undefined ? "" : `: ${typeof note === "string" ? note : JSON.stringify(note).slice(0, 400)}`}`);
};
async function until(test: () => boolean | Promise<boolean>, what: string, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  let last: unknown;
  while (Date.now() < end) {
    // A page script sent while the window navigates can go unanswered: each try gets 20 seconds.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("no answer in 20s")), 20_000); });
    try { if (await Promise.race([test(), late])) return; } catch (error) { last = error; } finally { clearTimeout(timer); }
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${String((last as Error)?.message ?? last).slice(0, 200)})` : ""}`);
}

// --- This computer's own tools, to stand in for the downloads (read before the room takes HOME) -----

const which = (name: string) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const own = {
  node: realpathSync(which("node")),
  bun: process.execPath,
  pnpm: realpathSync(which("pnpm")),
  store: dirname(spawnSync("pnpm", ["store", "path"], { cwd: REPO, encoding: "utf8" }).stdout.trim()),
};
const versionOf = (program: string) => spawnSync(program, ["--version"], { encoding: "utf8" }).stdout.trim().replace(/^v/, "");
const versions = { node: versionOf(own.node), bun: versionOf(own.bun), pnpm: versionOf(own.pnpm) };
const npmDir = join(dirname(dirname(own.node)), "lib", "node_modules", "npm");
if (!existsSync(join(npmDir, "bin", "npm-cli.js"))) throw new Error(`No npm beside ${own.node}`);
if (!/^10\./.test(versions.pnpm)) throw new Error(`Perry's lockfile is pnpm 10's; this computer's pnpm is ${versions.pnpm}.`);

const desktopRoom = await openRoom();
const { room, dirs } = desktopRoom;
const HOME = dirs.home;
const PERRY = join(HOME, ".perry");
const fixtures = join(room, "fixtures");
mkdirSync(fixtures, { recursive: true });
const tar = (args: string[], cwd = fixtures) => {
  const ran = spawnSync("tar", args, { cwd, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`tar ${args.join(" ")}: ${ran.stderr}`);
};
const digest = (file: string, algorithm: "sha256" | "sha512" | "sha1", encoding: "hex" | "base64") => createHash(algorithm).update(readFileSync(file)).digest(encoding);

// Node.js as nodejs.org ships it: node-v<version>-linux-x64/{bin/node, bin/npm -> ../lib/node_modules/npm/bin/npm-cli.js}.
const nodeName = `node-v${versions.node}-linux-x64`;
mkdirSync(join(fixtures, "node", nodeName, "bin"), { recursive: true });
copyFileSync(own.node, join(fixtures, "node", nodeName, "bin", "node"));
chmodSync(join(fixtures, "node", nodeName, "bin", "node"), 0o755);
cpSync(npmDir, join(fixtures, "node", nodeName, "lib", "node_modules", "npm"), { recursive: true, dereference: true });
symlinkSync("../lib/node_modules/npm/bin/npm-cli.js", join(fixtures, "node", nodeName, "bin", "npm"));
symlinkSync("../lib/node_modules/npm/bin/npx-cli.js", join(fixtures, "node", nodeName, "bin", "npx"));
tar(["-czf", "node.tar.gz", "-C", join(fixtures, "node"), nodeName]);
// Bun and pnpm as their npm packages for this system: package/bin/bun, package/pnpm.
mkdirSync(join(fixtures, "bun", "package", "bin"), { recursive: true });
copyFileSync(own.bun, join(fixtures, "bun", "package", "bin", "bun"));
chmodSync(join(fixtures, "bun", "package", "bin", "bun"), 0o755);
tar(["-czf", "bun.tgz", "-C", join(fixtures, "bun"), "package"]);
mkdirSync(join(fixtures, "pnpm", "package"), { recursive: true });
copyFileSync(own.pnpm, join(fixtures, "pnpm", "package", "pnpm"));
chmodSync(join(fixtures, "pnpm", "package", "pnpm"), 0o755);
tar(["-czf", "pnpm.tgz", "-C", join(fixtures, "pnpm"), "package"]);
// Perry's source as GitHub's archive of a commit has it, from this checkout as it is (changes not committed included).
const listed = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: REPO, encoding: "utf8" }).stdout.split("\0").filter((name) => name && existsSync(join(REPO, name)));
writeFileSync(join(fixtures, "files.txt"), `${listed.join("\0")}\0`);
tar(["-czf", join(fixtures, "perry.tar.gz"), "--null", "-T", join(fixtures, "files.txt"), "--transform", "s,^,perry-e2e/,"], REPO);
// Grok Build's npm package, its `grok` the fake agent run by the Bun Perry downloaded.
const fakeAgentHome = join(room, "fake-grok");
mkdirSync(join(fixtures, "grok", "package", "bin"), { recursive: true });
writeFileSync(join(fixtures, "grok", "package", "package.json"), JSON.stringify({ name: "@xai-official/grok", version: "1.0.42", bin: { grok: "bin/grok" } }));
writeFileSync(join(fixtures, "grok", "package", "bin", "grok"), `#!/bin/sh\nFAKE_ACP_HOME="${fakeAgentHome}" exec "${join(PERRY, "runtime", "bun", "bin", "bun")}" "${FAKE_AGENT}" --profile grok "$@"\n`, { mode: 0o755 });
tar(["-czf", "grok.tgz", "-C", join(fixtures, "grok"), "package"]);

// --- The downloads, and npm's registry, from a server of its own --------------------------------

const served: string[] = [];
const files: Record<string, string> = { "/node.tar.gz": "node.tar.gz", "/bun.tgz": "bun.tgz", "/pnpm.tgz": "pnpm.tgz", "/perry.tar.gz": "perry.tar.gz", "/registry/grok.tgz": "grok.tgz" };
const PORTS = { files: await freePort(), perry: await freePort() };
const FILES = `http://127.0.0.1:${PORTS.files}`;
const grokTgz = join(fixtures, "grok.tgz");
const packument = {
  name: "@xai-official/grok", "dist-tags": { latest: "1.0.42" },
  versions: { "1.0.42": { name: "@xai-official/grok", version: "1.0.42", bin: { grok: "bin/grok" }, dist: { tarball: `${FILES}/registry/grok.tgz`, integrity: `sha512-${digest(grokTgz, "sha512", "base64")}`, shasum: digest(grokTgz, "sha1", "hex") } } },
};
const server = createServer((request, response) => {
  const path = decodeURIComponent((request.url ?? "/").split("?")[0]);
  served.push(path);
  if (files[path]) {
    const file = join(fixtures, files[path]);
    response.writeHead(200, { "content-type": "application/octet-stream", "content-length": statSync(file).size });
    response.end(readFileSync(file));
    return;
  }
  if (path === "/registry/@xai-official/grok") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(packument));
    return;
  }
  response.writeHead(404, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: "Not found" }));
}).listen(PORTS.files, "127.0.0.1");

const manifestFile = join(room, "manifest.json");
const writeManifest = (bunChecksum: string) => writeFileSync(manifestFile, JSON.stringify({
  node: { version: versions.node, files: { "linux-x64": { url: `${FILES}/node.tar.gz`, sha256: digest(join(fixtures, "node.tar.gz"), "sha256", "hex") } } },
  bun: { version: versions.bun, files: { "linux-x64": { url: `${FILES}/bun.tgz`, sha512: bunChecksum } } },
  pnpm: { version: versions.pnpm, files: { "linux-x64": { url: `${FILES}/pnpm.tgz`, sha512: digest(join(fixtures, "pnpm.tgz"), "sha512", "base64") } } },
  source: { ref: "e2e", url: `${FILES}/perry.tar.gz`, sha256: digest(join(fixtures, "perry.tar.gz"), "sha256", "hex") },
}, null, 2));
// The first run gets Bun with the wrong checksum: setup must refuse it, say so, and go on from there after Try again.
writeManifest(createHash("sha512").update("not bun").digest("base64"));

// --- A computer with nothing on it: no Node, Bun, pnpm, git or engine on PATH -----------------------

const BLOCKED = new Set(["node", "nodejs", "npm", "npx", "pnpm", "pnpx", "bun", "bunx", "corepack", "yarn", "deno", "git", "codex", "claude", "grok", "opencode", "cursor-agent", "brew"]);
const bare = join(room, "bare-bin");
mkdirSync(bare);
const linked = new Set<string>();
for (const dir of ["/usr/bin", "/bin"]) {
  for (const name of readdirSync(dir)) {
    if (BLOCKED.has(name) || linked.has(name)) continue;
    linked.add(name);
    symlinkSync(join(dir, name), join(bare, name));
  }
}
// What stands in for systemd's user manager: no session one in here (shims.py). Python is the system's own.
const shims = join(room, "shims");
mkdirSync(shims);
for (const name of ["systemctl", "journalctl"]) symlinkSync(join(REPO, "artifacts", "onboarding", "shims.py"), join(shims, name));
const PATH = `${shims}:${bare}`;
const missing = ["node", "npm", "pnpm", "bun", "git", "grok"].filter((name) => spawnSync("sh", ["-c", `command -v ${name}`], { env: { PATH } }).status === 0);
check("cleanMachine", missing.length === 0, missing.length ? { found: missing } : { blocked: [...BLOCKED] });
// pnpm takes Perry's packages from this computer's store (nothing big from the network); npm's registry is the one above.
writeFileSync(join(HOME, ".npmrc"), `store-dir=${own.store}\nprefer-offline=true\n`);

// --- The desktop app, as installed: its own folder, nowhere near a Perry checkout -------------------

const appRoot = join(room, "Perry");
mkdirSync(appRoot);
// PERRY_E2E_PET: another build of the app's folder to try (main's, to see this fail there), with this checkout's packages.
const PET = resolve(process.env.PERRY_E2E_PET ?? join(REPO, "pet"));
cpSync(PET, join(appRoot, "pet"), { recursive: true, filter: (source) => !/[/\\](node_modules|installer)([/\\]|$)/.test(source.slice(PET.length)) });
symlinkSync(join(REPO, "pet", "node_modules"), join(appRoot, "pet", "node_modules"));

const BASE = `http://127.0.0.1:${PORTS.perry}`;
const apps = desktopApps(desktopRoom, { BASE, home: PERRY, until }, outDir);
const env = { PATH, PERRY_SETUP_MANIFEST: manifestFile, PERRY_NPM_REGISTRY: `${FILES}/registry`, FAKE_ACP_LOGIN_MS: "2000" };
const timeline: Array<{ at: number; step: string; state: string; detail: string }> = [];
const started = Date.now();
const texts: string[] = [];
let app: DesktopApp | null = null;

const shim = (...args: string[]) => spawnSync(join(shims, "systemctl"), ["--user", ...args], { env: { ...process.env, PATH }, encoding: "utf8" });

try {
  app = await apps.launch([], env, join(appRoot, "pet"));
  const text = () => app!.page<string>("document.body.innerText");
  // A screenshot is for the reader, not a check: the compositor under Xvfb sometimes can't make one (UnknownVizError).
  const shot = async (name: string) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await app!.shot(name); } catch (error) { notes[`shot ${name}`] = String((error as Error)?.message ?? error); await sleep(1000); }
    }
  };
  type Setup = { steps: Array<{ id: string; label: string; state: string; detail: string }>; running: boolean; done: boolean; error: { message: string; details?: string } | null; blocked: unknown };
  const setup = () => app!.main<Setup | null>("return d.setup();");

  // 1. The first screen offers to set Perry up here, beside pairing with one elsewhere.
  await until(async () => (await text()).includes("Pair with your Perry"), "the first screen", 60);
  const first = await text();
  texts.push(first);
  await shot("01-first-screen.png");
  check("firstScreenOffersSetup", first.includes("Set up Perry on this computer") && first.includes("Pair with your Perry"), redact(first).slice(0, 600));
  if (!checks.firstScreenOffersSetup) throw new Error("no setup on the first screen");

  // 2. Set up: the checklist runs; Bun's download doesn't match its checksum, which stops it with words and Try again.
  const watch = async (until_: (state: Setup) => boolean, what: string, seconds: number) => {
    let shotAt = 0;
    let last: Setup | null = null;
    await until(async () => {
      // Set up, the app lets its checklist go and opens the dashboard (index.js, setUp): the last one seen, finished.
      const state = await setup() ?? (last && { ...last, running: false, done: true, error: null, steps: last.steps.map((step) => ({ ...step, state: "done" })) });
      if (!state) return false;
      last = state;
      // Each step's every state, once, with what it said then.
      for (const step of state.steps) {
        if (timeline.some((row) => row.step === step.id && row.state === step.state)) continue;
        timeline.push({ at: Math.round((Date.now() - started) / 1000), step: step.id, state: step.state, detail: redact(step.detail.replaceAll(HOME, "~")) });
      }
      const running = state.steps.find((step) => step.state === "running");
      if (running && Date.now() - shotAt > 20_000) {
        shotAt = Date.now();
        await shot(`02-setup-${running.id}.png`);
        texts.push(await text().catch(() => ""));
      }
      return until_(state);
    }, what, seconds);
    return last!;
  };
  await app.page<boolean>(`document.getElementById("set-up").click(), true`);
  const refused = await watch((state) => !state.running && Boolean(state.error), "the bad checksum to stop setup", 120);
  await shot("03-checksum-refused.png");
  const refusedText = await text();
  texts.push(refusedText);
  check("badChecksumRefused", refused.steps[0].state === "failed" && /checksum/.test(refused.error?.message ?? "") && refusedText.includes("Try again")
    && !existsSync(join(PERRY, "runtime", "bun")) && existsSync(join(PERRY, "runtime", "node", ".install-complete.json")), { error: refused.error?.message, steps: refused.steps.map((step) => `${step.id}:${step.state}`) });

  // 3. Try again, with the right checksum: everything from Node.js to Perry running in the background.
  writeManifest(digest(join(fixtures, "bun.tgz"), "sha512", "base64"));
  await app.page<boolean>(`document.getElementById("setup-retry").click(), true`);
  const finished = await watch((state) => !state.running && (state.done || Boolean(state.error)), "setup to finish", 30 * 60);
  if (!finished.done) {
    await shot("04-setup-stopped.png");
    check("setupFinished", false, { error: finished.error, steps: finished.steps });
    throw new Error("setup stopped");
  }
  check("setupFinished", finished.steps.every((step) => step.state === "done"), finished.steps.map((step) => `${step.id}: ${step.detail.replaceAll(HOME, "~")}`));
  const record = (tool: string) => { try { return JSON.parse(readFileSync(join(PERRY, "runtime", tool, ".install-complete.json"), "utf8")).version; } catch { return null; } };
  const downloads = (path: string) => served.filter((item) => item === path).length;
  check("toolsInPerrysFolder", record("node") === versions.node && record("bun") === versions.bun && record("pnpm") === versions.pnpm
    && downloads("/node.tar.gz") === 1 && downloads("/bun.tgz") === 2 && downloads("/pnpm.tgz") === 1 && downloads("/perry.tar.gz") === 1,
    { versions: { node: record("node"), bun: record("bun"), pnpm: record("pnpm") }, downloads: Object.fromEntries(Object.keys(files).map((path) => [path, downloads(path)])) });
  const unit = readFileSync(join(dirs.config, "systemd", "user", "perry-runner.service"), "utf8");
  const launcher = readFileSync(join(PERRY, "bin", "perry"), "utf8");
  check("perryRunsInTheBackground", unit.includes(join(PERRY, "runtime", "bun", "bin", "bun")) && unit.includes(join(PERRY, "app")) && launcher.includes(join(PERRY, "runtime", "node", "bin"))
    && (await fetch(`${BASE}/api/backend/http/health`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.json(), () => null))?.ok === true, { unitExecStart: unit.split("\n").find((line) => line.startsWith("ExecStart="))?.replaceAll(HOME, "~") });

  // 4. The app finds Perry by himself and opens the dashboard, signed in, on its first page.
  await until(() => app!.signedIn(BASE), "the dashboard, signed in", 180);
  await until(async () => (await text()).includes("Choose the engine Perry uses"), "the dashboard's first page", 120);
  await until(async () => (await text()).includes("Grok Build"), "the engines this computer has", 120);
  await shot("05-dashboard-first-page.png");
  const welcome = await text();
  texts.push(welcome);
  check("dashboardOpensOnItsFirstPage", welcome.includes("Start with something useful"), redact(welcome).slice(0, 400));

  // 5. Grok Build: not on this computer, installed with a button into Perry's folder, signed in with a button.
  await app.page<boolean>(`(document.querySelector('[role="radio"][aria-label="Grok Build"]') ?? document.querySelector('[aria-label="Grok Build"]')).click(), true`);
  const button = (label: string) => `[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === ${JSON.stringify(label)})`;
  await until(async () => app!.page<boolean>(`Boolean(${button("Install Grok Build")})`), "the Install button", 60);
  await shot("06-install-button.png");
  texts.push(await text());
  await app.page<boolean>(`${button("Install Grok Build")}.click(), true`);
  await until(async () => app!.page<boolean>(`Boolean(${button("Sign in with Grok")})`), "Grok Build installed", 300);
  await shot("07-installed.png");
  const grokBin = join(PERRY, "engines", "grok", "node_modules", ".bin", "grok");
  check("engineInstalledInPerrysFolder", existsSync(grokBin) && served.includes("/registry/grok.tgz") && (await text()).includes("Installed Grok Build"), { grok: existsSync(grokBin) ? grokBin.replace(HOME, "~") : null });
  await app.page<boolean>(`${button("Sign in with Grok")}.click(), true`);
  await until(async () => (await text()).includes("FAKE-1234"), "the sign-in code", 60);
  await shot("08-sign-in-code.png");
  texts.push(await text());
  await until(async () => app!.page<boolean>(`(() => { const b = ${button("Start chatting")}; return Boolean(b && !b.disabled); })()`), "Grok Build signed in", 120);
  check("signedInFromTheApp", existsSync(join(fakeAgentHome, "grok-signed-in")));

  // 6. The first chat.
  await app.page<boolean>(`${button("Start chatting")}.click(), true`);
  await until(async () => app!.page<boolean>(`Boolean(document.getElementById("composer"))`), "the composer", 60);
  await app.main(`
    const w = d.window(); const dbg = w.webContents.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    await w.webContents.executeJavaScript('document.getElementById("composer").focus()');
    await dbg.sendCommand("Input.insertText", { text: "Hello Perry, first chat" });
    await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\\r" });
    await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    dbg.detach();
    return true;`);
  await until(async () => (await text()).includes("Fake grok reply to: Hello Perry, first chat"), "the first reply", 180);
  await shot("09-first-chat.png");
  check("firstChatAnswered", true);

  // Nothing on the way asked for a terminal or a command.
  const seen = texts.join("\n");
  const terminalWords = ["terminal", "npm install", "curl ", "pnpm ", "perry setup", "perry start"].filter((word) => seen.toLowerCase().includes(word));
  check("noTerminalOnTheWay", terminalWords.length === 0, terminalWords.length ? { found: terminalWords } : undefined);
} catch (error) {
  checks.completed = false;
  notes.error = redact(String((error as Error)?.stack ?? error).replaceAll(HOME, "~"));
  console.error(error);
  await app?.shot("zz-failure.png").catch(() => undefined);
} finally {
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify({
    ok: Object.values(checks).every(Boolean) && checks.firstChatAnswered === true,
    seconds: Math.round((Date.now() - started) / 1000),
    checks, notes, timeline,
    downloads: served.filter((path) => path !== "/registry/@xai-official/grok"),
    versions,
  }, null, 2)}\n`);
  const serviceLog = join(dirs.run, "fake-systemd", "perry-runner.service.log");
  if (existsSync(serviceLog)) writeFileSync(join(outDir, "perry.log"), redact(readFileSync(serviceLog, "utf8").replaceAll(HOME, "~")).slice(-200_000));
  writeFileSync(join(outDir, "app.log"), redact(apps.output().replaceAll(HOME, "~")).slice(-100_000));
  shim("stop", "perry-runner.service");
  await app?.quit().catch(() => app?.child.kill("SIGKILL"));
  server.close();
  rmSync(fixtures, { recursive: true, force: true });
}
const ok = Object.values(checks).every(Boolean) && checks.firstChatAnswered === true;
console.log(ok ? "\nall checks passed" : "\nSOME CHECKS FAILED");
process.exit(ok ? 0 : 1);
