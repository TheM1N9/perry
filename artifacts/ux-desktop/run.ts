/**
 * The desktop app's UX check: see README.md.
 *   bun artifacts/ux-desktop/run.ts <outDir>
 * Writes <outDir>/result.json (each check and every number) and the screenshots it names.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { desktopApps, openRoom, type DesktopApp, type Note } from "../desktop-app/room";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: bun artifacts/ux-desktop/run.ts <outDir>");
if (process.platform !== "linux") throw new Error("Linux only: it reads /proc and needs Xvfb (see README.md).");
const ENV_FILE = join(REPO, ".env.local");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");
mkdirSync(outDir, { recursive: true });

const num = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const IDLE_S = num("UX_IDLE_S", 600);
const OPEN_IDLE_S = num("UX_OPEN_IDLE_S", 120);
const STARTS = num("UX_STARTS", 3);
const CHATS = num("UX_CHATS", 300);
const BEFORE_REF = process.env.UX_BEFORE_REF ?? "origin/main";

const result: Record<string, unknown> = { ranAt: new Date().toISOString(), config: { IDLE_S, OPEN_IDLE_S, STARTS, CHATS, BEFORE_REF } };
const checks: Record<string, boolean> = {};
const record = (name: string, value: unknown) => {
  result[name] = value;
  console.log(`${name}: ${JSON.stringify(value)}`);
  writeFileSync(join(outDir, "result.json"), `${JSON.stringify({ ...result, checks }, null, 2)}\n`);
};
const check = (name: string, ok: boolean, note?: unknown) => {
  checks[name] = ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${note === undefined ? "" : ` ${JSON.stringify(note)}`}`);
  record(`note:${name}`, note ?? null);
};
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// --- The app as it was (BEFORE_REF's pet/), beside this checkout's ----------------------------

const beforeRoot = mkdtempSync(join(tmpdir(), "perry-ux-before-"));
// Gone however the run ends, setup failing or Ctrl+C included (the finally below starts later), and the
// .env.local with them: the next run refuses a checkout that has one.
let wroteEnv = false;
process.on("exit", () => {
  if (wroteEnv) rmSync(ENV_FILE, { force: true });
  rmSync(beforeRoot, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130));
// Archived to a file first, so a ref that does not exist fails here rather than inside a pipe.
execFileSync("git", ["-C", REPO, "archive", "-o", join(beforeRoot, "pet.tar"), BEFORE_REF, "pet"]);
execFileSync("tar", ["-x", "-f", join(beforeRoot, "pet.tar"), "-C", beforeRoot]);
symlinkSync(join(REPO, "pet", "node_modules"), join(beforeRoot, "pet", "node_modules"));
const VERSIONS = { before: join(beforeRoot, "pet"), after: join(REPO, "pet") } as const;
type Version = keyof typeof VERSIONS;

// --- /proc: CPU and wakeups ---------------------------------------------------------------------

const read = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
function descendants(root: number): number[] {
  const parents = new Map<number, number[]>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const stat = read(`/proc/${name}/stat`);
    const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    if (!parents.has(ppid)) parents.set(ppid, []);
    parents.get(ppid)!.push(Number(name));
  }
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...(parents.get(out[i]) ?? []));
  return out.filter((pid) => existsSync(`/proc/${pid}`));
}
/** CPU ms (USER_HZ 100) and context switches over every thread: a thread woken is a switch. */
function sample(pid: number) {
  const fields = read(`/proc/${pid}/stat`).split(") ")[1]?.split(" ") ?? [];
  let switches = 0;
  for (const task of (() => { try { return readdirSync(`/proc/${pid}/task`); } catch { return []; } })()) {
    const status = read(`/proc/${pid}/task/${task}/status`);
    switches += Number(/voluntary_ctxt_switches:\s+(\d+)/.exec(status)?.[1] ?? 0) + Number(/nonvoluntary_ctxt_switches:\s+(\d+)/.exec(status)?.[1] ?? 0);
  }
  return { cpuMs: (Number(fields[11]) + Number(fields[12])) * 10, switches };
}

