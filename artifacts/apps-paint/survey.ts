// Temporary check for the Apps & skills "paint at once" change; removed after verification (AGENTS.md).
// Failure inventory: a list kept for one key shown to another; a removed skill coming back from what was kept; the
// accounts kept judging a Composio sign-in return; two catalog requests a visit; a failed catalog read wiping the shown
// one; a second visit that is not faster.
// Usage: bun artifacts/apps-paint/run.ts <outDir> <label>   (needs `pnpm build` first)
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openChat, sleep } from "../browser.ts";

const [outArg, label = "run"] = process.argv.slice(2);
if (!outArg) throw Error("Pass an output directory");
const output = resolve(outArg); mkdirSync(output, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "perry-apps-paint-"));
const key = "synthetic-apps-paint-key";
process.env.PERRY_HOME = home; process.env.DASHBOARD_KEY = key; process.env.PERRY_CREDENTIAL_KEY = "61".repeat(32);
process.env.PERRY_E2E_BROWSER ??= "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const report: Record<string, unknown> = { label, checks: {} as Record<string, boolean> };
const check = (name: string, ok: boolean) => { (report.checks as Record<string, boolean>)[name] = ok; if (!ok) console.error("FAILED:", name); };
let server: ReturnType<typeof spawn> | undefined, browser: Awaited<ReturnType<typeof openChat>> | undefined;
try {
  for (let i = 1; i <= 5; i++) {
    mkdirSync(join(home, "skills", `skill-${i}`), { recursive: true });
    writeFileSync(join(home, "skills", `skill-${i}`, "SKILL.md"), `---\nname: skill-${i}\ndescription: Seeded skill number ${i}\n---\n\nDo thing ${i}.\n`);
  }
  const [{ Runtime }, { default: schema }, { modules }, { initializeCredentialEncryption }] = await Promise.all([
    import("../../server/runtime.ts"), import("../../convex/schema.ts"), import("../../server/modules.ts"), import("../../server/credential-encryption.ts"),
  ]);
  const database = new DatabaseSync(join(home, "perry.sqlite")); initializeCredentialEncryption(database, home);
  const runtime = new Runtime(database, schema, modules, { storageDir: join(home, "storage") }); await runtime.stop();
  runtime.store.insert("installation", { defaultEngine: "codex", onboarding: "skipped", claimedAt: Date.now(), createdAt: Date.now(), autoUpdate: false });
  await runtime.stop(); database.close();

  const probe = createServer(); await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const port = (probe.address() as { port: number }).port; await new Promise((done) => probe.close(done));
  const base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath === "bun" ? "node" : "node", ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"],
    { cwd: resolve("."), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PERRY_PORT: String(port), PERRY_WAKE_DISABLED: "1", COMPOSIO_API_KEY: "" } });
  let log = ""; for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => { log = (log + chunk).slice(-12000); });
  for (let start = Date.now(); !(await fetch(base).then((r) => r.ok, () => false));) { if (Date.now() - start > 60000) throw Error(log); await sleep(250); }
  browser = await openChat(base, key);
  const b = browser;
  // Counts the app's own calls by function name.
  await b.evaluate(`(() => { const original = window.fetch; window.__calls = {}; window.fetch = (url, options) => {
    try { if (String(url).includes('/api/backend/call')) { const path = JSON.parse(options?.body || '{}').path; window.__calls[path] = (window.__calls[path] || 0) + 1; (window.__log ||= []).push([Math.round(performance.now() - (window.__t0 || 0)), path]); } } catch {}
    return original(url, options); }; return true; })()`);

  /** Navigates in the app and measures, in the page, until `ready` holds: ms, and whether a skeleton showed first. */
  const visit = (path: string, ready: string) => b.evaluate(`new Promise((resolve, reject) => {
    const start = performance.now(); let skeleton = false;
    const done = () => (${ready});
    let finished = false; const look = () => { if (finished) return true; if (document.querySelector('[data-slot=skeleton]')) skeleton = true; if (done()) { finished = true; observer.disconnect(); resolve({ ms: Math.round(performance.now() - start), skeleton }); return true; } return false; };
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.next.router.push(${JSON.stringify(path)});
    const poll = setInterval(() => { if (look()) clearInterval(poll); }, 50);
    setTimeout(() => { clearInterval(poll); observer.disconnect(); reject(new Error('never ready: ' + ${JSON.stringify(path)})); }, 20000);
  })`, 25000) as Promise<{ ms: number; skeleton: boolean }>;
  const skillsReady = `document.body.innerText.includes('skill-3') && location.pathname === '/apps/skills'`;
  const connectorsReady = `location.pathname === '/apps/connectors' && /Composio/.test(document.body.innerText) && !document.querySelector('main [data-slot=skeleton]')`;
  const chatReady = `location.pathname === '/chat'`;

  // Every main page, twice, at 150 ms: until the page has settled (no skeleton, 400 ms without a change).
  const settle = (path: string) => b.evaluate(`new Promise((resolve) => {
    const start = performance.now(); let skeleton = false; let last = performance.now(); let finished = false;
    const observer = new MutationObserver(() => { last = performance.now(); if (document.querySelector('main [data-slot=skeleton]')) skeleton = true; });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.next.router.push(${JSON.stringify(path)});
    const poll = setInterval(() => {
      if (document.querySelector('main [data-slot=skeleton]')) skeleton = true;
      const here = location.pathname === ${JSON.stringify(path)};
      if (!finished && here && !document.querySelector('main [data-slot=skeleton]') && performance.now() - last > 400) {
        finished = true; clearInterval(poll); observer.disconnect(); resolve({ ms: Math.round(last - start), skeleton });
      }
    }, 25);
    setTimeout(() => { if (!finished) { clearInterval(poll); observer.disconnect(); resolve({ ms: -1, skeleton, at: location.pathname }); } }, 20000);
  })`, 25000);
  await b.send("Network.enable");
  await b.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: -1, uploadThroughput: -1 });
  if (process.env.HOVER) {
    // As a hand does it: rest on the sidebar link for 300 ms, then click it.
    const hoverClick = (path: string) => b.evaluate(`new Promise((resolve) => {
      const link = [...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === ${JSON.stringify(path)});
      if (!link) return resolve({ ms: -2 });
      link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
      link.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerType: 'mouse' }));
      setTimeout(() => {
        const start = performance.now(); let skeleton = false; let last = performance.now(); let finished = false;
        const observer = new MutationObserver(() => { last = performance.now(); if (document.querySelector('main [data-slot=skeleton]')) skeleton = true; });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        link.click();
        const poll = setInterval(() => {
          if (document.querySelector('main [data-slot=skeleton]')) skeleton = true;
          if (!finished && location.pathname === ${JSON.stringify(path)} && !document.querySelector('main [data-slot=skeleton]') && performance.now() - last > 400) {
            finished = true; clearInterval(poll); observer.disconnect(); resolve({ ms: Math.round(last - start), skeleton });
          }
        }, 25);
        setTimeout(() => { if (!finished) { clearInterval(poll); observer.disconnect(); resolve({ ms: -1, skeleton }); } }, 20000);
      }, 300);
    })`, 25000);
    for (const page of process.env.HOVER.split(",")) {
      await settle("/chat");
      console.log("HOVER", page, JSON.stringify(await hoverClick(page)));
    }
    throw new Error("hover done");
  }
  if (process.env.WATERFALL) {
    for (const page of process.env.WATERFALL.split(",")) {
      await b.evaluate("performance.clearResourceTimings(); window.__t0 = performance.now(); window.__log = []; true");
      const first = await settle(page);
      const entries = await b.evaluate(`performance.getEntriesByType('resource').filter((e) => e.startTime >= window.__t0).map((e) => {
        let what = e.name.replace(location.origin, ''); return [Math.round(e.startTime - window.__t0), Math.round(e.responseEnd - window.__t0), what.slice(0, 90)]; })`);
      const calls = await b.evaluate("JSON.stringify(window.__calls)");
      const log = await b.evaluate("JSON.stringify((window.__log || []).filter(([t]) => t >= 0))");
      console.log("WATERFALL", page, JSON.stringify(first)); for (const [t, path] of JSON.parse(log)) console.log("   ", t, path);
      await settle("/live");
    }
    throw new Error("waterfall done");
  }
  const pages = ["/inbox", "/board", "/todos", "/library", "/meetings", "/brain", "/work", "/apps/connectors", "/apps/skills",
    "/settings/general", "/settings/engines", "/settings/devices", "/settings/chats", "/settings/notifications", "/settings/access", "/settings/logins", "/settings/security", "/settings/activity", "/chat"];
  const results: Record<string, unknown> = {};
  for (const page of pages) {
    const first = await settle(page);
    await settle("/live");
    const again = await settle(page);
    await settle("/live");
    results[page] = { first, again };
    console.log(label, page.padEnd(24), "first", JSON.stringify(first), "again", JSON.stringify(again));
  }
  report.pages = results;
  const errors = b.errors.filter((error: string) => !/favicon|ResizeObserver/.test(error));
  check("no uncaught errors", errors.length === 0);
  report.errors = errors;
} catch (error) {
  report.error = String(error);
  console.error(error);
} finally {
  browser?.close(); server?.kill("SIGTERM");
  await sleep(500);
  rmSync(home, { recursive: true, force: true });
  writeFileSync(join(output, `${label}.json`), JSON.stringify(report, null, 2) + "\n");
  console.log("wrote", join(output, `${label}.json`));
}
