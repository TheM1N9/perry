/**
 * One desktop app: the Notetaker, the pet and `perry start` in one Electron process. See README.md.
 *   bun artifacts/one-app/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { desktopApps, electron, openRoom, type DesktopApp } from "../desktop-app/room";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: bun artifacts/one-app/run.ts <outDir>");
if (process.platform !== "linux") throw new Error("This check is Linux only (see README.md).");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");

const desktopRoom = await openRoom();
const { room, dirs, helpers, shown } = desktopRoom;

// What the app hears in place of a microphone: a public-domain recording of speech, pinned by checksum (as
// artifacts/meetings and the hold-to-talk check use). Never this computer's microphone.
const SPEECH = { url: "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav", sha256: "aa81c2552465568567e670f3823117e633900d16bd6202346a72f3c8464c74c8" };
const speechFile = join(room, "speech.wav");
const speech = Buffer.from(await (await fetch(SPEECH.url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
assert.equal(createHash("sha256").update(speech).digest("hex"), SPEECH.sha256, "the speech sample changed");
writeFileSync(speechFile, speech);
// Whisper tiny, the smallest real model: this checks the path, not the default model's accuracy or speed.
const models = process.env.PERRY_E2E_MODELS ?? join(room, "speech-models");
mkdirSync(models, { recursive: true });

const serverEnv = {
  PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
};
const app = await perry({
  name: "one-app", outDir, engine: "grok", env: serverEnv,
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
});
const PORT = new URL(app.BASE).port;
const { KEY, BASE } = app;
const healthy = () => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false);

const { launch, appEnv, output, running, processes, left, notification } = desktopApps(desktopRoom, app, outDir);
const APP_ENV = { PERRY_PET_FAKE_MIC: speechFile, PERRY_VOICE_MODEL: "onnx-community/whisper-tiny", PERRY_MODELS_DIR: models };

const step = async (name: string, run: () => Promise<unknown>) => {
  try { app.check(name, true, await run()); }
  catch (error) { app.check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};

/** The app's Electron main processes, from this checkout's pet/: its helpers say --type=, the app itself does not. */
const mainProcesses = () => spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).stdout.split("\n")
  .filter((line) => line.includes(` ${join(REPO, "pet")} `) || line.endsWith(` ${join(REPO, "pet")}`))
  .filter((line) => !line.includes("--type=") && line.includes(electron))
  .map((line) => Number(line.trim().split(" ")[0]));
const desktopJson = () => JSON.parse(readFileSync(join(app.home, "desktop.json"), "utf8")) as { pet?: boolean; holder?: { pid: number; desktop: boolean; packaged: boolean }; installed?: unknown };
const petPages = (one: DesktopApp) => one.main<string[]>(`return electron.webContents.getAllWebContents().map((w) => w.getURL().split("#")[0]).filter((url) => url.endsWith("/pet"));`);
type Meeting = { _id: string; status: string; segments: number; noteId?: string; device?: string; title: string };
// The menu's Notetaker items, as pet/main.js names them: title case on macOS, sentence case elsewhere.
const MAC = process.platform === "darwin";
const TAKE_NOTES = MAC ? "Take Meeting Notes" : "Take meeting notes";
const STOP_NOTES = MAC ? "Stop Notes" : "Stop notes";
const MEETINGS = MAC ? "Meetings…" : "Meetings";
const meetingRow = (id: string) => app.rows("meetings").find((row) => row._id === id) as Meeting | undefined;
const transcriptOf = async (id: string) => (await app.call<Array<{ text: string }>>("meetings:transcript", { key: KEY, id })).map((s) => s.text).join(" ");
/** Once the write-up is done or has given up. */
const settled = (id: string) => ["done", "failed"].includes(meetingRow(id)?.status ?? "");

