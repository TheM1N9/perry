/**
 * Dogfooding Perry in the desktop app, for friction-log.md: a fresh Perry and the fake engine, walked through as a
 * brand-new user and then as a daily one, with a screenshot at each step and the times that matter.
 *   bun artifacts/ux-friction/walk.ts <outDir>
 * The screenshots land in <outDir> as PNG; README.md says how the ones the log keeps were made small.
 * The phone's half of the walk is artifacts/apps-integration/run.ts's screenshots (pairing, sending, approving).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { desktopApps, openRoom, type DesktopApp } from "../desktop-app/room";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: bun artifacts/ux-friction/walk.ts <outDir>");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the walk in one without.");
mkdirSync(outDir, { recursive: true });

const room = await openRoom();
const app = await perry({
  name: "ux-friction", outDir, engine: "grok",
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "" },
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
});
const { KEY, BASE } = app;
writeFileSync(ENV_FILE, `# written by artifacts/ux-friction/walk.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${new URL(BASE).port}\n`, { mode: 0o600 });
const apps = desktopApps(room, app, outDir);
const log: Array<{ step: string; shot?: string; ms?: number; text?: string; note?: string }> = [];
const step = (entry: (typeof log)[number]) => { log.push(entry); console.log(JSON.stringify(entry)); writeFileSync(join(outDir, "walk.json"), `${JSON.stringify(log, null, 2)}\n`); };

let one: DesktopApp | null = null;
/** A value as a JavaScript literal inside code the page or the app runs: JSON, with the characters that could end a script or a line escaped. */
const literal = (value: unknown) => JSON.stringify(value).replace(/[<>\/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const text = () => one!.page<string>(`document.body.innerText`).catch(() => "");
/** The processes listening on Perry's port: Perry's server itself, and nothing else whose command line looks like it. */
const listeners = (port: string) => {
  const out = spawnSync("ss", ["-ltnpH", `sport = :${port}`], { encoding: "utf8" }).stdout ?? "";
  return [...new Set([...out.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1])))];
};
let failed = false;
const shot = async (name: string, what: string) => { await sleep(500); await one!.shot(`${name}.png`); step({ step: what, shot: `${name}.png`, text: (await text()).slice(0, 600) }); };
const until = (test: () => Promise<boolean>, what: string, seconds = 60) => app.until(test, what, seconds);
const go = async (path: string) => {
  await one!.page(`(() => { const a = [...document.querySelectorAll("a[href]")].find((a) => a.getAttribute("href") === ${literal(path)}); if (a) { a.click(); return true; } location.assign(${literal(path)}); return false; })()`);
  // A section's root opens its first page (/settings is /settings/general).
  const wanted = path.split("?")[0];
  await until(async () => { const at = new URL((await one!.state())!.url).pathname; return at === wanted || at.startsWith(`${wanted}/`); }, `the page ${path}`, 30);
  await sleep(1200);
};
const clickText = (pattern: string) => one!.page<boolean>(`(() => { const b = [...document.querySelectorAll("button, a, [role=button], [role=menuitem]")].find((e) => new RegExp(${literal(pattern)}, "i").test(e.innerText.trim()) && e.getBoundingClientRect().height > 0 && !e.disabled); if (!b) return false; b.click(); return true; })()`);
/** Type into the composer and send, as a person: the message box, then its send button. */
async function send(words: string) {
  await one!.page(`(() => { const t = document.querySelector('[contenteditable="true"][aria-label^="Message"], textarea'); t.focus(); document.execCommand("insertText", false, ${literal(words)}); return true; })()`);
  await until(() => one!.page<boolean>(`(() => { const b = document.querySelector('[aria-label="Send message"], [aria-label="Send into the reply"]'); if (!b || b.disabled) return false; b.click(); return true; })()`), "the send button", 10);
}

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 120);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner", 120);

  // --- A brand-new user ---------------------------------------------------------------------------
  const opened = Date.now();
  one = await apps.launch();
  await until(async () => Boolean((await one!.state())?.visible), "the window", 30);
  step({ step: "window shown", ms: Date.now() - opened });
  await shot("new-01-first-window", "first thing a new user sees");
  await until(async () => (await one!.signedIn()), "signed in", 90);
  step({ step: "dashboard signed in", ms: Date.now() - opened });
  await shot("new-02-dashboard-first-load", "the dashboard, first load");
  if (await clickText("^(start chatting|skip|skip for now|later)$")) { await sleep(1500); await shot("new-03-after-welcome", "after the welcome page's main button"); }
  await go("/chat");
  await shot("new-04-new-chat", "a new chat, empty");
  const asked = Date.now();
  await send("Hi Perry! What can you do for me?");
  await until(async () => (await one!.page<number>(`[...document.querySelectorAll('[data-role="user"]')].filter((m) => /Hi Perry/.test(m.innerText)).length`)) > 0, "my message in the chat", 20);
  step({ step: "my message in the chat after sending", ms: Date.now() - asked });
  // Answered: a reply with words in it, and the composer back to sending (not stopping) a message.
  await until(() => one!.page<boolean>(`[...document.querySelectorAll('[data-role="assistant"]')].some((m) => /Fake grok reply/.test(m.innerText)) && Boolean(document.querySelector('[aria-label="Send message"]'))`), "the first reply", 90);
  step({ step: "first useful answer (time to value from opening the app)", ms: Date.now() - opened });
  await shot("new-05-first-reply", "the first reply");

  await send("RUN echo hello from the walk");
  await until(async () => /Allow once/.test(await text()), "the approval card", 60);
  await shot("new-06-approval", "an approval in the chat");
  await until(() => clickText("^Allow once$"), "Allow once pressed", 30);
  await until(async () => !/Allow once/.test(await text()), "the approval answered", 30);
  await sleep(2500);
  await shot("new-07-approved", "after approving");

  // A file attached, through the composer's own file input.
  const file = join(outDir, "notes-for-perry.txt");
  writeFileSync(file, "Remember: the walk attached this file.\n");
  await one.main(`const w = d.window().webContents; if (!w.debugger.isAttached()) w.debugger.attach("1.3");
    const { root } = await w.debugger.sendCommand("DOM.getDocument", {});
    const { nodeId } = await w.debugger.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: 'input[type="file"]' });
    await w.debugger.sendCommand("DOM.setFileInputFiles", { nodeId, files: [${literal(file)}] }); w.debugger.detach(); return true;`);
  await sleep(1500);
  await shot("new-08-attached", "a file attached, before sending");
  await send("Here is a file.");
  await sleep(4000);
  await shot("new-09-attached-sent", "the file sent");

  for (const [path, name] of [["/board", "new-10-board"], ["/todos", "new-11-todos"], ["/library", "new-12-library"], ["/settings", "new-13-settings"]] as const) {
    await go(path);
    await shot(name, `the ${path.slice(1)} page`);
  }
  await go("/settings/devices");
  await shot("new-14-devices", "Settings → Devices");
  if (await clickText("Pair a phone")) { await sleep(2500); await shot("new-15-pairing-code", "pairing a phone: the code and QR"); await one.main(`d.window().webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" }); return true;`); }
  await go("/settings/general");
  await shot("new-16-updates", "Settings → General (updates)");

  // Offline: Perry stops, then comes back.
  const server = listeners(new URL(BASE).port);
  if (!server.length) throw new Error(`nothing listens on Perry's port ${new URL(BASE).port}`);
  try {
    for (const pid of server) process.kill(pid, "SIGSTOP");
    await sleep(8000);
    await shot("new-17-offline-dashboard", "Perry not answering, the dashboard open");
  } finally {
    // Even when the screenshot fails: a stopped server would hang everything after it, and app.finish().
    for (const pid of server) { try { process.kill(pid, "SIGCONT"); } catch {} }
  }
  await sleep(6000);
  await shot("new-18-back-online", "Perry answering again");
  await one.quit();
  one = null;

  // --- A daily user: open again, see what waits, act on it --------------------------------------
  const again = Date.now();
  one = await apps.launch();
  await until(async () => (await one!.signedIn()), "signed in again", 90);
  step({ step: "second open: signed in", ms: Date.now() - again, note: `opened on ${new URL((await one.state())!.url).pathname}` });
  await shot("daily-01-reopen", "opening the app again");
  await one.close();
  const chat = await app.call<string>("dashboard:createChat", { key: KEY });
  const mark = room.notes.length;
  await app.call("dashboard:sendChat", { key: KEY, id: chat, text: "RUN echo daily approval" });
  await until(async () => room.notes.slice(mark).filter((n) => n.event === "shown").some((n) => n.title === "Perry needs your approval"), "the notification", 60);
  const note = room.notes.slice(mark).filter((n) => n.event === "shown").find((n) => n.title === "Perry needs your approval")!;
  step({ step: "notification", text: `${note.title}: ${note.body}`, note: `buttons: ${(note.actions ?? []).filter((_, i) => i % 2).join(", ") || "none"}` });
  room.press(note);
  await until(async () => (await one!.state())?.url.includes(`/chat/${chat}`) === true && (await one!.signedIn()), "the chat from the notification", 60);
  await shot("daily-02-from-notification", "clicking the notification");
  await until(() => clickText("^Allow once$"), "Allow once in the chat the notification opened", 60);
  await until(async () => !/Allow once/.test(await text()), "the approval answered", 30);
  await sleep(2500);
  await shot("daily-03-approved", "approved from the chat it opened");
  await one.main(`d.window().webContents.sendInputEvent({ type: "keyDown", keyCode: "K", modifiers: ["control"] }); return true;`);
  await sleep(1200);
  await shot("daily-04-palette", "the command palette (Ctrl+K)");
  step({ step: "tray menu", text: (await one.titles()).join(" | ") });
} catch (error) {
  failed = true;
  console.error(error);
  step({ step: "walk stopped", note: String(error instanceof Error ? error.message : error) });
  if (one) await one.shot("walk-failure.png").catch(() => null);
} finally {
  if (one) await one.quit().catch(() => one?.child.kill("SIGKILL"));
  for (const child of apps.running) child.kill("SIGKILL");
  rmSync(ENV_FILE, { force: true });
  await app.finish().catch(() => {});
}
process.exit(failed ? 1 : 0);
