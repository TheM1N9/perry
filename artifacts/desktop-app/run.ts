/**
 * The desktop app, end to end: see README.md for what is checked and what it needs.
 *   bun artifacts/desktop-app/run.ts <outDir> [talk]
 * `talk` runs only hold-to-talk's checks (the steps whose names start with it).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request as forward, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { createServer as listener } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { talkSteps } from "./talk";

const outDir = process.argv[2];
const only = process.argv[3];
if (!outDir) throw new Error("usage: bun artifacts/desktop-app/run.ts <outDir>");
if (process.platform !== "linux") throw new Error("This check is Linux only (see README.md).");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");
const electron = createRequire(join(REPO, "pet", "package.json"))("electron") as unknown as string;
const SCREEN = { width: 1600, height: 1000 };

const freePort = () => new Promise<number>((done) => { const probe = listener().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)); }); });

// --- A display, a session bus and a notification daemon of its own ------------------

const room = mkdtempSync(join(tmpdir(), "perry-desktop-room-"));
const dirs = Object.fromEntries(["home", "config", "data", "cache", "run", "models"].map((name) => [name, join(room, name)])) as Record<"home" | "config" | "data" | "cache" | "run" | "models", string>;
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
chmodSync(dirs.run, 0o700);
// Nothing of the owner's session is passed to anything started here.
for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "PULSE_SERVER", "XDG_CURRENT_DESKTOP", "DESKTOP_SESSION", "DASHBOARD_KEY", "PERRY_URL"]) delete process.env[name];
Object.assign(process.env, { HOME: dirs.home, XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_CACHE_HOME: dirs.cache, XDG_RUNTIME_DIR: dirs.run, XDG_SESSION_TYPE: "x11" });

// What every app started here hears in place of a microphone: a public-domain recording of speech, pinned by
// checksum (as artifacts/meetings uses). Never the computer's own microphone.
const SPEECH = { url: "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav", sha256: "aa81c2552465568567e670f3823117e633900d16bd6202346a72f3c8464c74c8" };
const speechFile = join(room, "speech.wav");
const speech = Buffer.from(await (await fetch(SPEECH.url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
assert.equal(createHash("sha256").update(speech).digest("hex"), SPEECH.sha256, "the speech sample changed");
writeFileSync(speechFile, speech);

const helpers: ChildProcess[] = [];
const firstLine = (child: ChildProcess, stream: NodeJS.ReadableStream, what: string) => new Promise<string>((done, fail) => {
  const timer = setTimeout(() => fail(new Error(`${what} did not start`)), 15_000);
  createInterface({ input: stream }).once("line", (line) => { clearTimeout(timer); done(line); });
  child.once("error", (error) => { clearTimeout(timer); fail(error); });
});

const xvfb = spawn(process.env.PERRY_E2E_XVFB ?? "Xvfb", ["-displayfd", "3", "-screen", "0", `${SCREEN.width}x${SCREEN.height}x24`, "-nolisten", "tcp", "+extension", "RECORD"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
helpers.push(xvfb);
process.env.DISPLAY = `:${await firstLine(xvfb, xvfb.stdio[3] as NodeJS.ReadableStream, "Xvfb")}`;

// No service directories: nothing can be activated on this bus.
writeFileSync(join(room, "bus.conf"), `<busconfig><type>session</type><listen>unix:tmpdir=${dirs.run}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`);
const bus = spawn("dbus-daemon", [`--config-file=${join(room, "bus.conf")}`, "--print-address=1", "--nofork"], { stdio: ["ignore", "pipe", "ignore"] });
helpers.push(bus);
process.env.DBUS_SESSION_BUS_ADDRESS = await firstLine(bus, bus.stdout!, "dbus-daemon");

type Note = { event: string; id: number; title?: string; body?: string };
const notes_: Note[] = [];
const daemon = spawn("python3", ["-I", join(REPO, "artifacts", "desktop-app", "notifications.py")], { stdio: ["pipe", "pipe", "inherit"] });
helpers.push(daemon);
createInterface({ input: daemon.stdout! }).on("line", (line) => notes_.push(JSON.parse(line) as Note));

// --- Perry --------------------------------------------------------------------------

const serverEnv = {
  PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
};
const app = await perry({
  name: "desktop-app", outDir, engine: "grok", env: serverEnv,
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
});
const PORT = new URL(app.BASE).port;
const { KEY, BASE } = app;
const writeEnv = (key: string) => writeFileSync(ENV_FILE, `# written by artifacts/desktop-app/run.ts, deleted when it ends\nDASHBOARD_KEY=${key}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
const healthy = () => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false);
let server: ChildProcess | null = null;
const startServer = async () => { server = app.start("server"); await app.until(healthy, "production server", 120); };
/** SIGTERM leaves `next start` serving whoever holds a connection open, so its exit is waited for, and forced. */
async function stopped(child: ChildProcess | null) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(5_000)]);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
  }
  await app.until(async () => !(await healthy()), "server stopped", 30);
}
const stopServer = async () => { await stopped(server); server = null; };