/** The main process's and all processes' CPU and wakeups over `seconds`, and the main process's own callbacks by kind. */
async function idle(app: DesktopApp, seconds: number) {
  await app.main(`const hooks = process.getBuiltinModule("node:async_hooks"); globalThis.__uxCounts = {};
    globalThis.__uxHook?.disable();
    globalThis.__uxHook = hooks.createHook({ before() { const r = hooks.executionAsyncResource(); const name = r?.constructor?.name ?? "?";
      const key = name === "Timeout" ? "timer " + r._idleTimeout + "ms" : name; globalThis.__uxCounts[key] = (globalThis.__uxCounts[key] ?? 0) + 1; } }).enable(); return true;`);
  const root = app.child.pid!;
  const pids = descendants(root);
  const before = new Map(pids.map((pid) => [pid, sample(pid)]));
  await sleep(seconds * 1000);
  const callbacks = await app.main<Record<string, number>>(`globalThis.__uxHook.disable(); return globalThis.__uxCounts;`);
  const resources = await app.main<string[]>(`return process.getActiveResourcesInfo();`);
  const perMin = 60 / seconds;
  const delta = (pid: number) => { const now = sample(pid); const was = before.get(pid)!; return { cpuMs: now.cpuMs - was.cpuMs, switches: now.switches - was.switches }; };
  const main = delta(root);
  const all = pids.filter((pid) => existsSync(`/proc/${pid}`)).map(delta).reduce((sum, d) => ({ cpuMs: sum.cpuMs + d.cpuMs, switches: sum.switches + d.switches }), { cpuMs: 0, switches: 0 });
  return {
    seconds,
    main: { cpuPercent: round(main.cpuMs / (seconds * 10), 3), wakeupsPerMin: Math.round(main.switches * perMin) },
    allProcesses: { cpuPercent: round(all.cpuMs / (seconds * 10), 3), wakeupsPerMin: Math.round(all.switches * perMin) },
    mainCallbacksPerMin: Object.fromEntries(Object.entries(callbacks).map(([key, count]) => [key, round(count * perMin)]).filter(([, count]) => Number(count) > 0)),
    // StatWatcher: an fs.watchFile poller, which wakes the process without running any JS. FSEvent: an fs.watch, which does not.
    mainActiveResources: resources.reduce<Record<string, number>>((counts, name) => ({ ...counts, [name]: (counts[name] ?? 0) + 1 }), {}),
  };
}

// --- Perry, the room, the data ---------------------------------------------------------------

const desktopRoom = await openRoom();
const app = await perry({
  name: "ux-desktop", outDir, engine: "grok",
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "" },
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
});
const { KEY, BASE } = app;
const PORT = new URL(BASE).port;
const envText = `# written by artifacts/ux-desktop/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`;
wroteEnv = true;
writeFileSync(ENV_FILE, envText, { mode: 0o600 });
writeFileSync(join(beforeRoot, ".env.local"), envText, { mode: 0o600 });
const apps = desktopApps(desktopRoom, app, outDir);
let one: DesktopApp | null = null;
const launch = async (version: Version, args: string[] = []) => (one = await apps.launch(args, {}, VERSIONS[version]));
const quit = async () => { if (one) await one.quit().catch(() => one?.child.kill("SIGKILL")); one = null; await sleep(800); };

/** Something of the dashboard's own drawn, as pet/desktop/cover.js looks for it. */
const PAINTED = `Boolean(document.querySelector('[data-sidebar="sidebar"], main, h1, h2, form'))`;
const usable = async (app_: DesktopApp) => {
  for (const until = Date.now() + 90_000; Date.now() < until; await sleep(25)) {
    if (await app_.signedIn().catch(() => false) && await app_.page<boolean>(`Boolean(document.querySelector('[data-sidebar="sidebar"]'))`).catch(() => false)) return Date.now();
  }
  throw new Error("the dashboard never became usable");
};

/**
 * When the app's window first shows, seen from outside it (first-window.py polls the X server every 2 ms), so the
 * time does not wait on apps.launch()'s own polling for the inspector and the app. Resolves once it is watching;
 * `shownAt` resolves to that moment (epoch ms), or 0 if no window showed.
 */
