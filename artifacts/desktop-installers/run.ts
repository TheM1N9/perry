// The packaged Linux app, end to end. Failure inventory and how to run it: README.md.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { perry, REPO, sleep } from "../engine-acp/harness";

const output = resolve(process.argv[2] ?? "node_modules/.cache/desktop-installers");
const OUT = join(REPO, "pet", "installer", "dist", "out");
const built = (suffix: string) => {
  const name = readdirSync(OUT).find((file) => file.endsWith(suffix));
  assert.ok(name, `no ${suffix} in ${OUT}: run pnpm --dir pet/installer run dist`);
  return join(OUT, name);
};
const appImage = built(".AppImage");
const deb = built(".deb");

const server = await perry({ name: "desktop-installers", outDir: output, engine: "codex", runnerEnv: () => ({}),
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" } });
const { BASE, KEY, check, notes, call, until } = server;
const scratch = mkdtempSync(join(tmpdir(), "perry-desktop-app-"));
const version = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version as string;

const freePort = () => new Promise<number>((done) => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)); }); });

/**
 * Every process of the app started in this folder, however it was started (a relaunch leaves its parent's group):
 * by its working folder, its --user-data-dir, or its PERRY_HOME. Chromium writes over its own environment, so
 * that alone would miss the main process.
 */
const ours = (folder: string) => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).flatMap((pid) => {
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    const here = args.some((arg) => arg.includes(`${folder}/`)) || readlinkSync(`/proc/${pid}/cwd`) === folder
      || readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`PERRY_HOME=${folder}/perry`);
    return args.length && here ? [{ pid: Number(pid), args }] : [];
  } catch { return []; }
});
/** The folders the app's AppImage runtimes have mounted for this folder's processes. */
const mounts = (folder: string) => new Set(ours(folder).flatMap(({ args }) => args[0].match(/^[^ ]*?\/\.mount_[^/ ]+/)?.[0] ?? []));

/** What DevTools answers: Runtime.evaluate's result, or Page.captureScreenshot's. */
type Answer = { data?: string; result?: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } };
type Message = { id: number; result: Answer; error?: { message: string } };

