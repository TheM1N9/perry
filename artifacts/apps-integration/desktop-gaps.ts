/**
 * The desktop app's gaps from coverage.md, end to end: windows the dashboard opens (E56, E69), downloads (E57), and
 * a question in any running chat (not only the first ten). One throwaway Perry, the real desktop app (`pet/` with
 * `--desktop`) in the room of ../desktop-app/room.ts, signed in with the owner key from a throwaway .env.local.
 * The runner drives the fake Grok agent (../engine-acp/fake-agent.ts); no model is called.
 *   bun artifacts/apps-integration/desktop-gaps.ts <outDir>
 *
 * What could go wrong, each a check below:
 * - A link inside a window the dashboard opened loads another site in the app, with the dashboard's cookies, or
 *   opens nothing at all (childWindowLinksOpenInTheBrowser).
 * - That window stays up after the main one is closed, or after the app is turned off (childWindowsCloseWithTheMain).
 * - A file from Perry asks where to save it, lands nowhere, overwrites one of the same name, or says nothing
 *   when done; a click on what it says opens nothing (downloadGoesToDownloadsAndSaysSo).
 * - A window opened only to fetch a file is left blank on screen (aWindowOpenedForAFileClosesAfterIt).
 * - A question in a chat past the tenth running one is never notified (aQuestionInAnyRunningChatIsNotified).
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { desktopApps, openRoom, type DesktopApp } from "../desktop-app/room";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "desktop-gaps"));
mkdirSync(OUT, { recursive: true });
if (process.platform !== "linux") throw new Error("This check is Linux only (see ../desktop-app/README.md).");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");

const room = await openRoom();
const { dirs, helpers, shown, press } = room;

// `xdg-open` is what Electron's shell.openExternal and shell.openPath run on Linux: here it only writes down what it was given.
const bin = join(room.room, "bin");
const opened = join(room.room, "opened.txt");
mkdirSync(bin);
writeFileSync(join(bin, "xdg-open"), `#!/bin/sh\nprintf '%s\\n' "$1" >> "${opened}"\n`);
chmodSync(join(bin, "xdg-open"), 0o755);
const openedSoFar = () => existsSync(opened) ? readFileSync(opened, "utf8").split("\n").filter(Boolean) : [];

const app = await perry({
  name: "desktop-gaps", outDir: OUT, engine: "grok",
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
  env: {
    PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
  },
});
const { KEY, BASE, until, call } = app;
const PORT = new URL(BASE).port;
const { launch, output, running, left, notification } = desktopApps(room, app, OUT);
let DOWNLOADS = join(dirs.home, "Downloads");

const step = async (name: string, run: () => Promise<unknown>) => {
  try { app.check(name, true, await run()); }
  catch (error) { app.check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};

/** A file attached to a message in a new chat, as the dashboard's composer does: uploaded to storage, then attached. */
async function attachment(name: string, text: string) {
  const chat = await call<string>("dashboard:createChat", { key: KEY });
  const url = await call<string>("dashboard:generateUploadUrl", { key: KEY });
  const uploaded = await fetch(new URL(url, BASE), { method: "POST", headers: { "content-type": "text/plain" }, body: text });
  const { storageId } = await uploaded.json() as { storageId: string };
  const id = await call<string>("dashboard:attachStorage", { key: KEY, conversationId: chat, messageKey: "gaps", storageId, name, mime: "text/plain" });
  await call("dashboard:sendChat", { key: KEY, id: chat, text: "a file", attachmentIds: [id], messageKey: "gaps" });
  return id;
}

