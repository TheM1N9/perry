// One-click update, end to end: README.md. Needs the stand-in checkout it describes; touches nothing of the owner's Perry.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openChat, sleep } from "../browser";

const WORK = process.env.PERRY_UPDATE_E2E_DIR ?? join(tmpdir(), "perry-update-e2e");
const OUT = resolve(process.argv[2] ?? "artifacts/update-one-click");
if (!existsSync(join(WORK, "READY"))) throw new Error(`Prepare ${WORK} first (README.md, "Prepare").`);
mkdirSync(OUT, { recursive: true });

const CHECKOUT = join(WORK, "checkout");
const ORIGIN = join(WORK, "origin.git");
const HOME = mkdtempSync(join(tmpdir(), "perry-update-home-"));
const SHIM = join(WORK, "shim");
const SLOW = join(WORK, "slow-fetch");
const KEY = "update-one-click-e2e-key";
const port = await new Promise<number>((done) => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)); }); });
const BASE = `http://127.0.0.1:${port}`;
const checks: Record<string, boolean> = {};
const notes: Record<string, unknown> = {};
const check = (name: string, ok: boolean, note?: unknown) => { checks[name] = ok; if (note !== undefined) notes[name] = note; console.log(`${ok ? "ok  " : "FAIL"} ${name}`); };
const git = (cwd: string, ...args: string[]) => { const ran = spawnSync("git", args, { cwd, encoding: "utf8" }); if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`); return ran.stdout.trim(); };

/** The build Perry runs from, made again from the one kept: `cp -R` keeps the links a build leaves in it (node's cpSync would not). */
function putBuild(kept: string) {
  rmSync(join(CHECKOUT, ".next"), { recursive: true, force: true });
  const copied = spawnSync("cp", ["-R", join(WORK, kept), join(CHECKOUT, ".next")]);
  if (copied.status !== 0) throw new Error(`could not put ${kept} in place: ${copied.stderr}`);
}

// Every run starts where the stand-in was prepared: the old version checked out, the new build not yet in place, nothing newer on its origin.
const BASE_COMMIT = readFileSync(join(WORK, "base"), "utf8").trim();
git(CHECKOUT, "reset", "--hard", "--quiet", BASE_COMMIT);
git(ORIGIN, "update-ref", "refs/heads/main", BASE_COMMIT);
git(CHECKOUT, "fetch", "--quiet");
rmSync(join(WORK, "pusher"), { recursive: true, force: true });
putBuild("next-A");

// A git that takes its time to fetch when asked to, so "downloading" lasts long enough to be looked at.
mkdirSync(SHIM, { recursive: true });
writeFileSync(join(SHIM, "git"), `#!/bin/sh\nif [ "$1" = fetch ] && [ -e "${SLOW}" ]; then sleep 9; fi\nexec /usr/bin/git "$@"\n`);
chmodSync(join(SHIM, "git"), 0o755);

const env: NodeJS.ProcessEnv = { ...process.env, PERRY_HOME: HOME, PERRY_PORT: String(port), DASHBOARD_KEY: KEY, NODE_ENV: "production", PATH: `${SHIM}:${process.env.PATH}`,
  // This process stands in for `perry run`: it is the supervisor the server looks for, and does the updates it is asked for.
  PERRY_SUPERVISOR: String(process.pid), TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" };
let server: ChildProcess | null = null;
let serverLog = "";
const startServer = () => {
  server = spawn("node", [join(CHECKOUT, "node_modules/next/dist/bin/next"), "start", "-p", String(port)], { cwd: CHECKOUT, env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout?.on("data", (chunk) => { serverLog = (serverLog + chunk).slice(-20_000); });
  server.stderr?.on("data", (chunk) => { serverLog = (serverLog + chunk).slice(-20_000); });
};
const stopServer = async () => {
  const child = server;
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  child.kill("SIGTERM");
  await Promise.race([gone, sleep(10_000).then(() => child.kill("SIGKILL"))]);
};
async function admin<T>(path: string, args: object = {}): Promise<T> {
  const response = await fetch(`${BASE}/api/backend/admin`, { method: "POST", headers: { "content-type": "application/json", "x-perry-key": KEY }, body: JSON.stringify({ path, args: { key: KEY, ...args } }) });
  const body = await response.json() as { value?: T; error?: string };
  if (body.error) throw new Error(`${path}: ${body.error}`);
  return body.value as T;
}
const until = async (test: () => Promise<boolean> | boolean, what: string, seconds = 60) => {
  for (let i = 0; i < seconds * 10; i++) {
    if (await Promise.resolve().then(test).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
};

// --- The stand-in for `perry run`: what scripts/perry.ts selfUpdate does, with the new build already made ---------
let outcome: "ok" | "fail" = "ok";
const holdBeforeStop = 5_000, downFor = 12_000;
const supervised: Array<{ outcome: string; downMs: number }> = [];
const requestFile = join(HOME, "update-request.json");
const resultFile = join(HOME, "update-result.json");
let supervising = false;
const supervisor = setInterval(async () => {
  if (supervising || !existsSync(requestFile)) return;
  supervising = true;
  try {
    const request = JSON.parse(readFileSync(requestFile, "utf8")) as { id: string; by: "owner" | "nightly"; target?: string };
    rmSync(requestFile, { force: true });
    const from = git(CHECKOUT, "rev-parse", "HEAD");
    git(CHECKOUT, "fetch", "--quiet");
    const to = request.target ?? git(CHECKOUT, "rev-parse", "@{upstream}");
    const title = git(CHECKOUT, "log", "-1", "--format=%s", to);
    await sleep(holdBeforeStop);
    const down = Date.now();
    await stopServer();
    await sleep(downFor);
    if (outcome === "ok") {
      git(CHECKOUT, "merge", "--ff-only", to);
      putBuild("next-B");
      writeFileSync(resultFile, JSON.stringify({ id: request.id, by: request.by, at: Date.now(), ok: true, from, to, title, log: "moving to the latest\ninstalling packages\nbuilding the dashboard" }));
    } else {
      writeFileSync(resultFile, JSON.stringify({ id: request.id, by: request.by, at: Date.now(), ok: false, from, to, title,
        error: "The dashboard didn't build. Perry went back to the version he was on.", log: "moving to the latest\ninstalling packages\nbuilding the dashboard\nerror TS2322: Type 'string' is not assignable to type 'number'.\ngoing back to the version Perry was on" }));
    }
    startServer();
    supervised.push({ outcome, downMs: Date.now() - down });
  } finally { supervising = false; }
}, 400);

// --- Looking ----------------------------------------------------------------------------------------------------
type Browser = Awaited<ReturnType<typeof openChat>>;
let browser: Browser | undefined;
const frames: Array<{ file: string; at: number }> = [];
const FRAMES = join(HOME, "frames");
mkdirSync(FRAMES, { recursive: true });
const shotFile = (name: string) => join(OUT, `${name}.png`);
const html = (expression: string) => browser!.evaluate(expression);
const rectOf = (selector: string) => html(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`) as Promise<{ x: number; y: number; w: number; h: number } | null>;
const mouse = async (x: number, y: number, type: "mouseMoved" | "mousePressed" | "mouseReleased") => browser!.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
async function point(selector: string) {
  const r = await rectOf(selector);
  if (!r) throw new Error(`no ${selector}`);
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}
/** Onto the button from elsewhere, so its tooltip opens whether or not the pointer was already there. */
const hover = async (selector: string) => { const p = await point(selector); await mouse(640, 300, "mouseMoved"); await sleep(200); await mouse(p.x, p.y, "mouseMoved"); };
const click = async (selector: string) => { const p = await point(selector); await mouse(p.x, p.y, "mouseMoved"); await mouse(p.x, p.y, "mousePressed"); await mouse(p.x, p.y, "mouseReleased"); };
const kind = (where: string) => html(`document.querySelector(${JSON.stringify(where)})?.getAttribute("data-update-state") ?? null`) as Promise<string | null>;
const SIDEBAR = "[data-update-control]";
const SETTINGS = 'section[aria-label="Updates"] [data-update-state]';
const sidebarKind = () => kind(SIDEBAR);
const settingsKind = () => kind(SETTINGS);
const saveShot = async (file: string, clip?: object) => {
  const image = await browser!.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip } : {}) }) as { data: string };
  writeFileSync(file, Buffer.from(image.data, "base64"));
};
/** The whole page, and the sidebar's button enlarged with its tooltip: what the owner sees in this state. */
const HEIGHT = 900;
async function shoot(name: string, { tooltip = true, top = false, withPet = false }: { tooltip?: boolean; top?: boolean; withPet?: boolean } = {}) {
  await html(top ? `document.querySelector("main, [data-slot=sidebar-inset]")?.scrollTo?.(0, 0); window.scrollTo(0, 0); true` : `document.querySelector('section[aria-label="Updates"]')?.scrollIntoView({ block: "center" }); true`);
  if (tooltip) await hover(SIDEBAR).catch(() => {});
  await sleep(500);
  await saveShot(shotFile(name));
  const r = await rectOf(SIDEBAR);
  if (r) {
    // A clip is in page coordinates.
    const scrolled = await html("window.scrollY") as number;
    const top = Math.max(0, r.y - 100);
    await saveShot(shotFile(`${name}-button`), { x: 0, y: top + scrolled, width: 360, height: Math.min(r.h + 130, HEIGHT - top), scale: 3 });
  }
  if (withPet) { await petPanel(); await petShot(name); }
  console.log(`    shot ${name}`);
}
/** The desktop pet's own window, beside the dashboard's, in the same state. */
let pet: Browser | undefined;
const petShot = async (name: string) => {
  const image = await pet!.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(shotFile(`${name}-pet`), Buffer.from(image.data, "base64"));
};
const petMouse = (x: number, y: number, type: "mouseMoved" | "mousePressed" | "mouseReleased") => pet!.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
const petClickAt = async (x: number, y: number) => { await petMouse(x, y, "mouseMoved"); await petMouse(x, y, "mousePressed"); await petMouse(x, y, "mouseReleased"); };
/** Click the pet's button of this name, as the owner would. */
async function petClickText(label: string) {
  const r = await pet!.evaluate(`(() => { const b = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === ${JSON.stringify(label)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`) as { x: number; y: number } | null;
  if (!r) throw new Error(`the pet has no "${label}" button`);
  await petClickAt(r.x, r.y);
}
/** Open the pet's panel, where he says how the update stands (his mascot is bottom right). */
const petPanel = async () => {
  if (!/Chat\b[\s\S]*To-dos/i.test(await petText())) { await petClickAt(390, 640); await sleep(700); }
};
const petText = () => pet!.evaluate("document.body.innerText") as Promise<string>;
const gotoSettings = async () => {
  await browser!.send("Page.navigate", { url: `${BASE}/settings/general` });
  await until(() => html(`Boolean(document.querySelector(${JSON.stringify(SETTINGS)}))`) as Promise<boolean>, "Settings' Updates section", 45);
};
/** What the app's preload does as the page starts (pet/desktop/preload.cjs): mark <html> once there is one. */
const mark = (version: string) => `(() => { const set = () => { document.documentElement.dataset.desktopVersion = ${JSON.stringify(version)}; }; if (document.documentElement) set(); else new MutationObserver((_r, o) => { if (document.documentElement) { o.disconnect(); set(); } }).observe(document, { childList: true }); })()`;
const text = () => html("document.body.innerText") as Promise<string>;
const note = (name: string, ok: boolean, detail?: unknown) => check(name, ok, detail);

let completed = false;
try {
  startServer();
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok), "production server", 90);
  await admin("dashboard:skipOnboarding");
  browser = await openChat(BASE, KEY);
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  // The video: what the page shows, whenever it changes.
  browser.on("Page.screencastFrame", (params) => {
    const file = join(FRAMES, `${String(frames.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(params.data, "base64"));
    frames.push({ file, at: params.metadata.timestamp * 1000 });
    void browser?.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
  });
  await browser.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: 1280, maxHeight: 900, everyNthFrame: 1 });
  await gotoSettings();

  // 1. Up to date.
  await admin("updates:check");
  await until(async () => (await sidebarKind()) === "current" && (await settingsKind()) === "current", "up to date", 30);
  note("upToDate", (await text()).includes("Perry is up to date"));
  note("upToDateHasNoDot", (await html(`document.querySelector("[data-update-dot]") === null`)) === true);
  await shoot("01-up-to-date");

  pet = await openChat(BASE, KEY);
  await pet.send("Emulation.setDeviceMetricsOverride", { width: 460, height: 700, deviceScaleFactor: 1, mobile: false });
  await pet.send("Page.navigate", { url: `${BASE}/pet#key=${KEY}` });
  await until(async () => (await petText()).length > 0, "the pet's page", 45);
  await sleep(2500);
  await petShot("01-up-to-date");

  // 2. An update is out: a dot on the button, and nothing else in the sidebar.
  const pusher = join(WORK, "pusher");
  if (!existsSync(pusher)) { git(WORK, "clone", "--quiet", ORIGIN, pusher); git(pusher, "config", "user.email", "e2e@example.com"); git(pusher, "config", "user.name", "e2e"); }
  const push = (title: string) => {
    git(pusher, "pull", "--quiet", "--ff-only");
    writeFileSync(join(pusher, "UPDATE-E2E.md"), `${title}\n${Date.now()}\n`);
    git(pusher, "add", "-A"); git(pusher, "commit", "--quiet", "-m", title); git(pusher, "push", "--quiet", "origin", "HEAD:main");
    return git(pusher, "rev-parse", "HEAD");
  };
  const first = push("Perry 1.1: a quieter way to update");
  await admin("updates:check");
  await until(async () => (await sidebarKind()) === "available", "update available", 30);
  note("availableShowsDot", (await html(`document.querySelectorAll("[data-update-dot]").length`)) === 1);
  note("availableHasNoBannerOrCard", (await html(`document.querySelectorAll("[data-update-banner], [data-update-card]").length`)) === 0 && !(await html(`document.querySelector('[data-account-row]').innerText`) as string).match(/update available/i));
  await until(async () => (await petText()).includes("Update now"), "the pet's update bubble", 30);
  note("petOffersTheSameOneClick", /A new version of me is ready/.test(await petText()) && !/Download/i.test(await petText()), await petText());
  await shoot("02-update-available");

  // 3-4. One click on the sidebar's button: it downloads (slowly, here) and hands the install over; Perry is busy, so it waits.
  // What keeps Perry busy, and stays so until it is ended: the owner talking to the pet (an update would cut them off).
  await admin("todos:presence", { idleSeconds: 0, talking: true });
  writeFileSync(SLOW, "");
  await click(SIDEBAR);
  await until(async () => (await sidebarKind()) === "downloading", "downloading", 20);
  note("oneClickStartsDownloading", (await settingsKind()) === "downloading");
  note("progressToastWhileWorking", (await text()).includes("Downloading the update"));
  await shoot("03-downloading");
  rmSync(SLOW, { force: true });
  await until(async () => (await sidebarKind()) === "waiting", "waiting to install", 60);
  note("waitsWhileBusy", (await settingsKind()) === "waiting" && (await text()).includes("busy with listening to you"));
  await shoot("04-waiting-to-install");

  // 5-6. Perry's work ends: it installs. The server is stopped for a while, and the page says so rather than "offline".
  await admin("todos:presence", { idleSeconds: 0, talking: false });
  await admin("updates:update", { expectedSha: first });
  await until(async () => (await sidebarKind()) === "installing", "installing", 120);
  await shoot("05-installing", { withPet: true });
  await until(() => fetch(`${BASE}/api/backend/http/health`, { signal: AbortSignal.timeout(1500) }).then(() => false, () => true), "the server stopped", 30);
  await until(async () => (await html(`Boolean(document.querySelector("[data-update-restarting]"))`)) === true, "the Updating Perry banner", 30);
  const banner = await html(`document.querySelector("[data-update-restarting]").innerText`) as string;
  note("restartSaysUpdatingNotOffline", /Updating Perry/.test(banner) && !/offline/i.test(banner), banner);
  note("restartHasNoOfflineBanner", (await html(`document.querySelector("[data-offline-notice]") === null`)) === true);
  await shoot("06-restarting", { top: true });

  // 7. The new version answers: the page reloads by itself, onto it.
  const oldBuild = readFileSync(join(WORK, "next-A", "BUILD_ID"), "utf8").trim();
  const newBuild = readFileSync(join(WORK, "next-B", "BUILD_ID"), "utf8").trim();
  await until(async () => (await text()).includes("Perry updated"), "the page reloaded onto the new version", 150);
  note("pageReloadedItself", true, { oldBuild, newBuild });
  note("headCommitMoved", git(CHECKOUT, "rev-parse", "HEAD") === first);
  await until(async () => (await sidebarKind()) === "current", "up to date after the reload", 60);
  note("reloadedOnNewVersion", (await text()).includes("Perry is up to date"));
  await shoot("07-reloaded-on-new-version");
  // The pet's window was open on the old build: he says so, and the click reloads him. (The desktop app does it for him after an update, pet.refresh.)
  await until(async () => (await petText()).includes("I’ve been updated"), "the pet noticing the new version", 30);
  await petPanel();
  await petShot("07b-pet-on-the-old-version");
  note("petOffersReloadOnOldBuild", (await petText()).includes("Reload"));
  await pet!.send("Page.reload");
  await sleep(2500);

  // 8. An update that fails: what went wrong, and Try again.
  outcome = "fail";
  push("Perry 1.2: a change that won't build");
  await admin("updates:check");
  await until(async () => (await sidebarKind()) === "available", "second update available", 30);
  await click(SIDEBAR);
  await until(async () => (await sidebarKind()) === "failed", "the failure", 150);
  note("failureSaysWhatWentWrong", (await text()).includes("The dashboard didn't build"));
  note("failureOffersTryAgain", (await text()).includes("Try again"));
  await until(async () => /didn.t finish/.test((await html(`document.body.innerText`)) as string), "the failure in Settings", 20);
  await shoot("08-failed-try-again", { tooltip: false, withPet: true });
  note("petOffersTryAgain", (await petText()).includes("The update didn’t finish") && (await petText()).includes("Try again"), await petText());
  await html(`document.querySelector('section[aria-label="Updates"] [data-last-update] button')?.click(); true`);
  await sleep(600);
  await shoot("08b-failed-technical-details");

  // 9. Try again, and it works: the page reloads on the result alone (the build is the same, so the tab sees no new version).
  outcome = "ok";
  // From the pet this time: its own Try again.
  await petClickText("Try again");
  await until(async () => /Updating|Checking|Downloading/.test(await petText()) || (await settingsKind()) === "installing", "trying again", 30);
  note("petTryAgainUpdates", true, (await petText()).slice(0, 200));
  // The dashboard did not ask, so it only follows: its old failure gives way to what the server says now.
  await until(async () => (await sidebarKind()) === "current" && (await settingsKind()) === "current", "up to date after trying again", 150);
  note("tryAgainWorks", (await text()).includes("Perry is up to date") && !(await text()).includes("didn’t finish"));
  await until(async () => !(await petText()).includes("Updating"), "the pet done updating", 60);
  note("petReloadedOnTheResult", !/didn’t finish|Updating/.test(await petText()), (await petText()).slice(0, 120));
  await shoot("09-after-try-again");

  // 9b. And once more, from Settings' own button.
  push("Perry 1.3: one more");
  await admin("updates:check");
  await until(async () => (await settingsKind()) === "available", "a third update available", 30);
  await click('section[aria-label="Updates"] [data-update-action]');
  await until(async () => ["checking", "downloading", "installing", "waiting"].includes((await settingsKind()) ?? ""), "the Settings button starting it", 30);
  await shoot("09b-settings-button-installing", { tooltip: false });
  await until(async () => (await text()).includes("Perry updated"), "reloaded after Settings' button", 150);
  await until(async () => (await settingsKind()) === "current", "up to date after Settings' button", 60);
  note("settingsButtonUpdates", git(CHECKOUT, "rev-list", "--left-right", "--count", "HEAD...@{upstream}") === "0\t0");

  // 10. The desktop app's version, as its preload marks it on <html>: a number, a checkout's, and none in a plain browser.
  const marker = await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: mark("1.4.2") }) as { identifier: string };
  await gotoSettings();
  note("desktopVersionShown", (await html(`document.querySelector("[data-desktop-version]")?.innerText ?? ""`) as string).includes("Version 1.4.2"));
  await shoot("10-desktop-app-version", { tooltip: false });
  await browser.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: marker.identifier });
  const dev = await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: mark("development") }) as { identifier: string };
  await gotoSettings();
  note("developmentBuildShown", (await html(`document.querySelector("[data-desktop-version]")?.innerText ?? ""`) as string).includes("Development build"));
  await shoot("10b-desktop-app-development", { tooltip: false });
  await browser.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: dev.identifier });
  await gotoSettings();
  note("plainBrowserShowsNoVersion", (await html(`document.querySelector("[data-desktop-version]") === null`)) === true);
  await shoot("10c-plain-browser-no-version", { tooltip: false });

  note("supervisorRanEveryUpdate", supervised.length === 4 && supervised.map((s) => s.outcome).join() === "ok,fail,ok,ok", supervised);
  note("pageErrors", browser.errors.length === 0, browser.errors.slice(0, 3));
  completed = true;
} finally {
  clearInterval(supervisor);
  try { await browser?.send("Page.stopScreencast"); } catch { /* the page is gone */ }
  // The video: frames for as long as each was on screen, long waits shortened to three seconds.
  if (frames.length > 1) {
    const list = frames.map((frame, i) => `file '${frame.file}'\nduration ${Math.min(3, Math.max(0.05, ((frames[i + 1]?.at ?? frame.at + 1500) - frame.at) / 1000)).toFixed(3)}`).join("\n");
    writeFileSync(join(HOME, "frames.txt"), `${list}\nfile '${frames.at(-1)!.file}'\n`);
    const made = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(HOME, "frames.txt"), "-vf", "fps=20,scale=1280:-2,format=yuv420p", "-c:v", "libx264", "-crf", "30", "-movflags", "+faststart", join(OUT, "update-one-click.mp4")], { encoding: "utf8" });
    note("videoMade", made.status === 0, made.stderr.slice(0, 300));
  }
  browser?.close();
  pet?.close();
  await stopServer();
  rmSync(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  notes.tempHomeRemoved = !existsSync(HOME);
  const passed = completed && Object.values(checks).every(Boolean);
  // The server's own words, for a run that went wrong: they name this computer and its network, so a good run keeps none.
  if (!passed) notes.serverLogTail = serverLog.split("\n").filter(Boolean).slice(-15);
  writeFileSync(join(OUT, "result.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), checks, notes, passed }, null, 2)}\n`);
  console.log(JSON.stringify({ checks, passed }, null, 2));
  process.exitCode = passed ? 0 : 1;
}