/** One DevTools connection (a page's, or the main process's): evaluate an expression, awaiting it. */
async function devtools(url: string) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("DevTools would not connect")); });
  let next = 0;
  const waiting = new Map<number, (message: Message) => void>();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as Message;
    const answer = waiting.get(message.id);
    if (typeof answer !== "function") return; // DevTools events carry no id of ours.
    waiting.delete(message.id);
    answer(message);
  };
  const send = (method: string, params: object = {}, seconds = 600) => new Promise<Answer>((done, fail) => {
    const id = ++next;
    const timer = setTimeout(() => fail(new Error(`${method} timed out`)), seconds * 1000);
    waiting.set(id, (message) => { clearTimeout(timer); message.error ? fail(new Error(message.error.message)) : done(message.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async <T = unknown>(expression: string) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result?.value as T;
  };
  return { send, evaluate, close: () => socket.close() };
}
const targets = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;

async function petPage(port: number) {
  let url = "";
  await until(async () => {
    url = (await targets(port)).find((target) => target.type === "page" && target.url.startsWith(`${BASE}/pet`))?.webSocketDebuggerUrl ?? "";
    return Boolean(url);
  }, "the pet's page", 90);
  const page = await devtools(url);
  await until(() => page.evaluate(`Boolean(document.querySelector('button[aria-label^="Perry. Click to open him"]'))`), "the platypus on the page", 90);
  return page;
}

// --- A display of our own --------------------------------------------------------------------
const xvfb = spawn(process.env.PERRY_E2E_XVFB ?? "Xvfb", ["-displayfd", "3", "-screen", "0", "1280x900x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
const display = await new Promise<string>((done, fail) => {
  xvfb.once("error", fail);
  xvfb.once("exit", (code) => fail(new Error(`Xvfb stopped (${code})`)));
  (xvfb.stdio[3] as NodeJS.ReadableStream).once("data", (data) => done(`:${String(data).trim()}`));
});

const folders: string[] = [];
const apps: ChildProcess[] = [];
function launch(name: string, program: string, args: string[], ports: { page: number }, extra: Record<string, string> = {}) {
  const home = join(scratch, name);
  for (const dir of ["perry", "home", "config", "cache", "runtime", "models"]) mkdirSync(join(home, dir), { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR,
    DISPLAY: display, XDG_SESSION_TYPE: "x11", DBUS_SESSION_BUS_ADDRESS: "disabled:",
    HOME: join(home, "home"), XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), XDG_RUNTIME_DIR: join(home, "runtime"),
    PERRY_HOME: join(home, "perry"), PERRY_MODELS_DIR: join(home, "models"), PERRY_VOICE_MODEL: "onnx-community/whisper-tiny",
    PERRY_URL: BASE, DASHBOARD_KEY: KEY, PERRY_PET_DEVTOOLS_PORT: String(ports.page), ...extra,
  };
  folders.push(home);
  const child = spawn(program, args, { env, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout!.on("data", (chunk) => { log += chunk; });
  child.stderr!.on("data", (chunk) => { log += chunk; });
  apps.push(child);
  return { child, env, home, log: () => log.replaceAll(KEY, "[key]").split("\n").filter(Boolean).slice(-30) };
}

let app: ReturnType<typeof launch> | undefined;
server.start("server");
try {
  // --- The deb, as a package ------------------------------------------------------------------
  const dpkg = (...args: string[]) => spawnSync("dpkg-deb", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout;
  const fields = dpkg("--field", deb);
  const contents = dpkg("--contents", deb);
  notes.deb = { fields: fields.split("\n").filter(Boolean) };
  assert.match(fields, /^Package: perry-desktop$/m);
  assert.ok(fields.includes(`Version: ${version}\n`));
  assert.match(fields, /^Depends: .*libgtk-3-0t64 \| libgtk-3-0/m);
  for (const path of ["usr/share/applications/perry-desktop.desktop", "usr/share/icons/hicolor/256x256/apps/perry-desktop.png", "opt/Perry/perry-desktop", "opt/Perry/resources/app.asar", "opt/Perry/resources/app.asar.unpacked/"]) {
    assert.ok(contents.includes(`./${path}`), `the deb has no ${path}`);
  }
  assert.ok(!/usr\/bin\/perry\b(?!-)/.test(contents));
  const unpacked = join(scratch, "deb");
  assert.equal(spawnSync("dpkg-deb", ["--extract", deb, unpacked]).status, 0);
  assert.match(readFileSync(join(unpacked, "usr/share/applications/perry-desktop.desktop"), "utf8"), /^Name=Perry$/m);
  check("debHasLauncherIconsDependenciesAndNoPerryCommand", true);

  await until(() => fetch(`${BASE}/api/backend/http/health`).then((response) => response.ok), "the throwaway Perry", 90);
  await call("dashboard:skipOnboarding", { key: KEY });

  // --- The AppImage ---------------------------------------------------------------------------
  const ports = { page: await freePort(), main: await freePort() };
  app = launch("appimage", appImage, [`--inspect=127.0.0.1:${ports.main}`], ports);
  const first = app;
  const page = await petPage(ports.page);
  const bridge = await page.evaluate<{ title: string; bridge: string }>(`({ title: document.title, bridge: typeof window.perryPet?.transcribe })`);
  assert.equal(bridge.bridge, "function");
  await sleep(2000);
  const image = await page.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(output, "pet.png"), Buffer.from(image.data!, "base64"));
  const sandboxed = !ours(first.home).some(({ args }) => args.includes("--no-sandbox"));
  check("appImageStartsAndShowsThePetPage", true, { title: bridge.title, sandboxed });

  let mainUrl = "";
  await until(async () => Boolean(mainUrl = (await targets(ports.main))[0]?.webSocketDebuggerUrl ?? ""), "the main process's inspector");
  const main = await devtools(mainUrl);
  const inMain = `const load = process.getBuiltinModule("node:module").createRequire(process.resourcesPath + "/app.asar/main.js"); const { app, utilityProcess } = load("electron");`;
  const identity = await main.evaluate<{ packaged: boolean; name: string; version: string; desktop: boolean; userData: string }>(`(() => { ${inMain} return { packaged: app.isPackaged, name: app.getName(), version: app.getVersion(), desktop: process.argv.includes("--desktop"), userData: app.getPath("userData") }; })()`);
  assert.deepEqual([identity.packaged, identity.name, identity.version, identity.desktop, identity.userData], [true, "Perry", version, true, join(first.home, "perry", "pet-window")]);
  check("installedAppIsPerryAsksForDesktopModeAndKeepsItsProfileInPerryHome", true, { ...identity, userData: "<PERRY_HOME>/pet-window" });

  // --- Native libraries, from the app itself --------------------------------------------------
  const heard = await page.evaluate<{ text?: string; error?: string }>(`window.perryPet.transcribe(new Float32Array(16000), { language: "english" })`);
  assert.equal(heard.error, undefined, heard.error); assert.equal(typeof heard.text, "string");
  check("mainProcessTranscribesWithTheUnpackedOnnxRuntime", true, heard);

  const worker = await main.evaluate<{ type: string; text?: string; ms?: number }>(`new Promise((done) => { ${inMain}
    const worker = utilityProcess.fork(process.resourcesPath + "/app.asar/listen-worker.js", [process.env.PERRY_MODELS_DIR, "english", "tiny"], { stdio: "ignore", allowLoadingUnsignedLibraries: true });
    const end = (answer) => { worker.kill(); done(answer); };
    worker.on("message", (message) => { if (message.type !== "progress") end(message); });
    worker.on("exit", (code) => done({ type: "exited", code }));
    worker.once("spawn", () => worker.postMessage({ seq: 1, samples: new Float32Array(16000) }));
  })`);
  assert.equal(worker.type, "done", JSON.stringify(worker));
  check("meetingWorkerForksFromThePackageAndTranscribes", true, worker);

  // --- Starting again, as Restart and an update do --------------------------------------------
  const before = new Set(ours(first.home).map(({ pid }) => pid));
  const oldMounts = mounts(first.home);
  assert.equal(oldMounts.size, 1, [...oldMounts].join(" "));
  page.close();
  await main.evaluate(`(() => { ${inMain} setTimeout(() => { app.relaunch({ args: [...process.argv.slice(1), "--takeover=1"] }); app.exit(0); }, 200); return true; })()`);
  main.close();
  await until(() => {
    const now = ours(first.home);
    return now.every(({ pid }) => !before.has(pid)) && now.some(({ args }) => args.some((arg) => arg.startsWith("--takeover=")));
  }, "the app to start again, and the old one to go", 60);
  const again = await petPage(ports.page);
  again.close();
  // The old mount goes with the old app, rather than piling up one per restart.
  await until(() => [...oldMounts].every((mount) => !readFileSync("/proc/mounts", "utf8").includes(` ${mount} `)), "the old mount to go", 30);
  check("restartRunsTheAppImageAgainAndLetsTheOldMountGo", true);

  // --- Quit leaves nothing running ------------------------------------------------------------
  const quit = spawn(appImage, ["--quit"], { env: first.env, cwd: scratch, stdio: "ignore" });
  apps.push(quit);
  await until(() => ours(first.home).length === 0, "every process to end after --quit", 60);
  check("quitLeavesNoProcesses", true);

  // --- The deb's own program ------------------------------------------------------------------
  const debPorts = { page: await freePort() };
  // As installed, its postinst sets up the sandbox helper or an AppArmor profile; unpacked by hand, neither is there.
  app = launch("deb", join(unpacked, "opt/Perry/perry-desktop"), ["--no-sandbox"], debPorts);
  (await petPage(debPorts.page)).close();
  check("debProgramStartsAndShowsThePetPage", true);
} catch (error) {
  notes.stoppedAt = error instanceof Error ? error.message : String(error);
  if (app) notes.processesThen = ours(app.home).map(({ pid, args }) => `${pid} ${args.join(" ").replaceAll(KEY, "[key]").slice(0, 160)}`);
  check("ranToTheEnd", false);
} finally {
  if (app) notes.appLog = app.log();
  const left = () => folders.flatMap((folder) => ours(folder));
  for (const { pid } of left()) try { process.kill(pid, "SIGTERM"); } catch { /* Gone already. */ }
  await sleep(3000);
  for (const { pid } of left()) try { process.kill(pid, "SIGKILL"); } catch { /* Gone already. */ }
  for (const child of apps) child.kill("SIGKILL");
  xvfb.removeAllListeners("exit");
  xvfb.kill("SIGTERM");
  await sleep(1000);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
const passed = await server.finish({ appImage: appImage.split("/").pop(), deb: deb.split("/").pop() });
process.exit(passed ? 0 : 1);
