/**
 * Everything a person did with the `perry` command, done from the apps instead: the desktop app's menu on Perry's
 * computer and Settings → Devices, against a throwaway Perry run by the real `perry run` supervisor. See README.md.
 *   bun artifacts/apps-no-cli/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { desktopApps, installedElectron, openRoom, type DesktopApp } from "../desktop-app/room";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "apps-no-cli"));
mkdirSync(OUT, { recursive: true });
const ENV_FILE = join(REPO, ".env.local");
const MARK = "# written by artifacts/apps-no-cli/run.ts, deleted when it ends";
if (process.platform !== "linux") throw new Error("Linux only: the desktop app runs on a display of its own (Xvfb).");
if (existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");
if (!existsSync(join(REPO, ".next", "BUILD_ID"))) throw new Error("Build the dashboard first: pnpm build");

/** This computer's own address beyond loopback, where another device would reach Perry. */
const lan = Object.values(networkInterfaces()).flat().find((a) => a && !a.internal && a.family === "IPv4")?.address;
if (!lan) throw new Error("No network address besides loopback, so there is nothing to let other devices in on.");

const room = await openRoom();

// --- The world Perry runs in: the fake Grok agent, a fake `tailscale`, and the `perry` launcher ----------------------

const world = mkdtempSync(join(tmpdir(), "apps-no-cli-"));
const [bin, acp, home, tail] = ["bin", "acp", "home", "tailscale"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, tail, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
const script = (file: string, body: string) => { writeFileSync(file, body); chmodSync(file, 0o755); };
script(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
script(join(bin, "tailscale"), `#!/bin/sh\nFAKE_TAILSCALE_DIR="${tail}" exec "${process.execPath}" "${join(REPO, "artifacts", "apps-no-cli", "fake-tailscale.ts")}" "$@"\n`);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const PATH = `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`;

const app = await perry({
  name: "nocli", outDir: OUT, engine: "grok",
  runnerEnv: () => ({ PATH, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), FAKE_ACP_HOME: acp, PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1" }),
});
const { BASE, KEY, check, until, notes } = app;
const PORT = Number(new URL(BASE).port);
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * The `perry` command `perry setup` writes, which the desktop app runs. Here it starts the real supervisor (`perry
 * run`, in the background, as the service would) and stops it; `running` says whether it is there, and whether `stop`
 * ended it; `update` says it is current (a real one would move this checkout), `logs` shows the supervisor's output, and
 * `doctor` is the real one. Each call but `running` is noted.
 */
const supervisorEnv: Record<string, string> = {
  PATH, HOME: home, PERRY_HOME: app.home, PERRY_PORT: String(PORT), NODE_ENV: "production", PERRY_ENGINE: "grok", PERRY_WAKE_DISABLED: "1",
  CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), FAKE_ACP_HOME: acp, PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`,
  PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "",
};
const exports = Object.entries(supervisorEnv).map(([name, value]) => `${name}='${value.replace(/'/g, "'\\''")}'; export ${name}`).join("\n");
const supervisorLog = join(app.home, "supervisor.log");
const pidFile = join(app.home, "e2e-supervisor.pid");
const stoppedFile = join(app.home, "e2e-stopped");
mkdirSync(join(app.home, "bin"), { recursive: true });
script(join(app.home, "bin", "perry"), `#!/bin/sh
[ "$1" = running ] || echo "$*" >> "${join(app.home, "asked")}"
${exports}
cd "${REPO}"
case "$1" in
  running)
    up=false; [ -f "${pidFile}" ] && kill -0 "$(cat "${pidFile}")" 2>/dev/null && up=true
    stopped=null; [ -f "${stoppedFile}" ] && stopped='"stop"'
    echo '{"supervisor":'$up',"service":false,"failed":false,"stopped":'$stopped',"updating":false}' ;;
  start)
    rm -f "${stoppedFile}"
    if [ -f "${pidFile}" ] && kill -0 "$(cat "${pidFile}")" 2>/dev/null; then echo "already running"; exit 0; fi
    nohup "${process.execPath}" scripts/perry.ts run >> "${supervisorLog}" 2>&1 < /dev/null &
    echo $! > "${pidFile}"
    echo "starting Perry" ;;
  stop)
    touch "${stoppedFile}"
    if [ -f "${pidFile}" ]; then pid="$(cat "${pidFile}")"; kill -TERM "$pid" 2>/dev/null; for i in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done; rm -f "${pidFile}"; fi
    echo "stopped" ;;
  update) echo "Updating Perry"; echo "already the latest" ;;
  logs) tail -n 200 "${supervisorLog}" ;;
  doctor) exec "${process.execPath}" scripts/doctor.ts --machine ;;
  *) echo "not faked: $*" >&2; exit 1 ;;
esac
`);
const asked = () => existsSync(join(app.home, "asked")) ? readFileSync(join(app.home, "asked"), "utf8").trim().split("\n") : [];
const log = () => existsSync(supervisorLog) ? readFileSync(supervisorLog, "utf8") : "";
const supervisorPid = () => existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
const envFile = () => readFileSync(ENV_FILE, "utf8");
const reaches = (host: string) => fetch(`http://${host}:${PORT}/api/backend/http/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
const tailscaleCalls = () => existsSync(join(tail, "calls.log")) ? readFileSync(join(tail, "calls.log"), "utf8").trim().split("\n") : [];

const step = async (name: string, body: () => Promise<unknown>) => {
  try {
    const note = await body();
    check(name, true, note ?? undefined);
  } catch (error) {
    check(name, false, String(error instanceof Error ? error.stack : error));
  }
};

let desktop: DesktopApp | null = null;
const desktops = desktopApps(room, app, OUT);
try {
  writeFileSync(ENV_FILE, `${MARK}\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
  // As installed: it starts Perry, and keeps him up.
  const one = desktop = await desktops.launch([], {}, undefined, installedElectron());
  const titles = () => one.titles();
  const screen = () => one.main<{ view: string; error?: string } | null>(`return d.screen();`);
  /** Text of the page in the window. */
  const text = () => one.page<string>(`document.body.innerText`);
  /** Go to a dashboard page in the window, signed in. */
  const goTo = async (path: string) => {
    await one.page(`location.href = ${JSON.stringify(path)}, true`);
    await until(async () => (await one.state())?.url.startsWith(`${BASE}${path}`) === true && one.signedIn(), `${path} in the window`, 60);
  };
  /** Click the first button (or switch) whose text or label is `label`, inside `within`. */
  const press = (label: string, within = "body") => one.page<boolean>(`(() => {
    const all = [...document.querySelectorAll(${JSON.stringify(within)} + " button, " + ${JSON.stringify(within)} + " [role=switch]")];
    const found = all.find((b) => (b.innerText || b.getAttribute("aria-label") || "").trim() === ${JSON.stringify(label)} && !b.disabled);
    if (!found) return false; found.click(); return true; })()`);

  await step("openingTheAppOpensPerry", async () => {
    await until(async () => (await screen())?.view === "starting", "the starting screen", 60);
    const before = await titles();
    for (const item of ["Starting Perry…", "Update Perry…", "Troubleshooting"]) assert.ok(before.includes(item), `no "${item}" in ${before.join(", ")}`);
    assert.ok(!before.includes("Open in browser"), "Open in browser offered before Perry answers");
    await until(() => one.signedIn(), "the dashboard, signed in", 150);
    await until(async () => (await titles()).includes("Open in browser"), "the menu once he answers", 30);
    const after = await titles();
    for (const item of [...before, ...after]) assert.ok(!/is running|isn't running|Start Perry|Stop Perry/.test(item), `"${item}" is about a second Perry`);
    const tools = (await one.menu()).find((item) => item.label === "Troubleshooting")?.sub;
    for (const item of ["Restart Perry", "Check for problems", "Show logs"]) assert.ok(tools?.includes(item), `no "${item}" in ${tools?.join(", ")}`);
    assert.deepEqual(asked(), ["start"]);
    assert.match(log(), /\[perry\] starting the runner and the dashboard/);
    return { before, after };
  });

  await step("networkSwitchLetsOtherDevicesIn", async () => {
    assert.equal(await reaches(lan), false, "Perry answered on the network before it was let in");
    await goTo("/settings/devices");
    await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-network-access="local"]'))`), "the switch, off", 30);
    assert.ok(await press("Let other devices reach Perry"), "no switch");
    await until(() => one.page<boolean>(`[...document.querySelectorAll("[role=alertdialog] button")].some((b) => b.innerText.trim() === "Turn on")`), "the confirmation", 10);
    assert.ok(await press("Turn on", "[role=alertdialog]"));
    await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-network-access="network"]'))`), "the switch on, after Perry restarted", 120);
    assert.match(envFile(), /^PERRY_HOST=0\.0\.0\.0$/m);
    assert.match(log(), /starting the dashboard again, listening on 0\.0\.0\.0/);
    await until(() => reaches(lan), `Perry answering at ${lan}`, 30);
    assert.ok(!/\[perry\] stopping/.test(log()), "the whole of Perry was stopped, not just the dashboard");
    await one.shot("20-network-on.png");
    return { envLines: envFile().split("\n").filter((line) => line.startsWith("PERRY_HOST")) };
  });

  await step("aPairedDeviceCannotOpenPerryUp", async () => {
    const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    const redeemed = await (await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "devices:redeem", args: { code, name: "E2E phone", kind: "phone", platform: "ios", appVersion: "1.0.0", installId: "e2e-install" } }) })).json() as { value?: { key?: string } };
    const deviceKey = redeemed.value?.key;
    assert.ok(deviceKey?.startsWith("dev_"), "no device key");
    const answers: Record<string, number> = {};
    for (const path of ["network:setAccess", "network:setRemote"]) {
      const response = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, args: { key: deviceKey, on: false } }) });
      answers[path] = response.status;
      assert.equal(response.status, 403, `${path} let a device in`);
    }
    // Reading where Perry is reachable is fine for a device.
    const read = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "network:status", args: { key: deviceKey } }) });
    assert.equal(read.status, 200);
    assert.match(envFile(), /^PERRY_HOST=0\.0\.0\.0$/m);
    return answers;
  });

  await step("networkSwitchOffKeepsPerryToThisComputer", async () => {
    assert.ok(await press("Let other devices reach Perry"), "no switch");
    await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-network-access="local"]'))`), "the switch off, after Perry restarted", 120);
    assert.match(envFile(), /^PERRY_HOST=127\.0\.0\.1$/m);
    assert.equal(envFile().match(/^PERRY_HOST=/gm)?.length, 1);
    await until(async () => !(await reaches(lan)), `Perry no longer answering at ${lan}`, 30);
    assert.ok(await reaches("127.0.0.1"));
  });

  await step("reachFromAnywhereOverTailscale", async () => {
    await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-remote-on]:not([disabled])'))`), "Set up", 30);
    assert.ok(await one.page<boolean>(`(document.querySelector('[data-remote-on]').click(), true)`));
    await until(() => one.page<boolean>(`document.querySelector('[data-remote-url]')?.innerText === "https://perry-e2e.tail-e2e.ts.net"`), "the https address shown", 60);
    const served = JSON.parse(readFileSync(join(tail, "serve.json"), "utf8"));
    assert.equal(served.Web["perry-e2e.tail-e2e.ts.net:443"].Handlers["/"].Proxy, `http://127.0.0.1:${PORT}`);
    assert.ok(existsSync(join(app.home, "remote.json")), "Perry did not note what it set");
    // The phone's pairing code now names the https address first.
    const pairing = await call<{ urls: Array<{ url: string; via: string }> }>("devices:pairStart", { key: KEY, kind: "phone" });
    assert.deepEqual(pairing.urls[0], { url: "https://perry-e2e.tail-e2e.ts.net", via: "tailscale-https" });
    await call("devices:cancelPairing", { key: KEY });
    await one.shot("21-remote-on.png");
    assert.ok(await press("Turn off", "[data-remote-access]"));
    await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-remote-access="off"]'))`), "the address taken away", 60);
    assert.deepEqual(JSON.parse(readFileSync(join(tail, "serve.json"), "utf8")), {});
    assert.ok(!existsSync(join(app.home, "remote.json")));
    const calls = tailscaleCalls();
    assert.ok(calls.some((line) => line.startsWith("serve --bg --https=443")) && calls.some((line) => line === "serve --https=443 off"), calls.join("; "));
    return { tailscaleCalls: calls.length };
  });

  await step("trayRestartsPerry", async () => {
    const before = supervisorPid();
    await one.click("Restart Perry");
    await until(() => asked().slice(-2).join("|") === "stop --keep-pet|start", "stop, then start", 60);
    await until(() => one.signedIn(), "the dashboard back after Restart Perry", 150);
    assert.notEqual(supervisorPid(), before);
  });

  await step("anEndedPerryComesBackOnHisPage", async () => {
    const before = supervisorPid(), count = asked().length;
    await goTo("/board");
    await one.page(`window.sameDocument = true`);
    process.kill(before, "SIGTERM");
    await until(() => supervisorPid() !== before && reaches("127.0.0.1"), "Perry back by himself", 90);
    assert.deepEqual(asked().slice(count), ["start"]);
    assert.ok((await one.state())!.url.startsWith(`${BASE}/board`) && await one.page<boolean>(`window.sameDocument === true`), "the page on screen went");
    await until(() => one.main<boolean>(`return d.status() === "connected" && d.kept() === "up";`), "connected again", 60);
  });

  await step("aPerryStoppedInATerminalIsLeftSo", async () => {
    const count = asked().length;
    assert.equal(spawnSync(join(app.home, "bin", "perry"), ["stop", "--keep-pet"]).status, 0);
    await until(() => one.main<boolean>(`return d.kept() === "stopped";`), "the app leaving him so", 60);
    await sleep(8_000);
    assert.deepEqual(asked().slice(count), ["stop --keep-pet"]);
    assert.equal(await reaches("127.0.0.1"), false);
    assert.ok(desktop!.child.exitCode === null, "the desktop app quit with Perry");
  });

  await step("trayUpdatesAStoppedPerry", async () => {
    const before = room.shown().length;
    await one.click("Update Perry…");
    await until(() => asked().includes("update --from-app"), "perry update from the app", 30);
    await desktops.notification(before, "Perry is up to date");
    await until(() => one.signedIn(), "Perry started again after the update", 150);
    assert.deepEqual(asked().slice(-2), ["update --from-app", "start"]);
  });

  await step("trayUpdateOpensSettingsWhenPerryUpdatesHimself", async () => {
    const count = asked().length;
    await one.click("Update Perry…");
    await until(async () => (await one.state())?.url.startsWith(`${BASE}/settings/general`) === true, "Settings → General opened", 30);
    await until(() => text().then((t) => t.includes("Updates")), "the Updates section", 30);
    assert.equal(asked().length, count, "perry update was run though Perry updates himself");
  });

  /** The text shown in a report window (its page runs no script, so it is read from its address). */
  const reportText = (kind: string) => one.main<string | null>(`const w = d.reports().get(${JSON.stringify(kind)}); return w && !w.isDestroyed() ? decodeURIComponent(w.webContents.getURL().replace(/^data:text\\/html;charset=utf-8,/, "")) : null;`);

  await step("trayShowsLogs", async () => {
    await one.click("Show logs");
    await until(async () => (await reportText("logs"))?.includes("[perry]") === true, "the logs window", 30);
    const shown = (await reportText("logs"))!;
    assert.match(shown, /starting the dashboard again, listening on 0\.0\.0\.0/);
    assert.ok(!shown.includes(KEY), "the key is in the logs window");
    assert.equal(asked().at(-1), "logs --no-follow");
  });

  await step("trayChecksPerry", async () => {
    await one.click("Check for problems");
    await until(async () => (await reportText("doctor")) !== null, "the check's window", 120);
    const shown = (await reportText("doctor"))!;
    assert.match(shown, /ok +bun /);
    assert.ok(!/perry (setup|start)|pnpm run/.test(shown), "the check tells a person to run a command");
    const title = await one.main<string>(`return d.reports().get("doctor").getTitle();`);
    assert.match(title, /^(No problems found|Something needs fixing)$/);
    return { title, lines: shown.split("\n").length };
  });

  await step("trayOpensASignedInBrowser", async () => {
    await one.main(`globalThis.__opened = null; electron.shell.openExternal = async (url) => { globalThis.__opened = url; }; return true;`);
    await one.click("Open in browser");
    await until(() => one.main<boolean>(`return globalThis.__opened !== null;`), "the browser opened", 10);
    const opened = await one.main<string>(`return globalThis.__opened;`);
    assert.equal(opened, `http://localhost:${PORT}/#key=${encodeURIComponent(KEY)}`);
    // What the browser would do with it: trade the key for a session.
    const session = await fetch(`http://localhost:${PORT}/api/session`, { method: "POST", headers: { "content-type": "application/json", origin: `http://localhost:${PORT}`, "sec-fetch-site": "same-origin" }, body: JSON.stringify({ key: KEY }) });
    assert.ok(session.ok, `the key was refused: ${session.status}`);
  });

  await step("noPerryCommandsInTheApps", async () => {
    // Built dashboard (what the browser and the desktop window run), the desktop app's own files, and the phone
    // app's source (its web build is made by ../apps-integration). Comments are left out of what is read.
    const commands = /\b[Rr]un(?:ning)?:? (?:<[^>]*>)?perry\b|perry (?:setup|start|stop|status|logs|open|remote|update|doctor|pair|pet|uninstall)\b/;
    // In the built dashboard, any mention of the settings file a person would have to open; in the apps' source,
    // code reads that file by name, so only the commands are looked for there.
    const file = /\.env\.local\b/;
    const files = (dir: string, match: RegExp): string[] => !existsSync(dir) ? [] : readdirSync(dir, { recursive: true, encoding: "utf8" })
      .map((name) => join(dir, name)).filter((file) => match.test(file) && statSync(file).isFile());
    const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => !/^\s*(\/\/|\*)/.test(line)).join("\n");
    const found: string[] = [];
    const scan = (file: string, source: string, bad: RegExp) => {
      for (const line of source.split("\n")) {
        const hit = line.match(bad);
        if (hit) found.push(`${relative(REPO, file)}: …${line.slice(Math.max(0, (hit.index ?? 0) - 60), (hit.index ?? 0) + 80)}…`);
      }
    };
    const built = files(join(REPO, ".next", "static"), /\.js$/);
    assert.ok(built.length > 10, "no built dashboard to read");
    const anything = new RegExp(`${commands.source}|${file.source}`);
    for (const page of built) scan(page, readFileSync(page, "utf8"), anything);
    for (const page of files(join(REPO, ".next", "server", "app"), /\.(html|rsc)$/)) scan(page, readFileSync(page, "utf8"), anything);
    for (const source of [...files(join(REPO, "pet", "desktop"), /\.(js|html)$/), join(REPO, "pet", "macos-app.js"), ...files(join(REPO, "mobile", "src"), /\.(ts|tsx)$/)]) scan(source, strip(readFileSync(source, "utf8")), commands);
    assert.deepEqual(found, []);
    return { read: built.length };
  });

  await step("noKeyInOutput", async () => {
    assert.ok(![desktops.output(), log()].some((t) => t.includes(KEY)));
  });
} catch (error) {
  check("ranToTheEnd", false, String(error instanceof Error ? error.stack : error));
} finally {
  notes.asked = asked();
  notes.supervisorLog = log().split("\n").filter((line) => line.includes("[perry]")).slice(-30);
  notes.notifications = room.notes.map((note) => ({ event: note.event, title: note.title }));
  // Read first: the installed app's Quit stops Perry too, and takes the file.
  const supervisor = supervisorPid();
  await desktop?.quit().catch(() => {});
  for (const child of desktops.running) child.kill("SIGKILL");
  // The supervisor, and everything it started.
  if (supervisor) {
    try { process.kill(supervisor, "SIGTERM"); } catch { /* already gone */ }
    for (let i = 0; i < 40 && (() => { try { process.kill(supervisor, 0); return true; } catch { return false; } })(); i++) await sleep(500);
  }
  notes.leftRunning = spawnSync("pgrep", ["-fa", app.home], { encoding: "utf8" }).stdout.trim();
  if (existsSync(ENV_FILE) && readFileSync(ENV_FILE, "utf8").includes(MARK)) rmSync(ENV_FILE);
  rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const passed = await app.finish({ platform: process.platform });
  for (const child of room.helpers.reverse()) child.kill("SIGTERM");
  await sleep(500);
  rmSync(room.room, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(passed ? 0 : 1);
}
