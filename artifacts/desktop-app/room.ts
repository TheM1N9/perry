/**
 * What the desktop app's end-to-end checks share (run.ts here, ../apps-integration): a display, a session bus and
 * a stand-in notification daemon of their own (Xvfb, dbus-daemon, notifications.py), and the real desktop app
 * (`pet/` with `--desktop`) started against a Perry and driven through the inspector. See README.md.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as listener } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { REPO, sleep, type perry } from "../engine-acp/harness";

export const electron = createRequire(join(REPO, "pet", "package.json"))("electron") as unknown as string;
/** The same program under another name, which Electron takes for an installed app (app.isPackaged). */
export function installedElectron() {
  const program = join(dirname(electron), "perry-installed");
  if (!existsSync(program)) linkSync(electron, program);
  return program;
}
export const SCREEN = { width: 1600, height: 1000 };

export const freePort = () => new Promise<number>((done) => { const probe = listener().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)); }); });

export type Note = { event: string; id: number; title?: string; body?: string; actions?: string[]; key?: string };
type State = { url: string; visible: boolean; focused: boolean; loading: boolean; bounds: { x: number; y: number; width: number; height: number } } | null;
type Item = { label: string | null; type: string | null; enabled: boolean; checked: boolean; sub: string[] | null };

/**
 * A display, a session bus and a notification daemon of its own. Takes the owner's session out of this process's
 * environment and points HOME and the XDG folders into the room, so whatever starts after it (Perry too) uses them.
 */
export async function openRoom() {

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
  // However this ends, also when a helper or Perry does not start (before the try below): nothing of the room is left.
  process.on("exit", () => {
    for (const child of helpers) child.kill("SIGKILL");
    rmSync(room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });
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

  const notes_: Note[] = [];
  const daemon = spawn("python3", ["-I", join(REPO, "artifacts", "desktop-app", "notifications.py")], { stdio: ["pipe", "pipe", "inherit"] });
  helpers.push(daemon);
  createInterface({ input: daemon.stdout! }).on("line", (line) => notes_.push(JSON.parse(line) as Note));

  const shown = () => notes_.filter((note) => note.event === "shown");
  const press = (note: Note) => daemon.stdin!.write(`click ${note.id}\n`);
  /** One of a notification's buttons, by its key (Notify lists keys and labels in turn in `actions`). */
  const act = (note: Note, key: string) => daemon.stdin!.write(`action ${note.id} ${key}\n`);
  return { room, dirs, helpers, notes: notes_, shown, press, act, speechFile };
}
export type Room = Awaited<ReturnType<typeof openRoom>>;

type Perry = Pick<Awaited<ReturnType<typeof perry>>, "BASE" | "home" | "until">;

/** The desktop app against `app`'s Perry, in `room`; screenshots go to `outDir`. */
export function desktopApps({ room, dirs, shown, speechFile }: Room, app: Perry, outDir: string) {
  const PORT = new URL(app.BASE).port;
  const { BASE } = app;

  let appOutput = "";
  const running = new Set<ChildProcess>();
  const appEnv = (more: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH, LANG: "C.UTF-8", HOME: dirs.home, XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_CACHE_HOME: dirs.cache, XDG_RUNTIME_DIR: dirs.run, XDG_SESSION_TYPE: "x11",
    DISPLAY: process.env.DISPLAY, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS, PERRY_HOME: app.home, PERRY_PORT: PORT,
    // No key hook, and no speech model to download.
    PERRY_PET_FAKE_KEYS: "1", PERRY_PET_FAKE_MIC: speechFile, PERRY_VOICE_MODEL: "/nonexistent/perry-e2e-model", PERRY_MODELS_DIR: dirs.models, ...more,
  });


  async function launch(args: string[] = [], env: Record<string, string | undefined> = {}, appDir = join(REPO, "pet"), program = electron) {
    const [inspect, devtools] = [await freePort(), await freePort()];
    const child = spawn(program, [`--inspect=127.0.0.1:${inspect}`, "--ozone-platform=x11", appDir, "--desktop", ...args], {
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
    const click = async (label: string) => {
      const at = (await main<string[]>(`globalThis.shownMenu = electron.Menu.buildFromTemplate(d.menu()).items.flatMap((i) => [i, ...(i.submenu?.items ?? [])]); return globalThis.shownMenu.map((i) => i.enabled ? i.label : "");`)).findIndex((shown) => shown.startsWith(label));
      if (at < 0) throw new Error(`no item to click: ${label}`);
      // By its place in the menu just read: no label goes into the script.
      return main<boolean>(`const item = globalThis.shownMenu[${at}]; setTimeout(() => item.click(), 20); return true;`);
    };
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

  /** Another `perry desktop` while one runs: it hands over and exits. */
  async function again(args: string[] = []) {
    const child = spawn(electron, ["--ozone-platform=x11", join(REPO, "pet"), "--desktop", ...args], { env: appEnv(), stdio: "ignore" });
    running.add(child);
    const code = await Promise.race([new Promise((done) => child.once("exit", done)), sleep(15_000).then(() => "still running")]);
    child.kill("SIGKILL");
    running.delete(child);
    return code;
  }

  /** Processes whose command line names `text` (Electron's helpers name their profile folder). */
  const processes = (text: string) => spawnSync("pgrep", ["-fa", text], { encoding: "utf8" }).stdout.trim();
  /** Processes still holding this check's Perry folder. */
  const left = (home: string) => processes(join(home, "pet-window"));
  /** The files under these folders with `secret` in them. */
  function filesHolding(secret: string, ...folders: string[]): string[] {
    return folders.flatMap((folder) => readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => join(folder, name)))
      .filter((file) => lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file).includes(secret))
      .map((file) => file.replace(room, "<tmp>"));
  }

  async function notification(after: number, title: string): Promise<Note> {
    let found: Note | undefined;
    await app.until(() => Boolean(found = shown().slice(after).find((note) => note.title === title)), `a "${title}" notification`, 45);
    return found!;
  }

  return { launch, again, appEnv, output: () => appOutput, running, processes, left, filesHolding, notification };
}
export type DesktopApp = Awaited<ReturnType<ReturnType<typeof desktopApps>["launch"]>>;
