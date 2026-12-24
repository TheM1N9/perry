/**
 * Perry's own browser, windowless by default, as sites see it: the real launch code (convex/lib/browser.ts) with an
 * installed Chrome, a loopback site that records what every request says, and the owner's dashboard actions
 * (server/browser-host.ts). With --online it also searches Google. See README.md and failure-cases.md.
 *   node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/windowless-browser/run.mjs <outDir> [--online]
 */
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const out = resolve(process.argv[2]); mkdirSync(out, { recursive: true });
const online = process.argv.includes("--online");
const home = mkdtempSync(join(tmpdir(), "perry-windowless-"));
process.env.PERRY_HOME = home; delete process.env.PERRY_BROWSER_HEADED;
// The Chrome Perry would find here; on GitHub's Linux runners, whose user namespaces block Chrome's sandbox, through a
// wrapper that turns it off, as artifacts/browser.ts does for the dashboard's Chrome.
const { findBrowser } = await import("../../convex/lib/browser.ts");
const chromePath = process.env.PERRY_BROWSER_PATH || findBrowser();
if (!chromePath) throw new Error("No Chrome, Edge or Chromium found. Install one, or set PERRY_BROWSER_PATH.");
if (process.platform === "linux" && process.env.GITHUB_ACTIONS === "true") {
  const wrapper = join(home, "chrome-no-sandbox");
  writeFileSync(wrapper, `#!/bin/sh\nexec "${chromePath}" --no-sandbox --disable-dev-shm-usage "$@"\n`, { mode: 0o755 });
  process.env.PERRY_BROWSER_PATH = wrapper;
} else process.env.PERRY_BROWSER_PATH = chromePath;
const spawns = [];
const original = cp.spawn;
cp.spawn = (file, args, options) => { const child = original(file, args, options); if (String(file) === process.env.PERRY_BROWSER_PATH) spawns.push({ args, child }); return child; };
syncBuiltinESMExports();
const report = { online, display: process.env.DISPLAY ?? null, browser: chromePath, checks: {}, observations: {} };
const save = () => writeFileSync(join(out, "result.json"), JSON.stringify(report, null, 2) + "\n");
const check = (name, passed, detail) => { report.checks[name] = { passed: Boolean(passed), ...(detail === undefined ? {} : { detail }) }; save(); console.log((passed ? "PASS " : "FAIL ") + name + (detail === undefined ? "" : " " + JSON.stringify(detail))); };
const seen = [];
let site; site = createServer((q, s) => {
  seen.push({ path: q.url.split("?")[0], ua: q.headers["user-agent"] ?? "", chua: q.headers["sec-ch-ua"] ?? null, full: q.headers["sec-ch-ua-full-version-list"] ?? null });
  s.setHeader("accept-ch", "Sec-CH-UA-Full-Version-List");
  if (q.url === "/frame") { s.setHeader("content-type", "text/html"); return s.end("<script>navigator.userAgentData.getHighEntropyValues(['fullVersionList','architecture']).then(v => parent.postMessage({ hints: v, ua: navigator.userAgent }, '*'))</script>"); }
  if (q.url === "/sw.js") { s.setHeader("content-type", "text/javascript"); return s.end("self.addEventListener('install', e => e.waitUntil(fetch('/from-sw')));"); }
  s.setHeader("content-type", "text/html");
  // Only the reader check needs a particular title. Never put request text in the page.
  if (q.url !== "/") return s.end(q.url === "/reader" ? "<title>/reader</title><p>ok</p>" : "<title>Fixture</title><p>ok</p>");
  s.end("<title>Fixture</title><a id=a target=_blank href=/blank-link>new tab</a><button id=b onclick=\"window.open('/popup')\">popup</button><iframe src='http://127.0.0.1:PORT/frame'></iframe><script>addEventListener('message', e => window.frameHints = e.data); navigator.serviceWorker.register('/sw.js')</script>".replace("PORT", site.address().port));
}).listen(0, "127.0.0.1");
await new Promise(r => site.once("listening", r));
const base = `http://localhost:${site.address().port}`;
const web = await import("../../convex/lib/browser.ts");
const host = await import("../../server/browser-host.ts");
const headed = spawn => !spawn.args.some(arg => arg.startsWith("--headless"));
const evaluate = (scope, expression, extra = {}) => web.withBrowserView(scope, async () => (await web.hostCommand("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, ...extra })).result?.value);
const close = scope => web.withBrowserView(scope, () => web.closeBrowser());
const sleep = ms => new Promise(r => setTimeout(r, ms));
const running = () => spawns.filter(s => s.child.exitCode === null && s.child.signalCode === null).length;
const timed = async run => { const start = performance.now(); await run(); return Math.round(performance.now() - start); };
const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)]; };
const agentFile = join(home, "browser", "user-agent.json");
try {
  // Cold start: nothing saved yet.
  const chat = "windowless-chat";
  const cold = await timed(() => web.withAgentBrowser(chat, undefined, () => web.open(base + "/")));
  report.observations.coldLaunchMs = cold; report.observations.coldSpawns = spawns.length;
  check("1 agent browser opens without a window", spawns.every(s => !headed(s)), spawns.map(s => headed(s) ? "window" : "headless"));
  check("5 only one Chrome left running after the first start", running() === 1, { running: running(), spawns: spawns.length });
  await sleep(1500);
  report.observations.chromeRssMb = Math.round(cp.execSync("ps -eo rss=,args=", { encoding: "utf8" }).split("\n").filter(line => line.includes(home)).reduce((sum, line) => sum + Number(line.trim().split(/\s+/)[0]), 0) / 1024);
  const fp = await evaluate(chat, "(async () => ({ ua: navigator.userAgent, brands: navigator.userAgentData?.brands.map(b => b.brand), full: (await navigator.userAgentData?.getHighEntropyValues(['fullVersionList']))?.fullVersionList?.map(b => b.brand + ' ' + b.version), arch: (await navigator.userAgentData?.getHighEntropyValues(['architecture'])).architecture, frame: window.frameHints, webdriver: navigator.webdriver, screen: [screen.width, screen.height], outer: [outerWidth, outerHeight] }))()");
  report.observations.fingerprint = fp;
  check("2 navigator.userAgent is Chrome", !/Headless/.test(fp.ua), { ua: fp.ua });
  check("3 navigator.userAgentData keeps Google Chrome", fp.brands?.includes("Google Chrome") && fp.full?.some(b => b.startsWith("Google Chrome 1")), fp.brands);
  check("3 cross-site frame (OOPIF) has the full client hints", fp.frame && !/Headless/.test(fp.frame.ua) && fp.frame.hints.fullVersionList?.length > 0 && fp.frame.hints.architecture, fp.frame);
  check("3 architecture hint present", Boolean(fp.arch), fp.arch);
  check("4 screen is larger than the window", fp.screen[0] >= fp.outer[0] && fp.screen[1] >= fp.outer[1], { screen: fp.screen, window: fp.outer });
  await evaluate(chat, "document.getElementById('a').click(); 1", { userGesture: true });
  await evaluate(chat, "document.getElementById('b').click(); 1", { userGesture: true });
  await web.withBrowserView(chat, async () => { await web.hostCommand("Target.createTarget", { url: "about:blank" }).catch(() => null); });
  await sleep(2000);
  const paths = ["/", "/sw.js", "/from-sw", "/blank-link", "/popup"];
  const byPath = Object.fromEntries(paths.map(path => [path, seen.filter(item => item.path === path)]));
  check("2 every request (page, service worker, new tab, popup) says Chrome", paths.every(path => byPath[path].length && byPath[path].every(item => !/Headless/.test(item.ua))), Object.fromEntries(paths.map(path => [path, byPath[path].map(item => /Headless/.test(item.ua) ? "HeadlessChrome" : item.ua ? "Chrome" : "none")])));
  check("3 Sec-CH-UA sent with Google Chrome on documents", ["/", "/blank-link", "/popup"].every(path => byPath[path].every(item => item.chua?.includes("Google Chrome"))), Object.fromEntries(["/", "/blank-link", "/popup"].map(path => [path, byPath[path].map(item => item.chua)])));
  await web.withAgentBrowser(chat, undefined, () => web.open(base + "/again"));
  await sleep(500);
  const pages = (await web.withBrowserView(chat, () => web.hostTargets())).length, attached = web.browserControl(chat).root.children?.size ?? 0;
  check("3 detached frames are forgotten (only open pages stay attached)", attached === pages, { attached, pages });
  const chatStatus = await host.controlBrowser(chat, { action: "status" }, true);
  // DISPLAY is an X11 setting. Native macOS and Windows browsers don't require it.
  const hasDisplay = ["darwin", "win32"].includes(process.platform) || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  check("8 desktop window offered only with a display", chatStatus.windowAvailable === hasDisplay, chatStatus.windowAvailable);
  check("3 Sec-CH-UA-Full-Version-List sent when a site asks", seen.filter(i => i.path === "/again").every(i => i.full?.includes("Google Chrome")), seen.filter(i => i.path === "/again").map(i => i.full));
  await close(chat); await sleep(800);
  check("5 closing ends Chrome", running() === 0, running());

  {
    const saved = JSON.parse(readFileSync(agentFile, "utf8"));
    check("5 user agent saved with the browser version", /^Chrome\/\d+\./.test(saved.browser) && !/Headless/.test(saved.userAgent), saved);
  }
  // Warm launches.
  const warm = [];
  for (let i = 0; i < 10; i++) {
    const before = spawns.length;
    warm.push(await timed(() => web.withAgentBrowser(chat, undefined, () => web.open(base + "/warm"))));
    if (spawns.length - before !== 1) check("12 warm launch starts Chrome once", false, spawns.length - before);
    await close(chat); await sleep(300);
  }
  report.observations.warmLaunchMs = { p50: percentile(warm, 50), p99: percentile(warm, 99), max: Math.max(...warm), all: warm };
  check("12 warm launch starts Chrome once each time", spawns.length === report.observations.coldSpawns + 10, spawns.length);

  {
    // Stale: saved for an older version.
    const current = JSON.parse(readFileSync(agentFile, "utf8"));
    writeFileSync(agentFile, JSON.stringify({ ...current, browser: "Chrome/100.0.0.0", userAgent: current.userAgent.replace(/Chrome\/\d+/, "Chrome/100") }));
    let before = spawns.length;
    const stale = await timed(() => web.withAgentBrowser(chat, undefined, () => web.open(base + "/stale")));
    const ua = await evaluate(chat, "navigator.userAgent");
    check("6 older saved version is replaced and relaunching ends", spawns.length - before === 3 && !ua.includes("Chrome/100.") && !ua.includes("Headless") && running() === 1, { spawns: spawns.length - before, ua, ms: stale, running: running() });
    report.observations.staleLaunchMs = stale;
    await close(chat); await sleep(500);
    // Corrupt file.
    writeFileSync(agentFile, "{not json");
    before = spawns.length;
    await web.withAgentBrowser(chat, undefined, () => web.open(base + "/corrupt"));
    const corruptUa = await evaluate(chat, "navigator.userAgent");
    check("7 corrupt user-agent.json is ignored and rewritten", !corruptUa.includes("Headless") && JSON.parse(readFileSync(agentFile, "utf8")).userAgent === corruptUa, { spawns: spawns.length - before });
    await close(chat); await sleep(500);
  }

  // Owner opens from the dashboard.
  const owner = "windowless-owner";
  let before = spawns.length;
  const status = await host.controlBrowser(owner, { action: "start" }, true);
  check("1 owner Open browser has no window", !status.nativeWindow && !headed(spawns.at(-1)), { nativeWindow: status.nativeWindow, window: headed(spawns.at(-1)) });
  await close(owner); await sleep(500);
  if (process.env.DISPLAY) {
    before = spawns.length;
    const desktop = await host.controlBrowser(owner, { action: "start", nativeWindow: true }, true);
    check("8 Open in a desktop window opens a window", desktop.nativeWindow && headed(spawns.at(-1)), { nativeWindow: desktop.nativeWindow });
    await close(owner); await sleep(500);
    web.browserControl(owner).controller = "agent";
    await web.withAgentBrowser(owner, undefined, () => web.open(base + "/after-desktop"));
    check("9 after the desktop window closes the agent browser is windowless", !headed(spawns.at(-1)));
    await close(owner); await sleep(500);
  }

  // read_page's renderer.
  seen.length = 0;
  const rendered = await web.render(base + "/reader", { guard: { request: async () => {}, address: () => {} }, timeoutMs: 20000, maxChars: 100000, checking: () => false });
  const reader = seen.filter(item => item.path === "/reader");
  check("10 read_page renderer works and keeps client hints", rendered.title === "/reader" && reader.length && reader.every(item => !/Headless/.test(item.ua) && item.chua?.includes("Google Chrome")), reader.map(item => ({ ua: item.ua.slice(70), chua: item.chua })));

  // Google, with --online only: a check of what Google does, not of Perry, so CI never depends on it.
  if (online) {
  const google = "windowless-google", results = [];
  for (const query of ["weather hyderabad", "best laptop 2026", "perry the platypus"]) {
    await web.withAgentBrowser(google, undefined, () => web.open("https://www.google.com/search?q=" + encodeURIComponent(query)));
    await sleep(2500);
    results.push({ query, ...await evaluate(google, "({ sorry: location.pathname.startsWith('/sorry'), results: document.querySelectorAll('#search a h3').length, title: document.title })") });
  }
  writeFileSync(join(out, "google.png"), Buffer.from(await web.withBrowserView(google, async () => (await web.hostCommand("Page.captureScreenshot", { format: "png" })).data), "base64"));
  check("11 Google answers searches with results, not /sorry", results.every(r => !r.sorry && r.results > 0), results);
  await close(google);
  }
  await close("public-reader"); await sleep(800);
  check("5 no Chrome left running", running() === 0, running());
} catch (error) {
  check("run finished", false, String(error?.stack ?? error));
} finally {
  for (const s of spawns) if (s.child.exitCode === null) s.child.kill("SIGKILL");
  site.close();
  await sleep(500);
  rmSync(home, { recursive: true, force: true });
  report.failed = Object.values(report.checks).filter(c => !c.passed).length; save();
  console.log(JSON.stringify({ failed: report.failed, observations: { ...report.observations, fingerprint: undefined } }));
  process.exit(report.failed ? 1 : 0);
}