// --- The desktop app ----------------------------------------------------------------

let appOutput = "";
const running = new Set<ChildProcess>();
const appEnv = (more: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH, LANG: "C.UTF-8", HOME: dirs.home, XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_CACHE_HOME: dirs.cache, XDG_RUNTIME_DIR: dirs.run, XDG_SESSION_TYPE: "x11",
  DISPLAY: process.env.DISPLAY, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS, PERRY_HOME: app.home, PERRY_PORT: PORT,
  // No key hook, and no speech model to download.
  PERRY_PET_FAKE_KEYS: "1", PERRY_PET_FAKE_MIC: speechFile, PERRY_VOICE_MODEL: "/nonexistent/perry-e2e-model", PERRY_MODELS_DIR: dirs.models, ...more,
});

/** The app's windows but hold-to-talk's pill, which is kept ready and hidden. */
const WINDOWS = `electron.BrowserWindow.getAllWindows().filter((w) => w.getTitle() !== "Perry: talk")`;

type State = { url: string; visible: boolean; focused: boolean; loading: boolean; bounds: { x: number; y: number; width: number; height: number } } | null;
type Item = { label: string | null; type: string | null; enabled: boolean; checked: boolean; sub: string[] | null };

async function launch(args: string[] = [], env: Record<string, string> = {}) {
  const [inspect, devtools] = [await freePort(), await freePort()];
  const child = spawn(electron, [`--inspect=127.0.0.1:${inspect}`, "--ozone-platform=x11", join(REPO, "pet"), "--desktop", ...args], {
    env: appEnv({ PERRY_PET_DEVTOOLS_PORT: String(devtools), ...env }), stdio: ["ignore", "pipe", "pipe"],
  });
  running.add(child);
  const exited = new Promise<number | null>((done) => child.once("exit", (code) => { running.delete(child); done(code); }));
  child.stdout!.on("data", (chunk) => { appOutput += chunk; });
  child.stderr!.on("data", (chunk) => { appOutput += chunk; });
  let address = "";
  await app.until(async () => {
    const list = await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json() as Array<{ webSocketDebuggerUrl: string }>;
    address = list[0].webSocketDebuggerUrl;
    return true;
  }, "the app's inspector", 40);
  const socket = new WebSocket(address);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const waiting = new Map<number, (message: any) => void>();
  let last = 0;
  socket.onmessage = (event) => { const message = JSON.parse(String(event.data)); waiting.get(message.id)?.(message); waiting.delete(message.id); };
  /** Run in the app's main process, with `d` for the desktop app's inspect() and Electron's modules as `electron`. */
  const main = <T>(body: string) => new Promise<T>((done, fail) => {
    const id = ++last;
    const timer = setTimeout(() => { waiting.delete(id); fail(new Error(`the app did not answer: ${body.slice(0, 80)}`)); }, 20_000);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      const thrown = message.result?.exceptionDetails;
      if (thrown) fail(new Error(thrown.exception?.description ?? thrown.text));
      else done(message.result?.result?.value as T);
    });
    // Required only where used, and so only once the app is up: asked for while Electron is still starting,
    // "electron" resolves to the npm package and stays cached as that.
    const required = body.includes("electron.") ? `const electron = process.getBuiltinModule("node:module").createRequire(${JSON.stringify(join(REPO, "pet", "main.js"))})("electron");` : "";
    const expression = `(async () => { ${required} const d = globalThis.perryDesktop?.inspect(); ${body} })()`;
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  const state = () => main<State>(`const w = d.window(); return w ? { url: w.webContents.getURL(), visible: w.isVisible(), focused: w.isFocused(), loading: w.webContents.isLoading(), bounds: w.getBounds() } : null;`);
  const page = <T>(script: string) => main<T>(`return await d.window().webContents.executeJavaScript(${JSON.stringify(script)});`);
  const menu = () => main<Item[]>(`return d.menu().map((i) => ({ label: i.label ?? null, type: i.type ?? null, enabled: i.enabled !== false, checked: Boolean(i.checked), sub: Array.isArray(i.submenu) ? i.submenu.map((s) => s.label ?? "-") : null }));`);
  /** Click an item of the tray's menu, as built by Electron. */
  const click = (label: string) => main<boolean>(`const item = electron.Menu.buildFromTemplate(d.menu()).items.find((i) => i.label.startsWith(${JSON.stringify(label)})); if (!item || !item.enabled) throw new Error("no item to click: " + ${JSON.stringify(label)}); setTimeout(() => item.click(), 20); return true;`);
  const close = () => main(`d.window()?.close(); return true;`);
  const titles = () => menu().then((items) => items.map((item) => item.label ?? "-"));
  /** Signed in with a session (a cookie the page cannot read), the key kept nowhere a script sees it. */
  const signedIn = async (base = BASE) => {
    const now = await state();
    if (!now || now.loading || !now.url.startsWith(`${base}/`)) return false;
    return page<boolean>(`fetch("/api/session", { cache: "no-store" }).then((r) => r.json()).then((b) => b.unlocked === true
      && localStorage.getItem("perry.dashboard.key") === null && !location.hash.includes("key=")
      && !/Unlock Perry|This browser was signed out/.test(document.body.innerText) && document.body.innerText.length > 100)`);
  };
  const ready = () => app.until(() => main<boolean>(`return Boolean(d) && d.hasTray() !== null;`), "the desktop app", 40);
  const shot = async (name: string) => {
    const png = await main<string>(`return (await d.window().webContents.capturePage()).toPNG().toString("base64");`);
    writeFileSync(join(outDir, name), Buffer.from(png, "base64"));
  };
  /** The inspector holds a quitting process open, so it is let go first. */
  const gone = async () => {
    await sleep(300);
    socket.close();
    const code = await Promise.race([exited, sleep(15_000).then(() => "still running" as const)]);
    if (code === "still running") { child.kill("SIGKILL"); throw new Error("the app did not quit"); }
    return code;
  };
  const quit = async () => { await main(`setTimeout(() => electron.app.quit(), 20); return true;`); return gone(); };
  const handle = { child, main, state, page, menu, titles, click, close, signedIn, ready, shot, quit, gone };
  await ready();
  return handle;
}
type App = Awaited<ReturnType<typeof launch>>;