const watchFirstWindow = async () => {
  const child = spawn("python3", [join(REPO, "artifacts", "ux-desktop", "first-window.py")], { stdio: ["ignore", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
  const next = async () => String((await lines.next()).value ?? "");
  const ready = await next();
  if (ready !== "ready") { child.kill(); throw new Error(`first-window.py did not start: ${ready}`); }
  const shownAt = next().then((line) => Number(line) || 0).finally(() => child.kill());
  return { shownAt, stop: () => child.kill() };
};

type Approval = { id: string; kind?: string; chat?: { id: string; title: string } };
const pending = () => app.call<Approval[]>("approvals:pending", { key: KEY });
async function ask(text: string) {
  const chat = await app.call<string>("dashboard:createChat", { key: KEY });
  await app.call("dashboard:sendChat", { key: KEY, id: chat, text });
  let approval: Approval | undefined;
  await app.until(async () => Boolean(approval = (await pending()).find((row) => row.chat?.id === chat)), `an approval for ${text}`, 90);
  return { chat, approval: approval! };
}
const decide = (approval: Approval) => app.call("approvals:decide", { key: KEY, id: approval.id, approved: true }).catch(() => false);
/** A value as a JavaScript literal inside code the app runs: JSON, with what could end a script or a line escaped. */
const literal = (value: unknown) => JSON.stringify(value).replace(/[<>\/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
/** Shown since `after`, an index into all the daemon's events (closes too), as `desktopRoom.notes.length` gives it. */
const notesSince = (after: number, title: string) => desktopRoom.notes.slice(after).filter((note) => note.event === "shown" && note.title === title);
/** Waits for a notification; when none comes, what the app knew then is in result.json before the run stops. */
async function untilNote(app_: DesktopApp, after: number, title: string, what: string, seconds: number) {
  try {
    await app.until(() => notesSince(after, title).length > 0, what, seconds);
  } catch (error) {
    record("noNotification", {
      what, status: await app_.main(`return d.status();`).catch(String), atDesk: await app_.main(`return d.atDesk();`).catch(String),
      tray: await app_.titles().catch(String), notesSince: desktopRoom.notes.slice(after), pending: await pending().catch(String),
    });
    throw error;
  }
}
/** Input, through the X server, as a person moving the mouse: the computer is not idle. */
const X_MOVE = `import ctypes, sys
x11, xtest = ctypes.CDLL("libX11.so.6"), ctypes.CDLL("libXtst.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(x11.XOpenDisplay(None))
xtest.XTestFakeMotionEvent(display, -1, int(sys.argv[1]), int(sys.argv[2]), 0); x11.XFlush(display); x11.XCloseDisplay(display)`;
const moveMouse = (x: number, y: number) => spawnSync("python3", ["-I", "-c", X_MOVE, String(x), String(y)]);

let failed: unknown = null;
try {
  app.start("server");
  await app.until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the production server", 120);
  app.start("runner");
  await app.until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with the fake Grok", 120);
  // A fresh Perry opens on its welcome page, which has no sidebar; this checks the app around the dashboard, not that.
  await app.call("dashboard:skipOnboarding", { key: KEY });
  for (let start = 0; start < CHATS; start += 25) {
    await Promise.all(Array.from({ length: Math.min(25, CHATS - start) }, () => app.call<string>("dashboard:createChat", { key: KEY })));
  }

  // What one change to any chat costs to read again: the whole list (before: the pet's page and the tray) or the newest page (after).
  const size = async (path: string, args: object) => JSON.stringify(await app.call(path, { key: KEY, ...args })).length;
  record("chatListBytesPerChange", {
    chats: CHATS,
    listChats_beforePetAndTray: await size("dashboard:listChats", {}),
    listChatsPage30_afterPet: await size("dashboard:listChatsPage", { cursor: null, numItems: 30 }),
    listChatsPage50_afterTray: await size("dashboard:listChatsPage", { cursor: null, numItems: 50 }),
  });

  // A first start of each, so both open on the window they will keep (desktop.json's title bar).
  for (const version of ["after", "before"] as const) { await launch(version); await usable(one!); await quit(); }

  // --- Cold start: spawn to the window showing, and to the dashboard usable ---------------------
  const starts: Record<Version, Array<{ windowShownMs: number; usableMs: number; firstScreen: string }>> = { before: [], after: [] };
  for (let i = 0; i < STARTS; i++) {
    for (const version of ["before", "after"] as const) {
      const observer = await watchFirstWindow();
      const spawned = Date.now();
      // A launch that throws leaves no window to wait for: the observer goes with it.
      const app_ = await launch(version).catch((error) => { observer.stop(); throw error; });
      const shown = await observer.shownAt;
      if (!shown) throw new Error(`${version}: no window showed`);
      // What is on screen when the harness first sees the window (later than it showed; the time is the observer's).
      let firstScreen = "";
      for (const until = Date.now() + 60_000; Date.now() < until && !firstScreen; await sleep(10)) {
        const state = await app_.state().catch(() => null);
        if (!state?.visible) continue;
        // What is on screen as it appears: the app's own screen, the skeleton laid over the loading dashboard
        // (pet/desktop/cover.js), the dashboard drawn, or nothing yet.
        firstScreen = await app_.main<string>(`const w = d.window(); if (w.webContents.getURL().startsWith("file:")) return "app screen";
          if (w.contentView.children.length > 0) return "skeleton over the dashboard";
          return (await w.webContents.executeJavaScript(${JSON.stringify(PAINTED)}).catch(() => false)) ? "dashboard" : "blank";`).catch(() => "unknown");
      }
      // Never seen visible by the harness: nothing to say it opened on the skeleton.
      firstScreen ||= "unseen";
      const ready = await usable(app_);
      starts[version].push({ windowShownMs: shown - spawned, usableMs: ready - spawned, firstScreen });
      if (version === "after" && i === 0) {
        // The skeleton the window opens on, held up long enough to photograph.
        await app_.main(`d.showScreen("loading"); return true;`);
        await sleep(400);
        await app_.shot("cold-start-skeleton.png");
      }
      await quit();
    }
  }
  const coldStart = Object.fromEntries((["before", "after"] as const).map((v) => [v, { runs: starts[v], medianWindowShownMs: median(starts[v].map((r) => r.windowShownMs)), medianUsableMs: median(starts[v].map((r) => r.usableMs)) }]));
  record("coldStart", coldStart);
  // With Perry already up, both versions load the dashboard straight away, so the times should match: what changed
  // is what shows while Perry is looked for (the skeleton). Not slower: within a tenth, or 50 ms, of before.
  const medians = (v: Version) => coldStart[v] as { medianWindowShownMs: number; medianUsableMs: number };
  const within = (after: number, before: number) => after <= before + Math.max(50, before / 10);
  check("coldStart:noSlower", within(medians("after").medianWindowShownMs, medians("before").medianWindowShownMs) && within(medians("after").medianUsableMs, medians("before").medianUsableMs), coldStart);
  check("coldStart:opensOnSkeletonNotBlank", starts.after.every((r) => ["skeleton over the dashboard", "dashboard", "app screen"].includes(r.firstScreen)), starts.after.map((r) => r.firstScreen));

  // --- Idle: the window closed to the tray (how it spends days), then open ----------------------
  const idleResult: Record<string, unknown> = {};
  for (const version of ["before", "after"] as const) {
    const app_ = await launch(version);
    await usable(app_);
    await app_.close();
    await sleep(15_000);
    const tray = await idle(app_, IDLE_S);
    await app_.click("Open Perry");
    await usable(app_);
    await sleep(15_000);
    const open = await idle(app_, OPEN_IDLE_S);
    idleResult[version] = { trayOnly: tray, windowOpen: open };
    record("idle", idleResult);
    await quit();
  }
  const trayOnly = (v: Version) => (idleResult[v] as { trayOnly: Awaited<ReturnType<typeof idle>> }).trayOnly;
  check("idle:mainWakeupsDown", trayOnly("after").main.wakeupsPerMin < trayOnly("before").main.wakeupsPerMin / 2, { before: trayOnly("before").main, after: trayOnly("after").main });
  check("idle:noFilePolling", !trayOnly("after").mainActiveResources.StatWatcher, trayOnly("after").mainActiveResources);
  check("idle:noQuarterSecondTimer", !trayOnly("after").mainCallbacksPerMin["timer 250ms"] && !trayOnly("after").mainCallbacksPerMin["timer 3000ms"], trayOnly("after").mainCallbacksPerMin);

  // --- Window state and the page it was on -------------------------------------------------------
  const restored: Record<string, unknown> = {};
  for (const version of ["before", "after"] as const) {
    let app_ = await launch(version);
    await usable(app_);
    const wanted = { x: 140, y: 90, width: 1100, height: 720 };
    await app_.main(`d.window().setBounds(${JSON.stringify(wanted)}); return true;`);
    // To To-dos as the owner would: Ctrl+3 (after), or the page's own link (before has no such key).
    if (version === "after") await app_.main(`d.window().webContents.sendInputEvent({ type: "keyDown", keyCode: "3", modifiers: ["control"] }); return true;`);
    else await app_.page(`document.querySelector('a[href="/todos"]').click(), true`);
    await app.until(async () => new URL((await app_.state())!.url).pathname === "/todos", "To-dos", 20);
    await sleep(1200);
    await quit();
    app_ = await launch(version);
    await usable(app_);
    const state = (await app_.state())!;
    restored[version] = { bounds: state.bounds, wanted, path: new URL(state.url).pathname };
    if (version === "after") await app_.shot("restored-window.png");
    await quit();
  }
  record("windowState", restored);
  const after = restored.after as { bounds: { x: number; y: number; width: number; height: number }; wanted: typeof restored.after; path: string };
  check("windowState:boundsRestored", JSON.stringify(after.bounds) === JSON.stringify((restored.after as { wanted: unknown }).wanted), after);
  check("windowState:routeRestored", after.path === "/todos", after);

  // --- Notifications -----------------------------------------------------------------------------
  {
    const app_ = await launch("after");
    await usable(app_);
    await app_.close();
    // One approval, one notification, whatever else changes meanwhile.
    let mark = desktopRoom.notes.length;
    const command = await ask("RUN echo ux-desktop-one");
    await untilNote(app_, mark, "Perry needs your approval", "the approval's notification", 45);
    const busy = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:renameChat", { key: KEY, id: busy, title: "Something else changing" }).catch(() => null);
    await sleep(4000);
    const commandNotes = notesSince(mark, "Perry needs your approval");
    check("notifications:oneForOneApproval", commandNotes.length === 1, commandNotes);
    check("notifications:noApproveButtonOnACommand", !(commandNotes[0]?.actions ?? []).some((a) => /approve/i.test(a)), commandNotes[0]?.actions);
    await decide(command.approval);
    await app.until(async () => !(await app.call<{ isRunning: boolean }>("dashboard:getChat", { key: KEY, id: command.chat })).isRunning, "the command's chat done", 60);

    // An approval whose notification shows all of it (a message, its words in the title) has Approve; pressed
    // twice, it is approved once, and ends on a quiet "Approved". The fake engine's every permission reaches Perry
    // as a command (runner/engines/acp.ts), and a command has no Approve. So the app is paused while the REMEMBER
    // approval is made, the row is relabelled as a message to send, and the app first hears of it as that.
    mark = desktopRoom.notes.length;
    process.kill(app_.child.pid!, "SIGSTOP");
    let tool: Awaited<ReturnType<typeof ask>>;
    try {
      tool = await ask("REMEMBER ux-desktop likes quiet notifications");
      app.sql(`UPDATE "doc_approvals" SET doc = json_set(doc, '$.kind', 'message', '$.title', ?) WHERE _id = ?`, ['Message Sam: "Quiet notifications, please."', tool.approval.id]);
    } finally {
      process.kill(app_.child.pid!, "SIGCONT");
    }
    await untilNote(app_, mark, "Perry needs your approval", "the message approval's notification", 45);
    const toolNote = notesSince(mark, "Perry needs your approval")[0] as Note;
    const actions = toolNote.actions ?? [];
    const approveKey = actions[actions.findIndex((label, index) => index % 2 === 1 && /approve/i.test(label)) - 1];
    // Offered: the notification has Approve and listens for it. Pressed as the daemon's button; a daemon that
    // shows no buttons gets it as the system would report it, through the notification's own "action" event.
    const key = literal(`approval:${tool.approval.id}`);
    const held = await app_.main<{ offered: boolean; held: string[] }>(`const n = d.notifications.get(${key}); return { offered: Boolean(n) && n.listenerCount("action") > 0, held: [...d.notifications.keys()] };`);
    const offered = held.offered;
    check("notifications:approveOffered", offered && /Quiet notifications, please/.test(toolNote.body ?? "") && /Approve sends it/.test(toolNote.body ?? ""), { daemonActions: actions, body: toolNote.body, approval: tool.approval, held: held.held });
    if (approveKey || offered) {
      if (approveKey) {
        desktopRoom.act(toolNote, approveKey);
        desktopRoom.act(toolNote, approveKey);
      } else {
        await app_.main(`const n = d.notifications.get(${key}); n.emit("action", { actionIndex: 0 }, 0); n.emit("action", { actionIndex: 0 }, 0); return true;`);
      }
      record("approvePressedThrough", approveKey ? "the daemon's button" : "the notification's action event (the daemon showed no button)");
      await app.until(async () => !(await pending()).some((row) => row.id === tool.approval.id), "the approval settled from the notification", 30);
      await sleep(2000);
      const approved = notesSince(mark, "Approved");
      check("notifications:approvedOnceFromTheNotification", approved.length === 1 && notesSince(mark, "Couldn't approve that").length === 0, approved);
    } else await decide(tool.approval);
    await app.until(async () => !(await app.call<{ isRunning: boolean }>("dashboard:getChat", { key: KEY, id: tool.chat })).isRunning, "the message approval's chat done", 60);

    // A finished reply, notified once.
    mark = desktopRoom.notes.length;
    const replyChat = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:sendChat", { key: KEY, id: replyChat, text: `SAY ${JSON.stringify("All done here.")}` });
    await untilNote(app_, mark, "Perry replied", "the reply's notification", 60);
    await sleep(3000);
    check("notifications:oneForOneReply", notesSince(mark, "Perry replied").length === 1, notesSince(mark, "Perry replied"));

    // E48: the window focused and the computer in use counts as at the desk; focused but idle a minute does not.
    await app_.click("Open Perry");
    await usable(app_);
    await app_.main(`d.window().focus(); return true;`);
    moveMouse(500, 400);
    const atDeskNow = await app_.main<boolean>(`return d.atDesk();`);
    mark = desktopRoom.notes.length;
    const watched = await ask("RUN echo ux-desktop-at-desk");
    await sleep(5000);
    check("e48:focusedAndActiveIsAtDesk", atDeskNow && notesSince(mark, "Perry needs your approval").length === 0, { atDeskNow });
    await decide(watched.approval);
    await app.until(async () => !(await app.call<{ isRunning: boolean }>("dashboard:getChat", { key: KEY, id: watched.chat })).isRunning, "that chat done", 60);
    await app.until(async () => !(await app_.main<boolean>(`return d.atDesk();`)), "a minute without input", 100);
    const focused = (await app_.state())?.focused;
    mark = desktopRoom.notes.length;
    const away = await ask("RUN echo ux-desktop-away");
    await app.until(() => notesSince(mark, "Perry needs your approval").length > 0, "the notification while away", 45).then(() => true, () => false);
    check("e48:focusedButIdleIsNotAtDesk", notesSince(mark, "Perry needs your approval").length === 1, { focused });
    await decide(away.approval);

    // The app's menu: the keys desktop apps have.
    const menu = await app_.main<Array<{ label: string; items: Array<{ label?: string; accelerator?: string }> }>>(`return d.appMenu().map((m) => ({ label: m.label ?? m.role, items: Array.isArray(m.submenu) ? m.submenu.map((i) => ({ label: i.label ?? i.role, accelerator: i.accelerator })) : [] }));`);
    const accelerators = menu.flatMap((m) => m.items.map((i) => i.accelerator)).filter(Boolean);
    check("menu:standardShortcuts", ["CmdOrCtrl+,", "CmdOrCtrl+N", "CmdOrCtrl+W", "CmdOrCtrl+1", "CmdOrCtrl+5"].every((key) => accelerators.includes(key)), menu);
    const tray = await app_.titles();
    check("tray:mostUsedFirst", tray.indexOf("Open Perry") === 0 && tray.includes("New chat") && tray.indexOf("New chat") < tray.indexOf("Talk to Perry") && tray.indexOf("Talk to Perry") < tray.indexOf("Quit Perry"), tray);
    check("tray:noEmptyGroup", !tray.some((label, index) => label === "-" && tray[index - 1] === "-"), tray);

    // --- Every screen the window can show instead of the dashboard ---
    const screens: Array<[string, string, object]> = [
      ["loading", "screen-loading.png", {}],
      ["down", "screen-could-not-open.png", { reason: "Perry needs port 7377, and another program on this computer is using it. Quit that program, then try again." }],
      ["down", "screen-could-not-open-details.png", { reason: "Something keeps it from starting. To see what, choose Troubleshooting → Check for problems in Perry's menu.", details: "perry start\nthe dashboard exited (1)" }],
      ["down", "screen-unreachable.png", { mode: "paired", address: "https://perry-desk.example.ts.net" }],
      ["starting", "screen-starting.png", {}],
      ["updating", "screen-updating.png", {}],
      ["other", "screen-wrong-perry.png", { mode: "paired", address: "http://192.168.1.20:7377" }],
      ["pair", "screen-pair.png", { reason: "That pairing code is wrong. Check it and try again." }],
    ];
    const shown: Record<string, unknown> = {};
    for (const [view, file, extra] of screens) {
      await app_.main(`d.showScreen(${JSON.stringify(view)}, ${JSON.stringify(extra)}); return true;`);
      await app.until(() => app_.page<boolean>(`document.readyState === "complete" && location.protocol === "file:"`), `the ${view} screen`, 15);
      await sleep(300);
      const seen = await app_.page<{ title: string; text: string; buttons: string[]; primary: string[] }>(`({ title: document.getElementById("title").textContent, text: document.getElementById("text").textContent,
        buttons: [...document.querySelectorAll(".actions button")].filter((b) => !b.hidden).map((b) => b.textContent),
        primary: [...document.querySelectorAll(".actions button.primary, #pairing button.primary")].filter((b) => !b.hidden && b.offsetParent).map((b) => b.textContent) })`);
      shown[file] = seen;
      await app_.shot(file);
      if (view !== "loading") check(`screen:${file}:atMostOneMainButton`, seen.primary.length <= 1, seen);
      check(`screen:${file}:noSystemWords`, !/\b(ECONN|ERR_|errno|stderr|stack|undefined|null|status \d{3}|\d{3} error)\b/i.test(`${seen.title} ${seen.text}`), seen);
    }
    record("screens", shown);
    await quit();
  }
} catch (error) {
  failed = error;
  console.error(error);
  if (one) await one.shot("failure.png").catch(() => null);
} finally {
  if (one) await one.quit().catch(() => one?.child.kill("SIGKILL"));
  for (const child of apps.running) child.kill("SIGKILL");
  rmSync(ENV_FILE, { force: true });
  rmSync(beforeRoot, { recursive: true, force: true });
  await app.finish().catch(() => {});
  // finish() writes its own result.json (and deletes Perry's home); this run's is written over it.
  record("appOutputTail", apps.output().split("\n").slice(-30).join("\n"));
  record("passed", !failed && Object.values(checks).every(Boolean));
}
assert.ok(!failed && Object.values(checks).every(Boolean), "some checks failed: see result.json");
process.exit(0);