let desktop: DesktopApp | null = null;
try {
  writeFileSync(ENV_FILE, `# written by artifacts/apps-integration/desktop-gaps.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "production server", 120);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "runner online with Grok", 120);
  desktop = await launch([], { PATH: `${bin}:${process.env.PATH}` });
  const one = desktop;
  await until(() => one.signedIn(), "a signed-in dashboard", 90);
  const children = () => one.main<Array<{ url: string; visible: boolean }>>(`return d.pages().children().map((w) => ({ url: w.webContents.getURL(), visible: w.isVisible() }));`);
  /** Run in the newest window the dashboard opened. */
  const inChild = <T>(script: string) => one.main<T>(`const w = d.pages().children().at(-1); return await w.webContents.executeJavaScript(${JSON.stringify(script)});`);

  await step("childWindowLinksOpenInTheBrowser", async () => {
    await one.page(`window.open(location.origin + "/settings", "_blank"), true`);
    await until(async () => (await children()).some((w) => w.url.startsWith(`${BASE}/settings`)), "a window of the app's on Perry's settings", 30);
    // A link inside it to another site: the browser opens it; the window stays on Perry.
    const before = openedSoFar().length;
    await inChild(`location.href = "https://example.com/from-a-preview"; true`);
    await until(() => openedSoFar().slice(before).some((line) => line === "https://example.com/from-a-preview"), "the link handed to the browser", 20);
    await inChild(`window.open("https://example.org/new-window", "_blank"), true`);
    await until(() => openedSoFar().slice(before).some((line) => line === "https://example.org/new-window"), "a new window's link handed to the browser", 20);
    await sleep(1_000);
    const now = await children();
    assert.equal(now.length, 1, "no window was made for the other sites");
    assert.ok(now[0].url.startsWith(BASE), `the window left Perry: ${now[0].url}`);
    // Perry's own pages may still open from it, in the app.
    await inChild(`window.open(location.origin + "/board", "_blank"), true`);
    await until(async () => (await children()).length === 2, "a window from the window, on Perry", 20);
    return { opened: openedSoFar().slice(before), windows: (await children()).map((w) => w.url.replace(BASE, "")) };
  });

  await step("childWindowsCloseWithTheMain", async () => {
    assert.ok((await children()).length >= 1);
    await one.close();
    await until(async () => (await one.state()) === null, "the main window closed", 10);
    await until(async () => (await children()).length === 0, "the windows it opened closed with it", 10);
    const windows = await one.main<number>(`return electron.BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible()).length;`);
    assert.equal(windows, 0, "a window still on screen");
    await one.click("Open Perry");
    await until(() => one.signedIn(), "signed in again", 60);
    return { windowsLeft: windows };
  });

  await step("downloadGoesToDownloadsAndSaysSo", async () => {
    DOWNLOADS = await one.main<string>(`return electron.app.getPath("downloads");`);
    const id = await attachment("perry-notes.txt", "first");
    const before = shown().length;
    const status = await one.page<number>(`fetch(location.origin + "/api/media/${id}?download").then((r) => r.status)`);
    assert.equal(status, 200, "the file is served to the window");
    const download = `fetch(location.origin + "/api/media/${id}?download").then(() => { const a = document.createElement("a"); a.href = "/api/media/${id}?download"; a.download = ""; document.body.append(a); a.click(); a.remove(); return true; })`;
    await one.page(download);
    await until(() => existsSync(join(DOWNLOADS, "perry-notes.txt")), "the file in Downloads", 30);
    const note = await notification(before, "Downloaded");
    assert.equal(note.body, "perry-notes.txt");
    assert.equal(readFileSync(join(DOWNLOADS, "perry-notes.txt"), "utf8"), "first");
    // The same name again keeps the first.
    await one.page(download);
    await until(() => existsSync(join(DOWNLOADS, "perry-notes (1).txt")), "a second copy beside the first", 30);
    // Its notification opens the file.
    const was = openedSoFar().length;
    press(note);
    await until(() => openedSoFar().slice(was).includes(join(DOWNLOADS, "perry-notes.txt")), "the file opened from the notification", 20);
    return { files: readdirSync(DOWNLOADS).sort(), notification: note.body };
  });

  await step("aWindowOpenedForAFileClosesAfterIt", async () => {
    const id = await attachment("from-a-window.txt", "second");
    await one.page(`window.open(location.origin + "/api/media/${id}?download", "_blank"), true`);
    await until(() => existsSync(join(DOWNLOADS, "from-a-window.txt")), "the file in Downloads", 30);
    await until(async () => (await children()).length === 0, "the blank window it was fetched in closed", 20);
    return { files: readdirSync(DOWNLOADS).sort() };
  });

  await step("aQuestionInAnyRunningChatIsNotified", async () => {
    // The oldest of twelve busy chats is the one whose reply runs (Grok runs one at a time); the other eleven wait
    // behind it, newer, so it is listed last: the app used to look in the first ten only.
    await one.close();
    await until(async () => (await one.state()) === null, "the window gone", 10);
    const asking = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:sendChat", { key: KEY, id: asking, text: "QUIET 90" });
    await until(() => app.turnsOf(asking).some((turn) => turn.status === "running"), "a running turn", 60);
    for (let i = 0; i < 11; i++) {
      await sleep(20);
      await call("dashboard:sendChat", { key: KEY, id: await call<string>("dashboard:createChat", { key: KEY }), text: `QUIET 5 waiting ${i}` });
    }
    type Listed = { id: string; status: string };
    const busy = (await call<Listed[]>("dashboard:listChats", { key: KEY })).filter((chat) => chat.status === "running" || chat.status === "needs-approval");
    assert.ok(busy.length >= 12 && busy.findIndex((chat) => chat.id === asking) >= 10, `the asking chat is not past the tenth busy one: ${busy.findIndex((chat) => chat.id === asking)} of ${busy.length}`);
    const before = shown().length;
    const { token } = JSON.parse(readFileSync(join(app.home, "runner.json"), "utf8")) as { token: string };
    await call("questions:request", { token, turnId: app.turnsOf(asking).find((turn) => turn.status === "running")!._id, nativeId: "desktop-gaps-question", questions: [{ id: "which", header: "Which", question: "Which one should go first?", options: [{ label: "This one", description: "" }] }] });
    const note = await notification(before, "Perry has a question");
    assert.equal(note.body, "Which one should go first?");
    press(note);
    await until(async () => (await one.state())?.url === `${BASE}/chat/${asking}`, "the question's chat", 60);
    return { busyChats: busy.length, askingChatListedAt: busy.findIndex((chat) => chat.id === asking) };
  });

  await step("theKeyIsInNoOutput", async () => {
    assert.ok(!output().includes(KEY));
  });
} catch (error) {
  app.notes.stoppedAt = String(error instanceof Error ? error.stack ?? error.message : error);
  app.check("ranToTheEnd", false);
} finally {
  await desktop?.quit().catch(() => {});
  for (const child of running) child.kill("SIGKILL");
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes("desktop-gaps.ts")) rmSync(ENV_FILE);
  await sleep(1_000);
  app.check("noAppProcessLeft", !left(app.home));
  app.notes.appOutput = output().split("\n").filter(Boolean).slice(-40).map((line) => line.replaceAll(REPO, "<repo>"));
  const passed = await app.finish({ platform: process.platform });
  for (const child of helpers.reverse()) child.kill("SIGTERM");
  process.exit(passed ? 0 : 1);
}