/** Another `perry desktop` while one runs: it hands over and exits. */
async function again(args: string[] = []) {
  const child = spawn(electron, ["--ozone-platform=x11", join(REPO, "pet"), "--desktop", ...args], { env: appEnv(), stdio: "ignore" });
  running.add(child);
  const code = await Promise.race([new Promise((done) => child.once("exit", done)), sleep(15_000).then(() => "still running")]);
  child.kill("SIGKILL");
  running.delete(child);
  return code;
}

/** Processes still holding this check's Perry folder (Electron's helpers name it). */
const left = (home: string) => spawnSync("pgrep", ["-fa", join(home, "pet-window")], { encoding: "utf8" }).stdout.trim();

// --- Notifications ------------------------------------------------------------------

const shown = () => notes_.filter((note) => note.event === "shown");
async function notification(after: number, title: string): Promise<Note> {
  let found: Note | undefined;
  await app.until(() => Boolean(found = shown().slice(after).find((note) => note.title === title)), `a "${title}" notification`, 45);
  return found!;
}
const press = (note: Note) => daemon.stdin!.write(`click ${note.id}\n`);

// --- Things that wait on the owner --------------------------------------------------

type Approval = { id: string; chat?: { id: string; title: string } };
const pending = () => app.call<Approval[]>("approvals:pending", { key: KEY });
/** A real approval: the agent asks to run a command in a new chat. */
async function askToRun(command: string) {
  const chat = await app.call<string>("dashboard:createChat", { key: KEY });
  await app.call("dashboard:sendChat", { key: KEY, id: chat, text: `RUN ${command}` });
  let approval: Approval | undefined;
  await app.until(async () => Boolean(approval = (await pending()).find((row) => row.chat?.id === chat)), "an approval", 60);
  return { chat, approval: approval! };
}
const decide = (approval: Approval) => app.call("approvals:decide", { key: KEY, id: approval.id, approved: true });
const paused = async () => Boolean((await app.call<unknown>("pause:status", { key: KEY }) as { paused?: unknown }).paused);