/** As the dashboard's Take notes does, then its Stop: the app answers, and writes the notes down. */
async function takeNotes(one: DesktopApp, label: string) {
  const asked = await app.call<{ id: string } | { error: string }>("meetings:ask", { key: KEY, title: label });
  assert.ok("id" in asked, `the dashboard was told: ${"error" in asked ? asked.error : ""}`);
  const { id } = asked;
  await app.until(() => meetingRow(id)?.status === "listening", "the app listening", 60);
  // The first download of Whisper tiny can take a while; after that a phrase is written down in seconds.
  await app.until(async () => /country/i.test(await transcriptOf(id)), "the fake microphone's words in the transcript", 240);
  const heard = await transcriptOf(id);
  assert.deepEqual(await petPages(one), [], "the pet's window came up for it");
  await app.call("meetings:stop", { key: KEY, id });
  await app.until(() => meetingRow(id)?.status === "writing", "the meeting handed over for its write-up", 90);
  await app.until(() => one.main<boolean>(`return globalThis.perryOneApp.meeting().phase === "off";`), "the Notetaker off", 60);
  // The write-up is a runner's with a quick-turn engine; the fake Grok has none, so the check writes it up as one
  // would (as artifacts/apps-push does), from what the claim hands it: the words the app heard.
  const token = String(app.rows("runners")[0]?.token ?? "");
  const claim = await app.call<{ claim: string; transcript: string } | null>("meetings:claimNotes", { token, id });
  assert.ok(claim, "the notes could not be claimed");
  assert.match(claim.transcript, /country/i, "the write-up was not handed what was heard");
  await app.call("meetings:finishNotes", { token, id, claim: claim.claim, title: label, markdown: `## Summary\n\n${claim.transcript.slice(0, 400)}` });
  await app.until(() => settled(id), "the notes written", 60);
  const row = meetingRow(id)!;
  const note = row.noteId ? app.rows("notes").find((n) => n._id === row.noteId) as { content?: string } | undefined : undefined;
  assert.equal(row.status, "done", `the write-up ended as ${row.status}`);
  assert.ok((note?.content ?? "").trim().length > 0, "the notes page is empty");
  return { id, heard: heard.slice(0, 200), notes: (note?.content ?? "").slice(0, 300) };
}

