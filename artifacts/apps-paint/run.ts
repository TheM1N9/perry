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
    try { if (String(url).includes('/api/backend/call')) { const path = JSON.parse(options?.body || '{}').path; window.__calls[path] = (window.__calls[path] || 0) + 1; } } catch {}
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

  const rounds: Record<string, unknown> = {};
  for (const latency of [0, 150]) {
    await b.send("Network.enable");
    await b.send("Network.emulateNetworkConditions", { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 });
    const round: Record<string, unknown> = {};
    await visit("/chat", chatReady);
    round.skillsFirst = await visit("/apps/skills", skillsReady);
    await visit("/chat", chatReady);
    round.skillsAgain = await visit("/apps/skills", skillsReady);
    await visit("/chat", chatReady);
    await b.evaluate("window.__calls = {}; true");
    round.connectorsFirst = await visit("/apps/connectors", connectorsReady);
    await sleep(1500);
    round.catalogCallsFirstVisit = await b.evaluate("window.__calls['dashboard:getCatalog'] || 0");
    await visit("/chat", chatReady);
    round.connectorsAgain = await visit("/apps/connectors", connectorsReady);
    rounds[`latency${latency}`] = round;
    console.log(label, `latency ${latency} ms`, JSON.stringify(round));
  }
  report.rounds = rounds;
  await b.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // Back from a Composio sign-in: the accounts are read afresh, never taken from what was kept (a skeleton first).
  await visit("/chat", chatReady);
  report.signInReturn = await visit("/apps/connectors?connected=gmail&status=success", connectorsReady);
  check("a sign-in return reads the accounts afresh", (report.signInReturn as { skeleton: boolean }).skeleton);

  // A skill removed on disk and read again (Refresh) is gone, and stays gone on the next visit.
  rmSync(join(home, "skills", "skill-5"), { recursive: true, force: true });
  await visit("/chat", chatReady);
  await visit("/apps/skills", skillsReady);
  await b.evaluate(`(() => { [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Refresh').click(); return true; })()`);
  await b.evaluate(`new Promise((resolve, reject) => { const start = Date.now(); const tick = () => !document.body.innerText.includes('skill-5') ? resolve(true) : Date.now() - start > 10000 ? reject(new Error('skill-5 still shown')) : setTimeout(tick, 100); tick(); })`);
  await visit("/chat", chatReady);
  await visit("/apps/skills", skillsReady);
  check("a removed skill doesn't come back on the next visit", !(await b.evaluate("document.body.innerText.includes('skill-5')")));
  check("the skills page lists the others", await b.evaluate("['skill-1','skill-2','skill-3','skill-4'].every((name) => document.body.innerText.includes(name))"));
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