const step = async (name: string, run: () => Promise<unknown>) => {
  if (only && !name.startsWith(only)) return;
  try { app.check(name, true, await run()); }
  catch (error) { app.check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};

let desktop: App | null = null;
const homes: string[] = [app.home];
let proxy: ReturnType<typeof createServer> | null = null;
let rotated: ChildProcess | null = null;
try {
  writeEnv(KEY);
  await startServer();
  app.start("runner");
  await app.until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "runner online with Grok", 120);
  await app.call("installation:setDefaultAccess", { access: "supervised" });

  const waitingBefore = await askToRun("echo waiting-before-the-app");
  desktop = await launch();
  let one = desktop;

  await step("opensSignedIn", async () => {
    await app.until(() => one.signedIn(), "a signed-in dashboard", 60);
    const now = (await one.state())!;
    assert.ok(!now.url.includes("key=") && !now.url.includes(KEY), "the key left the address");
    await one.shot("signed-in.png");
    return { path: new URL(now.url).pathname, bounds: now.bounds };
  });

  await step("trayHasItsItemsAndTheCount", async () => {
    await app.until(async () => (await one.titles()).includes("Needs you (1)"), "Needs you (1)", 30);
    const titles = await one.titles();
    for (const label of ["Open Perry", "Needs you (1)", "Pause Perry", "Desktop pet", "Open at login", "Quit Perry"]) assert.ok(titles.includes(label), `missing: ${label}`);
    assert.ok(titles.some((title) => title.startsWith("Talk to Perry")), "missing: Talk to Perry");
    assert.equal(await one.main<boolean>(`return Boolean(d.tray()) && !d.tray().isDestroyed() && d.hasTray();`), true);
    return titles;
  });

  await step("nothingSaidForWhatWasAlreadyWaiting", async () => {
    await sleep(2_000);
    assert.deepEqual(shown(), []);
  });

  // The fake agent, like Grok, runs one turn at a time: each approval is answered before the next is asked for.
  const finished = (chat: string) => app.until(async () => !(await app.getChat(chat)).isRunning, "the reply finished", 60);

  await step("quietWhileTheOwnerLooks", async () => {
    await one.main(`d.window().focus(); return true;`);
    await app.until(async () => Boolean((await one.state())?.focused), "a focused window", 10);
    await decide(waitingBefore.approval);
    await finished(waitingBefore.chat);
    await app.until(async () => (await one.titles()).includes("Nothing needs you"), "nothing waiting", 30);
    const looked = await askToRun("echo while-looking");
    await app.until(async () => (await one.titles()).includes("Needs you (1)"), "Needs you (1)", 30);
    await sleep(1_000);
    await decide(looked.approval);
    await finished(looked.chat);
    await sleep(1_500);
    assert.deepEqual(shown(), []);
  });

  await step("closingKeepsTheAppInTheTray", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    await sleep(500);
    assert.equal(one.child.exitCode, null);
    assert.deepEqual(await one.main<string[]>(`return ${WINDOWS}.map((w) => w.webContents.getURL());`), []);
  });

  let clicked: { chat: string; approval: Approval } | null = null;
  await step("newApprovalNotifiesAndTheClickOpensIt", async () => {
    // Replies finished earlier are none of this step's business.
    const before = shown().length;
    // Named first, so the command is in the approval and not in the chat's title.
    const chat = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:renameChat", { key: KEY, id: chat, title: "Tidy up" });
    await app.call("dashboard:sendChat", { key: KEY, id: chat, text: "RUN echo SECRET-IN-COMMAND-1234" });
    let approval: Approval | undefined;
    await app.until(async () => Boolean(approval = (await pending()).find((row) => row.chat?.id === chat)), "an approval", 60);
    clicked = { chat, approval: approval! };
    const note = await notification(before, "Perry needs your approval");
    assert.equal(note.body, "A command is waiting in Tidy up.");
    await sleep(1_500);
    assert.equal(shown().slice(before).filter((n) => n.title === note.title).length, 1, "shown once");
    press(note);
    await app.until(async () => (await one.state())?.url === `${BASE}/chat/${clicked!.chat}` && one.signedIn(), "the approval's chat", 60);
    // The item itself, not only its address: the command is on the page, waiting to be answered.
    await app.until(() => one.page<boolean>(`document.body.innerText.includes("echo SECRET-IN-COMMAND-1234") && /approve|allow/i.test(document.body.innerText)`), "the approval on screen", 60);
    await sleep(500);
    await one.shot("approval-opened.png");
    const opened = new URL((await one.state())!.url).pathname;
    await one.close();
    await decide(clicked.approval);
    await finished(clicked.chat);
    await sleep(1_500);
    return { body: note.body, opened };
  });

  await step("answeredElsewhereTakesItsNotificationDown", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    const before = shown().length;
    const other = await askToRun("echo answered-elsewhere");
    const note = await notification(before, "Perry needs your approval");
    await decide(other.approval);
    await app.until(() => notes_.some((n) => n.event === "closed" && n.id === note.id), "the notification taken down", 30);
    const reply = await notification(before, "Perry replied");
    press(reply);
    await app.until(async () => (await one.state())?.url === `${BASE}/chat/${other.chat}`, "the reply's chat", 60);
    return { reply: reply.body };
  });

  await step("aQuestionNotifiesAndTheClickOpensItsChat", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    const chat = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:sendChat", { key: KEY, id: chat, text: "QUIET 45" });
    await app.until(() => app.turnsOf(chat).some((turn) => turn.status === "running"), "a running turn", 60);
    const before = shown().length;
    const { token } = JSON.parse(readFileSync(join(app.home, "runner.json"), "utf8")) as { token: string };
    await app.call("questions:request", { token, turnId: app.turnsOf(chat).find((turn) => turn.status === "running")!._id, nativeId: "desktop-e2e-question", questions: [{ id: "detail", header: "Detail", question: "How much detail would you like?", options: [{ label: "Brief", description: "A short answer" }] }] });
    const note = await notification(before, "Perry has a question");
    assert.equal(note.body, "How much detail would you like?");
    press(note);
    await app.until(async () => (await one.state())?.url === `${BASE}/chat/${chat}`, "the question's chat", 60);
  });

  await step("needsYouOpensTheBoard", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window gone", 10);
    await one.click((await one.titles()).find((title) => /needs you/i.test(title))!);
    await app.until(async () => (await one.state())?.url === `${BASE}/board?tab=needs+you`, "the Board", 60);
    assert.ok(await one.signedIn());
    await one.shot("needs-you.png");
  });

  await step("pauseAndResumeReachPerry", async () => {
    await one.click("Pause Perry");
    await app.until(paused, "paused", 15);
    await app.until(async () => (await one.titles()).includes("Resume Perry"), "the Resume item", 15);
    await app.call("pause:set", { key: KEY, paused: false, from: "web" });
    await app.until(async () => (await one.titles()).includes("Pause Perry"), "a pause ended elsewhere", 15);
  });

  await step("thePetIsAModeOfIt", async () => {
    const urls = () => one.main<string[]>(`return ${WINDOWS}.map((w) => w.webContents.getURL().split("#")[0]);`);
    assert.equal((await urls()).length, 1);
    await one.click("Desktop pet");
    await app.until(async () => (await urls()).includes(`${BASE}/pet`), "the pet's window", 45);
    const items = await one.menu();
    assert.ok(items.find((i) => i.label === "Pet")?.sub?.includes("Restart"));
    assert.equal(JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")).pet, true);
    await one.click("Desktop pet");
    await app.until(async () => (await urls()).length === 1, "only the dashboard's window", 15);
    assert.ok(!(await one.titles()).includes("Pet"));
    assert.equal(JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")).pet, false);
  });

  await step("openAtLoginIsWrittenAndRemoved", async () => {
    const autostart = join(dirs.config, "autostart");
    const entries = () => existsSync(autostart) ? readdirSync(autostart) : [];
    assert.deepEqual(entries(), []);
    await one.click("Open at login");
    await app.until(() => entries().length === 1, "an autostart entry", 10);
    const written = readFileSync(join(autostart, entries()[0]), "utf8");
    assert.match(written, /--desktop/);
    assert.match(written, /--hidden/);
    assert.ok(!written.includes(KEY));
    await one.click("Open at login");
    await app.until(() => entries().length === 0, "no autostart entry", 10);
    return written.split("\n").find((line) => line.startsWith("Exec="))?.replaceAll(REPO, "<repo>").replaceAll(room, "<tmp>").replaceAll(app.home, "<perry-home>");
  });

  await step("openingAndClosingPilesNothingUp", async () => {
    const count = () => one.main<Record<string, number>>(`return { displayRemoved: electron.screen.listenerCount("display-removed"), activate: electron.app.listenerCount("activate"), windows: electron.BrowserWindow.getAllWindows().length };`);
    await one.close();
    await app.until(async () => (await one.state()) === null, "closed", 10);
    const before = await count();
    for (let i = 0; i < 8; i++) {
      await one.click("Open Perry");
      await app.until(async () => Boolean(await one.state()), "open", 10);
      await one.close();
      await app.until(async () => (await one.state()) === null, "closed", 10);
    }
    assert.deepEqual(await count(), before);
    return before;
  });

  await step("aSecondLaunchFocusesTheFirst", async () => {
    await sleep(500);
    assert.equal(await again(), 0);
    await app.until(async () => { const now = await one.state(); return Boolean(now?.visible && now.focused); }, "the first one's window in front", 30);
    assert.equal(await again(["--hidden"]), 0);
    await one.main(`d.window().minimize(); return true;`);
    assert.equal(await again(), 0);
    await app.until(async () => { const now = await one.state(); return Boolean(now?.visible); }, "the window back", 15);
    assert.equal(await one.main<number>(`return ${WINDOWS}.length;`), 1);
  });

  const wanted = { x: 140, y: 90, width: 900, height: 640 };
  await step("aRestartRestoresTheWindow", async () => {
    await app.until(async () => one.signedIn(), "signed in", 60);
    await one.main(`d.window().setBounds(${JSON.stringify(wanted)}); return true;`);
    await sleep(1_200);
    await one.click("Quit Perry");
    await one.gone();
    await app.until(() => !left(app.home), "no process left after Quit", 15);
    desktop = one = await launch();
    await app.until(async () => one.signedIn(), "signed in again", 60);
    assert.deepEqual((await one.state())!.bounds, wanted);
    return (await one.state())!.bounds;
  });

  await step("aWindowSavedOffScreenComesBackOnScreen", async () => {
    await one.quit();
    const file = join(app.home, "desktop.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), bounds: { x: 9000, y: 7000, width: 900, height: 640 }, maximized: false }));
    desktop = one = await launch();
    await app.until(async () => Boolean((await one.state())?.visible), "the window", 30);
    const { bounds } = (await one.state())!;
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= SCREEN.width && bounds.y + bounds.height <= SCREEN.height, JSON.stringify(bounds));
    return bounds;
  });

  await step("aLoginStartOpensNoWindow", async () => {
    await one.quit();
    desktop = one = await launch(["--hidden"]);
    await app.until(async () => (await one.titles()).some((label) => label.startsWith("Needs you") || label === "Nothing needs you"), "the menu", 30);
    await sleep(2_000);
    assert.equal(await one.state(), null);
    assert.equal(await one.main<boolean>(`return Boolean(d.tray());`), true);
  });

  await step("aStoppedPerryIsSaidAndFoundAgain", async () => {
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected", 30);
    await stopServer();
    await app.until(async () => (await one.titles()).includes("Perry isn't running"), "the tray saying so", 90);
    await startServer();
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected again", 90);
    assert.ok(!(await one.titles()).includes("Perry isn't running"));
  });

  await step("startButtonStartsPerry", async () => {
    await one.quit();
    await stopServer();
    // Standing in for the `perry` command setup writes: the real one would install a service on this computer.
    mkdirSync(join(app.home, "bin"), { recursive: true });
    writeFileSync(join(app.home, "bin", "perry"), `#!/bin/sh\necho "$1" >> "$PERRY_HOME/start-asked"\nif [ -f "$PERRY_HOME/start-fails" ]; then echo "synthetic start failure" >&2; exit 1; fi\n`, { mode: 0o755 });
    writeFileSync(join(app.home, "start-fails"), "");
    desktop = one = await launch();
    const text = () => one.page<string>(`document.body.innerText`);
    await app.until(async () => (await text()).includes("Perry isn't running") && one.page<boolean>(`!document.getElementById("start").hidden`), "the not-running screen", 60);
    await one.shot("not-running.png");
    await one.page(`document.getElementById("start").click(), true`);
    await app.until(async () => (await text()).includes("synthetic start failure"), "why it did not start", 60);
    rmSync(join(app.home, "start-fails"));
    await one.page(`document.getElementById("start").click(), true`);
    await app.until(() => readFileSync(join(app.home, "start-asked"), "utf8").trim().split("\n").length === 2, "perry start run again", 20);
    await startServer();
    await app.until(async () => one.signedIn(), "the dashboard once Perry is up", 90);
    assert.deepEqual(readFileSync(join(app.home, "start-asked"), "utf8").trim().split("\n"), ["start", "start"]);
  });

  await step("aRotatedKeySignsInAgain", async () => {
    const next = "desktop-app-e2e-rotated-key";
    await stopServer();
    rotated = spawn("node", [join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", PORT], { cwd: REPO, env: { ...process.env, ...serverEnv, PERRY_HOME: app.home, PERRY_PORT: PORT, DASHBOARD_KEY: next, NODE_ENV: "production" }, stdio: "ignore" });
    try {
      await app.until(healthy, "the server with a new key", 90);
      writeEnv(next);
      await app.until(async () => one.signedIn(), "signed in with the new key", 90);
      await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected with the new key", 60);
    } finally {
      await stopped(rotated);
      writeEnv(KEY);
      await startServer();
    }
    await app.until(async () => one.signedIn(), "signed in with the first key again", 90);
  });

  await step("rotatingFromSettingsKeepsThisWindowSignedIn", async () => {
    const keyInFile = () => /^DASHBOARD_KEY=(.*)$/m.exec(readFileSync(ENV_FILE, "utf8"))![1];
    try {
      await one.main(`d.window().loadURL(${JSON.stringify(`${BASE}/settings/security`)}); return true;`);
      await app.until(async () => one.signedIn(), "Settings", 60);
      await one.page(`window.notReloaded = true`);
      assert.equal(await one.page<number>(`fetch("/api/session/rotate", { method: "POST" }).then((r) => r.status)`), 200);
      assert.notEqual(keyInFile(), KEY);
      // The tray's own reads move to the new key; the page, signed in by the rotation, is left as it is.
      await sleep(5_000);
      await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "connected with the new key", 60);
      assert.ok(await one.page<boolean>(`window.notReloaded === true`), "the page was reloaded");
      assert.ok(await one.signedIn());
    } finally {
      // Back to the first key, also after a failure, as every later check uses it: this window's session
      // ends with the restart, and the app signs it in again.
      await stopServer();
      writeEnv(KEY);
      await startServer();
    }
    await app.until(async () => one.signedIn(), "signed in again", 120);
  });

  await step("withNoTrayTheWindowCarriesTheMenu", async () => {
    await one.quit();
    desktop = one = await launch(["--hidden"], { XDG_CURRENT_DESKTOP: "GNOME" });
    await app.until(async () => Boolean((await one.state())?.visible), "a window although started hidden", 30);
    assert.equal(await one.main<boolean>(`return d.hasTray();`), false);
    assert.equal(await one.main<boolean>(`return Boolean(d.tray());`), false);
    await one.close();
    await one.gone();
    desktop = null;
    await app.until(() => !left(app.home), "no process left once the window closed", 15);
  });

  // --- Hold-to-talk -------------------------------------------------------------------

  await talkSteps({
    step, app, outDir, key: KEY, room, left, stopServer, startServer,
    launch: (env) => launch([], env),
    quitCurrent: async () => { await desktop?.quit().catch(() => {}); desktop = null; },
    use: (next) => { desktop = next as App | null; },
  });

  // --- Another computer ---------------------------------------------------------------

  await step("anotherComputerPairsByCode", async () => {
    await desktop?.quit().catch(() => {});
    desktop = null;
    rmSync(ENV_FILE);
    const laptop = mkdtempSync(join(tmpdir(), "perry-desktop-laptop-"));
    homes.push(laptop);
    const DEVICE_KEY = "desktop-app-e2e-device-key";
    let serverId = "synthetic-server-one";
    let revoked = false;
    let carried = 0;
    const redeemed: Array<Record<string, unknown>> = [];
    const streams = new Set<ServerResponse>();
    const drop = () => { for (const stream of streams) stream.destroy(); streams.clear(); };
    // devices:redeem, /api/version and a device key, which Perry itself gets in another change.
    proxy = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const raw = Buffer.concat(chunks);
        const body = raw.toString("utf8");
        const json = (status: number, value: unknown) => outgoing.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
        const carries = body.includes(DEVICE_KEY) || String(incoming.headers.authorization).includes(DEVICE_KEY) || String(incoming.headers.cookie).includes(DEVICE_KEY);
        if (carries) carried++;
        if (incoming.url === "/api/version") return json(200, { apiVersion: 1, perryVersion: "e2e", commit: "e2e", serverId, name: "Synthetic Perry" });
        if (body.includes(`"devices:redeem"`)) {
          const { args } = JSON.parse(body) as { args: Record<string, unknown> };
          redeemed.push(args);
          return args.code === "ABCD-EFGH" ? json(200, { value: { key: DEVICE_KEY, device: { id: "synthetic-device" } } }) : json(200, { error: "That code is wrong or has expired." });
        }
        if (carries && revoked) return json(401, { error: "Dashboard key refused." });
        const headers = { ...incoming.headers };
        for (const name of ["authorization", "cookie"] as const) if (headers[name]) headers[name] = String(headers[name]).replaceAll(DEVICE_KEY, KEY);
        const rewritten = body.includes(DEVICE_KEY) ? Buffer.from(body.replaceAll(DEVICE_KEY, KEY)) : raw;
        if (rewritten.length) headers["content-length"] = String(rewritten.length);
        const upstream = forward({ host: "127.0.0.1", port: PORT, path: incoming.url, method: incoming.method, headers }, (answer) => {
          outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
          if (incoming.url?.startsWith("/api/backend/events")) streams.add(outgoing);
          answer.pipe(outgoing);
        });
        upstream.on("error", () => outgoing.destroy());
        outgoing.on("close", () => { streams.delete(outgoing); upstream.destroy(); });
        upstream.end(rewritten.length ? rewritten : undefined);
      });
    });
    await new Promise<void>((done) => proxy!.listen(0, "127.0.0.1", done));
    const remote = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;

    desktop = await launch([], { PERRY_HOME: laptop });
    const one = desktop;
    const text = () => one.page<string>(`document.body.innerText`);
    const submit = (code: string) => one.page(`document.getElementById("address").value = ${JSON.stringify(remote)}; document.getElementById("code").value = ${JSON.stringify(code)}; document.getElementById("pairing").requestSubmit(), true`);
    await app.until(async () => (await text()).includes("Pair with your Perry"), "the pairing screen", 60);
    await submit("WRNG-CODE");
    await app.until(async () => (await text()).includes("That code is wrong or has expired."), "why it did not pair", 30);
    await one.shot("pairing.png");
    await submit("ABCD-EFGH");
    await app.until(async () => one.signedIn(remote), "the dashboard on the paired computer", 90);
    const file = join(laptop, "desktop.json");
    const saved = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    assert.equal(saved().key, DEVICE_KEY);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(redeemed.at(-1)?.kind, "desktop");
    assert.ok(!JSON.stringify(saved()).includes(KEY), "the owner key never came here");
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "live updates", 30);

    // Another Perry at the same address: it never sees the key.
    await one.close();
    await app.until(async () => (await one.state()) === null, "closed", 10);
    await sleep(1_500);
    serverId = "synthetic-server-two";
    carried = 0;
    drop();
    await app.until(async () => (await one.titles()).includes("A different Perry answers"), "the tray saying so", 60);
    await one.click("Open Perry");
    await app.until(async () => (await text()).includes("A different Perry answers here"), "the screen saying so", 30);
    await sleep(5_000);
    // Talking, too: nothing is asked of it, and no key is sent.
    await one.click("Talk to Perry");
    await sleep(2_500);
    assert.equal(carried, 0, "requests that carried the key to the other Perry");
    await one.click("Cancel talking");

    // The device is removed: the key is wiped and it asks to pair again.
    serverId = "synthetic-server-one";
    await app.until(async () => one.main<boolean>(`return d.status() === "connected";`), "its own Perry again", 90);
    revoked = true;
    drop();
    await app.until(async () => (await text()).includes("This computer was removed from Perry."), "back to pairing", 90);
    assert.equal(saved().key, undefined);
    assert.ok(!appOutput.includes(DEVICE_KEY), "the device key in the app's output");
    await one.quit();
    desktop = null;
    return { redeemed: Object.keys(redeemed.at(-1)!) };
  });

  await step("theKeyIsInNoOutputOrLog", async () => {
    const logs = join(app.home, "logs");
    const files = existsSync(logs) ? readdirSync(logs).map((name) => readFileSync(join(logs, name), "utf8")) : [];
    assert.ok(![appOutput, app.logs.server, app.logs.runner, ...files].some((text) => text.includes(KEY)));
  });
} catch (error) {
  app.notes.stoppedAt = String(error instanceof Error ? error.stack ?? error.message : error);
  app.check("ranToTheEnd", false);
} finally {
  await (desktop as App | null)?.quit().catch(() => {});
  for (const child of running) child.kill("SIGKILL");
  (rotated as ChildProcess | null)?.kill("SIGTERM");
  const stoodIn = proxy as ReturnType<typeof createServer> | null;
  stoodIn?.closeAllConnections();
  stoodIn?.close();
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes("artifacts/desktop-app/run.ts")) rmSync(ENV_FILE);
  await sleep(1_000);
  app.check("noAppProcessLeft", homes.every((home) => !left(home)));
  app.notes.appOutput = appOutput.split("\n").filter(Boolean).slice(-60).map((line) => line.replaceAll(REPO, "<repo>"));
  app.notes.notifications = notes_.map((note) => ({ event: note.event, id: note.id, title: note.title }));
  for (const home of homes.slice(1)) rmSync(home, { recursive: true, force: true });
  const passed = await app.finish({ platform: process.platform });
  for (const child of helpers.reverse()) child.kill("SIGTERM");
  await sleep(500);
  rmSync(room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(passed ? 0 : 1);
}