let desktop: DesktopApp | null = null;
try {
  writeFileSync(ENV_FILE, `# written by artifacts/one-app/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
  app.start("server");
  await app.until(healthy, "production server", 120);
  app.start("runner");
  await app.until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "runner online with Grok", 120);
  await app.call("installation:setDefaultAccess", { access: "supervised" });

  desktop = await launch([], APP_ENV);
  const one = desktop;
  await app.until(() => one.main<boolean>(`return d.status() === "connected";`), "the app connected", 60);

  await step("thePetIsOffAndPerryStillSeesTheApp", async () => {
    assert.equal(await one.main<boolean>(`return globalThis.perryOneApp.petOn();`), false);
    assert.deepEqual(await petPages(one), []);
    // With no pet page, the app checks in itself: the dashboard's Take notes has a computer to ask.
    await app.until(() => app.rows("petPresence").length > 0, "a check-in from the app", 60);
    const shortcuts = await app.call<{ pet: { running: boolean } }>("dashboard:getShortcuts", { key: KEY });
    assert.equal(shortcuts.pet.running, true);
    const titles = await one.titles();
    for (const label of [TAKE_NOTES, MEETINGS, "Show pet"]) assert.ok(titles.includes(label), `missing: ${label}`);
    return { titles };
  });

  await step("aMeetingRecordsAndWritesNotesWithOnlyTheApp", async () => {
    const before = mainProcesses();
    const result = await takeNotes(one, "One app check");
    assert.deepEqual(mainProcesses(), before, "another Electron started");
    await one.click("Open Perry");
    await app.until(() => one.signedIn(), "the window signed in", 60);
    await one.main(`d.window().webContents.loadURL(${JSON.stringify(`${BASE}/meetings/`)} + ${JSON.stringify(result.id)}); return true;`);
    await app.until(async () => (await one.page<string>(`document.body.innerText`)).includes("One app check"), "the meeting's page", 30);
    await sleep(1_500);
    await one.shot("meeting-notes.png");
    return result;
  });

  await step("theMenuStartsAndStopsTheNotetaker", async () => {
    await one.click(TAKE_NOTES);
    await app.until(async () => (await one.titles()).includes(STOP_NOTES), "Stop notes in the menu", 60);
    const id = await one.main<string>(`return globalThis.perryOneApp.meeting().id;`);
    assert.deepEqual(await petPages(one), [], "the pet's window came up for it");
    await one.click(STOP_NOTES);
    await app.until(async () => (await one.titles()).includes(TAKE_NOTES), "Take meeting notes again", 60);
    // Seconds of the fake microphone, or none: handed over for its write-up, or given up as empty.
    await app.until(() => settled(id) || meetingRow(id)?.status === "writing", "that meeting ended", 90);
    return { id, status: meetingRow(id)?.status };
  });

  await step("thePetTogglesInTheSameProcess", async () => {
    const pid = await one.main<number>(`return process.pid;`);
    await one.click("Show pet");
    await app.until(async () => (await petPages(one)).includes(`${BASE}/pet`), "the pet's window", 60);
    assert.equal(await one.main<number>(`return process.pid;`), pid);
    assert.deepEqual(mainProcesses(), [pid]);
    assert.equal(desktopJson().pet, true);
    const withPet = await one.titles();
    assert.ok(withPet.includes("Pet") && withPet.includes(TAKE_NOTES));
    await one.click("Show pet");
    await app.until(async () => (await petPages(one)).length === 0, "the pet's window gone", 30);
    assert.equal(desktopJson().pet, false);
    return { pid };
  });

  await step("noLeakAfterTogglingThePet50Times", async () => {
    const measure = () => one.main<{ heap: number; listeners: Record<string, number>; contents: number; windows: number }>(`
      const v8 = process.getBuiltinModule("node:v8"), vm = process.getBuiltinModule("node:vm");
      v8.setFlagsFromString("--expose_gc");
      const gc = vm.runInNewContext("gc");
      for (let i = 0; i < 3; i++) { gc(); await new Promise((done) => setTimeout(done, 100)); }
      const count = (emitter) => emitter.eventNames().reduce((sum, name) => sum + emitter.listenerCount(name), 0);
      return {
        heap: process.memoryUsage().heapUsed,
        listeners: { ipcMain: count(electron.ipcMain), app: count(electron.app), screen: count(electron.screen), powerMonitor: count(electron.powerMonitor), nativeTheme: count(electron.nativeTheme) },
        contents: electron.webContents.getAllWebContents().length, windows: electron.BrowserWindow.getAllWindows().length,
      };`);
    // Once, so what loads the first time only (the pet's page in the cache, lazy modules) is not counted as a leak.
    const toggle = async () => {
      await one.main(`globalThis.perryDesktop.inspect().menu().find((i) => i.label === "Show pet").click({ checked: true }); return true;`);
      await app.until(() => one.main<boolean>(`return electron.webContents.getAllWebContents().some((w) => w.getURL().split("#")[0].endsWith("/pet") && !w.isLoading());`), "the pet's page", 60);
      await one.main(`globalThis.perryDesktop.inspect().menu().find((i) => i.label === "Show pet").click({ checked: false }); return true;`);
      await app.until(async () => (await petPages(one)).length === 0, "the pet gone", 30);
    };
    await toggle();
    await sleep(2_000);
    const before = await measure();
    for (let i = 0; i < 50; i++) await toggle();
    await sleep(3_000);
    const after = await measure();
    assert.deepEqual(after.listeners, before.listeners, "listeners left behind");
    assert.equal(after.contents, before.contents, "web contents left behind");
    assert.equal(after.windows, before.windows, "windows left behind");
    const grewMb = (after.heap - before.heap) / 1024 / 1024;
    assert.ok(grewMb < 8, `the main process's heap grew ${grewMb.toFixed(1)} MB over 50 toggles`);
    return { before, after, grewMb: Number(grewMb.toFixed(2)) };
  });

  await step("closingTheWindowKeepsMeetingsAndNotificationsAlive", async () => {
    await one.close();
    await app.until(async () => (await one.state()) === null, "the window closed", 15);
    assert.ok(await one.main<boolean>(`return Boolean(d.tray());`), "no tray");
    // A notification still comes: an approval, asked of the real runner.
    const from = shown().length;
    const chat = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:sendChat", { key: KEY, id: chat, text: "RUN echo one-app-check" });
    const note = await notification(from, "Perry needs your approval");
    const result = await takeNotes(one, "Window closed");
    assert.equal(await one.state(), null, "the window came back for it");
    return { notification: note.title, meeting: result };
  });

  await step("perryStartStartsNoSecondElectron", async () => {
    const pid = await one.main<number>(`return process.pid;`);
    const holder = desktopJson().holder;
    assert.equal(holder?.pid, pid);
    assert.equal(holder?.desktop, true);
    // As if `perry pet` had him start at login, which is when `perry start` starts him too (scripts/pet.ts).
    const own = createHash("sha256").update(app.home).digest("hex").slice(0, 8);
    const autostart = join(dirs.config, "autostart", `perry-pet-${own}.desktop`);
    mkdirSync(join(dirs.config, "autostart"), { recursive: true });
    writeFileSync(autostart, "[Desktop Entry]\nType=Application\nName=Perry pet (one-app check)\nExec=false\n");
    const resume = () => spawnSync(process.execPath, ["-e", `await (await import(${JSON.stringify(join(REPO, "scripts", "pet.ts"))})).resume();`], {
      cwd: REPO, env: appEnv(), encoding: "utf8", timeout: 60_000,
    });
    try {
      const ran = resume();
      assert.equal(ran.status, 0, ran.stderr);
      await sleep(5_000);
      assert.deepEqual(mainProcesses(), [pid], "a second Electron is running");
      assert.deepEqual(await petPages(one), [], "the pet was turned on");
      // An older `perry start`, which launches him from the checkout regardless: the lock hands it to the app and it exits.
      const old = spawn(electron, ["--ozone-platform=x11", join(REPO, "pet"), "--resume"], { env: appEnv(APP_ENV), stdio: "ignore" });
      const code = await Promise.race([new Promise((done) => old.once("exit", done)), sleep(15_000).then(() => "still running")]);
      old.kill("SIGKILL");
      assert.equal(code, 0);
      assert.deepEqual(mainProcesses(), [pid]);
      assert.deepEqual(await petPages(one), [], "the pet was turned on");
      // `perry stop`: the app stays (it says Perry stopped, and starts him from its menu).
      const stop = spawn(electron, ["--ozone-platform=x11", join(REPO, "pet"), "--quit", "--keep-app"], { env: appEnv(APP_ENV), stdio: "ignore" });
      await Promise.race([new Promise((done) => stop.once("exit", done)), sleep(15_000)]);
      stop.kill("SIGKILL");
      await sleep(2_000);
      assert.deepEqual(mainProcesses(), [pid], "perry stop quit the app");

      // Not running, with an installed app recorded: `perry start` opens that app, in its tray, and only it.
      await one.quit();
      desktop = null;
      await app.until(() => mainProcesses().length === 0, "the app gone", 20);
      assert.equal(desktopJson().holder, undefined);
      const file = join(app.home, "desktop.json");
      const kept = readFileSync(file, "utf8");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(kept), installed: { program: electron, args: ["--ozone-platform=x11", join(REPO, "pet"), "--desktop", "--hidden"] } }));
      const started = resume();
      assert.equal(started.status, 0, started.stderr);
      await app.until(() => mainProcesses().length === 1 && desktopJson().holder?.desktop === true, "the installed app running", 60);
      await sleep(3_000);
      const now = mainProcesses();
      assert.equal(now.length, 1, "more than one Electron");
      const second = resume();
      assert.equal(second.status, 0, second.stderr);
      await sleep(4_000);
      assert.deepEqual(mainProcesses(), now, "perry start started another");
      process.kill(now[0], "SIGTERM");
      await app.until(() => mainProcesses().length === 0, "that app gone", 20);
      return { pid, installedAppPid: now[0] };
    } finally {
      rmSync(autostart, { force: true });
    }
  });
} catch (error) {
  app.notes.stoppedAt = String(error instanceof Error ? error.stack ?? error.message : error);
  app.check("ranToTheEnd", false);
} finally {
  await (desktop as DesktopApp | null)?.quit().catch(() => {});
  for (const child of running as Set<ChildProcess>) child.kill("SIGKILL");
  for (const pid of mainProcesses()) { try { process.kill(pid, "SIGKILL"); } catch { /* Already gone. */ } }
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes("artifacts/one-app/run.ts")) rmSync(ENV_FILE);
  await sleep(1_000);
  app.check("noAppProcessLeft", !left(app.home) && !processes(join(dirs.config, "perry-pet")));
  app.notes.appOutput = output().split("\n").filter(Boolean).slice(-60).map((line) => line.replaceAll(REPO, "<repo>"));
  const passed = await app.finish({ platform: process.platform });
  for (const child of helpers.reverse()) child.kill("SIGTERM");
  await sleep(500);
  rmSync(room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(passed ? 0 : 1);
}
