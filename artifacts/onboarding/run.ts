/**
 * First run on a computer that has nothing, end to end: see README.md.
 *   bun artifacts/onboarding/run.ts <outDir> <release-dir>
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { FAKE_AGENT, REPO, redact, sleep } from "../engine-acp/harness";
import { desktopApps, freePort, openRoom, type DesktopApp } from "../desktop-app/room";

const outDir = resolve(process.argv[2] ?? "");
const release = resolve(process.argv[3] ?? "");
if (!process.argv[2] || !process.argv[3]) throw new Error("usage: bun artifacts/onboarding/run.ts <outDir> <release-dir>");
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

// --- The release the app downloads: the perry command's for this computer, as the release workflow packs it ---------

if (basename(release) !== "perry" || !existsSync(join(release, "node", "bin", "node")) || !existsSync(join(release, "bin", "perry"))) {
  throw new Error(`${release} is not a release of the perry command for Linux (a folder named perry, with node/ and bin/perry)`);
}
const version: string = JSON.parse(readFileSync(join(release, "perry-artifact.json"), "utf8")).version;
const ARCHIVE = "perry-linux-x64.tar.gz";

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

tar(["-czf", join(fixtures, ARCHIVE), "-C", dirname(release), "perry"]);
writeFileSync(join(fixtures, "release.json"), `${JSON.stringify({ version, commit: "e2e", channel: "nightly" })}\n`);
// The first run gets a checksum that doesn't match: setup must refuse the download, say so, and get it again after Try again.
const writeSums = (sum: string) => writeFileSync(join(fixtures, "SHA256SUMS"), `${sum}  ${ARCHIVE}\n`);
writeSums(createHash("sha256").update("not perry").digest("hex"));
// Grok Build's npm package, its `grok` the fake agent run by this test's own Bun.
const fakeAgentHome = join(room, "fake-grok");
mkdirSync(join(fixtures, "grok", "package", "bin"), { recursive: true });
writeFileSync(join(fixtures, "grok", "package", "package.json"), JSON.stringify({ name: "@xai-official/grok", version: "1.0.42", bin: { grok: "bin/grok" } }));
writeFileSync(join(fixtures, "grok", "package", "bin", "grok"), `#!/bin/sh\nFAKE_ACP_HOME="${fakeAgentHome}" exec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`, { mode: 0o755 });
tar(["-czf", "grok.tgz", "-C", join(fixtures, "grok"), "package"]);

// --- The release, and npm's registry, from a server of its own: PERRY_RELEASES, as GitHub's releases are laid out -----

const served: string[] = [];
const NIGHTLY = "/download/nightly";
const files: Record<string, string> = { [`${NIGHTLY}/release.json`]: "release.json", [`${NIGHTLY}/SHA256SUMS`]: "SHA256SUMS", [`${NIGHTLY}/${ARCHIVE}`]: ARCHIVE, "/registry/grok.tgz": "grok.tgz" };
const PORTS = { files: await freePort(), perry: await freePort() };
if (PORTS.perry === 7377 || PORTS.files === 7377) throw new Error("A test never uses the owner's port, 7377.");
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

// --- The desktop app, as installed: its own folder, nowhere near a Perry checkout -------------------

const appRoot = join(room, "Perry");
mkdirSync(appRoot);
// PERRY_E2E_PET: another build of the app's folder to try (main's, to see this fail there), with this checkout's packages.
const PET = resolve(process.env.PERRY_E2E_PET ?? join(REPO, "pet"));
cpSync(PET, join(appRoot, "pet"), { recursive: true, filter: (source) => !/[/\\](node_modules|installer)([/\\]|$)/.test(source.slice(PET.length)) });
symlinkSync(join(REPO, "pet", "node_modules"), join(appRoot, "pet", "node_modules"));

const BASE = `http://127.0.0.1:${PORTS.perry}`;
const apps = desktopApps(desktopRoom, { BASE, home: PERRY, until }, outDir);
// Perry's port is the test's own: his settings take PERRY_PORT from the environment `perry setup` runs in.
const env = { PATH, PERRY_RELEASES: FILES, PERRY_CHANNEL: "nightly", PERRY_PORT: String(PORTS.perry), PERRY_NPM_REGISTRY: `${FILES}/registry`, FAKE_ACP_LOGIN_MS: "2000" };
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

  // 1. The first screen is the welcome; one press on, "How are you starting?" offers to set Perry up here, beside joining one elsewhere.
  await until(async () => (await text()).includes("Let’s set you up"), "the welcome", 60);
  const welcome = await text();
  texts.push(welcome);
  await shot("01-welcome.png");
  await app.page<boolean>(`document.getElementById("welcome-go").click(), true`);
  await until(async () => (await text()).includes("This is my first Perry"), "how you start", 30);
  const first = await text();
  texts.push(first);
  await shot("01-first-screen.png");
  check("firstScreenOffersSetup", first.includes("This is my first Perry") && first.includes("Add this computer to my Perry") && first.includes("Moving to a new computer?"), redact(first).slice(0, 600));
  if (!checks.firstScreenOffersSetup) throw new Error("no setup on the first screen");

  // 2. Set up: the checklist runs; Perry's download doesn't match its checksum, which stops it with words and Try again.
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
  await app.page<boolean>(`document.getElementById("start-go").click(), true`);
  const refused = await watch((state) => !state.running && Boolean(state.error), "the bad checksum to stop setup", 120);
  await shot("03-checksum-refused.png");
  const refusedText = await text();
  texts.push(refusedText);
  const runtimeLeft = existsSync(join(PERRY, "runtime")) ? readdirSync(join(PERRY, "runtime")) : [];
  const versionsLeft = existsSync(join(PERRY, "runtime", "versions")) ? readdirSync(join(PERRY, "runtime", "versions")) : [];
  check("badChecksumRefused", refused.steps[0].id === "perry" && refused.steps[0].state === "failed" && /didn't check out/.test(refused.error?.message ?? "")
    && /checksum/.test(refused.error?.details ?? "") && refusedText.includes("Try again")
    && versionsLeft.length === 0 && !runtimeLeft.some((entry) => entry.startsWith(".update-")) && !existsSync(join(PERRY, "runtime", "current")),
    { error: refused.error, steps: refused.steps.map((step) => `${step.id}:${step.state}`), runtime: runtimeLeft, versions: versionsLeft });

  // 3. Try again, with the right checksum: the release downloaded, and Perry running from it in the background.
  writeSums(digest(join(fixtures, ARCHIVE), "sha256", "hex"));
  await app.page<boolean>(`document.getElementById("setup-retry").click(), true`);
  const finished = await watch((state) => !state.running && (state.done || Boolean(state.error)), "setup to finish", 15 * 60);
  if (!finished.done) {
    await shot("04-setup-stopped.png");
    check("setupFinished", false, { error: finished.error, steps: finished.steps });
    throw new Error("setup stopped");
  }
  check("setupFinished", finished.steps.every((step) => step.state === "done"), finished.steps.map((step) => `${step.id}: ${step.detail.replaceAll(HOME, "~")}`));
  const downloads = (path: string) => served.filter((item) => item === path).length;
  const current = (() => { try { return readlinkSync(join(PERRY, "runtime", "current")); } catch { return null; } })();
  const installed = (() => { try { return JSON.parse(readFileSync(join(PERRY, "runtime", "versions", version, "perry-artifact.json"), "utf8")).version; } catch { return null; } })();
  const leftovers = ["node", "bun", "pnpm"].filter((tool) => existsSync(join(PERRY, "runtime", tool))).concat(existsSync(join(PERRY, "app")) ? ["app"] : []);
  check("releaseInPerrysFolder", current !== null && resolve(join(PERRY, "runtime"), current) === join(PERRY, "runtime", "versions", version) && installed === version
    && leftovers.length === 0 && downloads(`${NIGHTLY}/${ARCHIVE}`) === 2,
    { current, installed, leftovers, downloads: Object.fromEntries(Object.keys(files).map((path) => [path, downloads(path)])) });
  const unit = readFileSync(join(dirs.config, "systemd", "user", "perry-runner.service"), "utf8");
  const launcher = readFileSync(join(PERRY, "bin", "perry"), "utf8");
  check("perryRunsInTheBackground", unit.includes(join(PERRY, "runtime", "current", "node", "bin", "node")) && launcher.includes(join(PERRY, "runtime", "current", "bin"))
    && (await fetch(`${BASE}/api/backend/http/health`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.json(), () => null))?.ok === true,
    { unitExecStart: unit.split("\n").find((line) => line.startsWith("ExecStart="))?.replaceAll(HOME, "~"), launcher: launcher.replaceAll(HOME, "~") });

  // 4. The app finds Perry by himself and opens the dashboard, signed in, on its first page.
  await until(() => app!.signedIn(BASE), "the dashboard, signed in", 180);
  await until(async () => (await text()).includes("Choose the engine Perry uses"), "the dashboard's first page", 120);
  await until(async () => (await text()).includes("Grok Build"), "the engines this computer has", 120);
  await shot("05-dashboard-first-page.png");
  const firstPage = await text();
  texts.push(firstPage);
  check("dashboardOpensOnItsFirstPage", firstPage.includes("Start with something useful"), redact(firstPage).slice(0, 400));

  // 5. Grok Build: not on this computer, installed with a button into Perry's folder, signed in with a button.
  await app.page<boolean>(`(document.querySelector('[role="radio"][aria-label="Grok Build"]') ?? document.querySelector('[aria-label="Grok Build"]')).click(), true`);
  // Each button by its words, the script itself constant.
  const INSTALL = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Install Grok Build")`;
  const SIGN_IN = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Sign in with Grok")`;
  const START = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Start chatting")`;
  await until(async () => app!.page<boolean>(`Boolean(${INSTALL})`), "the Install button", 60);
  await shot("06-install-button.png");
  texts.push(await text());
  await app.page<boolean>(`${INSTALL}.click(), true`);
  await until(async () => app!.page<boolean>(`Boolean(${SIGN_IN})`), "Grok Build installed", 300);
  await shot("07-installed.png");
  const grokBin = join(PERRY, "engines", "grok", "node_modules", ".bin", "grok");
  check("engineInstalledInPerrysFolder", existsSync(grokBin) && served.includes("/registry/grok.tgz") && (await text()).includes("Installed Grok Build"), { grok: existsSync(grokBin) ? grokBin.replace(HOME, "~") : null });
  await app.page<boolean>(`${SIGN_IN}.click(), true`);
  await until(async () => (await text()).includes("FAKE-1234"), "the sign-in code", 60);
  await shot("08-sign-in-code.png");
  texts.push(await text());
  await until(async () => app!.page<boolean>(`(() => { const b = ${START}; return Boolean(b && !b.disabled); })()`), "Grok Build signed in", 120);
  check("signedInFromTheApp", existsSync(join(fakeAgentHome, "grok-signed-in")));

  // 6. The first chat.
  await app.page<boolean>(`${START}.click(), true`);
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
    version,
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
